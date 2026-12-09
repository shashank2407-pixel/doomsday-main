# Operation Doomsday — The Multiverse Showdown

Unified ₹0 full-stack competition platform for the 5-round AI Club × Avengers: Doomsday event.

## Quick Start (Development)
1. Copy `.env.example` to `.env` and set `DATABASE_URL` and `SESSION_SECRET`.
2. Install dependencies: `npm --prefix backend install && npm --prefix frontend install`
3. Run PostgreSQL 16 migrations: `npm run migrate`
4. Create the first Super Admin: `npm run create-super-admin`
5. (Optional rehearsal data) `npm run seed:demo`
6. Start backend & frontend:
   - Terminal 1: `npm run dev:backend`
   - Terminal 2: `npm run dev:frontend`
7. Run tests: `npm test`

## Production (Plan A & Plan B)
- Build: `npm run build`
- Serve via `Caddyfile` (`caddy run --config Caddyfile`) + `NODE_ENV=production node backend/dist/index.js`.
- Use `scripts/backupDb.sh` for 10-minute `pg_dump` backups during the live event.
