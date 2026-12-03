'use strict';

const TRACEBACK_START = /^\s*(?:\+\s*)?(?:Exception Group )?Traceback \(most recent call last\):\s*$/;
const CHAIN_RE = /^(During handling of the above exception, another exception occurred:|The above exception was the direct cause of the following exception:)\s*$/;
const LOG_LEVEL_RE = /^(DEBUG|INFO|WARNING|WARN|ERROR|CRITICAL)\b/;
const EXCEPTION_LINE_RE = /^(?:[A-Za-z_]\w*\.)*[A-Z]\w*(?::.*)?$/;
const MAX_TRACEBACK_LINES = 300;

function closesTraceback(line) {
  return EXCEPTION_LINE_RE.test(line) && !LOG_LEVEL_RE.test(line);
}

function createGrouper(runner) {
  let tb = null;          
  let closed = false;       
  let pendingError = null; 

  function push(line) {
    if (tb.length < MAX_TRACEBACK_LINES) tb.push(line);
  }

  function takeTraceback() {
    const lines = tb;
    tb = null;
    closed = false;
    while (lines.length > 1 && !lines[lines.length - 1].trim()) lines.pop();
    return { level: 'error', text: lines.join('\n'), multiline: true };
  }

  function takePending() {
    if (!pendingError) return [];
    const e = { level: 'error', text: pendingError };
    pendingError = null;
    return [e];
  }

  function feedPlain(line) {
    if (TRACEBACK_START.test(line)) {
      tb = pendingError ? [pendingError, line] : [line];
      pendingError = null;
      closed = false;
      return [];
    }
    const out = takePending();
    const level = runner.classifyLine(line);

    if (level === 'error' && runner.tracebacks) pendingError = line;
    else out.push({ level, text: line });
    return out;
  }

  function feed(line) {
    if (!tb) return feedPlain(line);

    if (!line.trim()) { push(line); return []; }
    if (CHAIN_RE.test(line) || TRACEBACK_START.test(line)) { closed = false; push(line); return []; }

    if (closed) {

      return [takeTraceback(), ...feedPlain(line)];
    }
    if (/^\s/.test(line)) { push(line); return []; }
    if (closesTraceback(line)) { push(line); closed = true; return []; }

    return [takeTraceback(), ...feedPlain(line)];
  }

  function flush() {
    const out = takePending();
    if (tb) out.push(takeTraceback());
    return out;
  }

  function hasPending() {
    return pendingError !== null || tb !== null;
  }

  return { feed, flush, hasPending };
}

module.exports = { createGrouper, TRACEBACK_START };
