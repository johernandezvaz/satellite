'use strict';

function createLoginRateLimiter({ max = 5, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map(); 

  function prune(list, t) {
    while (list.length && list[0] <= t - windowMs) list.shift();
  }

  function hit(key) {
    const t = now();
    const list = hits.get(key) || [];
    prune(list, t);
    if (list.length >= max) {
      hits.set(key, list);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000)) };
    }
    list.push(t);
    hits.set(key, list);
    return { allowed: true, retryAfterSec: 0 };
  }

  function sweep() {
    const t = now();
    for (const [key, list] of hits) {
      prune(list, t);
      if (!list.length) hits.delete(key);
    }
  }

  const timer = setInterval(sweep, windowMs);
  timer.unref();

  function middleware(req, res, next) {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const { allowed, retryAfterSec } = hit(key);
    if (allowed) return next();
    res.set('Retry-After', String(retryAfterSec));
    res.status(429).json({
      success: false,
      message: `Demasiados intentos de inicio de sesión. Intenta de nuevo en ${retryAfterSec} s.`,
    });
  }

  return { middleware, hit, sweep, size: () => hits.size, stop: () => clearInterval(timer) };
}

module.exports = { createLoginRateLimiter };
