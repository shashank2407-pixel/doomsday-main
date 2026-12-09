# SECURITY AUDIT — OPERATION DOOMSDAY

**Audit Date:** 2026-12-08  
**Scope:** Authentication, session management, RBAC, CSRF, rate limiting, media authorization, input validation, audit immutability, secrets hygiene, and production dependency CVEs (`npm audit --omit=dev`).

---

## 1. Authentication, Sessions & CSRF Controls

- **Password Hashing (`backend/src/services/shared/authService.ts`):** Uses `argon2.argon2id` (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`). Phase 1 user lookup and Phase 2 Argon2id CPU verification execute cleanly **outside** DB transactions so login bursts never hold Postgres connections idle.
- **Account Lockout & Epoch Revocation (`authService.ts`, `authMiddleware.ts`):** Tracks invalid login attempts (`locked_until` -> HTTP `423 ACCOUNT_LOCKED`), respects `is_active`, and checks `s.session_epoch === event_state.session_epoch` for instant global session invalidation.
- **Session Storage & Cookies (`authRoutes.ts`, `authMiddleware.ts`):** Cookie `od_session` is `httpOnly: true`, `sameSite: 'lax'`, `secure: env.NODE_ENV === 'production' && env.FRONTEND_ORIGIN.startsWith('https://')`; DB stores SHA-256 `token_hash` only. Short-lived `sessionCache` (4s TTL) is explicitly flushed on logout, user disable/delete, event resets, and state transitions.
- **CSRF Protection (`backend/src/middleware/csrfMiddleware.ts` & `authMiddleware.ts`):** Non-safe HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) enforce origin validation in production AND compare request header `x-csrf-token` against per-session `csrfToken` (`403 CSRF_INVALID`).
- **Environment Hardening (`backend/src/config/env.ts`):** Rejects startup in `NODE_ENV=production` if `SESSION_SECRET` starts with `dev_only_secret`, enforces `min(32)` secret length, and loads `.env` without exposing secrets to frontend bundles (`vite.config.ts` / `dist`).

---

## 2. Authorization (RBAC), Media Access & Data Isolation

- **Role Enforcements (`authMiddleware.ts`, `rbacMiddleware.ts`):** Strict separation between `TEAM`, `JUDGE`, `ADMIN`, and `SUPER_ADMIN`. `/admin/*` and `/super-admin/*` routes enforce role guards and self-lockout protection (`QA-AUTH-01..06`, `QA-RESET-01`, `SEC-07`, `SEC-08`).
- **Round 3 Secret Isolation (`round3Service.ts`, `mediaRoutes.ts`):** `getRound3ParticipantDossiers` queries only non-secret columns, omitting `r3_answer_keys`. `/api/v1/media/private/:assetId` rejects `is_r3_secret` overlays/originals until Round 3 enters `REVEAL`/`FINALIZED`, blocks `r1.reference_asset_id` for `TEAM` (`403 PROJECTOR_ONLY_ASSET`), and phase-locks R3 competition media until Round 3 activates.
- **Display Portal Isolation (`mediaRoutes.ts`):** `/api/v1/media/display/:assetId` denies unauthenticated requests (`403 DISPLAY_MEDIA_LOCKED`) unless the asset matches the currently active `projector_scene` (`R1_REFERENCE_15S`, `R3_EVIDENCE_REVEAL` after close, `R4_VILLAIN_REVEAL` approved pitch).
- **Round 5 Question/Media Guard (`round5Routes.ts`, `round5Service.ts`, `mediaRoutes.ts`):** Enforces `finalistsOnly: true`, strips `correct_answer_json` / `accepted_aliases_json`, restricts Quantum Oracle hints strictly to unlocked `revealed_question_ids`, and blocks locked gate media (`403 GATE_LOCKED`).

---

## 3. Input Validation, HTTP Headers & Rate Limiting

- **Request Validation (`backend/src/app.ts`, route schemas):** `express.json({ limit: '64kb' })` caps payload memory; every write route validates input with Zod `.strict()` schemas rejecting unknown fields (`400`/`422`).
- **Security Headers (`backend/src/app.ts`, `Caddyfile`):** `helmet` enforces strict CSP (`defaultSrc 'self'`, `scriptSrc 'self'`, `objectSrc 'none'`, `frameAncestors 'none'`); Caddy adds `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- **Upload Hygiene & EXIF Stripping:** Admin uploads enforce Multer limits, sharp image transcoding with metadata stripping (`exif_stripped = TRUE` verified by `SEC-02`/`rehearsalE2E.ts`), and path resolution inside configured `UPLOAD_ROOT`.
- **Bounded Memory Rate Limiting (`backend/src/middleware/rateLimitMiddleware.ts`):** Uses a `MAX_BUCKET_ENTRIES = 10_000` LRU-evicting `Map` so spoofed `X-Forwarded-For` headers cannot grow memory unboundedly. Keyed by `authUser` for authenticated endpoints and high-capacity NAT-safe IP bucket (`capacity: 1200`, `refillPerSec: 40`) on `/auth/login`, verified under `200 VUs` sharing one single NAT IP (`0` false `429` blocks; rapid single-user flood bursts throttled cleanly with `429 RATE_LIMITED`).

---

## 4. Database Concurrency, Ledger & Audit Immutability

- **Parametric Queries:** 100% parameterized `pg` queries (`$1, $2, ...`) — zero string concatenation of user input in SQL.
- **Transactional Integrity:** Append-only `score_entries` (`supersedes_entry_id`) preserves historical auditability; Round 1 uses `Idempotency-Key` + `FOR UPDATE`; Round 4 enforces unique `(pitch_id, voter_user_id)`; Round 5 advisory locking (`555001` / `555002`) guarantees single atomic Champion crowning without `40P01` deadlocks.
- **Hash-Chained Audit Log (`backend/src/services/shared/auditService.ts`):** Uses `pg_advisory_xact_lock(900001)` + canonical JSON SHA-256 chaining (`prev_hash` -> `entry_hash`), verified end-to-end across both live rehearsals (`118` entries in `rehearsal_run_3`) and integration tests.

---

## 5. Production Dependency Vulnerability Audit (`npm audit --omit=dev`)

| Workspace | Package | Severity | Advisories / CVE Scope | Live Exposure & Mitigation |
|---|---|---|---|---|
| **backend** | `sharp <=0.35.5-rc.1` | High | `libvips`/`libheif`/`librsvg` upstream advisories (`GHSA-f88m-g3jw-g9cj`, `GHSA-rgj7-g3m4-5g8c`, `GHSA-wq5f-xc86-pv6w`) | **Mitigated:** Image upload/processing endpoints are strictly gated behind `ADMIN`/`SUPER_ADMIN` RBAC; untrusted participants cannot upload arbitrary images/SVGs. Upgrade to `sharp@0.35.6+` planned post-event (breaking major bump). |
| **backend** | `zod <4.6.6` | High | Memory exhaustion on oversized unconstrained collections (`GHSA-mrhx-c7xc-m3w5`) | **Mitigated:** `app.ts` enforces global `64kb` JSON limit and route schemas enforce explicit `.max(...)` bounds on strings and arrays. Upgrade to `zod@4.x` planned post-event. |
| **frontend** | `react-router` / `react-router-dom` (`6.28.1`) | 1 Moderate, 1 High | Open redirect via backslash/tab in `redirect()`/`<Link>` (`CVE-2025-68470`, `CVE-2026-53669`), SSR hydration (`GHSA-337j-9hxr-rhxg`), `matchPath` ReDoS | **Mitigated:** App is a client-side Vite SPA (SSR hydration N/A), routes in `App.tsx` are fixed static strings without wildcard regexes or user-controlled redirect URLs. Upgrade to `react-router-dom@7.x` planned post-event. |
