'use strict';

// The 5 Walls of the Pentagon Bookcase Room (clockwise order)
const PENTAGON_WALLS = [
  { id: 'euro', label: '德式策略', short: '德式', color: '#7ea7cf', hex: 'var(--c-euro)' },
  { id: 'ameri', label: '美式主题', short: '美式', color: '#d47f72', hex: 'var(--c-ameri)' },
  { id: 'party', label: '聚会欢乐', short: '聚会', color: '#dbb768', hex: 'var(--c-party)' },
  { id: 'wargame', label: '战棋推演', short: '战棋', color: '#7db488', hex: 'var(--c-wargame)' },
  { id: 'family', label: '家庭轻策', short: '家庭', color: '#b392cf', hex: 'var(--c-family)' },
];

const DIFF_LABELS = { easy: '简单', medium: '中等', hard: '困难' };
const STATUS_LABELS = { own: '已拥有', want: '想玩/想买', '': '收藏中' };
const LOCAL_OVERRIDE_KEY = 'gosoviet_personal_overrides_v2';
const LOCAL_DELETED_KEY = 'gosoviet_personal_deleted_v2';
const LONG_PRESS_MS = 260;

const state = {
  games: [],
  meta: null,
  unboxGames: [],
  unboxByDrive: new Map(),
  unboxByBgg: new Map(),
  detailCache: new Map(),
  activeView: 'shelf', // 'shelf' | 'collection' | 'detail'
  prevListView: 'shelf',
  activeWallIdx: 0, // 0..4
  wallScrollPos: [0, 0, 0, 0, 0],
  editMode: false,
  filters: { q: '', players: '', diff: '', rank: '', location: '', data: '' },
  sortBy: 'rank',
  selectedId: null,
  selectedDraft: null,
  quickInfoId: null,
  activePileModal: null, // { type, ... }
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

function linkifySpec(str) {
  const safe = esc(str || '');
  return safe.replace(/(https?:\/\/[^\s<>"')）]+)/g, (url) =>
    `<a href="${url}" target="_blank" rel="noopener" style="word-break:break-all">打开原图/资源 ↗</a>`);
}

function showToast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function normalizeBucket(id) {
  if (id === 'american') return 'ameri';
  return PENTAGON_WALLS.some((b) => b.id === id) ? id : 'euro';
}

function wallIndexForBucket(id) {
  const norm = normalizeBucket(id);
  const idx = PENTAGON_WALLS.findIndex((w) => w.id === norm);
  return idx >= 0 ? idx : 0;
}

function bucketMeta(id) {
  return PENTAGON_WALLS[wallIndexForBucket(id)];
}

function displayTitle(g) {
  if (g.zhName && g.zhName.trim()) return g.zhName.trim();
  return g.name || g.docId;
}

function displayEn(g) {
  const zh = displayTitle(g);
  if (g.enName && g.enName.trim() && g.enName.trim() !== zh) return g.enName.trim();
  if (g.name && g.name.trim() && g.name.trim() !== zh) return g.name.trim();
  return '';
}

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (!b) return '';
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

function formatInt(n) {
  const x = Number(n || 0);
  if (!x) return '—';
  return x.toLocaleString('en-US');
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function findUnboxEntry(g) {
  if (!g) return null;
  if (g.gdriveFolderId && state.unboxByDrive.has(g.gdriveFolderId)) {
    return state.unboxByDrive.get(g.gdriveFolderId);
  }
  if (g.gdriveFolderUrl) {
    const m = String(g.gdriveFolderUrl).match(/\/folders\/([^/?#]+)/);
    if (m && state.unboxByDrive.has(m[1])) return state.unboxByDrive.get(m[1]);
  }
  const bgg = Number(g.bggId || 0);
  if (bgg && state.unboxByBgg.has(bgg)) return state.unboxByBgg.get(bgg);
  return null;
}

function renderCoverImg(g, cls = '') {
  const title = displayTitle(g);
  if (g.coverUrl) {
    return `<img class="${cls}" src="${esc(g.coverUrl)}" alt="${esc(title)}" loading="lazy" decoding="async" draggable="false" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex'">
      <div class="cover-placeholder" style="display:none">${esc(title)}</div>`;
  }
  return `<div class="cover-placeholder">${esc(title)}</div>`;
}

/* ─── Personal Browser Storage (Zero-Login Edits) ─── */
function loadOverrides() {
  try { return JSON.parse(localStorage.getItem(LOCAL_OVERRIDE_KEY) || '{}'); } catch { return {}; }
}
function saveOverride(docId, gameObj) {
  const map = loadOverrides();
  map[docId] = gameObj;
  localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(map));
}
function loadDeleted() {
  try { return new Set(JSON.parse(localStorage.getItem(LOCAL_DELETED_KEY) || '[]')); } catch { return new Set(); }
}
function markDeleted(docId) {
  const set = loadDeleted();
  set.add(docId);
  localStorage.setItem(LOCAL_DELETED_KEY, JSON.stringify(Array.from(set)));
  const map = loadOverrides();
  delete map[docId];
  localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(map));
}
function mergeLocalEdits(seedGames) {
  const overrides = loadOverrides();
  const deleted = loadDeleted();
  const byId = new Map();
  for (const g of seedGames) {
    if (!deleted.has(g.docId)) {
      byId.set(g.docId, { ...g, bucket: normalizeBucket(g.bucket) });
    }
  }
  for (const [id, ov] of Object.entries(overrides)) {
    if (!deleted.has(id)) {
      const base = byId.get(id) || {};
      byId.set(id, { ...base, ...ov, bucket: normalizeBucket(ov.bucket || base.bucket) });
    }
  }
  return Array.from(byId.values());
}

/* ─── Deep Link Routing (/game/<id> or ?game=<id>) ─── */
function getGameLinkSlug(g) {
  if (!g) return '';
  return g.bggId ? String(g.bggId) : String(g.docId || '');
}
function getGameShareUrl(g) {
  return `${window.location.origin}/game/${encodeURIComponent(getGameLinkSlug(g))}`;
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
  return (
    state.games.find((g) => String(g.bggId || '') === token) ||
    state.games.find((g) => String(g.docId || '').toLowerCase() === low) ||
    state.games.find((g) => String(g.docId || '').toLowerCase() === `bgg-${low}`) ||
    null
  );
}

/* ─── Lazy Detail Loader (/data/details/<docId>.json) ─── */
async function ensureCardTableData(g) {
  if (!g || !g.docId) return [];
  if (state.detailCache.has(g.docId)) return state.detailCache.get(g.docId);
  if (!g.cardTableCount) {
    state.detailCache.set(g.docId, []);
    return [];
  }
  try {
    const res = await fetch(`/data/details/${encodeURIComponent(g.docId)}.json`);
    if (!res.ok) {
      state.detailCache.set(g.docId, []);
      return [];
    }
    const payload = await res.json();
    const rows = Array.isArray(payload.cardTableRows) ? payload.cardTableRows : [];
    state.detailCache.set(g.docId, rows);
    return rows;
  } catch {
    state.detailCache.set(g.docId, []);
    return [];
  }
}

/* ─── Init ─── */
async function init() {
  bindEvents();
  try {
    const [seedRes, metaRes, unboxRes] = await Promise.all([
      fetch('/data/seed_games.json'),
      fetch('/data/meta.json').catch(() => null),
      fetch('/unbox/manifest.json').catch(() => null),
    ]);
    if (!seedRes.ok) throw new Error('无法加载桌游数据');
    const seed = await seedRes.json();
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
    state.games = mergeLocalEdits(seed);
    renderLocationOptions();
    renderAll();
    syncRouteFromUrl();
  } catch (err) {
    console.error(err);
    $('#pentagonStage').innerHTML = `<div class="empty-state">加载失败：${esc(err.message)}</div>`;
  }
}

/* ─── Filtering & Sorting ─── */
function getFilteredGames() {
  const { q, players, diff, rank, location, data } = state.filters;
  const query = q.trim().toLowerCase();

  return state.games.filter((g) => {
    if (query) {
      const hay = [
        g.name, g.zhName, g.enName, g.bggId, g.location, g.edition, g.notes,
        ...(g.designers || []), ...(g.publishers || []),
        ...(g.categories || []), ...(g.mechanics || []),
        ...((g.jishi && g.jishi.tags) || []),
        ...(g.components || []).map((c) => c.name),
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
      } else if (minP && maxP) {
        if (p < minP || p > maxP) return false;
      } else if (best) {
        if (best !== p) return false;
      } else {
        return false;
      }
    }
    if (diff && g.difficulty !== diff) return false;
    if (rank && g.rankBucket !== rank) return false;
    if (location) {
      const locs = [g.location, ...(g.locations || [])].filter(Boolean);
      if (!locs.includes(location)) return false;
    }
    if (data === 'own' && g.status !== 'own') return false;
    if (data === 'unbox' && !findUnboxEntry(g)) return false;
    if (data === 'cards' && !(g.cardTableCount > 0)) return false;
    if (data === 'bom' && !(g.components && g.components.length)) return false;
    if (data === 'rulebooks' && !(g.rulebooks && g.rulebooks.length)) return false;
    return true;
  });
}

function sortGames(list) {
  const arr = list.slice();
  const s = state.sortBy;
  arr.sort((a, b) => {
    if (s === 'rank') {
      const ra = a.rank && a.rank > 0 ? a.rank : 999999;
      const rb = b.rank && b.rank > 0 ? b.rank : 999999;
      if (ra !== rb) return ra - rb;
      return displayTitle(a).localeCompare(displayTitle(b), 'zh-CN');
    }
    if (s === 'rating') {
      const ra = Number((a.bggStats && a.bggStats.average) || a.bggRating || 0);
      const rb = Number((b.bggStats && b.bggStats.average) || b.bggRating || 0);
      if (rb !== ra) return rb - ra;
      return displayTitle(a).localeCompare(displayTitle(b), 'zh-CN');
    }
    if (s === 'weight') return Number(b.weight || 0) - Number(a.weight || 0);
    if (s === 'year') return Number(b.year || 0) - Number(a.year || 0);
    return displayTitle(a).localeCompare(displayTitle(b), 'zh-CN');
  });
  return arr;
}

/* ─── Render Controls ─── */
function renderLocationOptions() {
  const sel = $('#filterLocation');
  const prev = sel.value;
  const locs = new Set();
  for (const g of state.games) {
    if (g.location) locs.add(g.location);
    for (const l of g.locations || []) if (l) locs.add(l);
  }
  const sorted = Array.from(locs).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  sel.innerHTML = '<option value="">全部位置</option>' +
    sorted.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
  sel.value = locs.has(prev) ? prev : '';
}

function setActiveView(viewName) {
  state.activeView = viewName;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
  $$('.tab[data-view]').forEach((t) => {
    const on = t.dataset.view === viewName;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('#mainContent').classList.toggle('is-shelf-mode', viewName === 'shelf');
  $('#filterBar').hidden = viewName === 'detail';
}

function renderAll() {
  $('#brandCount').textContent = `${state.games.length} 款`;
  $('#editModeBtn').classList.toggle('active-toggle', state.editMode);
  $('#editModeBtn').textContent = state.editMode ? '退出编辑' : '编辑模式';
  $('#exportJsonBtn').hidden = !state.editMode;
  $('#clearFiltersBtn').hidden = !Object.values(state.filters).some(Boolean);

  renderPentagonRoom();
  renderCollection();
  if (state.activeView === 'detail' && state.selectedId) {
    renderTabletopPage();
  }
}

/* =========================================================================
   VIEW 1: PSEUDO-3D PENTAGON BOOKCASE ROOM
   ========================================================================= */
function relOffset(wallIdx, activeIdx) {
  return ((wallIdx - activeIdx + 7) % 5) - 2; // -2, -1, 0, +1, +2
}

function rotatePentagon(delta) {
  state.activeWallIdx = (state.activeWallIdx + delta + 5) % 5;
  updatePentagonTransforms();
}

function jumpToWall(idx) {
  state.activeWallIdx = ((idx % 5) + 5) % 5;
  updatePentagonTransforms();
}

function renderPentagonCompass() {
  // Regular pentagon vertices centered at (24,24), radius 19
  // Edge i faces outward at angle (-90 + i * 72) degrees -> edge 0 is top!
  const cx = 24;
  const cy = 24;
  const r = 19;
  const verts = [];
  for (let i = 0; i < 5; i++) {
    const ang = ((-126 + i * 72) * Math.PI) / 180;
    verts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
  }
  const activeMidAng = ((-90 + state.activeWallIdx * 72) * Math.PI) / 180;
  const coneLeft = activeMidAng - 0.44;
  const coneRight = activeMidAng + 0.44;
  const coneR = 16;
  const p1 = `${(cx + coneR * Math.cos(coneLeft)).toFixed(1)},${(cy + coneR * Math.sin(coneLeft)).toFixed(1)}`;
  const p2 = `${(cx + coneR * Math.cos(coneRight)).toFixed(1)},${(cy + coneR * Math.sin(coneRight)).toFixed(1)}`;

  const edgesHtml = PENTAGON_WALLS.map((w, i) => {
    const v1 = verts[i];
    const v2 = verts[(i + 1) % 5];
    const isAct = i === state.activeWallIdx;
    return `<line class="compass-edge ${isAct ? 'active' : ''}" data-wall-idx="${i}"
      x1="${v1[0].toFixed(1)}" y1="${v1[1].toFixed(1)}" x2="${v2[0].toFixed(1)}" y2="${v2[1].toFixed(1)}"
      stroke="${w.color}" stroke-width="${isAct ? 4.5 : 2.6}" stroke-linecap="round">
      <title>${w.label}</title>
    </line>`;
  }).join('');

  $('#pentagonCompass').innerHTML = `
    <svg viewBox="0 0 48 48" role="img" aria-label="五边形书架方位图">
      <polygon points="${cx},${cy} ${p1} ${p2}" fill="rgba(226,188,110,0.22)" />
      ${edgesHtml}
      <circle cx="${cx}" cy="${cy}" r="3.2" fill="#e2bc6e" stroke="#14100c" stroke-width="1.2" />
    </svg>`;

  $$('.compass-edge', $('#pentagonCompass')).forEach((el) => {
    el.addEventListener('click', () => jumpToWall(Number(el.dataset.wallIdx)));
  });
}

function updatePentagonTransforms() {
  const stage = $('#pentagonStage');
  $$('.pentagon-wall', stage).forEach((el) => {
    const idx = Number(el.dataset.wallIdx);
    const rel = relOffset(idx, state.activeWallIdx);
    el.dataset.rel = String(rel);
    el.style.removeProperty('--swipe-x');
    el.style.removeProperty('--swipe-deg');
    el.classList.remove('is-swiping');
  });

  // Update HUD active pills, compass & side arrow labels
  $$('.bucket-pill', $('#shelfBucketBar')).forEach((btn) => {
    const on = Number(btn.dataset.wallIdx) === state.activeWallIdx;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });

  const prevWall = PENTAGON_WALLS[(state.activeWallIdx + 4) % 5];
  const nextWall = PENTAGON_WALLS[(state.activeWallIdx + 1) % 5];
  $('#prevWallLabel').textContent = prevWall.short;
  $('#nextWallLabel').textContent = nextWall.short;
  renderPentagonCompass();
}

function renderPentagonRoom() {
  const filtered = sortGames(getFilteredGames());
  const byBucket = new Map(PENTAGON_WALLS.map((w) => [w.id, []]));
  for (const g of filtered) {
    byBucket.get(normalizeBucket(g.bucket)).push(g);
  }

  // Auto-turn to first wall with results if current wall is empty under active filter
  const curWall = PENTAGON_WALLS[state.activeWallIdx];
  if ((byBucket.get(curWall.id) || []).length === 0 && filtered.length > 0) {
    const firstNonEmpty = PENTAGON_WALLS.findIndex((w) => (byBucket.get(w.id) || []).length > 0);
    if (firstNonEmpty >= 0) state.activeWallIdx = firstNonEmpty;
  }

  // Render 5 Category Face Pills in HUD
  const pillBar = $('#shelfBucketBar');
  pillBar.innerHTML = PENTAGON_WALLS.map((w, idx) => {
    const cnt = (byBucket.get(w.id) || []).length;
    const isAct = idx === state.activeWallIdx;
    return `<button class="bucket-pill ${isAct ? 'active' : ''} ${cnt === 0 ? 'is-empty' : ''}" data-wall-idx="${idx}" style="--pill-color:${w.color}" role="tab" aria-selected="${isAct ? 'true' : 'false'}" type="button">${w.short} (${cnt})</button>`;
  }).join('');

  $$('.bucket-pill', pillBar).forEach((btn) => {
    btn.addEventListener('click', () => jumpToWall(Number(btn.dataset.wallIdx)));
  });

  const ownCnt = filtered.filter((g) => g.status === 'own').length;
  const cardsCnt = filtered.filter((g) => g.cardTableCount > 0).length;
  $('#shelfSummaryText').textContent = `五架共 ${filtered.length} 盒 · 已藏 ${ownCnt} · 含牌表 ${cardsCnt}`;

  // Save current scroll positions before re-rendering stage
  $$('.wall-scroll-body', $('#pentagonStage')).forEach((el) => {
    const idx = Number(el.dataset.wallIdx);
    if (!Number.isNaN(idx)) state.wallScrollPos[idx] = el.scrollTop;
  });

  const stage = $('#pentagonStage');
  stage.innerHTML = PENTAGON_WALLS.map((w, idx) => {
    const list = byBucket.get(w.id) || [];
    const rel = relOffset(idx, state.activeWallIdx);
    const tilesHtml = list.length
      ? list.map((g) => {
          const rating = Number((g.bggStats && g.bggStats.average) || g.bggRating || 0);
          const unbox = findUnboxEntry(g);
          const rankHtml = g.rank ? `<span class="box-rank ${g.rank <= 100 ? 'top100' : ''}">#${g.rank}</span>` : '';
          const ratingHtml = rating > 0 ? `<span class="box-rating">${rating.toFixed(1)}</span>` : '';
          const unboxHtml = unbox ? `<span class="box-unbox-tag">3D实切</span>` : '';
          const microBits = [];
          if (g.playerRange) microBits.push(g.playerRange);
          else if (g.minPlayers && g.maxPlayers) microBits.push(`${g.minPlayers}-${g.maxPlayers}人`);
          if (g.weight) microBits.push(`重${Number(g.weight).toFixed(1)}`);
          else if (g.location) microBits.push(g.location);

          return `<div class="box-tile" data-id="${esc(g.docId)}" role="button" tabindex="0" aria-label="${esc(displayTitle(g))} — 短按查看基本信息，长按向下拖动开盒摆桌" title="${esc(displayTitle(g))} · 短按看简卡 · 长按向下拖下摆桌">
            <div class="box-cover-frame">
              ${renderCoverImg(g)}
              <div class="hold-progress-ring"></div>
              ${rankHtml}
              ${ratingHtml}
              ${unboxHtml}
            </div>
            <div class="box-caption">
              <div class="box-title">${esc(displayTitle(g))}</div>
              <div class="box-sub">${esc(microBits.join(' · ') || (g.year ? String(g.year) : '短按看简卡'))}</div>
            </div>
          </div>`;
        }).join('')
      : '<div class="empty-state">本面书架暂无匹配桌游，试试左右切换其他书架或点击「重置」筛选。</div>';

    return `<section class="pentagon-wall" data-wall-idx="${idx}" data-rel="${rel}" style="--wall-color:${w.color}">
      <div class="wall-cornice">
        <div class="wall-title-group">
          <div class="wall-badge">
            <span class="wall-badge-dot"></span>
            <span>${w.label}书架</span>
          </div>
          <span class="wall-face-index">第 ${idx + 1} / 5 面 · 72° 环绕</span>
        </div>
        <div class="wall-meta">${list.length} 盒在架</div>
      </div>
      <div class="wall-scroll-body" data-wall-idx="${idx}">
        <div class="shelf-row">${tilesHtml}</div>
      </div>
    </section>`;
  }).join('');

  // Restore scroll positions & bind wall click + dual-gesture box interactions
  $$('.pentagon-wall', stage).forEach((wallEl) => {
    const idx = Number(wallEl.dataset.wallIdx);
    const scroller = $('.wall-scroll-body', wallEl);
    if (scroller) scroller.scrollTop = state.wallScrollPos[idx] || 0;

    // Clicking an angled side wall smoothly rotates to face it
    wallEl.addEventListener('click', (e) => {
      const rel = Number(wallEl.dataset.rel);
      if (rel === -1) { e.stopPropagation(); rotatePentagon(-1); }
      else if (rel === 1) { e.stopPropagation(); rotatePentagon(1); }
    });
  });

  $$('.box-tile', stage).forEach((tile) => bindBoxTileGestures(tile));
  updatePentagonTransforms();
}

/* =========================================================================
   DUAL GESTURE ENGINE: SHORT CLICK (Basic Info) vs LONG-PRESS + DRAG (Tabletop)
   & HORIZONTAL SWIPE ON ROOM (Rotate Pentagon 72°)
   ========================================================================= */
const gesture = {
  mode: 'idle', // 'idle' | 'pending-box' | 'dragging-box' | 'swiping-room'
  pointerId: null,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  tileEl: null,
  docId: null,
  holdTimer: null,
  pressAnimTimer: null,
  overDropZone: false,
};

function clearGestureTimers() {
  clearTimeout(gesture.holdTimer);
  clearTimeout(gesture.pressAnimTimer);
  gesture.holdTimer = null;
  gesture.pressAnimTimer = null;
}

function updateDragGhostPosition(x, y) {
  const ghost = $('#dragGhost');
  ghost.style.transform = `translate3d(${Math.round(x - 64)}px, ${Math.round(y - 64)}px, 0) scale(1.1) rotate(-3.5deg)`;
  const dz = $('#tableDropZone');
  const dzRect = dz.getBoundingClientRect();
  const dy = y - gesture.startY;
  const hot = (y >= dzRect.top - 36) || (y >= window.innerHeight * 0.68) || (dy > 90);
  gesture.overDropZone = hot;
  dz.classList.toggle('is-hot', hot);
}

function startBoxLiftDrag() {
  if (gesture.mode !== 'pending-box' || !gesture.tileEl) return;
  const g = state.games.find((x) => x.docId === gesture.docId);
  if (!g) return;

  gesture.mode = 'dragging-box';
  gesture.tileEl.classList.remove('is-pressing');
  gesture.tileEl.classList.add('is-lifted');
  document.body.classList.add('is-dragging-box');
  if (navigator.vibrate) try { navigator.vibrate(18); } catch {}

  const ghost = $('#dragGhost');
  ghost.innerHTML = `<div class="drag-ghost-card">${renderCoverImg(g)}<div class="drag-ghost-label">${esc(displayTitle(g))}</div></div>`;
  ghost.hidden = false;

  const dz = $('#tableDropZone');
  $('#dropZoneTitle').textContent = `松手开盒 · 将「${displayTitle(g)}」铺展到桌面`;
  $('#dropZoneSub').textContent = g.cardTableCount
    ? `含 ${g.components ? g.components.length : 0} 类配件 · ${g.cardTableCount} 条牌表 · 规则书直达`
    : '切换到桌面视角，分堆查看规则书与盒内配件';
  dz.hidden = false;
  dz.classList.remove('is-hot');
  updateDragGhostPosition(gesture.lastX, gesture.lastY);
}

function cleanupBoxDrag() {
  clearGestureTimers();
  if (gesture.tileEl) {
    gesture.tileEl.classList.remove('is-pressing', 'is-lifted');
  }
  document.body.classList.remove('is-dragging-box');
  $('#dragGhost').hidden = true;
  $('#tableDropZone').hidden = true;
  $('#tableDropZone').classList.remove('is-hot');
  gesture.mode = 'idle';
  gesture.pointerId = null;
  gesture.tileEl = null;
  gesture.docId = null;
  gesture.overDropZone = false;
}

function applyRoomSwipePreview(dx) {
  const clamped = Math.max(-180, Math.min(180, dx));
  const deg = (clamped / 180) * -14;
  $$('.pentagon-wall', $('#pentagonStage')).forEach((el) => {
    const rel = Number(el.dataset.rel);
    if (Math.abs(rel) <= 1) {
      el.classList.add('is-swiping');
      el.style.setProperty('--swipe-x', `${clamped}px`);
      el.style.setProperty('--swipe-deg', `${deg.toFixed(2)}deg`);
    }
  });
}

function finishRoomSwipe(dx) {
  if (Math.abs(dx) > 58) {
    rotatePentagon(dx < 0 ? 1 : -1);
  } else {
    updatePentagonTransforms();
  }
  gesture.mode = 'idle';
  gesture.pointerId = null;
}

function bindBoxTileGestures(tileEl) {
  // Keyboard accessibility: Enter opens Quick Info; Shift+Enter opens Tabletop
  tileEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.shiftKey) openTabletop(tileEl.dataset.id);
      else openQuickInfo(tileEl.dataset.id);
    }
  });

  tileEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const wall = tileEl.closest('.pentagon-wall');
    if (!wall || wall.dataset.rel !== '0') return;
    clearGestureTimers();
    gesture.mode = 'pending-box';
    gesture.pointerId = e.pointerId;
    gesture.startX = e.clientX;
    gesture.startY = e.clientY;
    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
    gesture.tileEl = tileEl;
    gesture.docId = tileEl.dataset.id;

    gesture.pressAnimTimer = setTimeout(() => {
      if (gesture.mode === 'pending-box' && gesture.tileEl === tileEl) {
        tileEl.classList.add('is-pressing');
      }
    }, 85);

    gesture.holdTimer = setTimeout(() => {
      startBoxLiftDrag();
    }, LONG_PRESS_MS);
  });
}

function initGlobalGestureHandlers() {
  const room = $('#pentagonRoom');

  // Swipe anywhere on the pentagon room background/headers too
  room.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.wall-nav-btn') || e.target.closest('.box-tile')) return;
    gesture.mode = 'swiping-room';
    gesture.pointerId = e.pointerId;
    gesture.startX = e.clientX;
    gesture.startY = e.clientY;
    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
  });

  window.addEventListener('pointermove', (e) => {
    if (gesture.mode === 'idle' || e.pointerId !== gesture.pointerId) return;
    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
    const dx = e.clientX - gesture.startX;
    const dy = e.clientY - gesture.startY;

    if (gesture.mode === 'pending-box') {
      if (Math.hypot(dx, dy) > 10) {
        clearGestureTimers();
        if (gesture.tileEl) gesture.tileEl.classList.remove('is-pressing');
        if (Math.abs(dx) > Math.abs(dy) * 1.25) {
          // Hand off seamlessly to horizontal pentagon room rotation!
          gesture.mode = 'swiping-room';
          gesture.tileEl = null;
          applyRoomSwipePreview(dx);
        } else {
          // Let native vertical shelf scroll run smoothly
          gesture.mode = 'idle';
          gesture.pointerId = null;
          gesture.tileEl = null;
        }
      }
    } else if (gesture.mode === 'dragging-box') {
      e.preventDefault();
      updateDragGhostPosition(e.clientX, e.clientY);
    } else if (gesture.mode === 'swiping-room') {
      if (Math.abs(dx) > Math.abs(dy) * 0.9 || Math.abs(dx) > 16) {
        applyRoomSwipePreview(dx);
      }
    }
  }, { passive: false });

  window.addEventListener('pointerup', (e) => {
    if (gesture.mode === 'idle' || e.pointerId !== gesture.pointerId) return;
    const dx = e.clientX - gesture.startX;
    if (gesture.mode === 'pending-box') {
      const id = gesture.docId;
      cleanupBoxDrag();
      if (id) openQuickInfo(id);
    } else if (gesture.mode === 'dragging-box') {
      const id = gesture.docId;
      const shouldOpen = gesture.overDropZone;
      cleanupBoxDrag();
      if (shouldOpen && id) {
        openTabletop(id);
      } else {
        showToast('向下拖入底部绿色桌面区即可开盒摆桌');
      }
    } else if (gesture.mode === 'swiping-room') {
      finishRoomSwipe(dx);
    }
  });

  window.addEventListener('pointercancel', () => {
    if (gesture.mode === 'swiping-room') {
      updatePentagonTransforms();
      gesture.mode = 'idle';
    } else if (gesture.mode !== 'idle') {
      cleanupBoxDrag();
    }
  });

  // Trackpad horizontal wheel rotates pentagon smoothly
  let wheelLockUntil = 0;
  room.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.3 && Math.abs(e.deltaX) > 26) {
      e.preventDefault();
      const now = Date.now();
      if (now < wheelLockUntil) return;
      wheelLockUntil = now + 460;
      rotatePentagon(e.deltaX > 0 ? 1 : -1);
    }
  }, { passive: false });
}

/* =========================================================================
   QUICK BASIC INFO MODAL (Short-Click on Any Game Box)
   ========================================================================= */
function openQuickInfo(docId) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  state.quickInfoId = docId;

  const bm = bucketMeta(g.bucket);
  const unbox = findUnboxEntry(g);
  const bs = g.bggStats || {};
  const rating = Number(bs.average || g.bggRating || 0);
  const users = Number(bs.usersRated || 0);
  const subRanks = Array.isArray(bs.subRanks) ? bs.subRanks : [];
  const designers = (g.designers && g.designers.length) ? g.designers.join(' / ') : ((g.jishi && g.jishi.designer) || '');
  const publishers = (g.publishers && g.publishers.length) ? g.publishers.join(' / ') : ((g.jishi && g.jishi.publisher) || '');
  const playersTxt = g.playerRange || (g.minPlayers && g.maxPlayers ? `${g.minPlayers}–${g.maxPlayers} 人` : '—');
  const timeTxt = g.playTimeMin ? `${g.playTimeMin} 分钟` : ((g.jishi && g.jishi.ptime) ? g.jishi.ptime : '—');
  const jrank = g.jishi && g.jishi.jrank ? `#${g.jishi.jrank}` : '—';
  const tags = Array.from(new Set([
    bm.label,
    ...(g.jishi && g.jishi.mode ? [g.jishi.mode] : []),
    ...(g.jishi && g.jishi.tags ? g.jishi.tags.slice(0, 4) : []),
    ...(g.mechanics ? g.mechanics.slice(0, 5) : []),
  ].filter(Boolean)));

  const phy = g.physical || {};
  const bomCount = (g.components || []).length;
  const rbCount = (g.rulebooks || []).length;
  const cardCount = Number(g.cardTableCount || 0);

  $('#quickInfoContent').innerHTML = `
    <div class="quick-hero">
      <div class="quick-cover">${renderCoverImg(g)}</div>
      <div style="min-width:0">
        <div class="quick-head-row">
          <div>
            <h2 class="quick-title" id="quickInfoTitle">${esc(displayTitle(g))}</h2>
            ${displayEn(g) ? `<div class="quick-en">${esc(displayEn(g))}${g.year ? ` (${g.year})` : ''}</div>` : (g.year ? `<div class="quick-en">${g.year}</div>` : '')}
          </div>
          <button id="closeQuickInfoBtn" class="icon-btn" type="button" aria-label="关闭 (Esc)" title="关闭 (Esc)">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </div>
        ${(designers || publishers) ? `<div class="quick-credits">${designers ? `设计师：<strong>${esc(designers)}</strong>` : ''}${designers && publishers ? ' · ' : ''}${publishers ? `出版：${esc(publishers)}` : ''}</div>` : ''}
        <div class="quick-stats-grid">
          <div class="score-box">
            <div class="score-label">BGG 总榜</div>
            <div class="score-val gold">${g.rank ? `#${g.rank}` : '未入榜'}</div>
            <div class="score-sub">${g.bggId ? `ID ${g.bggId}` : '未收录'}</div>
          </div>
          <div class="score-box">
            <div class="score-label">BGG 评分</div>
            <div class="score-val ok">${rating > 0 ? rating.toFixed(2) : '—'}</div>
            <div class="score-sub">${users > 0 ? `${formatInt(users)} 人评` : '暂无'}</div>
          </div>
          <div class="score-box">
            <div class="score-label">重度 / 难度</div>
            <div class="score-val">${g.weight ? `${Number(g.weight).toFixed(2)}` : (DIFF_LABELS[g.difficulty] || '—')}</div>
            <div class="score-sub">${DIFF_LABELS[g.difficulty] || '复杂度'}</div>
          </div>
          <div class="score-box">
            <div class="score-label">人数 / 时长</div>
            <div class="score-val" style="font-size:13.5px">${esc(playersTxt)}</div>
            <div class="score-sub">${esc(timeTxt)}</div>
          </div>
        </div>
      </div>
    </div>
    <div class="quick-footer">
      <div class="pill-row">
        <span class="pill gold">${esc(STATUS_LABELS[g.status] || '已收藏')}</span>
        ${g.location ? `<span class="pill">存放：${esc(g.location)}</span>` : ''}
        ${jrank !== '—' ? `<span class="pill">集石 ${esc(jrank)}</span>` : ''}
        ${subRanks.map((sr) => `<span class="pill gold">${esc(sr.label)} #${sr.rank}</span>`).join('')}
        ${bomCount ? `<span class="pill ok">配件 ${bomCount} 类</span>` : ''}
        ${cardCount ? `<span class="pill ok">牌表 ${cardCount} 条</span>` : ''}
        ${rbCount ? `<span class="pill accent">规则书 ${rbCount} 份</span>` : ''}
        ${unbox ? `<span class="pill gold">支持 3D 高清开盒</span>` : ''}
      </div>
      ${tags.length ? `<div class="pill-row">${tags.map((t) => `<span class="pill">${esc(t)}</span>`).join('')}</div>` : ''}
      ${phy.componentSummary && !/^https?:\/\//i.test(phy.componentSummary.trim()) ? `<div class="summary-quote" style="margin:0">${esc(phy.componentSummary)}</div>` : ''}
      <div class="quick-cta-bar">
        <div class="pill-row">
          ${g.bggId ? `<a class="btn btn-ghost btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}" target="_blank" rel="noopener">BGG ↗</a>` : ''}
          ${g.gdriveFolderUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">网盘资料 ↗</a>` : ''}
          <button id="quickShareBtn" class="btn btn-ghost btn-sm" type="button">复制链接</button>
        </div>
        <button id="quickTakeToTableBtn" class="btn btn-gold" type="button">从架上拿下来 · 开盒摆桌 →</button>
      </div>
    </div>
  `;

  $('#quickInfoOverlay').hidden = false;
  $('#closeQuickInfoBtn').addEventListener('click', closeQuickInfo);
  $('#quickShareBtn').addEventListener('click', () => copyShareUrl(g));
  $('#quickTakeToTableBtn').addEventListener('click', () => {
    closeQuickInfo();
    openTabletop(g.docId);
  });
}

function closeQuickInfo() {
  state.quickInfoId = null;
  $('#quickInfoOverlay').hidden = true;
}

/* =========================================================================
   VIEW 2: COMPACT LIST VIEW (全部总表)
   ========================================================================= */
function renderCollection() {
  const filtered = sortGames(getFilteredGames());
  const ownCnt = filtered.filter((g) => g.status === 'own').length;
  const rankedCnt = filtered.filter((g) => g.rank).length;
  const cardCnt = filtered.filter((g) => g.cardTableCount > 0).length;

  $('#collectionStats').innerHTML = `
    <span class="stat-chip">共 <strong>${filtered.length}</strong> 款</span>
    <span class="stat-chip">已拥有 <strong>${ownCnt}</strong></span>
    <span class="stat-chip">BGG 有排名 <strong>${rankedCnt}</strong></span>
    <span class="stat-chip">含牌表 <strong>${cardCnt}</strong></span>
  `;

  const listEl = $('#collectionList');
  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-state">没有符合条件的桌游</div>';
    return;
  }
  listEl.innerHTML = filtered.map((g) => {
    const bm = bucketMeta(g.bucket);
    const rating = Number((g.bggStats && g.bggStats.average) || g.bggRating || 0);
    const subBits = [bm.short, displayEn(g), g.playerRange, g.weight ? `重度 ${g.weight}` : '', g.location].filter(Boolean);
    return `<button class="coll-row" data-id="${esc(g.docId)}" type="button">
      ${renderCoverImg(g, 'coll-thumb')}
      <div class="coll-main">
        <div class="coll-title">${esc(displayTitle(g))}</div>
        <div class="coll-sub">${esc(subBits.join(' · '))}</div>
      </div>
      <div class="coll-right">
        <span style="color:var(--gold);font-weight:700">${g.rank ? `#${g.rank}` : '—'}</span>
        <span style="color:var(--ok)">${rating > 0 ? `${rating.toFixed(1)} ★` : ''}</span>
      </div>
    </button>`;
  }).join('');

  $$('.coll-row', listEl).forEach((el) => {
    el.addEventListener('click', () => openTabletop(el.dataset.id));
  });
}

/* =========================================================================
   VIEW 3: TABLETOP SPREAD VIEW (/game/<id>)
   ========================================================================= */
function classifyComponentPile(c) {
  const cat = `${c.category || ''}`.toLowerCase();
  const name = `${c.name || ''}`.toLowerCase();
  if (/规则|手册|rulebook|指南/.test(cat)) return 'rulebook';
  if (/版图|面板|地图|棋盘|板块|board|mat|map|tile/.test(cat)) return 'board';
  if (/卡|牌|deck|card/.test(cat)) return 'deck';
  if (/指示物|木质|骰子|模型|立体|token|dice|mini|方块/.test(cat)) return 'token';
  // Generic category (e.g. "配件"): classify by name, checking board before deck for "卡牌行"
  if (/规则书|手册|rulebook/.test(name)) return 'rulebook';
  if (/版图|面板|地图|棋盘|板块|board|mat|轨道/.test(name)) return 'board';
  if (/卡|牌|deck|card/.test(name)) return 'deck';
  return 'token';
}

function pileSvgIcon(kind) {
  if (kind === 'rulebook') {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
  }
  if (kind === 'deck') {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="12" height="16" rx="2"/><path d="M16 7h2a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-1"/></svg>';
  }
  if (kind === 'board') {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16M3 10h18M3 14h18"/></svg>';
  }
  if (kind === 'aid') {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4M12 17h.01"/></svg>';
  }
  if (kind === 'sleeves') {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>';
  }
  if (kind === 'unbox') {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15 9 22 9.5 16.5 14 18 21 12 17.5 6 21 7.5 14 2 9.5 9 9 12 2"/></svg>';
  }
  return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.5" cy="8.5" r="3.5"/><circle cx="16.5" cy="15.5" r="3.5"/><rect x="13" y="5" width="6" height="6" rx="1"/><polygon points="7 14 11 20 3 20 7 14"/></svg>';
}

function openTabletop(docId, { pushUrl = true } = {}) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  if (state.activeView !== 'detail') state.prevListView = state.activeView;
  state.selectedId = docId;
  state.selectedDraft = clone(g);
  state.selectedDraft.physical = state.selectedDraft.physical || { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' };
  state.selectedDraft.components = state.selectedDraft.components || [];
  // Keep pentagon wall synced to this game's category so returning lands right at its shelf
  state.activeWallIdx = wallIndexForBucket(g.bucket);

  setActiveView('detail');
  if (pushUrl) {
    const nextUrl = `/game/${encodeURIComponent(getGameLinkSlug(g))}`;
    if (window.location.pathname + window.location.search !== nextUrl) {
      history.pushState({ gameId: docId }, '', nextUrl);
    }
  }
  renderTabletopPage();
  window.scrollTo({ top: 0, behavior: 'instant' });

  // Preload full card table JSON in background for instant deck inspection
  ensureCardTableData(g);
}

function closeTabletop({ updateUrl = true } = {}) {
  closePileModal();
  state.selectedId = null;
  state.selectedDraft = null;
  setActiveView(state.prevListView || 'shelf');
  renderPentagonRoom();
  if (updateUrl && extractGameTokenFromUrl()) {
    history.pushState({}, '', '/');
  }
}

function syncRouteFromUrl() {
  const token = extractGameTokenFromUrl();
  if (!token) {
    if (state.activeView === 'detail') closeTabletop({ updateUrl: false });
    return;
  }
  const hit = findGameByToken(token);
  if (hit) {
    openTabletop(hit.docId, { pushUrl: false });
  } else {
    showToast(`未找到编号为 ${token} 的桌游`);
    closeTabletop({ updateUrl: true });
  }
}

async function copyShareUrl(g) {
  const url = getGameShareUrl(g);
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = url;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  showToast(`已复制直达链接：${url}`);
}

function buildTabletopPiles(g) {
  const piles = [];
  const rbs = g.rulebooks || [];
  const bom = g.components || [];
  const icons = g.gameplayIcons || [];
  const phy = g.physical || {};
  const sleeves = phy.sleeveSpecs || [];
  const totalSleeves = sleeves.reduce((s, x) => s + (Number(x.count) || 0), 0);
  const unbox = findUnboxEntry(g);
  const cardCount = Number(g.cardTableCount || 0);

  // 1. Rulebook & How-to-Play Pile (always first on the table!)
  const firstPdf = rbs.find((r) => r.driveUrl);
  piles.push({
    key: 'rulebooks',
    kind: 'rulebook',
    cssClass: 'pile-rulebook',
    rot: '-1.1deg',
    label: '规则书与玩法手册',
    name: rbs.length ? rbs[0].name.replace(/\.pdf$/i, '') : '规则书与核心玩法',
    qty: rbs.length ? `${rbs.length} 份 PDF` : (g.howToPlay ? '含图文导览' : '规则入口'),
    desc: rbs.length
      ? rbs.map((r) => `${r.name}${r.pages ? ` (${r.pages}页)` : ''}`).join(' · ')
      : (g.howToPlay && g.howToPlay.hook ? g.howToPlay.hook : '点击查看玩法机制、教学指引与 Google Drive 规则书目录'),
    footer: firstPdf ? '点击展开或直达 PDF' : '查看玩法与规则入口 →',
    quickPdfUrl: firstPdf ? firstPdf.driveUrl : '',
  });

  // 2. 3D HD Physical Unbox Pile (when available — e.g. 历史巨轮 / 内有恶灵 / 景公主)
  if (unbox) {
    piles.push({
      key: 'unbox',
      kind: 'unbox',
      cssClass: 'pile-unbox',
      rot: '0.8deg',
      label: '3D 实切高清实物模型',
      name: '全量单卡 3D 翻转 & 裁切版图/指示物',
      qty: `${unbox.cards_count} 卡 · ${unbox.boards_count} 板`,
      desc: `已实切 ${unbox.cards_count} 张卡、${unbox.boards_count} 块去边版图与 ${unbox.tokens_count} 枚真实外形指示物`,
      footer: '进入 3D 高清摆桌展厅 →',
      unboxUrl: unbox.url,
    });
  }

  // 3. BOM Component Piles spread physically on the table
  let hasDeckPile = false;
  bom.forEach((c, i) => {
    const kind = classifyComponentPile(c);
    if (kind === 'rulebook' && rbs.length > 0) return; // already represented in rulebook booklet
    if (kind === 'deck') hasDeckPile = true;
    const rots = ['-0.9deg', '0.7deg', '-0.5deg', '1.1deg', '-0.8deg', '0.4deg'];
    piles.push({
      key: `bom-${i}`,
      kind,
      cssClass: kind === 'deck' ? 'pile-deck' : (kind === 'board' ? 'pile-board' : 'pile-token'),
      rot: rots[i % rots.length],
      label: c.category || (kind === 'deck' ? '卡牌牌库' : kind === 'board' ? '版图与面板' : '指示物与配件'),
      name: c.name || `配件 #${i + 1}`,
      qty: c.qty || (c.count ? `×${c.count}` : '1 组'),
      desc: (c.spec || c.note || c.ruleAnchor || '点击查看物理规格与规则书锚点').replace(/https?:\/\/\S+/g, '[网盘高清原图]'),
      footer: kind === 'deck'
        ? (cardCount ? `点击打开牌表（共 ${cardCount} 条）→` : '查看牌组规格与牌套 →')
        : '点击查看配件详情 →',
      bomIndex: i,
      bomItem: c,
    });
  });

  // If game has cardTableRows or sleeves but no explicit BOM deck pile, add a dedicated Card Deck pile!
  if (!hasDeckPile && (cardCount > 0 || sleeves.length > 0)) {
    piles.push({
      key: 'cards-all',
      kind: 'deck',
      cssClass: 'pile-deck',
      rot: '-0.7deg',
      label: '卡牌总牌库',
      name: cardCount ? `完整卡牌牌表（${cardCount} 条）` : '卡牌与牌套对照',
      qty: cardCount ? `${cardCount} 条记录` : `${totalSleeves || sleeves.length} 张`,
      desc: sleeves.length ? sleeves.map((s) => `${s.deck || '卡牌'} ${s.sizeMm || ''}`).join(' · ') : '点击检索全部卡牌名称、牌库分组与卡面效果',
      footer: '点击打开可搜索牌表 →',
      bomItem: null,
    });
  }

  // 4. Iconography & Player Aid Reference Sheet
  if (icons.length > 0) {
    piles.push({
      key: 'icons',
      kind: 'aid',
      cssClass: 'pile-aid',
      rot: '1.0deg',
      label: '玩家帮助卡 · 图标速查',
      name: '核心行动与规则图标速查板',
      qty: `${icons.length} 项图标`,
      desc: icons.slice(0, 3).map((ic) => ic.name || ic.symbol).join(' · '),
      footer: '展开全部图标详解 →',
    });
  }

  // 5. Sleeves, Box Dimensions & Storage Organizer Pile
  piles.push({
    key: 'sleeves',
    kind: 'sleeves',
    cssClass: 'pile-sleeves',
    rot: '-0.6deg',
    label: '牌套 · 收纳与个人笔记',
    name: sleeves.length ? `牌套清单与盒内收纳` : '收藏状态、盒规与个人笔记',
    qty: totalSleeves ? `约 ${totalSleeves} 套` : (g.location || '个人收纳'),
    desc: sleeves.length
      ? sleeves.map((s) => `${s.sizeMm || '待测'}${s.count ? ` ×${s.count}` : ''}`).join(' · ')
      : (g.notes || '点击记录存放位置、已套牌套、收纳内衬与开局备注'),
    footer: state.editMode ? '点击编辑收藏与备注 →' : '查看牌套与收纳详情 →',
  });

  return piles;
}

function renderTabletopPage() {
  const g = state.selectedDraft;
  if (!g) return;
  const bm = bucketMeta(g.bucket);
  const bs = g.bggStats || {};
  const rating = Number(bs.average || g.bggRating || 0);
  const users = Number(bs.usersRated || 0);
  const playersTxt = g.playerRange || (g.minPlayers && g.maxPlayers ? `${g.minPlayers}–${g.maxPlayers} 人` : '—');
  const timeTxt = g.playTimeMin ? `${g.playTimeMin} 分钟` : ((g.jishi && g.jishi.ptime) ? g.jishi.ptime : '—');
  const jrank = g.jishi && g.jishi.jrank ? `#${g.jishi.jrank}` : '—';
  const piles = buildTabletopPiles(g);

  const pilesHtml = piles.map((p, idx) => `
    <div class="table-pile ${p.cssClass}" data-pile-key="${esc(p.key)}" style="--pile-idx:${idx};--pile-rot:${p.rot}" role="button" tabindex="0">
      <div class="pile-top">
        <div class="pile-icon-badge" aria-hidden="true">${pileSvgIcon(p.kind)}</div>
        <span class="pile-qty-badge">${esc(p.qty)}</span>
      </div>
      <div>
        <div class="pile-kind">${esc(p.label)}</div>
        <div class="pile-name">${esc(p.name)}</div>
        <div class="pile-desc">${esc(p.desc)}</div>
      </div>
      <div class="pile-footer">
        <span>${esc(p.footer)}</span>
        ${p.quickPdfUrl ? `<a class="pile-quick-link" href="${esc(p.quickPdfUrl)}" target="_blank" rel="noopener" data-stop-pile="1">打开 PDF ↗</a>` : ''}
      </div>
    </div>
  `).join('');

  $('#detailPage').innerHTML = `
    <div class="tabletop-topbar">
      <div class="tabletop-title-wrap">
        <button id="backToShelfBtn" class="btn btn-sm" type="button">← 放回${bm.short}书架</button>
        <div>
          <h1 class="tabletop-title">${esc(displayTitle(g))}</h1>
          ${displayEn(g) ? `<div class="tabletop-en">${esc(displayEn(g))}${g.year ? ` (${g.year})` : ''}</div>` : ''}
        </div>
      </div>
      <div class="tabletop-actions">
        <button id="tableBasicInfoBtn" class="btn btn-ghost btn-sm" type="button">基本信息卡</button>
        <button id="copyShareBtn" class="btn btn-ghost btn-sm" type="button">复制直达链接</button>
        <button id="toggleDetailEditBtn" class="btn btn-ghost btn-sm ${state.editMode ? 'active-toggle' : ''}" type="button">${state.editMode ? '退出编辑' : '编辑信息'}</button>
      </div>
    </div>

    <div class="tabletop-surface">
      <div class="table-header-row">
        <div class="opened-box-lid" id="openedBoxLid" title="点击查看完整基本信息">
          ${renderCoverImg(g)}
          <div class="opened-box-badge">已开盒 · 点盒盖看档案</div>
        </div>
        <div class="table-brief">
          <div class="table-brief-metrics">
            <div class="metric-chip"><span>BGG 排名</span><strong class="gold">${g.rank ? `#${g.rank}` : '未入榜'}</strong></div>
            <div class="metric-chip"><span>BGG 评分</span><strong class="ok">${rating > 0 ? `${rating.toFixed(2)}` : '—'}${users ? ` (${formatInt(users)})` : ''}</strong></div>
            <div class="metric-chip"><span>重度 / 难度</span><strong>${g.weight ? `${Number(g.weight).toFixed(2)} / 5` : (DIFF_LABELS[g.difficulty] || '—')}</strong></div>
            <div class="metric-chip"><span>人数 / 时长</span><strong>${esc(playersTxt)} · ${esc(timeTxt)}</strong></div>
            <div class="metric-chip"><span>集石 / 位置</span><strong>${esc(jrank)}${g.location ? ` · ${esc(g.location)}` : ''}</strong></div>
          </div>
          <div class="table-brief-links">
            <span class="pill gold">${bm.label}</span>
            ${g.bggId ? `<a class="btn btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}" target="_blank" rel="noopener">BGG 主页 ↗</a>` : ''}
            ${g.jishi && g.jishi.url ? `<a class="btn btn-sm" href="${esc(g.jishi.url)}" target="_blank" rel="noopener">集石详情 ↗</a>` : ''}
            ${g.gdriveFolderUrl ? `<a class="btn btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">Google Drive 资料库 ↗</a>` : ''}
          </div>
          <div class="table-instruction">已将「${esc(displayTitle(g))}」的规则书与 ${piles.length} 组配件分堆铺展在桌面上 —— 点击任意一堆查看详细内容：点规则书可直达 PDF，点卡牌可检索全量牌表。</div>
        </div>
      </div>

      <div class="table-section-label">
        <span>桌面已分堆铺展（${piles.length} 堆）</span>
        <span>${g.cardTableCount ? `已收录 ${g.cardTableCount} 条单卡牌表` : '点击任意配件堆展开明细'}</span>
      </div>
      <div class="table-piles-grid" id="tablePilesGrid">${pilesHtml}</div>
    </div>
  `;

  $('#backToShelfBtn').addEventListener('click', () => closeTabletop());
  $('#tableBasicInfoBtn').addEventListener('click', () => openQuickInfo(g.docId));
  $('#openedBoxLid').addEventListener('click', () => openQuickInfo(g.docId));
  $('#copyShareBtn').addEventListener('click', () => copyShareUrl(g));
  $('#toggleDetailEditBtn').addEventListener('click', () => {
    state.editMode = !state.editMode;
    renderAll();
    if (state.editMode) openSleevesAndStorageModal(g);
  });

  // Bind clicks on every tabletop pile
  $$('[data-stop-pile]', $('#tablePilesGrid')).forEach((a) => {
    a.addEventListener('click', (e) => e.stopPropagation());
  });
  $$('.table-pile', $('#tablePilesGrid')).forEach((el) => {
    const key = el.dataset.pileKey;
    const pile = piles.find((p) => p.key === key);
    if (!pile) return;
    const activate = () => openTablePile(g, pile);
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });
}

/* =========================================================================
   TABLETOP PILE INSPECTOR MODALS (Rulebooks PDF / Card Table / BOM / Icons / Sleeves)
   ========================================================================= */
function openPileModal(kicker, title, bodyHtml) {
  $('#pileModalKicker').textContent = kicker;
  $('#pileModalTitle').textContent = title;
  $('#pileModalBody').innerHTML = bodyHtml;
  $('#pileModalOverlay').hidden = false;
}

function closePileModal() {
  state.activePileModal = null;
  $('#pileModalOverlay').hidden = true;
}

async function openTablePile(g, pile) {
  if (pile.key === 'unbox' && pile.unboxUrl) {
    window.location.href = pile.unboxUrl;
    return;
  }
  if (pile.key === 'rulebooks') {
    openRulebooksModal(g);
    return;
  }
  if (pile.kind === 'deck') {
    await openCardDeckModal(g, pile);
    return;
  }
  if (pile.key === 'icons') {
    openIconsModal(g);
    return;
  }
  if (pile.key === 'sleeves') {
    openSleevesAndStorageModal(g);
    return;
  }
  openSingleBomModal(g, pile.bomItem);
}

function openRulebooksModal(g) {
  const rbs = g.rulebooks || [];
  const htp = g.howToPlay || null;
  const tags = Array.from(new Set([
    ...(g.jishi && g.jishi.mode ? [g.jishi.mode] : []),
    ...(g.jishi && g.jishi.theme ? [g.jishi.theme] : []),
    ...(g.jishi && g.jishi.tags ? g.jishi.tags : []),
    ...(g.mechanics || []),
    ...(g.categories || []),
  ].filter(Boolean)));

  const pdfListHtml = rbs.length
    ? `<div style="margin-bottom:16px">
        <div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:8px">规则书与帮助文档（点击直接跳转 PDF）</div>
        <div class="resource-list">${rbs.map((r) => `
          <div class="list-card">
            <div>
              <div class="list-card-title">${esc(r.name)}</div>
              <div class="list-card-sub">${[r.ext ? r.ext.toUpperCase().replace(/^\./, '') : 'PDF', r.pages ? `${r.pages} 页` : '', formatBytes(r.sizeBytes)].filter(Boolean).join(' · ')}</div>
            </div>
            ${r.driveUrl ? `<a class="btn btn-gold btn-sm" href="${esc(r.driveUrl)}" target="_blank" rel="noopener">打开规则书 PDF ↗</a>` : ''}
          </div>`).join('')}</div>
      </div>`
    : `<div class="summary-quote">
        本游戏暂未单独索引 PDF 文件链接。你可以直接访问：
        <div class="pill-row" style="margin-top:8px">
          ${g.gdriveFolderUrl ? `<a class="btn btn-gold btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">打开 Google Drive 游戏目录 ↗</a>` : ''}
          ${g.bggId ? `<a class="btn btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}/files" target="_blank" rel="noopener">前往 BGG Files 规则书区 ↗</a>` : ''}
        </div>
      </div>`;

  const htpHtml = htp
    ? `${htp.hook ? `<div class="hook-box">${esc(htp.hook)}</div>` : ''}
       ${htp.coreFlow && htp.coreFlow.length ? `<div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:7px">核心回合流程</div><ol class="flow-list">${htp.coreFlow.map((s, i) => `<li><span class="flow-num">${i + 1}</span><div>${esc(s)}</div></li>`).join('')}</ol>` : ''}
       ${htp.commonMistakes && htp.commonMistakes.length ? `<div class="summary-quote"><strong>常见易错点提醒：</strong><br>${htp.commonMistakes.map((m) => `• ${esc(m)}`).join('<br>')}</div>` : ''}
       ${htp.videos && htp.videos.length ? `<div style="margin-bottom:14px"><div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:6px">精选教学视频</div><div class="resource-list">${htp.videos.map((v) => `
         <div class="list-card">
           <div><div class="list-card-title">[${esc(v.platform || v.lang)}] ${esc(v.title)}</div><div class="list-card-sub">${esc(v.creator || '')}</div></div>
           <a class="btn btn-sm" href="${esc(v.url)}" target="_blank" rel="noopener">观看 ↗</a>
         </div>`).join('')}</div></div>` : ''}`
    : '';

  const tagsHtml = tags.length
    ? `<div><div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:6px">核心机制与题材标签</div><div class="pill-row">${tags.map((t) => `<span class="pill">${esc(t)}</span>`).join('')}</div></div>`
    : '';

  openPileModal(`${displayTitle(g)} · 桌面规则书堆`, '规则书 PDF 与玩法指南', `${pdfListHtml}${htpHtml}${tagsHtml}`);
}

async function openCardDeckModal(g, pile) {
  const bom = pile.bomItem;
  const sleeves = (g.physical && g.physical.sleeveSpecs) || [];
  const unbox = findUnboxEntry(g);

  openPileModal(
    `${displayTitle(g)} · 桌面卡牌堆`,
    bom ? bom.name : '完整卡牌牌表',
    '<div class="empty-state">正在加载完整牌表…</div>'
  );

  const allRows = await ensureCardTableData(g);
  const decks = Array.from(new Set(allRows.map((r) => r.deck).filter(Boolean)));

  // Pick a sensible initial deck filter if the clicked BOM matches a unique deck keyword
  let activeDeck = 'ALL';
  if (bom && decks.length > 1) {
    const bn = `${bom.name || ''} ${bom.category || ''}`;
    const keywords = ['早期', '中期', '后期', '内政', '军事', '事件', '人物', '奇迹', '行动', '起始'];
    for (const kw of keywords) {
      if (bn.includes(kw)) {
        const hits = decks.filter((d) => d.includes(kw));
        if (hits.length === 1) { activeDeck = hits[0]; break; }
      }
    }
  }

  const bomSummaryHtml = bom
    ? `<div class="summary-quote">
        <strong>${esc(bom.name)}</strong>${bom.qty ? ` · 数量：<span style="color:var(--gold)">${esc(bom.qty)}</span>` : ''}<br>
        ${linkifySpec(bom.spec || bom.note || '')}
        ${bom.ruleAnchor ? `<div class="icon-ref">规则锚点：${esc(bom.ruleAnchor)}</div>` : ''}
      </div>`
    : '';

  const unboxHtml = unbox
    ? `<div class="list-card" style="margin-bottom:12px;border-color:rgba(226,188,110,0.45)">
        <div>
          <div class="list-card-title" style="color:var(--gold)">该游戏支持 3D 实切单卡高清正反面翻转</div>
          <div class="list-card-sub">已高清实切 ${unbox.cards_count} 张卡面，可直接进入 3D 展厅逐张查看卡图</div>
        </div>
        <a class="btn btn-gold btn-sm" href="${esc(unbox.url)}">看 3D 实切卡面 →</a>
      </div>`
    : '';

  const sleevesHtml = sleeves.length
    ? `<div style="margin-top:14px">
        <div style="font-size:12.5px;font-weight:600;color:var(--gold);margin-bottom:6px">牌套尺寸参考</div>
        <div class="pill-row">${sleeves.map((s) => `<span class="pill gold">${esc(s.deck || '卡牌')} · ${esc(s.sizeMm || '待测')}${s.count ? ` ×${s.count}` : ''}</span>`).join('')}</div>
      </div>`
    : '';

  const tableShell = allRows.length
    ? `<div class="card-search-bar">
        <input id="cardTableSearch" type="search" placeholder="搜索卡牌名称、卡面效果、编号或牌库（共 ${allRows.length} 条）…" autocomplete="off">
        <span id="cardTableCountLabel" class="pill gold">${allRows.length} 条</span>
      </div>
      ${decks.length > 1 ? `<div class="pill-row" id="cardDeckPills" style="margin-bottom:10px">
        <button class="pill clickable ${activeDeck === 'ALL' ? 'active' : ''}" data-deck="ALL" type="button">全部牌库 (${allRows.length})</button>
        ${decks.map((dk) => {
          const cnt = allRows.filter((r) => r.deck === dk).length;
          return `<button class="pill clickable ${activeDeck === dk ? 'active' : ''}" data-deck="${esc(dk)}" type="button">${esc(dk)} (${cnt})</button>`;
        }).join('')}
      </div>` : ''}
      <div class="bom-table-wrap">
        <table class="data-table">
          <thead><tr><th>编号</th><th>卡牌名称</th><th>数量</th><th>所属牌库</th><th>卡面效果 / 说明</th></tr></thead>
          <tbody id="cardTableTbody"></tbody>
        </table>
      </div>`
    : '<div class="empty-state" style="padding:20px">本游戏暂未录入逐张单卡牌表，上方已展示该牌库的配件清单与牌套规格。</div>';

  $('#pileModalBody').innerHTML = `${unboxHtml}${bomSummaryHtml}${tableShell}${sleevesHtml}`;

  if (allRows.length) {
    const renderRows = () => {
      const q = ($('#cardTableSearch').value || '').trim().toLowerCase();
      const matched = allRows.filter((r) => {
        if (activeDeck !== 'ALL' && r.deck !== activeDeck) return false;
        if (!q) return true;
        return `${r.id || ''} ${r.name || ''} ${r.deck || ''} ${r.effect || ''}`.toLowerCase().includes(q);
      });
      $('#cardTableCountLabel').textContent = `显示 ${matched.length} / ${allRows.length} 条`;
      $('#cardTableTbody').innerHTML = matched.length
        ? matched.map((r) => `
          <tr>
            <td style="white-space:nowrap;color:var(--ink-3);font-variant-numeric:tabular-nums">${esc(r.id || '—')}</td>
            <td><strong>${esc(r.name || '—')}</strong></td>
            <td class="bom-qty">${esc(r.qty || '1')}</td>
            <td style="color:var(--ink-3);font-size:11.5px">${esc(r.deck || '—')}</td>
            <td style="color:var(--ink-2)">${esc(r.effect || '—')}</td>
          </tr>`).join('')
        : '<tr><td colspan="5" style="text-align:center;color:var(--ink-3);padding:20px">没有匹配的卡牌</td></tr>';
    };

    renderRows();
    $('#cardTableSearch').addEventListener('input', renderRows);
    $$('[data-deck]', $('#pileModalBody')).forEach((btn) => {
      btn.addEventListener('click', () => {
        activeDeck = btn.dataset.deck;
        $$('[data-deck]', $('#pileModalBody')).forEach((b) => b.classList.toggle('active', b === btn));
        renderRows();
      });
    });
  }
}

function openSingleBomModal(g, bom) {
  if (!bom) return;
  const unbox = findUnboxEntry(g);
  const allBom = g.components || [];
  openPileModal(
    `${displayTitle(g)} · ${bom.category || '桌面配件堆'}`,
    bom.name || '配件详情',
    `
      <div class="summary-quote">
        <div style="margin-bottom:6px">
          <span class="pill gold">${esc(bom.category || '配件')}</span>
          ${bom.qty ? `<span class="pill ok" style="margin-left:6px">数量：${esc(bom.qty)}</span>` : ''}
        </div>
        <div style="margin-top:8px;color:var(--ink)">${linkifySpec(bom.spec || bom.note || '暂无进一步物理规格描述')}</div>
        ${bom.ruleAnchor ? `<div class="icon-ref" style="margin-top:8px">规则书出处：${esc(bom.ruleAnchor)}</div>` : ''}
      </div>
      ${unbox ? `<div class="list-card" style="margin-bottom:14px;border-color:rgba(226,188,110,0.45)">
        <div>
          <div class="list-card-title" style="color:var(--gold)">支持 3D 实物去边版图与真实外形指示物查看</div>
          <div class="list-card-sub">前往 3D 开盒展厅直接放大审视实物切图</div>
        </div>
        <a class="btn btn-gold btn-sm" href="${esc(unbox.url)}">打开 3D 实物图鉴 →</a>
      </div>` : ''}
      <div style="font-size:12.5px;font-weight:600;color:var(--gold);margin-bottom:8px">本盒全部配件总览（${allBom.length} 类）</div>
      <div class="bom-table-wrap">
        <table class="data-table">
          <thead><tr><th>类别</th><th>配件名称</th><th>数量</th><th>规格说明</th></tr></thead>
          <tbody>${allBom.map((c) => `
            <tr style="${c === bom ? 'background:rgba(226,188,110,0.1)' : ''}">
              <td><span class="pill">${esc(c.category || '配件')}</span></td>
              <td><strong>${esc(c.name || '')}</strong></td>
              <td class="bom-qty">${esc(c.qty || '—')}</td>
              <td style="color:var(--ink-2)">${linkifySpec(c.spec || c.note || '—')}</td>
            </tr>`).join('')}</tbody>
        </table>
      </div>
    `
  );
}

function openIconsModal(g) {
  const icons = g.gameplayIcons || [];
  openPileModal(
    `${displayTitle(g)} · 玩家帮助卡`,
    `核心机制与规则图标速查（${icons.length} 项）`,
    icons.length
      ? `<div class="icon-guide-grid">${icons.map((ic) => `
          <div class="icon-guide-card">
            <div class="icon-guide-top">
              ${ic.symbol && ic.symbol !== ic.name ? `<span class="icon-sym">${esc(ic.symbol)}</span>` : ''}
              <span class="icon-name">${esc(ic.name || ic.symbol || '')}</span>
            </div>
            <div class="icon-meaning">${esc(ic.meaning || '')}</div>
            ${ic.ruleRef ? `<div class="icon-ref">出处：${esc(ic.ruleRef)}</div>` : ''}
          </div>`).join('')}</div>`
      : '<div class="empty-state">暂无图标速查记录</div>'
  );
}

function openSleevesAndStorageModal(g) {
  const phy = g.physical || {};
  const sleeves = phy.sleeveSpecs || [];
  const totalSleeves = sleeves.reduce((a, s) => a + (Number(s.count) || 0), 0);

  const sleevesTable = sleeves.length
    ? `<div style="margin-bottom:16px">
        <div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:8px">牌套规格与张数${totalSleeves ? `（合计约 ${totalSleeves} 张）` : ''}</div>
        <div class="bom-table-wrap"><table class="data-table">
          <thead><tr><th>牌库 / 卡组</th><th>尺寸 (mm)</th><th>张数</th><th>规格备注</th></tr></thead>
          <tbody>${sleeves.map((s) => `
            <tr>
              <td><strong>${esc(s.deck || '卡牌')}</strong></td>
              <td style="white-space:nowrap">${esc(s.sizeMm || '—')}</td>
              <td class="bom-qty">${esc(s.count || '—')}</td>
              <td style="color:var(--ink-3)">${esc(s.note || '—')}</td>
            </tr>`).join('')}</tbody>
        </table></div>
      </div>`
    : '<div class="summary-quote">暂未收录牌套规格数据。</div>';

  const personalSection = state.editMode
    ? `<div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:8px">个人收藏编辑（自动保存在本地浏览器）</div>
      <div class="form-grid" id="personalEditForm">
        <label class="field"><span>中文名</span><input data-f="zhName" value="${esc(g.zhName || g.name || '')}"></label>
        <label class="field"><span>英文原名</span><input data-f="enName" value="${esc(g.enName || '')}"></label>
        <label class="field"><span>所属书架</span>
          <select data-f="bucket">
            ${PENTAGON_WALLS.map((w) => `<option value="${w.id}" ${normalizeBucket(g.bucket) === w.id ? 'selected' : ''}>${w.label}</option>`).join('')}
          </select>
        </label>
        <label class="field"><span>存放位置</span><input data-f="location" value="${esc(g.location || '')}" placeholder="客厅 / 卧室"></label>
        <label class="field"><span>BGG ID</span><input data-f="bggId" type="number" min="0" value="${esc(g.bggId ?? '')}"></label>
        <label class="field"><span>版本 / 语言</span><input data-f="edition" value="${esc(g.edition || '')}" placeholder="中文版 / 典藏版"></label>
        <label class="field"><span>盒尺寸 (mm)</span><input data-phy="boxDimsMm" value="${esc(phy.boxDimsMm || '')}" placeholder="295×295×70"></label>
        <label class="field"><span>重量 (g)</span><input data-phy="weightGrams" type="number" min="0" value="${esc(phy.weightGrams ?? '')}"></label>
        <div class="span-2 check-row">
          <label class="check-item"><input type="checkbox" data-c="sleeves" ${g.sleeves ? 'checked' : ''}> 已套牌套</label>
          <label class="check-item"><input type="checkbox" data-c="organizer" ${g.organizer ? 'checked' : ''}> 有收纳内衬</label>
          <label class="check-item"><input type="checkbox" data-c="upgrades" ${g.upgrades ? 'checked' : ''}> 有配件升级</label>
        </div>
        <label class="field span-2"><span>个人备注 / 开局提醒</span><textarea data-f="notes" rows="3">${esc(g.notes || '')}</textarea></label>
        <div class="span-2 form-actions">
          <button id="deleteGameBtn" class="btn btn-danger btn-sm" type="button">从书架移除</button>
          <button id="saveGameBtn" class="btn btn-primary" type="button">保存修改</button>
        </div>
      </div>`
    : `<div class="pill-row" style="margin-bottom:12px">
        <span class="pill gold">状态：${esc(STATUS_LABELS[g.status] || '已收藏')}</span>
        ${g.location ? `<span class="pill">位置：${esc(g.location)}</span>` : ''}
        ${g.edition ? `<span class="pill">版本：${esc(g.edition)}</span>` : ''}
        ${g.sleeves ? '<span class="pill ok">✓ 已套牌套</span>' : ''}
        ${g.organizer ? '<span class="pill ok">✓ 有收纳内衬</span>' : ''}
        ${g.upgrades ? '<span class="pill ok">✓ 有配件升级</span>' : ''}
        ${phy.boxDimsMm ? `<span class="pill">盒规：${esc(phy.boxDimsMm)} mm</span>` : ''}
      </div>
      ${g.notes ? `<div class="summary-quote">${esc(g.notes)}</div>` : ''}
      <button id="enterEditFromModalBtn" class="btn btn-sm" type="button">开启编辑模式修改收纳与备注</button>`;

  openPileModal(`${displayTitle(g)} · 牌套与收纳盒`, '牌套规格、收纳状态与个人笔记', `${sleevesTable}${personalSection}`);

  if (state.editMode) {
    const form = $('#personalEditForm');
    $$('[data-f]', form).forEach((el) => {
      el.addEventListener('input', () => {
        const k = el.dataset.f;
        if (k === 'bggId') g[k] = Number(el.value) > 0 ? Number(el.value) : null;
        else g[k] = el.value;
        if (k === 'zhName' && el.value.trim()) g.name = el.value.trim();
      });
    });
    $$('[data-phy]', form).forEach((el) => {
      el.addEventListener('input', () => {
        const k = el.dataset.phy;
        g.physical[k] = k === 'weightGrams' ? (el.value === '' ? null : Number(el.value)) : el.value;
      });
    });
    $$('[data-c]', form).forEach((el) => {
      el.addEventListener('change', () => { g[el.dataset.c] = el.checked; });
    });
    $('#saveGameBtn').addEventListener('click', () => {
      g.bucket = normalizeBucket(g.bucket);
      g.updatedAt = new Date().toISOString();
      saveOverride(g.docId, g);
      const idx = state.games.findIndex((x) => x.docId === g.docId);
      if (idx >= 0) state.games[idx] = clone(g);
      renderLocationOptions();
      renderAll();
      closePileModal();
      showToast('已保存修改');
    });
    $('#deleteGameBtn').addEventListener('click', () => {
      if (!confirm(`确定从书架移除「${displayTitle(g)}」？`)) return;
      markDeleted(g.docId);
      state.games = state.games.filter((x) => x.docId !== g.docId);
      closeTabletop();
      renderAll();
      showToast('已移除');
    });
  } else {
    const btn = $('#enterEditFromModalBtn');
    if (btn) {
      btn.addEventListener('click', () => {
        state.editMode = true;
        renderAll();
        openSleevesAndStorageModal(g);
      });
    }
  }
}

/* =========================================================================
   EVENTS & SHORTCUTS
   ========================================================================= */
function bindEvents() {
  initGlobalGestureHandlers();

  $('#brandHomeLink').addEventListener('click', (e) => {
    e.preventDefault();
    if (state.activeView === 'detail') closeTabletop();
    setActiveView('shelf');
    renderPentagonRoom();
  });

  $$('.tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.view;
      if (state.activeView === 'detail' && extractGameTokenFromUrl()) {
        history.pushState({}, '', '/');
      }
      closePileModal();
      closeQuickInfo();
      state.selectedId = null;
      state.selectedDraft = null;
      setActiveView(target);
      renderAll();
    });
  });

  $('#prevWallBtn').addEventListener('click', () => rotatePentagon(-1));
  $('#nextWallBtn').addEventListener('click', () => rotatePentagon(1));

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

  $('#sortSelect').addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderAll();
  });

  $('#clearFiltersBtn').addEventListener('click', () => {
    state.filters = { q: '', players: '', diff: '', rank: '', location: '', data: '' };
    $('#searchInput').value = '';
    Object.keys(filterMap).forEach((s) => { $(s).value = ''; });
    renderAll();
  });

  $('#editModeBtn').addEventListener('click', () => {
    state.editMode = !state.editMode;
    renderAll();
    showToast(state.editMode ? '已开启编辑模式（修改保存在本地浏览器）' : '已退出编辑模式');
  });

  $('#exportJsonBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.games, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gosoviet-tablegame-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Modal overlays backdrop & close buttons
  $('#quickInfoOverlay').addEventListener('click', (e) => { if (e.target.id === 'quickInfoOverlay') closeQuickInfo(); });
  $('#pileModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'pileModalOverlay') closePileModal(); });
  $('#closePileModalBtn').addEventListener('click', closePileModal);

  $('#addGameBtn').addEventListener('click', () => { $('#addOverlay').hidden = false; });
  $('#closeAddBtn').addEventListener('click', () => { $('#addOverlay').hidden = true; });
  $('#cancelAddBtn').addEventListener('click', () => { $('#addOverlay').hidden = true; });
  $('#addOverlay').addEventListener('click', (e) => { if (e.target.id === 'addOverlay') $('#addOverlay').hidden = true; });

  $('#addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name') || '').trim();
    if (!name) return;
    const bggId = Number(fd.get('bggId')) || null;
    const docId = bggId ? `bgg-${bggId}` : `custom-${Date.now()}`;
    const rec = {
      docId,
      bggId,
      name,
      zhName: name,
      enName: String(fd.get('enName') || '').trim(),
      year: Number(fd.get('year')) || null,
      bucket: normalizeBucket(String(fd.get('bucket') || 'euro')),
      difficulty: String(fd.get('difficulty') || 'medium'),
      status: String(fd.get('status') || 'own'),
      location: String(fd.get('location') || '').trim(),
      notes: String(fd.get('notes') || '').trim(),
      components: [],
      gameplayIcons: [],
      rulebooks: [],
      physical: { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' },
      updatedAt: new Date().toISOString(),
    };
    saveOverride(docId, rec);
    state.games.unshift(rec);
    e.target.reset();
    $('#addOverlay').hidden = true;
    renderLocationOptions();
    renderAll();
    openTabletop(docId);
    showToast(`已入架「${name}」`);
  });

  // Keyboard navigation: Esc closes modals/tabletop; Left/Right arrows rotate pentagon room
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'Escape') {
      if (!$('#pileModalOverlay').hidden) closePileModal();
      else if (!$('#quickInfoOverlay').hidden) closeQuickInfo();
      else if (!$('#addOverlay').hidden) $('#addOverlay').hidden = true;
      else if (state.activeView === 'detail') closeTabletop();
      return;
    }

    if (!typing && state.activeView === 'shelf' && $('#quickInfoOverlay').hidden && $('#addOverlay').hidden) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); rotatePentagon(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); rotatePentagon(1); }
    }
  });

  window.addEventListener('popstate', () => syncRouteFromUrl());
}

init();
