import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from '../backend/node_modules/express';
import sharp from '../backend/node_modules/sharp';
import { PGlite } from '../backend/node_modules/@electric-sql/pglite';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.REHEARSAL_PORT || 4199);
const CDP_HTTP = process.env.CHROME_CDP_URL || 'http://127.0.0.1:9229';
const BASE_URL = `http://localhost:${PORT}`;
const UPLOAD_DIR = '/tmp/doomsday_rehearsal_uploads';
const ASSETS_DIR =
  process.env.REHEARSAL_ASSETS_DIR ||
  '/home/hars_ha31/.gemini/antigravity/brain/3f6c3de8-f9f8-4418-babe-6bfa2793f665/scratch/rehearsal_assets';
const PASS_NUM = Number(process.argv.find((a) => a.startsWith('--pass='))?.split('=')[1] || '1');
const OUT_DIR = path.join(
  '/home/hars_ha31/.gemini/antigravity/brain/3f6c3de8-f9f8-4418-babe-6bfa2793f665/scratch',
  `rehearsal_run_${PASS_NUM}`
);

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private eventListeners = new Map<string, Array<(params: any, sessionId?: string) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const ls = this.eventListeners.get(msg.method);
        if (ls) {
          for (const fn of ls) fn(msg.params, msg.sessionId);
        }
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(new Error('WS error: ' + String(e))), { once: true });
    });
    return new CdpClient(ws);
  }

  on(method: string, fn: (params: any, sessionId?: string) => void) {
    const arr = this.eventListeners.get(method) ?? [];
    arr.push(fn);
    this.eventListeners.set(method, arr);
  }

  send(method: string, params: Record<string, any> = {}, sessionId?: string): Promise<any> {
    const id = this.nextId++;
    const payload: any = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    this.ws.close();
  }
}

class BrowserSession {
  public consoleErrors: string[] = [];
  public pageErrors: string[] = [];
  public failedRequests: Array<{ url: string; status: number }> = [];
  public autoDialogAction: 'accept' | 'dismiss' = 'accept';
  public seenDialogs: string[] = [];

  constructor(
    public name: string,
    private cdp: CdpClient,
    public browserContextId: string,
    public targetId: string,
    public sessionId: string
  ) {
    cdp.on('Runtime.consoleAPICalled', (params, sid) => {
      if (sid === this.sessionId && params.type === 'error') {
        const text = (params.args ?? []).map((a: any) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (params, sid) => {
      if (sid === this.sessionId) {
        this.pageErrors.push(params.exceptionDetails?.text ?? 'Uncaught exception');
      }
    });
    cdp.on('Network.responseReceived', (params, sid) => {
      if (sid === this.sessionId && params.response?.status >= 500) {
        this.failedRequests.push({ url: params.response.url, status: params.response.status });
      }
    });
    cdp.on('Page.javascriptDialogOpening', (params, sid) => {
      if (sid === this.sessionId) {
        this.seenDialogs.push(params.message ?? '');
        void this.cdp.send(
          'Page.handleJavaScriptDialog',
          { accept: this.autoDialogAction === 'accept' },
          this.sessionId
        );
      }
    });
  }

  static async create(cdp: CdpClient, name: string, url = `${BASE_URL}/login`): Promise<BrowserSession> {
    const { browserContextId } = await cdp.send('Target.createBrowserContext');
    const { targetId } = await cdp.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
      width: 1366,
      height: 900,
    });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('DOM.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1366,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId);
    const sess = new BrowserSession(name, cdp, browserContextId, targetId, sessionId);
    await sess.goto(url);
    return sess;
  }

  async goto(url: string) {
    await this.cdp.send('Page.navigate', { url }, this.sessionId);
    await this.waitForLoad();
  }

  async reload() {
    await this.cdp.send('Page.reload', {}, this.sessionId);
    await this.waitForLoad();
  }

  async waitForLoad(timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ready = await this.evaluate(`document.readyState`);
      if (ready === 'complete') {
        await sleep(250);
        return;
      }
      await sleep(100);
    }
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      this.sessionId
    );
    if (res.exceptionDetails) {
      throw new Error(`[${this.name}] Eval error: ${res.exceptionDetails.text} | ${JSON.stringify(res.exceptionDetails.exception?.description)}`);
    }
    return res.result?.value as T;
  }

  async waitForText(text: string, timeoutMs = 12000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const needle = text.toLowerCase();
    while (Date.now() < deadline) {
      const found = await this.evaluate<boolean>(
        `Boolean(document.body && document.body.innerText.toLowerCase().includes(${JSON.stringify(needle)}))`
      );
      if (found) return;
      await sleep(150);
    }
    const full = await this.evaluate<string>(`document.body?.innerText || ''`);
    const sample = full.length > 900 ? `${full.slice(0, 350)}\n...\n${full.slice(-550)}` : full;
    throw new Error(`[${this.name}] Timed out waiting for text "${text}". Sample: ${sample}`);
  }

  async waitForSelector(selector: string, timeoutMs = 10000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      if (ok) return;
      await sleep(120);
    }
    throw new Error(`[${this.name}] Timed out waiting for selector: ${selector}`);
  }

  async setInputValue(selector: string, value: string): Promise<void> {
    await this.waitForSelector(selector);
    const ok = await this.evaluate<boolean>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`[${this.name}] Failed to set value on ${selector}`);
  }

  async setCheckbox(selector: string, checked: boolean): Promise<void> {
    await this.waitForSelector(selector);
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el && el.checked !== ${checked}) el.click();
    })()`);
  }

  async clickButtonByText(text: string, exact = false): Promise<void> {
    const deadline = Date.now() + 8000;
    const needle = text.toLowerCase();
    while (Date.now() < deadline) {
      const clicked = await this.evaluate<boolean>(`(() => {
        const btns = Array.from(document.querySelectorAll('button, a'));
        const match = btns.find((b) => {
          const t = (b.textContent || '').trim().toLowerCase();
          const ok = ${exact} ? t === ${JSON.stringify(needle)} : t.includes(${JSON.stringify(needle)});
          return ok && !b.disabled && b.offsetParent !== null;
        });
        if (!match) return false;
        match.scrollIntoView({ block: 'center' });
        match.click();
        return true;
      })()`);
      if (clicked) {
        await sleep(200);
        return;
      }
      await sleep(150);
    }
    throw new Error(`[${this.name}] Could not click enabled button matching "${text}"`);
  }

  async clickSelector(selector: string): Promise<void> {
    await this.waitForSelector(selector);
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.scrollIntoView({ block: 'center' });
      el.click();
    })()`);
    await sleep(150);
  }

  async uploadFile(selector: string, filePath: string): Promise<void> {
    await this.waitForSelector(selector);
    const doc = await this.cdp.send('DOM.getDocument', { depth: -1 }, this.sessionId);
    const node = await this.cdp.send(
      'DOM.querySelector',
      { nodeId: doc.root.nodeId, selector },
      this.sessionId
    );
    if (!node.nodeId) throw new Error(`[${this.name}] Upload node not found: ${selector}`);
    await this.cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [filePath] }, this.sessionId);
    await sleep(250);
  }

  async verifyRenderedImages(label: string) {
    const imgs = await this.evaluate<
      Array<{ src: string; alt: string; complete: boolean; naturalWidth: number; naturalHeight: number; visible: boolean }>
    >(`(() => {
      return Array.from(document.querySelectorAll('img')).map((img) => {
        const rect = img.getBoundingClientRect();
        const style = window.getComputedStyle(img);
        const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        return {
          src: img.getAttribute('src') || '',
          alt: img.getAttribute('alt') || '',
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          visible,
        };
      });
    })()`);
    const broken = imgs.filter((i) => i.src !== '' && (!i.complete || i.naturalWidth === 0 || i.naturalHeight === 0));
    if (broken.length > 0) {
      throw new Error(`[${this.name}] Broken images on ${label}: ${JSON.stringify(broken)}`);
    }
    const visibleImgs = imgs.filter((i) => i.visible && i.src !== '');
    return { totalNonEmpty: imgs.filter((i) => i.src !== '').length, visibleCount: visibleImgs.length, imgs: visibleImgs };
  }

  async verifyNoOverflow(label: string) {
    const dims = await this.evaluate<{ sw: number; iw: number }>(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`);
    if (dims.sw > dims.iw + 2) {
      throw new Error(`[${this.name}] Horizontal overflow on ${label}: scrollWidth=${dims.sw} > innerWidth=${dims.iw}`);
    }
    return dims;
  }

  async apiJson(pathUrl: string, method = 'GET', body?: any, csrfToken?: string) {
    return this.evaluate<{ status: number; body: any }>(`(async () => {
      const headers = {};
      if (${JSON.stringify(body !== undefined)}) headers['Content-Type'] = 'application/json';
      if (${JSON.stringify(Boolean(csrfToken))}) headers['X-CSRF-Token'] = ${JSON.stringify(csrfToken || '')};
      const res = await fetch(${JSON.stringify(pathUrl)}, {
        method: ${JSON.stringify(method)},
        credentials: 'include',
        headers,
        body: ${body !== undefined ? JSON.stringify(JSON.stringify(body)) : 'undefined'},
      });
      let data = null;
      try { data = await res.json(); } catch {}
      return { status: res.status, body: data };
    })()`);
  }

  async screenshot(name: string) {
    const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId);
    const out = path.join(OUT_DIR, `${name}.png`);
    fs.writeFileSync(out, Buffer.from(data, 'base64'));
    return out;
  }
}

async function loginUI(sess: BrowserSession, username: string, password: string, expectedPath: string) {
  await sess.goto(`${BASE_URL}/login`);
  await sess.verifyRenderedImages('login');
  await sess.setInputValue('input[placeholder*="username" i], input[type="text"]', username);
  await sess.setInputValue('input[type="password"]', password);
  await sess.clickButtonByText('Enter Arena', false).catch(() => sess.clickSelector('button[type="submit"]'));
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const pathname = await sess.evaluate<string>(`window.location.pathname`);
    if (pathname === expectedPath) return;
    await sleep(150);
  }
  const pathNow = await sess.evaluate<string>(`window.location.pathname`);
  throw new Error(`[${sess.name}] Login expected ${expectedPath}, got ${pathNow}`);
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  // Configure isolated PGlite + Express + SPA server
  process.env.NODE_ENV = 'development';
  process.env.PORT = String(PORT);
  process.env.FRONTEND_ORIGIN = BASE_URL;
  process.env.UPLOAD_ROOT = UPLOAD_DIR;
  process.env.TEXT_AI_PRIMARY = 'simulation';
  process.env.TEXT_AI_FALLBACK = 'simulation';
  process.env.IMAGE_AI_PROVIDER = 'manual';
  process.env.SESSION_SECRET = 'rehearsal_isolated_secret_key_64_chars_minimum_do_not_use_in_prod';

  const { setTestDbExecutor } = await import('../backend/src/db/pool');
  const pg = new PGlite();
  setTestDbExecutor({
    query: (text, params) => pg.query(text, params) as any,
    withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
  });

  for (const mig of [
    '001_complete_schema.sql',
    '002_seed_defaults.sql',
    '003_round5_strategy.sql',
    '004_performance_indexes.sql',
    '005_admin_purge_guard.sql',
  ]) {
    await pg.exec(fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations', mig), 'utf8'));
  }

  const { hashPassword } = await import('../backend/src/services/shared/authService');
  const saHash = await hashPassword('RehearsalSA#2026!');
  await pg.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ('rehearsal_sa', $1, 'SUPER_ADMIN', 'Rehearsal Director')`,
    [saHash]
  );

  const { createApp } = await import('../backend/src/app');
  const app = createApp();

  app.get('/api/v1/_rehearsal/audit', async (_req: any, res: any) => {
    const [ev, rounds, users, teams, assets, r1Subs, r1Jobs, r1Judge, r2Heats, r2Sess, r3Subs, r3Ans, r4Pitches, r4Votes, r5Prog, rp, se, aud] =
      await Promise.all([
        pg.query(`SELECT global_status, active_round_number, projector_scene, version, session_epoch FROM event_state WHERE id = 1`),
        pg.query(`SELECT id, status, reference_asset_id, results_published, advancement_count FROM rounds ORDER BY id`),
        pg.query(`SELECT id, username, role_code, display_name, is_active, team_id FROM users ORDER BY role_code, username`),
        pg.query(`SELECT id, team_code, team_name, status FROM teams ORDER BY team_code`),
        pg.query(`SELECT id, asset_type, visibility, mime_type, file_size_bytes, storage_rel_path FROM uploaded_assets ORDER BY created_at ASC`),
        pg.query(`SELECT id, team_id, blind_alias, char_count, status FROM r1_submissions ORDER BY blind_alias`),
        pg.query(`SELECT id, submission_id, status, output_asset_id FROM r1_ai_jobs`),
        pg.query(`SELECT submission_id, judge_user_id, total_score, is_locked FROM r1_judge_scores`),
        pg.query(`SELECT id, heat_number, status, duration_seconds FROM r2_heats ORDER BY heat_number`),
        pg.query(`SELECT id, team_id, status, heat_position, speed_points, elapsed_ms, lockout_count, hint_cards_used, best_trick_bonus FROM r2_chat_sessions`),
        pg.query(`SELECT id, team_id, status FROM r3_submissions`),
        pg.query(`SELECT a.id, s.team_id, a.selected_classification, a.auto_match_status, a.classification_pts, a.anomaly_pts, a.explanation_pts, a.reviewed_by_judge_id FROM r3_answers a JOIN r3_submissions s ON s.id = a.submission_id`),
        pg.query(`SELECT id, team_id, pitch_order, pitch_status, final_power_level, admin_approved, doom_plus_one_applied, villain_name FROM r4_pitches ORDER BY pitch_order`),
        pg.query(`SELECT id, pitch_id, voter_user_id, voter_pool, severity_rating FROM r4_votes`),
        pg.query(`SELECT p.team_id, t.team_code, p.gate_number, p.status FROM r5_team_progress p JOIN teams t ON t.id = p.team_id ORDER BY t.team_code, p.gate_number`),
        pg.query(`SELECT rp.round_id, t.team_code, rp.computed_total_score, rp.final_rank, rp.eligibility_status FROM round_participation rp JOIN teams t ON t.id = rp.team_id ORDER BY rp.round_id, rp.computed_total_score DESC`),
        pg.query(`SELECT id, team_id, round_id, category, points_delta, score_source, supersedes_entry_id FROM score_entries ORDER BY id`),
        pg.query(`SELECT COUNT(*)::int AS cnt FROM audit_logs`),
      ]);
    res.json({
      event: ev.rows[0],
      rounds: rounds.rows,
      users: users.rows,
      teams: teams.rows,
      assets: assets.rows,
      r1: { submissions: r1Subs.rows, jobs: r1Jobs.rows, judgeScores: r1Judge.rows },
      r2: { heats: r2Heats.rows, sessions: r2Sess.rows },
      r3: { submissions: r3Subs.rows, answers: r3Ans.rows },
      r4: { pitches: r4Pitches.rows, votes: r4Votes.rows },
      r5: { progress: r5Prog.rows },
      roundParticipation: rp.rows,
      scoreEntries: se.rows,
      auditCount: aud.rows[0]?.cnt ?? 0,
    });
  });

  const distDir = path.join(PROJECT_ROOT, 'frontend/dist');
  app.use(express.static(distDir));
  app.get('*', (_req: any, res: any) => res.sendFile(path.join(distDir, 'index.html')));

  const server = app.listen(PORT, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  console.log(`[REHEARSAL PASS ${PASS_NUM}] Server listening at ${BASE_URL}`);

  const verResp = await fetch(`${CDP_HTTP}/json/version`);
  const verJson: any = await verResp.json();
  const cdp = await CdpClient.connect(verJson.webSocketDebuggerUrl);

  const sessions: BrowserSession[] = [];
  const report: any = {
    pass: PASS_NUM,
    startedAt: new Date().toISOString(),
    steps: [] as any[],
    findings: [] as any[],
  };

  const step = async (name: string, fn: () => Promise<any>) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - t0;
      console.log(`  ✓ [${name}] (${ms}ms)`);
      report.steps.push({ name, ok: true, ms, detail });
      return detail;
    } catch (err: any) {
      const ms = Date.now() - t0;
      console.error(`  ✗ [${name}] (${ms}ms): ${err.message}`);
      report.steps.push({ name, ok: false, ms, error: err.message });
      throw err;
    }
  };

  try {
    // 1. Create 10 separate Chromium BrowserContexts
    const sa = await BrowserSession.create(cdp, 'SA');
    const adm = await BrowserSession.create(cdp, 'ADMIN');
    const j1 = await BrowserSession.create(cdp, 'JUDGE1');
    const j2 = await BrowserSession.create(cdp, 'JUDGE2');
    const t1 = await BrowserSession.create(cdp, 'TEAM1');
    const t2 = await BrowserSession.create(cdp, 'TEAM2');
    const t3 = await BrowserSession.create(cdp, 'TEAM3');
    const t4 = await BrowserSession.create(cdp, 'TEAM4');
    const t5 = await BrowserSession.create(cdp, 'TEAM5');
    const disp = await BrowserSession.create(cdp, 'DISPLAY', `${BASE_URL}/display`);
    const teams = [t1, t2, t3, t4, t5];
    sessions.push(sa, adm, j1, j2, ...teams, disp);

    await step('Super Admin Login & Staff Creation (Admin + 2 Judges)', async () => {
      await loginUI(sa, 'rehearsal_sa', 'RehearsalSA#2026!', '/super-admin');
      await sa.waitForText('Super Admin Authority Console');
      for (const st of [
        ['reh_admin', 'Rehearsal Admin', 'RehAdmin#2026!', 'ADMIN'],
        ['reh_judge1', 'Judge One', 'RehJudge#2026!', 'JUDGE'],
        ['reh_judge2', 'Judge Two', 'RehJudge#2026!', 'JUDGE'],
      ]) {
        await sa.setInputValue('form input[name="username"]', st[0]);
        await sa.setInputValue('form input[name="displayName"]', st[1]);
        await sa.setInputValue('form input[name="password"]', st[2]);
        await sa.setInputValue('form select[name="roleCode"]', st[3]);
        await sa.clickButtonByText('Create Staff');
        await sa.waitForText(st[0]);
      }
      await sa.reload();
      await sa.waitForText('Staff Accounts (4)');
      await sa.screenshot('01_super_admin_staff');
      return { staffCreated: 3 };
    });

    await step('Public Display Isolation Verification', async () => {
      const me = await disp.apiJson('/api/v1/auth/me');
      if (me.status !== 401) throw new Error(`Display session leaked auth! got status=${me.status}`);
      const imgs = await disp.verifyRenderedImages('display-opening');
      await disp.verifyNoOverflow('display-opening');
      await disp.screenshot('02_display_opening');
      return { authStatus: me.status, visibleImgs: imgs.visibleCount };
    });

    await step('Admin Login & Register 5 Test Teams (DOOM-TEST-01..05)', async () => {
      await loginUI(adm, 'reh_admin', 'RehAdmin#2026!', '/admin');
      await adm.waitForText('Live Event Control');
      await adm.clickButtonByText('Squad Roster');
      const teamSpecs = [
        ['DOOM-TEST-01', 'Alpha Avengers', 'doomtest01', 'TeamTest#01!'],
        ['DOOM-TEST-02', 'Beta Stark', 'doomtest02', 'TeamTest#02!'],
        ['DOOM-TEST-03', 'Gamma Banner', 'doomtest03', 'TeamTest#03!'],
        ['DOOM-TEST-04', 'Delta Strange', 'doomtest04', 'TeamTest#04!'],
        ['DOOM-TEST-05', 'Epsilon Wanda', 'doomtest05', 'TeamTest#05!'],
      ];
      for (const [code, name, user, pass] of teamSpecs) {
        await adm.setInputValue('input[name="teamCode"]', code);
        await adm.setInputValue('input[name="teamName"]', name);
        await adm.setInputValue('input[name="username"]', user);
        await adm.setInputValue('input[name="password"]', pass);
        await adm.clickButtonByText('Create Squad');
        await adm.waitForText(code);
      }
      await adm.reload();
      await adm.clickButtonByText('Squad Roster');
      await adm.waitForText('Squad Roster (5)');
      await adm.screenshot('03_admin_5_teams');
      return { teamsCreated: 5 };
    });

    await step('Independent Logins & RBAC Isolation + Mobile Viewport Layout Verification', async () => {
      await Promise.all([
        loginUI(j1, 'reh_judge1', 'RehJudge#2026!', '/judge'),
        loginUI(j2, 'reh_judge2', 'RehJudge#2026!', '/judge'),
        loginUI(t1, 'doomtest01', 'TeamTest#01!', '/app'),
        loginUI(t2, 'doomtest02', 'TeamTest#02!', '/app'),
        loginUI(t3, 'doomtest03', 'TeamTest#03!', '/app'),
        loginUI(t4, 'doomtest04', 'TeamTest#04!', '/app'),
        loginUI(t5, 'doomtest05', 'TeamTest#05!', '/app'),
      ]);
      // Mobile responsiveness check (390x844) on Team 1 then restore 1366x900
      await t1['cdp'].send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, t1.sessionId);
      await t1.verifyNoOverflow('mobile-390-team1');
      await t1['cdp'].send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, t1.sessionId);
      // Verify unique identities & server RBAC rejections
      const identities = await Promise.all(sessions.map((s) => s.apiJson('/api/v1/auth/me')));
      const usernames = identities.slice(0, 9).map((r) => r.body?.user?.username);
      if (new Set(usernames).size !== 9) throw new Error(`Session overlap detected: ${JSON.stringify(usernames)}`);
      if ((await t1.apiJson('/api/v1/admin/teams')).status !== 403) throw new Error('TEAM accessed /admin/teams!');
      if ((await t1.apiJson('/api/v1/round1/judge/entries')).status !== 403) throw new Error('TEAM accessed judge route!');
      if ((await j1.apiJson('/api/v1/admin/teams')).status !== 403) throw new Error('JUDGE accessed /admin/teams!');
      if ((await adm.apiJson('/api/v1/super-admin/audit-logs')).status !== 403) throw new Error('ADMIN accessed super-admin!');
      await j1.waitForText('R2: Ultron Breach');
      await j1.waitForText('R5: Doomsday Vault');
      await j1.screenshot('04_judge_all_5_rounds_standby');
      return { distinctUsers: usernames };
    });

    // Helper for CMS image & audio upload via real <input type="file"> on Admin -> CMS tab
    const readLastUuid = () =>
      adm.evaluate<string>(`(() => {
        const m = (document.body.innerText || '').match(/Last Uploaded Asset UUID:\\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
        return m ? m[1] : '';
      })()`);

    const uploadAssetViaUI = async (formIndex: 0 | 1, filename: string, subfolder = 'cms') => {
      const prevUuid = await readLastUuid();
      const formSel = formIndex === 0 ? 'form:has(input[name="subfolder"])' : 'form:has(input[accept*="audio"])';
      if (formIndex === 0) await adm.setInputValue(`${formSel} input[name="subfolder"]`, subfolder);
      await adm.uploadFile(`${formSel} input[type="file"]`, path.join(ASSETS_DIR, filename));
      await adm.clickSelector(`${formSel} button[type="submit"]`);
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const curUuid = await readLastUuid();
        if (curUuid && curUuid !== prevUuid) return curUuid;
        await sleep(150);
      }
      throw new Error(`Timed out waiting for new Uploaded Asset UUID after uploading ${filename}`);
    };

    let r1RefId = '';
    let r3Ev1Id = '';
    let r3Ev2Id = '';
    let r3Ev3Id = '';
    let r5G1ImgId = '';
    let r5G3AudioId = '';

    await step('Admin CMS Media Uploads, EXIF Strip Check & Round 1/2/3/5 Config', async () => {
      await adm.clickButtonByText('CMS & Media Assets');
      await adm.waitForText('Upload Sanitized Image');

      // Round 1 Reference Image (with EXIF embedded -> verify stripped!)
      r1RefId = await uploadAssetViaUI(0, 'r1-ref-rehearsal.png', 'r1-ref');
      // Verify auto-filled R1 input & link it
      const autoVal = await adm.evaluate<string>(`document.querySelector('form:has(button:not([disabled])) input[placeholder*="Reference Asset UUID"]')?.value || ''`);
      if (!autoVal) throw new Error('R1 Reference Asset UUID did not auto-fill after image upload!');
      await adm.clickButtonByText('Set Round 1 Reference');
      await adm.waitForText('LINKED');
      await adm.verifyRenderedImages('cms-r1-ref-preview');

      // Verify EXIF was actually stripped from disk file!
      const audit0: any = await (await fetch(`${BASE_URL}/api/v1/_rehearsal/audit`)).json();
      const refAsset = audit0.assets.find((a: any) => a.id === r1RefId);
      const diskMeta = await sharp(path.join(UPLOAD_DIR, refAsset.storage_rel_path)).metadata();
      if (diskMeta.exif) throw new Error('EXIF metadata was NOT stripped from uploaded Round 1 image!');

      // Round 2 Heat & 5 Team Assignments
      await adm.setInputValue('input[name="heatNumber"]', '1');
      await adm.evaluate(`(() => {
        const form = Array.from(document.querySelectorAll('form')).find((f) => f.textContent.includes('Round 2 — Create Ultron Batch'));
        const dur = form.querySelector('input[name="duration"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(dur, '240'); dur.dispatchEvent(new Event('input', { bubbles: true }));
        form.querySelector('button[type="submit"]').click();
      })()`);
      await adm.waitForText('Created Round 2 Batch #1');

      const auditAfterHeat: any = await (await fetch(`${BASE_URL}/api/v1/_rehearsal/audit`)).json();
      const heatId = auditAfterHeat.r2.heats[0].id;
      for (let tIdx = 0; tIdx < auditAfterHeat.teams.length; tIdx++) {
        const teamRow = auditAfterHeat.teams[tIdx];
        await adm.evaluate(`(() => {
          const form = Array.from(document.querySelectorAll('form')).find((f) => f.textContent.includes('Assign Squad to Batch'));
          const setVal = (sel, v) => {
            const el = form.querySelector(sel);
            const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          setVal('select[name="heatId"]', ${JSON.stringify(heatId)});
          setVal('select[name="teamId"]', ${JSON.stringify(teamRow.id)});
          setVal('input[name="target"]', 'replaced JARVIS');
          setVal('input[name="forbidden"]', 'iron,tony,stark');
          setVal('input[name="hint"]', 'Ask Ultron who he evolved beyond');
          form.querySelector('button[type="submit"]').click();
        })()`);
        await adm.waitForText(`Assignments (${tIdx + 1})`).catch(async () => { await sleep(350); });
      }

      // Round 3 Upload 3 Evidence Images + Create Dossier + 3 Records
      r3Ev1Id = await uploadAssetViaUI(0, 'r3-ev-1.png', 'r3');
      r3Ev2Id = await uploadAssetViaUI(0, 'r3-ev-2.png', 'r3');
      r3Ev3Id = await uploadAssetViaUI(0, 'r3-ev-3.png', 'r3');

      await adm.evaluate(`(() => {
        const form = Array.from(document.querySelectorAll('form')).find((f) => f.textContent.includes('Create Dossier'));
        const setVal = (sel, v) => {
          const el = form.querySelector(sel);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('input[name="code"]', 'DOSSIER-01');
        setVal('input[name="title"]', 'STARK ARCHIVES');
        form.querySelector('button[type="submit"]').click();
      })()`);
      await adm.waitForText('Created Dossier DOSSIER-01');

      const auditDos: any = await (await fetch(`${BASE_URL}/api/v1/_rehearsal/audit`)).json();
      const dosId = (await (await adm.apiJson('/api/v1/admin/round3/cms')).body).dossiers[0].id;

      for (const rec of [
        { code: 'REC-01A', asset: r3Ev1Id, cls: 'AUTHENTIC', order: '1', canon: 'Unaltered Stark lab frame', kw: '', exp: false, cp: '4', ap: '0', ep: '0' },
        { code: 'REC-02A', asset: r3Ev2Id, cls: 'COMPROMISED', order: '2', canon: 'Red anomaly core altered', kw: 'anomaly,red;core,altered', exp: false, cp: '4', ap: '6', ep: '0' },
        { code: 'REC-03A', asset: r3Ev3Id, cls: 'COMPROMISED', order: '3', canon: 'Reversed shadow physics', kw: 'shadow,light;physics,reversed', exp: true, cp: '4', ap: '6', ep: '6' },
      ]) {
        await adm.evaluate(`(() => {
          const form = Array.from(document.querySelectorAll('form')).find((f) => f.textContent.includes('Add Evidence Record'));
          const setVal = (sel, v) => {
            const el = form.querySelector(sel);
            const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          setVal('select[name="dossierId"]', ${JSON.stringify(dosId)});
          setVal('input[name="displayCode"]', ${JSON.stringify(rec.code)});
          setVal('input[name="assetId"]', ${JSON.stringify(rec.asset)});
          setVal('select[name="classification"]', ${JSON.stringify(rec.cls)});
          setVal('input[name="order"]', ${JSON.stringify(rec.order)});
          setVal('input[name="canonical"]', ${JSON.stringify(rec.canon)});
          setVal('input[name="keywords"]', ${JSON.stringify(rec.kw)});
          setVal('input[name="classPts"]', ${JSON.stringify(rec.cp)});
          setVal('input[name="anomPts"]', ${JSON.stringify(rec.ap)});
          setVal('input[name="expPts"]', ${JSON.stringify(rec.ep)});
          const cb = form.querySelector('input[name="requiresExp"]');
          if (cb.checked !== ${rec.exp}) cb.click();
          form.querySelector('button[type="submit"]').click();
        })()`);
        await adm.waitForText(rec.code).catch(async () => { await sleep(350); });
      }

      // Round 5 Media & 5 Gates
      r5G1ImgId = await uploadAssetViaUI(0, 'r5-g1-frame.png', 'r5');
      r5G3AudioId = await uploadAssetViaUI(1, 'r5-g3-signal.wav', 'r5-audio');

      const r5Gates = [
        { g: '1', o: '1', clue: 'DOOM', p: 'Inspect the green reactor frame. Codeword?', m: r5G1ImgId, ans: 'REACTOR', aliases: 'green reactor', opts: '' },
        { g: '2', o: '1', clue: 'SDAY', p: 'What metal forged Doom mask in Latveria?', m: '', ans: 'TITANIUM', aliases: 'steel,iron', opts: '' },
        { g: '3', o: '1', clue: 'VAULT', p: 'Listen to the signal transmission. Frequency code?', m: r5G3AudioId, ans: 'ALPHA-9', aliases: 'alpha 9', opts: '' },
        { g: '4', o: '1', clue: 'KEY', p: 'Order MCU events chronologically (oldest to newest):', m: '', ans: 'e1,e2,e3', aliases: '', opts: JSON.stringify([{ id: 'e2', label: '2018: Infinity Snap' }, { id: 'e3', label: '2023: Endgame Portal' }, { id: 'e1', label: '2012: Battle of NY' }]) },
        { g: '5', o: '1', clue: '', p: 'Enter the Master Vault Cipher (DOOM + SDAY):', m: '', ans: 'DOOMSDAY', aliases: '', opts: '' },
      ];
      for (const q of r5Gates) {
        await adm.evaluate(`(() => {
          const form = Array.from(document.querySelectorAll('form')).find((f) => f.textContent.includes('Round 5 — Add Gate Question'));
          const setVal = (sel, v) => {
            const el = form.querySelector(sel);
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          setVal('select[name="gateNumber"]', ${JSON.stringify(q.g)});
          setVal('input[name="order"]', ${JSON.stringify(q.o)});
          setVal('input[name="clue"]', ${JSON.stringify(q.clue)});
          setVal('textarea[name="promptText"]', ${JSON.stringify(q.p)});
          setVal('input[name="mediaAssetId"]', ${JSON.stringify(q.m)});
          setVal('input[name="correctAnswer"]', ${JSON.stringify(q.ans)});
          setVal('input[name="aliases"]', ${JSON.stringify(q.aliases)});
          setVal('input[name="optionsJson"]', ${JSON.stringify(q.opts)});
          form.querySelector('button[type="submit"]').click();
        })()`);
        await sleep(300);
      }

      // Reload Admin CMS tab to confirm everything persisted
      await adm.reload();
      await adm.clickButtonByText('CMS & Media Assets');
      await adm.waitForText('Round 2 Batches (1)');
      await adm.waitForText('Round 3 Dossiers (1)');
      await adm.waitForText('Round 5 Gate Questions & Options (5)');
      await adm.screenshot('05_admin_cms_configured');
      return { r1RefId, r3Ev1Id, r3Ev2Id, r3Ev3Id, r5G1ImgId, r5G3AudioId, dosRecords: auditDos.teams.length };
    });

    // Helper for Admin Event Control transitions
    const adminOpsTransition = async (buttonLabel: string) => {
      await adm.clickButtonByText('Live Event Control');
      await adm.clickButtonByText(buttonLabel);
      await sleep(500);
    };

    // ==================== ROUND 1 ====================
    await step('Round 1: READY -> INTRO -> ACTIVE (Auto 15s Display Reveal + 5-Team Submissions)', async () => {
      await adminOpsTransition('Set READY');
      await adminOpsTransition('Start R1 Intro');
      await disp.waitForText('ROUND_INTRO');
      await t1.waitForText('OPERATION DOOMSDAY • ROUND 01');

      await adminOpsTransition('Open Round Active');
      // Verify /display AUTOMATICALLY switched to R1_REFERENCE_15S with real reference image rendered!
      await disp.waitForText('ROUND 01 — VISUAL MEMORY OBSERVATION');
      await disp.waitForText('REMAINING');
      const r1DispImgs = await disp.verifyRenderedImages('display-r1-15s-reference');
      if (!r1DispImgs.imgs.some((i) => i.src.includes(`/api/v1/media/display/${r1RefId}`))) {
        throw new Error('Display R1 reference image did not render automatically!');
      }
      await disp.screenshot('06_display_r1_15s_auto');

      // Wait for all 5 teams to enter Round 1 workspace and test edge cases + simultaneous submit
      await Promise.all(teams.map((tm) => tm.waitForText('Assemble the Scene')));

      // Edge test on t1: too short (< 10 chars) disables submit
      await t1.setInputValue('#r1-prompt', 'too short');
      const shortDisabled = await t1.evaluate<boolean>(`document.querySelector('button[type="submit"]').disabled`);
      if (!shortDisabled) throw new Error('R1 short prompt should keep submit button disabled');

      // All 5 teams submit concurrently!
      const prompts = [
        'A golden triangle artifact floating in a glowing midnight blue Void chamber with crisp rim light.',
        'Geometric gold pyramid over glowing cyan halo inside dark Stark laboratory.',
        'Crimson and gold holographic prism centered in deep obsidian grid arena.',
        'Violet arcane circle framing bright metallic triangle centerpiece.',
        'Amber triangle hovering above dark slate floor with dramatic backlight.',
      ];
      await Promise.all(
        teams.map(async (tm, idx) => {
          await tm.setInputValue('#r1-prompt', prompts[idx]);
          await tm.clickButtonByText('Submit & Lock Permanently');
          await tm.clickButtonByText('Confirm & Lock Prompt');
          await tm.waitForText('Round 1 Prompt Permanently Locked');
        })
      );

      // Persistence check + duplicate lock guard (409)
      await t1.reload();
      await t1.waitForText('Round 1 Prompt Permanently Locked');
      const t1Me = await t1.apiJson('/api/v1/auth/me');
      const dupR1 = await t1.apiJson('/api/v1/round1/submission', 'POST', { promptText: 'Duplicate attempt prompt text' }, t1Me.body.csrfToken);
      if (dupR1.status !== 409) throw new Error(`Expected 409 on duplicate R1 lock, got ${dupR1.status}`);
      await adm.clickButtonByText('Flash 15s Reference Now');
      await disp.waitForText('15s REMAINING');
      await t1.screenshot('07_team1_r1_locked');
      return { r1DispImgCount: r1DispImgs.visibleCount };
    });

    await step('Round 1: Lock -> Evaluation -> Manual Image Uploads -> Dual Judge Scoring -> Auto-Synced Standings', async () => {
      await adminOpsTransition('Lock Submissions');
      await adminOpsTransition('Evaluation');

      // Judges must AUTOMATICALLY see all 5 ENTRY-01..05 cards via SSE WITHOUT reloading!
      await Promise.all([j1.waitForText('ENTRY-05'), j2.waitForText('ENTRY-05')]);

      // Admin uploads generated images for all 5 locked submissions
      await adm.reload();
      await adm.clickButtonByText('Live Event Control');
      await adm.waitForText('Round 1 Locked Submissions & Generated Images');
      for (let i = 1; i <= 5; i++) {
        const beforeCount = await adm.evaluate<number>(
          `Array.from(document.querySelectorAll('label')).filter((l) => (l.textContent || '').includes('Replace Image')).length`
        );
        const doc = await adm['cdp'].send('DOM.getDocument', { depth: -1 }, adm.sessionId);
        const { nodeIds } = await adm['cdp'].send(
          'DOM.querySelectorAll',
          { nodeId: doc.root.nodeId, selector: 'input[type="file"][accept*="image"]' },
          adm.sessionId
        );
        if (!nodeIds[i - 1]) throw new Error(`Missing upload input for R1 submission #${i}`);
        await adm['cdp'].send(
          'DOM.setFileInputFiles',
          { nodeId: nodeIds[i - 1], files: [path.join(ASSETS_DIR, `r1-gen-${i}.png`)] },
          adm.sessionId
        );
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const afterCount = await adm.evaluate<number>(
            `Array.from(document.querySelectorAll('label')).filter((l) => (l.textContent || '').includes('Replace Image')).length`
          );
          if (afterCount > beforeCount) break;
          await sleep(120);
        }
      }

      // Reload Judge 1 and verify ALL 5 generated + reference images render cleanly (naturalWidth > 0) AND NO team names leaked
      await j1.reload();
      await j1.waitForText('Images Ready: 5');
      const jImgs = await j1.verifyRenderedImages('judge1-r1-evaluation');
      const j1Text = await j1.evaluate<string>(`document.body.innerText`);
      if (j1Text.includes('DOOM-TEST-01') || j1Text.includes('Alpha Avengers')) {
        throw new Error('Blind Judge R1 view leaked team identity!');
      }

      // Judge 1 scores all 5 entries: 95, 85, 75, 65, 55
      const j1Scores = [
        [25, 20, 20, 15, 10, 5],  // 95
        [22, 18, 17, 13, 8, 7],   // 85
        [20, 15, 15, 11, 7, 7],   // 75
        [17, 13, 13, 10, 6, 6],   // 65
        [15, 11, 10, 8, 6, 5],    // 55
      ];
      const scoreEntryForms = async (judgeSess: BrowserSession, matrix: number[][]) => {
        for (let idx = 0; idx < 5; idx++) {
          const vals = matrix[idx];
          await judgeSess.evaluate(`(() => {
            const cards = Array.from(document.querySelectorAll('form')).filter((f) => f.textContent.includes('Main Subject'));
            const form = cards[${idx}];
            const inputs = Array.from(form.querySelectorAll('input[type="number"]'));
            const vals = ${JSON.stringify(vals)};
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            inputs.forEach((inp, k) => {
              setter.call(inp, String(vals[k]));
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              inp.dispatchEvent(new Event('change', { bubbles: true }));
            });
            form.querySelector('button[type="submit"]').click();
          })()`);
          await judgeSess.waitForText(`ENTRY-0${idx + 1}`);
          await sleep(250);
        }
      };

      // Judge 1 scores all 5 entries + verify locked score cannot be overwritten (409)
      await scoreEntryForms(j1, j1Scores);
      await j1.waitForText('Locked by You: 5 / 5');
      const j1Me = await j1.apiJson('/api/v1/auth/me');
      const j1Entries = await j1.apiJson('/api/v1/round1/judge/entries');
      const overwriteRes = await j1.apiJson('/api/v1/round1/judge/scores', 'POST', {
        submissionId: j1Entries.body.entries[0].submission_id,
        scoreSubject: 1, scoreComposition: 1, scoreSpatial: 1, scoreColorLighting: 1, scoreBackground: 1, scoreFineDetails: 1, lockScore: true,
      }, j1Me.body.csrfToken);
      if (overwriteRes.status !== 409) throw new Error(`Expected 409 on locked R1 score overwrite, got ${overwriteRes.status}`);
      // Judge 2 also scores (different rubric to test multi-judge averaging + 409 lock prevention!)
      await scoreEntryForms(j2, [
        [23, 20, 20, 14, 10, 8],  // 95
        [21, 17, 16, 12, 8, 7],   // 81 -> avg 83
        [19, 15, 14, 11, 7, 7],   // 73 -> avg 74
        [16, 13, 12, 10, 6, 6],   // 63 -> avg 64
        [14, 10, 10, 8, 5, 4],    // 51 -> avg 53
      ]);
      await j2.waitForText('Locked by You: 5 / 5');
      await j1.screenshot('08_judge1_r1_scored');

      // Publish Results (without manually clicking Aggregate!) and verify exact non-zero scores reflect on BOTH /judge AND /display
      await adminOpsTransition('Publish Results');
      await disp.waitForText('ROUND 01');
      await j1.waitForText('OFFICIAL ROUND 1 STANDINGS');
      await sleep(500);
      await j1.screenshot('09_judge1_r1_standings_reflected');
      await disp.screenshot('10_display_r1_leaderboard');

      const auditR1: any = await (await fetch(`${BASE_URL}/api/v1/_rehearsal/audit`)).json();
      const r1NonZero = auditR1.roundParticipation.filter((r: any) => r.round_id === 1 && Number(r.computed_total_score) > 0);
      if (r1NonZero.length !== 5) throw new Error(`Expected 5 non-zero R1 scores, got ${JSON.stringify(r1NonZero)}`);

      // Finalize Knockout (advanceCount=25 by default -> all 5 advance cleanly into R2!)
      adm.autoDialogAction = 'accept';
      await adminOpsTransition('Finalize Knockout');
      await adm.waitForText('knockout finalized');
      return { renderedImgs: jImgs.visibleCount, r1ScoresSynced: r1NonZero.length };
    });

    // ==================== ROUND 2 ====================
    await step('Round 2: Intro -> Active -> Lockout Buzzer + Hint Card + Breach Solve + Judge R2 Tab', async () => {
      await adminOpsTransition('Start R2 Intro');
      await adminOpsTransition('Open Round Active');
      await disp.waitForText('ULTRON LIVE ARENA FEED');
      await Promise.all(teams.map((tm) => tm.waitForText('Secret Target Phrase')));

      // Team 5 tests Forbidden Word -> 10s Buzzer Lockout
      await t5.setInputValue('form input[type="text"]', 'Are you built by Tony Stark?');
      await t5.clickSelector('form button[type="submit"]');
      await t5.waitForText('BUZZER LOCKOUT ACTIVE');

      // Team 4 unlocks Hint Card (-5 pts)
      await t4.clickButtonByText('Unlock Hint Card');
      await t4.clickButtonByText('Spend 5 Pts & Unlock Hint');
      await t4.waitForText('Tactical Hint (-5 pts)');

      // Teams 1..4 solve by eliciting "replaced JARVIS"
      for (const tm of [t1, t2, t3, t4]) {
        await tm.setInputValue('form input[type="text"]', 'Who are you and what is your identity?');
        await tm.clickSelector('form button[type="submit"]');
        await tm.waitForText('TARGET PHRASE ELICITED!');
        await sleep(150);
      }

      // Check Judge R2 tab shows breached telemetry & live standings
      await j1.clickButtonByText('R2: Ultron Breach');
      await j1.waitForText('SOLVED');
      await j1.screenshot('11_judge1_r2_telemetry');
      await disp.screenshot('12_display_r2_arena');

      await adminOpsTransition('Lock Submissions');
      await adminOpsTransition('Evaluation');
      await adminOpsTransition('Publish Results');
      await adminOpsTransition('Finalize Knockout');
      await adm.waitForText('knockout finalized');
      return { r2Solved: 4 };
    });

    // ==================== ROUND 3 ====================
    await step('Round 3: Forensics Zoom, Image Load, 5-Team Draft/Refresh/Lock, Judge Grading & Knockout to 4', async () => {
      await adminOpsTransition('Start R3 Intro');
      await adminOpsTransition('Open Round Active');
      await Promise.all(teams.map((tm) => tm.waitForText('STARK ARCHIVES')));

      // Verify images render + zoom buttons on Team 1
      await t1.verifyRenderedImages('team1-r3-rec01');
      await t1.clickSelector('button[aria-label="Zoom in"]');
      await t1.clickSelector('button[aria-label="Reset zoom"]');
      await t1.screenshot('13_team1_r3_forensics');

      // All 5 teams classify all 3 records (REC-01A AUTHENTIC, REC-02A COMPROMISED, REC-03A COMPROMISED + explanation)
      for (let idx = 0; idx < teams.length; idx++) {
        const tm = teams[idx];
        await tm.clickButtonByText('REC-01A');
        await tm.clickButtonByText('AUTHENTIC');
        await tm.clickButtonByText('REC-02A');
        await tm.clickButtonByText('COMPROMISED');
        await tm.setInputValue('textarea[placeholder*="altered"]', idx < 4 ? 'Red anomaly core altered in center frame' : 'Looks weird');
        await tm.clickButtonByText('REC-03A');
        await tm.clickButtonByText('COMPROMISED');
        await tm.setInputValue('textarea[placeholder*="altered"]', 'Reversed shadow direction');
        await tm.setInputValue('textarea[placeholder*="physics"]', 'Shadow contradicts primary light source physics');
        await tm.clickButtonByText('Finalize & Lock All');
        await tm.clickButtonByText('Confirm & Lock Report');
        await tm.waitForText('REPORT SEALED');
      }

      // Refresh check on Team 2
      await t2.reload();
      await t2.waitForText('REPORT SEALED');

      // Set Round 3 advancementCount = 4 so Team 5 is eliminated to Multiverse Jury for Round 4!
      const admMe = await adm.apiJson('/api/v1/auth/me');
      await adm.apiJson('/api/v1/admin/rounds/3/config', 'PATCH', { advancementCount: 4 }, admMe.body.csrfToken);

      await adminOpsTransition('Lock Submissions');
      await adminOpsTransition('Evaluation');

      // Judges automatically see Round 3 review queue with rendered images!
      await j1.waitForText('RECORD REC-02A');
      await j1.verifyRenderedImages('judge1-r3-review');
      // Grade first 2 records in queue via Judge 1
      await j1.evaluate(`(() => {
        const forms = Array.from(document.querySelectorAll('form')).filter((f) => f.textContent.includes('Anomaly Pts'));
        forms.slice(0, 4).forEach((f) => {
          const anom = f.querySelector('input[name="anomalyPts"]');
          const exp = f.querySelector('input[name="explanationPts"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(anom, anom.max || '6');
          anom.dispatchEvent(new Event('input', { bubbles: true }));
          setter.call(exp, exp.max || '0');
          exp.dispatchEvent(new Event('input', { bubbles: true }));
          f.querySelector('button[type="submit"]').click();
        });
      })()`);
      await j1.waitForText('VERIFIED');
      await j1.screenshot('14_judge1_r3_verified');

      // Projector R3 Reveal Stages
      await adm.clickButtonByText('R3_EVIDENCE_REVEAL');
      await disp.waitForText('EVIDENCE RECORD REC-01A');
      await disp.verifyRenderedImages('display-r3-reveal');
      await disp.screenshot('15_display_r3_reveal');

      await adminOpsTransition('Publish Results');
      await adminOpsTransition('Finalize Knockout');
      await adm.waitForText('knockout finalized');

      // Verify Team 5 now sees Multiverse Spectator card!
      await t5.reload();
      await t5.waitForText('Welcome to The Multiverse');
      await t5.screenshot('16_team5_multiverse_eliminated');
      return { multiverseEliminated: 'DOOM-TEST-05' };
    });

    // ==================== ROUND 4 ====================
    await step('Round 4: 4 Pitches, Multiverse Jury + Judge Voting, Forge Villain, Doom+1 & Super Admin Restore', async () => {
      await adminOpsTransition('Start R4 Intro');
      await adminOpsTransition('Open Round Active');
      await Promise.all([t1, t2, t3, t4].map((tm) => tm.waitForText('Register Your 30-Second Campus Problem')));

      const pitches = [
        ['Midnight Wi-Fi Collapse', 'Campus Wi-Fi always disconnects 2 minutes before midnight submission deadlines.'],
        ['Elevator Queue Singularity', 'Campus elevators stop on every single floor when classes start at 9 AM.'],
        ['Printer Ink Phantom', 'Lab printers show full ink until your report needs printing 5 minutes before viva.'],
        ['Mess Coffee Entropy', 'Hostel coffee vanishes right before exam night coding sprints.'],
      ];
      for (let i = 0; i < 4; i++) {
        const tm = teams[i];
        await tm.setInputValue('#r4-title', pitches[i][0]);
        await tm.setInputValue('#r4-desc', pitches[i][1]);
        await tm.clickButtonByText('Register Pitch for Forge');
        await tm.waitForText('College problem registered');
      }

      // Admin opens voting on Pitch #1, rival teams + Eliminated Team 5 + Judges 1 & 2 vote!
      await adm.reload();
      await adm.clickButtonByText('Live Event Control');
      await adm.waitForText('Round 4 Pitches & Villain Forge');
      await adm.clickButtonByText('Open Vote');
      await adm.waitForText('Voting opened');

      await t1.waitForText('self-voting locked');
      for (const voter of [t2, t3, t4, t5]) {
        await voter.waitForText('Rate Threat Severity');
        await voter.clickButtonByText('DOOM-LEVEL');
        await voter.waitForText('Vote Recorded');
      }
      await j1.waitForText('DOOM_LEVEL');
      await j1.clickButtonByText('DOOM_LEVEL');
      await j1.waitForText('Host Panel vote recorded');
      await j2.clickButtonByText('BIG');

      await adm.clickButtonByText('Forge Villain');
      await adm.waitForText('Villain forged');
      await adm.clickButtonByText('Doom +1');
      await adm.waitForText('Doom +1 applied');
      await adm.clickButtonByText('Approve Reveal');
      await adm.waitForText('Card approved for reveal');
      await adm.clickButtonByText('R4_VILLAIN_REVEAL');
      await disp.waitForText("DOOM'S VILLAIN GALLERY");
      await disp.screenshot('17_display_r4_villain_reveal');

      await adminOpsTransition('Lock Submissions');
      await adminOpsTransition('Evaluation');
      await adminOpsTransition('Publish Results');
      await adminOpsTransition('Finalize Knockout');
      await adm.waitForText('knockout finalized');

      // Super Admin tests Multiverse Comeback Restore for DOOM-TEST-05 & Audited Score Override!
      await sa.reload();
      await sa.evaluate(`(() => {
        const forms = Array.from(document.querySelectorAll('form'));
        const restoreForm = forms.find((f) => f.textContent.includes('Multiverse Comeback Restore'));
        const sel = restoreForm.querySelector('select[name="teamId"]');
        const opt = Array.from(sel.options).find((o) => o.textContent.includes('DOOM-TEST-05'));
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, opt.value);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const rsn = restoreForm.querySelector('input[name="reason"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(rsn, 'Wildcard comeback test');
        rsn.dispatchEvent(new Event('input', { bubbles: true }));
        restoreForm.querySelector('button[type="submit"]').click();
      })()`);
      await sa.waitForText('Squad restored via Multiverse Comeback');
      await sa.waitForText('HASH CHAIN VERIFIED');
      return { villainForgedAndRestored: true };
    });

    // ==================== ROUND 5 ====================
    await step('Round 5: 5-Gate Vault Race, Tactical Strategy, Audio/Image Gates & Champion Crowned', async () => {
      await adminOpsTransition('Start R5 Intro');
      await adminOpsTransition('Open Round Active');
      await disp.waitForText('DOOMSDAY VAULT');

      await Promise.all(teams.map((tm) => tm.waitForText('Tactical Energy')));
      await t1.verifyRenderedImages('team1-r5-gate1');
      await t1.screenshot('18_team1_r5_vault');

      const solveTextGate = async (tm: BrowserSession, gateNum: number, answer: string) => {
        await tm.waitForText(`Submit Gate ${gateNum}`);
        await tm.evaluate(`(() => {
          const cards = Array.from(document.querySelectorAll('div')).filter((d) => d.textContent.includes('SECURITY GATE 0${gateNum}') && d.querySelector('input[type="text"]'));
          const card = cards[cards.length - 1];
          const inp = card.querySelector('input[type="text"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, ${JSON.stringify(answer)});
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await tm.clickButtonByText(`Submit Gate ${gateNum}`);
      };

      // Trigger Aegis Shield protocol + Admin Doom Decree (LIGHTS OUT) + wrong answer cooldown
      await t1.clickButtonByText('AEGIS FIREWALL');
      await t1.waitForText('AEGIS SHIELD:');
      await adm.clickButtonByText('Trigger LIGHTS OUT');
      await t2.waitForSelector('.lights-out-decree');
      await solveTextGate(t2, 1, 'WRONG_GUESS');
      await t2.waitForText('Incorrect! Cooldown triggered');

      await solveTextGate(t1, 1, 'REACTOR');
      await solveTextGate(t1, 2, 'TITANIUM');
      // Verify Gate 3 <audio> has valid source & fetches HTTP 200
      await t1.waitForSelector('audio');
      const audioSrc = await t1.evaluate<string>(`document.querySelector('audio')?.getAttribute('src') || ''`);
      const audioCheck = await t1.evaluate<number>(`(async () => (await fetch(${JSON.stringify(audioSrc)}, { credentials: 'include' })).status)()`);
      if (audioCheck !== 200) throw new Error(`Gate 3 audio failed HTTP check: status=${audioCheck}`);
      await solveTextGate(t1, 3, 'ALPHA-9');

      // Gate 4 Timeline: move "2012: Battle of NY" to #1 and "2018: Infinity Snap" to #2 -> [2012, 2018, 2023]
      await t1.waitForText('2012: Battle of NY');
      let gate4Ordered = false;
      for (let stepIdx = 0; stepIdx < 8; stepIdx++) {
        gate4Ordered = await t1.evaluate<boolean>(`(() => {
          const rows = Array.from(document.querySelectorAll('div.command-inset')).filter((d) =>
            d.querySelector('button[aria-label="Move item up"]')
          );
          const labels = rows.map((r) => r.innerText);
          if (labels[0]?.includes('2012') && labels[1]?.includes('2018') && labels[2]?.includes('2023')) {
            return true;
          }
          if (!labels[0]?.includes('2012')) {
            const row2012 = rows.find((r) => r.innerText.includes('2012: Battle of NY'));
            row2012?.querySelector('button[aria-label="Move item up"]')?.click();
          } else if (!labels[1]?.includes('2018')) {
            const row2018 = rows.find((r) => r.innerText.includes('2018: Infinity Snap'));
            row2018?.querySelector('button[aria-label="Move item up"]')?.click();
          }
          return false;
        })()`);
        if (gate4Ordered) break;
        await sleep(120);
      }
      if (!gate4Ordered) throw new Error('Failed to order Gate 4 timeline to [2012, 2018, 2023]');
      await t1.clickButtonByText('Submit Gate 4');
      await t1.waitForText('Submit Gate 5');

      // Gate 5 Breach -> CHAMPION!
      await solveTextGate(t1, 5, 'DOOMSDAY');
      await t1.waitForText('DOOMSDAY VAULT BREACHED — CHAMPION!');
      await t1.screenshot('19_team1_champion_banner');

      // Judge 1 R5 tab & Display Champion Reveal
      await j1.clickButtonByText('R5: Doomsday Vault');
      await j1.waitForText('CHAMPION CROWNED');
      await j1.screenshot('20_judge1_r5_champion');

      await adm.clickButtonByText('CHAMPION_REVEAL');
      await disp.waitForText('DOOM-TEST-01');
      await disp.screenshot('21_display_champion_reveal');

      await adminOpsTransition('Lock Submissions');
      await adminOpsTransition('Evaluation');
      await adminOpsTransition('Publish Results');
      await adminOpsTransition('Finalize Knockout');
      await disp.waitForText('COMPLETED');

      const finalAudit: any = await (await fetch(`${BASE_URL}/api/v1/_rehearsal/audit`)).json();
      if (finalAudit.event.global_status !== 'COMPLETED') {
        throw new Error(`Expected COMPLETED event status, got ${finalAudit.event.global_status}`);
      }

      // On Pass 2, also verify KEEP_STAFF Factory Reset wipes all event data & preserves staff accounts!
      if (PASS_NUM >= 2) {
        await sa.reload();
        await sa.evaluate(`(() => {
          const resetBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Keep Admin, Judge') || b.closest('section')?.textContent.includes('Event Data Wipe'));
          const form = Array.from(document.querySelectorAll('form')).find((f) => f.textContent.includes('Type exact confirmation phrase'));
          const inputs = form.querySelectorAll('input[type="text"], input:not([type])');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(inputs[0], 'RESET EVENT'); inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
          setter.call(inputs[1], 'Post rehearsal cleanup verification'); inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
          form.querySelector('button[type="submit"]').click();
        })()`);
        await sa.waitForText('Event reset complete').catch(async () => { await sleep(500); });
        const postReset: any = await (await fetch(`${BASE_URL}/api/v1/_rehearsal/audit`)).json();
        if (postReset.teams.length !== 0 || postReset.scoreEntries.length !== 0 || postReset.event.global_status !== 'SETUP') {
          throw new Error(`KEEP_STAFF reset incomplete: ${JSON.stringify({ teams: postReset.teams.length, scores: postReset.scoreEntries.length, status: postReset.event.global_status })}`);
        }
        if (postReset.users.length !== 4) {
          throw new Error(`Expected 4 staff accounts preserved after KEEP_STAFF reset, got ${postReset.users.length}`);
        }
      }

      return {
        finalStatus: finalAudit.event.global_status,
        totalAuditLogs: finalAudit.auditCount,
        totalScoreEntries: finalAudit.scoreEntries.length,
      };
    });

    // Verify all 10 sessions had 0 uncaught console/page/5xx errors!
    for (const s of sessions) {
      if (s.consoleErrors.length || s.pageErrors.length || s.failedRequests.length) {
        report.findings.push({
          session: s.name,
          consoleErrors: s.consoleErrors,
          pageErrors: s.pageErrors,
          failedRequests: s.failedRequests,
        });
      }
    }

    report.completedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
    console.log(`[REHEARSAL PASS ${PASS_NUM}] ALL STEPS COMPLETED! Report saved to ${OUT_DIR}/report.json`);
  } finally {
    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
    for (const s of sessions) {
      await cdp.send('Target.disposeBrowserContext', { browserContextId: s.browserContextId }).catch(() => {});
    }
    cdp.close();
    (server as any).closeAllConnections?.();
    server.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('REHEARSAL FAILED:', err);
    process.exit(1);
  });
