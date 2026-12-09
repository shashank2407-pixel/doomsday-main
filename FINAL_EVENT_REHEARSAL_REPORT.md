# FINAL EVENT REHEARSAL REPORT (PASS 1 & PASS 2)

## 1. Environment & Accounts Used
- **Isolated Target:** `http://localhost:4199` running `scripts/rehearsalE2E.ts` backed by isolated PGlite + full migrations `001`–`005` + Express backend + built `frontend/dist` + isolated upload directory `/tmp/doomsday_rehearsal_uploads` (zero production DB impact).
- **10 Simultaneous Chromium `BrowserContext` Sessions:**
  1. `SA` — `rehearsal_sa` (`SUPER_ADMIN`)
  2. `ADMIN` — `reh_admin` (`ADMIN`, created via `/super-admin` UI)
  3. `JUDGE1` — `reh_judge1` (`JUDGE`, created via `/super-admin` UI)
  4. `JUDGE2` — `reh_judge2` (`JUDGE`, created via `/super-admin` UI)
  5. `TEAM1` — `DOOM-TEST-01` (`doomtest01`, Alpha Avengers, created via `/admin` UI)
  6. `TEAM2` — `DOOM-TEST-02` (`doomtest02`, Beta Stark, created via `/admin` UI)
  7. `TEAM3` — `DOOM-TEST-03` (`doomtest03`, Gamma Banner, created via `/admin` UI)
  8. `TEAM4` — `DOOM-TEST-04` (`doomtest04`, Delta Strange, created via `/admin` UI)
  9. `TEAM5` — `DOOM-TEST-05` (`doomtest05`, Epsilon Wanda, created via `/admin` UI)
  10. `DISPLAY` — Public unauthenticated `/display` (`GET /api/v1/auth/me` confirmed `401`)

---

## 2. Rehearsal Execution Summary
- **Rehearsal Pass 1 (`--pass=1`):** `11 / 11` steps passed (`121` audit logs, `59` score entries, `0` console/page/5xx findings). Discovered post-completion `CountdownBadge` polish item (`BUG-07`), fixed & rebuilt.
- **Rehearsal Pass 2 (`--pass=2`):** `11 / 11` steps passed cleanly in ~92s (`122` audit logs, `59` score entries, `0` console/page/5xx findings):
  - **Staff & Team Setup:** 3 staff accounts & 5 squads persisted across page reloads. Mobile `390x844` overflow check passed.
  - **Media & EXIF:** Uploaded 6+ PNGs & 1 WAV audio via `<input type="file">`; confirmed disk EXIF stripped via `sharp`; verified DOM `<img>` rendering (`complete && naturalWidth > 0 && naturalHeight > 0`) on Login, Admin CMS, Display R1/R3/R4/R5, Participant R3/R5, and Judge R1/R3. Verified R5 Gate 3 `<audio>` fetched HTTP `200`.
  - **Round 1:** Auto-revealed `R1_REFERENCE_15S` on `ROUND_ACTIVE`, tested `Flash 15s Reference Now`, 5 simultaneous locked submissions, `409` duplicate submit check, auto blind-alias assignment on `EVALUATION`, 5 manual image uploads, dual-Judge scoring + `409` locked overwrite check, auto-synced standings (`95, 83, 74, 64, 53`).
  - **Round 2:** Batch #1 auto-started, forbidden-word 10s lockout triggered (`DOOM-TEST-05`), Hint Card `-5` (`DOOM-TEST-04`), 4 breach solves (`DOOM-TEST-01..04`), live `JUDGE1` R2 breach telemetry verified.
  - **Round 3:** 5-team zoom, draft/refresh/lock, auto-scorer on `EVALUATION`, Judge review queue verification, `R3_EVIDENCE_REVEAL`, knockout eliminating `DOOM-TEST-05` to `ELIMINATED_MULTIVERSE`.
  - **Round 4:** 4 pitches (`DOOM-TEST-01..04`), rival & Multiverse Jury (`DOOM-TEST-05`) & dual-Judge voting, `Forge Villain`, `Doom +1`, `R4_VILLAIN_REVEAL`, and `Super Admin` Multiverse Comeback Restore.
  - **Round 5 & Completion:** `AEGIS FIREWALL`, Admin `LIGHTS OUT` Doom Decree, wrong-answer cooldown + `+5 EN`, audio & timeline sorting gates, `DOOM-TEST-01` crowned Champion (`COMPLETED`), followed by `KEEP_STAFF` Factory Reset returning `teams=0`, `scores=0`, `global_status='SETUP'`, `users=4`.

---

## 3. Known Limitations & Test Boundaries
- External cloud/local GPU AI adapters (`Gemini`, `Groq`, `Ollama`, `Cloudflare`/`Local GPU`) were replaced by `TEXT_AI_PRIMARY=simulation` and `IMAGE_AI_PROVIDER=manual` inside the isolated sandbox; live venue API keys should be sanity-checked before doors open if automated AI generation/chat is enabled.
- Built-in Vitest suite (`npm test`) and isolated rehearsal suite (`scripts/rehearsalE2E.ts`) ran against PGlite without touching the user's live PostgreSQL `operation_doomsday` database.

---

## 4. Reusable Automated Test Suite Instructions
1. **Unit + Integration + Security + Reset Audit (Vitest):**
   ```bash
   npm run build && npm test
   ```
2. **Full 10-Session Real Chromium E2E Rehearsal (requires headless Chrome CDP on `127.0.0.1:9229`):**
   ```bash
   /opt/google/chrome/google-chrome --headless=new --disable-gpu --no-sandbox --remote-debugging-port=9229 --user-data-dir=/tmp/rehearsal_chrome_profile about:blank &
   npx --prefix backend tsx scripts/rehearsalE2E.ts --pass=2
   ```
3. **Final Status:** **READY FOR EVENT**
