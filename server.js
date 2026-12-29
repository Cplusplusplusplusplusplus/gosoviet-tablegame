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

function loadFirebaseConfig() {
  // 1. Full JSON string in env var
  const rawJson = process.env.FIREBASE_CONFIG_JSON;
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && parsed.apiKey && parsed.projectId) {
        return parsed;
      }
    } catch (err) {
      console.warn('[config] Invalid FIREBASE_CONFIG_JSON:', err.message);
    }
  }

  // 2. Individual env vars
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

  // 3. Optional generated file public/firebase-config.json (written during Remote Agents deploy)
  const cfgPath = path.join(PUBLIC_DIR, 'firebase-config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed && parsed.apiKey && parsed.projectId) {
        return parsed;
      }
    } catch (err) {
      console.warn('[config] Invalid public/firebase-config.json:', err.message);
    }
  }

  return null;
}

app.use(compression());
app.use(express.json({ limit: '2mb' }));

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
