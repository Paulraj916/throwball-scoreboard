const express = require('express');
const path = require('path');
const { Pool } = require('pg');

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

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store'); next(); });

app.get('/healthz', async (req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false }); }
});
app.get('/api/time', (req, res) => res.json({ now: Date.now() }));

app.get('/api/matches', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT key, name, rev, created_at, updated_at FROM matches WHERE NOT hidden ORDER BY updated_at DESC LIMIT 200');
    res.json({ now: Date.now(), matches: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

// Create or open. Never overwrites an existing match.
app.post('/api/matches', async (req, res) => {
  const name = cleanName(req.body && req.body.name);
  const key = keyOf(name);
  if (!key) return res.status(400).json({ error: 'Name required' });
  try {
    const ins = await pool.query(
      'INSERT INTO matches(key, name, state) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING RETURNING key',
      [key, name, defaultState(name)]);
    if (ins.rowCount) await pool.query('INSERT INTO match_history(key, rev, state) SELECT key, rev, state FROM matches WHERE key=$1', [key]);
    // un-hide if it had been hidden (data was never deleted)
    await pool.query('UPDATE matches SET hidden=FALSE WHERE key=$1 AND hidden', [key]);
    res.json({ key, created: ins.rowCount === 1 });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.get('/api/matches/:key', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT key, name, state, rev, updated_at FROM matches WHERE key=$1', [req.params.key]);
    if (!rows.length) return res.status(404).json({ error: 'not found' });
    res.json({ now: Date.now(), ...rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.put('/api/matches/:key', async (req, res) => {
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
app.delete('/api/matches/:key', async (req, res) => {
  if (!/^test/.test(req.params.key)) return res.status(403).json({ error: 'Only TEST matches can be hidden' });
  try {
    const r = await pool.query('UPDATE matches SET hidden=TRUE WHERE key=$1', [req.params.key]);
    res.json({ ok: r.rowCount === 1 });
  } catch (e) { console.error(e); res.status(500).json({ error: 'db' }); }
});

app.get('/api/matches/:key/history', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, rev, saved_at, state FROM match_history WHERE key=$1 ORDER BY id DESC LIMIT 50', [req.params.key]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: 'db' }); }
});

app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
app.get('/m/:key', (req, res) => res.sendFile(path.join(__dirname, 'public', 'match.html')));

const PORT = process.env.PORT || 3000;
(async () => {
  for (let i = 0; i < 10; i++) {
    try { await init(); break; } catch (e) { console.error('DB init failed, retrying', e.message); await new Promise(r => setTimeout(r, 3000)); if (i === 9) process.exit(1); }
  }
  app.listen(PORT, () => console.log('Throwball scoreboard on ' + PORT));
})();
