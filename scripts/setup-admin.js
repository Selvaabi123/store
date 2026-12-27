'use strict';

const readline = require('node:readline');
const config = require('../server/config');
const { initialize, closeDatabase } = require('../server/db');
const users = require('../server/auth/users');

function ask(question, hidden) {
  return new Promise((resolve) => {
    const input = process.stdin;
    const output = process.stdout;
    if (hidden && input.isTTY) {
      output.write(question);
      input.setRawMode(true);
      input.resume();
      let value = '';
      const onData = (chunk) => {
        const text = chunk.toString('utf8');
        if (text === '\r' || text === '\n') {
          input.setRawMode(false);
          input.pause();
          input.off('data', onData);
          output.write('\n');
          resolve(value);
          return;
        }
        if (text === '\u0003') {
          input.setRawMode(false);
          input.pause();
          input.off('data', onData);
          output.write('\n');
          process.exit(130);
        }
        if (text === '\u007f' || text === '\b') {
          value = value.slice(0, -1);
          return;
        }
        if (text >= ' ' && text !== '\u001b') {
          value += text;
          output.write('*');
        }
      };
      input.on('data', onData);
      return;
    }
    const rl = readline.createInterface({ input, output });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  initialize(config.dbPath);
  if (users.userCount() > 0) {
    console.log('An administrator already exists. Use the web sign-in page to add more users.');
    closeDatabase();
    return;
  }
  const name = process.env.ADMIN_NAME || await ask('Administrator name: ', false);
  const email = process.env.ADMIN_EMAIL || await ask('Administrator email: ', false);
  const password = process.env.ADMIN_PASSWORD || await ask('Password (10+ characters, letter and number): ', true);
  try {
    const profile = users.bootstrapAdmin({ name, email, password });
    console.log('Administrator created: ' + profile.email);
    console.log('Sign in at http://' + config.host + ':' + config.port);
  } catch (error) {
    console.error('Setup failed: ' + (error.message || error));
    process.exitCode = 1;
  } finally {
    closeDatabase();
  }
}

main();
