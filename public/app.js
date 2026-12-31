'use strict';

// 5 Walls of the Pentagon Bookcase Room
const PENTAGON_WALLS = [
  { id: 'euro', label: '德式策略', short: '德式', color: '#7ea7cf' },
  { id: 'ameri', label: '美式主题', short: '美式', color: '#d47f72' },
  { id: 'party', label: '聚会欢乐', short: '聚会', color: '#dbb768' },
  { id: 'wargame', label: '战棋推演', short: '战棋', color: '#7db488' },
  { id: 'family', label: '家庭轻策', short: '家庭', color: '#b392cf' },
];

const DIFF_LABELS = { easy: '简单', medium: '中等', hard: '困难' };
const STATUS_LABELS = { own: '已拥有', want: '想玩/想买', sold: '曾经拥有（已出）', '': '收藏中' };
const ROLE_LABELS = { base: '基础版', expansion: '扩展包', variant: '衍生·换皮' };
const EDITION_PRESETS = ['中文基础版', '英文版', '豪华/KS版', '第二版/新版', '定制/重绘版', '便携版'];
const LOCAL_OVERRIDE_KEY = 'gosoviet_personal_overrides_v2';
const LOCAL_DELETED_KEY = 'gosoviet_personal_deleted_v2';
const LOCAL_TICKETS_KEY = 'gosoviet_work_tickets_v1';
const LONG_PRESS_MS = 420;

const state = {
  games: [],
  meta: null,
  unboxGames: [],
  unboxByDrive: new Map(),
  unboxByBgg: new Map(),
  detailCache: new Map(),
  activeView: 'shelf', // 'shelf' | 'collection' | 'detail'
  prevListView: 'shelf',
  activeWallIdx: 0,
  roomAngle: 0,         // Continuous float angle in degrees (Wall i sits at i * 72°)
  targetAngle: 0,       // Spring target angle for smooth animation / inertia snap
  animRaf: null,
  wallScrollPos: [0, 0, 0, 0, 0],
  editMode: false,
  filters: { q: '', players: '', diff: '', rank: '', location: '', data: '' },
  sortBy: 'rank',
  selectedId: null,         // active concrete box docId
  selectedEditionId: 'base',// active internal edition ('base' | 'exp-...')
  selectedDraft: null,
  quickInfoId: null,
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

function showToast(msg, ms = 2200) {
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
  const idx = PENTAGON_WALLS.findIndex((w) => w.id === normalizeBucket(id));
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

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function findUnboxEntry(g) {
  if (!g) return null;
  if (g.gdriveFolderId && state.unboxByDrive.has(g.gdriveFolderId)) return state.unboxByDrive.get(g.gdriveFolderId);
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

/* ─── Personal Storage + Backend Sync (Zero-Login Edits, Sold Archive, Multi-Copy) ─── */
function loadOverrides() { try { return JSON.parse(localStorage.getItem(LOCAL_OVERRIDE_KEY) || '{}'); } catch { return {}; } }
function saveOverride(docId, gameObj, { sync = true } = {}) {
  const m = loadOverrides();
  m[docId] = gameObj;
  localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(m));
  if (sync) {
    const patch = {
      status: gameObj.status || 'own',
      soldAt: gameObj.soldAt || null,
      ownedCopies: Array.isArray(gameObj.ownedCopies) ? gameObj.ownedCopies : [],
      location: gameObj.location || '',
      bucket: normalizeBucket(gameObj.bucket),
      notes: gameObj.notes || '',
      sleeves: Boolean(gameObj.sleeves),
      organizer: Boolean(gameObj.organizer),
      upgrades: Boolean(gameObj.upgrades),
      zhName: gameObj.zhName || gameObj.name || '',
      enName: gameObj.enName || '',
    };
    fetch(`/api/overrides/${encodeURIComponent(docId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => {});
  }
}
function loadDeleted() { try { return new Set(JSON.parse(localStorage.getItem(LOCAL_DELETED_KEY) || '[]')); } catch { return new Set(); } }
function markDeleted(docId) {
  const s = loadDeleted(); s.add(docId);
  localStorage.setItem(LOCAL_DELETED_KEY, JSON.stringify(Array.from(s)));
  const m = loadOverrides(); delete m[docId];
  localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(m));
  fetch('/api/overrides', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ overrides: m, deleted: Array.from(s) }),
  }).catch(() => {});
}
function mergeLocalEdits(seedGames) {
  const overrides = loadOverrides();
  const deleted = loadDeleted();
  const byId = new Map();
  for (const g of seedGames) {
    if (!deleted.has(g.docId)) byId.set(g.docId, { ...g, bucket: normalizeBucket(g.bucket) });
  }
  for (const [id, ov] of Object.entries(overrides)) {
    if (!deleted.has(id)) {
      const base = byId.get(id) || {};
      byId.set(id, { ...base, ...ov, bucket: normalizeBucket(ov.bucket || base.bucket) });
    }
  }
  return Array.from(byId.values());
}

function shortPlayerBadge(g) {
  if (!g) return '';
  if (g.playerRange && String(g.playerRange).trim()) {
    return String(g.playerRange).trim().replace(/\s+/g, '').replace('–', '-');
  }
  if (g.minPlayers && g.maxPlayers) {
    return g.minPlayers === g.maxPlayers ? `${g.minPlayers}人` : `${g.minPlayers}-${g.maxPlayers}人`;
  }
  if (g.bestPlayers) return `${g.bestPlayers}人`;
  return '';
}

/* ─── Deep Link Routing ─── */
function getGameLinkSlug(g) { return !g ? '' : (g.bggId ? String(g.bggId) : String(g.docId || '')); }
function getGameShareUrl(g) { return `${window.location.origin}/game/${encodeURIComponent(getGameLinkSlug(g))}`; }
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
async function ensureGameDetail(g) {
  if (!g || !g.docId) return null;
  if (state.detailCache.has(g.docId)) return state.detailCache.get(g.docId);
  if (!g.cardTableCount && !g.hasRealVisuals) {
    const empty = { docId: g.docId, hasRealAssets: false, editions: [], boards: [], tokens: [], decks: [], componentsBom: [], cardTableRows: [] };
    state.detailCache.set(g.docId, empty);
    return empty;
  }
  try {
    const res = await fetch(`/data/details/${encodeURIComponent(g.docId)}.json`);
    if (!res.ok) throw new Error('missing');
    const payload = await res.json();
    state.detailCache.set(g.docId, payload);
    return payload;
  } catch {
    const empty = { docId: g.docId, hasRealAssets: false, editions: [], boards: [], tokens: [], decks: [], componentsBom: [], cardTableRows: [] };
    state.detailCache.set(g.docId, empty);
    return empty;
  }
}

/* ─── Game Family Grouping Helper ─── */
function getFamilyMembers(g) {
  const fid = g.familyId || g.docId;
  const members = state.games.filter((x) => (x.familyId || x.docId) === fid);
  const roleOrder = { base: 0, expansion: 1, variant: 2 };
  members.sort((a, b) => {
    const ra = roleOrder[a.boxRole || 'base'] ?? 1;
    const rb = roleOrder[b.boxRole || 'base'] ?? 1;
    if (ra !== rb) return ra - rb;
    return (a.rank || 999999) - (b.rank || 999999);
  });
  return members.length ? members : [g];
}

function buildShelfFamilies(filteredGames) {
  // Group filtered games by familyId; primary representative sits on its bucket wall
  const map = new Map();
  for (const g of filteredGames) {
    const fid = g.familyId || g.docId;
    if (!map.has(fid)) map.set(fid, []);
    map.get(fid).push(g);
  }
  const families = [];
  const roleOrder = { base: 0, expansion: 1, variant: 2 };
  for (const [fid, members] of map.entries()) {
    members.sort((a, b) => {
      const ra = roleOrder[a.boxRole || 'base'] ?? 1;
      const rb = roleOrder[b.boxRole || 'base'] ?? 1;
      if (ra !== rb) return ra - rb;
      return (a.rank || 999999) - (b.rank || 999999);
    });
    const lead = members[0];
    const allFamilyMembers = getFamilyMembers(lead);
    const totalBoxes = allFamilyMembers.length + allFamilyMembers.reduce((s, x) => s + ((x.internalExpansions && x.internalExpansions.length) || 0), 0);
    const hasRealVisuals = allFamilyMembers.some((x) => x.hasRealVisuals);
    const bestRank = Math.min(...allFamilyMembers.map((x) => (x.rank && x.rank > 0 ? x.rank : 999999)));
    const bestRating = Math.max(...allFamilyMembers.map((x) => Number((x.bggStats && x.bggStats.average) || x.bggRating || 0)));
    families.push({
      familyId: fid,
      familyName: allFamilyMembers.length > 1 ? (lead.familyName || displayTitle(lead)) : displayTitle(lead),
      lead,
      members: allFamilyMembers,
      bucket: normalizeBucket(lead.bucket),
      totalBoxes,
      hasRealVisuals,
      rank: bestRank < 999999 ? bestRank : null,
      rating: bestRating,
      weight: Number(lead.weight || 0),
      year: Number(lead.year || 0),
    });
  }
  return families;
}

/* ─── Filtering & Sorting ─── */
function getFilteredGames() {
  const { q, players, diff, rank, location, data } = state.filters;
  const query = q.trim().toLowerCase();

  return state.games.filter((g) => {
    // Keep sold games tucked away in the "曾经拥有" archive view
    if (g.status === 'sold') return false;
    if (query) {
      const hay = [
        g.name, g.zhName, g.enName, g.familyName, g.bggId, g.location, g.edition,
        ...(g.designers || []), ...(g.mechanics || []),
        ...((g.internalExpansions || []).map((e) => e.name)),
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (players) {
      const p = Number(players);
      const best = Number(g.bestPlayers || 0);
      const minP = Number(g.minPlayers || 0);
      const maxP = Number(g.maxPlayers || 0);
      if (p === 5) { if (!(best >= 5 || maxP >= 5)) return false; }
      else if (minP && maxP) { if (p < minP || p > maxP) return false; }
      else if (best) { if (best !== p) return false; }
      else return false;
    }
    if (diff && g.difficulty !== diff) return false;
    if (rank && g.rankBucket !== rank) return false;
    if (location) {
      const locs = [g.location, ...(g.locations || [])].filter(Boolean);
      if (!locs.includes(location)) return false;
    }
    if (data === 'own' && g.status !== 'own') return false;
    if (data === 'visuals' && !g.hasRealVisuals) return false;
    if (data === 'multi') {
      const mems = getFamilyMembers(g);
      if (mems.length <= 1 && !(g.internalExpansions && g.internalExpansions.length)) return false;
    }
    if (data === 'cards' && !(g.cardTableCount > 0 || (g.visualCounts && g.visualCounts.cards > 0))) return false;
    if (data === 'rulebooks' && !(g.rulebooks && g.rulebooks.length)) return false;
    return true;
  });
}

function sortFamilies(fams) {
  const arr = fams.slice();
  const s = state.sortBy;
  arr.sort((a, b) => {
    if (s === 'visuals') {
      if (Number(b.hasRealVisuals) !== Number(a.hasRealVisuals)) return Number(b.hasRealVisuals) - Number(a.hasRealVisuals);
      return (a.rank || 999999) - (b.rank || 999999);
    }
    if (s === 'rank') {
      const ra = a.rank || 999999;
      const rb = b.rank || 999999;
      if (ra !== rb) return ra - rb;
      return a.familyName.localeCompare(b.familyName, 'zh-CN');
    }
    if (s === 'rating') return b.rating - a.rating;
    if (s === 'weight') return b.weight - a.weight;
    if (s === 'year') return b.year - a.year;
    return a.familyName.localeCompare(b.familyName, 'zh-CN');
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
  sel.innerHTML = '<option value="">位置</option>' + sorted.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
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
  const activeCount = state.games.filter((g) => g.status !== 'sold').length;
  const soldGames = state.games.filter((g) => g.status === 'sold');
  $('#brandCount').textContent = `${activeCount} 款`;
  $('#editModeBtn').classList.toggle('active-toggle', state.editMode);
  $('#editModeBtn').textContent = state.editMode ? '退出编辑' : '编辑';
  $('#exportJsonBtn').hidden = !state.editMode;
  $('#clearFiltersBtn').hidden = !Object.values(state.filters).some(Boolean);

  const soldBtn = $('#openSoldViewBtn');
  if (soldBtn) {
    soldBtn.hidden = soldGames.length === 0;
    const sc = $('#soldCountFoot');
    if (sc) sc.textContent = String(soldGames.length);
  }

  renderPentagonRoom();
  renderCollection();
  renderSoldView();
  if (state.activeView === 'detail' && state.selectedId) {
    renderTabletopPage();
  }
}

function renderSoldView() {
  const el = $('#soldList');
  if (!el) return;
  const sold = state.games.filter((g) => g.status === 'sold');
  if (!sold.length) {
    el.innerHTML = '<div class="empty-state">暂无已出桌游</div>';
    return;
  }
  el.innerHTML = sold.map((g) => {
    const bm = bucketMeta(g.bucket);
    const dt = (g.soldAt || '').slice(0, 10);
    return `<div class="coll-row" style="cursor:default">
      ${renderCoverImg(g, 'coll-thumb')}
      <div class="coll-main">
        <div class="coll-title">${esc(displayTitle(g))}</div>
        <div class="coll-sub">${esc([bm.short, dt ? `已出 ${dt}` : '曾经拥有'].filter(Boolean).join(' · '))}</div>
      </div>
      <div class="pill-row">
        <button class="btn btn-ghost btn-sm" data-sold-open="${esc(g.docId)}" type="button">查看</button>
        <button class="btn btn-gold btn-sm" data-sold-restore="${esc(g.docId)}" type="button">恢复到书架</button>
      </div>
    </div>`;
  }).join('');
  $$('[data-sold-open]', el).forEach((b) => b.addEventListener('click', () => openTabletop(b.dataset.soldOpen)));
  $$('[data-sold-restore]', el).forEach((b) => b.addEventListener('click', () => toggleGameSold(b.dataset.soldRestore, false)));
}

function toggleGameSold(docId, makeSold) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  g.status = makeSold ? 'sold' : 'own';
  g.soldAt = makeSold ? new Date().toISOString() : null;
  g.updatedAt = new Date().toISOString();
  saveOverride(g.docId, g);
  if (state.selectedDraft && state.selectedDraft.docId === docId) {
    state.selectedDraft.status = g.status;
    state.selectedDraft.soldAt = g.soldAt;
  }
  renderAll();
  showToast(makeSold ? `已移入「曾经拥有」：${displayTitle(g)}` : `已恢复到书架：${displayTitle(g)}`);
  if (makeSold && state.activeView === 'detail') closeTabletop();
}

function openCopiesModal(g) {
  if (!g) return;
  const realGame = state.games.find((x) => x.docId === g.docId) || g;
  if (!Array.isArray(realGame.ownedCopies)) realGame.ownedCopies = [];
  $('#copiesModalKicker').textContent = `${displayTitle(realGame)} · 多盒版本管理`;
  $('#copiesModalTitle').textContent = `我拥有的版本（${realGame.ownedCopies.length || 1}）`;

  const paint = () => {
    const list = realGame.ownedCopies || [];
    const listHtml = list.length
      ? list.map((cp, idx) => `
          <div class="copy-item-row">
            <div>
              <div style="font-weight:600;color:var(--ink)">${esc(cp.editionName || '版本')}</div>
              <div style="font-size:11.5px;color:var(--ink-3)">${esc([cp.location, cp.note].filter(Boolean).join(' · ') || '未填位置/备注')}</div>
            </div>
            <button class="btn btn-danger btn-sm" data-del-copy="${idx}" type="button">删除</button>
          </div>`).join('')
      : '<div class="empty-state" style="padding:14px">目前默认 1 盒基础版，点击下方快捷添加多个不同版本。</div>';

    $('#copiesModalBody').innerHTML = `
      <div style="margin-bottom:12px">${listHtml}</div>
      <div class="ticket-field-label" style="margin-bottom:6px">快捷选择版本：</div>
      <div class="pill-row" id="copyPresetPills" style="margin-bottom:10px">
        ${EDITION_PRESETS.map((p) => `<button type="button" class="pill clickable" data-cp-preset="${esc(p)}">${esc(p)}</button>`).join('')}
      </div>
      <form id="addCopyForm" class="form-grid">
        <label class="field span-2"><span>版本名称 *</span><input id="copyNameInput" required placeholder="例如：英文豪华版 / KS 典藏版"></label>
        <label class="field"><span>存放位置</span><input id="copyLocInput" placeholder="客厅 / 卧室" value="${esc(realGame.location || '')}"></label>
        <label class="field"><span>备注</span><input id="copyNoteInput" placeholder="塑封 / 带扩 / 异画…"></label>
        <div class="span-2 form-actions">
          <button class="btn btn-gold btn-sm" type="submit">＋ 添加这盒版本</button>
        </div>
      </form>
    `;

    $$('[data-cp-preset]', $('#copyPresetPills')).forEach((b) => {
      b.addEventListener('click', () => { $('#copyNameInput').value = b.dataset.cpPreset; });
    });
    $$('[data-del-copy]', $('#copiesModalBody')).forEach((b) => {
      b.addEventListener('click', () => {
        realGame.ownedCopies.splice(Number(b.dataset.delCopy), 1);
        saveOverride(realGame.docId, realGame);
        if (state.selectedDraft && state.selectedDraft.docId === realGame.docId) {
          state.selectedDraft.ownedCopies = clone(realGame.ownedCopies);
        }
        paint();
        renderAll();
      });
    });
    $('#addCopyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const ed = ($('#copyNameInput').value || '').trim();
      if (!ed) return;
      realGame.ownedCopies.push({
        id: `C-${Date.now().toString(36)}`,
        editionName: ed,
        location: ($('#copyLocInput').value || '').trim(),
        note: ($('#copyNoteInput').value || '').trim(),
      });
      saveOverride(realGame.docId, realGame);
      if (state.selectedDraft && state.selectedDraft.docId === realGame.docId) {
        state.selectedDraft.ownedCopies = clone(realGame.ownedCopies);
      }
      $('#copiesModalTitle').textContent = `我拥有的版本（${realGame.ownedCopies.length}）`;
      paint();
      renderAll();
      showToast(`已添加版本「${ed}」`);
    });
  };

  paint();
  $('#copiesOverlay').hidden = false;
}
function closeCopiesModal() { $('#copiesOverlay').hidden = true; }

/* =========================================================================
   LEVEL 0: CONTINUOUS 3D PENTAGON BOOKCASE ROOM (Game Families)
   ========================================================================= */
function wrap180(deg) {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

function nearestWallIdxFromAngle(angleDeg) {
  const norm = (((angleDeg % 360) + 360) % 360);
  return Math.round(norm / 72) % 5;
}

function stopAngleAnim() {
  if (state.animRaf) {
    cancelAnimationFrame(state.animRaf);
    state.animRaf = null;
  }
}

function animateToAngle(targetDeg) {
  state.targetAngle = targetDeg;
  stopAngleAnim();
  const step = () => {
    const diff = state.targetAngle - state.roomAngle;
    if (Math.abs(diff) < 0.08) {
      state.roomAngle = state.targetAngle;
      applyContinuousPentagonLayout();
      state.animRaf = null;
      return;
    }
    state.roomAngle += diff * 0.16;
    applyContinuousPentagonLayout();
    state.animRaf = requestAnimationFrame(step);
  };
  state.animRaf = requestAnimationFrame(step);
}

function rotatePentagon(deltaSteps) {
  const baseSnap = Math.round(state.targetAngle / 72) * 72;
  animateToAngle(baseSnap + deltaSteps * 72);
}

function jumpToWall(idx) {
  const desired = ((idx % 5) + 5) % 5 * 72;
  const delta = wrap180(desired - state.roomAngle);
  animateToAngle(state.roomAngle + delta);
}

function renderPentagonCompass() {
  const cx = 24, cy = 24, r = 19;
  const verts = [];
  for (let i = 0; i < 5; i++) {
    const ang = ((-126 + i * 72) * Math.PI) / 180;
    verts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
  }
  const activeMidAng = ((-90 + state.roomAngle) * Math.PI) / 180;
  const p1 = `${(cx + 16 * Math.cos(activeMidAng - 0.44)).toFixed(1)},${(cy + 16 * Math.sin(activeMidAng - 0.44)).toFixed(1)}`;
  const p2 = `${(cx + 16 * Math.cos(activeMidAng + 0.44)).toFixed(1)},${(cy + 16 * Math.sin(activeMidAng + 0.44)).toFixed(1)}`;

  const edgesHtml = PENTAGON_WALLS.map((w, i) => {
    const v1 = verts[i], v2 = verts[(i + 1) % 5], isAct = i === state.activeWallIdx;
    return `<line class="compass-edge ${isAct ? 'active' : ''}" data-wall-idx="${i}" x1="${v1[0].toFixed(1)}" y1="${v1[1].toFixed(1)}" x2="${v2[0].toFixed(1)}" y2="${v2[1].toFixed(1)}" stroke="${w.color}" stroke-width="${isAct ? 4.5 : 2.6}" stroke-linecap="round"><title>${w.label}</title></line>`;
  }).join('');

  $('#pentagonCompass').innerHTML = `<svg viewBox="0 0 48 48"><polygon points="${cx},${cy} ${p1} ${p2}" fill="rgba(226,188,110,0.25)" />${edgesHtml}<circle cx="${cx}" cy="${cy}" r="3.2" fill="#e2bc6e" stroke="#14100c" stroke-width="1.2" /></svg>`;
  $$('.compass-edge', $('#pentagonCompass')).forEach((el) => el.addEventListener('click', () => jumpToWall(Number(el.dataset.wallIdx))));
}

function applyContinuousPentagonLayout() {
  const stage = $('#pentagonStage');
  const walls = $$('.pentagon-wall', stage);
  const nearest = nearestWallIdxFromAngle(state.roomAngle);
  const wallChanged = nearest !== state.activeWallIdx;
  state.activeWallIdx = nearest;

  const firstWall = walls[0];
  const wallW = firstWall ? firstWall.offsetWidth : 900;
  const radiusX = wallW * 0.78;
  const radiusZ = 340;

  walls.forEach((el) => {
    const idx = Number(el.dataset.wallIdx);
    const theta = wrap180(idx * 72 - state.roomAngle); // continuous degrees in [-180, 180]
    const rad = (theta * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const tx = sin * radiusX;
    const tz = (cos - 1) * radiusZ;
    const rotY = -theta * 0.65;
    const scale = 0.74 + 0.26 * Math.max(0, cos);
    const opacity = Math.max(0, Math.min(1, (cos + 0.36) / 0.72));
    const bright = 0.45 + 0.55 * Math.max(0, cos);
    const zIdx = Math.round(100 + cos * 50);

    el.style.transform = `translate3d(${tx.toFixed(1)}px, 0px, ${tz.toFixed(1)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    el.style.opacity = opacity.toFixed(3);
    el.style.filter = `brightness(${bright.toFixed(3)})`;
    el.style.zIndex = String(zIdx);
    el.style.pointerEvents = opacity > 0.08 ? 'auto' : 'none';

    const isFront = Math.abs(theta) < 24;
    el.dataset.rel = isFront ? '0' : (theta < 0 ? '-1' : '1');
    el.classList.toggle('is-side-wall', !isFront);
  });

  if (wallChanged || !applyContinuousPentagonLayout._hudInit) {
    applyContinuousPentagonLayout._hudInit = true;
    $$('.bucket-pill', $('#shelfBucketBar')).forEach((btn) => {
      const on = Number(btn.dataset.wallIdx) === state.activeWallIdx;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('#prevWallLabel').textContent = PENTAGON_WALLS[(state.activeWallIdx + 4) % 5].short;
    $('#nextWallLabel').textContent = PENTAGON_WALLS[(state.activeWallIdx + 1) % 5].short;
  }
  renderPentagonCompass();
}

function renderPentagonRoom() {
  const filteredGames = getFilteredGames();
  const families = sortFamilies(buildShelfFamilies(filteredGames));
  const byBucket = new Map(PENTAGON_WALLS.map((w) => [w.id, []]));
  for (const fam of families) byBucket.get(fam.bucket).push(fam);

  const curWall = PENTAGON_WALLS[state.activeWallIdx];
  if ((byBucket.get(curWall.id) || []).length === 0 && families.length > 0) {
    const first = PENTAGON_WALLS.findIndex((w) => (byBucket.get(w.id) || []).length > 0);
    if (first >= 0) {
      state.activeWallIdx = first;
      state.roomAngle = first * 72;
      state.targetAngle = first * 72;
    }
  }

  const pillBar = $('#shelfBucketBar');
  pillBar.innerHTML = PENTAGON_WALLS.map((w, idx) => {
    const cnt = (byBucket.get(w.id) || []).length;
    const isAct = idx === state.activeWallIdx;
    return `<button class="bucket-pill ${isAct ? 'active' : ''} ${cnt === 0 ? 'is-empty' : ''}" data-wall-idx="${idx}" style="--pill-color:${w.color}" role="tab" type="button">${w.short} (${cnt})</button>`;
  }).join('');
  $$('.bucket-pill', pillBar).forEach((btn) => btn.addEventListener('click', () => jumpToWall(Number(btn.dataset.wallIdx))));

  const realCnt = families.filter((f) => f.hasRealVisuals).length;
  $('#shelfSummaryText').textContent = `${families.length} 款 · 实拍图鉴 ${realCnt}`;

  $$('.wall-scroll-body', $('#pentagonStage')).forEach((el) => {
    const idx = Number(el.dataset.wallIdx);
    if (!Number.isNaN(idx)) state.wallScrollPos[idx] = el.scrollTop;
  });

  const stage = $('#pentagonStage');
  stage.innerHTML = PENTAGON_WALLS.map((w, idx) => {
    const list = byBucket.get(w.id) || [];
    const tilesHtml = list.length
      ? list.map((fam) => {
          const g = fam.lead;
          const rankHtml = fam.rank ? `<span class="box-rank ${fam.rank <= 100 ? 'top100' : ''}">#${fam.rank}</span>` : '';
          const ratingHtml = fam.rating > 0 ? `<span class="box-rating">${fam.rating.toFixed(1)}</span>` : '';
          const pBadge = shortPlayerBadge(g);
          const leftBottomHtml = pBadge ? `<span class="box-players">${esc(pBadge)}</span>` : '<span></span>';
          const rightBottomHtml = fam.hasRealVisuals ? `<span class="box-micro-tag real">实拍图</span>` : (findUnboxEntry(g) ? `<span class="box-micro-tag">3D</span>` : '');

          return `<div class="box-tile" data-id="${esc(g.docId)}" role="button" tabindex="0" title="${esc(fam.familyName)}">
            <div class="box-cover-frame">
              ${renderCoverImg(g)}
              <div class="hold-progress-ring"></div>
              ${rankHtml}
              ${ratingHtml}
              ${(pBadge || rightBottomHtml) ? `<div class="box-corner-stack">${leftBottomHtml}${rightBottomHtml}</div>` : ''}
            </div>
            <div class="box-caption">
              <div class="box-title">${esc(fam.familyName)}</div>
            </div>
          </div>`;
        }).join('')
      : '<div class="empty-state">本架暂无匹配游戏</div>';

    return `<section class="pentagon-wall" data-wall-idx="${idx}" style="--wall-color:${w.color}">
      <div class="wall-cornice">
        <div class="wall-title-group">
          <div class="wall-badge"><span class="wall-badge-dot"></span><span>${w.label}书架</span></div>
          <span class="wall-face-index">${idx + 1} / 5 面</span>
        </div>
        <div class="wall-meta">${list.length} 款</div>
      </div>
      <div class="wall-scroll-body" data-wall-idx="${idx}"><div class="shelf-row">${tilesHtml}</div></div>
    </section>`;
  }).join('');

  $$('.pentagon-wall', stage).forEach((wallEl) => {
    const idx = Number(wallEl.dataset.wallIdx);
    const scroller = $('.wall-scroll-body', wallEl);
    if (scroller) scroller.scrollTop = state.wallScrollPos[idx] || 0;
  });

  $$('.box-tile', stage).forEach((tile) => bindBoxTileKeyboard(tile));
  applyContinuousPentagonLayout._hudInit = false;
  applyContinuousPentagonLayout();
}

/* ─── Unified Drag-Anywhere Continuous Pan + Short Click + Long-Press Drag Engine ─── */
const gesture = {
  mode: 'idle', // 'idle' | 'pending-box' | 'pending-room' | 'dragging-box' | 'swiping-room'
  pointerId: null,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  lastT: 0,
  startAngle: 0,
  velDegPerMs: 0,
  tileEl: null,
  sideWallIdx: null,
  docId: null,
  holdTimer: null,
  pressAnimTimer: null,
  overDropZone: false,
};

function clearGestureTimers() { clearTimeout(gesture.holdTimer); clearTimeout(gesture.pressAnimTimer); gesture.holdTimer = null; gesture.pressAnimTimer = null; }

function updateDragGhostPosition(x, y) {
  $('#dragGhost').style.transform = `translate3d(${Math.round(x - 63)}px, ${Math.round(y - 63)}px, 0) scale(1.1) rotate(-3.5deg)`;
  const dz = $('#tableDropZone');
  const hot = (y >= dz.getBoundingClientRect().top - 36) || (y >= window.innerHeight * 0.68) || ((y - gesture.startY) > 90);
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
  $('#dragGhost').innerHTML = `<div class="drag-ghost-card">${renderCoverImg(g)}<div class="drag-ghost-label">${esc(g.familyName || displayTitle(g))}</div></div>`;
  $('#dragGhost').hidden = false;
  $('#dropZoneTitle').textContent = `松手开盒 · 展开「${g.familyName || displayTitle(g)}」`;
  $('#tableDropZone').hidden = false;
  $('#tableDropZone').classList.remove('is-hot');
  updateDragGhostPosition(gesture.lastX, gesture.lastY);
}

function cleanupBoxDrag() {
  clearGestureTimers();
  if (gesture.tileEl) gesture.tileEl.classList.remove('is-pressing', 'is-lifted');
  document.body.classList.remove('is-dragging-box');
  $('#pentagonRoom').classList.remove('is-panning');
  $('#dragGhost').hidden = true;
  $('#tableDropZone').hidden = true;
  $('#tableDropZone').classList.remove('is-hot');
  gesture.mode = 'idle'; gesture.pointerId = null; gesture.tileEl = null; gesture.sideWallIdx = null; gesture.docId = null; gesture.overDropZone = false;
}

function bindBoxTileKeyboard(tileEl) {
  tileEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.shiftKey) openTabletop(tileEl.dataset.id);
      else openQuickInfo(tileEl.dataset.id);
    }
  });
}

function beginContinuousPan(startX) {
  clearGestureTimers();
  stopAngleAnim();
  if (gesture.tileEl) gesture.tileEl.classList.remove('is-pressing');
  gesture.mode = 'swiping-room';
  gesture.tileEl = null;
  gesture.startX = startX;
  gesture.startAngle = state.roomAngle;
  gesture.velDegPerMs = 0;
  gesture.lastT = performance.now();
  $('#pentagonRoom').classList.add('is-panning');
}

function initGlobalGestureHandlers() {
  const room = $('#pentagonRoom');
  const shelfView = $('#view-shelf');

  // Block native HTML5 image/element dragging inside the room so mouse drags always rotate cleanly
  room.addEventListener('dragstart', (e) => e.preventDefault());

  // Single unified pointerdown on the ENTIRE shelf view:
  // Works from ANY pixel (box cover, gaps between boxes, wood frame, header, side walls, empty background)!
  shelfView.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, a, input, select, .compass-edge, .sold-archive-link')) return;
    clearGestureTimers();
    stopAngleAnim();

    const now = performance.now();
    gesture.pointerId = e.pointerId;
    gesture.startX = e.clientX;
    gesture.startY = e.clientY;
    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
    gesture.lastT = now;
    gesture.startAngle = state.roomAngle;
    gesture.velDegPerMs = 0;
    gesture.sideWallIdx = null;

    const tile = e.target.closest('.box-tile');
    const wall = e.target.closest('.pentagon-wall');
    const isFrontWall = wall && wall.dataset.rel === '0';

    if (tile && isFrontWall) {
      gesture.mode = 'pending-box';
      gesture.tileEl = tile;
      gesture.docId = tile.dataset.id;
      gesture.pressAnimTimer = setTimeout(() => {
        if (gesture.mode === 'pending-box' && gesture.tileEl === tile) tile.classList.add('is-pressing');
      }, 95);
      gesture.holdTimer = setTimeout(() => startBoxLiftDrag(), LONG_PRESS_MS);
    } else {
      gesture.mode = 'pending-room';
      gesture.tileEl = null;
      gesture.docId = null;
      if (wall && !isFrontWall) {
        gesture.sideWallIdx = Number(wall.dataset.wallIdx);
      }
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (gesture.mode === 'idle' || e.pointerId !== gesture.pointerId) return;
    const now = performance.now();
    const dx = e.clientX - gesture.startX;
    const dy = e.clientY - gesture.startY;
    const dt = Math.max(1, now - gesture.lastT);

    if (gesture.mode === 'pending-box' || gesture.mode === 'pending-room') {
      if (Math.hypot(dx, dy) > 6) {
        if (Math.abs(dx) > Math.abs(dy) * 0.85) {
          // Immediately lock pointer capture to room so dragging over/between game boxes never cancels!
          beginContinuousPan(gesture.startX);
          try { room.setPointerCapture(e.pointerId); } catch {}
        } else if (gesture.mode === 'pending-box') {
          clearGestureTimers();
          if (gesture.tileEl) gesture.tileEl.classList.remove('is-pressing');
          gesture.mode = 'idle';
          gesture.pointerId = null;
          gesture.tileEl = null;
          return;
        } else {
          gesture.mode = 'idle';
          gesture.pointerId = null;
          return;
        }
      }
    }

    if (gesture.mode === 'dragging-box') {
      // If user clearly swiped purely sideways before pulling downward, smoothly switch to shelf spin!
      if (!gesture.overDropZone && dy < 32 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 2.2) {
        if (gesture.tileEl) gesture.tileEl.classList.remove('is-pressing', 'is-lifted');
        document.body.classList.remove('is-dragging-box');
        $('#dragGhost').hidden = true;
        $('#tableDropZone').hidden = true;
        beginContinuousPan(e.clientX);
      } else {
        e.preventDefault();
        updateDragGhostPosition(e.clientX, e.clientY);
      }
    } else if (gesture.mode === 'swiping-room') {
      e.preventDefault();
      const roomW = Math.max(360, room.clientWidth || 1000);
      const degPerPx = 72 / (roomW * 0.44);
      const nextAngle = gesture.startAngle - dx * degPerPx;
      const stepDeg = nextAngle - state.roomAngle;
      gesture.velDegPerMs = gesture.velDegPerMs * 0.6 + (stepDeg / dt) * 0.4;
      state.roomAngle = nextAngle;
      state.targetAngle = nextAngle;
      applyContinuousPentagonLayout();
    }

    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
    gesture.lastT = now;
  }, { passive: false });

  window.addEventListener('pointerup', (e) => {
    if (gesture.mode === 'idle' || e.pointerId !== gesture.pointerId) return;
    if (gesture.mode === 'pending-box') {
      const id = gesture.docId;
      cleanupBoxDrag();
      if (id) openQuickInfo(id);
    } else if (gesture.mode === 'pending-room') {
      const sideIdx = gesture.sideWallIdx;
      cleanupBoxDrag();
      if (sideIdx !== null && !Number.isNaN(sideIdx)) {
        jumpToWall(sideIdx);
      }
    } else if (gesture.mode === 'dragging-box') {
      const id = gesture.docId, go = gesture.overDropZone;
      cleanupBoxDrag();
      if (go && id) openTabletop(id);
      else showToast('向下拖入底部绿色桌面区即可开盒');
    } else if (gesture.mode === 'swiping-room') {
      // Smooth velocity inertia settle onto nearest 72° face (can spin past multiple walls!)
      const projected = state.roomAngle + Math.max(-140, Math.min(140, gesture.velDegPerMs * 200));
      const snapTarget = Math.round(projected / 72) * 72;
      cleanupBoxDrag();
      animateToAngle(snapTarget);
    }
  });

  window.addEventListener('pointercancel', () => {
    if (gesture.mode === 'swiping-room') {
      const snapTarget = Math.round(state.roomAngle / 72) * 72;
      cleanupBoxDrag();
      animateToAngle(snapTarget);
    } else if (gesture.mode !== 'idle') {
      cleanupBoxDrag();
    }
  });

  // Trackpad continuous horizontal two-finger wheel spin + gentle auto-settle
  let wheelSettleTimer = null;
  room.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.15 && Math.abs(e.deltaX) > 2) {
      e.preventDefault();
      stopAngleAnim();
      state.roomAngle += e.deltaX * 0.17;
      state.targetAngle = state.roomAngle;
      applyContinuousPentagonLayout();
      clearTimeout(wheelSettleTimer);
      wheelSettleTimer = setTimeout(() => {
        animateToAngle(Math.round(state.roomAngle / 72) * 72);
      }, 150);
    }
  }, { passive: false });

  window.addEventListener('resize', () => {
    if (state.activeView === 'shelf') applyContinuousPentagonLayout();
  });
}

/* ─── Short Click Quick Info Card (Minimal Text, Visual First) ─── */
function openQuickInfo(docId) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  state.quickInfoId = docId;
  const members = getFamilyMembers(g);
  const bs = g.bggStats || {};
  const rating = Number(bs.average || g.bggRating || 0);
  const playersTxt = g.playerRange || (g.minPlayers && g.maxPlayers ? `${g.minPlayers}–${g.maxPlayers}人` : '—');
  const timeTxt = g.playTimeMin ? `${g.playTimeMin}分` : ((g.jishi && g.jishi.ptime) ? g.jishi.ptime : '—');

  const familyBarHtml = members.length > 1
    ? `<div class="quick-family-thumbs">${members.map((m) => `
        <button class="quick-fam-chip" data-open-box="${esc(m.docId)}" type="button">
          ${m.coverUrl ? `<img src="${esc(m.coverUrl)}" alt="">` : ''}
          <div style="text-align:left">
            <div style="font-size:12px;font-weight:600">${esc(displayTitle(m))}</div>
            <div style="font-size:10px;color:var(--gold)">${ROLE_LABELS[m.boxRole || 'base']}</div>
          </div>
        </button>`).join('')}</div>`
    : '';

  $('#quickInfoContent').innerHTML = `
    <div class="quick-hero">
      <div class="quick-cover">${renderCoverImg(g)}</div>
      <div style="min-width:0">
        <div class="quick-head-row">
          <div>
            <h2 class="quick-title" id="quickInfoTitle">${esc(members.length > 1 ? (g.familyName || displayTitle(g)) : displayTitle(g))}</h2>
            ${displayEn(g) ? `<div class="quick-en">${esc(displayEn(g))}${g.year ? ` (${g.year})` : ''}</div>` : ''}
          </div>
          <button id="closeQuickInfoBtn" class="icon-btn" type="button" aria-label="关闭 (Esc)">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </div>
        <div class="quick-stats-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
          <div class="score-box"><div class="score-label">BGG 排名</div><div class="score-val gold">${g.rank ? `#${g.rank}` : '—'}</div></div>
          <div class="score-box"><div class="score-label">BGG 评分</div><div class="score-val ok">${rating > 0 ? rating.toFixed(2) : '—'}</div></div>
          <div class="score-box"><div class="score-label">人数 · 时长</div><div class="score-val" style="font-size:13px">${esc(playersTxt)} · ${esc(timeTxt)}</div></div>
        </div>
      </div>
    </div>
    ${familyBarHtml}
    <div class="quick-footer">
      <div class="pill-row">
        <span class="pill gold">${esc(bucketMeta(g.bucket).label)}</span>
        ${g.location ? `<span class="pill">${esc(g.location)}</span>` : ''}
        ${g.status === 'sold' ? '<span class="pill">已出 · 曾经拥有</span>' : ''}
        ${g.hasRealVisuals ? `<span class="pill ok">含实拍配件图</span>` : ''}
        ${(g.ownedCopies || []).map((cp) => `<span class="pill gold">${esc(cp.editionName)}</span>`).join('')}
      </div>
      <div class="quick-cta-bar">
        <div class="pill-row">
          <button id="quickSoldBtn" class="btn btn-ghost btn-sm" type="button">${g.status === 'sold' ? '恢复拥有' : '标为已出'}</button>
          <button id="quickCopiesBtn" class="btn btn-ghost btn-sm" type="button">＋ 多盒版本</button>
          ${g.bggId ? `<a class="btn btn-ghost btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}" target="_blank" rel="noopener">BGG ↗</a>` : ''}
          <button id="quickShareBtn" class="btn btn-ghost btn-sm" type="button">复制链接</button>
        </div>
        <button id="quickTakeToTableBtn" class="btn btn-gold" type="button">拿下来开盒 · 看版本与配件 →</button>
      </div>
    </div>
  `;

  $('#quickInfoOverlay').hidden = false;
  $('#closeQuickInfoBtn').addEventListener('click', closeQuickInfo);
  $('#quickShareBtn').addEventListener('click', () => copyShareUrl(g));
  $('#quickSoldBtn').addEventListener('click', () => { const isSold = g.status === 'sold'; closeQuickInfo(); toggleGameSold(g.docId, !isSold); });
  $('#quickCopiesBtn').addEventListener('click', () => { openCopiesModal(g); });
  $('#quickTakeToTableBtn').addEventListener('click', () => { closeQuickInfo(); openTabletop(g.docId); });
  $$('[data-open-box]', $('#quickInfoContent')).forEach((b) => {
    b.addEventListener('click', () => { closeQuickInfo(); openTabletop(b.dataset.openBox); });
  });
}
function closeQuickInfo() { state.quickInfoId = null; $('#quickInfoOverlay').hidden = true; }

/* ─── Compact List View (全部总表) ─── */
function renderCollection() {
  const filtered = getFilteredGames().slice().sort((a, b) => (a.rank || 999999) - (b.rank || 999999));
  const visCnt = filtered.filter((g) => g.hasRealVisuals).length;
  $('#collectionStats').innerHTML = `
    <span class="stat-chip">共 <strong>${filtered.length}</strong> 盒</span>
    <span class="stat-chip">含实拍切图 <strong>${visCnt}</strong></span>
  `;
  const listEl = $('#collectionList');
  listEl.innerHTML = filtered.length
    ? filtered.map((g) => {
        const bm = bucketMeta(g.bucket);
        const rating = Number((g.bggStats && g.bggStats.average) || g.bggRating || 0);
        return `<button class="coll-row" data-id="${esc(g.docId)}" type="button">
          ${renderCoverImg(g, 'coll-thumb')}
          <div class="coll-main">
            <div class="coll-title">${esc(displayTitle(g))}</div>
            <div class="coll-sub">${esc([bm.short, ROLE_LABELS[g.boxRole || 'base'], g.hasRealVisuals ? '实拍图' : '', g.location].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="coll-right">
            <span style="color:var(--gold);font-weight:700">${g.rank ? `#${g.rank}` : '—'}</span>
            <span style="color:var(--ok)">${rating > 0 ? `${rating.toFixed(1)} ★` : ''}</span>
          </div>
        </button>`;
      }).join('')
    : '<div class="empty-state">无匹配桌游</div>';
  $$('.coll-row', listEl).forEach((el) => el.addEventListener('click', () => openTabletop(el.dataset.id)));
}

/* =========================================================================
   LEVEL 1 (基础/扩展/版本分列) + LEVEL 2 (配件分行图鉴)
   ========================================================================= */
function glyphSvg(kind) {
  if (kind === 'rulebook') return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
  if (kind === 'board') return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16M3 10h18M3 14h18"/></svg>';
  if (kind === 'deck') return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="4" width="12" height="16" rx="2"/><path d="M16 7h2a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-1"/></svg>';
  if (kind === 'sleeves') return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>';
  if (kind === 'aid') return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4M12 17h.01"/></svg>';
  return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8.5" cy="8.5" r="3.5"/><circle cx="16.5" cy="15.5" r="3.5"/><rect x="13" y="5" width="6" height="6" rx="1"/><polygon points="7 14 11 20 3 20 7 14"/></svg>';
}

function shortQtyBadge(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 9) return s;
  const m = s.match(/(\d+)\s*(张|块|枚|个|套|本|页|副)?/);
  if (m) return `×${m[1]}${m[2] || ''}`;
  return s.slice(0, 8) + '…';
}

function renderVisualThumb(imgUrl, fallbackCoverUrl, kind, badgeText, contain = false) {
  const shortBadge = shortQtyBadge(badgeText);
  if (imgUrl) {
    return `<div class="vis-thumb ${contain ? 'is-contain' : ''}">
      <img src="${esc(imgUrl)}" alt="" loading="lazy" decoding="async">
      ${shortBadge ? `<span class="vis-qty-pill">${esc(shortBadge)}</span>` : ''}
    </div>`;
  }
  return `<div class="vis-thumb">
    <div class="vis-art-fallback">
      ${fallbackCoverUrl ? `<img class="vis-art-bg" src="${esc(fallbackCoverUrl)}" alt="" loading="lazy">` : ''}
      <div class="vis-art-glyph">${glyphSvg(kind)}</div>
    </div>
    ${shortBadge ? `<span class="vis-qty-pill">${esc(shortBadge)}</span>` : ''}
  </div>`;
}

function classifyBomKind(c) {
  const cat = `${c.category || ''}`.toLowerCase();
  const nm = `${c.name || ''}`.toLowerCase();
  if (/规则|手册|rulebook|指南/.test(cat)) return 'rulebook';
  if (/版图|面板|地图|棋盘|板块|board|mat|map|tile/.test(cat)) return 'board';
  if (/卡|牌|deck|card/.test(cat)) return 'deck';
  if (/指示物|木质|骰子|模型|立体|token|dice|mini|方块/.test(cat)) return 'token';
  if (/规则书|手册|rulebook/.test(nm)) return 'rulebook';
  if (/版图|面板|地图|棋盘|板块|board|mat|轨道/.test(nm)) return 'board';
  if (/卡|牌|deck|card/.test(nm)) return 'deck';
  return 'token';
}

function openTabletop(docId, { pushUrl = true, editionId = 'base' } = {}) {
  const g = state.games.find((x) => x.docId === docId);
  if (!g) return;
  if (state.activeView !== 'detail') state.prevListView = state.activeView;
  state.selectedId = docId;
  state.selectedEditionId = editionId;
  state.selectedDraft = clone(g);
  state.selectedDraft.physical = state.selectedDraft.physical || { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' };
  state.selectedDraft.components = state.selectedDraft.components || [];
  state.activeWallIdx = wallIndexForBucket(getFamilyMembers(g)[0].bucket);
  state.roomAngle = state.activeWallIdx * 72;
  state.targetAngle = state.roomAngle;

  setActiveView('detail');
  if (pushUrl) {
    const nextUrl = `/game/${encodeURIComponent(getGameLinkSlug(g))}`;
    if (window.location.pathname + window.location.search !== nextUrl) {
      history.pushState({ gameId: docId }, '', nextUrl);
    }
  }
  renderTabletopPage();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function closeTabletop({ updateUrl = true } = {}) {
  closeZoom();
  closePileModal();
  state.selectedId = null;
  state.selectedDraft = null;
  setActiveView(state.prevListView || 'shelf');
  renderPentagonRoom();
  if (updateUrl && extractGameTokenFromUrl()) history.pushState({}, '', '/');
}

function syncRouteFromUrl() {
  const token = extractGameTokenFromUrl();
  if (!token) { if (state.activeView === 'detail') closeTabletop({ updateUrl: false }); return; }
  const hit = findGameByToken(token);
  if (hit) openTabletop(hit.docId, { pushUrl: false });
  else { showToast(`未找到 ${token}`); closeTabletop({ updateUrl: true }); }
}

async function copyShareUrl(g) {
  const url = getGameShareUrl(g);
  try { await navigator.clipboard.writeText(url); } catch {
    const ta = document.createElement('textarea'); ta.value = url; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  showToast(`已复制链接：${url}`);
}

async function renderTabletopPage() {
  const g = state.selectedDraft;
  if (!g) return;
  const members = getFamilyMembers(g);
  const familyTitle = members.length > 1 ? (g.familyName || displayTitle(g)) : displayTitle(g);
  const bm = bucketMeta(members[0].bucket);
  const bs = g.bggStats || {};
  const rating = Number(bs.average || g.bggRating || 0);
  const playersTxt = g.playerRange || (g.minPlayers && g.maxPlayers ? `${g.minPlayers}–${g.maxPlayers}人` : '');
  const timeTxt = g.playTimeMin ? `${g.playTimeMin}分` : '';
  const unbox = findUnboxEntry(g);

  // Load detail JSON (real sliced images + decks + boards + tokens + cardTableRows)
  const detail = await ensureGameDetail(g);
  if (state.selectedId !== g.docId) return; // navigated away while loading

  // Build Level 1 Box Columns:
  // Every sibling box in this Game Family + any internal expansion boxes of the active game
  const boxColumns = [];
  for (const m of members) {
    const isThis = m.docId === g.docId;
    const baseEd = (isThis && detail && detail.editions && detail.editions.find((e) => e.id === 'base')) || null;
    const vc = m.visualCounts || {};
    const mCards = baseEd ? baseEd.cardsCount : (vc.cards || m.cardTableCount || 0);
    const mBoards = baseEd ? baseEd.boardsCount : (vc.boards || 0);
    const mTokens = baseEd ? baseEd.tokensCount : (vc.tokens || 0);
    boxColumns.push({
      docId: m.docId,
      editionId: 'base',
      role: m.boxRole || 'base',
      name: members.length > 1 ? displayTitle(m) : `${displayTitle(m)} · 基础版`,
      img: m.coverUrl || (m.previewImgs && m.previewImgs[0]) || '',
      active: isThis && state.selectedEditionId === 'base',
      counts: [
        mCards ? `${mCards} 卡` : '',
        mBoards ? `${mBoards} 板` : '',
        mTokens ? `${mTokens} 配件` : ((m.components && m.components.length && !mBoards) ? `${m.components.length} 类配件` : ''),
      ].filter(Boolean),
    });

    // If this member has internal expansions (e.g. 新领袖与奇迹扩 / 海洋世界扩), show them as separate columns right beside it!
    const intExps = (isThis && detail && detail.editions && detail.editions.length > 1)
      ? detail.editions.filter((e) => e.id !== 'base')
      : (m.internalExpansions || []);
    for (const ex of intExps) {
      // Prefer official BGG expansion box art cover first; fallback to expansion deck cover or base cover
      let expImg = ex.coverUrl || '';
      if (!expImg && isThis && detail && detail.decks) {
        const expDeck = detail.decks.find((dk) => dk.edition === ex.id && dk.coverImg);
        if (expDeck) expImg = expDeck.coverImg;
      }
      if (!expImg) expImg = m.coverUrl || '';
      boxColumns.push({
        docId: m.docId,
        editionId: ex.id,
        role: 'expansion',
        name: ex.name,
        img: expImg,
        active: isThis && state.selectedEditionId === ex.id,
        counts: [
          ex.cardsCount ? `${ex.cardsCount} 卡` : '',
          ex.boardsCount ? `${ex.boardsCount} 板` : '',
          ex.tokensCount ? `${ex.tokensCount} 配件` : '',
        ].filter(Boolean),
      });
    }
  }

  // Filter Level 2 components for the active edition ('base' vs 'exp-...')
  const ed = state.selectedEditionId;
  const hasMultipleInternalEditions = detail && detail.editions && detail.editions.length > 1;

  // 1) Rulebooks row items
  const rbs = g.rulebooks || [];

  // 2) Boards row items
  let boardTiles = [];
  if (detail && detail.boards && detail.boards.length) {
    const filteredBoards = hasMultipleInternalEditions
      ? detail.boards.filter((b) => (b.edition || 'base') === ed)
      : detail.boards;
    const useBoards = filteredBoards.length ? filteredBoards : (ed === 'base' ? detail.boards : []);
    boardTiles = useBoards.map((b) => ({
      id: b.id, name: b.name, qty: b.qty > 1 ? `×${b.qty}` : '×1', img: b.img, sub: b.bomName || b.res || '', raw: b,
    }));
  } else {
    const bomBoards = (g.components || []).filter((c) => classifyBomKind(c) === 'board');
    boardTiles = bomBoards.map((c, i) => ({
      id: `bom-b-${i}`, name: c.name, qty: c.qty || '×1', img: '', sub: c.category || '版图', raw: c,
    }));
  }

  // 3) Card Decks row items
  let deckTiles = [];
  if (detail && detail.decks && detail.decks.length) {
    const filteredDecks = hasMultipleInternalEditions
      ? detail.decks.filter((dk) => (dk.edition || 'base') === ed)
      : detail.decks;
    const useDecks = filteredDecks.length ? filteredDecks : (ed === 'base' ? detail.decks : []);
    deckTiles = useDecks.map((dk) => ({
      id: dk.id,
      name: dk.name.replace(/^\[BOM_\d+\]\s*/, ''),
      qty: `×${dk.qty}`,
      img: dk.coverImg || '',
      sub: `${dk.uniqueCount} 种卡面`,
      deckObj: dk,
    }));
  } else if (detail && detail.cardTableRows && detail.cardTableRows.length) {
    // Group cardTableRows by deck name
    const byDk = new Map();
    for (const r of detail.cardTableRows) {
      const dn = r.deck || '全部卡牌';
      if (!byDk.has(dn)) byDk.set(dn, []);
      byDk.get(dn).push(r);
    }
    for (const [dn, rows] of byDk.entries()) {
      const isExp = /扩|expansion|可选牌/i.test(dn);
      if (ed !== 'base' && !isExp) continue;
      if (ed === 'base' && isExp && byDk.size > 1) continue;
      const tot = rows.reduce((s, r) => s + (Number(r.qty) || 1), 0);
      deckTiles.push({
        id: `dk-${dn}`,
        name: dn.replace(/^\[BOM_\d+\]\s*/, ''),
        qty: `×${tot}`,
        img: '',
        sub: `${rows.length} 种`,
        rows,
      });
    }
    if (!deckTiles.length && ed === 'base') {
      const tot = detail.cardTableRows.reduce((s, r) => s + (Number(r.qty) || 1), 0);
      deckTiles.push({ id: 'dk-all', name: '全部卡牌', qty: `×${tot}`, img: '', sub: `${detail.cardTableRows.length} 种`, rows: detail.cardTableRows });
    }
  } else {
    const bomDecks = (g.components || []).filter((c) => classifyBomKind(c) === 'deck');
    deckTiles = bomDecks.map((c, i) => ({
      id: `bom-d-${i}`, name: c.name, qty: c.qty || '牌库', img: '', sub: c.category || '卡牌', raw: c,
    }));
  }

  // 4) Tokens & Pieces row items
  let tokenTiles = [];
  if (detail && detail.tokens && detail.tokens.length) {
    const filteredTokens = hasMultipleInternalEditions
      ? detail.tokens.filter((t) => (t.edition || 'base') === ed)
      : detail.tokens;
    const useTokens = filteredTokens.length ? filteredTokens : (ed === 'base' ? detail.tokens : []);
    tokenTiles = useTokens.map((t) => ({
      id: t.id, name: t.name, qty: t.qty > 1 ? `×${t.qty}` : '×1', img: t.img, sub: t.bomName || '', raw: t,
    }));
  } else {
    const bomTokens = (g.components || []).filter((c) => classifyBomKind(c) === 'token');
    tokenTiles = bomTokens.map((c, i) => ({
      id: `bom-t-${i}`, name: c.name, qty: c.qty || '×1', img: '', sub: c.category || '配件', raw: c,
    }));
  }

  const sleeves = (g.physical && g.physical.sleeveSpecs) || [];
  const icons = g.gameplayIcons || [];

  // Build HTML for Level 1 Box Columns
  const boxColsHtml = boxColumns.map((bc, idx) => `
    <button class="box-col-card ${bc.active ? 'active' : ''}" data-col-idx="${idx}" type="button">
      <div class="box-col-img">
        ${bc.img ? `<img src="${esc(bc.img)}" alt="${esc(bc.name)}" loading="lazy">` : `<div class="cover-placeholder">${esc(bc.name)}</div>`}
        <span class="box-role-pill ${bc.role}">${ROLE_LABELS[bc.role] || '版本'}</span>
      </div>
      <div class="box-col-name" title="${esc(bc.name)}">${esc(bc.name)}</div>
      <div class="box-col-counts">
        ${bc.counts.map((c, i) => `<span class="micro-cnt ${i === 0 ? 'gold' : ''}">${esc(c)}</span>`).join('')}
      </div>
    </button>`).join('');

  // Build HTML for Level 2 Component Rows
  const rowsHtml = [];

  // Row A: Card Decks Row (most prominent!)
  if (deckTiles.length) {
    const totalCardsSum = deckTiles.reduce((s, d) => {
      const m = String(d.qty || '').match(/\d+/);
      return s + (m ? parseInt(m[0], 10) : 0);
    }, 0);
    rowsHtml.push(`
      <section class="comp-row-band">
        <div class="comp-row-head">
          <div class="comp-row-title">
            <span>卡牌牌库</span>
            <span class="comp-row-count">${deckTiles.length} 组${totalCardsSum ? ` · ${totalCardsSum} 张` : ''}</span>
          </div>
          <button class="btn btn-gold btn-sm" data-open-gallery="all-cards" type="button">查看全部单卡图鉴 →</button>
        </div>
        <div class="comp-strip">
          ${deckTiles.slice(0, 24).map((dk, i) => `
            <button class="vis-tile is-deck" data-open-deck="${i}" type="button" title="${esc(dk.name)}">
              ${renderVisualThumb(dk.img, g.coverUrl, 'deck', dk.qty, false)}
              <div class="vis-label">
                <div class="vis-name">${esc(dk.name)}</div>
                <div class="vis-sub">${esc(dk.sub)}</div>
              </div>
            </button>`).join('')}
        </div>
      </section>`);
  }

  // Row B: Boards & Player Mats Row
  if (boardTiles.length) {
    rowsHtml.push(`
      <section class="comp-row-band">
        <div class="comp-row-head">
          <div class="comp-row-title">
            <span>版图与面板</span>
            <span class="comp-row-count">${boardTiles.length} 项</span>
          </div>
          <button class="btn btn-ghost btn-sm" data-open-gallery="boards" type="button">全部版图 (${boardTiles.length}) →</button>
        </div>
        <div class="comp-strip">
          ${boardTiles.slice(0, 20).map((b, i) => `
            <button class="vis-tile is-board" data-open-board="${i}" type="button" title="${esc(b.name)}">
              ${renderVisualThumb(b.img, g.coverUrl, 'board', b.qty, Boolean(b.img))}
              <div class="vis-label">
                <div class="vis-name">${esc(b.name)}</div>
                <div class="vis-sub">${esc(b.sub)}</div>
              </div>
            </button>`).join('')}
        </div>
      </section>`);
  }

  // Row C: Tokens / Cubes / Miniatures Row
  if (tokenTiles.length) {
    rowsHtml.push(`
      <section class="comp-row-band">
        <div class="comp-row-head">
          <div class="comp-row-title">
            <span>指示物与立体配件</span>
            <span class="comp-row-count">${tokenTiles.length} 项</span>
          </div>
          <button class="btn btn-ghost btn-sm" data-open-gallery="tokens" type="button">全部指示物 (${tokenTiles.length}) →</button>
        </div>
        <div class="comp-strip">
          ${tokenTiles.slice(0, 24).map((t, i) => `
            <button class="vis-tile is-token" data-open-token="${i}" type="button" title="${esc(t.name)}">
              ${renderVisualThumb(t.img, g.coverUrl, 'token', t.qty, Boolean(t.img))}
              <div class="vis-label">
                <div class="vis-name">${esc(t.name)}</div>
                <div class="vis-sub">${esc(t.sub)}</div>
              </div>
            </button>`).join('')}
        </div>
      </section>`);
  }

  // Row D: Rulebooks & Sleeves/Icons Row (compact visual strip)
  const auxTilesHtml = [];
  if (rbs.length) {
    rbs.forEach((r, i) => {
      auxTilesHtml.push(`
        <a class="vis-tile is-rulebook" href="${esc(r.driveUrl || g.gdriveFolderUrl || '#')}" target="_blank" rel="noopener" title="${esc(r.name)}">
          <div class="vis-thumb">
            <div class="vis-art-fallback">
              ${g.coverUrl ? `<img class="vis-art-bg" src="${esc(g.coverUrl)}" alt="" loading="lazy">` : ''}
              <div class="vis-art-glyph">${glyphSvg('rulebook')}</div>
            </div>
            ${r.pages ? `<span class="vis-qty-pill">${r.pages} 页</span>` : ''}
            <span class="vis-pdf-pill">PDF ↗</span>
          </div>
          <div class="vis-label">
            <div class="vis-name">${esc(r.name.replace(/\.pdf$/i, ''))}</div>
            <div class="vis-sub">${esc(formatBytes(r.sizeBytes) || '规则书')}</div>
          </div>
        </a>`);
    });
  } else {
    auxTilesHtml.push(`
      <button class="vis-tile is-rulebook" data-open-gallery="rulebooks" type="button">
        ${renderVisualThumb('', g.coverUrl, 'rulebook', '规则', false)}
        <div class="vis-label"><div class="vis-name">规则书与玩法入口</div><div class="vis-sub">点击打开</div></div>
      </button>`);
  }
  if (icons.length) {
    auxTilesHtml.push(`
      <button class="vis-tile is-token" data-open-gallery="icons" type="button">
        ${renderVisualThumb('', g.coverUrl, 'aid', `${icons.length} 项`, false)}
        <div class="vis-label"><div class="vis-name">图标速查板</div><div class="vis-sub">点击查看</div></div>
      </button>`);
  }
  if (sleeves.length || state.editMode) {
    const totalSl = sleeves.reduce((a, s) => a + (Number(s.count) || 0), 0);
    auxTilesHtml.push(`
      <button class="vis-tile is-token" data-open-gallery="sleeves" type="button">
        ${renderVisualThumb('', g.coverUrl, 'sleeves', totalSl ? `×${totalSl}` : '收纳', false)}
        <div class="vis-label"><div class="vis-name">牌套与收纳</div><div class="vis-sub">${esc(sleeves[0] ? (sleeves[0].sizeMm || '规格') : '个人备注')}</div></div>
      </button>`);
  }

  rowsHtml.push(`
    <section class="comp-row-band">
      <div class="comp-row-head">
        <div class="comp-row-title">
          <span>规则书 · 图标 · 牌套</span>
          <span class="comp-row-count">${rbs.length ? `${rbs.length} 份 PDF` : '快捷资料'}</span>
        </div>
      </div>
      <div class="comp-strip">${auxTilesHtml.join('')}</div>
    </section>`);

  $('#detailPage').innerHTML = `
    <div class="tabletop-topbar">
      <div class="tabletop-left">
        <button id="backToShelfBtn" class="btn btn-sm" type="button">← ${bm.short}书架</button>
        <h1 class="tabletop-title">${esc(familyTitle)}</h1>
        <div class="tabletop-micro-stats">
          ${g.rank ? `<span class="stat-badge gold">#${g.rank}</span>` : ''}
          ${rating > 0 ? `<span class="stat-badge ok">★ ${rating.toFixed(1)}</span>` : ''}
          ${playersTxt ? `<span class="stat-badge">${esc(playersTxt)}</span>` : ''}
          ${timeTxt ? `<span class="stat-badge">${esc(timeTxt)}</span>` : ''}
          ${g.status === 'sold' ? '<span class="stat-badge">曾经拥有（已出）</span>' : ''}
        </div>
      </div>
      <div class="tabletop-actions">
        <button id="detailCopiesBtn" class="btn btn-ghost btn-sm" type="button">${(g.ownedCopies && g.ownedCopies.length) ? `版本 (${g.ownedCopies.length})` : '＋ 多盒版本'}</button>
        <button id="detailSoldBtn" class="btn ${g.status === 'sold' ? 'btn-gold' : 'btn-ghost'} btn-sm" type="button">${g.status === 'sold' ? '恢复到书架' : '已出'}</button>
        ${unbox ? `<a class="btn btn-gold btn-sm" href="${esc(unbox.url)}">3D 翻牌展厅 →</a>` : ''}
        ${g.bggId ? `<a class="btn btn-ghost btn-sm" href="https://boardgamegeek.com/boardgame/${g.bggId}" target="_blank" rel="noopener">BGG ↗</a>` : ''}
        ${g.gdriveFolderUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">网盘 ↗</a>` : ''}
        <button id="copyShareBtn" class="btn btn-ghost btn-sm" type="button">分享</button>
        <button id="toggleDetailEditBtn" class="btn btn-ghost btn-sm ${state.editMode ? 'active-toggle' : ''}" type="button">${state.editMode ? '退出编辑' : '编辑'}</button>
      </div>
    </div>

    <div class="tabletop-surface">
      ${(g.ownedCopies && g.ownedCopies.length) ? `<div class="copies-bar" style="margin:0 0 12px"><span style="font-size:11.5px;color:var(--gold)">已收版本：</span>${g.ownedCopies.map((cp) => `<span class="pill gold">${esc(cp.editionName)}${cp.location ? ` · ${esc(cp.location)}` : ''}</span>`).join('')}</div>` : ''}
      <div class="level-heading">
        <div class="level-heading-title">
          <span class="level-step-dot">1</span>
          <span>基础版 · 扩展 · 同系列</span>
        </div>
      </div>
      <div class="boxes-columns" id="boxColumnsStrip">${boxColsHtml}</div>

      <div class="level-heading">
        <div class="level-heading-title">
          <span class="level-step-dot">2</span>
          <span>盒内配件分行图鉴 · 点击任意一项查看全部单卡 / 实物</span>
        </div>
      </div>
      <div class="component-rows-wrap" id="componentRowsWrap">${rowsHtml.join('')}</div>
    </div>
  `;

  // Bind Topbar
  $('#backToShelfBtn').addEventListener('click', () => closeTabletop());
  $('#detailCopiesBtn').addEventListener('click', () => openCopiesModal(g));
  $('#detailSoldBtn').addEventListener('click', () => toggleGameSold(g.docId, g.status !== 'sold'));
  $('#copyShareBtn').addEventListener('click', () => copyShareUrl(g));
  $('#toggleDetailEditBtn').addEventListener('click', () => {
    state.editMode = !state.editMode;
    renderAll();
    if (state.editMode) openSleevesModal(g);
  });

  // Bind Level 1 Box Column switching
  $$('[data-col-idx]', $('#boxColumnsStrip')).forEach((btn) => {
    btn.addEventListener('click', () => {
      const col = boxColumns[Number(btn.dataset.colIdx)];
      if (!col) return;
      if (col.docId !== g.docId) {
        openTabletop(col.docId, { editionId: col.editionId });
      } else {
        state.selectedEditionId = col.editionId;
        renderTabletopPage();
      }
    });
  });

  // Bind Level 2 -> Level 3 Drill-Down Galleries
  const wrap = $('#componentRowsWrap');
  $$('[data-open-deck]', wrap).forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.openDeck);
      openCardsGalleryModal(g, detail, deckTiles, idx);
    });
  });
  $$('[data-open-board]', wrap).forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = boardTiles[Number(btn.dataset.openBoard)];
      if (item && item.img) openZoomLightbox(item.img, item.name, item.qty, item.sub, '');
      else openPieceGalleryModal(g, 'boards', boardTiles);
    });
  });
  $$('[data-open-token]', wrap).forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = tokenTiles[Number(btn.dataset.openToken)];
      if (item && item.img) openZoomLightbox(item.img, item.name, item.qty, item.sub, '');
      else openPieceGalleryModal(g, 'tokens', tokenTiles);
    });
  });
  $$('[data-open-gallery]', wrap).forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.openGallery;
      if (target === 'all-cards') openCardsGalleryModal(g, detail, deckTiles, -1);
      else if (target === 'boards') openPieceGalleryModal(g, 'boards', boardTiles);
      else if (target === 'tokens') openPieceGalleryModal(g, 'tokens', tokenTiles);
      else if (target === 'rulebooks') openRulebooksModal(g);
      else if (target === 'icons') openIconsModal(g);
      else if (target === 'sleeves') openSleevesModal(g);
    });
  });
}

/* =========================================================================
   LEVEL 3: PURE VISUAL DRILL-DOWN GALLERIES (EVERY SINGLE CARD / BOARD / TOKEN)
   ========================================================================= */
function openPileModal(kicker, title, html) {
  $('#pileModalKicker').textContent = kicker;
  $('#pileModalTitle').textContent = title;
  $('#pileModalBody').innerHTML = html;
  $('#pileModalOverlay').hidden = false;
}
function closePileModal() { $('#pileModalOverlay').hidden = true; }

function openZoomLightbox(imgUrl, title, qtyBadge, subtitle, effectText) {
  $('#cardZoomBody').innerHTML = `
    <h3 class="zoom-title">${esc(title)}</h3>
    <div class="pill-row" style="margin-bottom:10px">
      ${qtyBadge ? `<span class="pill gold">数量 ${esc(qtyBadge)}</span>` : ''}
      ${subtitle ? `<span class="pill">${esc(subtitle)}</span>` : ''}
    </div>
    ${imgUrl ? `<div class="zoom-img-wrap"><img src="${esc(imgUrl)}" alt="${esc(title)}"></div>` : ''}
    ${effectText ? `<div class="zoom-effect">${esc(effectText)}</div>` : ''}
  `;
  $('#cardZoomOverlay').hidden = false;
}
function closeZoom() { $('#cardZoomOverlay').hidden = true; }

function openCardsGalleryModal(g, detail, deckTiles, initialDeckIdx) {
  // Normalize all cards across deckTiles into uniform visual card entries
  const normalizedDecks = deckTiles.map((dt) => {
    if (dt.deckObj && dt.deckObj.cards) {
      return {
        id: dt.id,
        name: dt.name,
        cards: dt.deckObj.cards.map((c) => ({
          id: c.id, name: c.name, qty: c.qty || 1, img: c.img || '', deck: dt.name, effect: c.effect || c.kind || '',
        })),
      };
    }
    if (dt.rows) {
      return {
        id: dt.id,
        name: dt.name,
        cards: dt.rows.map((r) => ({
          id: r.id || '', name: r.name || 'Card', qty: Number(r.qty) || 1, img: '', deck: dt.name, effect: r.effect || '',
        })),
      };
    }
    return {
      id: dt.id,
      name: dt.name,
      cards: [{ id: '', name: dt.name, qty: dt.qty || 1, img: '', deck: dt.name, effect: (dt.raw && dt.raw.spec) || '' }],
    };
  });

  const allCards = normalizedDecks.flatMap((d) => d.cards);
  let activeDeckId = (initialDeckIdx >= 0 && normalizedDecks[initialDeckIdx]) ? normalizedDecks[initialDeckIdx].id : 'ALL';
  const totalCopies = allCards.reduce((s, c) => s + (Number(c.qty) || 1), 0);

  openPileModal(
    `${displayTitle(g)} · 第 3 层单卡图鉴`,
    `卡牌全览（${totalCopies} 张 · ${allCards.length} 种卡面）`,
    `
      <div class="gallery-toolbar">
        <input id="cardGallerySearch" type="search" placeholder="搜索卡名 / 编号 / 效果…" autocomplete="off">
        <span id="cardGalleryCount" class="pill gold"></span>
      </div>
      ${normalizedDecks.length > 1 ? `<div class="pill-row" id="deckFilterRow" style="margin-bottom:12px">
        <button class="pill clickable ${activeDeckId === 'ALL' ? 'active' : ''}" data-dk="ALL" type="button">全部 (${allCards.length})</button>
        ${normalizedDecks.map((d) => `<button class="pill clickable ${activeDeckId === d.id ? 'active' : ''}" data-dk="${esc(d.id)}" type="button">${esc(d.name)} (${d.cards.length})</button>`).join('')}
      </div>` : ''}
      <div class="gallery-card-grid" id="cardGalleryGrid"></div>
    `
  );

  const renderGrid = () => {
    const q = ($('#cardGallerySearch').value || '').trim().toLowerCase();
    const list = allCards.filter((c) => {
      if (activeDeckId !== 'ALL') {
        const dkObj = normalizedDecks.find((d) => d.id === activeDeckId);
        if (dkObj && c.deck !== dkObj.name) return false;
      }
      if (!q) return true;
      return `${c.id} ${c.name} ${c.deck} ${c.effect}`.toLowerCase().includes(q);
    });
    const copiesShown = list.reduce((s, c) => s + (Number(c.qty) || 1), 0);
    $('#cardGalleryCount').textContent = `${copiesShown} 张 / ${list.length} 种`;

    const grid = $('#cardGalleryGrid');
    if (!list.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1">没有匹配的卡牌</div>';
      return;
    }

    // Cap initial render at 240 cards for ultra-fast smooth rendering (Frosthaven has 1737!), with 1-click "加载更多"
    let limit = 240;
    const paint = () => {
      const slice = list.slice(0, limit);
      grid.innerHTML = slice.map((c, idx) => `
        <button class="g-item" data-card-idx="${idx}" type="button" title="${esc(c.name)}">
          <div class="g-item-img">
            ${c.img
              ? `<img src="${esc(c.img)}" alt="${esc(c.name)}" loading="lazy" decoding="async">`
              : `<div class="card-text-face">
                  <div class="card-text-face-id">${esc(c.id || 'CARD')}</div>
                  <div class="card-text-face-title">${esc(c.name)}</div>
                  <div class="card-text-face-deck">${esc(c.deck)}</div>
                </div>`}
            <span class="vis-qty-pill">×${esc(c.qty)}</span>
          </div>
          <div class="g-item-cap">
            <div class="g-item-name">${esc(c.name)}</div>
            <div class="g-item-sub">${esc(c.deck)}</div>
          </div>
        </button>`).join('') + (list.length > limit ? `<div style="grid-column:1/-1;text-align:center;padding:12px"><button id="loadMoreCardsBtn" class="btn btn-gold" type="button">继续加载（剩余 ${list.length - limit} 种卡面）</button></div>` : '');

      $$('[data-card-idx]', grid).forEach((btn) => {
        btn.addEventListener('click', () => {
          const c = slice[Number(btn.dataset.cardIdx)];
          if (c) openZoomLightbox(c.img, c.name, `×${c.qty}`, c.deck, c.effect);
        });
      });
      const more = $('#loadMoreCardsBtn', grid);
      if (more) more.addEventListener('click', () => { limit += 240; paint(); });
    };
    paint();
  };

  renderGrid();
  $('#cardGallerySearch').addEventListener('input', renderGrid);
  $$('[data-dk]', $('#pileModalBody')).forEach((btn) => {
    btn.addEventListener('click', () => {
      activeDeckId = btn.dataset.dk;
      $$('[data-dk]', $('#pileModalBody')).forEach((b) => b.classList.toggle('active', b === btn));
      renderGrid();
    });
  });
}

function openPieceGalleryModal(g, kind, items) {
  const isBoard = kind === 'boards';
  const gridCls = isBoard ? 'gallery-board-grid' : 'gallery-token-grid';
  const label = isBoard ? '版图与面板' : '指示物与立体配件';
  openPileModal(
    `${displayTitle(g)} · 第 3 层${label}`,
    `${label}图鉴（${items.length} 项）`,
    `<div class="${gridCls}" id="pieceGalleryGrid">${items.map((it, idx) => `
      <button class="g-item" data-piece-idx="${idx}" type="button">
        <div class="g-item-img ${it.img ? 'is-contain' : ''}">
          ${it.img
            ? `<img src="${esc(it.img)}" alt="${esc(it.name)}" loading="lazy" decoding="async">`
            : `<div class="vis-art-fallback">${g.coverUrl ? `<img class="vis-art-bg" src="${esc(g.coverUrl)}" alt="">` : ''}<div class="vis-art-glyph">${glyphSvg(isBoard ? 'board' : 'token')}</div></div>`}
          <span class="vis-qty-pill">${esc(it.qty)}</span>
        </div>
        <div class="g-item-cap">
          <div class="g-item-name">${esc(it.name)}</div>
          <div class="g-item-sub">${esc(it.sub || label)}</div>
        </div>
      </button>`).join('')}</div>`
  );
  $$('[data-piece-idx]', $('#pieceGalleryGrid')).forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = items[Number(btn.dataset.pieceIdx)];
      if (it) openZoomLightbox(it.img, it.name, it.qty, it.sub, (it.raw && (it.raw.spec || it.raw.note)) || '');
    });
  });
}

function openRulebooksModal(g) {
  const rbs = g.rulebooks || [];
  openPileModal(
    `${displayTitle(g)} · 规则书`,
    '规则书 PDF 直达',
    rbs.length
      ? `<div class="resource-list">${rbs.map((r) => `
          <div class="list-card">
            <div><div class="list-card-title">${esc(r.name)}</div><div class="list-card-sub">${[r.pages ? `${r.pages} 页` : '', formatBytes(r.sizeBytes)].filter(Boolean).join(' · ')}</div></div>
            ${r.driveUrl ? `<a class="btn btn-gold btn-sm" href="${esc(r.driveUrl)}" target="_blank" rel="noopener">打开 PDF ↗</a>` : ''}
          </div>`).join('')}</div>`
      : `<div class="pill-row">
          ${g.gdriveFolderUrl ? `<a class="btn btn-gold" href="${esc(g.gdriveFolderUrl)}" target="_blank" rel="noopener">Google Drive 资料库 ↗</a>` : ''}
          ${g.bggId ? `<a class="btn" href="https://boardgamegeek.com/boardgame/${g.bggId}/files" target="_blank" rel="noopener">BGG Files 规则书区 ↗</a>` : ''}
        </div>`
  );
}

function openIconsModal(g) {
  const icons = g.gameplayIcons || [];
  openPileModal(
    `${displayTitle(g)} · 图标速查`,
    `核心图标（${icons.length} 项）`,
    `<div class="icon-guide-grid">${icons.map((ic) => `
      <div class="icon-guide-card">
        <div>${ic.symbol && ic.symbol !== ic.name ? `<span class="icon-sym">${esc(ic.symbol)}</span>` : ''}<span class="icon-name">${esc(ic.name || ic.symbol || '')}</span></div>
        <div class="icon-meaning">${esc(ic.meaning || '')}</div>
      </div>`).join('')}</div>`
  );
}

function openSleevesModal(g) {
  const phy = g.physical || {};
  const sleeves = phy.sleeveSpecs || [];
  const sleevesHtml = sleeves.length
    ? `<div class="pill-row" style="margin-bottom:14px">${sleeves.map((s) => `<span class="pill gold">${esc(s.deck || '卡牌')} · ${esc(s.sizeMm || '待测')}${s.count ? ` ×${s.count}` : ''}</span>`).join('')}</div>`
    : '';
  const editHtml = state.editMode
    ? `<div class="form-grid" id="personalEditForm">
        <label class="field"><span>中文名</span><input data-f="zhName" value="${esc(g.zhName || g.name || '')}"></label>
        <label class="field"><span>英文原名</span><input data-f="enName" value="${esc(g.enName || '')}"></label>
        <label class="field"><span>所属书架</span><select data-f="bucket">${PENTAGON_WALLS.map((w) => `<option value="${w.id}" ${normalizeBucket(g.bucket) === w.id ? 'selected' : ''}>${w.label}</option>`).join('')}</select></label>
        <label class="field"><span>存放位置</span><input data-f="location" value="${esc(g.location || '')}"></label>
        <div class="span-2 check-row">
          <label class="check-item"><input type="checkbox" data-c="sleeves" ${g.sleeves ? 'checked' : ''}> 已套牌套</label>
          <label class="check-item"><input type="checkbox" data-c="organizer" ${g.organizer ? 'checked' : ''}> 有收纳</label>
          <label class="check-item"><input type="checkbox" data-c="upgrades" ${g.upgrades ? 'checked' : ''}> 有升级</label>
        </div>
        <label class="field span-2"><span>备注</span><textarea data-f="notes" rows="2">${esc(g.notes || '')}</textarea></label>
        <div class="span-2 form-actions">
          <button id="deleteGameBtn" class="btn btn-danger btn-sm" type="button">移除</button>
          <button id="saveGameBtn" class="btn btn-primary" type="button">保存</button>
        </div>
      </div>`
    : `<div class="pill-row" style="margin-bottom:12px">
        <span class="pill gold">${esc(STATUS_LABELS[g.status] || '已收藏')}</span>
        ${g.location ? `<span class="pill">${esc(g.location)}</span>` : ''}
        ${g.sleeves ? '<span class="pill ok">✓ 已套牌套</span>' : ''}
        ${g.organizer ? '<span class="pill ok">✓ 有收纳</span>' : ''}
      </div>
      <button id="enterEditFromModalBtn" class="btn btn-sm" type="button">编辑收藏与备注</button>`;

  openPileModal(`${displayTitle(g)} · 牌套与收纳`, '牌套规格与个人收纳', `${sleevesHtml}${editHtml}`);

  if (state.editMode) {
    const form = $('#personalEditForm');
    $$('[data-f]', form).forEach((el) => el.addEventListener('input', () => { g[el.dataset.f] = el.value; if (el.dataset.f === 'zhName' && el.value.trim()) g.name = el.value.trim(); }));
    $$('[data-c]', form).forEach((el) => el.addEventListener('change', () => { g[el.dataset.c] = el.checked; }));
    $('#saveGameBtn').addEventListener('click', () => {
      g.bucket = normalizeBucket(g.bucket);
      g.updatedAt = new Date().toISOString();
      saveOverride(g.docId, g);
      const idx = state.games.findIndex((x) => x.docId === g.docId);
      if (idx >= 0) state.games[idx] = clone(g);
      renderLocationOptions(); renderAll(); closePileModal(); showToast('已保存');
    });
    $('#deleteGameBtn').addEventListener('click', () => {
      if (!confirm(`确定移除「${displayTitle(g)}」？`)) return;
      markDeleted(g.docId);
      state.games = state.games.filter((x) => x.docId !== g.docId);
      closeTabletop(); renderAll(); showToast('已移除');
    });
  } else {
    const btn = $('#enterEditFromModalBtn');
    if (btn) btn.addEventListener('click', () => { state.editMode = true; renderAll(); openSleevesModal(g); });
  }
}

/* =========================================================================
   GLOBAL MODIFICATION TICKETS (修改工单系统 — 任意页面随时记录意见)
   ========================================================================= */
const ticketUi = {
  activeTab: 'new',       // 'new' | 'list'
  selectedCat: '封面/图片错误',
  filterStatus: 'open',   // 'open' | 'done' | 'all'
  pendingCtx: null,
};

function loadTickets() {
  try {
    const arr = JSON.parse(localStorage.getItem(LOCAL_TICKETS_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveTickets(arr) {
  localStorage.setItem(LOCAL_TICKETS_KEY, JSON.stringify(arr));
  updateTicketBadges();
}

function updateTicketBadges() {
  const all = loadTickets();
  const openCnt = all.filter((t) => t.status !== 'done').length;
  const setB = (el) => {
    if (!el) return;
    el.textContent = String(openCnt);
    el.hidden = openCnt === 0;
  };
  setB($('#ticketsTopBadge'));
  setB($('#ticketFabBadge'));
  const totEl = $('#ticketListTotal');
  if (totEl) totEl.textContent = String(all.length);
}

function captureCurrentPageContext() {
  const path = window.location.pathname + window.location.search;
  let docId = '';
  let gameTitle = '';
  let bggId = null;
  let detailCtx = '';

  if (state.quickInfoId && !$('#quickInfoOverlay').hidden) {
    const g = state.games.find((x) => x.docId === state.quickInfoId);
    if (g) {
      docId = g.docId;
      gameTitle = displayTitle(g);
      bggId = g.bggId || null;
      detailCtx = '快览信息卡';
    }
  } else if (state.activeView === 'detail' && state.selectedDraft) {
    const g = state.selectedDraft;
    docId = g.docId;
    gameTitle = displayTitle(g);
    bggId = g.bggId || null;
    const edLabel = state.selectedEditionId === 'base'
      ? '基础版'
      : (((g.internalExpansions || []).find((e) => e.id === state.selectedEditionId) || {}).name || state.selectedEditionId);
    detailCtx = `盒装视图 · ${edLabel}`;
    if (!$('#pileModalOverlay').hidden) {
      detailCtx += ` · ${$('#pileModalTitle').textContent || '配件图鉴'}`;
    }
  } else if (state.activeView === 'collection') {
    detailCtx = '全部总表';
  } else {
    const wall = PENTAGON_WALLS[state.activeWallIdx] || PENTAGON_WALLS[0];
    detailCtx = `五边形书架 · ${wall.label}`;
  }

  const label = gameTitle
    ? `${gameTitle}${bggId ? ` (BGG #${bggId})` : ''} · ${detailCtx}`
    : `${detailCtx} (${path || '/'})`;

  return { path: path || '/', docId, gameTitle, bggId, detailCtx, label };
}

function setTicketTab(tab) {
  ticketUi.activeTab = tab;
  $$('.ticket-tab', $('#ticketOverlay')).forEach((b) => b.classList.toggle('active', b.dataset.ticketTab === tab));
  $('#ticketTabNew').hidden = tab !== 'new';
  $('#ticketTabList').hidden = tab !== 'list';
  if (tab === 'list') renderTicketList();
}

function openTicketDrawer(initialTab = 'new') {
  ticketUi.pendingCtx = captureCurrentPageContext();
  $('#ticketCtxText').textContent = ticketUi.pendingCtx.label;
  updateTicketBadges();
  setTicketTab(initialTab);
  $('#ticketOverlay').hidden = false;
  if (initialTab === 'new') {
    setTimeout(() => { const ta = $('#ticketNoteInput'); if (ta) ta.focus(); }, 40);
  }
}

function closeTicketDrawer() {
  $('#ticketOverlay').hidden = true;
}

function renderTicketList() {
  const all = loadTickets();
  const list = all.filter((t) => {
    if (ticketUi.filterStatus === 'open') return t.status !== 'done';
    if (ticketUi.filterStatus === 'done') return t.status === 'done';
    return true;
  });
  const wrap = $('#ticketItemsList');
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-state">${ticketUi.filterStatus === 'open' ? '当前没有待处理的修改工单' : '暂无工单记录'}</div>`;
    return;
  }
  wrap.innerHTML = list.map((t) => {
    const isDone = t.status === 'done';
    const dt = (t.createdAt || '').replace('T', ' ').slice(0, 16);
    return `<div class="ticket-item ${isDone ? 'is-done' : ''}" data-tid="${esc(t.id)}">
      <div class="ticket-item-top">
        <div class="pill-row">
          <span class="pill ${t.priority === 'p0' ? 'gold' : ''}">${t.priority === 'p0' ? 'P0 优先' : '普通'}</span>
          <span class="pill">${esc(t.category || '其他')}</span>
          <span class="pill ${isDone ? 'ok' : ''}">${isDone ? '✓ 已完成' : '待修改'}</span>
        </div>
        <div class="pill-row">
          <button class="btn btn-ghost btn-sm" data-toggle-ticket="${esc(t.id)}" type="button">${isDone ? '重开' : '标为已修'}</button>
          <button class="btn btn-danger btn-sm" data-del-ticket="${esc(t.id)}" type="button">删除</button>
        </div>
      </div>
      <div class="ticket-item-note">${esc(t.note)}</div>
      <div class="ticket-item-foot">
        ${t.docId
          ? `<button class="ticket-jump-btn" data-jump-doc="${esc(t.docId)}" type="button">↗ ${esc(t.contextLabel)}</button>`
          : `<span>${esc(t.contextLabel)}</span>`}
        <span>${esc(dt)}</span>
      </div>
    </div>`;
  }).join('');

  $$('[data-toggle-ticket]', wrap).forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.toggleTicket;
    const arr = loadTickets();
    const hit = arr.find((x) => x.id === id);
    if (!hit) return;
    const nextStatus = hit.status === 'done' ? 'open' : 'done';
    hit.status = nextStatus;
    saveTickets(arr);
    renderTicketList();
    try {
      const r = await fetch(`/api/tickets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (r.ok) {
        const d = await r.json();
        if (Array.isArray(d.tickets)) saveTickets(d.tickets);
        setSyncLabel(d.mode);
      }
    } catch {}
  }));
  $$('[data-del-ticket]', wrap).forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.delTicket;
    saveTickets(loadTickets().filter((x) => x.id !== id));
    renderTicketList();
    try {
      const r = await fetch(`/api/tickets/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (r.ok) {
        const d = await r.json();
        if (Array.isArray(d.tickets)) saveTickets(d.tickets);
        setSyncLabel(d.mode);
      }
    } catch {}
    showToast('已删除工单');
  }));
  $$('[data-jump-doc]', wrap).forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.dataset.jumpDoc;
    closeTicketDrawer();
    closeQuickInfo();
    closePileModal();
    openTabletop(id);
  }));
}

function buildTicketsMarkdown(onlyOpen = true) {
  const all = loadTickets();
  const list = onlyOpen ? all.filter((t) => t.status !== 'done') : all;
  if (!list.length) return '';
  const lines = [`# GoSoviet 桌游室修改工单汇总（共 ${list.length} 条）`, ''];
  list.forEach((t, i) => {
    const prio = t.priority === 'p0' ? '[P0]' : '[普通]';
    const ctx = t.contextLabel || t.path || '/';
    lines.push(`${i + 1}. **${prio} [${t.category}]** ${ctx}`);
    lines.push(`   - 意见：${t.note.replace(/\n+/g, ' ')}`);
    if (t.path) lines.push(`   - 页面：\`${t.path}\``);
  });
  return lines.join('\n');
}

function setSyncLabel(mode) {
  const el = $('#ticketSyncStatus');
  if (!el) return;
  el.textContent = mode === 'firestore'
    ? '云端 Firestore 实时同步 · 自动定位当前页面与游戏'
    : '后台自动同步（本地缓存）· 自动定位当前页面与游戏';
}

async function syncTicketsWithBackend() {
  try {
    const local = loadTickets();
    const res = await fetch('/api/tickets/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tickets: local }),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tickets)) {
        saveTickets(data.tickets);
        setSyncLabel(data.mode);
        if (!$('#ticketOverlay').hidden && ticketUi.activeTab === 'list') renderTicketList();
      }
    }
  } catch {}
}

function bindTicketEvents() {
  updateTicketBadges();
  $('#ticketFab').addEventListener('click', () => { openTicketDrawer('new'); syncTicketsWithBackend(); });
  $('#ticketsTopBtn').addEventListener('click', () => {
    const hasOpen = loadTickets().some((t) => t.status !== 'done');
    openTicketDrawer(hasOpen ? 'list' : 'new');
    syncTicketsWithBackend();
  });
  $('#closeTicketBtn').addEventListener('click', closeTicketDrawer);
  $('#ticketOverlay').addEventListener('click', (e) => { if (e.target.id === 'ticketOverlay') closeTicketDrawer(); });
  $$('.ticket-tab', $('#ticketOverlay')).forEach((btn) => btn.addEventListener('click', () => setTicketTab(btn.dataset.ticketTab)));
  $('#ticketSwitchToListBtn').addEventListener('click', () => setTicketTab('list'));

  $$('[data-tcat]', $('#ticketCatPills')).forEach((btn) => btn.addEventListener('click', () => {
    ticketUi.selectedCat = btn.dataset.tcat;
    $$('[data-tcat]', $('#ticketCatPills')).forEach((b) => b.classList.toggle('active', b === btn));
  }));

  $$('[data-tstatus]', $('#ticketFilterPills')).forEach((btn) => btn.addEventListener('click', () => {
    ticketUi.filterStatus = btn.dataset.tstatus;
    $$('[data-tstatus]', $('#ticketFilterPills')).forEach((b) => b.classList.toggle('active', b === btn));
    renderTicketList();
  }));

  $('#ticketNoteInput').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      $('#ticketForm').requestSubmit();
    }
  });

  $('#ticketForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const note = ($('#ticketNoteInput').value || '').trim();
    if (!note) return;
    const prioEl = $('input[name="priority"]:checked', $('#ticketForm'));
    const ctx = ticketUi.pendingCtx || captureCurrentPageContext();
    const item = {
      id: `T-${Date.now().toString(36)}`,
      status: 'open',
      priority: prioEl ? prioEl.value : 'normal',
      category: ticketUi.selectedCat || '其他',
      note,
      path: ctx.path,
      docId: ctx.docId,
      bggId: ctx.bggId,
      contextLabel: ctx.label,
      createdAt: new Date().toISOString(),
    };
    const arr = loadTickets();
    arr.unshift(item);
    saveTickets(arr);
    $('#ticketNoteInput').value = '';
    setTicketTab('list');
    try {
      const r = await fetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
      if (r.ok) {
        const d = await r.json();
        if (Array.isArray(d.tickets)) saveTickets(d.tickets);
        setSyncLabel(d.mode);
        renderTicketList();
        showToast(d.mode === 'firestore' ? '工单已同步到云端后台' : '工单已同步到后台');
        return;
      }
    } catch {}
    showToast('已记录工单（本地暂存）');
  });

  $('#copyTicketsMdBtn').addEventListener('click', async () => {
    const md = buildTicketsMarkdown(true);
    if (!md) { showToast('当前没有待处理的工单'); return; }
    try { await navigator.clipboard.writeText(md); } catch {
      const ta = document.createElement('textarea'); ta.value = md; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    showToast('已复制待修工单 Markdown 汇总，可直接粘贴发送');
  });

  $('#exportTicketsJsonBtn').addEventListener('click', () => {
    const arr = loadTickets();
    const blob = new Blob([JSON.stringify(arr, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gosoviet-tickets-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  $('#importTicketsInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if (!Array.isArray(imported)) throw new Error('格式需为工单数组');
      const existing = loadTickets();
      const byId = new Map(existing.map((x) => [x.id, x]));
      for (const item of imported) if (item && item.id) byId.set(item.id, item);
      saveTickets(Array.from(byId.values()));
      renderTicketList();
      showToast(`已导入并合并 ${imported.length} 条工单`);
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    }
    e.target.value = '';
  });
}

/* ─── Events & Init ─── */
function bindEvents() {
  initGlobalGestureHandlers();
  bindTicketEvents();
  $('#brandHomeLink').addEventListener('click', (e) => { e.preventDefault(); if (state.activeView === 'detail') closeTabletop(); setActiveView('shelf'); renderPentagonRoom(); });
  $$('.tab[data-view]').forEach((btn) => btn.addEventListener('click', () => {
    if (state.activeView === 'detail' && extractGameTokenFromUrl()) history.pushState({}, '', '/');
    closeZoom(); closePileModal(); closeQuickInfo();
    state.selectedId = null; state.selectedDraft = null;
    setActiveView(btn.dataset.view); renderAll();
  }));
  $('#prevWallBtn').addEventListener('click', () => rotatePentagon(-1));
  $('#nextWallBtn').addEventListener('click', () => rotatePentagon(1));
  $('#searchInput').addEventListener('input', (e) => { state.filters.q = e.target.value; renderAll(); });
  const fMap = { '#filterPlayers': 'players', '#filterDiff': 'diff', '#filterRank': 'rank', '#filterLocation': 'location', '#filterData': 'data' };
  for (const [sel, key] of Object.entries(fMap)) $(sel).addEventListener('change', (e) => { state.filters[key] = e.target.value; renderAll(); });
  $('#sortSelect').addEventListener('change', (e) => { state.sortBy = e.target.value; renderAll(); });
  $('#clearFiltersBtn').addEventListener('click', () => {
    state.filters = { q: '', players: '', diff: '', rank: '', location: '', data: '' };
    $('#searchInput').value = ''; Object.keys(fMap).forEach((s) => { $(s).value = ''; }); renderAll();
  });
  $('#editModeBtn').addEventListener('click', () => { state.editMode = !state.editMode; renderAll(); showToast(state.editMode ? '已开启编辑模式' : '已退出编辑'); });
  $('#exportJsonBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.games, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `gosoviet-tablegame-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(url);
  });

  $('#quickInfoOverlay').addEventListener('click', (e) => { if (e.target.id === 'quickInfoOverlay') closeQuickInfo(); });
  $('#pileModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'pileModalOverlay') closePileModal(); });
  $('#closePileModalBtn').addEventListener('click', closePileModal);
  $('#cardZoomOverlay').addEventListener('click', (e) => { if (e.target.id === 'cardZoomOverlay') closeZoom(); });
  $('#closeZoomBtn').addEventListener('click', closeZoom);
  $('#copiesOverlay').addEventListener('click', (e) => { if (e.target.id === 'copiesOverlay') closeCopiesModal(); });
  $('#closeCopiesBtn').addEventListener('click', closeCopiesModal);
  $('#openSoldViewBtn').addEventListener('click', () => { setActiveView('sold'); renderSoldView(); });
  $('#backFromSoldBtn').addEventListener('click', () => { setActiveView('shelf'); renderPentagonRoom(); });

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
      docId, familyId: docId, familyName: name, boxRole: 'base', bggId, name, zhName: name,
      enName: String(fd.get('enName') || '').trim(), year: Number(fd.get('year')) || null,
      bucket: normalizeBucket(String(fd.get('bucket') || 'euro')), difficulty: 'medium', status: 'own',
      location: String(fd.get('location') || '').trim(), notes: '', components: [], gameplayIcons: [], rulebooks: [],
      physical: { boxDimsMm: '', weightGrams: null, sleeveSpecs: [], storageNotes: '', componentSummary: '' },
      updatedAt: new Date().toISOString(),
    };
    saveOverride(docId, rec); state.games.unshift(rec); e.target.reset(); $('#addOverlay').hidden = true;
    renderLocationOptions(); renderAll(); openTabletop(docId); showToast(`已入架「${name}」`);
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (e.key === 'Escape') {
      if (!$('#ticketOverlay').hidden) closeTicketDrawer();
      else if (!$('#copiesOverlay').hidden) closeCopiesModal();
      else if (!$('#cardZoomOverlay').hidden) closeZoom();
      else if (!$('#pileModalOverlay').hidden) closePileModal();
      else if (!$('#quickInfoOverlay').hidden) closeQuickInfo();
      else if (!$('#addOverlay').hidden) $('#addOverlay').hidden = true;
      else if (state.activeView === 'sold') setActiveView('shelf');
      else if (state.activeView === 'detail') closeTabletop();
      return;
    }
    if (!typing && state.activeView === 'shelf' && $('#quickInfoOverlay').hidden && $('#addOverlay').hidden && $('#ticketOverlay').hidden) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); rotatePentagon(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); rotatePentagon(1); }
    }
  });
  window.addEventListener('popstate', () => syncRouteFromUrl());
}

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
      state.unboxByDrive = new Map(); state.unboxByBgg = new Map();
      for (const item of state.unboxGames) {
        if (item.drive_id) state.unboxByDrive.set(item.drive_id, item);
        if (item.bgg_id) state.unboxByBgg.set(Number(item.bgg_id), item);
      }
    }
    state.games = mergeLocalEdits(seed);
    renderLocationOptions();
    renderAll();
    syncRouteFromUrl();

    // Background sync overrides (已出/多盒版本) & work tickets from server/Firestore
    Promise.all([
      fetch('/api/overrides').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      syncTicketsWithBackend(),
    ]).then(([ovData]) => {
      if (ovData && ovData.ok && ovData.overrides && typeof ovData.overrides === 'object') {
        const localOv = loadOverrides();
        const mergedOv = { ...localOv, ...ovData.overrides };
        localStorage.setItem(LOCAL_OVERRIDE_KEY, JSON.stringify(mergedOv));
        if (Array.isArray(ovData.deleted)) {
          localStorage.setItem(LOCAL_DELETED_KEY, JSON.stringify(ovData.deleted));
        }
        state.games = mergeLocalEdits(seed);
        renderLocationOptions();
        renderAll();
      }
    });
  } catch (err) {
    console.error(err);
    $('#pentagonStage').innerHTML = `<div class="empty-state">加载失败：${esc(err.message)}</div>`;
  }
}

init();
