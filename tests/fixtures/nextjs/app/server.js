'use strict';
// Servidor mínimo que imita "next start" para las pruebas de Satellite.
const http = require('http');
const port = Number(process.env.PORT);
http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({
    kind: 'nextjs-fixture',
    port,
    hasSessionSecret: 'SESSION_SECRET' in process.env,
    hasPath: Object.keys(process.env).some(k => k.toUpperCase() === 'PATH'),
    fixtureVar: process.env.FIXTURE_VAR || null,
  }));
}).listen(port, '127.0.0.1', () => {
  console.log(`  ✓ Ready in 5ms (port ${port})`);
  console.error('Error: línea de error de prueba');
});
