# Event-Day Operational Runbook — Operation Doomsday

Use this runbook on competition day to verify capacity, monitor live health, manage round transitions safely, and recover immediately from incidents without losing team submissions or corrupting leaderboard scores.

---

## 1. Pre-Event Checklist (T-60 Minutes to Launch)

1. **System Prep & Resources**
   - Plug the host machine into **AC power** and **wired Ethernet**; disable OS sleep/suspend.
   - Close unrelated memory-heavy applications (IDEs, multiple browsers) to preserve >3 GiB free RAM.
   - Verify file descriptor limit: `ulimit -n` (must be `>= 4096`).

2. **Database, Migrations & Clean State**
   - Verify PostgreSQL is running and migrations (including `004_performance_indexes.sql`) are applied:
     ```bash
     npm run migrate
     ```
   - Verify clean staging schemas do not linger and inspect live team count:
     ```bash
     psql "$DATABASE_URL" -c "\dn" -c "SELECT count(*) FROM teams WHERE status = 'ACTIVE';"
     ```

3. **Production Build & Launch**
   - Build latest backend & frontend production bundles:
     ```bash
     npm run build
     ```
   - Verify `.env` has `NODE_ENV=production`, a strong `SESSION_SECRET` (>=32 chars), and accurate `FRONTEND_ORIGIN` matching the host LAN URL/domain.
   - Start backend (keep `UV_THREADPOOL_SIZE=8` and `DB_POOL_MAX=45`) and Caddy `:8080`:
     ```bash
     UV_THREADPOOL_SIZE=8 node backend/dist/index.js
     caddy run --config Caddyfile
     ```

4. **Pre-Flight Smoke & Load Confidence Check**
   - Verify health endpoint returns `"ok": true, "db": "up"`:
     ```bash
     curl -s http://127.0.0.1:4000/api/v1/health
     ```
   - Run automated non-destructive verification (`npm test`) or baseline staging load (`npm run load:300`) **before doors open** — NEVER run `load:*` or `seed:test` once real teams are checked in (note `loadSuite.ts` uses `staging_load` schema cleanly, whereas `seed:test` writes into live `public`).

5. **T-15 Min Login Staggering (Best Practice)**
   - Display QR/URL and have squads log in **as they settle into seats** over 10–15 minutes rather than waiting for the host countdown, keeping Round 1 launch instant.

---

## 2. Live Monitoring During the Event

### 2.1 Admin Dashboard Live Telemetry Badge
Watch the top status bar inside `/admin` ([AdminDashboard.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/admin/AdminDashboard.tsx)), which polls `/api/v1/health`:
- **Healthy Green:** `DB up` | `SSE <= 350` | `Pool waiting: 0` | `RSS < 600 MB`
- **Investigate Yellow:** `Pool waiting > 0` repeatedly OR `RSS > 900 MB`
- **Action Red:** `DB down` OR `HTTP 5xx` alerts OR `Pool waiting > 10`

### 2.2 Terminal Health One-Liner (Run on Host When Needed)
```bash
curl -s http://127.0.0.1:4000/api/v1/health && echo "" && psql "$DATABASE_URL" -c "SELECT state, count(*) FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1;"
```

---

## 3. Round-by-Round Safe Execution Rules

- **Before Each Round Transition:** Take a 1-second hot PostgreSQL backup using [scripts/backupDb.sh](file:///home/hars_ha31/Downloads/doomsday/scripts/backupDb.sh):
  ```bash
  ./scripts/backupDb.sh ./database/backups
  ```
- **Round 1 & Round 3 (Synchronized Bursts):** Expect 150–300 simultaneous locks at countdown `00:00`. All lock endpoints use idempotency keys + row locking (`409` on duplicate change). Tell squads **not to panic-refresh** if a spinner lasts ~0.5s.
- **Round 2 (Ultron Interrogation AI):** Run teams in **Heats/Batches (`30–50` active squads per heat)** so external LLM RPM/TPM limits (`gemini` / `groq` / `ollama`) do not bottleneck response latency. Keep **Local Ollama** (`OLLAMA_MODEL=llama3.2:3b`) warmed up (`ollama run llama3.2:3b "hi"`) if campus internet drops.
- **Projector `/display` Tab:** Open `/display` in **one dedicated fullscreen browser tab** on the projector laptop; do not open `/display` on dozens of organizer laptops unnecessarily.

---

## 4. Incident Playbooks (Recovery Procedures)

### Incident 1 — External AI Provider Outage or Rate Limit (`GEMINI` / `GROQ` `429` or Timeout)
1. **Immediate Action (Zero Downtime):** Switch `TEXT_AI_PRIMARY` in `.env` to `ollama` (local) or `simulation` fallback and restart backend cleanly:
   - Existing `sessions`, active `rounds`, and locked submissions remain safely persisted in PostgreSQL.
2. For Round 1/4 AI Image Generation failures (`FALLBACK_REQUIRED`), use the Admin asset upload override so affected squads never lose points.

### Incident 2 — Backend Process Crash or Unresponsive Node Process
1. Re-launch backend immediately (`UV_THREADPOOL_SIZE=8 node backend/dist/index.js`). Recovery takes <2 seconds.
2. Check `/api/v1/health`. All logged-in users automatically retain valid `od_session` cookies and SSE clients reconnect automatically without losing drafts or locked submissions.
3. **Emergency Auth/Session Reset (Only if compromised):** Use Super Admin **Session Epoch Wipe** cleanly inside `/admin` (note: invalidates `sessionCache` and forces re-login; use sparingly to avoid a 300-user login spike).

### Incident 3 — Sudden Traffic Spike / Campus Wi-Fi Flaps
1. Do **NOT** tell all 200 attendees to spam `F5` simultaneously; if Wi-Fi drops, SSE reconnects automatically on its own once connectivity returns.
2. Note rate limiters are session-keyed (`natSafeReadLimiter`) so shared campus NAT IP does not trigger cross-team `429` lockouts. Only unauthenticated IP flood on `/api/v1/time` or `/auth/login` bursts >1200 can throttle.
3. If an organizer accidentally pauses a round, resume via Super Admin Emergency State (`ROUND_ACTIVE`) — all timestamps and locks remain database-backed.

### Incident 4 — Database Corruption or Accidental Operator Wipe
1. Stop backend (`Ctrl+C` or `SIGTERM`) so writes pause cleanly.
2. Restore the latest pre-round binary backup created by `./scripts/backupDb.sh`:
   ```bash
   pg_restore --clean --if-exists -d operation_doomsday ./database/backups/doomsday_<STAMP>.dump
   ```
3. Restart backend and verify `/api/v1/health` + Admin Squad Roster count before resuming.
