'use strict';

const BUCKETS = [
  { id: 'euro', label: '德式', color: 'var(--c-euro)', bg: 'var(--c-euro-bg)' },
  { id: 'ameri', label: '美式', color: 'var(--c-ameri)', bg: 'var(--c-ameri-bg)' },
  { id: 'party', label: '聚会', color: 'var(--c-party)', bg: 'var(--c-party-bg)' },
  { id: 'wargame', label: '战棋', color: 'var(--c-wargame)', bg: 'var(--c-wargame-bg)' },
  { id: 'family', label: '家庭', color: 'var(--c-family)', bg: 'var(--c-family-bg)' },
  { id: 'other', label: '未分类', color: 'var(--c-other)', bg: 'var(--c-other-bg)' },
];

const DIFF_LABELS = { easy: '简单', medium: '中等', hard: '困难' };
const STATUS_LABELS = { own: '已拥有', want: '想玩/想买', '': '未标记' };
const PRINT_STATUS_LABELS = { unprinted: '未打印', printing: '打印中', printed: '已打印', skipped: '跳过' };

const LOCAL_OVERRIDE_KEY = 'gosoviet_preview_overrides_v1';
const LOCAL_DELETED_KEY = 'gosoviet_preview_deleted_v1';
const LOCAL_ADMIN_KEY = 'gosoviet_preview_admin_v1';
const SHELF_INITIAL_LIMIT = 24;
const TRANSPARENT_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const CLOSE_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
const META_FIRESTORE_KEYS = [
  'schemaVersion', 'generatedAt', 'totalGames', 'ownedGames',
  'coversExported', 'coversMissing', 'coversTotalMB', 'driveMatched',
  'ttsMatched', 'gamesWithRulebooks', 'rulebooksTotal', 'models3dTotal',
  'seedSizeKB', 'locations',
];

function sanitizeMetaForFirestore(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const out = {};
  for (const k of META_FIRESTORE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(meta, k)) out[k] = meta[k];
  }
  return out;
}

const state = {
  mode: 'preview', // 'firestore' | 'preview'
  adminEmail: 'legalhighgakki@gmail.com',
  firebaseConfig: null,
  fb: null, // { auth, db, authMod, fsMod }
  user: null,
  previewAdmin: false,
  firestoreEmpty: false,
  games: [],
  meta: null,
  unboxGames: [],
  unboxByDrive: new Map(),
  unboxByBgg: new Map(),
  activeView: 'shelf',
  activeMobileBucket: 'all',
  physicalFilter: 'all',
  expandedBuckets: new Set(),
  filters: { q: '', players: '', diff: '', rank: '', location: '', data: '' },
  sortBy: 'rank',
  selectedId: null,
  selectedDraft: null,
  selectedSubtab: 'overview',
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAdmin() {
  if (state.mode === 'firestore') {
    return !!(state.user && state.user.email && state.user.email.toLowerCase() === state.adminEmail);
  }
  return state.previewAdmin;
}

function showToast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function hasPhysicalSpecs(g) {
  const p = g.physical || {};
  return Boolean(
    (p.boxDimsMm && p.boxDimsMm.trim()) ||
    p.weightGrams ||
    (Array.isArray(p.sleeveSpecs) && p.sleeveSpecs.length > 0) ||
    (Array.isArray(g.components) && g.components.length > 0) ||
    (p.componentSummary && p.componentSummary.trim())
  );
}

function displayTitle(g) {
  if (g.zhName && g.zhName.trim()) return g.zhName.trim();
  return g.name || g.docId;
}

function displaySubtitle(g) {
  const main = displayTitle(g);
  const alt = (g.enName && g.enName !== main) ? g.enName : (g.name && g.name !== main ? g.name : '');
  const bits = [];
  if (alt) bits.push(alt);
  if (g.year) bits.push(String(g.year));
  if (g.bggId) bits.push(`BGG #${g.bggId}`);
  return bits.join(' · ');
}

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (!b) return '';
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

function normalizeBucket(id) {
  if (id === 'american') return 'ameri';
  return BUCKETS.some((b) => b.id === id) ? id : 'other';
}

function bucketMeta(id) {
  const norm = normalizeBucket(id);
  return BUCKETS.find((b) => b.id === norm) || BUCKETS[BUCKETS.length - 1];
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function findUnboxEntry(g) {
  if (!g) return null;
  if (g.gdriveFolderUrl) {
    const m = String(g.gdriveFolderUrl).match(/\/folders\/([^/?#]+)/);
    if (m && state.unboxByDrive.has(m[1])) return state.unboxByDrive.get(m[1]);
  }
  const bgg = Number(g.bggId || 0);
  if (bgg && state.unboxByBgg.has(bgg)) return state.unboxByBgg.get(bgg);
  return null;
}

function renderUnboxCallout(g) {
  const u = findUnboxEntry(g);
  if (!u) return '';
  return `
    <div class="unbox-callout">
      <div>
        <strong>3D 开盒摆桌物理图鉴已上线</strong>
        <span>含 ${u.bom_count} 类规则书配件 · ${u.cards_count} 张卡 · ${u.boards_count} 块实寸版图 · ${u.tokens_count} 枚实物指示物（支持单卡 3D 翻转）</span>
      </div>
      <a class="btn btn-primary btn-sm" href="${esc(u.url)}">打开 3D 开盒图鉴 →</a>
    </div>`;
}

/* ─── Local Preview Storage Helpers ─── */
function loadPreviewOverrides() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_OVERRIDE_KEY) || '{}');
  } catch { return {}; }
}
function savePreviewOverride(docId, gameObj) {
  const map = loadPreviewOverrides();
  map[docId] = gameObj;
  localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(map));
}
function loadPreviewDeleted() {
  try {
    return new Set(JSON.parse(localStorage.getItem(LOCAL_DELETED_KEY) || '[]'));
  } catch { return new Set(); }
}
function addPreviewDeleted(docId) {
  const set = loadPreviewDeleted();
  set.add(docId);
  localStorage.setItem(LOCAL_DELETED_KEY, JSON.stringify(Array.from(set)));
  const map = loadPreviewOverrides();
  delete map[docId];
  localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(map));
}

function applyPreviewLocalChanges(seedGames) {
  const overrides = loadPreviewOverrides();
  const deleted = loadPreviewDeleted();
  const byId = new Map();
  for (const g of seedGames) {
    if (!deleted.has(g.docId)) byId.set(g.docId, g);
  }
  for (const [id, g] of Object.entries(overrides)) {
    if (!deleted.has(id)) byId.set(id, g);
  }
  return Array.from(byId.values());
}

/* ─── Init & Firebase Boot ─── */
async function init() {
  bindEvents();
  try {
    const [cfgRes, metaRes, unboxRes] = await Promise.all([
      fetch('/api/config', { cache: 'no-store' }),
      fetch('/data/meta.json').catch(() => null),
      fetch('/unbox/manifest.json').catch(() => null),
    ]);
    const cfg = await cfgRes.json();
    state.adminEmail = (cfg.adminEmail || state.adminEmail).toLowerCase();
    state.firebaseConfig = cfg.firebaseConfig || null;
    state.mode = cfg.mode === 'firestore' && state.firebaseConfig ? 'firestore' : 'preview';
    if (metaRes && metaRes.ok) state.meta = await metaRes.json();
    if (unboxRes && unboxRes.ok) {
      const um = await unboxRes.json();
      state.unboxGames = Array.isArray(um.games) ? um.games : [];
      state.unboxByDrive = new Map();
      state.unboxByBgg = new Map();
      for (const item of state.unboxGames) {
        if (item.drive_id) state.unboxByDrive.set(item.drive_id, item);
        if (item.bgg_id) state.unboxByBgg.set(Number(item.bgg_id), item);
      }
    }
  } catch (err) {
    console.warn('config load failed, falling back to preview mode:', err);
    state.mode = 'preview';
  }

  if (state.mode === 'firestore') {
    await initFirebase();
  } else {
    state.previewAdmin = localStorage.getItem(LOCAL_ADMIN_KEY) === '1';
    const seed = await fetchSeedGames();
    state.games = applyPreviewLocalChanges(seed);
    renderAll();
    openGameFromUrl();
  }
}

async function fetchSeedGames() {
  const res = await fetch('/data/seed_games.json');
  if (!res.ok) throw new Error('无法加载种子数据');
  return res.json();
}

async function initFirebase() {
  try {
    const ver = '10.14.1';
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${ver}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${ver}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${ver}/firebase-firestore.js`),
    ]);
    const app = appMod.initializeApp(state.firebaseConfig);
    const auth = authMod.getAuth(app);
    const db = state.firebaseConfig.firestoreDatabaseId
      ? fsMod.getFirestore(app, state.firebaseConfig.firestoreDatabaseId)
      : fsMod.getFirestore(app);
    state.fb = { auth, db, authMod, fsMod };

    authMod.onAuthStateChanged(auth, async (user) => {
      state.user = user || null;
      await loadFirestoreGames();
      renderAll();
      openGameFromUrl();
    });
  } catch (err) {
    console.error('Firebase init failed:', err);
    showToast('Firebase 初始化失败，已临时切换只读种子数据');
    state.mode = 'preview';
    state.games = await fetchSeedGames();
    renderAll();
  }
}

async function loadFirestoreGames() {
  const { db, fsMod } = state.fb;
  try {
    const colRef = fsMod.collection(db, 'games');
    const snap = await fsMod.getDocs(
      isAdmin() ? colRef : fsMod.query(colRef, fsMod.where('private', '==', false))
    );
    if (snap.empty) {
      state.firestoreEmpty = true;
      state.games = await fetchSeedGames();
    } else {
      state.firestoreEmpty = false;
      state.games = snap.docs.map((d) => {
        const data = d.data();
        return { ...data, bucket: normalizeBucket(data.bucket), docId: d.id };
      });
    }
  } catch (err) {
    console.error('Firestore read failed:', err);
    showToast(`读取云端数据失败：${err.message}`);
    state.games = await fetchSeedGames();
  }
}

async function seedAllToFirestore() {
  if (!state.fb || !isAdmin()) return;
  const btn = $('#seedFirestoreBtn');
  if (btn) { btn.disabled = true; btn.textContent = '正在导入…'; }
  try {
    const seed = await fetchSeedGames();
    const { db, fsMod } = state.fb;
    const chunkSize = 350;
    for (let i = 0; i < seed.length; i += chunkSize) {
      const batch = fsMod.writeBatch(db);
      const chunk = seed.slice(i, i + chunkSize);
      for (const g of chunk) {
        const ref = fsMod.doc(db, 'games', g.docId);
        batch.set(ref, { ...g, private: Boolean(g.private) });
      }
      await batch.commit();
      if (btn) btn.textContent = `导入中 ${Math.min(i + chunkSize, seed.length)}/${seed.length}…`;
    }
    const cleanMeta = sanitizeMetaForFirestore(state.meta);
    if (cleanMeta) {
      await fsMod.setDoc(fsMod.doc(db, 'meta', 'summary'), cleanMeta, { merge: true });
    }
    state.firestoreEmpty = false;
    await loadFirestoreGames();
    renderAll();
    showToast(`已成功导入 ${seed.length} 款桌游到 Firestore`);
  } catch (err) {
    console.error('seed failed:', err);
    showToast(`导入失败：${err.message}`, 4000);
    if (btn) { btn.disabled = false; btn.textContent = '一键导入种子数据到 Firestore'; }
  }
}

async function syncSeedUpdatesToFirestore() {
  if (!state.fb || !isAdmin()) return;
  const btn = $('#syncSeedFirestoreBtn');
  if (btn) { btn.disabled = true; btn.textContent = '同步中…'; }
  try {
    const seed = await fetchSeedGames();
    const { db, fsMod } = state.fb;
    const existingById = new Map(state.games.map((g) => [g.docId, g]));
    const redirects = (state.meta && state.meta.legacyDocIdRedirects) || {};

    // Merge latest bucket/bggId/enName/coverUrl into Firestore while preserving any manual user edits
    const ops = [];
    for (const s of seed) {
      const cur = existingById.get(s.docId);
      const merged = cur ? {
        ...s,
        ...cur,
        docId: s.docId,
        bggId: s.bggId || cur.bggId || null,
        enName: cur.enName || s.enName || '',
        coverUrl: s.coverUrl || cur.coverUrl || '',
        rank: s.rank ?? null,
        rankBucket: s.rankBucket || '',
        bucket: normalizeBucket(s.bucket),
        private: Boolean(cur.private),
        status: cur.status || s.status || '',
        location: cur.location || s.location || '',
        updatedAt: new Date().toISOString(),
      } : { ...s, bucket: normalizeBucket(s.bucket), private: Boolean(s.private) };
      ops.push({ type: 'set', docId: s.docId, data: merged });
    }
    // Clean up legacy name-* docs that have been migrated/merged into canonical bgg-* docs
    for (const oldId of Object.keys(redirects)) {
      if (existingById.has(oldId)) {
        ops.push({ type: 'delete', docId: oldId });
      }
    }

    const chunkSize = 350;
    for (let i = 0; i < ops.length; i += chunkSize) {
      const batch = fsMod.writeBatch(db);
      for (const op of ops.slice(i, i + chunkSize)) {
        const ref = fsMod.doc(db, 'games', op.docId);
        if (op.type === 'set') batch.set(ref, op.data);
        else batch.delete(ref);
      }
      await batch.commit();
      if (btn) btn.textContent = `同步中 ${Math.min(i + chunkSize, ops.length)}/${ops.length}…`;
    }
    const cleanMeta = sanitizeMetaForFirestore(state.meta);
    if (cleanMeta) {
      await fsMod.setDoc(fsMod.doc(db, 'meta', 'summary'), cleanMeta, { merge: true });
    }
    await loadFirestoreGames();
    renderAll();
    showToast(`已同步 ${seed.length} 款最新分类与 BGG ID 到 Firestore`);
  } catch (err) {
    console.error('sync seed failed:', err);
    showToast(`同步失败：${err.message}`, 4000);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '同步最新分类/BGG ID 到云端'; }
  }
}

/* ─── Filtering & Sorting ─── */
function getFilteredGames() {
  const { q, players, diff, rank, location, data } = state.filters;
  const query = q.trim().toLowerCase();

  return state.games.filter((g) => {
    if (g.private && !isAdmin()) return false;
    if (query) {
      const hay = [
        g.name, g.zhName, g.enName, g.bggId, g.location,
        g.edition, g.notes, g.libraryName,
        ...(g.tags || []), ...(g.categories || []), ...(g.mechanics || []),
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (players) {
      const p = Number(players);
      const best = Number(g.bestPlayers || 0);
      const minP = Number(g.minPlayers || 0);
      const maxP = Number(g.maxPlayers || 0);
      if (p === 5) {
        if (!(best >= 5 || maxP >= 5)) return false;
      } else if (best) {
        if (best !== p && !(minP && maxP && p >= minP && p <= maxP)) return false;
      } else if (minP && maxP) {
        if (p < minP || p > maxP) return false;
      } else {
        return false;
      }
    }
    if (diff && g.difficulty !== diff) return false;
    if (rank && g.rankBucket !== rank) return false;
    if (location && g.location !== location && !(g.locations || []).includes(location)) return false;
    if (data === 'own' && g.status !== 'own') return false;
    if (data === 'rulebooks' && !(g.rulebooks && g.rulebooks.length)) return false;
    if (data === 'tts' && !(g.ttsData && g.ttsData.hasTts)) return false;
    if (data === 'physical' && !hasPhysicalSpecs(g)) return false;
    if (data === 'no-physical' && hasPhysicalSpecs(g)) return false;
    if (data === 'models3d' && !(g.models3d && g.models3d.length)) return false;
    return true;
  });
}

function sortGames(list) {
  const arr = [...list];
  if (state.sortBy === 'name') {
    arr.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b), 'zh-CN'));
  } else if (state.sortBy === 'weight') {
    arr.sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  } else if (state.sortBy === 'year') {
    arr.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
  } else if (state.sortBy === 'updated') {
    arr.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  } else {
    arr.sort((a, b) => {
      const ra = a.rank && a.rank > 0 ? a.rank : 999999;
      const rb = b.rank && b.rank > 0 ? b.rank : 999999;
      if (ra !== rb) return ra - rb;
      return displayTitle(a).localeCompare(displayTitle(b), 'zh-CN');
    });
  }
  return arr;
}

/* ─── Rendering ─── */
function renderAll() {
  renderTopbar();
  renderBanner();
  renderLocationOptions();
  renderShelf();
  renderCollection();
  renderPhysical();
}

function renderTopbar() {
  const badge = $('#modeBadge');
  const authBtn = $('#authBtn');
  if (state.mode === 'firestore') {
    badge.textContent = 'Firestore 云端';
    badge.className = 'mode-badge live';
    if (state.user) {
      authBtn.textContent = isAdmin() ? '已登录 (编辑)' : '已登录 (只读)';
      authBtn.classList.toggle('signed-in', isAdmin());
    } else {
      authBtn.textContent = 'Google 登录';
      authBtn.classList.remove('signed-in');
    }
  } else {
    badge.textContent = '本地预览';
    badge.className = 'mode-badge preview';
    authBtn.textContent = state.previewAdmin ? '退出试编辑' : '本地试编辑';
    authBtn.classList.toggle('signed-in', state.previewAdmin);
  }

  $('#addGameBtn').hidden = !isAdmin();
  $('#exportJsonBtn').hidden = state.mode !== 'preview' || !isAdmin();

  const hasFilter = Object.values(state.filters).some(Boolean);
  $('#clearFiltersBtn').hidden = !hasFilter;
}

function renderBanner() {
  const bar = $('#bannerBar');
  if (state.mode === 'firestore' && state.firestoreEmpty) {
    if (isAdmin()) {
      bar.hidden = false;
      bar.className = 'banner-bar';
      bar.innerHTML = `<span>Firestore 数据库当前为空，目前展示本地种子数据（${state.games.length} 款）。</span>
         <button id="seedFirestoreBtn" class="btn btn-primary btn-sm" type="button">一键导入种子数据到 Firestore</button>`;
      const seedBtn = $('#seedFirestoreBtn');
      if (seedBtn) seedBtn.addEventListener('click', seedAllToFirestore);
    } else {
      bar.hidden = true;
      bar.innerHTML = '';
    }
  } else if (state.mode === 'preview') {
    bar.hidden = false;
    bar.className = 'banner-bar warn';
    bar.innerHTML = `<span>当前为<strong>本地预览模式</strong>（未连接 Firebase）：所有修改仅暂存在本机浏览器；部署到 Antigravity Apps (Remote) 后自动切换为 Firestore + Google 登录。</span>
      ${state.previewAdmin ? '<button id="resetPreviewBtn" class="btn btn-ghost btn-sm" type="button">清空本地试编辑</button>' : ''}`;
    const resetBtn = $('#resetPreviewBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        localStorage.removeItem(LOCAL_OVERRIDE_KEY);
        localStorage.removeItem(LOCAL_DELETED_KEY);
        const seed = await fetchSeedGames();
        state.games = seed;
        renderAll();
        showToast('已重置为原始导出数据');
      });
    }
  } else if (state.mode === 'firestore' && isAdmin() && state.meta) {
    const redirects = state.meta.legacyDocIdRedirects || {};
    const dirtyRankIds = new Set(['bgg-409324', 'bgg-423151', 'bgg-421240', 'bgg-418518', 'bgg-426536', 'bgg-361640', 'bgg-239963']);
    const needsSync = state.games.some((g) =>
      g.bucket === 'american' ||
      Object.prototype.hasOwnProperty.call(redirects, g.docId) ||
      (dirtyRankIds.has(g.docId) && g.rank != null)
    );
    if (needsSync) {
      bar.hidden = false;
      bar.className = 'banner-bar';
      bar.innerHTML = `<span>检测到云端数据有旧分类或待补齐 BGG ID 的条目（已保留你的手工编辑）。</span>
        <button id="syncSeedFirestoreBtn" class="btn btn-primary btn-sm" type="button">同步最新分类/BGG ID 到云端</button>`;
      const syncBtn = $('#syncSeedFirestoreBtn');
      if (syncBtn) syncBtn.addEventListener('click', syncSeedUpdatesToFirestore);
    } else {
      bar.hidden = true;
      bar.innerHTML = '';
    }
  } else {
    bar.hidden = true;
    bar.innerHTML = '';
  }
}

function renderLocationOptions() {
  const sel = $('#filterLocation');
  const prev = sel.value;
  const locs = new Set();
  for (const g of state.games) {
    if (g.location) locs.add(g.location);
    for (const l of g.locations || []) if (l) locs.add(l);
  }
  const sorted = Array.from(locs).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  sel.innerHTML = '<option value="">位置</option>' +
    sorted.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
  sel.value = locs.has(prev) ? prev : '';
}

function renderCoverHtml(g, cls = '') {
  const title = displayTitle(g);
  if (g.coverUrl) {
    return `<img class="${cls}" src="${esc(g.coverUrl)}" alt="${esc(title)}" loading="lazy" decoding="async" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex'">
      <div class="cover-placeholder" style="display:none">${esc(title)}</div>`;
  }
  return `<div class="cover-placeholder">${esc(title)}</div>`;
}

function renderShelf() {
  const filtered = sortGames(getFilteredGames());
  const byBucket = new Map(BUCKETS.map((b) => [b.id, []]));
  for (const g of filtered) {
    const bid = normalizeBucket(g.bucket);
    byBucket.get(bid).push(g);
  }

  // Mobile bucket filter pills
  const pillBar = $('#shelfMobileBucketBar');
  pillBar.innerHTML =
    `<button class="bucket-pill ${state.activeMobileBucket === 'all' ? 'active' : ''}" data-mbucket="all" type="button">全部 (${filtered.length})</button>` +
    BUCKETS.filter((b) => (byBucket.get(b.id) || []).length > 0).map((b) => {
      const cnt = byBucket.get(b.id).length;
      return `<button class="bucket-pill ${state.activeMobileBucket === b.id ? 'active' : ''}" data-mbucket="${b.id}" style="--pill-color:${b.color}" type="button">${b.label} (${cnt})</button>`;
    }).join('');
  $$('.bucket-pill', pillBar).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeMobileBucket = btn.dataset.mbucket;
      renderShelf();
    });
  });

  const grid = $('#shelfGrid');
  const isNarrow = window.innerWidth <= 780;
  const colsToShow = BUCKETS.filter((b) => {
    const list = byBucket.get(b.id) || [];
    if (b.id === 'other' && list.length === 0) return false;
    if (isNarrow && state.activeMobileBucket !== 'all' && state.activeMobileBucket !== b.id) return false;
    return true;
  });

  // Hide empty 'other' column automatically; keep 5 primary columns clean on desktop
  grid.style.gridTemplateColumns = (!isNarrow && colsToShow.length === 6)
    ? 'repeat(6, minmax(0, 1fr))'
    : (!isNarrow && colsToShow.length <= 5 ? `repeat(${Math.max(1, colsToShow.length)}, minmax(0, 1fr))` : '');

  grid.innerHTML = colsToShow.map((b) => {
    const list = byBucket.get(b.id) || [];
    const expanded = state.expandedBuckets.has(b.id) || Boolean(state.filters.q);
    const visible = expanded ? list : list.slice(0, SHELF_INITIAL_LIMIT);
    const cardsHtml = visible.length
      ? visible.map((g) => {
          const dots = [];
          if (g.rulebooks && g.rulebooks.length) dots.push('<span class="mini-dot pdf" title="有规则书">书</span>');
          if (g.ttsData && g.ttsData.hasTts) dots.push('<span class="mini-dot tts" title="有 TTS 卡图索引">卡</span>');
          if (hasPhysicalSpecs(g)) dots.push('<span class="mini-dot phy" title="已录物理规格">规</span>');
          if (g.models3d && g.models3d.length) dots.push('<span class="mini-dot m3d" title="有 3D 模型">3D</span>');
          const metaBits = [];
          if (g.playerRange) metaBits.push(g.playerRange.replace('人', ''));
          if (g.location) metaBits.push(g.location);
          return `<button class="game-card" data-id="${esc(g.docId)}" type="button">
            <div class="card-cover-wrap">
              ${renderCoverHtml(g)}
              ${g.rank && g.rank > 0 ? `<span class="rank-tag">#${g.rank}</span>` : ''}
              ${dots.length ? `<div class="card-badges">${dots.join('')}</div>` : ''}
            </div>
            <div class="card-body">
              <div class="card-title">${esc(displayTitle(g))}</div>
              <div class="card-meta">${esc(metaBits.join(' · ') || (DIFF_LABELS[g.difficulty] || ''))}</div>
            </div>
          </button>`;
        }).join('')
      : '<div class="empty-state" style="grid-column:1/-1;padding:18px 8px">无匹配</div>';

    const moreBtn = !expanded && list.length > SHELF_INITIAL_LIMIT
      ? `<button class="btn btn-ghost btn-sm col-more-btn" data-expand="${b.id}" type="button">展开剩余 ${list.length - SHELF_INITIAL_LIMIT} 款</button>`
      : '';

    return `<div class="shelf-col" style="--col-color:${b.color};--col-bg:${b.bg}">
      <div class="shelf-col-head">
        <span class="shelf-col-title">${b.label}</span>
        <span class="shelf-col-count">${list.length}</span>
      </div>
      <div class="shelf-cards">${cardsHtml}</div>
      ${moreBtn}
    </div>`;
  }).join('');

  $$('.game-card', grid).forEach((el) => {
    el.addEventListener('click', () => openDetail(el.dataset.id));
  });
  $$('[data-expand]', grid).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.expandedBuckets.add(btn.dataset.expand);
      renderShelf();
    });
  });
}

function renderCollection() {
  const filtered = sortGames(getFilteredGames());
  const owned = filtered.filter((g) => g.status === 'own').length;
  const withRules = filtered.filter((g) => g.rulebooks && g.rulebooks.length).length;
  const withTts = filtered.filter((g) => g.ttsData && g.ttsData.hasTts).length;

  $('#collectionStats').innerHTML = `
    <span class="stat-chip">当前筛选 <strong>${filtered.length}</strong> 款</span>
    <span class="stat-chip">已拥有 <strong>${owned}</strong></span>
    <span class="stat-chip">有规则书 <strong>${withRules}</strong></span>
    <span class="stat-chip">TTS 索引 <strong>${withTts}</strong></span>
  `;

  const list = $('#collectionList');
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-state">没有符合条件的桌游</div>';
    return;
  }

  list.innerHTML = filtered.slice(0, 250).map((g) => {
    const bm = bucketMeta(g.bucket);
    const pills = [];
    if (g.status === 'own') pills.push('<span class="pill own">已拥有</span>');
    else if (g.status === 'want') pills.push('<span class="pill want">想玩/买</span>');
    if (g.location) pills.push(`<span class="pill">${esc(g.location)}</span>`);
    if (g.rank) pills.push(`<span class="pill">BGG #${g.rank}</span>`);
    if (g.rulebooks && g.rulebooks.length) pills.push(`<span class="pill pdf">${g.rulebooks.length} 规则书</span>`);
    if (g.ttsData && g.ttsData.hasTts) pills.push(`<span class="pill tts">TTS ${g.ttsData.modCount}</span>`);
    if (hasPhysicalSpecs(g)) pills.push('<span class="pill phy">物理已录</span>');
    if (g.models3d && g.models3d.length) pills.push(`<span class="pill m3d">3D ${g.models3d.length}</span>`);

    const subBits = [bm.label];
    if (g.enName && g.enName !== displayTitle(g)) subBits.push(g.enName);
    if (g.playerRange) subBits.push(g.playerRange);
    if (g.weight) subBits.push(`复杂度 ${g.weight}`);

    return `<button class="coll-row" data-id="${esc(g.docId)}" type="button">
      <div style="position:relative;width:52px;height:52px;border-radius:8px;overflow:hidden;flex-shrink:0">${renderCoverHtml(g, 'coll-thumb')}</div>
      <div style="min-width:0">
        <div class="coll-title">${esc(displayTitle(g))}</div>
        <div class="coll-sub">${esc(subBits.join(' · '))}</div>
      </div>
      <div class="coll-tags coll-tags-col">${pills.join('')}</div>
      <div class="coll-extra" style="font-size:12px;color:var(--ink-4)">${g.year || ''}</div>
    </button>`;
  }).join('') + (filtered.length > 250 ? `<div class="empty-state">已显示前 250 款，请使用上方搜索或筛选缩小范围（共 ${filtered.length} 款）。</div>` : '');

  $$('.coll-row', list).forEach((el) => {
    el.addEventListener('click', () => openDetail(el.dataset.id));
  });
}

function renderPhysical() {
  const all = state.games.filter((g) => !g.private || isAdmin());
  const total = Math.max(1, all.length);
  const phyCount = all.filter(hasPhysicalSpecs).length;
  const ttsCount = all.filter((g) => g.ttsData && g.ttsData.hasTts).length;
  const ruleCount = all.filter((g) => g.rulebooks && g.rulebooks.length).length;
  const modelCount = all.filter((g) => g.models3d && g.models3d.length).length;
  const driveCount = all.filter((g) => Boolean(g.gdriveFolderUrl)).length;

  const cards = [
    { label: '物理规格录入', val: phyCount, pct: (phyCount / total) * 100, color: 'var(--ok)', sub: `占全部 ${all.length} 款的 ${((phyCount / total) * 100).toFixed(1)}%` },
    { label: '已关联 TTS 卡图', val: ttsCount, pct: (ttsCount / total) * 100, color: '#8fc7ff', sub: '含 Workshop 模组与卡组索引' },
    { label: '已关联规则书', val: ruleCount, pct: (ruleCount / total) * 100, color: '#e2be76', sub: `合计 ${all.reduce((s, g) => s + (g.rulebooks?.length || 0), 0)} 份文档` },
    { label: '已关联 Google Drive', val: driveCount, pct: (driveCount / total) * 100, color: 'var(--accent-hi)', sub: '大文件 / 卡图 / 原件冷存储' },
    { label: '3D 模型记录', val: modelCount, pct: (modelCount / total) * 100, color: '#c7a0e8', sub: '可随时补充 STL / 3MF 链接' },
  ];

  $('#physicalDashboard').innerHTML = cards.map((c) => `
    <div class="metric-card">
      <div class="metric-label">${c.label}</div>
      <div class="metric-val">${c.val}</div>
      <div class="metric-bar"><i style="width:${Math.min(100, Math.max(c.val ? 2 : 0, c.pct))}%;--bar-color:${c.color}"></i></div>
      <div class="metric-sub">${c.sub}</div>
    </div>
  `).join('');

  const pFilters = [
    { id: 'all', label: '全部' },
    { id: 'has-unbox', label: `3D 开盒图鉴 (${state.unboxGames.length})` },
    { id: 'missing-phy', label: '待录物理规格' },
    { id: 'has-phy', label: '已录物理规格' },
    { id: 'has-tts', label: '有 TTS 卡图' },
    { id: 'has-3d', label: '有 3D 模型' },
  ];
  const chips = $('#physicalFilterChips');
  chips.innerHTML = pFilters.map((f) =>
    `<button class="chip-btn ${state.physicalFilter === f.id ? 'active' : ''}" data-pf="${f.id}" type="button">${f.label}</button>`
  ).join('') + `<a class="btn btn-sm" style="margin-left:auto" href="/unbox/">进入 3D 开盒展厅 →</a>`;
  $$('.chip-btn', chips).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.physicalFilter = btn.dataset.pf;
      renderPhysical();
    });
  });

  let list = sortGames(getFilteredGames());
  if (state.physicalFilter === 'has-unbox') list = list.filter((g) => Boolean(findUnboxEntry(g)));
  if (state.physicalFilter === 'missing-phy') list = list.filter((g) => !hasPhysicalSpecs(g));
  if (state.physicalFilter === 'has-phy') list = list.filter(hasPhysicalSpecs);
  if (state.physicalFilter === 'has-tts') list = list.filter((g) => g.ttsData && g.ttsData.hasTts);
  if (state.physicalFilter === 'has-3d') list = list.filter((g) => g.models3d && g.models3d.length);

  const grid = $('#physicalGrid');
  if (!list.length) {
    grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1">没有符合条件的桌游</div>';
    return;
  }
  grid.innerHTML = list.slice(0, 120).map((g) => {
    const p = g.physical || {};
    const unbox = findUnboxEntry(g);
    const sleeveCount = Array.isArray(p.sleeveSpecs) ? p.sleeveSpecs.reduce((s, x) => s + (Number(x.count) || 0), 0) : 0;
    const pills = [];
    if (unbox) pills.push(`<span class="pill unbox">3D 开盒 · ${unbox.cards_count} 卡</span>`);
    if (p.boxDimsMm) pills.push(`<span class="pill phy">${esc(p.boxDimsMm)} mm</span>`);
    if (sleeveCount) pills.push(`<span class="pill phy">牌套 ${sleeveCount}</span>`);
    if (g.ttsData && g.ttsData.hasTts) {
      const label = g.ttsData.totalCards ? `TTS ${g.ttsData.totalCards} 卡` : `TTS ${g.ttsData.modCount} 模组`;
      pills.push(`<span class="pill tts">${label}</span>`);
    }
    if (g.models3d && g.models3d.length) pills.push(`<span class="pill m3d">3D ${g.models3d.length}</span>`);
    if (!pills.length) pills.push('<span class="pill">待补充物理规格</span>');

    return `<button class="phy-card" data-id="${esc(g.docId)}" type="button">
      <div style="width:58px;height:58px;border-radius:8px;overflow:hidden;flex-shrink:0">${renderCoverHtml(g)}</div>
      <div class="phy-card-info">
        <div class="phy-card-title">${esc(displayTitle(g))}</div>
        <div class="phy-card-meta">${esc([g.location, g.rank ? `BGG #${g.rank}` : '', g.playerRange].filter(Boolean).join(' · '))}</div>
        <div class="coll-tags">${pills.join('')}</div>
      </div>
    </button>`;
  }).join('');
  $$('.phy-card', grid).forEach((el) => {
    el.addEventListener('click', () => openDetail(el.dataset.id, 'physical'));
  });
}

/* ─── Deep Link Routing (?game=<id> or /game/<id>) ─── */
function getGameLinkSlug(g) {
  if (!g) return '';
  return g.bggId ? String(g.bggId) : String(g.docId || '');
}

function getGameShareUrl(g) {
  const slug = getGameLinkSlug(g);
  return `${window.location.origin}/game/${encodeURIComponent(slug)}`;
}

function extractGameTokenFromUrl() {
  const m = window.location.pathname.match(/^\/game\/([^/]+)\/?$/);
  if (m && m[1]) return decodeURIComponent(m[1]).trim();
  const q = new URLSearchParams(window.location.search).get('game');
  return q ? q.trim() : '';
}

function findGameByToken(token) {
  if (!token) return null;
  const low = token.toLowerCase();
  const pool = state.games.filter((g) => !g.private || isAdmin());
  return (
    pool.find((g) => String(g.bggId || '') === token) ||
    pool.find((g) => String(g.docId || '').toLowerCase() === low) ||
    pool.find((g) => String(g.docId || '').toLowerCase() === `bgg-${low}`) ||
    null
  );
}

function openGameFromUrl() {
  const token = extractGameTokenFromUrl();
  if (!token) {
    if (state.selectedId) closeDetail({ updateUrl: false });
    return;
  }
  const hit = findGameByToken(token);
  if (hit && state.selectedId !== hit.docId) {
    openDetail(hit.docId, 'overview', { pushUrl: false });
  }
}

/* ─── Detail Modal ─── */
function openDetail(docId, subtab = 'overview', { pushUrl = true } = {}) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  state.selectedId = docId;
  state.selectedDraft = clone(g);
  state.selectedDraft.bucket = normalizeBucket(state.selectedDraft.bucket);
  state.selectedDraft.physical = state.selectedDraft.physical || { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' };
  state.selectedDraft.components = state.selectedDraft.components || [];
  state.selectedDraft.models3d = state.selectedDraft.models3d || [];
  state.selectedDraft.customLinks = state.selectedDraft.customLinks || [];
  state.selectedDraft.gallery = state.selectedDraft.gallery || [];
  state.selectedSubtab = subtab;

  const cov = $('#detailCover');
  cov.onerror = () => { cov.src = TRANSPARENT_PX; cov.hidden = true; };
  if (g.coverUrl) {
    cov.src = g.coverUrl;
    cov.hidden = false;
  } else {
    cov.src = TRANSPARENT_PX;
    cov.hidden = true;
  }
  $('#detailTitle').textContent = displayTitle(g);
  $('#detailSubtitle').textContent = displaySubtitle(g);
  $('#saveStatus').textContent = '';
  $('#detailFooter').hidden = !isAdmin();

  $('#detailOverlay').hidden = false;
  document.body.style.overflow = 'hidden';
  if (pushUrl) {
    const slug = getGameLinkSlug(g);
    const nextUrl = `/game/${encodeURIComponent(slug)}`;
    if (window.location.pathname + window.location.search !== nextUrl) {
      history.pushState({ gameId: docId }, '', nextUrl);
    }
  }
  renderDetailSubtab();
}

function closeDetail({ updateUrl = true } = {}) {
  $('#detailOverlay').hidden = true;
  const cov = $('#detailCover');
  if (cov) { cov.src = TRANSPARENT_PX; cov.hidden = true; }
  document.body.style.overflow = '';
  state.selectedId = null;
  state.selectedDraft = null;
  if (updateUrl && extractGameTokenFromUrl()) {
    history.pushState({}, '', '/');
  }
}

function renderDetailSubtab() {
  const g = state.selectedDraft;
  if (!g) return;
  const editable = isAdmin();
  $$('.subtab').forEach((t) => {
    t.classList.toggle('active', t.dataset.subtab === state.selectedSubtab);
  });

  const body = $('#detailBody');
  if (state.selectedSubtab === 'overview') {
    body.innerHTML = renderOverviewTab(g, editable);
    if (editable) bindOverviewInputs(g, body);
  } else if (state.selectedSubtab === 'rules') {
    body.innerHTML = renderRulesTab(g, editable);
    if (editable) bindRulesInputs(g, body);
  } else if (state.selectedSubtab === 'physical') {
    body.innerHTML = renderPhysicalTab(g, editable);
    if (editable) bindPhysicalInputs(g, body);
  } else if (state.selectedSubtab === 'cards') {
    body.innerHTML = renderCardsTab(g, editable);
    if (editable) bindCardsInputs(g, body);
  }
}

function renderOverviewTab(g, editable) {
  const d = editable ? '' : 'disabled';
  const bm = bucketMeta(g.bucket);
  const kvs = [
    { k: 'BGG 排名', v: g.rank ? `#${g.rank}` : '—' },
    { k: 'BGG 评分 / 复杂度', v: `${g.bggRating || '—'} / ${g.weight || '—'}` },
    { k: '人数 / 时长', v: `${g.playerRange || '—'}${g.playTimeMin ? ` · ${g.playTimeMin} 分钟` : ''}` },
    { k: '集石排名 / 分类', v: g.jishi ? `${g.jishi.jrank ? `#${g.jishi.jrank}` : '—'} · ${bm.label}` : bm.label },
  ];
  const extLinks = [];
  if (g.bggId) extLinks.push(`<a class="btn btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}" target="_blank" rel="noopener">BGG 主页 ↗</a>`);
  if (g.jishi && g.jishi.url) extLinks.push(`<a class="btn btn-sm" href="${esc(g.jishi.url)}" target="_blank" rel="noopener">集石详情 ↗</a>`);
  if (g.gdriveFolderUrl) extLinks.push(`<a class="btn btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">Google Drive 目录 ↗</a>`);

  return `
    ${renderUnboxCallout(g)}
    <div class="kv-grid">${kvs.map((x) => `<div class="kv-box"><div class="kv-k">${x.k}</div><div class="kv-v">${esc(x.v)}</div></div>`).join('')}</div>
    ${extLinks.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px">${extLinks.join('')}</div>` : ''}
    <div class="section-block">
      <div class="section-title-row"><h3 class="section-title">收藏信息${editable ? '（可直接编辑并保存）' : '（只读）'}</h3></div>
      <div class="form-grid">
        <label class="field">
          <span>中文名 / 显示名</span>
          <input data-field="zhName" value="${esc(g.zhName || g.name || '')}" ${d}>
        </label>
        <label class="field">
          <span>英文原名</span>
          <input data-field="enName" value="${esc(g.enName || '')}" ${d}>
        </label>
        <label class="field">
          <span>收藏状态</span>
          <select data-field="status" ${d}>
            <option value="own" ${g.status === 'own' ? 'selected' : ''}>已拥有</option>
            <option value="want" ${g.status === 'want' ? 'selected' : ''}>想玩/想买</option>
            <option value="" ${!g.status ? 'selected' : ''}>未标记</option>
          </select>
        </label>
        <label class="field">
          <span>存放位置</span>
          <input data-field="location" value="${esc(g.location || '')}" placeholder="客厅 / 卧室" ${d}>
        </label>
        <label class="field">
          <span>分类列</span>
          <select data-field="bucket" ${d}>
            ${BUCKETS.map((b) => `<option value="${b.id}" ${g.bucket === b.id ? 'selected' : ''}>${b.label}</option>`).join('')}
          </select>
        </label>
        <label class="field">
          <span>上手难度</span>
          <select data-field="difficulty" ${d}>
            <option value="easy" ${g.difficulty === 'easy' ? 'selected' : ''}>简单</option>
            <option value="medium" ${g.difficulty === 'medium' ? 'selected' : ''}>中等</option>
            <option value="hard" ${g.difficulty === 'hard' ? 'selected' : ''}>困难</option>
            <option value="" ${!g.difficulty ? 'selected' : ''}>未指定</option>
          </select>
        </label>
        <label class="field">
          <span>数量</span>
          <input data-field="quantity" type="number" min="0" value="${esc(g.quantity ?? 0)}" ${d}>
        </label>
        <label class="field">
          <span>版本 / 语言</span>
          <input data-field="edition" value="${esc(g.edition || '')}" placeholder="中文版 / 典藏版" ${d}>
        </label>
        <label class="field">
          <span>BGG ID</span>
          <input data-field="bggId" type="number" min="0" value="${esc(g.bggId ?? '')}" placeholder="例如：182028" ${d}>
        </label>
        <div class="span-2 check-row">
          <label class="check-item"><input type="checkbox" data-check="sleeves" ${g.sleeves ? 'checked' : ''} ${d}> 已套牌套</label>
          <label class="check-item"><input type="checkbox" data-check="organizer" ${g.organizer ? 'checked' : ''} ${d}> 有收纳内衬</label>
          <label class="check-item"><input type="checkbox" data-check="upgrades" ${g.upgrades ? 'checked' : ''} ${d}> 有配件升级</label>
          <label class="check-item"><input type="checkbox" data-check="private" ${g.private ? 'checked' : ''} ${d}> 仅自己可见</label>
        </div>
        <label class="field span-2">
          <span>个人备注</span>
          <textarea data-field="notes" rows="3" ${d}>${esc(g.notes || '')}</textarea>
        </label>
      </div>
    </div>
    ${(g.categories?.length || g.mechanics?.length) ? `
      <div class="section-block">
        <div class="section-title-row"><h3 class="section-title">分类与机制</h3></div>
        <div class="coll-tags">
          ${(g.categories || []).map((c) => `<span class="pill">${esc(c)}</span>`).join('')}
          ${(g.mechanics || []).map((m) => `<span class="pill">${esc(m)}</span>`).join('')}
        </div>
      </div>` : ''}
  `;
}

function bindOverviewInputs(g, root) {
  $$('[data-field]', root).forEach((el) => {
    el.addEventListener('input', () => {
      const k = el.dataset.field;
      if (k === 'quantity') g[k] = Number(el.value) || 0;
      else if (k === 'bggId') g[k] = Number(el.value) > 0 ? Number(el.value) : null;
      else g[k] = el.value;
      if (k === 'zhName' && el.value.trim()) g.name = el.value.trim();
    });
  });
  $$('[data-check]', root).forEach((el) => {
    el.addEventListener('change', () => { g[el.dataset.check] = el.checked; });
  });
}

function renderRulesTab(g, editable) {
  const rbs = g.rulebooks || [];
  const clinks = g.customLinks || [];
  return `
    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">本地索引规则书（${rbs.length}）</h3>
        ${g.gdriveFolderUrl ? `<a class="btn btn-sm btn-primary" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">打开 Google Drive 目录 ↗</a>` : ''}
      </div>
      ${rbs.length ? rbs.map((r) => `
        <div class="list-card">
          <div class="list-card-main">
            <div class="list-card-title">${esc(r.name)}</div>
            <div class="list-card-sub">${[r.ext?.toUpperCase(), r.pages ? `${r.pages} 页` : '', formatBytes(r.sizeBytes)].filter(Boolean).join(' · ')}</div>
          </div>
          ${r.driveUrl ? `<a class="btn btn-sm" href="${esc(r.driveUrl)}" target="_blank" rel="noopener">云盘查看</a>` : ''}
        </div>`).join('') : '<div class="empty-state" style="padding:18px">暂无已索引的 PDF 规则书</div>'}
    </div>
    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">自定义资源链接（规则视频 / 勘误 / 翻译）</h3>
        ${editable ? '<button id="addCustomLinkBtn" class="btn btn-sm" type="button">＋ 添加链接</button>' : ''}
      </div>
      <div id="customLinksWrap">
        ${clinks.length ? clinks.map((l, idx) => editable ? `
          <div class="dyn-row link" data-idx="${idx}">
            <input placeholder="标题" value="${esc(l.title || '')}" data-lk="title">
            <input placeholder="https://..." value="${esc(l.url || '')}" data-lk="url">
            <button class="icon-btn" type="button" data-del-link="${idx}" title="移除">${CLOSE_ICON_SVG}</button>
          </div>` : `
          <div class="list-card">
            <div class="list-card-main">
              <div class="list-card-title">${esc(l.title || l.url)}</div>
              <div class="list-card-sub">${esc(l.url || '')}</div>
            </div>
            ${l.url ? `<a class="btn btn-sm" href="${esc(l.url)}" target="_blank" rel="noopener">打开 ↗</a>` : ''}
          </div>`).join('') : '<div class="empty-state" style="padding:14px">暂无自定义链接</div>'}
      </div>
    </div>
    ${g.stickersCount || g.photoCount ? `
      <div class="section-block">
        <div class="coll-tags">
          ${g.stickersCount ? `<span class="pill">贴条类文件：${g.stickersCount}</span>` : ''}
          ${g.photoCount ? `<span class="pill">照片类文件：${g.photoCount}</span>` : ''}
        </div>
      </div>` : ''}
  `;
}

function bindRulesInputs(g, root) {
  const addBtn = $('#addCustomLinkBtn', root);
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      g.customLinks.push({ title: '', url: '' });
      renderDetailSubtab();
    });
  }
  $$('.dyn-row.link', root).forEach((row) => {
    const idx = Number(row.dataset.idx);
    $$('[data-lk]', row).forEach((inp) => {
      inp.addEventListener('input', () => { g.customLinks[idx][inp.dataset.lk] = inp.value; });
    });
  });
  $$('[data-del-link]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      g.customLinks.splice(Number(btn.dataset.delLink), 1);
      renderDetailSubtab();
    });
  });
}

function renderPhysicalTab(g, editable) {
  const d = editable ? '' : 'disabled';
  const p = g.physical || {};
  const sleeves = p.sleeveSpecs || [];
  const comps = g.components || [];
  const totalSleeves = sleeves.reduce((s, x) => s + (Number(x.count) || 0), 0);

  return `
    ${renderUnboxCallout(g)}
    <div class="section-block">
      <div class="section-title-row"><h3 class="section-title">盒规与收纳参数</h3></div>
      <div class="form-grid">
        <label class="field">
          <span>盒尺寸（长×宽×高 mm）</span>
          <input data-phy="boxDimsMm" value="${esc(p.boxDimsMm || '')}" placeholder="例如：295x295x70" ${d}>
        </label>
        <label class="field">
          <span>重量（克 g）</span>
          <input data-phy="weightGrams" type="number" min="0" value="${esc(p.weightGrams ?? '')}" placeholder="例如：1850" ${d}>
        </label>
        <label class="field span-2">
          <span>收纳说明 / 内衬情况</span>
          <textarea data-phy="storageNotes" rows="2" placeholder="是否适配 Kallax、是否 3D 打印收纳盒、分装袋方案…" ${d}>${esc(p.storageNotes || '')}</textarea>
        </label>
        <label class="field span-2">
          <span>配件总览备注</span>
          <textarea data-phy="componentSummary" rows="2" placeholder="例如：主版图×1，玩家板×4，木质米宝×40…" ${d}>${esc(p.componentSummary || '')}</textarea>
        </label>
      </div>
    </div>

    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">牌套规格（合计 ${totalSleeves} 张）</h3>
        ${editable ? '<button id="addSleeveBtn" class="btn btn-sm" type="button">＋ 添加牌套</button>' : ''}
      </div>
      ${sleeves.length ? sleeves.map((s, idx) => editable ? `
        <div class="dyn-row sleeve" data-sidx="${idx}">
          <input placeholder="尺寸如 63.5×88" value="${esc(s.sizeMm || '')}" data-sk="sizeMm">
          <input type="number" min="0" placeholder="张数" value="${esc(s.count ?? '')}" data-sk="count">
          <input placeholder="备注 / 品牌" value="${esc(s.note || '')}" data-sk="note">
          <button class="icon-btn" type="button" data-del-sleeve="${idx}" title="移除">${CLOSE_ICON_SVG}</button>
        </div>` : `
        <div class="list-card">
          <div class="list-card-main">
            <div class="list-card-title">${esc(s.sizeMm || '未填尺寸')} mm × ${esc(s.count || 0)} 张</div>
            ${s.note ? `<div class="list-card-sub">${esc(s.note)}</div>` : ''}
          </div>
        </div>`).join('') : '<div class="empty-state" style="padding:14px">暂无牌套规格记录</div>'}
    </div>

    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">物理配件清单（${comps.length}）</h3>
        ${editable ? '<button id="addCompBtn" class="btn btn-sm" type="button">＋ 添加配件</button>' : ''}
      </div>
      ${comps.length ? comps.map((c, idx) => editable ? `
        <div class="dyn-row comp" data-cidx="${idx}">
          <input placeholder="配件名" value="${esc(c.name || '')}" data-ck="name">
          <input type="number" min="0" placeholder="数量" value="${esc(c.count ?? '')}" data-ck="count">
          <input placeholder="材质 / 颜色 / 说明" value="${esc(c.note || '')}" data-ck="note">
          <button class="icon-btn" type="button" data-del-comp="${idx}" title="移除">${CLOSE_ICON_SVG}</button>
        </div>` : `
        <div class="list-card">
          <div class="list-card-main">
            <div class="list-card-title">${esc(c.name || '未命名配件')} × ${esc(c.count || 0)}</div>
            ${c.note ? `<div class="list-card-sub">${esc(c.note)}</div>` : ''}
          </div>
        </div>`).join('') : '<div class="empty-state" style="padding:14px">暂无物理配件明细</div>'}
    </div>
  `;
}

function bindPhysicalInputs(g, root) {
  $$('[data-phy]', root).forEach((el) => {
    el.addEventListener('input', () => {
      const k = el.dataset.phy;
      g.physical[k] = k === 'weightGrams' ? (el.value === '' ? null : Number(el.value)) : el.value;
    });
  });
  const addS = $('#addSleeveBtn', root);
  if (addS) addS.addEventListener('click', () => {
    g.physical.sleeveSpecs = g.physical.sleeveSpecs || [];
    g.physical.sleeveSpecs.push({ sizeMm: '', count: '', note: '' });
    renderDetailSubtab();
  });
  $$('.dyn-row.sleeve', root).forEach((row) => {
    const idx = Number(row.dataset.sidx);
    $$('[data-sk]', row).forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.sk;
        g.physical.sleeveSpecs[idx][k] = k === 'count' ? (inp.value === '' ? '' : Number(inp.value)) : inp.value;
      });
    });
  });
  $$('[data-del-sleeve]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      g.physical.sleeveSpecs.splice(Number(btn.dataset.delSleeve), 1);
      renderDetailSubtab();
    });
  });
  const addC = $('#addCompBtn', root);
  if (addC) addC.addEventListener('click', () => {
    g.components = g.components || [];
    g.components.push({ name: '', count: 1, note: '' });
    renderDetailSubtab();
  });
  $$('.dyn-row.comp', root).forEach((row) => {
    const idx = Number(row.dataset.cidx);
    $$('[data-ck]', row).forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.ck;
        g.components[idx][k] = k === 'count' ? (inp.value === '' ? '' : Number(inp.value)) : inp.value;
      });
    });
  });
  $$('[data-del-comp]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      g.components.splice(Number(btn.dataset.delComp), 1);
      renderDetailSubtab();
    });
  });
}

function renderCardsTab(g, editable) {
  const tts = g.ttsData || { hasTts: false, mods: [] };
  const models = g.models3d || [];
  const gallery = g.gallery || [];

  return `
    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">TTS 模组与卡牌索引（${tts.modCount || 0} 个模组）</h3>
        ${g.gdriveFolderUrl ? `<a class="btn btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">Drive 原件 ↗</a>` : ''}
      </div>
      ${tts.mods && tts.mods.length ? tts.mods.map((m) => `
        <div class="list-card">
          <div class="list-card-main">
            <div class="list-card-title">${esc(m.saveName || m.modFolder)} ${m.language ? `<span class="pill">${esc(m.language)}</span>` : ''} ${m.extracted ? '<span class="pill phy">已切图</span>' : '<span class="pill">待切图</span>'}</div>
            <div class="list-card-sub">
              Workshop #${esc(m.workshopId)}
              ${m.deckCount ? ` · ${m.deckCount} 牌组` : ''}
              ${m.cardCount ? ` · ${m.cardCount} 张卡` : ''}
              ${m.imageCount ? ` · ${m.imageCount} 素材图` : ''}
            </div>
            ${m.gdriveProcessedPath ? `<div class="list-card-sub">Drive 路径：${esc(m.gdriveProcessedPath)}</div>` : ''}
          </div>
          ${m.workshopId ? `<a class="btn btn-sm" href="https://steamcommunity.com/sharedfiles/filedetails/?id=${esc(m.workshopId)}" target="_blank" rel="noopener">Steam ↗</a>` : ''}
        </div>`).join('') : '<div class="empty-state" style="padding:14px">暂未关联 TTS 模组数据</div>'}
    </div>

    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">3D 打印模型（${models.length}）</h3>
        ${editable ? '<button id="addModelBtn" class="btn btn-sm" type="button">＋ 添加模型</button>' : ''}
      </div>
      ${models.length ? models.map((m, idx) => editable ? `
        <div class="dyn-row model" data-midx="${idx}">
          <input placeholder="模型名称" value="${esc(m.name || '')}" data-mk="name">
          <input placeholder="Drive / 链接" value="${esc(m.driveUrl || '')}" data-mk="driveUrl">
          <select data-mk="printStatus">
            ${Object.entries(PRINT_STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${m.printStatus === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <button class="icon-btn" type="button" data-del-model="${idx}" title="移除">${CLOSE_ICON_SVG}</button>
        </div>` : `
        <div class="list-card">
          <div class="list-card-main">
            <div class="list-card-title">${esc(m.name)} <span class="pill m3d">${PRINT_STATUS_LABELS[m.printStatus] || '未打印'}</span></div>
            <div class="list-card-sub">${esc([m.format?.toUpperCase(), m.notes].filter(Boolean).join(' · '))}</div>
          </div>
          ${m.driveUrl ? `<a class="btn btn-sm" href="${esc(m.driveUrl)}" target="_blank" rel="noopener">原件 ↗</a>` : ''}
        </div>`).join('') : '<div class="empty-state" style="padding:14px">暂无 3D 模型记录</div>'}
    </div>

    <div class="section-block">
      <div class="section-title-row">
        <h3 class="section-title">实拍 / 补充图集链接（${gallery.length}）</h3>
        ${editable ? '<button id="addGalleryBtn" class="btn btn-sm" type="button">＋ 添加图片链接</button>' : ''}
      </div>
      ${gallery.length ? gallery.map((img, idx) => editable ? `
        <div class="dyn-row link" data-gidx="${idx}">
          <input placeholder="说明" value="${esc(img.caption || '')}" data-gk="caption">
          <input placeholder="https://..." value="${esc(img.url || '')}" data-gk="url">
          <button class="icon-btn" type="button" data-del-gallery="${idx}" title="移除">${CLOSE_ICON_SVG}</button>
        </div>` : `
        <div class="list-card">
          <div class="list-card-main">
            <div class="list-card-title">${esc(img.caption || '图片')}</div>
            <div class="list-card-sub">${esc(img.url || '')}</div>
          </div>
          ${img.url ? `<a class="btn btn-sm" href="${esc(img.url)}" target="_blank" rel="noopener">查看 ↗</a>` : ''}
        </div>`).join('') : '<div class="empty-state" style="padding:14px">暂无补充图集（后续可同步 R2 或 Drive 图片直链）</div>'}
    </div>
  `;
}

function bindCardsInputs(g, root) {
  const addM = $('#addModelBtn', root);
  if (addM) addM.addEventListener('click', () => {
    g.models3d.push({ name: '', format: 'stl', previewUrl: '', driveUrl: g.gdriveFolderUrl || '', printStatus: 'unprinted', notes: '' });
    renderDetailSubtab();
  });
  $$('.dyn-row.model', root).forEach((row) => {
    const idx = Number(row.dataset.midx);
    $$('[data-mk]', row).forEach((el) => {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
        g.models3d[idx][el.dataset.mk] = el.value;
      });
    });
  });
  $$('[data-del-model]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      g.models3d.splice(Number(btn.dataset.delModel), 1);
      renderDetailSubtab();
    });
  });

  const addG = $('#addGalleryBtn', root);
  if (addG) addG.addEventListener('click', () => {
    g.gallery.push({ caption: '', url: '' });
    renderDetailSubtab();
  });
  $$('.dyn-row.link[data-gidx]', root).forEach((row) => {
    const idx = Number(row.dataset.gidx);
    $$('[data-gk]', row).forEach((el) => {
      el.addEventListener('input', () => { g.gallery[idx][el.dataset.gk] = el.value; });
    });
  });
  $$('[data-del-gallery]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      g.gallery.splice(Number(btn.dataset.delGallery), 1);
      renderDetailSubtab();
    });
  });
}

/* ─── Save / Create / Delete ─── */
async function saveCurrentDraft() {
  if (!isAdmin() || !state.selectedDraft) return;
  const g = state.selectedDraft;
  g.private = Boolean(g.private);
  g.bucket = normalizeBucket(g.bucket);
  g.updatedAt = new Date().toISOString();
  g.physical.sleeveSpecs = (g.physical.sleeveSpecs || []).filter((s) => s.sizeMm || s.count || s.note);
  g.components = (g.components || []).filter((c) => c.name || c.note);
  g.customLinks = (g.customLinks || []).filter((l) => l.title || l.url);
  g.models3d = (g.models3d || []).filter((m) => m.name || m.driveUrl);
  g.gallery = (g.gallery || []).filter((x) => x.caption || x.url);

  const btn = $('#saveGameBtn');
  const st = $('#saveStatus');
  btn.disabled = true;
  st.textContent = '保存中…';

  try {
    if (state.mode === 'firestore' && state.fb) {
      const { db, fsMod } = state.fb;
      await fsMod.setDoc(fsMod.doc(db, 'games', g.docId), g, { merge: true });
    } else {
      savePreviewOverride(g.docId, g);
    }
    const idx = state.games.findIndex((x) => x.docId === g.docId);
    if (idx >= 0) state.games[idx] = clone(g);
    else state.games.unshift(clone(g));

    $('#detailTitle').textContent = displayTitle(g);
    $('#detailSubtitle').textContent = displaySubtitle(g);
    st.textContent = '已保存';
    renderAll();
    showToast(state.mode === 'firestore' ? '已保存到 Firestore' : '已保存到本地预览');
  } catch (err) {
    console.error('save failed:', err);
    st.textContent = '保存失败';
    showToast(`保存失败：${err.message}`, 4000);
  } finally {
    btn.disabled = false;
  }
}

async function deleteCurrentGame() {
  if (!isAdmin() || !state.selectedDraft) return;
  const g = state.selectedDraft;
  if (!confirm(`确定删除「${displayTitle(g)}」？`)) return;
  try {
    if (state.mode === 'firestore' && state.fb) {
      const { db, fsMod } = state.fb;
      await fsMod.deleteDoc(fsMod.doc(db, 'games', g.docId));
    } else {
      addPreviewDeleted(g.docId);
    }
    state.games = state.games.filter((x) => x.docId !== g.docId);
    closeDetail();
    renderAll();
    showToast('已删除');
  } catch (err) {
    showToast(`删除失败：${err.message}`, 4000);
  }
}

async function handleAddSubmit(ev) {
  ev.preventDefault();
  if (!isAdmin()) return;
  const fd = new FormData(ev.target);
  const name = String(fd.get('name') || '').trim();
  if (!name) return;
  const bggId = Number(fd.get('bggId') || 0) || 0;
  const docId = bggId > 0 ? `bgg-${bggId}` : `manual-${Date.now()}`;
  const newGame = {
    docId,
    key: bggId > 0 ? `bgg:${bggId}` : `manual:${Date.now()}`,
    bggId,
    name,
    zhName: name,
    enName: String(fd.get('enName') || '').trim(),
    year: Number(fd.get('year') || 0) || null,
    status: String(fd.get('status') || 'own'),
    quantity: fd.get('status') === 'own' ? 1 : 0,
    location: String(fd.get('location') || '').trim(),
    locations: fd.get('location') ? [String(fd.get('location')).trim()] : [],
    edition: '',
    notes: String(fd.get('notes') || '').trim(),
    sleeves: false,
    organizer: false,
    upgrades: false,
    expansions: [],
    tags: [],
    private: false,
    manual: true,
    coverUrl: '',
    bucket: String(fd.get('bucket') || 'other'),
    difficulty: String(fd.get('difficulty') || 'medium'),
    rank: null,
    rankBucket: '',
    playerRange: '',
    categories: [],
    mechanics: [],
    rulebooks: [],
    customLinks: [],
    ttsData: { hasTts: false, modCount: 0, extractedCount: 0, totalDecks: 0, totalCards: 0, totalImages: 0, mods: [] },
    physical: { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' },
    components: [],
    models3d: [],
    gallery: [],
    updatedAt: new Date().toISOString(),
  };

  try {
    if (state.mode === 'firestore' && state.fb) {
      const { db, fsMod } = state.fb;
      await fsMod.setDoc(fsMod.doc(db, 'games', docId), newGame, { merge: true });
    } else {
      savePreviewOverride(docId, newGame);
    }
    const existing = state.games.findIndex((x) => x.docId === docId);
    if (existing >= 0) state.games[existing] = newGame;
    else state.games.unshift(newGame);

    ev.target.reset();
    $('#addOverlay').hidden = true;
    renderAll();
    openDetail(docId, 'overview');
    showToast('已创建新桌游');
  } catch (err) {
    showToast(`创建失败：${err.message}`, 4000);
  }
}

/* ─── Events ─── */
function bindEvents() {
  $$('.tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.view;
      $$('.tab[data-view]').forEach((t) => {
        const on = t === btn;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${state.activeView}`));
    });
  });

  $('#searchInput').addEventListener('input', (e) => {
    state.filters.q = e.target.value;
    renderAll();
  });
  const filterMap = {
    '#filterPlayers': 'players',
    '#filterDiff': 'diff',
    '#filterRank': 'rank',
    '#filterLocation': 'location',
    '#filterData': 'data',
  };
  for (const [sel, key] of Object.entries(filterMap)) {
    $(sel).addEventListener('change', (e) => {
      state.filters[key] = e.target.value;
      renderAll();
    });
  }
  $('#clearFiltersBtn').addEventListener('click', () => {
    state.filters = { q: '', players: '', diff: '', rank: '', location: '', data: '' };
    $('#searchInput').value = '';
    Object.keys(filterMap).forEach((s) => { $(s).value = ''; });
    renderAll();
  });

  $('#sortSelect').addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderCollection();
  });

  $('#authBtn').addEventListener('click', async () => {
    if (state.mode === 'firestore' && state.fb) {
      const { auth, authMod } = state.fb;
      try {
        if (state.user) {
          await authMod.signOut(auth);
          showToast('已退出登录');
        } else {
          const provider = new authMod.GoogleAuthProvider();
          await authMod.signInWithPopup(auth, provider);
          showToast('登录成功');
        }
      } catch (err) {
        showToast(`登录操作失败：${err.message}`, 4000);
      }
    } else {
      state.previewAdmin = !state.previewAdmin;
      localStorage.setItem(LOCAL_ADMIN_KEY, state.previewAdmin ? '1' : '0');
      renderAll();
      if (state.selectedDraft) renderDetailSubtab();
      $('#detailFooter').hidden = !isAdmin();
      showToast(state.previewAdmin ? '已开启本地试编辑（暂存浏览器）' : '已切换为只读浏览');
    }
  });

  $('#closeDetailBtn').addEventListener('click', () => closeDetail());
  const copyBtn = $('#copyDetailLinkBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      if (!state.selectedDraft) return;
      const shareUrl = getGameShareUrl(state.selectedDraft);
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast(`已复制直达链接：${shareUrl}`);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showToast(`已复制直达链接：${shareUrl}`);
      }
    });
  }
  $('#detailOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'detailOverlay') closeDetail();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#detailOverlay').hidden) closeDetail();
    else if (!$('#addOverlay').hidden) $('#addOverlay').hidden = true;
  });
  window.addEventListener('popstate', () => openGameFromUrl());
  $$('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedSubtab = btn.dataset.subtab;
      renderDetailSubtab();
    });
  });
  $('#saveGameBtn').addEventListener('click', saveCurrentDraft);
  $('#deleteGameBtn').addEventListener('click', deleteCurrentGame);

  $('#addGameBtn').addEventListener('click', () => { $('#addOverlay').hidden = false; });
  $('#closeAddBtn').addEventListener('click', () => { $('#addOverlay').hidden = true; });
  $('#cancelAddBtn').addEventListener('click', () => { $('#addOverlay').hidden = true; });
  $('#addOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'addOverlay') $('#addOverlay').hidden = true;
  });
  $('#addForm').addEventListener('submit', handleAddSubmit);

  $('#exportJsonBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.games, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gosoviet-tablegame-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  window.addEventListener('resize', () => {
    if (state.activeView === 'shelf') renderShelf();
  });
}

init();
