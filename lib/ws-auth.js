'use strict';

// WebSocket autenticado: la sesión se valida en el upgrade HTTP con el mismo
// middleware de express-session. Sin sesión válida se responde 401 y se cierra el socket.

const WebSocket = require('ws');

function createAuthenticatedWss(server, sessionMiddleware) {
  const wss = new WebSocket.Server({ noServer: true });
  const bySession = new Map(); // sessionID -> Set<ws>

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => { });
    sessionMiddleware(req, {}, () => {
      if (!req.session || !req.session.userId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        const sid = req.sessionID;
        if (!bySession.has(sid)) bySession.set(sid, new Set());
        bySession.get(sid).add(ws);
        ws.on('close', () => {
          const set = bySession.get(sid);
          if (set) { set.delete(ws); if (!set.size) bySession.delete(sid); }
        });
        wss.emit('connection', ws, req);
      });
    });
  });

  // Cierra los sockets de una sesión (al hacer logout).
  function closeSession(sessionID) {
    const set = bySession.get(sessionID);
    if (!set) return;
    for (const ws of set) ws.close(4001, 'Sesión cerrada');
    bySession.delete(sessionID);
  }

  return { wss, closeSession };
}

module.exports = { createAuthenticatedWss };
