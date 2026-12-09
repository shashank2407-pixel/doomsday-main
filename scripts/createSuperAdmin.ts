import readline from 'readline/promises';
import { getPool } from '../backend/src/db/pool';
import { hashPassword } from '../backend/src/services/shared/authService';

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const username = (await rl.question('Super Admin username (e.g. sysadmin): ')).trim();
  const displayName = (await rl.question('Display Name: ')).trim();
  const password = (await rl.question('Strong Password (min 12 chars): ')).trim();
  rl.close();

  if (password.length < 12) {
    throw new Error('Password must be at least 12 characters.');
  }
  const hash = await hashPassword(password);
  const pool = getPool();

  await pool.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ($1, $2, 'SUPER_ADMIN', $3)`,
    [username, hash, displayName]
  );
  console.log(`SUPER_ADMIN '${username}' created securely.`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
