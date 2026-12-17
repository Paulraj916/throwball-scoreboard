const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const PDFDocument = require('pdfkit');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(1); }
const useSsl = process.env.PGSSL === '1';
const pool = new Pool({ connectionString: DATABASE_URL, ssl: useSsl ? { rejectUnauthorized: false } : undefined, max: 5 });

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS matches (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      state JSONB NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1,
      hidden BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS match_history (
      id BIGSERIAL PRIMARY KEY,
      key TEXT NOT NULL,
      rev INTEGER NOT NULL,
      state JSONB NOT NULL,
      saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS match_history_key ON match_history(key, id);
    -- additive only: password columns (nullable = match has no password yet)
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS pw_salt TEXT;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS pw_hash TEXT;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS pw_set_at TIMESTAMPTZ;
  `);
}

const keyOf = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
const cleanName = (name) => String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);

function defaultState(name) {
  const r = () => ({ startedAt: null, elapsed: 0 });
  return {
    name,
    teamA: 'Dhisai & Aura Parambarai',
    teamB: 'The Syndicates & The Outliers',
    timers: { r1: r(), r2: r(), r3: r(), gp: r() },
    log: [],
    notes: ''
  };
}

// ---------- passwords (scrypt, salted) ----------
const SCRYPT = { N: 16384, r: 8, p: 1 };
function scrypt(pw, salt) {
  return new Promise((res, rej) => crypto.scrypt(String(pw), salt, 64, { ...SCRYPT, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? rej(e) : res(k)));
}
async function hashPw(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(pw, salt)).toString('hex') };
}
async function checkPw(pw, salt, hash) {
  const k = await scrypt(pw, salt);
  const h = Buffer.from(hash, 'hex');
  return k.length === h.length && crypto.timingSafeEqual(k, h);
}
function pwProblem(pw, confirm) {
  if (typeof pw !== 'string' || pw.length < 4) return 'Password must be at least 4 characters';
  if (pw.length > 200) return 'Password too long';
  if (confirm !== undefined && pw !== confirm) return 'Passwords do not match';
  return null;
}

// ---------- sessions: signed cookie, 24h ----------
let SECRET = process.env.SESSION_SECRET || null;
async function loadSecret() {
  if (SECRET) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`INSERT INTO app_secrets(name, value) VALUES ('session', $1) ON CONFLICT (name) DO NOTHING`, [crypto.randomBytes(32).toString('hex')]);
  const { rows } = await pool.query(`SELECT value FROM app_secrets WHERE name='session'`);
  SECRET = rows[0].value;
}
const SESSION_MS = 24 * 3600 * 1000;
const b64u = (b) => Buffer.from(b).toString('base64url');
function sign(payload) { return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url'); }
function pwFingerprint(row) { return crypto.createHash('sha256').update(String(row.pw_hash || '')).digest('hex').slice(0, 16); }
function makeToken(row) {
  const payload = b64u(JSON.stringify({ k: row.key, e: Date.now() + SESSION_MS, p: pwFingerprint(row) }));
  return payload + '.' + sign(payload);
}
function verifyToken(tok, row) {
  if (!tok || !row.pw_hash) return false;
  const [payload, sig] = String(tok).split('.');
  if (!payload || !sig) return false;
  const exp = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (exp.length !== got.length || !crypto.timingSafeEqual(exp, got)) return false;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return d.k === row.key && d.e > Date.now() && d.p === pwFingerprint(row);
  } catch (e) { return false; }
}
function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); });
  return out;
}
const cookieName = (key) => 'tb_' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
function setSession(req, res, row) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie', cookieName(row.key) + '=' + makeToken(row) + '; Path=/; Max-Age=' + (SESSION_MS / 1000) + '; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''));
}
function authed(req, row) { return verifyToken(cookies(req)[cookieName(row.key)], row); }

async function getMatch(key) {
  const { rows } = await pool.query('SELECT key, name, state, rev, updated_at, created_at, pw_salt, pw_hash FROM matches WHERE key=$1', [key]);
  return rows[0] || null;
}
// Middleware for every per-match read/write.
async function requireAuth(req, res, next) {
  try {
    const row = await getMatch(req.params.key);
    if (!row) return res.status(404).json({ error: 'not found' });
    if (!row.pw_hash) return res.status(401).json({ error: 'password_not_set', needsPassword: true, needsSetup: true, name: row.name });
    if (!authed(req, row)) return res.status(401).json({ error: 'password_required', needsPassword: true, name: row.name });
    req.match = row;
    next();
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
}

// simple brute-force throttle (in memory)
const fails = new Map();
function throttled(k) { const f = fails.get(k); return f && f.until > Date.now(); }
function noteFail(k) { const f = fails.get(k) || { n: 0, until: 0 }; f.n++; if (f.n >= 8) { f.until = Date.now() + 30000; f.n = 0; } fails.set(k, f); }

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store'); next(); });

app.get('/healthz', async (req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false }); }
});
app.get('/api/time', (req, res) => res.json({ now: Date.now() }));

// Names only (no data).
app.get('/api/matches', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT key, name, created_at, updated_at, (pw_hash IS NOT NULL) AS has_password FROM matches WHERE NOT hidden ORDER BY updated_at DESC LIMIT 200');
    res.json({ now: Date.now(), matches: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// Does this name exist? (used by the front page to decide create vs open)
app.get('/api/lookup', async (req, res) => {
  const key = keyOf(req.query.name);
  if (!key) return res.status(400).json({ error: 'Name required' });
  try {
    const row = await getMatch(key);
    res.json({ key, exists: !!row, hasPassword: !!(row && row.pw_hash), unlocked: !!(row && authed(req, row)) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// Create a NEW match (password required). Never overwrites or un-hides an existing match.
app.post('/api/matches', async (req, res) => {
  const name = cleanName(req.body && req.body.name);
  const key = keyOf(name);
  if (!key) return res.status(400).json({ error: 'Name required' });
  try {
    const existing = await getMatch(key);
    if (existing) return res.json({ key, created: false, exists: true, hasPassword: !!existing.pw_hash });
    const { password, confirm } = req.body || {};
    const prob = pwProblem(password, confirm === undefined ? password : confirm);
    if (prob) return res.status(400).json({ error: 'password_invalid', message: prob });
    const { salt, hash } = await hashPw(password);
    const ins = await pool.query(
      'INSERT INTO matches(key, name, state, pw_salt, pw_hash, pw_set_at) VALUES ($1, $2, $3, $4, $5, now()) ON CONFLICT (key) DO NOTHING RETURNING key',
      [key, name, defaultState(name), salt, hash]);
    if (!ins.rowCount) return res.json({ key, created: false, exists: true });
    await pool.query('INSERT INTO match_history(key, rev, state) SELECT key, rev, state FROM matches WHERE key=$1', [key]);
    setSession(req, res, { key, pw_hash: hash });
    res.json({ key, created: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// Unlock with password.
app.post('/api/matches/:key/auth', async (req, res) => {
  const key = req.params.key;
  const ip = req.ip + '|' + key;
  try {
    const row = await getMatch(key);
    if (!row) return res.status(404).json({ error: 'not found' });
    if (!row.pw_hash) return res.status(409).json({ error: 'password_not_set', needsSetup: true });
    if (throttled(ip)) return res.status(429).json({ error: 'too_many', message: 'Too many wrong attempts. Wait 30 seconds.' });
    const pw = (req.body || {}).password;
    if (typeof pw !== 'string' || !(await checkPw(pw, row.pw_salt, row.pw_hash))) {
      noteFail(ip);
      return res.status(401).json({ error: 'wrong_password', message: 'Wrong password' });
    }
    fails.delete(ip);
    setSession(req, res, row);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// Existing match created before passwords: set a password on first open (only if none is set).
app.post('/api/matches/:key/set-password', async (req, res) => {
  const key = req.params.key;
  try {
    const row = await getMatch(key);
    if (!row) return res.status(404).json({ error: 'not found' });
    if (row.pw_hash) return res.status(409).json({ error: 'already_set', message: 'This match already has a password' });
    const { password, confirm } = req.body || {};
    const prob = pwProblem(password, confirm);
    if (prob) return res.status(400).json({ error: 'password_invalid', message: prob });
    const { salt, hash } = await hashPw(password);
    const upd = await pool.query('UPDATE matches SET pw_salt=$2, pw_hash=$3, pw_set_at=now() WHERE key=$1 AND pw_hash IS NULL', [key, salt, hash]);
    if (!upd.rowCount) return res.status(409).json({ error: 'already_set', message: 'This match already has a password' });
    setSession(req, res, { key, pw_hash: hash });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.get('/api/matches/:key', requireAuth, async (req, res) => {
  const { key, name, state, rev, updated_at } = req.match;
  res.json({ now: Date.now(), key, name, state, rev, updated_at });
});

app.put('/api/matches/:key', requireAuth, async (req, res) => {
  const state = req.body && req.body.state;
  if (!state || typeof state !== 'object' || !state.timers || !Array.isArray(state.log)) return res.status(400).json({ error: 'bad state' });
  try {
    const { rows } = await pool.query(
      'UPDATE matches SET state=$2, rev=rev+1, updated_at=now() WHERE key=$1 RETURNING rev',
      [req.params.key, state]);
    if (!rows.length) return res.status(404).json({ error: 'not found' });
    await pool.query('INSERT INTO match_history(key, rev, state) VALUES ($1, $2, $3)', [req.params.key, rows[0].rev, state]);
    res.json({ ok: true, rev: rows[0].rev, now: Date.now() });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// Hide (soft delete) - data stays in the database. Only names starting with TEST can be hidden.
app.delete('/api/matches/:key', requireAuth, async (req, res) => {
  if (!/^test/.test(req.params.key)) return res.status(403).json({ error: 'Only TEST matches can be hidden' });
  try {
    const r = await pool.query('UPDATE matches SET hidden=TRUE WHERE key=$1', [req.params.key]);
    res.json({ ok: r.rowCount === 1 });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.get('/api/matches/:key/history', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, rev, saved_at, state FROM match_history WHERE key=$1 ORDER BY id DESC LIMIT 50', [req.params.key]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: 'db' }); }
});

// ---------- reports ----------
const ROUNDS = ['r1', 'r2', 'r3', 'gp'];
const LABEL = { r1: 'Round 1', r2: 'Round 2', r3: 'Round 3', gp: 'Golden Point' };
function score(log, r, team) { let n = 0; log.forEach(e => { if (e.round === r && e.team === team) n += e.delta; }); return Math.max(0, n); }
function gpWinner(log) {
  let a = 0, b = 0, w = null;
  log.forEach(e => { if (e.round !== 'gp') return; if (e.team === 'A') a += e.delta; else b += e.delta; a = Math.max(0, a); b = Math.max(0, b);
    if (!w) { if (a > 0 && b === 0) w = 'A'; else if (b > 0 && a === 0) w = 'B'; } });
  return w;
}
function timerMs(t, nowMs) { if (!t) return 0; return (t.elapsed || 0) + (t.startedAt ? Math.max(0, nowMs - t.startedAt) : 0); }
function dur(ms, countUp) { ms = Math.max(0, ms); const s = countUp ? Math.floor(ms / 1000) : Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
const ist = (ms, withDate) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...(withDate ? { day: '2-digit', month: 'short', year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
const istDate = (ms) => new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

function summarize(row) {
  const s = row.state || {}; const log = Array.isArray(s.log) ? s.log : []; const nowMs = Date.now();
  const A = s.teamA || 'Team A', B = s.teamB || 'Team B';
  const rounds = ROUNDS.map(r => ({ r, label: LABEL[r], a: score(log, r, 'A'), b: score(log, r, 'B') }));
  const tA = rounds.slice(0, 3).reduce((x, r) => x + r.a, 0), tB = rounds.slice(0, 3).reduce((x, r) => x + r.b, 0);
  const gw = gpWinner(log);
  const r3 = s.timers && s.timers.r3; const r3done = timerMs(r3, nowMs) >= 300000;
  let winner;
  if (gw && tA === tB) winner = (gw === 'A' ? A : B) + ' (Golden Point)';
  else if (tA !== tB) winner = (r3done ? 'Winner: ' : 'Leading: ') + (tA > tB ? A : B) + ' (' + tA + ' - ' + tB + ')';
  else winner = r3done ? 'TIE - play Golden Point (' + tA + ' - ' + tB + ')' : 'Level (' + tA + ' - ' + tB + ')';
  const timers = ROUNDS.map(r => {
    const t = s.timers && s.timers[r]; const ms = timerMs(t, nowMs);
    if (r === 'gp') return { label: LABEL[r], text: ms ? 'ran ' + dur(ms, true) + (t && t.startedAt ? ' (running)' : '') : 'not used' };
    if (!ms) return { label: LABEL[r], text: 'not started' };
    return { label: LABEL[r], text: (ms >= 300000 ? 'completed 5:00' : 'played ' + dur(ms, true) + ' of 5:00') + (t && t.startedAt ? ' (running)' : '') };
  });
  return { name: row.name, A, B, log, rounds, tA, tB, gw, winner, timers, created: row.created_at, updated: row.updated_at };
}
const safeFile = (n) => String(n).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'match';

app.get('/api/matches/:key/report.csv', requireAuth, (req, res) => {
  const m = summarize(req.match);
  const q = (v) => { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const lines = [];
  lines.push(['Showdown 2026 Throwball - Match Report'].map(q).join(','));
  lines.push(['Match', m.name].map(q).join(','));
  lines.push(['Match created (IST)', ist(new Date(m.created).getTime(), true)].map(q).join(','));
  lines.push(['Last saved (IST)', ist(new Date(m.updated).getTime(), true)].map(q).join(','));
  lines.push(['Report generated (IST)', ist(Date.now(), true)].map(q).join(','));
  lines.push(['Team A', m.A].map(q).join(','));
  lines.push(['Team B', m.B].map(q).join(','));
  lines.push('');
  lines.push(['Round', m.A, m.B].map(q).join(','));
  m.rounds.forEach(r => lines.push([r.label, r.a, r.b].map(q).join(',')));
  lines.push(['Total (Rounds 1-3)', m.tA, m.tB].map(q).join(','));
  lines.push(['Result', m.winner].map(q).join(','));
  lines.push('');
  lines.push(['Stopwatch', 'Status'].map(q).join(','));
  m.timers.forEach(t => lines.push([t.label, t.text].map(q).join(',')));
  lines.push('');
  lines.push(['#', 'Time (IST)', 'Round', 'Stopwatch', 'Team', 'Change'].map(q).join(','));
  m.log.forEach((e, i) => lines.push([i + 1, ist(e.at, true), LABEL[e.round] || e.round, e.clock || '', e.team === 'A' ? m.A : m.B, e.delta > 0 ? '+1' : '-1'].map(q).join(',')));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="' + safeFile(m.name) + '_report.csv"');
  res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
});

app.get('/api/matches/:key/report.pdf', requireAuth, (req, res) => {
  try {
    const m = summarize(req.match);
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: m.name + ' - Throwball Match Report' } });
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', 'attachment; filename="' + safeFile(m.name) + '_report.pdf"');
    doc.pipe(res);
    const W = doc.page.width - 80, L = 40;
    const BLUE = '#1d4ed8', ORANGE = '#c2410c', DARK = '#0f172a', GREY = '#475569';
    // header band
    doc.rect(0, 0, doc.page.width, 92).fill(DARK);
    doc.fillColor('#f59e0b').font('Helvetica-Bold').fontSize(11).text('SHOWDOWN 2026  ·  THROWBALL', L, 24, { characterSpacing: 1.5 });
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(22).text('Match Report', L, 42);
    doc.fillColor('#cbd5e1').font('Helvetica').fontSize(10).text('Steam-A Vetri Kazhagam', L, 70);
    doc.y = 108;
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(16).text(m.name, L, doc.y, { width: W });
    doc.moveDown(0.2);
    doc.fillColor(GREY).font('Helvetica').fontSize(9.5)
      .text('Date: ' + istDate(new Date(m.created).getTime()) + '    |    Last saved: ' + ist(new Date(m.updated).getTime(), true) + ' IST    |    Generated: ' + ist(Date.now(), true) + ' IST', { width: W });
    doc.moveDown(0.8);
    // teams
    const y0 = doc.y, half = (W - 12) / 2;
    doc.roundedRect(L, y0, half, 44, 6).fillAndStroke('#eff6ff', BLUE);
    doc.roundedRect(L + half + 12, y0, half, 44, 6).fillAndStroke('#fff7ed', ORANGE);
    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(8).text('TEAM A', L + 10, y0 + 7);
    doc.fillColor(ORANGE).text('TEAM B', L + half + 22, y0 + 7);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(12).text(m.A, L + 10, y0 + 20, { width: half - 20, ellipsis: true, lineBreak: false });
    doc.text(m.B, L + half + 22, y0 + 20, { width: half - 20, ellipsis: true, lineBreak: false });
    doc.y = y0 + 60;

    const cols = [L, L + 230, L + 330, L + 430];
    const tableHead = (heads) => {
      const y = doc.y; doc.rect(L, y, W, 20).fill(DARK);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9.5);
      heads.forEach((h, i) => doc.text(h, cols[i] + 6, y + 5, { width: (i === 0 ? 220 : 94), align: i === 0 ? 'left' : 'center' }));
      doc.y = y + 20;
    };
    const tableRow = (cells, opt = {}) => {
      const y = doc.y; if (opt.fill) doc.rect(L, y, W, 20).fill(opt.fill);
      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(L, y + 20).lineTo(L + W, y + 20).stroke();
      doc.fillColor(opt.color || DARK).font(opt.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      cells.forEach((c, i) => doc.text(String(c), cols[i] + 6, y + 5, { width: (i === 0 ? 220 : 94), align: i === 0 ? 'left' : 'center' }));
      doc.y = y + 20;
    };
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(12).text('Scores', L, doc.y); doc.moveDown(0.4);
    tableHead(['Team', 'Round 1', 'Round 2', 'Round 3']);
    // add totals column by drawing manually: 5 columns
    const C = [L, L + 205, L + 270, L + 335, L + 400, L + 465];
    const widths = [200, 62, 62, 62, 62, 50];
    // redraw header with 6 columns
    doc.y -= 20;
    let y = doc.y; doc.rect(L, y, W, 20).fill(DARK);
    ['Team', 'Round 1', 'Round 2', 'Round 3', 'Total', 'GP'].forEach((h, i) => { doc.fillColor('#fff').font('Helvetica-Bold').fontSize(9.5).text(h, C[i] + 4, y + 5, { width: widths[i], align: i ? 'center' : 'left' }); });
    doc.y = y + 20;
    const row6 = (cells, o = {}) => { const yy = doc.y; if (o.fill) doc.rect(L, yy, W, 22).fill(o.fill);
      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(L, yy + 22).lineTo(L + W, yy + 22).stroke();
      cells.forEach((c, i) => { doc.fillColor(i === 0 ? (o.tc || DARK) : DARK).font(o.bold || i === 4 ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).text(String(c), C[i] + 4, yy + 6, { width: widths[i], align: i ? 'center' : 'left', ellipsis: true, lineBreak: false }); });
      doc.y = yy + 22; };
    row6([m.A, m.rounds[0].a, m.rounds[1].a, m.rounds[2].a, m.tA, m.gw === 'A' ? 'Won' : ''], { fill: '#eff6ff', tc: BLUE });
    row6([m.B, m.rounds[0].b, m.rounds[1].b, m.rounds[2].b, m.tB, m.gw === 'B' ? 'Won' : ''], { fill: '#fff7ed', tc: ORANGE });
    doc.moveDown(0.8);
    doc.roundedRect(L, doc.y, W, 30, 6).fill('#fef3c7');
    doc.fillColor('#78350f').font('Helvetica-Bold').fontSize(13).text(m.winner, L, doc.y + 8, { width: W, align: 'center' });
    doc.y += 30 + 16;

    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(12).text('Stopwatches', L, doc.y); doc.moveDown(0.3);
    m.timers.forEach(t => { doc.font('Helvetica-Bold').fontSize(10).fillColor(DARK).text(t.label + ':  ', L, doc.y, { continued: true }).font('Helvetica').fillColor(GREY).text(t.text); });
    doc.moveDown(0.8);

    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(12).text('Point Log (' + m.log.length + ' entries)', L, doc.y); doc.moveDown(0.4);
    const P = [L, L + 30, L + 130, L + 210, L + 285, L + 470];
    const PW = [26, 96, 76, 70, 180, 45];
    const logHead = () => { const yy = doc.y; doc.rect(L, yy, W, 18).fill(DARK); doc.fillColor('#fff').font('Helvetica-Bold').fontSize(9);
      ['#', 'Time (IST)', 'Round', 'Stopwatch', 'Team', 'Change'].forEach((h, i) => doc.text(h, P[i] + 4, yy + 4.5, { width: PW[i] })); doc.y = yy + 18; };
    logHead();
    if (!m.log.length) { doc.fillColor(GREY).font('Helvetica').fontSize(10).text('No points recorded.', L + 4, doc.y + 5); }
    m.log.forEach((e, i) => {
      if (doc.y > doc.page.height - 60) { doc.addPage(); doc.y = 40; logHead(); }
      const yy = doc.y; if (i % 2) doc.rect(L, yy, W, 17).fill('#f8fafc');
      const vals = [i + 1, ist(e.at), LABEL[e.round] || e.round, e.clock || '', e.team === 'A' ? m.A : m.B, e.delta > 0 ? '+1' : '-1'];
      vals.forEach((v, k) => { doc.fillColor(k === 4 ? (e.team === 'A' ? BLUE : ORANGE) : (k === 5 && e.delta < 0 ? '#b91c1c' : DARK)).font(k === 5 ? 'Helvetica-Bold' : 'Helvetica').fontSize(9)
        .text(String(v), P[k] + 4, yy + 4, { width: PW[k], ellipsis: true, lineBreak: false }); });
      doc.y = yy + 17;
    });
    doc.end();
  } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'pdf' }); else res.end(); }
});

app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
app.get('/m/:key', (req, res) => res.sendFile(path.join(__dirname, 'public', 'match.html')));

const PORT = process.env.PORT || 3000;
(async () => {
  for (let i = 0; i < 10; i++) {
    try { await init(); await loadSecret(); break; } catch (e) { console.error('DB init failed, retrying', e.message); await new Promise(r => setTimeout(r, 3000)); if (i === 9) process.exit(1); }
  }
  app.listen(PORT, () => console.log('Throwball scoreboard on ' + PORT));
})();
