'use strict';

// Lectura de contraseñas para los scripts de usuarios.
// - En consola interactiva: entrada oculta (no se muestra ni se guarda en el historial).
// - Con stdin redirigido (pipe): se toma la primera línea.
// Nunca se acepta la contraseña como argumento de línea de comandos.

const MIN_LENGTH = 12;

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length === 0) return 'La contraseña está vacía.';
  if (pw.length < MIN_LENGTH) return `La contraseña debe tener al menos ${MIN_LENGTH} caracteres.`;
  if (/^\s|\s$/.test(pw)) return 'La contraseña no puede empezar ni terminar con espacios.';
  return null;
}

function validateEmail(email) {
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return 'Correo inválido.';
  }
  return null;
}

function readHidden(prompt, { input = process.stdin, output = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    output.write(prompt);
    let value = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');

    const finish = (err) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      output.write('\n');
      if (err) reject(err); else resolve(value);
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('Cancelado.'));       // Ctrl+C
        if (ch === '\u0008' || ch === '\u007f') { value = value.slice(0, -1); continue; } // Backspace
        if (ch < ' ') continue;
        value += ch;
      }
    };
    input.on('data', onData);
  });
}

function readFirstLine(input = process.stdin) {
  return new Promise((resolve, reject) => {
    let buf = '';
    input.setEncoding('utf8');
    input.on('data', (d) => { buf += d; });
    input.on('end', () => resolve(buf.split(/\r?\n/)[0] || ''));
    input.on('error', reject);
  });
}

async function askNewPassword() {
  if (!process.stdin.isTTY) return readFirstLine();
  const first = await readHidden('Nueva contraseña: ');
  const second = await readHidden('Repite la contraseña: ');
  if (first !== second) throw new Error('Las contraseñas no coinciden.');
  return first;
}

module.exports = { MIN_LENGTH, validatePassword, validateEmail, askNewPassword };
