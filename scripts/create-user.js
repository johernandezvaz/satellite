'use strict';

const { runUserCli } = require('./_user-cli');

runUserCli({
  scriptName: 'create-user.js',
  async action({ db, email, password }) {
    await db.initDB();
    if (await db.getUserByEmail(email)) {
      console.error(`Error: ya existe un usuario con el correo ${email}. Usa scripts/reset-password.js.`);
      return 1;
    }
    await db.createUser(email, await db.hashPassword(password));
    console.log(`Usuario creado: ${email}`);
    return 0;
  },
});
