'use strict';

const BUCKETS = [
  { id: 'euro', label: '德式策略', short: '德式', color: 'var(--c-euro)' },
  { id: 'ameri', label: '美式主题', short: '美式', color: 'var(--c-ameri)' },
  { id: 'party', label: '聚会欢乐', short: '聚会', color: 'var(--c-party)' },
  { id: 'wargame', label: '战棋推演', short: '战棋', color: 'var(--c-wargame)' },
  { id: 'family', label: '家庭轻策', short: '家庭', color: 'var(--c-family)' },
  { id: 'other', label: '其他', short: '其他', color: 'var(--c-other)' },
];

const DIFF_LABELS = { easy: '简单', medium: '中等', hard: '困难' };
const STATUS_LABELS = { own: '已拥有', want: '想玩/想买', '': '收藏中' };
const LOCAL_OVERRIDE_KEY = 'gosoviet_personal_overrides_v2';
const LOCAL_DELETED_KEY = 'gosoviet_personal_deleted_v2';
const BAY_INITIAL_LIMIT = 48;

const state = {
  games: [],
  meta: null,
  unboxGames: [],
  unboxByDrive: new Map(),
  unboxByBgg: new Map(),
  activeView: 'shelf', // 'shelf' | 'collection' | 'detail'
  prevListView: 'shelf',
  activeBucket: 'all',
  expandedBays: new Set(),
  editMode: false,
  filters: { q: '', players: '', diff: '', rank: '', location: '', data: '' },
  sortBy: 'rank',
  selectedId: null,
  selectedDraft: null,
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

function showToast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function normalizeBucket(id) {
  if (id === 'american') return 'ameri';
  return BUCKETS.some((b) => b.id === id) ? id : 'other';
}

function bucketMeta(id) {
  const norm = normalizeBucket(id);
  return BUCKETS.find((b) => b.id === norm) || BUCKETS[BUCKETS.length - 1];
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

/* ─── Init (Immediate Full Library Load — No Login Required) ─── */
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
    $('#shelfWall').innerHTML = `<div class="empty-state">加载失败：${esc(err.message)}</div>`;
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
    if (data === 'bom' && !(g.components && g.components.length)) return false;
    if (data === 'rulebooks' && !(g.rulebooks && g.rulebooks.length)) return false;
    if (data === 'tts' && !(g.ttsData && g.ttsData.hasTts)) return false;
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
    if (s === 'weight') {
      return Number(b.weight || 0) - Number(a.weight || 0);
    }
    if (s === 'year') {
      return Number(b.year || 0) - Number(a.year || 0);
    }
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
  // Hide top filter bar while viewing a full dedicated game page
  $('#filterBar').hidden = viewName === 'detail';
}

function renderAll() {
  $('#brandCount').textContent = `${state.games.length} 款`;
  $('#editModeBtn').classList.toggle('active-toggle', state.editMode);
  $('#editModeBtn').textContent = state.editMode ? '退出编辑' : '编辑模式';
  $('#exportJsonBtn').hidden = !state.editMode;
  $('#clearFiltersBtn').hidden = !Object.values(state.filters).some(Boolean);

  renderShelf();
  renderCollection();
  if (state.activeView === 'detail' && state.selectedId) {
    renderDetailPage();
  }
}

function renderCoverImg(g, cls = '') {
  const title = displayTitle(g);
  if (g.coverUrl) {
    return `<img class="${cls}" src="${esc(g.coverUrl)}" alt="${esc(title)}" loading="lazy" decoding="async" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex'">
      <div class="cover-placeholder" style="display:none">${esc(title)}</div>`;
  }
  return `<div class="cover-placeholder">${esc(title)}</div>`;
}

/* ─── View 1: Compact Wooden Board Game Shelf ─── */
function renderShelf() {
  const filtered = sortGames(getFilteredGames());
  const byBucket = new Map(BUCKETS.map((b) => [b.id, []]));
  for (const g of filtered) {
    byBucket.get(normalizeBucket(g.bucket)).push(g);
  }

  const pillBar = $('#shelfBucketBar');
  pillBar.innerHTML =
    `<button class="bucket-pill ${state.activeBucket === 'all' ? 'active' : ''}" data-bucket="all" type="button">全架 (${filtered.length})</button>` +
    BUCKETS.filter((b) => (byBucket.get(b.id) || []).length > 0).map((b) => {
      const cnt = byBucket.get(b.id).length;
      return `<button class="bucket-pill ${state.activeBucket === b.id ? 'active' : ''}" data-bucket="${b.id}" style="--pill-color:${b.color}" type="button">${b.short} (${cnt})</button>`;
    }).join('');

  $$('.bucket-pill', pillBar).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeBucket = btn.dataset.bucket;
      renderShelf();
    });
  });

  const ownCnt = filtered.filter((g) => g.status === 'own').length;
  const bomCnt = filtered.filter((g) => g.components && g.components.length).length;
  $('#shelfSummaryText').textContent = `当前架上 ${filtered.length} 盒 · 已藏 ${ownCnt} · 含配件/玩法详录 ${bomCnt}`;

  const baysToShow = BUCKETS.filter((b) => {
    const lst = byBucket.get(b.id) || [];
    if (!lst.length) return false;
    if (state.activeBucket !== 'all' && state.activeBucket !== b.id) return false;
    return true;
  });

  const wall = $('#shelfWall');
  if (!baysToShow.length) {
    wall.innerHTML = '<div class="empty-state">没有符合条件的桌游，点右上角「重置」查看全部 403 盒。</div>';
    return;
  }

  wall.innerHTML = baysToShow.map((b) => {
    const list = byBucket.get(b.id) || [];
    const singleBayMode = state.activeBucket !== 'all' || Boolean(state.filters.q);
    const expanded = singleBayMode || state.expandedBays.has(b.id);
    const visible = expanded ? list : list.slice(0, BAY_INITIAL_LIMIT);

    // Chunk into wooden shelf rows (~12 per plank on desktop, visually separated by wood planks)
    const tilesHtml = visible.map((g) => {
      const rating = Number((g.bggStats && g.bggStats.average) || g.bggRating || 0);
      const unbox = findUnboxEntry(g);
      const rankHtml = g.rank ? `<span class="box-rank ${g.rank <= 100 ? 'top100' : ''}">#${g.rank}</span>` : '';
      const ratingHtml = rating > 0 ? `<span class="box-rating">${rating.toFixed(1)}</span>` : '';
      const unboxHtml = unbox ? `<span class="box-unbox-tag">3D开盒</span>` : '';
      const microBits = [];
      if (g.playerRange) microBits.push(g.playerRange);
      else if (g.minPlayers && g.maxPlayers) microBits.push(`${g.minPlayers}-${g.maxPlayers}人`);
      if (g.weight) microBits.push(`重${Number(g.weight).toFixed(1)}`);
      else if (g.location) microBits.push(g.location);

      return `<button class="box-tile" data-id="${esc(g.docId)}" type="button" title="${esc(displayTitle(g))}${displayEn(g) ? ' · ' + esc(displayEn(g)) : ''}">
        <div class="box-cover-frame">
          ${renderCoverImg(g)}
          ${rankHtml}
          ${ratingHtml}
          ${unboxHtml}
        </div>
        <div class="box-caption">
          <div class="box-title">${esc(displayTitle(g))}</div>
          <div class="box-sub">${esc(microBits.join(' · ') || (g.year ? String(g.year) : '点击查看详情'))}</div>
        </div>
      </button>`;
    }).join('');

    const moreHtml = (!expanded && list.length > visible.length)
      ? `<div class="shelf-expand-bar"><button class="btn btn-ghost btn-sm" data-expand-bay="${b.id}" type="button">展开本架全部 ${list.length} 盒（还有 ${list.length - visible.length} 盒）</button></div>`
      : '';

    return `<section class="shelf-bay">
      <div class="shelf-bay-head">
        <div class="shelf-bay-title">
          <span class="bay-dot" style="--bay-color:${b.color}"></span>
          <span>${b.label}</span>
          <span class="bay-count">${list.length} 盒</span>
        </div>
        ${state.activeBucket === 'all' ? `<button class="btn btn-ghost btn-sm" data-focus-bay="${b.id}" type="button">只看此架 →</button>` : `<button class="btn btn-ghost btn-sm" data-focus-bay="all" type="button">← 看全架</button>`}
      </div>
      <div class="shelf-rows-wrap">
        <div class="shelf-row">${tilesHtml}</div>
      </div>
      ${moreHtml}
    </section>`;
  }).join('');

  $$('.box-tile', wall).forEach((el) => {
    el.addEventListener('click', () => openDetail(el.dataset.id));
  });
  $$('[data-expand-bay]', wall).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.expandedBays.add(btn.dataset.expandBay);
      renderShelf();
    });
  });
  $$('[data-focus-bay]', wall).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeBucket = btn.dataset.focusBay;
      renderShelf();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

/* ─── View 2: Compact List View (全部总表) ─── */
function renderCollection() {
  const filtered = sortGames(getFilteredGames());
  const ownCnt = filtered.filter((g) => g.status === 'own').length;
  const rankedCnt = filtered.filter((g) => g.rank).length;
  const bomCnt = filtered.filter((g) => g.components && g.components.length).length;

  $('#collectionStats').innerHTML = `
    <span class="stat-chip">共 <strong>${filtered.length}</strong> 款</span>
    <span class="stat-chip">已拥有 <strong>${ownCnt}</strong></span>
    <span class="stat-chip">BGG 有排名 <strong>${rankedCnt}</strong></span>
    <span class="stat-chip">含配件与玩法详录 <strong>${bomCnt}</strong></span>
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
    el.addEventListener('click', () => openDetail(el.dataset.id));
  });
}

/* ─── View 3: Dedicated Comprehensive Game Detail Page (/game/<id>) ─── */
function openDetail(docId, { pushUrl = true } = {}) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  if (state.activeView !== 'detail') state.prevListView = state.activeView;
  state.selectedId = docId;
  state.selectedDraft = clone(g);
  state.selectedDraft.physical = state.selectedDraft.physical || { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' };
  state.selectedDraft.components = state.selectedDraft.components || [];

  setActiveView('detail');
  if (pushUrl) {
    const nextUrl = `/game/${encodeURIComponent(getGameLinkSlug(g))}`;
    if (window.location.pathname + window.location.search !== nextUrl) {
      history.pushState({ gameId: docId }, '', nextUrl);
    }
  }
  renderDetailPage();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function closeDetail({ updateUrl = true } = {}) {
  state.selectedId = null;
  state.selectedDraft = null;
  setActiveView(state.prevListView || 'shelf');
  if (updateUrl && extractGameTokenFromUrl()) {
    history.pushState({}, '', '/');
  }
}

function syncRouteFromUrl() {
  const token = extractGameTokenFromUrl();
  if (!token) {
    if (state.activeView === 'detail') closeDetail({ updateUrl: false });
    return;
  }
  const hit = findGameByToken(token);
  if (hit) {
    openDetail(hit.docId, { pushUrl: false });
  } else {
    showToast(`未找到编号为 ${token} 的桌游`);
    closeDetail({ updateUrl: true });
  }
}

function renderDetailPage() {
  const g = state.selectedDraft;
  if (!g) return;
  const bm = bucketMeta(g.bucket);
  const unbox = findUnboxEntry(g);
  const bs = g.bggStats || {};
  const rating = Number(bs.average || g.bggRating || 0);
  const bayes = Number(bs.bayesAverage || 0);
  const users = Number(bs.usersRated || 0);
  const subRanks = Array.isArray(bs.subRanks) ? bs.subRanks : [];
  const designers = (g.designers && g.designers.length) ? g.designers.join(' / ') : ((g.jishi && g.jishi.designer) || '');
  const publishers = (g.publishers && g.publishers.length) ? g.publishers.join(' / ') : ((g.jishi && g.jishi.publisher) || '');
  const playersTxt = g.playerRange || (g.minPlayers && g.maxPlayers ? `${g.minPlayers}–${g.maxPlayers} 人` : '—');
  const bestTxt = [g.bestPlayers ? `最佳 ${g.bestPlayers} 人` : '', g.minAge ? `${g.minAge}+ 岁` : ''].filter(Boolean).join(' · ');
  const timeTxt = g.playTimeMin ? `${g.playTimeMin} 分钟` : ((g.jishi && g.jishi.ptime) ? `${g.jishi.ptime}` : '—');
  const jrank = g.jishi && g.jishi.jrank ? `#${g.jishi.jrank}` : '—';

  // External & action buttons
  const actionBtns = [];
  if (unbox) {
    actionBtns.push(`<a class="btn btn-gold" href="${esc(unbox.url)}">打开 3D 开盒摆桌图鉴 →</a>`);
  }
  if (g.bggId) {
    actionBtns.push(`<a class="btn btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}" target="_blank" rel="noopener">BGG 主页 (#${g.bggId}) ↗</a>`);
  }
  if (g.jishi && g.jishi.url) {
    actionBtns.push(`<a class="btn btn-sm" href="${esc(g.jishi.url)}" target="_blank" rel="noopener">集石详情 ↗</a>`);
  }
  if (g.gdriveFolderUrl) {
    actionBtns.push(`<a class="btn btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">Google Drive 资料库 ↗</a>`);
  }

  // Section 1: What's in the Box (Components BOM + Sleeves)
  const phy = g.physical || {};
  const bom = g.components || [];
  const sleeves = phy.sleeveSpecs || [];
  const totalSleeves = sleeves.reduce((acc, s) => acc + (Number(s.count) || 0), 0);

  const bomTableHtml = bom.length
    ? `<div class="bom-table-wrap"><table class="data-table">
        <thead><tr><th>类别</th><th>配件名称</th><th>数量</th><th>物理规格 / 内容说明</th></tr></thead>
        <tbody>${bom.map((c) => `
          <tr>
            <td><span class="pill">${esc(c.category || '配件')}</span></td>
            <td><strong>${esc(c.name || '')}</strong>${c.ruleAnchor ? `<div class="icon-ref">${esc(c.ruleAnchor)}</div>` : ''}</td>
            <td class="bom-qty">${esc(c.qty || (c.count ? `×${c.count}` : '—'))}</td>
            <td style="color:var(--ink-2)">${esc(c.spec || c.note || '—')}</td>
          </tr>`).join('')}</tbody>
      </table></div>`
    : '<div class="empty-state" style="padding:18px">暂未收录结构化配件明细（可点上方「编辑模式」补充或前往 Google Drive 查看规则书）。</div>';

  const sleevesHtml = sleeves.length
    ? `<div style="margin-top:16px">
        <div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:8px">牌套与卡牌尺寸对照${totalSleeves ? `（合计约 ${totalSleeves} 张）` : ''}</div>
        <div class="bom-table-wrap"><table class="data-table">
          <thead><tr><th>牌库 / 卡组</th><th>尺寸 (mm)</th><th>张数</th><th>牌套规格 / 来源</th></tr></thead>
          <tbody>${sleeves.map((s) => `
            <tr>
              <td><strong>${esc(s.deck || '卡牌')}</strong></td>
              <td style="white-space:nowrap">${esc(s.sizeMm || '—')}</td>
              <td class="bom-qty">${esc(s.count || '—')}</td>
              <td style="color:var(--ink-3)">${esc(s.note || '—')}</td>
            </tr>`).join('')}</tbody>
        </table></div>
      </div>`
    : '';

  // Section 2: How to Play (Core flow + Mechanics + Icons Guide + Rulebooks + Videos)
  const htp = g.howToPlay || null;
  const icons = g.gameplayIcons || [];
  const rbs = g.rulebooks || [];
  const allTags = [
    ...(g.jishi && g.jishi.mode ? [g.jishi.mode] : []),
    ...(g.jishi && g.jishi.theme ? [g.jishi.theme] : []),
    ...(g.jishi && g.jishi.tags ? g.jishi.tags : []),
    ...(g.mechanics || []),
    ...(g.categories || []),
  ];
  const uniqueTags = Array.from(new Set(allTags.filter(Boolean)));

  const htpHtml = htp
    ? `${htp.hook ? `<div class="hook-box">${esc(htp.hook)}</div>` : ''}
       ${htp.coreFlow && htp.coreFlow.length ? `<ol class="flow-list">${htp.coreFlow.map((step, i) => `<li><span class="flow-num">${i + 1}</span><div>${esc(step)}</div></li>`).join('')}</ol>` : ''}
       ${htp.commonMistakes && htp.commonMistakes.length ? `<div class="summary-quote"><strong>新手常见易错点：</strong><br>${htp.commonMistakes.map((m) => `• ${esc(m)}`).join('<br>')}</div>` : ''}
       ${htp.videos && htp.videos.length ? `<div style="margin-bottom:14px"><div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:6px">精选教学视频</div><div class="resource-list">${htp.videos.map((v) => `
         <div class="list-card">
           <div><div class="list-card-title">[${esc(v.platform || v.lang)}] ${esc(v.title)}</div><div class="list-card-sub">${esc(v.creator || '')}</div></div>
           <a class="btn btn-sm" href="${esc(v.url)}" target="_blank" rel="noopener">观看 ↗</a>
         </div>`).join('')}</div></div>` : ''}`
    : '';

  const iconsHtml = icons.length
    ? `<div style="margin-top:12px">
        <div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:6px">核心行动、机制与规则图标详解（${icons.length} 项）</div>
        <div class="icon-guide-grid">${icons.map((ic) => `
          <div class="icon-guide-card">
            <div class="icon-guide-top">
              ${ic.symbol && ic.symbol !== ic.name ? `<span class="icon-sym">${esc(ic.symbol)}</span>` : ''}
              <span class="icon-name">${esc(ic.name || ic.symbol || '')}</span>
            </div>
            <div class="icon-meaning">${esc(ic.meaning || '')}</div>
            ${ic.ruleRef ? `<div class="icon-ref">出处：${esc(ic.ruleRef)}</div>` : ''}
          </div>`).join('')}</div>
      </div>`
    : '';

  const rulebooksHtml = rbs.length
    ? `<div style="margin-top:14px">
        <div style="font-size:13px;font-weight:600;color:var(--gold);margin-bottom:6px">规则书与帮助卡文档（${rbs.length} 份）</div>
        <div class="resource-list">${rbs.map((r) => `
          <div class="list-card">
            <div>
              <div class="list-card-title">${esc(r.name)}</div>
              <div class="list-card-sub">${[r.ext?.toUpperCase(), r.pages ? `${r.pages} 页` : '', formatBytes(r.sizeBytes)].filter(Boolean).join(' · ')}</div>
            </div>
            ${r.driveUrl ? `<a class="btn btn-sm" href="${esc(r.driveUrl)}" target="_blank" rel="noopener">打开 PDF ↗</a>` : ''}
          </div>`).join('')}</div>
      </div>`
    : '';

  // Section 3: Personal Collection Info / Inline Editor
  const personalHtml = state.editMode
    ? `<div class="form-grid" id="personalEditForm">
        <label class="field"><span>中文名</span><input data-f="zhName" value="${esc(g.zhName || g.name || '')}"></label>
        <label class="field"><span>英文原名</span><input data-f="enName" value="${esc(g.enName || '')}"></label>
        <label class="field"><span>分类架</span>
          <select data-f="bucket">
            ${BUCKETS.filter((b) => b.id !== 'other').map((b) => `<option value="${b.id}" ${normalizeBucket(g.bucket) === b.id ? 'selected' : ''}>${b.label}</option>`).join('')}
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
          <button id="deleteGameBtn" class="btn btn-danger btn-sm" type="button">从桌游架移除</button>
          <button id="saveGameBtn" class="btn btn-primary" type="button">保存修改</button>
        </div>
      </div>`
    : `<div class="pill-row">
        <span class="pill gold">状态：${esc(STATUS_LABELS[g.status] || '已收藏')}</span>
        ${g.location ? `<span class="pill">存放位置：${esc(g.location)}</span>` : ''}
        ${g.edition ? `<span class="pill">版本：${esc(g.edition)}</span>` : ''}
        ${g.sleeves ? '<span class="pill ok">✓ 已套牌套</span>' : ''}
        ${g.organizer ? '<span class="pill ok">✓ 有收纳内衬</span>' : ''}
        ${g.upgrades ? '<span class="pill ok">✓ 有配件升级</span>' : ''}
        ${phy.boxDimsMm ? `<span class="pill">盒规：${esc(phy.boxDimsMm)} mm</span>` : ''}
        ${g.ttsData && g.ttsData.hasTts ? `<span class="pill accent">TTS 素材：${g.ttsData.totalCards ? `${g.ttsData.totalCards} 卡` : `${g.ttsData.modCount} 模组`}</span>` : ''}
      </div>
      ${g.notes ? `<div class="summary-quote" style="margin-top:12px;margin-bottom:0">${esc(g.notes)}</div>` : ''}`;

  $('#detailPage').innerHTML = `
    <div class="detail-nav-bar">
      <div class="detail-nav-left">
        <button id="backToShelfBtn" class="btn btn-sm" type="button">← 返回桌游架</button>
        <span class="crumb-tag">${bm.label}</span>
        ${g.location ? `<span class="crumb-tag">位置：${esc(g.location)}</span>` : ''}
      </div>
      <div class="detail-nav-right">
        <button id="copyShareBtn" class="btn btn-ghost btn-sm" type="button">复制直达链接</button>
        <button id="toggleDetailEditBtn" class="btn btn-ghost btn-sm ${state.editMode ? 'active-toggle' : ''}" type="button">${state.editMode ? '完成编辑' : '编辑信息'}</button>
      </div>
    </div>

    <section class="hero-card">
      <div class="hero-cover-wrap">${renderCoverImg(g)}</div>
      <div class="hero-info">
        <h1 class="hero-title">${esc(displayTitle(g))}</h1>
        ${displayEn(g) ? `<div class="hero-en">${esc(displayEn(g))}${g.year ? ` (${g.year})` : ''}</div>` : (g.year ? `<div class="hero-en">${g.year}</div>` : '')}
        ${(designers || publishers) ? `<div class="hero-credits">${designers ? `<span>设计师：<strong>${esc(designers)}</strong></span>` : ''}${publishers ? `<span>出版商：${esc(publishers)}</span>` : ''}</div>` : ''}
        <div class="hero-actions">${actionBtns.join('')}</div>

        <div class="score-grid">
          <div class="score-box">
            <div class="score-label">BGG 总榜排名</div>
            <div class="score-val gold">${g.rank ? `#${g.rank}` : '未入榜'}</div>
            <div class="score-sub">${g.rankBucket || (g.bggId ? `BGG #${g.bggId}` : 'BGG 未收录')}</div>
          </div>
          <div class="score-box">
            <div class="score-label">BGG 评分</div>
            <div class="score-val ok">${rating > 0 ? rating.toFixed(2) : '—'}</div>
            <div class="score-sub">${users > 0 ? `${formatInt(users)} 人评${bayes > 0 ? ` · 贝叶斯 ${bayes.toFixed(2)}` : ''}` : '暂无足够评分'}</div>
          </div>
          <div class="score-box">
            <div class="score-label">重度 / 难度</div>
            <div class="score-val">${g.weight ? `${Number(g.weight).toFixed(2)} / 5` : (DIFF_LABELS[g.difficulty] || '—')}</div>
            <div class="score-sub">${[DIFF_LABELS[g.difficulty], g.jishi && g.jishi.diff ? `集石重度 ${g.jishi.diff}` : ''].filter(Boolean).join(' · ') || '策略复杂度'}</div>
          </div>
          <div class="score-box">
            <div class="score-label">人数 / 年龄</div>
            <div class="score-val">${esc(playersTxt)}</div>
            <div class="score-sub">${esc(bestTxt || '适合聚会/开桌')}</div>
          </div>
          <div class="score-box">
            <div class="score-label">游玩时长</div>
            <div class="score-val">${esc(timeTxt)}</div>
            <div class="score-sub">${esc((g.jishi && g.jishi.mode) || bm.label)}</div>
          </div>
          <div class="score-box">
            <div class="score-label">集石排名</div>
            <div class="score-val">${esc(jrank)}</div>
            <div class="score-sub">${esc(g.location ? `存放于 ${g.location}` : (STATUS_LABELS[g.status] || '已收录'))}</div>
          </div>
        </div>

        ${subRanks.length ? `<div class="subrank-row">${subRanks.map((sr) => `<span class="pill gold">${esc(sr.label)} #${sr.rank}</span>`).join('')}</div>` : ''}
      </div>
    </section>

    <div class="detail-sections">
      <!-- 内容物：配件清单 & 牌套 -->
      <section class="panel-card">
        <div class="panel-head">
          <h2>游戏包含什么内容</h2>
          <span>${bom.length ? `已收录 ${bom.length} 大类配件` : '配件概览'}${sleeves.length ? ` · ${sleeves.length} 种牌套规格` : ''}</span>
        </div>
        ${unbox ? `<div class="unbox-banner">
          <div>
            <strong>支持 3D 开盒摆桌查看每一张牌与每一枚指示物</strong>
            <span>已高清实切 ${unbox.cards_count} 张卡 · ${unbox.boards_count} 块精准去边版图 · ${unbox.tokens_count} 枚实物外形指示物（支持单卡 3D 翻转）</span>
          </div>
          <a class="btn btn-gold" href="${esc(unbox.url)}">立即开盒摆桌 →</a>
        </div>` : ''}
        ${phy.componentSummary && !/^https?:\/\//i.test(phy.componentSummary.trim()) ? `<div class="summary-quote">${esc(phy.componentSummary)}</div>` : ''}
        ${bomTableHtml}
        ${sleevesHtml}
      </section>

      <!-- 怎么玩：流程、机制、核心图标详解、规则书 -->
      <section class="panel-card">
        <div class="panel-head">
          <h2>怎么玩 · 核心机制与规则指南</h2>
          <span>${uniqueTags.length ? `${uniqueTags.length} 项机制/题材标签` : ''}${icons.length ? ` · ${icons.length} 条规则图标详解` : ''}</span>
        </div>
        ${htpHtml}
        ${uniqueTags.length ? `<div class="pill-row" style="margin-bottom:10px">${uniqueTags.map((t) => `<span class="pill">${esc(t)}</span>`).join('')}</div>` : ''}
        ${iconsHtml}
        ${rulebooksHtml}
        ${(!htpHtml && !uniqueTags.length && !iconsHtml && !rulebooksHtml) ? '<div class="empty-state" style="padding:18px">暂未收录玩法详录，可直接点击上方 BGG / 集石 / Google Drive 查看规则。</div>' : ''}
      </section>

      <!-- 个人收藏与编辑 -->
      <section class="panel-card">
        <div class="panel-head">
          <h2>我的收藏与个人备注</h2>
          <span>${state.editMode ? '修改直接保存在本地浏览器，无需登录' : '点击右上角「编辑信息」可随时修改'}</span>
        </div>
        ${personalHtml}
      </section>
    </div>
  `;

  $('#backToShelfBtn').addEventListener('click', () => closeDetail());
  $('#copyShareBtn').addEventListener('click', async () => {
    const url = getGameShareUrl(g);
    try { await navigator.clipboard.writeText(url); } catch {
      const ta = document.createElement('textarea');
      ta.value = url; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    showToast(`已复制直达链接：${url}`);
  });
  $('#toggleDetailEditBtn').addEventListener('click', () => {
    state.editMode = !state.editMode;
    renderAll();
  });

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
      showToast('已保存修改');
    });
    $('#deleteGameBtn').addEventListener('click', () => {
      if (!confirm(`确定从桌游架移除「${displayTitle(g)}」？`)) return;
      markDeleted(g.docId);
      state.games = state.games.filter((x) => x.docId !== g.docId);
      closeDetail();
      renderAll();
      showToast('已移除');
    });
  }
}

/* ─── Events ─── */
function bindEvents() {
  $('#brandHomeLink').addEventListener('click', (e) => {
    e.preventDefault();
    if (state.activeView === 'detail') closeDetail();
    setActiveView('shelf');
    state.activeBucket = 'all';
    renderShelf();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  $$('.tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.view;
      if (state.activeView === 'detail' && extractGameTokenFromUrl()) {
        history.pushState({}, '', '/');
      }
      state.selectedId = null;
      state.selectedDraft = null;
      setActiveView(target);
      renderAll();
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

  // Add Game Modal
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
    openDetail(docId);
    showToast(`已入架「${name}」`);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#addOverlay').hidden) $('#addOverlay').hidden = true;
    else if (state.activeView === 'detail') closeDetail();
  });

  window.addEventListener('popstate', () => syncRouteFromUrl());
}

init();
