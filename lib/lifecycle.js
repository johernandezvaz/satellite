'use strict';

const { spawn, execFile } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const treeKill = require('tree-kill');

function isPortInUse(port) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    s.setTimeout(500);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
    try { s.connect(port, '127.0.0.1'); } catch { resolve(false); }
  });
}

function parseNetstatPid(stdout, port) {
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 5 && cols[3] === 'LISTENING' && cols[1].endsWith(`:${port}`)) {
      const pid = parseInt(cols[4], 10);
      if (pid) return pid;
    }
  }
  return null;
}

function getPidFromPort(port) {
  return new Promise((resolve) => {
    const [file, args] = process.platform === 'win32'
      ? ['netstat', ['-ano', '-p', 'TCP']]
      : ['lsof', ['-ti', `:${port}`, '-sTCP:LISTEN']];
    execFile(file, args, { windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) return resolve(null);
      if (process.platform === 'win32') return resolve(parseNetstatPid(stdout, port));
      resolve(parseInt(stdout.trim().split('\n')[0], 10) || null);
    });
  });
}

function isProcessAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function waitForPortFree(port, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = async () => {
      if (!(await isPortInUse(port))) return resolve(true);
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(tick, 500);
    };
    tick();
  });
}

function killTree(pid) {
  return new Promise((resolve) => {
    treeKill(pid, 'SIGTERM', (err) => {
      if (!err) return resolve();
      treeKill(pid, 'SIGKILL', () => resolve());
    });
  });
}

function lineSplitter(onLine) {
  let rest = '';
  return {
    push(chunk) {
      const text = rest + chunk.toString();
      const parts = text.split(/\r?\n/);
      rest = parts.pop();
      for (const p of parts) onLine(p);
    },
    flush() {
      if (rest) { const r = rest; rest = ''; onLine(r); }
    },
  };
}

const GROUP_IDLE_MS = 1000;

function createLifecycle(opts) {
  const {
    pidsDir,
    unitsOf,           
    getRunner,        
    makeCtx,          
    hooks,             
    createGrouper, 
    healthIntervalMs = 5000,
    healthMaxAttempts = 80,
    maxErrors = 100,
  } = opts;

  const procState = {};
  const childProcs = {};
  const polls = {};
  const busy = new Set();
  const missedChecks = {};

  const pidFile = key => path.join(pidsDir, `${key}.pid`);
  function savePid(key, pid) {
    try { fs.mkdirSync(pidsDir, { recursive: true }); fs.writeFileSync(pidFile(key), String(pid), 'utf8'); } catch { }
  }
  function loadPid(key) {
    try { return parseInt(fs.readFileSync(pidFile(key), 'utf8').trim(), 10) || null; } catch { return null; }
  }
  function clearPid(key) {
    try { fs.unlinkSync(pidFile(key)); } catch { }
  }

  function getState(key) {
    return procState[key] || { status: 'stopped', pid: null, startTime: null, errorCount: 0, errors: [] };
  }
  function setState(key, patch) {
    procState[key] = { ...getState(key), ...patch };
  }
  function deleteState(key) {
    delete procState[key];
    delete missedChecks[key];
  }
  function setStatus(app, unit, status, extra = {}) {
    setState(unit.key, { status, ...extra });
    hooks.onStatus(app, unit.service, status);
  }
  function pushError(app, unit, text, extra = {}) {
    const st = getState(unit.key);
    const error = { ts: new Date().toISOString(), service: unit.service.role, line: String(text).trimEnd(), ...extra };
    const errors = [...(st.errors || []), error].slice(-maxErrors);
    setState(unit.key, { errorCount: (st.errorCount || 0) + 1, errors });
    hooks.onError(app, unit.service, error);
  }
  function clearErrors(key) {
    setState(key, { errorCount: 0, errors: [] });
  }

  function clearPoll(key) {
    if (polls[key]) { clearInterval(polls[key]); delete polls[key]; }
  }

  function startHealthPoll(app, unit) {
    const { key } = unit;
    clearPoll(key);
    let attempts = 0;
    polls[key] = setInterval(() => {
      attempts++;
      const st = getState(key);
      if (st.status === 'stopped' || st.status === 'error') { clearPoll(key); return; }
      if (attempts > healthMaxAttempts) { clearPoll(key); return; }
      const socket = new net.Socket();
      socket.setTimeout(2000);
      socket.on('connect', () => {
        socket.destroy();
        if (getState(key).status === 'starting') {
          setStatus(app, unit, 'running');
          clearPoll(key);
        }
      });
      socket.on('error', () => socket.destroy());
      socket.on('timeout', () => socket.destroy());
      try { socket.connect(unit.service.port, '127.0.0.1'); } catch { }
    }, healthIntervalMs);
  }

  async function adoptRunning(app, unit) {
    const { key, service } = unit;
    let pid = loadPid(key);
    if (!pid || !isProcessAlive(pid)) pid = await getPidFromPort(service.port);
    if (pid) {
      if (!childProcs[key]) childProcs[key] = { pid };
      savePid(key, pid);
    }
    const st = getState(key);
    missedChecks[key] = 0;
    setStatus(app, unit, 'running', { pid: pid || null, startTime: st.startTime || null });
    return pid;
  }

  async function reconcileUnit(app, unit) {
    const { key, service } = unit;
    if (busy.has(key)) return null;
    const st = getState(key);
    if (st.status === 'starting') return null;

    const inUse = await isPortInUse(service.port);
    if (inUse && st.status !== 'running') {
      const pid = await adoptRunning(app, unit);
      return { adopted: true, pid };
    }
    if (!inUse && st.status === 'running') {
      missedChecks[key] = (missedChecks[key] || 0) + 1;
      if (missedChecks[key] >= 2 && !childProcs[key]?.kill) {
        missedChecks[key] = 0;
        delete childProcs[key];
        clearPid(key);
        setStatus(app, unit, 'stopped', { pid: null });
      }
    } else {
      missedChecks[key] = 0;
    }
    return null;
  }

  function failStart(app, unit, message) {
    setState(unit.key, { startTime: null, errorCount: 0, errors: [] });
    setStatus(app, unit, 'error', { pid: null });
    pushError(app, unit, message);
    return { success: false, message };
  }

  async function startUnit(app, unit) {
    const { key, service } = unit;
    const st = getState(key);
    if (st.status === 'running' || st.status === 'starting') {
      return { success: false, message: 'Ya está corriendo' };
    }

    if (await isPortInUse(service.port)) {
      const pid = await adoptRunning(app, unit);
      return {
        success: true,
        adopted: true,
        message: `Ya había un proceso escuchando en el puerto ${service.port} (PID ${pid || 'desconocido'}). Se marcó como corriendo; detenlo para reiniciarlo.`,
      };
    }

    let runner;
    try { runner = getRunner(service.kind); } catch (err) { return failStart(app, unit, err.message); }
    const ctx = makeCtx();

    setStatus(app, unit, 'starting', { startTime: Date.now(), errorCount: 0, errors: [] });

    if (runner.preflight) {
      let pre;
      try { pre = await runner.preflight(service, app, ctx); } catch (err) { pre = { ok: false, message: err.message }; }
      if (!pre.ok) return failStart(app, unit, pre.message);
      if (getState(key).status !== 'starting') return { success: false, message: 'Arranque cancelado' };
    }

    let cmd;
    try { cmd = runner.buildCommand(service, app, ctx); } catch (err) { return failStart(app, unit, err.message); }

    let proc;
    try {
      proc = spawn(cmd.file, cmd.args, { cwd: cmd.cwd, env: cmd.env, shell: false, windowsHide: true });
    } catch (err) {
      return failStart(app, unit, err.message);
    }

    childProcs[key] = proc;
    setState(key, { pid: proc.pid });
    if (proc.pid) savePid(key, proc.pid);

    const grouper = createGrouper(runner);
    const emit = (entries) => {
      for (const e of entries) {
        if (e.level === 'error') pushError(app, unit, e.text, e.multiline ? { multiline: true } : {});
        if (hooks.onLog) hooks.onLog(app, service, e);
      }
    };
    let idleTimer = null;
    const onLine = (line) => {
      if (!line.trim() && !grouper.hasPending()) return;
      if (runner.readyPatterns.some(p => p.test(line)) && getState(key).status === 'starting') {
        setStatus(app, unit, 'running');
        clearPoll(key);
      }
      emit(grouper.feed(line));
      clearTimeout(idleTimer);
      if (grouper.hasPending()) idleTimer = setTimeout(() => emit(grouper.flush()), GROUP_IDLE_MS);
    };
    const outSplit = lineSplitter(onLine);
    const errSplit = lineSplitter(onLine);
    proc.stdout.on('data', d => outSplit.push(d));
    proc.stderr.on('data', d => errSplit.push(d));

    proc.on('close', (code) => {
      clearTimeout(idleTimer);
      outSplit.flush(); errSplit.flush();
      emit(grouper.flush());
      if (childProcs[key] !== proc) return;
      clearPid(key);
      if (getState(key).status !== 'stopped') {
        const newStatus = (code === 0 || code === null) ? 'stopped' : 'error';
        setStatus(app, unit, newStatus, { pid: null });
        if (newStatus === 'error') pushError(app, unit, `Proceso terminó inesperadamente (código ${code})`);
      }
      delete childProcs[key];
      clearPoll(key);
    });

    proc.on('error', (err) => {
      if (childProcs[key] !== proc) return;
      delete childProcs[key];
      clearPoll(key);
      setStatus(app, unit, 'error', { pid: null });
      pushError(app, unit, err.message);
    });

    startHealthPoll(app, unit);
    return { success: true };
  }

  async function stopUnit(app, unit) {
    const { key, service } = unit;
    busy.add(key);
    try {
      clearPoll(key);
      const proc = childProcs[key];
      delete childProcs[key];
      if (proc && proc.pid) await killTree(proc.pid);

      for (let i = 0; i < 3 && await isPortInUse(service.port); i++) {
        const pid = await getPidFromPort(service.port);
        if (pid) await killTree(pid);
        if (await waitForPortFree(service.port, 4000)) break;
      }
      clearPid(key);

      if (await isPortInUse(service.port)) {
        const pid = await getPidFromPort(service.port);
        setStatus(app, unit, 'running', { pid: pid || null });
        return {
          success: false,
          message: `No se pudo liberar el puerto ${service.port} (PID ${pid || 'desconocido'}). Puede requerir permisos de administrador.`,
        };
      }
      setStatus(app, unit, 'stopped', { pid: null });
      return { success: true };
    } finally {
      busy.delete(key);
    }
  }

  function isBusy(key) { return busy.has(key); }

  return {
    getState, setState, deleteState, clearErrors, pushError,
    startUnit, stopUnit, reconcileUnit, adoptRunning, isBusy,
    unitsOf, loadPid, clearPid, savePid,
  };
}

module.exports = {
  createLifecycle, isPortInUse, getPidFromPort, parseNetstatPid, killTree, waitForPortFree, lineSplitter,
};
