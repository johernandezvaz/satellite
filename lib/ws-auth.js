'use strict';

const WebSocket = require('ws');

/**
 * extra: { path, allow(req), maxPayload } agrega un segundo canal con la misma sesión. Se rechaza con 403
 * si allow(req) es falso. Sus sockets no reciben los eventos del canal principal.
 */
function createAuthenticatedWss(server, sessionMiddleware, extra = null) {
  const wss = new WebSocket.Server({ noServer: true });
  const extraWss = extra ? new WebSocket.Server({ noServer: true, maxPayload: extra.maxPayload }) : null;
  const bySession = new Map(); // sessionID -> Set<ws>

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => { });
    sessionMiddleware(req, {}, () => {
      if (!req.session || !req.session.userId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      const isExtra = extra && req.url.split('?')[0] === extra.path;
      if (isExtra && !extra.allow(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      const target = isExtra ? extraWss : wss;
      target.handleUpgrade(req, socket, head, (ws) => {
        const sid = req.sessionID;
        if (!bySession.has(sid)) bySession.set(sid, new Set());
        bySession.get(sid).add(ws);
        ws.on('close', () => {
          const set = bySession.get(sid);
          if (set) { set.delete(ws); if (!set.size) bySession.delete(sid); }
        });
        target.emit('connection', ws, req);
      });
    });
  });

  function closeSession(sessionID) {
    const set = bySession.get(sessionID);
    if (!set) return;
    for (const ws of set) ws.close(4001, 'Sesión cerrada');
    bySession.delete(sessionID);
  }

  return { wss, extraWss, closeSession };
}

module.exports = { createAuthenticatedWss };
