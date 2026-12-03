'use strict';


const { runUserCli } = require('./_user-cli');

runUserCli({
  scriptName: 'reset-password.js',
  async action({ db, email, password }) {
    if (!(await db.getUserByEmail(email))) {
      console.error(`Error: no existe un usuario con el correo ${email}. Usa scripts/create-user.js.`);
      return 1;
    }
    await db.setPasswordHash(email, await db.hashPassword(password));
    console.log(`Contraseña actualizada: ${email}`);
    return 0;
  },
});
