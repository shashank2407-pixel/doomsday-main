import { getPool } from '../backend/src/db/pool';
import { hashPassword } from '../backend/src/services/shared/authService';

async function seedDemo() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run demo seeder in NODE_ENV=production!');
  }
  const pool = getPool();
  const adminHash = await hashPassword('DoomAdmin#2026!');
  const judgeHash = await hashPassword('DoomJudge#2026!');
  const teamHash = await hashPassword('SquadPass#2026!');

  await pool.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ('admin1', $1, 'ADMIN', 'Iron Man Ops'),
            ('judge1', $2, 'JUDGE', 'Hawkeye Judge')
     ON CONFLICT (username) DO NOTHING`,
    [adminHash, judgeHash]
  );

  for (let i = 1; i <= 6; i++) {
    const code = `DOOM-0${i}`;
    const name = `Avengers Squad ${i}`;
    const uname = `doom0${i}`;
    const tRes = await pool.query(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in)
       VALUES ($1, $2, 'ACTIVE', TRUE)
       ON CONFLICT (team_code) DO UPDATE SET team_name = EXCLUDED.team_name
       RETURNING id`,
      [code, name]
    );
    await pool.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name)
       VALUES ($1, $2, 'TEAM', $3, $4)
       ON CONFLICT (username) DO NOTHING`,
      [uname, teamHash, tRes.rows[0].id, name]
    );
  }

  console.log('Rehearsal demo accounts seeded (admin1, judge1, doom01..doom06).');
  await pool.end();
}

seedDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
