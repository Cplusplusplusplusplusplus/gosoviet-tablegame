'use strict';

const express = require('express');
const compression = require('compression');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || 'legalhighgakki@gmail.com').trim().toLowerCase();
const LOCAL_STATE_FILE = path.join(__dirname, '.local_state.json');

function loadFirebaseConfig() {
  const rawJson = process.env.FIREBASE_CONFIG_JSON;
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && parsed.apiKey && parsed.projectId) return parsed;
    } catch (err) {
      console.warn('[config] Invalid FIREBASE_CONFIG_JSON:', err.message);
    }
  }
  if (process.env.FIREBASE_API_KEY && process.env.FIREBASE_PROJECT_ID) {
    return {
      apiKey: process.env.FIREBASE_API_KEY,
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${process.env.FIREBASE_PROJECT_ID}.firebaseapp.com`,
      projectId: process.env.FIREBASE_PROJECT_ID,
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || `${process.env.FIREBASE_PROJECT_ID}.firebasestorage.app`,
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
      appId: process.env.FIREBASE_APP_ID || '',
    };
  }
  const cfgPath = path.join(PUBLIC_DIR, 'firebase-config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed && parsed.apiKey && parsed.projectId) return parsed;
    } catch (err) {
      console.warn('[config] Invalid public/firebase-config.json:', err.message);
    }
  }
  return null;
}

/* ─── Persistent Backend State Store (Firestore REST on Cloud Run, JSON file locally) ─── */
let _gcpTokenCache = { token: '', exp: 0 };
let _resolvedDbId = process.env.FIRESTORE_DATABASE_ID || '';

async function getMetadataAccessToken() {
  const now = Date.now();
  if (_gcpTokenCache.token && _gcpTokenCache.exp > now + 30000) {
    return _gcpTokenCache.token;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' }, signal: controller.signal }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.access_token) return null;
    _gcpTokenCache = {
      token: data.access_token,
      exp: now + (Number(data.expires_in) || 300) * 1000,
    };
    return data.access_token;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getProjectId() {
  const cfg = loadFirebaseConfig();
  return (cfg && cfg.projectId) || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || '';
}

function getDbCandidates() {
  if (_resolvedDbId) return [_resolvedDbId];
  return ['gosoviet-tablegame-db', '(default)'];
}

async function firestoreDocGet(docPath) {
  const projectId = getProjectId();
  const token = projectId ? await getMetadataAccessToken() : null;
  if (!token || !projectId) return { mode: 'local', exists: false, data: null };

  for (const dbId of getDbCandidates()) {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/${docPath}`;
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 404) {
        // Distinguish missing document vs missing database by checking error body
        const txt = await res.text();
        if (txt.includes('NOT_FOUND') && !txt.includes('database')) {
          _resolvedDbId = dbId;
          return { mode: 'firestore', exists: false, data: null };
        }
        continue;
      }
      if (!res.ok) continue;
      _resolvedDbId = dbId;
      const doc = await res.json();
      const rawJson = doc.fields && doc.fields.payload && doc.fields.payload.stringValue;
      return { mode: 'firestore', exists: true, data: rawJson ? JSON.parse(rawJson) : null };
    } catch {
      continue;
    }
  }
  return { mode: 'local', exists: false, data: null };
}

async function firestoreDocSet(docPath, obj) {
  const projectId = getProjectId();
  const token = projectId ? await getMetadataAccessToken() : null;
  if (!token || !projectId) return { mode: 'local', ok: false };

  const body = JSON.stringify({
    fields: {
      payload: { stringValue: JSON.stringify(obj) },
      updatedAt: { stringValue: new Date().toISOString() },
    },
  });

  for (const dbId of getDbCandidates()) {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/${docPath}`;
    try {
      const res = await fetch(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[firestore] PATCH ${dbId}/${docPath} failed (${res.status}): ${errText.slice(0, 180)}`);
        continue;
      }
      _resolvedDbId = dbId;
      return { mode: 'firestore', ok: true };
    } catch (err) {
      console.warn(`[firestore] PATCH error on ${dbId}:`, err.message);
    }
  }
  return { mode: 'local', ok: false };
}

function readLocalState() {
  try {
    if (fs.existsSync(LOCAL_STATE_FILE)) {
      const d = JSON.parse(fs.readFileSync(LOCAL_STATE_FILE, 'utf8'));
      return {
        tickets: Array.isArray(d.tickets) ? d.tickets : [],
        overrides: d.overrides && typeof d.overrides === 'object' ? d.overrides : {},
        deleted: Array.isArray(d.deleted) ? d.deleted : [],
      };
    }
  } catch (err) {
    console.warn('[local_state] read error:', err.message);
  }
  return { tickets: [], overrides: {}, deleted: [] };
}

function writeLocalState(next) {
  try {
    fs.writeFileSync(LOCAL_STATE_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.warn('[local_state] write error:', err.message);
  }
}

async function loadTicketsState() {
  const remote = await firestoreDocGet('meta/work_tickets');
  if (remote.mode === 'firestore') {
    const arr = Array.isArray(remote.data) ? remote.data : [];
    return { mode: 'firestore', tickets: arr };
  }
  const local = readLocalState();
  return { mode: 'local', tickets: local.tickets };
}

async function saveTicketsState(tickets) {
  const clean = Array.isArray(tickets) ? tickets : [];
  const remote = await firestoreDocSet('meta/work_tickets', clean);
  if (remote.mode === 'firestore' && remote.ok) {
    return { mode: 'firestore', tickets: clean };
  }
  const local = readLocalState();
  local.tickets = clean;
  writeLocalState(local);
  return { mode: 'local', tickets: clean };
}

async function loadOverridesState() {
  const remote = await firestoreDocGet('meta/personal_overrides');
  if (remote.mode === 'firestore') {
    const obj = remote.data && typeof remote.data === 'object' ? remote.data : {};
    return {
      mode: 'firestore',
      overrides: obj.overrides && typeof obj.overrides === 'object' ? obj.overrides : {},
      deleted: Array.isArray(obj.deleted) ? obj.deleted : [],
    };
  }
  const local = readLocalState();
  return { mode: 'local', overrides: local.overrides, deleted: local.deleted };
}

async function saveOverridesState(overrides, deleted) {
  const payload = {
    overrides: overrides && typeof overrides === 'object' ? overrides : {},
    deleted: Array.isArray(deleted) ? deleted : [],
  };
  const remote = await firestoreDocSet('meta/personal_overrides', payload);
  if (remote.mode === 'firestore' && remote.ok) {
    return { mode: 'firestore', ...payload };
  }
  const local = readLocalState();
  local.overrides = payload.overrides;
  local.deleted = payload.deleted;
  writeLocalState(local);
  return { mode: 'local', ...payload };
}

/* ─── Middleware ─── */
app.use(compression());
app.use(express.json({ limit: '4mb' }));

app.get('/api/health', (_req, res) => {
  const firebaseConfig = loadFirebaseConfig();
  res.json({
    ok: true,
    mode: firebaseConfig ? 'firestore' : 'preview',
    adminEmail: ADMIN_EMAIL,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/config', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const firebaseConfig = loadFirebaseConfig();
  res.json({
    firebaseConfig,
    adminEmail: ADMIN_EMAIL,
    mode: firebaseConfig ? 'firestore' : 'preview',
  });
});

/* ─── Work Tickets Sync API ─── */
app.get('/api/tickets', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = await loadTicketsState();
    res.json({ ok: true, mode: result.mode, tickets: result.tickets });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/tickets', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const body = req.body || {};
    const note = String(body.note || '').trim();
    if (!note) return res.status(400).json({ ok: false, error: 'note is required' });
    const current = await loadTicketsState();
    const id = String(body.id || `T-${Date.now().toString(36)}`);
    const existingIdx = current.tickets.findIndex((t) => t.id === id);
    const item = {
      id,
      status: body.status === 'done' ? 'done' : 'open',
      priority: body.priority === 'p0' ? 'p0' : 'normal',
      category: String(body.category || '其他'),
      note,
      path: String(body.path || '/'),
      docId: String(body.docId || ''),
      bggId: body.bggId ? Number(body.bggId) : null,
      contextLabel: String(body.contextLabel || body.path || '/'),
      createdAt: String(body.createdAt || new Date().toISOString()),
    };
    const next = current.tickets.slice();
    if (existingIdx >= 0) next[existingIdx] = item;
    else next.unshift(item);
    const saved = await saveTicketsState(next);
    res.json({ ok: true, mode: saved.mode, ticket: item, tickets: saved.tickets });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/tickets/sync', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const incoming = Array.isArray((req.body || {}).tickets) ? req.body.tickets : [];
    const current = await loadTicketsState();
    const byId = new Map();
    for (const t of current.tickets) if (t && t.id) byId.set(t.id, t);
    for (const t of incoming) {
      if (t && t.id && !byId.has(t.id)) {
        byId.set(t.id, t);
      }
    }
    const merged = Array.from(byId.values()).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const saved = await saveTicketsState(merged);
    res.json({ ok: true, mode: saved.mode, tickets: saved.tickets });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.patch('/api/tickets/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const id = req.params.id;
    const current = await loadTicketsState();
    const next = current.tickets.slice();
    const hit = next.find((t) => t.id === id);
    if (!hit) return res.status(404).json({ ok: false, error: 'Ticket not found' });
    const body = req.body || {};
    if (body.status === 'open' || body.status === 'done') hit.status = body.status;
    if (body.priority === 'p0' || body.priority === 'normal') hit.priority = body.priority;
    if (typeof body.note === 'string') hit.note = body.note.trim();
    if (typeof body.category === 'string') hit.category = body.category;
    hit.updatedAt = new Date().toISOString();
    const saved = await saveTicketsState(next);
    res.json({ ok: true, mode: saved.mode, ticket: hit, tickets: saved.tickets });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/tickets/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const id = req.params.id;
    const current = await loadTicketsState();
    const next = current.tickets.filter((t) => t.id !== id);
    const saved = await saveTicketsState(next);
    res.json({ ok: true, mode: saved.mode, tickets: saved.tickets });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/* ─── Personal Overrides Sync API (已出 / 曾经拥有 / 多盒版本 / 个人备注) ─── */
app.get('/api/overrides', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = await loadOverridesState();
    res.json({ ok: true, mode: result.mode, overrides: result.overrides, deleted: result.deleted });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.put('/api/overrides', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const body = req.body || {};
    const overrides = body.overrides && typeof body.overrides === 'object' ? body.overrides : {};
    const deleted = Array.isArray(body.deleted) ? body.deleted : [];
    const saved = await saveOverridesState(overrides, deleted);
    res.json({ ok: true, mode: saved.mode, overrides: saved.overrides, deleted: saved.deleted });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.patch('/api/overrides/:docId', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const docId = req.params.docId;
    const current = await loadOverridesState();
    const nextOverrides = { ...current.overrides };
    const patch = req.body && typeof req.body === 'object' ? req.body : {};
    nextOverrides[docId] = {
      ...(nextOverrides[docId] || {}),
      ...patch,
      docId,
      updatedAt: new Date().toISOString(),
    };
    const nextDeleted = current.deleted.filter((id) => id !== docId);
    const saved = await saveOverridesState(nextOverrides, nextDeleted);
    res.json({ ok: true, mode: saved.mode, override: nextOverrides[docId], overrides: saved.overrides });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Long-lived cache for immutable WebP covers
app.use('/covers', express.static(path.join(PUBLIC_DIR, 'covers'), {
  maxAge: '7d',
  immutable: true,
}));

// Moderate cache for seed JSON
app.use('/data', express.static(path.join(PUBLIC_DIR, 'data'), {
  maxAge: '5m',
}));

// 3D Unboxing Showroom (/unbox and /unbox/games/*.html)
app.get(['/unbox', '/unbox/'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'unbox', 'index.html'));
});

app.use('/unbox', express.static(path.join(PUBLIC_DIR, 'unbox'), {
  maxAge: '10m',
}));

// Prevent direct serving of index.html with stale cache
app.use(express.static(PUBLIC_DIR, {
  index: false,
  maxAge: '1h',
}));

// SPA fallback
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, HOST, () => {
  const cfg = loadFirebaseConfig();
  console.log(`[gosoviet-tablegame] listening on http://${HOST}:${PORT} (mode=${cfg ? 'firestore' : 'preview'}, admin=${ADMIN_EMAIL})`);
});
