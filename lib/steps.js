'use strict';


const { spawn } = require('child_process');
const treeKill = require('tree-kill');

const MAX_OUTPUT = 64 * 1024;

function runStep(step) {
  return new Promise((resolve) => {
    let output = '';
    const append = (d) => {
      output += d.toString();
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
    };
    let proc;
    try {
      proc = spawn(step.file, step.args || [], {
        cwd: step.cwd, env: step.env || process.env, shell: false, windowsHide: true,
      });
    } catch (err) {
      return resolve({ ok: false, code: null, output: err.message, timedOut: false });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (proc.pid) treeKill(proc.pid, 'SIGKILL', () => { });
    }, step.timeoutMs || 120000);
    proc.stdout.on('data', append);
    proc.stderr.on('data', append);
    proc.on('error', (err) => { append(`\n${err.message}`); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const out = output.trim();
      if (timedOut) {
        return resolve({ ok: false, code, timedOut, output: `${out}\nTiempo agotado (${Math.round((step.timeoutMs || 120000) / 1000)} s)`.trim() });
      }
      resolve({ ok: code === 0, code, timedOut, output: out });
    });
  });
}

async function runSteps(steps, onProgress = () => { }) {
  const results = [];
  for (const step of steps) {
    onProgress({ phase: 'start', step });
    const result = await runStep(step);
    results.push({ step, result });
    if (result.ok) {
      onProgress({ phase: 'done', step, result });
    } else if (step.onFail === 'warn') {
      onProgress({ phase: 'warn', step, result });
    } else {
      onProgress({ phase: 'fail', step, result });
      return { ok: false, failed: step, result, results };
    }
  }
  return { ok: true, results };
}

module.exports = { runStep, runSteps };
