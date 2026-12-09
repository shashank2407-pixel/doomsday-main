# ROUND-BY-ROUND TEST REPORT

Tested across two complete isolated 10-session browser rehearsals (`--pass=1` and `--pass=2`) plus Vitest integration suites.

---

## Round 1 — Assemble the Scene (Visual Reconstruction)
- **Administrative Setup:** Uploaded EXIF-tagged `r1-ref-rehearsal.png` via `/admin` → **CMS & Media Assets**. Verified UUID auto-fill, linked Reference Image (`LINKED ✓`), confirmed thumbnail preview rendered, verified EXIF metadata stripped on disk (`meta.exif === undefined`), and confirmed persistence after `page.reload()`.
- **Public Display:** Transitioned `SETUP → READY → ROUND_INTRO → ROUND_ACTIVE`. Confirmed `/display` automatically switched to `R1_REFERENCE_15S` with server-synced `15s REMAINING` progress bar and visible image (`naturalWidth > 0`). Tested Admin `Flash 15s Reference Now` button replay.
- **Participant Tests (All 5 Teams):** Confirmed `<10` char prompt keeps submit disabled. Submitted distinct prompts concurrently across `DOOM-TEST-01`..`05`; confirmed SHA-256 lock receipt, persistence on `page.reload()`, and `409 ALREADY_LOCKED` on duplicate submit.
- **Judge & Scoring Tests:** Confirmed `ROUND_LOCKED` / `EVALUATION` automatically assigned shuffled `ENTRY-01`..`05` blind aliases (zero `team_code`/`team_name` leaked). Admin uploaded 5 generated PNGs (`r1-gen-1..5.png`). Both `Judge 1` and `Judge 2` scored all 5 entries; verified locked score overwrite returned `409 SCORE_LOCKED`. Published `RESULTS` without manual aggregation and verified averaged scores (`95, 83, 74, 64, 53`) matched `score_entries`, `/judge`, and `/display`.
- **Status:** **PASS**

---

## Round 2 — JARVIS Gone Rogue (Ultron Interrogation)
- **Administrative Setup:** Created Batch #1 (`240s`) and assigned all 5 squads (`DOOM-TEST-01`..`05`) with secret target phrase & 3 forbidden words (`iron,tony,stark`).
- **Participant & Timer Tests:** Verified `ROUND_ACTIVE` auto-started Batch #1 and switched `/display` to `R2_LIVE_CHAT`. Triggered forbidden word (`"Tony Stark"`) on `DOOM-TEST-05` and verified server-enforced 10s Buzzer Lockout (`423`) + UI countdown. Unlocked Hint Card (`-5 pts`) on `DOOM-TEST-04`. Elicited target phrase on `DOOM-TEST-01..04` (`SOLVED` in speed order `+20 / +16 / +12 / +8`).
- **Judge & Display Sync:** Confirmed `r2_solved` and `r2_buzzer` broadcast on both `event:display` and `event:auth`. Confirmed `Judge 1` R2 tab displayed `4/5 Breached` live telemetry and standings.
- **Status:** **PASS**

---

## Round 3 — Spot the Fake (AI Forensics Lab)
- **Administrative Setup:** Uploaded 3 PNGs (`r3-ev-1.png` AUTHENTIC, `r3-ev-2.png` COMPROMISED, `r3-ev-3.png` COMPROMISED + contradiction explanation), created `DOSSIER-01`, and configured answer keys.
- **Participant & Media Tests:** Verified all 3 evidence images rendered (`complete && naturalWidth > 0`) on all 5 team consoles, verified Optical Zoom (`Zoom in` / `Reset zoom`), classified all records across all 5 teams, verified draft persistence across `page.reload()`, and sealed reports (`Finalize & Lock All`).
- **Judge, Display Reveal & Elimination:** Confirmed `scoreRound3Auto` auto-ran on `EVALUATION` and populated `/judge` R3 Review Queue with rendered images. Judge 1 verified records (`VERIFIED`). Tested `/display` `R3_EVIDENCE_REVEAL` stage rendering. Set Round 3 `advancementCount = 4` and finalized knockout: confirmed `DOOM-TEST-05` moved to `ELIMINATED_MULTIVERSE` (`Welcome to The Multiverse` spectator view).
- **Status:** **PASS**

---

## Round 4 — Doom's Villain Forge
- **Participant & Multiverse Jury:** Active teams `DOOM-TEST-01..04` registered 30s problem pitches; eliminated team `DOOM-TEST-05` rendered spectator/jury voting mode without pitch creation form.
- **Voting, Forge & Comeback Restore:** Admin opened voting on Pitch #1. Confirmed self-voting blocked for `DOOM-TEST-01`, while `DOOM-TEST-02..05` and both Judges (`Judge 1`, `Judge 2` via `/judge` R4 tab) cast panel/hall votes. Admin ran `Forge Villain`, `Doom +1`, `Approve Reveal`, and projected `R4_VILLAIN_REVEAL` (`DOOM'S VILLAIN GALLERY`). Super Admin tested `Multiverse Comeback Restore` bringing `DOOM-TEST-05` back as eligible for Round 5.
- **Status:** **PASS**

---

## Round 5 — The Doomsday Vault Finale
- **Administrative Setup:** Configured Gates 1–5 with image Gate 1 (`r5-g1-frame.png`), text Gate 2, WAV audio Gate 3 (`r5-g3-signal.wav`), timeline sort Gate 4 (`["e1","e2","e3"]`), and master cipher Gate 5 (`DOOMSDAY`).
- **Gameplay, Strategy & Media Tests:** Verified Gate 1 PNG rendered (`naturalWidth > 0`) and Gate 3 `<audio>` fetched HTTP `200`. Verified `AEGIS FIREWALL` (`35 EN`), wrong-answer cooldown & `+5 EN` gain on `DOOM-TEST-02`, Admin Doom Decree `Trigger LIGHTS OUT` (`.lights-out-decree` active on team UI & projector banner), and timeline reordering buttons on Gate 4.
- **Completion & Leaderboard:** `DOOM-TEST-01` breached Gate 5 first, triggering `DOOMSDAY VAULT BREACHED — CHAMPION!`, Judge R5 Champion status + Gate Progress Matrix (`5 SOLVED`), `/display` `CHAMPION_REVEAL`, `COMPLETED` status, and closed `CountdownBadge` (`COMPLETED`). Pass 2 concluded with `KEEP_STAFF` factory reset returning `event_state` to `SETUP` with `0` teams/scores left while keeping all 4 staff accounts active.
- **Status:** **PASS**
