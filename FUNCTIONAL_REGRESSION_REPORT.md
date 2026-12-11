# FUNCTIONAL REGRESSION REPORT — OPERATION DOOMSDAY

**Verification Date:** 2026-12-12  
**Branch:** `perf/production-hardening-300vu`  
**Policy Compliance:** Zero alteration to event mechanics, scoring formulas, timer rules, submission validations, or RBAC permissions. All optimizations kept strictly inside read caching, parallelization, polling jitter, and index additions (`014_performance_indexes_v2.sql`).

---

## 1. Pre-Existing Issues Discovered & Fixed Cleanly

1. **`backend/src/services/shared/stateMachineService.ts` (`fullPlatformSecurity.test.ts` backward-compat fix):** Transitioning/resetting events queried `r3_bureau_submissions` unconditionally without checking table existence on older migration fixtures (`001`–`005` test harnesses). Guarded the query with `to_regclass('public.r3_bureau_submissions') IS NOT NULL`.
2. **`tests/integration/qaAdversarialAudit.test.ts` (`QA-BUG-02` test fixture alignment):** Added `idempotency_key` + fresh `r1_submissions` row for duplicate submission / evaluation test alignment after Overhaul/EVALUATION queue behavior.

---

## 2. Production Builds & Full Vitest Suite (`npm run build && npm test`)

Executed **after all final edits** with exit code `0`, **`0` failures**, and **`0` skipped tests**:

- **Backend Build (`npm --prefix backend run build`):** `tsc -p tsconfig.json` exited `0`.
- **Frontend Build (`npm --prefix frontend run build`):** `tsc -b && vite build` transformed `1,613` modules (`dist/index.html` `1.86 kB`, CSS `53.23 kB`, JS `715.58 kB`) in `6.86s`, exited `0`.
- **Vitest Complete Suite (`11/11` test files, `49/49` tests passed, duration `17.58s`):**
  1. `tests/unit/scoringAndValidators.test.ts` — **4/4 passed**
  2. `tests/integration/geminiOnboarding.test.ts` — **5/5 passed** (All 15 onboarding, model policy, encryption & isolation scenarios)
  3. `tests/integration/round1Overhaul.test.ts` — **3/3 passed** (Scenarios 1–47: allowance lock, copilot, blind judging, bonus, first-finisher, 12-team concurrency)
  4. `tests/integration/cloudflareRound1.test.ts` — **1/1 passed** (Cloudflare Workers AI fallback, vault RBAC, atomic PNG/JSON pipeline)
  5. `tests/integration/round2Overhaul.test.ts` — **4/4 passed** (3/4/5 challenges CMS, preview, 12-team completion, 14 adversarial AI security attacks)
  6. `tests/integration/round2ScaleAndBulk.test.ts` — **2/2 passed** (Bulk squad assignment, multi-key 429 rotation, provider failover, concurrency bounds)
  7. `tests/integration/round2And3Restoration.test.ts` — **2/2 passed** (30-min R2 timer + forbidden-word breach sync; R3 10-image classification + Case 1 overlay sync)
  8. `tests/integration/round3Bureau.test.ts` — **5/5 passed** (Deterministic PNG diffs, OCC conflict rejection, Designated Submitter reassignment, private AI isolation, 12-team cutoff)
  9. `tests/integration/round5Vault.test.ts` — **4/4 passed** (Pre-publish validator, PNG/WAV anti-spoiler gating, OCC drafts, Timeline scoring, 5-chapter breach & T=0 auto-closure)
  10. `tests/integration/qaAdversarialAudit.test.ts` — **10/10 passed** (Auth lockouts, epoch wipes, version conflicts, atomic Champion race, resets)
  11. `tests/integration/fullPlatformSecurity.test.ts` — **9/9 passed** (RBAC, Round 1–5 end-to-end mechanics, EXIF strip, `429` throttling, hash-chained audit logs)

---

## 3. Full 5-Round Staging Rehearsal Under 150 Concurrent Background VUs (`scripts/rehearsalStaging300.ts`)

Executed against the built server (`127.0.0.1:4197`) while **150 authenticated peer VUs** and `151` SSE clients ran `1,050` concurrent `/event/state`, `/time`, `/event/leaderboard/1`, and `/media/display` polls:

- **Background Load Outcome:** `1,050` requests -> **`0` HTTP `5xx` / network errors**, **`0` unexpected `4xx`**, `0` SQL errors (`2,890` SQL queries, `avg 1.55 ms`, `rssMb: 454.2`, `heapUsedMb: 68.4`, `eventLoopP50Ms: 15.67 ms`).
- **End-to-End Competition Checkpoints (`rehearsalPassed: true`):**
  - **Gate 0 (Privacy):** `GET /api/v1/admin/onboarding-status` exposes zero raw Gemini keys (`PASS`).
  - **Round 1:** 5 squads (`SQ-001`..`SQ-005`) ran copilot chat, Gemini image generation + WebP/PNG byte download (`200`), cross-team asset block (`403`), final lock, duplicate submit block (`409`), Blind Judge scoring, and knockout advancement (`4` survivors, `SQ-005` eliminated).
  - **Round 2:** Eliminated squad blocked (`403`), 4 advancing squads ran Breach Chat + Decisions & Submits across Challenges 1–3 + Final Submit, Judge calibration overrides (`overrideReason` enforced), and knockout to top `3`.
  - **Round 3:** 10-image triage archive PNGs (`200`, zero leaked keys) + `EV-1DIFF` visual PNG (`200`), triage lock, OCC conflict rejection (`409`), non-designated teammate block (`403`), Bureau submit (`201`), Judge Bureau scoring, and knockout to top `2`.
  - **Round 4:** Pitch submission, self-vote block (`403`), peer Hall vote (`201`), Judge vote (`201`).
  - **Round 5 & Audit:** Spoiler-free R5 gates (`200`, no answer keys), `vault-img-01` (`200` PNG), premature `vault-aud-01` blocked (`403`), Gate 1–2 solve -> `vault-aud-01` unlocked (`200` RIFF WAV), AI Tutor (`/tutor/ask` `200`), Gate 1–5 completion (`VERIFIED`), Judge R5 console (`200`), and Super Admin cryptographic audit hash-chain verification (`auditChainValid: true`, `200` rows verified).
