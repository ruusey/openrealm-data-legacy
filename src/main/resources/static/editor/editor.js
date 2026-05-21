const BASE = '/game-data';
const SCALE = 4;

// --- Admin Auth ---
let editorSessionToken = localStorage.getItem('editorToken') || null;

// Auto-restore session if token exists
if (editorSessionToken) {
  document.getElementById('editor-login').style.display = 'none';
  document.getElementById('app').style.display = '';
}

document.getElementById('editor-login-btn').addEventListener('click', async () => {
  const email = document.getElementById('editor-email').value;
  const password = document.getElementById('editor-password').value;
  const errorEl = document.getElementById('editor-login-error');
  errorEl.textContent = '';
  try {
    const res = await fetch('/admin/account/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    if (!res.ok) throw new Error('Login failed');
    const data = await res.json();
    editorSessionToken = data.token || data.data?.token;
    if (!editorSessionToken) throw new Error('No token received');
    localStorage.setItem('editorToken', editorSessionToken);
    document.getElementById('editor-login').style.display = 'none';
    document.getElementById('app').style.display = '';
  } catch (e) {
    errorEl.textContent = e.message;
  }
});

document.getElementById('editor-password').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('editor-login-btn').click();
});

document.getElementById('logoutBtn').addEventListener('click', () => {
  editorSessionToken = null;
  localStorage.removeItem('editorToken');
  document.getElementById('app').style.display = 'none';
  document.getElementById('editor-login').style.display = '';
});

function authHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (editorSessionToken) h['Authorization'] = editorSessionToken;
  return h;
}

// Sprite-sheet list is loaded at runtime from /gamedata/sprites so editors
// can upload new PNGs without a code change. See loadSpriteSheets().
let SPRITE_SHEETS = [];
let SPRITE_SHEET_META = []; // [{name, width, height, sizeBytes, modifiedAt}, ...]

async function loadSpriteSheets() {
  try {
    const res = await fetch(`/gamedata/sprites`, { headers: authHeaders() });
    if (!res.ok) throw new Error(res.statusText);
    SPRITE_SHEET_META = await res.json();
    SPRITE_SHEETS = SPRITE_SHEET_META.map(s => s.name);
  } catch (e) {
    console.warn('Failed to fetch sprite manifest, falling back to empty list', e);
    SPRITE_SHEET_META = [];
    SPRITE_SHEETS = [];
  }
}

let tiles = [];
let terrains = [];
let items = [];
let projGroups = [];
let maps = [];
let images = {};
let selectedTile = null;
let selectedTerrain = null;
let selectedItem = null;
let selectedProjGroup = null;
let selectedMap = null;
let mapBrushTileId = -1;
let mapPainting = false;
// Mirrors mapPainting for the right-mouse-button drag-erase path; flipped
// in the overlay's mousedown handler and cleared on mouseup/mouseleave.
let mapErasing = false;
let pickMode = false;
let dirtyTiles = false;
let dirtyTerrains = false;
let dirtyItems = false;
let dirtyProjGroups = false;
let dirtyMaps = false;
let enemies = [];
let selectedEnemy = null;
let dirtyEnemies = false;
let lootGroups = [];
let lootTables = [];
let selectedLootGroup = null;
let dirtyLootGroups = false;
let dirtyLootTables = false;
let animations = [];
let selectedAnim = null;
let dirtyAnimations = false;
// Class dye masks: per-classId 8x8 grid where each cell is 0=none, 1=accessory, 2=clothing
let classMasks = [];
// Abilities tab — viewer for character-classes + abilities + passives.
let characterClasses = [];
let abilitiesData = [];
let passivesData = [];
let selectedClassMask = null; // the entry being edited (built lazily from animations[] when missing)
let dirtyClassMasks = false;
let dirtyAbilities = false;
let cmCurrentBrush = 1; // active paint brush: 0/1/2
let cmIsDrawing = false;
let cmIsErasing = false;
let portals = [];
let selectedPortal = null;
let dirtyPortals = false;
let lootContainers = [];
let selectedLootContainer = null;
let dirtyLootContainers = false;
let setpieces = [];
let selectedSetPiece = null;
let dirtySetPieces = false;
let spBrushTileId = -1;
let spPainting = false;
let spLayer = '0';
// Brush radius (1 = single tile, up to 10 = 10-tile-radius circular brush).
// Shared shape used by both the static map editor and the setpiece editor.
let mapBrushRadius = 1;
let spBrushRadius = 1;
let realmEvents = [];
let selectedRealmEvent = null;
let dirtyRealmEvents = false;
// Weapon archetypes — gameplay-shape table loaded from weapon-archetypes.json.
// Items reference an archetype by byte id (matches WeaponArchetype enum).
let archetypes = [];
let selectedArchetype = null;
let dirtyArchetypes = false;
let animPickingFrame = null; // {animName, frameIdx} when picking a frame from the sheet
let currentSheet = null; // assigned after loadSpriteSheets() runs
let gridSize = 8;
let gridHeight = 0; // 0 = same as gridSize
function getGridH() { return gridHeight > 0 ? gridHeight : gridSize; }
let activeTab = 'tiles';

// Navigation history stack for back-button support across editors
const navHistory = [];

function pushNav(state) {
  navHistory.push(state);
}

function popNav() {
  if (navHistory.length === 0) return null;
  return navHistory.pop();
}

function restoreNav() {
  const state = popNav();
  if (!state) return false;
  switchTab(state.tab);
  if (state.tab === 'enemies' && state.enemyId != null) {
    const enemy = enemies.find(e => e.enemyId === state.enemyId);
    if (enemy) selectEnemy(enemy);
  } else if (state.tab === 'items' && state.itemId != null) {
    const item = items.find(i => i.itemId === state.itemId);
    if (item) selectItem(item);
  }
  return true;
}

// DOM refs
const sheetSelect = document.getElementById('sheetSelect');
const gridSizeSelect = document.getElementById('gridSize');
const sheetCanvas = document.getElementById('sheetCanvas');
const sheetOverlay = document.getElementById('sheetOverlay');
const sheetInfo = document.getElementById('sheetInfo');
const hoverInfo = document.getElementById('hoverInfo');
const tileList = document.getElementById('tileList');
const tileCount = document.getElementById('tileCount');
const tileSearch = document.getElementById('tileSearch');
const tileDetail = document.getElementById('tileDetail');
const saveBtn = document.getElementById('saveBtn');
const saveStatus = document.getElementById('saveStatus');
const addTileBtn = document.getElementById('addTileBtn');
const pickBtn = document.getElementById('pickBtn');
const applyBtn = document.getElementById('applyBtn');
const deleteTileBtn = document.getElementById('deleteTileBtn');
const goToSheetBtn = document.getElementById('goToSheetBtn');

// Optimistic-concurrency tokens. Filename -> last-known mtime millis.
// The save call sends this back as If-Unmodified-Since-Mtime so the server
// can 409 if someone else saved the same file between our load and our save.
let mtimes = {};

async function loadMtimes() {
  try {
    const res = await fetch(`/gamedata/mtimes`, { headers: authHeaders() });
    if (!res.ok) return;
    mtimes = (await res.json()) || {};
  } catch (e) { /* best-effort */ }
}

// ========== INIT ==========
async function init() {
  // Sprite manifest must load before populateSheetSelect / loadImages so the
  // sheet dropdowns and Image() preloads use the runtime list.
  await loadSpriteSheets();
  if (SPRITE_SHEETS.length > 0) currentSheet = SPRITE_SHEETS[0];
  populateSheetSelect();
  await Promise.all([loadMtimes(), loadTiles(), loadTerrains(), loadItems(), loadProjGroups(), loadMaps(), loadEnemies(), loadLootData(), loadLootContainers(), loadAnimations(), loadClassMasks(), loadPortals(), loadSetPieces(), loadRealmEvents(), loadAbilitiesData(), loadArchetypes(), loadImages()]);
  renderSheet();
  renderTileList();
  renderTerrainList();
  renderItemList();
  renderMapList();
  renderEnemyList();
  renderPgTabList();
  renderPortalList();
  renderSetPieceList();
  renderRealmEventList();
  bindEvents();
  bindSpriteHeightHints();

  // Enhance manual ID inputs with searchable dropdowns
  enhanceWithDropdown('dmgProjGroup', projGroupOptions);
  enhanceWithDropdown('enemyAttackId', projGroupOptions);
  enhanceWithDropdown('dpWallTile', tileOptions);
  enhanceWithDropdown('dpBossEnemy', enemyOptions);
  enhanceWithDropdown('reBossId', enemyOptions);
  enhanceWithDropdown('reSetPieceId', setpieceOptions);
  enhanceWithDropdown('effectId', effectOptions);
  // Dungeon graph nodes are loaded lazily; once available, add the picker.
  ensureDungeonNodes().then(() => {
    enhanceWithDropdown('portalTargetNodeId', dungeonNodeOptions, { stringId: true, inputWidth: '120px' });
  });

  // Tile interaction: free-form string but suggest known values via datalist.
  attachInteractionDatalist();

  // UI Atlas — bind once, then load asynchronously. Failure is non-fatal.
  if (typeof initUiAtlas === 'function') {
    try { initUiAtlas(); } catch (e) { console.warn('UI Atlas init failed:', e); }
  }
  // Realm-event zones: free-form CSV but suggest known values via datalist.
  attachZoneDatalist();
}

function attachInteractionDatalist() {
  const known = ['forge', 'chest', 'shop', 'altar'];
  for (const id of ['detailInteraction', 'quickTileInteraction']) {
    const input = document.getElementById(id);
    if (!input || input._dlAttached) continue;
    input._dlAttached = true;
    const dl = document.createElement('datalist');
    dl.id = id + '_dl';
    for (const v of known) dl.appendChild(new Option(v, v));
    input.setAttribute('list', dl.id);
    input.parentElement.appendChild(dl);
  }
}

function attachZoneDatalist() {
  const input = document.getElementById('reZones');
  if (!input || input._dlAttached) return;
  input._dlAttached = true;
  const dl = document.createElement('datalist');
  dl.id = 'reZones_dl';
  // Datalist suggestions are per-token; the input is comma-separated so the
  // datalist still gives reasonable autocomplete on the trailing token.
  for (const z of knownZones()) dl.appendChild(new Option(z, z));
  input.setAttribute('list', dl.id);
  input.parentElement.appendChild(dl);
}

// IDs of every <select> in the editor that shows the sprite-sheet list.
const SHEET_SELECT_IDS = ['sheetSelect', 'detailSprite', 'itemSprite', 'pgSprite',
  'enemySprite', 'pgDetailSprite', 'portalSprite', 'animSpriteKey', 'lcSprite'];

function populateSheetSelect() {
  // Idempotent rebuild so we can call this after an upload/delete.
  for (const id of SHEET_SELECT_IDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    const prev = el.value;
    el.innerHTML = '';
    SPRITE_SHEETS.forEach(name => el.appendChild(new Option(name, name)));
    if (SPRITE_SHEETS.includes(prev)) el.value = prev;
  }
}

async function loadTiles() {
  tiles = await (await fetch(`${BASE}/tiles.json`)).json();
  tiles.sort((a, b) => a.tileId - b.tileId);
  tileCount.textContent = tiles.length;
}

async function loadTerrains() {
  terrains = await (await fetch(`${BASE}/terrains.json`)).json();
  terrains.sort((a, b) => a.terrainId - b.terrainId);
  document.getElementById('terrainCount').textContent = terrains.length;
}

async function loadItems() {
  items = await (await fetch(`${BASE}/game-items.json`)).json();
  items.sort((a, b) => a.itemId - b.itemId);
  document.getElementById('itemCount').textContent = items.length;
}

async function loadProjGroups() {
  projGroups = await (await fetch(`${BASE}/projectile-groups.json`)).json();
  projGroups.sort((a, b) => a.projectileGroupId - b.projectileGroupId);
}

async function loadMaps() {
  maps = await (await fetch(`${BASE}/maps.json`)).json();
  maps.sort((a, b) => a.mapId - b.mapId);
  document.getElementById('mapCount').textContent = maps.length;
}

async function loadEnemies() {
    enemies = await (await fetch(`${BASE}/enemies.json`)).json();
    enemies.sort((a, b) => a.enemyId - b.enemyId);
    document.getElementById('enemyCount').textContent = enemies.length;
}

async function loadAnimations() {
    animations = await (await fetch(`${BASE}/animations.json`)).json();
    animations.sort((a, b) => a.objectId - b.objectId);
    document.getElementById('animCount').textContent = animations.length;
}

async function loadClassMasks() {
    try {
        const res = await fetch(`${BASE}/character-class-masks.json`);
        classMasks = res.ok ? await res.json() : [];
    } catch (e) {
        classMasks = [];
    }
    if (!Array.isArray(classMasks)) classMasks = [];
    classMasks.sort((a, b) => (a.classId ?? 0) - (b.classId ?? 0));
}

async function loadAbilitiesData() {
    try {
        characterClasses = await (await fetch(`${BASE}/character-classes.json`)).json();
        abilitiesData    = await (await fetch(`${BASE}/abilities.json`)).json();
        passivesData     = await (await fetch(`${BASE}/passives.json`)).json();
    } catch (e) {
        characterClasses = []; abilitiesData = []; passivesData = [];
    }
    if (!Array.isArray(characterClasses)) characterClasses = [];
    if (!Array.isArray(abilitiesData))    abilitiesData = [];
    if (!Array.isArray(passivesData))     passivesData = [];
    characterClasses.sort((a, b) => (a.classId ?? 0) - (b.classId ?? 0));
}

async function loadLootData() {
    lootGroups = await (await fetch(`${BASE}/loot-groups.json`)).json();
    lootGroups.sort((a, b) => a.lootGroupId - b.lootGroupId);
    lootTables = await (await fetch(`${BASE}/loot-tables.json`)).json();
    lootTables.sort((a, b) => a.enemyId - b.enemyId);
    document.getElementById('lgCount').textContent = lootGroups.length;
    document.getElementById('ltCount').textContent = lootTables.length;
}

function getProjGroupById(id) { return projGroups.find(g => g.projectileGroupId === id); }

async function loadImages() {
  await Promise.all(SPRITE_SHEETS.map(name => new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { images[name] = img; resolve(); };
    img.onerror = resolve;
    img.src = `${BASE}/${name}`;
  })));
}

function getTileById(id) { return tiles.find(t => t.tileId === id); }

// ========== SHEET RENDERING ==========
function renderSheet() {
  const img = images[currentSheet];
  if (!img) { sheetInfo.textContent = '(not loaded)'; return; }
  const w = img.width * SCALE, h = img.height * SCALE;
  sheetCanvas.width = w; sheetCanvas.height = h;
  sheetOverlay.width = w; sheetOverlay.height = h;

  const ctx = sheetCanvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, w, h);
  drawOverlay();

  const gh = getGridH();
  const cols = Math.floor(img.width / gridSize), rows = Math.floor(img.height / gh);
  const sizeLabel = gridSize === gh ? `${gridSize}px` : `${gridSize}x${gh}px`;
  let info = `(${img.width}x${img.height}px, ${cols}x${rows} cells @ ${sizeLabel})`;
  if (pickMode && animPickingFrame) {
    info += ' — Click a cell to assign frame';
  }
  sheetInfo.textContent = info;
}

function drawOverlay() {
  const img = images[currentSheet];
  if (!img) return;
  const w = img.width * SCALE, h = img.height * SCALE;
  const ctx = sheetOverlay.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const gsW = gridSize * SCALE, gsH = getGridH() * SCALE;
  ctx.strokeStyle = 'rgba(255,255,255,0.15)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += gsW) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y <= h; y += gsH) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

  // Highlight assigned tiles on this sheet
  const ss = gridSize, sh = getGridH();
  tiles.forEach(t => {
    if (t.spriteKey !== currentSheet) return;
    const px = t.col * ss * SCALE, py = t.row * sh * SCALE, szW = ss * SCALE, szH = sh * SCALE;
    const isSel = selectedTile && selectedTile.tileId === t.tileId;
    if (isSel) {
      ctx.strokeStyle = '#e94560'; ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, szW - 2, szH - 2);
      ctx.fillStyle = 'rgba(233,69,96,0.3)';
      ctx.fillRect(px, py, szW, szH);
    } else {
      ctx.fillStyle = 'rgba(100,200,255,0.15)';
      ctx.fillRect(px, py, szW, szH);
    }
  });
}

// ========== TILE PREVIEW ==========
function drawTilePreview(canvas, tile) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const img = images[tile.spriteKey];
  if (!img) return;
  // Historical default is 8 for tiles missing spriteSize. Falling back to
  // the editor's current Grid W would scale every legacy tile incorrectly
  // when the user temporarily switches Grid W to 16 to pick a larger sprite.
  const ss = (tile.spriteSize && tile.spriteSize > 0) ? tile.spriteSize : 8;
  const sh = (tile.spriteHeight && tile.spriteHeight > 0) ? tile.spriteHeight : ss;
  ctx.drawImage(img, tile.col * ss, tile.row * sh, ss, sh, 0, 0, canvas.width, canvas.height);
}

// ========== TILE LIST ==========
function renderTileList(filter = '') {
  tileList.innerHTML = '';
  const lower = filter.toLowerCase();
  tiles.forEach(t => {
    if (lower && !t.name.toLowerCase().includes(lower) && !String(t.tileId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedTile && selectedTile.tileId === t.tileId ? ' selected' : '');

    const cvs = document.createElement('canvas'); cvs.width = 32; cvs.height = 32;
    drawTilePreview(cvs, t);

    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = t.tileId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = t.name;
    const flags = document.createElement('span'); flags.className = 'tile-flags';
    if (t.data && t.data.hasCollision) flags.innerHTML += '<span class="flag flag-c">C</span>';
    if (t.data && t.data.slows) flags.innerHTML += '<span class="flag flag-s">S</span>';
    if (t.data && t.data.damaging) flags.innerHTML += '<span class="flag flag-d">D</span>';
    if (t.data && t.data.isWall) flags.innerHTML += '<span class="flag flag-w">W</span>';

    row.append(cvs, id, name, flags);
    row.addEventListener('click', () => selectTile(t));
    tileList.appendChild(row);
  });
}

function selectTile(tile) {
  selectedTile = tile;
  pickMode = false;
  pickBtn.classList.remove('active');
  pickBtn.textContent = 'Pick from Sheet';
  renderTileList(tileSearch.value);
  showDetail(tile);
  // Don't force-switch sheet - just update overlay to show selection if on same sheet
  drawOverlay();
}

function showDetail(tile) {
  tileDetail.style.display = 'block';
  document.getElementById('detailTitle').textContent = `Tile: ${tile.name} (ID ${tile.tileId})`;
  document.getElementById('detailId').value = tile.tileId;
  document.getElementById('detailName').value = tile.name;
  document.getElementById('detailSprite').value = tile.spriteKey;
  document.getElementById('detailRow').value = tile.row;
  document.getElementById('detailCol').value = tile.col;
  document.getElementById('detailSpriteSize').value = tile.spriteSize || 8;
  document.getElementById('detailSpriteHeight').value = tile.spriteHeight || 0;
  refreshSpriteHeightHint('detailSpriteSize', 'detailSpriteHeight');
  document.getElementById('detailSize').value = tile.size || 32;
  document.getElementById('detailCollision').checked = !!(tile.data && tile.data.hasCollision);
  document.getElementById('detailSlows').checked = !!(tile.data && tile.data.slows);
  document.getElementById('detailDamaging').checked = !!(tile.data && tile.data.damaging);
  document.getElementById('detailIsWall').checked = !!(tile.data && tile.data.isWall);
  if (document.getElementById('detailInteraction')) {
    document.getElementById('detailInteraction').value = tile.interactionType || '';
  }
  updatePreview();
}

function updatePreview() {
  if (!selectedTile) return;
  const cvs = document.getElementById('previewCanvas');
  const spriteKey = document.getElementById('detailSprite').value;
  const row = parseInt(document.getElementById('detailRow').value) || 0;
  const col = parseInt(document.getElementById('detailCol').value) || 0;
  const ss = parseInt(document.getElementById('detailSpriteSize').value) || 8;
  const shRaw = parseInt(document.getElementById('detailSpriteHeight').value) || 0;
  drawTilePreview(cvs, { spriteKey, row, col, spriteSize: ss, spriteHeight: shRaw });
  const sizeLbl = (shRaw && shRaw !== ss) ? `${ss}x${shRaw}px` : `${ss}px`;
  document.getElementById('previewLabel').textContent = `[${spriteKey} @ r${row} c${col} ${sizeLbl}]`;
}

function applyDetail() {
  if (!selectedTile) return;
  const tile = getTileById(selectedTile.tileId);
  if (!tile) return;
  tile.name = document.getElementById('detailName').value;
  tile.spriteKey = document.getElementById('detailSprite').value;
  tile.row = parseInt(document.getElementById('detailRow').value) || 0;
  tile.col = parseInt(document.getElementById('detailCol').value) || 0;
  tile.spriteSize = parseInt(document.getElementById('detailSpriteSize').value) || 8;
  tile.spriteHeight = parseInt(document.getElementById('detailSpriteHeight').value) || 0;
  tile.size = parseInt(document.getElementById('detailSize').value) || 32;
  if (!tile.data) tile.data = {};
  tile.data.hasCollision = document.getElementById('detailCollision').checked ? 1 : 0;
  tile.data.slows = document.getElementById('detailSlows').checked ? 1 : 0;
  tile.data.damaging = document.getElementById('detailDamaging').checked ? 1 : 0;
  tile.data.isWall = document.getElementById('detailIsWall').checked ? 1 : 0;
  if (document.getElementById('detailInteraction')) {
    const v = document.getElementById('detailInteraction').value.trim();
    tile.interactionType = v.length > 0 ? v : null;
  }
  selectedTile = tile;
  markDirty('tiles');
  renderTileList(tileSearch.value);
  drawOverlay();
}

function addTile() {
  const maxId = tiles.reduce((max, t) => Math.max(max, t.tileId), -1);
  const newTile = { tileId: maxId + 1, name: 'New_Tile_' + (maxId + 1), spriteKey: currentSheet, row: 0, col: 0, size: 32, data: { hasCollision: 0, slows: 0, damaging: 0, isWall: 0 } };
  tiles.push(newTile);
  tiles.sort((a, b) => a.tileId - b.tileId);
  tileCount.textContent = tiles.length;
  markDirty('tiles');
  selectTile(newTile);
}

function deleteTile() {
  if (!selectedTile) return;
  if (!confirm(`Delete tile ${selectedTile.tileId} (${selectedTile.name})?`)) return;
  tiles = tiles.filter(t => t.tileId !== selectedTile.tileId);
  tileCount.textContent = tiles.length;
  selectedTile = null;
  tileDetail.style.display = 'none';
  markDirty('tiles');
  renderTileList(tileSearch.value);
  drawOverlay();
}

/**
 * Scroll the sprite-sheet panel to the cell at (row, col) of the given
 * spriteKey, switching sheets first if needed. Uses the entity's OWN
 * spriteSize/spriteHeight for the pixel math (NOT the editor's global
 * Grid W/H) so 16x16 sprites land on-screen correctly when the grid is
 * set to 8 or vice versa. Also syncs Grid W/H to the entity's dims so
 * the visible grid lines line up with the cell boundaries the artist
 * wants to see — a strict UX win over silently scrolling to the wrong
 * spot or showing misaligned cells.
 */
function navigateToSpriteCell(spriteKey, row, col, spriteSize, spriteHeight) {
  if (!spriteKey) return;
  if (spriteKey !== currentSheet) {
    currentSheet = spriteKey;
    sheetSelect.value = currentSheet;
  }
  const ss = (spriteSize && spriteSize > 0) ? spriteSize : 8;
  const sh = (spriteHeight && spriteHeight > 0) ? spriteHeight : ss;
  // Sync the editor's Grid W/H to the entity so the cell lines drawn over
  // the sheet match the sprite the user is editing. Idempotent — re-sync
  // only triggers a render if values actually change.
  let needsRender = (currentSheet !== sheetSelect.value);
  if (gridSize !== ss) {
    gridSize = ss;
    const el = document.getElementById('gridSize'); if (el) el.value = ss;
    needsRender = true;
  }
  const wantedGridH = (sh !== ss) ? sh : 0; // 0 = same as width
  if (gridHeight !== wantedGridH) {
    gridHeight = wantedGridH;
    const el = document.getElementById('gridHeight'); if (el) el.value = wantedGridH;
    needsRender = true;
  }
  if (needsRender) renderSheet();
  const px = (col || 0) * ss * SCALE;
  const py = (row || 0) * sh * SCALE;
  const scroll = document.querySelector('.sheet-scroll');
  scroll.scrollTo({ left: px - scroll.clientWidth / 2, top: py - scroll.clientHeight / 2, behavior: 'smooth' });
}

function goToSheet() {
  if (!selectedTile) return;
  navigateToSpriteCell(selectedTile.spriteKey, selectedTile.row, selectedTile.col,
                       selectedTile.spriteSize, selectedTile.spriteHeight);
}

// ========== TERRAIN EDITOR ==========
function renderTerrainList(filter = '') {
  const list = document.getElementById('terrainSelectList');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  terrains.forEach(t => {
    if (lower && !t.name.toLowerCase().includes(lower) && !String(t.terrainId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedTerrain && selectedTerrain.terrainId === t.terrainId ? ' selected' : '');
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = t.terrainId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = t.name;
    const count = document.createElement('span'); count.style.cssText = 'color:#888;font-size:11px';
    const tileIds = t.tileGroups && t.tileGroups[0] ? t.tileGroups[0].tileIds : [];
    count.textContent = `(${tileIds.length} tiles)`;
    row.append(id, name, count);
    row.addEventListener('click', () => selectTerrain(t));
    list.appendChild(row);
  });
}

function selectTerrain(terrain) {
  selectedTerrain = terrain;
  document.getElementById('terrainSelectList').style.display = 'none';
  document.querySelector('#terrainsTab .tile-header').style.display = 'none';
  renderTerrainDetail();
}

function deselectTerrain() {
  selectedTerrain = null;
  document.getElementById('terrainDetail').style.display = 'none';
  document.getElementById('terrainSelectList').style.display = '';
  document.querySelector('#terrainsTab .tile-header').style.display = '';
  renderTerrainList(document.getElementById('terrainSearch').value);
}

function renderTerrainDetail() {
  const t = selectedTerrain;
  if (!t) return;
  const detail = document.getElementById('terrainDetail');
  detail.style.display = 'block';
  document.getElementById('terrainTitle').textContent = `${t.name} (ID ${t.terrainId})`;
  document.getElementById('terrainDims').textContent = `${t.width}x${t.height}, tileSize: ${t.tileSize}`;
  document.getElementById('terrainDensity').value = t.enemyDensity || 0;
  document.getElementById('terrainDensity').onchange = () => {
    t.enemyDensity = parseFloat(document.getElementById('terrainDensity').value) || 0;
    markDirty('terrains');
  };

  // ---- Tile Groups ----
  const container = document.getElementById('terrainTileGroups');
  container.innerHTML = '';
  if (!t.tileGroups || !t.tileGroups.length) { container.textContent = 'No tile groups'; }
  else {
    t.tileGroups.forEach((group, gi) => {
      const section = document.createElement('details');
      section.open = gi === 0;
      section.style.cssText = 'background:#1a1a2e;padding:6px;border-radius:4px;margin-bottom:6px';
      const summary = document.createElement('summary');
      summary.style.cssText = 'cursor:pointer;font-weight:600;font-size:13px';
      summary.textContent = `[${group.ordinal}] ${group.name || 'Group ' + gi} — ${(group.tileIds||[]).length} base, ${(group.decorationTileIds||[]).length} deco`;
      section.appendChild(summary);

      // Base tiles
      const baseLabel = document.createElement('div');
      baseLabel.style.cssText = 'font-size:11px;color:#8cf;margin:6px 0 2px';
      baseLabel.innerHTML = '<b>Base Tiles</b> (tileIds)';
      section.appendChild(baseLabel);
      renderTileIdList(section, group, 'tileIds', gi);

      // Add base tile button
      const addBaseBtn = document.createElement('button');
      addBaseBtn.className = 'btn-add'; addBaseBtn.textContent = '+ Add Base Tile';
      addBaseBtn.style.cssText = 'font-size:11px;padding:2px 6px;margin:4px 0';
      addBaseBtn.addEventListener('click', () => {
        openTilePicker((tileId) => {
          if (!group.tileIds) group.tileIds = [];
          if (group.tileIds.includes(tileId)) return;
          group.tileIds.push(tileId);
          if (!group.rarities) group.rarities = {};
          group.rarities[String(tileId)] = 0.5;
          markDirty('terrains');
          renderTerrainDetail();
        });
      });
      section.appendChild(addBaseBtn);

      // Decoration tiles
      const decoLabel = document.createElement('div');
      decoLabel.style.cssText = 'font-size:11px;color:#fc8;margin:8px 0 2px';
      decoLabel.innerHTML = '<b>Decoration Tiles</b> (decorationTileIds — collision layer)';
      section.appendChild(decoLabel);
      renderTileIdList(section, group, 'decorationTileIds', gi);

      // Add decoration tile button
      const addDecoBtn = document.createElement('button');
      addDecoBtn.className = 'btn-add'; addDecoBtn.textContent = '+ Add Decoration Tile';
      addDecoBtn.style.cssText = 'font-size:11px;padding:2px 6px;margin:4px 0';
      addDecoBtn.addEventListener('click', () => {
        openTilePicker((tileId) => {
          if (!group.decorationTileIds) group.decorationTileIds = [];
          if (group.decorationTileIds.includes(tileId)) return;
          group.decorationTileIds.push(tileId);
          if (!group.rarities) group.rarities = {};
          group.rarities[String(tileId)] = 0.03;
          markDirty('terrains');
          renderTerrainDetail();
        });
      });
      section.appendChild(addDecoBtn);

      container.appendChild(section);
    });
  }

  // ---- Zones ----
  const zonesContainer = document.getElementById('terrainZones');
  zonesContainer.innerHTML = '';
  if (t.zones && t.zones.length) {
    t.zones.forEach(zone => {
      const div = document.createElement('div');
      div.style.cssText = 'background:#1a1a2e;padding:6px;border-radius:4px;margin-bottom:4px;font-size:11px';
      div.innerHTML = `<b>${zone.displayName}</b> (${zone.zoneId}) — radius: ${zone.minRadius}-${zone.maxRadius}, difficulty: ${zone.difficulty}, tileGroup: ${zone.tileGroupOrdinal}, enemyGroup: ${zone.enemyGroupOrdinal}`;
      zonesContainer.appendChild(div);
    });
  } else {
    zonesContainer.textContent = 'No zones defined';
  }

  // ---- Enemy Groups ----
  const egContainer = document.getElementById('terrainEnemyGroups');
  egContainer.innerHTML = '';
  if (t.enemyGroups && t.enemyGroups.length) {
    t.enemyGroups.forEach(eg => {
      const div = document.createElement('div');
      div.style.cssText = 'background:#1a1a2e;padding:6px;border-radius:4px;margin-bottom:4px;font-size:11px';
      const enemyNames = (eg.enemyIds || []).map(id => {
        const e = enemies.find(en => en.enemyId === id);
        return e ? e.name : '#' + id;
      });
      div.innerHTML = `<b>[${eg.ordinal}] ${eg.name}</b>: ${enemyNames.join(', ')}`;
      egContainer.appendChild(div);
    });
  } else {
    egContainer.textContent = 'No enemy groups';
  }

  // ---- SetPiece Placements ----
  const spContainer = document.getElementById('terrainSetPieces');
  spContainer.innerHTML = '';
  if (t.setPieces && t.setPieces.length) {
    t.setPieces.forEach((sp, i) => {
      const model = setpieces.find(s => s.setPieceId === sp.setPieceId);
      const div = document.createElement('div');
      div.style.cssText = 'background:#1a1a2e;padding:6px;border-radius:4px;margin-bottom:4px;font-size:11px;display:flex;align-items:center;gap:6px';
      div.innerHTML = `<b>${model ? model.name : 'SetPiece #' + sp.setPieceId}</b> — count: ${sp.minCount}-${sp.maxCount}, zones: ${(sp.allowedZones||[]).join(', ')}`;
      const removeBtn = document.createElement('button');
      removeBtn.className = 'tg-remove'; removeBtn.textContent = '\u00d7';
      removeBtn.addEventListener('click', () => {
        t.setPieces.splice(i, 1);
        markDirty('terrains');
        renderTerrainDetail();
      });
      div.appendChild(removeBtn);
      spContainer.appendChild(div);
    });
  }
  const addSpBtn = document.createElement('button');
  addSpBtn.className = 'btn-add'; addSpBtn.textContent = '+ Add SetPiece';
  addSpBtn.style.cssText = 'font-size:11px;padding:2px 6px;margin:4px 0';
  addSpBtn.addEventListener('click', () => {
    if (!t.setPieces) t.setPieces = [];
    t.setPieces.push({ setPieceId: 0, minCount: 1, maxCount: 3, allowedZones: [] });
    markDirty('terrains');
    renderTerrainDetail();
  });
  spContainer.appendChild(addSpBtn);
}

// Render a list of tile IDs (base or decoration) within a tileGroup
function renderTileIdList(parent, group, field, groupIdx) {
  const arr = group[field] || [];
  arr.forEach((tileId, idx) => {
    const tile = getTileById(tileId);
    const rarity = group.rarities ? (group.rarities[String(tileId)] || 0) : 0;
    const row = document.createElement('div');
    row.className = 'tg-tile-row';

    const cvs = document.createElement('canvas'); cvs.width = 24; cvs.height = 24;
    if (tile) drawTilePreview(cvs, tile);

    const idSpan = document.createElement('span'); idSpan.className = 'tile-id'; idSpan.textContent = tileId;
    const nameSpan = document.createElement('span'); nameSpan.className = 'tg-name';
    nameSpan.textContent = tile ? tile.name : '(unknown)';
    nameSpan.style.cursor = 'pointer'; nameSpan.title = 'Click to view in Tiles tab';
    nameSpan.addEventListener('click', (e) => {
      e.stopPropagation();
      if (tile) { switchTab('tiles'); selectTile(tile); }
    });

    const rarityInput = document.createElement('input');
    rarityInput.type = 'number'; rarityInput.min = 0; rarityInput.max = 1; rarityInput.step = 0.01;
    rarityInput.value = rarity; rarityInput.title = 'Rarity (0-1)';
    rarityInput.style.width = '60px';
    rarityInput.addEventListener('change', () => {
      if (!group.rarities) group.rarities = {};
      group.rarities[String(tileId)] = parseFloat(rarityInput.value) || 0;
      markDirty('terrains');
    });

    const replaceBtn = document.createElement('button');
    replaceBtn.className = 'btn-add'; replaceBtn.textContent = 'Replace';
    replaceBtn.style.cssText = 'padding:2px 8px;font-size:11px';
    replaceBtn.addEventListener('click', () => {
      openTilePicker((newId) => {
        if (newId === tileId) return;
        group[field][idx] = newId;
        const oldRarity = group.rarities ? (group.rarities[String(tileId)] || 0) : 0;
        if (group.rarities) delete group.rarities[String(tileId)];
        if (!group.rarities) group.rarities = {};
        group.rarities[String(newId)] = oldRarity;
        markDirty('terrains');
        renderTerrainDetail();
      });
    });

    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '\u00d7'; removeBtn.title = 'Remove';
    removeBtn.addEventListener('click', () => {
      group[field].splice(idx, 1);
      if (group.rarities) delete group.rarities[String(tileId)];
      markDirty('terrains');
      renderTerrainDetail();
    });

    row.append(cvs, idSpan, nameSpan, rarityInput, replaceBtn, removeBtn);
    parent.appendChild(row);
  });
}

function addTileToTerrain() {
  // Legacy — kept for backward compat but renderTerrainDetail now has per-group add buttons
  if (!selectedTerrain) return;
  const group = selectedTerrain.tileGroups && selectedTerrain.tileGroups[0];
  if (!group) return;
  const rarity = parseFloat(document.getElementById('terrainAddRarity').value) || 0.05;
  openTilePicker((tileId) => {
    if (group.tileIds.includes(tileId)) { alert('Tile ' + tileId + ' already in this terrain'); return; }
    group.tileIds.push(tileId);
    if (!group.rarities) group.rarities = {};
    group.rarities[String(tileId)] = rarity;
    markDirty('terrains');
    renderTerrainDetail();
  });
}

// ========== ITEMS EDITOR ==========
// Optional spriteSize/spriteHeight let callers pass the item's own saved
// dimensions. Falling back to global gridSize was the source of the
// "all previews follow the currently-edited sprite-sheet's W/H" bug — the
// shared global was getting mutated by the sprite-sheet inputs.
// Render a "→ NNpx" helper next to a Sprite H input so 0 visibly resolves to
// the W value. Pass the W input id and H input id; the hint span is expected
// to have id `${hId}Hint`. Call with no args to refresh every known pair.
const SPRITE_HEIGHT_HINT_PAIRS = [
  ['detailSpriteSize',     'detailSpriteHeight'],
  ['itemSpriteSize',       'itemSpriteHeight'],
  ['enemySpriteSize',      'enemySpriteHeight'],
  ['pgSpriteSize',         'pgSpriteHeight'],
  ['pgDetailSpriteSize',   'pgDetailSpriteHeight'],
  ['portalSpriteSize',     'portalSpriteHeight'],
  ['lcSpriteSize',         'lcSpriteHeight'],
  ['animSpriteSize',       'animSpriteHeight'],
];
function refreshSpriteHeightHint(wId, hId) {
  const wEl = document.getElementById(wId);
  const hEl = document.getElementById(hId);
  const hintEl = document.getElementById(hId + 'Hint');
  if (!wEl || !hEl || !hintEl) return;
  const w = parseInt(wEl.value) || 0;
  const h = parseInt(hEl.value) || 0;
  hintEl.textContent = h === 0 ? `(auto → ${w}px)` : '';
}
function refreshAllSpriteHeightHints() {
  for (const [wId, hId] of SPRITE_HEIGHT_HINT_PAIRS) refreshSpriteHeightHint(wId, hId);
}
function bindSpriteHeightHints() {
  for (const [wId, hId] of SPRITE_HEIGHT_HINT_PAIRS) {
    const wEl = document.getElementById(wId);
    const hEl = document.getElementById(hId);
    if (!wEl || !hEl) continue;
    const update = () => refreshSpriteHeightHint(wId, hId);
    wEl.addEventListener('input', update);
    wEl.addEventListener('change', update);
    hEl.addEventListener('input', update);
    hEl.addEventListener('change', update);
  }
  refreshAllSpriteHeightHints();
}

function drawSpritePreview(canvas, spriteKey, row, col, spriteSize, spriteHeight) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const img = images[spriteKey];
  if (!img) return;
  // Fallback for spriteSize is the historical default 8 — NOT the editor's
  // current Grid W. ~95% of legacy items in game-items.json have no spriteSize
  // field at all (they predate 16x16 support); if we fell back to gridSize,
  // changing Grid W to 16 would silently render every 8x8 item at 16x16 in
  // the list previews. Fall back to 8 instead so legacy data stays correct
  // regardless of the editor's grid setting. spriteHeight=0 still means
  // "same as width" — that's the canonical encoding the renderer emits.
  const sw = (spriteSize && spriteSize > 0) ? spriteSize : 8;
  const sh = (spriteHeight && spriteHeight > 0) ? spriteHeight : sw;
  ctx.drawImage(img, col * sw, row * sh, sw, sh, 0, 0, canvas.width, canvas.height);
}

/**
 * Render the currently-edited item's sprite into #itemPreviewCanvas. Reads
 * directly from the form fields (not the saved item) so the preview tracks
 * unsaved edits in real time. Mirrors updateEnemyPreview / updatePgTabPreview.
 */
function updateItemPreview() {
  if (!selectedItem) return;
  const cvs = document.getElementById('itemPreviewCanvas');
  if (!cvs) return;
  const spriteKey = document.getElementById('itemSprite').value;
  const row = parseInt(document.getElementById('itemRow').value) || 0;
  const col = parseInt(document.getElementById('itemCol').value) || 0;
  const ss = parseInt(document.getElementById('itemSpriteSize').value) || 8;
  const shRaw = parseInt(document.getElementById('itemSpriteHeight').value) || 0;
  drawSpritePreview(cvs, spriteKey, row, col, ss, shRaw || ss);
  const lbl = document.getElementById('itemPreviewLabel');
  if (lbl) {
    const sizeLbl = (shRaw && shRaw !== ss) ? `${ss}x${shRaw}px` : `${ss}px`;
    lbl.textContent = `[${spriteKey} @ r${row} c${col} ${sizeLbl}]`;
  }
}

function addItem() {
  const maxId = items.reduce((max, i) => Math.max(max, i.itemId), 0);
  const newItem = {
    itemId: maxId + 1, name: 'New_Item_' + (maxId + 1),
    description: '', spriteKey: 'rotmg-items.png', row: 0, col: 0,
    spriteSize: 8, tier: 0, slotType: 0, rateOfFire: 1,
    stats: { hp: 0, mp: 0, def: 0, str: 0, spd: 0, dex: 0, vit: 0, wis: 0 },
    damage: { min: 0, max: 0, projectileGroupId: -1 },
    effect: { effectId: 0, mpCost: 0, duration: 0, cooldownDuration: 0, self: false }
  };
  items.push(newItem);
  items.sort((a, b) => a.itemId - b.itemId);
  document.getElementById('itemCount').textContent = items.length;
  markDirty('items');
  selectItem(newItem);
}

function renderItemList(filter = '') {
  const list = document.getElementById('itemListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  items.forEach(item => {
    if (lower && !item.name.toLowerCase().includes(lower) && !String(item.itemId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedItem && selectedItem.itemId === item.itemId ? ' selected' : '');
    const cvs = document.createElement('canvas'); cvs.width = 28; cvs.height = 28;
    drawSpritePreview(cvs, item.spriteKey, item.row, item.col, item.spriteSize, item.spriteHeight);
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = item.itemId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = item.name;
    const tier = document.createElement('span'); tier.style.cssText = 'color:#888;font-size:11px';
    tier.textContent = `T${item.tier}`;
    row.append(cvs, id, name, tier);
    row.addEventListener('click', () => selectItem(item));
    list.appendChild(row);
  });
}

function selectItem(item) {
  selectedItem = item;
  selectedProjGroup = null;
  document.getElementById('itemListView').style.display = 'none';
  document.querySelector('#itemsTab .tile-header').style.display = 'none';
  document.getElementById('projGroupDetail').style.display = 'none';
  showItemDetail(item);
}

function deselectItem() {
  selectedItem = null;
  document.getElementById('itemDetail').style.display = 'none';
  document.getElementById('projGroupDetail').style.display = 'none';
  document.getElementById('itemListView').style.display = '';
  document.querySelector('#itemsTab .tile-header').style.display = '';
  renderItemList(document.getElementById('itemSearch').value);
}

function showItemDetail(item) {
  const d = document.getElementById('itemDetail');
  d.style.display = 'block';
  document.getElementById('itemTitle').textContent = `${item.name} (ID ${item.itemId})`;
  document.getElementById('itemId').value = item.itemId;
  document.getElementById('itemName').value = item.name || '';
  document.getElementById('itemDesc').value = item.description || '';
  document.getElementById('itemSprite').value = item.spriteKey || '';
  document.getElementById('itemRow').value = item.row || 0;
  document.getElementById('itemCol').value = item.col || 0;
  document.getElementById('itemSpriteSize').value = item.spriteSize || 8;
  document.getElementById('itemSpriteHeight').value = item.spriteHeight || 0;
  refreshSpriteHeightHint('itemSpriteSize', 'itemSpriteHeight');
  document.getElementById('itemTier').value = item.tier || 0;
  document.getElementById('itemSlot').value = item.targetSlot != null ? item.targetSlot : -1;
  // Two distinct class-gating fields:
  //   targetClass = the LEGACY byte (-4=ALL, -3=HEAVY, ..., 0..11 = exact class id)
  //   itemClass   = the new modular ItemClass byte (1=HEAVY_WEAPON, 11=LIGHT_ARMOR, ...).
  // The editor previously only had the legacy one; new tier items need both.
  document.getElementById('itemTargetClass').value = item.targetClass != null ? item.targetClass : -4;
  if (document.getElementById('itemItemClass')) document.getElementById('itemItemClass').value = item.itemClass != null ? item.itemClass : 0;
  document.getElementById('itemFame').value = item.fameBonus || 0;
  document.getElementById('itemConsumable').checked = !!item.consumable;
  // Forge / stack fields (added with the pixel-forge enchantment system)
  if (document.getElementById('itemStackable')) document.getElementById('itemStackable').checked = !!item.stackable;
  if (document.getElementById('itemMaxStack')) document.getElementById('itemMaxStack').value = item.maxStack || 1;
  if (document.getElementById('itemCategory')) document.getElementById('itemCategory').value = item.category || 'generic';
  if (document.getElementById('itemForgeStatId')) document.getElementById('itemForgeStatId').value = item.forgeStatId != null ? item.forgeStatId : -1;
  if (document.getElementById('itemForgeSlotId')) document.getElementById('itemForgeSlotId').value = item.forgeSlotId != null ? item.forgeSlotId : -1;
  if (document.getElementById('itemScalingStat')) document.getElementById('itemScalingStat').value = item.scalingStat != null ? item.scalingStat : 4;
  if (document.getElementById('itemArchetypeId')) document.getElementById('itemArchetypeId').value = item.archetypeId != null ? item.archetypeId : 0;
  if (document.getElementById('itemGemstoneType')) document.getElementById('itemGemstoneType').value = item.gemstoneType != null ? item.gemstoneType : 0;

  const s = item.stats || {};
  document.getElementById('statHp').value = s.hp || 0;
  document.getElementById('statMp').value = s.mp || 0;
  document.getElementById('statStr').value = s.str || 0;
  document.getElementById('statDef').value = s.def || 0;
  document.getElementById('statSpd').value = s.spd || 0;
  document.getElementById('statDex').value = s.dex || 0;
  document.getElementById('statVit').value = s.vit || 0;
  document.getElementById('statWis').value = s.wis || 0;

  const dmg = item.damage || {};
  document.getElementById('dmgMin').value = dmg.min || 0;
  document.getElementById('dmgMax').value = dmg.max || 0;
  document.getElementById('dmgProjGroup').value = dmg.projectileGroupId != null ? dmg.projectileGroupId : -1;

  const eff = item.effect || {};
  document.getElementById('effectId').value = eff.effectId || 0;
  document.getElementById('effectMp').value = eff.mpCost || 0;
  document.getElementById('effectDur').value = eff.duration || 0;
  document.getElementById('effectCd').value = eff.cooldownDuration || 0;
  document.getElementById('effectSelf').checked = !!eff.self;

  // Paint the preview last so the sprite shows the just-loaded fields.
  updateItemPreview();
}

function applyItemDetail() {
  if (!selectedItem) return;
  const item = items.find(i => i.itemId === selectedItem.itemId);
  if (!item) return;
  item.name = document.getElementById('itemName').value;
  item.description = document.getElementById('itemDesc').value;
  item.spriteKey = document.getElementById('itemSprite').value;
  item.row = parseInt(document.getElementById('itemRow').value) || 0;
  item.col = parseInt(document.getElementById('itemCol').value) || 0;
  item.spriteSize = parseInt(document.getElementById('itemSpriteSize').value) || 8;
  item.spriteHeight = parseInt(document.getElementById('itemSpriteHeight').value) || 0;
  item.tier = parseInt(document.getElementById('itemTier').value) || 0;
  item.targetSlot = parseInt(document.getElementById('itemSlot').value);
  item.targetClass = parseInt(document.getElementById('itemTargetClass').value);
  if (document.getElementById('itemItemClass')) item.itemClass = parseInt(document.getElementById('itemItemClass').value);
  item.fameBonus = parseInt(document.getElementById('itemFame').value) || 0;
  item.consumable = document.getElementById('itemConsumable').checked;
  if (document.getElementById('itemStackable')) item.stackable = document.getElementById('itemStackable').checked;
  if (document.getElementById('itemMaxStack')) item.maxStack = parseInt(document.getElementById('itemMaxStack').value) || 1;
  if (document.getElementById('itemCategory')) item.category = document.getElementById('itemCategory').value || 'generic';
  if (document.getElementById('itemForgeStatId')) item.forgeStatId = parseInt(document.getElementById('itemForgeStatId').value);
  if (document.getElementById('itemForgeSlotId')) item.forgeSlotId = parseInt(document.getElementById('itemForgeSlotId').value);
  if (document.getElementById('itemScalingStat')) item.scalingStat = parseInt(document.getElementById('itemScalingStat').value);
  if (document.getElementById('itemArchetypeId')) item.archetypeId = parseInt(document.getElementById('itemArchetypeId').value);
  if (document.getElementById('itemGemstoneType')) item.gemstoneType = parseInt(document.getElementById('itemGemstoneType').value);

  if (!item.stats) item.stats = {};
  item.stats.hp = parseInt(document.getElementById('statHp').value) || 0;
  item.stats.mp = parseInt(document.getElementById('statMp').value) || 0;
  item.stats.str = parseInt(document.getElementById('statStr').value) || 0;
  item.stats.def = parseInt(document.getElementById('statDef').value) || 0;
  item.stats.spd = parseInt(document.getElementById('statSpd').value) || 0;
  item.stats.dex = parseInt(document.getElementById('statDex').value) || 0;
  item.stats.vit = parseInt(document.getElementById('statVit').value) || 0;
  item.stats.wis = parseInt(document.getElementById('statWis').value) || 0;

  const dmgMin = parseInt(document.getElementById('dmgMin').value) || 0;
  const dmgMax = parseInt(document.getElementById('dmgMax').value) || 0;
  const pgId = parseInt(document.getElementById('dmgProjGroup').value);
  if (dmgMax > 0 || pgId >= 0) {
    if (!item.damage) item.damage = {};
    item.damage.min = dmgMin;
    item.damage.max = dmgMax;
    item.damage.projectileGroupId = pgId;
  }

  const effId = parseInt(document.getElementById('effectId').value) || 0;
  const mpCost = parseInt(document.getElementById('effectMp').value) || 0;
  if (effId > 0 || mpCost > 0) {
    if (!item.effect) item.effect = {};
    item.effect.effectId = effId;
    item.effect.mpCost = mpCost;
    item.effect.duration = parseInt(document.getElementById('effectDur').value) || 0;
    item.effect.cooldownDuration = parseInt(document.getElementById('effectCd').value) || 0;
    item.effect.self = document.getElementById('effectSelf').checked;
  }

  selectedItem = item;
  markDirty('items');
  updateItemPreview();
}

// ========== PROJECTILE GROUP EDITOR ==========
const POS_MODES = { 0: 'TARGET_PLAYER', 1: 'RELATIVE', 2: 'ABSOLUTE' };
// Behavior flags — control projectile movement/rendering (stored in "flags" array)
const FLAG_NAMES = {
  10:'PLAYER_PROJ', 12:'PARAMETRIC', 13:'INV_PARAMETRIC', 20:'ORBITAL'
};
// On-hit status effects — applied to targets on collision (stored in "effects" array).
// Keep in sync with the server's StatusEffectType enum + webclient game.js
// STATUS_EFFECT_NAMES. Without entries for ids >19 the projectile editor
// shows raw "#21"/"#34" placeholders for any Phase 3+ status.
const EFFECT_NAMES = {
  1:'HEALING', 2:'PARALYZED', 3:'STUNNED', 4:'SPEEDY', 5:'HEAL',
  6:'INVINCIBLE', 11:'DAZED', 14:'DAMAGING', 15:'STASIS',
  16:'CURSED', 17:'POISONED', 18:'ARMORED', 19:'BERSERK',
  21:'SLOWED', 22:'ARMOR_BROKEN', 23:'TAUNT_TARGET', 24:'BRACED',
  25:'PROTECTED', 26:'PHALANX_DOME', 27:'WEAKEN', 28:'BLIND',
  29:'WARDED', 30:'MANA_FOUNT', 31:'VULNERABLE', 32:'GROUNDED',
  33:'MARKED_FOR_LOOT', 34:'EMPOWERED_STR', 35:'EMPOWERED_DEX',
  36:'BLEEDING', 37:'FURY', 38:'WITHER'
};

// Searchable dropdown picker for ID fields.
// `options` = [{id, label}], `onSelect` = callback(id), `currentVal` = pre-selected id
function createSearchableSelect(optionsOrFn, onSelect, currentVal, placeholder) {
  // Accept either a static array or a function. A function lets newly-added
  // records show up automatically (e.g. after addEnemy/addItem) without
  // having to rebuild the picker.
  const getOptions = typeof optionsOrFn === 'function'
    ? optionsOrFn
    : () => optionsOrFn;
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'position:relative;display:inline-block';
  const input = document.createElement('input');
  input.type = 'text'; input.placeholder = placeholder || 'Search...';
  input.style.cssText = 'width:160px;font-size:11px;padding:2px 4px;background:#1a1820;color:#e0d8c8;border:1px solid #333';
  const initialOpts = getOptions();
  const cur = initialOpts.find(o => o.id === currentVal);
  if (cur) input.value = cur.label;
  const list = document.createElement('div');
  list.style.cssText = 'display:none;position:absolute;top:100%;left:0;z-index:999;max-height:200px;overflow-y:auto;background:#1a1820;border:1px solid #555;width:240px';

  function renderOptions(filter) {
    list.innerHTML = '';
    const lower = (filter || '').toLowerCase();
    let count = 0;
    const options = getOptions();
    for (const opt of options) {
      if (lower && !opt.label.toLowerCase().includes(lower) && !String(opt.id).includes(lower)) continue;
      if (++count > 50) break;
      const row = document.createElement('div');
      row.style.cssText = 'padding:3px 6px;font-size:11px;cursor:pointer;color:#e0d8c8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      row.textContent = opt.label;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        input.value = opt.label;
        list.style.display = 'none';
        onSelect(opt.id);
      });
      row.addEventListener('mouseenter', () => { row.style.background = '#333'; });
      row.addEventListener('mouseleave', () => { row.style.background = ''; });
      list.appendChild(row);
    }
    if (count === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:4px 6px;font-size:10px;color:#888';
      empty.textContent = 'No matches';
      list.appendChild(empty);
    }
  }

  input.addEventListener('focus', () => { renderOptions(input.value); list.style.display = 'block'; });
  input.addEventListener('input', () => { renderOptions(input.value); list.style.display = 'block'; });
  input.addEventListener('blur', () => { setTimeout(() => { list.style.display = 'none'; }, 150); });
  wrapper.append(input, list);
  return wrapper;
}

// Effects editor — list of {effectId, duration} pairs for on-hit status effects
function createEffectsEditor(currentEffects, onChange) {
  const container = document.createElement('div');
  container.style.cssText = 'padding:2px 0';
  const effects = currentEffects || [];

  function rebuild() {
    container.innerHTML = '';
    effects.forEach((eff, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:4px;margin-bottom:2px';
      const sel = document.createElement('select');
      sel.style.cssText = 'font-size:10px;background:#12101a;color:#e0d8c8;border:1px solid #333';
      for (const [id, name] of Object.entries(EFFECT_NAMES).sort((a,b) => parseInt(a[0]) - parseInt(b[0]))) {
        const opt = new Option(`${name}(${id})`, id);
        opt.selected = parseInt(id) === eff.effectId;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => { eff.effectId = parseInt(sel.value); onChange(effects); });
      const durInput = document.createElement('input');
      durInput.type = 'number'; durInput.value = eff.duration || 3000;
      durInput.style.cssText = 'width:60px;font-size:10px;background:#12101a;color:#e0d8c8;border:1px solid #333';
      durInput.addEventListener('change', () => { eff.duration = parseInt(durInput.value) || 0; onChange(effects); });
      const durLabel = document.createElement('span');
      durLabel.style.cssText = 'font-size:9px;color:#888';
      durLabel.textContent = 'ms';
      const rmBtn = document.createElement('button');
      rmBtn.textContent = '\u00d7'; rmBtn.className = 'tg-remove';
      rmBtn.style.cssText = 'font-size:10px;padding:0 4px';
      rmBtn.addEventListener('click', () => { effects.splice(idx, 1); onChange(effects); rebuild(); });
      row.append(sel, durInput, durLabel, rmBtn);
      container.appendChild(row);
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'btn-add'; addBtn.textContent = '+ Effect';
    addBtn.style.cssText = 'font-size:9px;padding:1px 6px';
    addBtn.addEventListener('click', () => { effects.push({effectId: 2, duration: 3000}); onChange(effects); rebuild(); });
    container.appendChild(addBtn);
  }
  rebuild();
  return container;
}

// Checkbox grid for projectile flags
function createFlagCheckboxes(currentFlags, onChange) {
  const container = document.createElement('div');
  container.style.cssText = 'display:flex;flex-wrap:wrap;gap:2px 8px;padding:2px 0';
  const sorted = Object.entries(FLAG_NAMES).sort((a,b) => parseInt(a[0]) - parseInt(b[0]));
  for (const [id, name] of sorted) {
    const flagId = parseInt(id);
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;gap:2px;font-size:10px;color:#c8a86e;cursor:pointer;white-space:nowrap';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = (currentFlags || []).includes(flagId);
    cb.style.cssText = 'margin:0;cursor:pointer';
    cb.addEventListener('change', () => {
      const flags = [];
      container.querySelectorAll('input[type=checkbox]').forEach((box, i) => {
        if (box.checked) flags.push(parseInt(sorted[i][0]));
      });
      onChange(flags);
    });
    label.append(cb, document.createTextNode(`${name}(${id})`));
    container.appendChild(label);
  }
  return container;
}

// Helper to build option lists from loaded data
function itemOptions() { return items.map(i => ({id: i.itemId, label: `[${i.itemId}] ${i.name || 'Unnamed'}`})); }
function enemyOptions() { return enemies.map(e => ({id: e.enemyId, label: `[${e.enemyId}] ${e.name || 'Unnamed'}`})); }
function projGroupOptions() { return [{id: -1, label: '[-1] None/Scripted'}, ...projGroups.map(g => ({id: g.projectileGroupId, label: `[${g.projectileGroupId}] PG ${g.projectileGroupId}`}))]; }
function tileOptions() { return tiles.map(t => ({id: t.tileId, label: `[${t.tileId}] ${t.name || 'Tile ' + t.tileId}`})); }
function lootGroupOptions() { return lootGroups.map(g => ({id: g.lootGroupId, label: `[${g.lootGroupId}] ${g.name || 'Group ' + g.lootGroupId}`})); }
function setpieceOptions() {
  return [{id: -1, label: '[-1] (none)'}, ...setpieces.map(s => ({id: s.setPieceId ?? s.id, label: `[${s.setPieceId ?? s.id}] ${s.name || 'Unnamed'}`}))];
}
function portalOptions() {
  return portals.map(p => ({id: p.portalId, label: `[${p.portalId}] ${p.name || 'Portal ' + p.portalId}`}));
}
function effectOptions() {
  // EFFECT_NAMES is the canonical id→name map for status effects.
  return [{id: 0, label: '[0] (none)'},
    ...Object.entries(EFFECT_NAMES)
      .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
      .map(([id, name]) => ({id: parseInt(id), label: `[${id}] ${name}`}))];
}
// Dungeon-graph node IDs are strings, not ints — we load the graph lazily.
let _dungeonNodes = null;
async function ensureDungeonNodes() {
  if (_dungeonNodes !== null) return;
  try {
    const res = await fetch(`${BASE}/dungeon-graph.json`);
    const arr = res.ok ? await res.json() : [];
    _dungeonNodes = Array.isArray(arr) ? arr : [];
  } catch (e) { _dungeonNodes = []; }
}
function dungeonNodeOptions() {
  if (!_dungeonNodes) return [{id: '', label: '(loading…)'}];
  return [{id: '', label: '(none)'},
    ..._dungeonNodes.map(n => ({id: n.nodeId, label: `${n.nodeId}${n.name ? ' — ' + n.name : ''}`}))];
}
// Union of known zone names from terrains + realm-events. Used as a datalist
// rather than a hard select since zones are free-form strings.
function knownZones() {
  const set = new Set();
  for (const t of terrains || []) for (const z of (t.zones || [])) set.add(z);
  for (const ev of realmEvents || []) for (const z of (ev.allowedZones || [])) set.add(z);
  return Array.from(set).sort();
}

// Enhance a number-or-text input by adding a searchable dropdown next to it.
// The hidden input keeps working for data read/write; the dropdown sets its value.
// `optionsFn` is re-evaluated lazily (createSearchableSelect re-reads it on
// each search), so newly-added records appear without rebuilding the picker.
function enhanceWithDropdown(inputId, optionsFn, opts) {
  const input = document.getElementById(inputId);
  if (!input || input._enhanced) return;
  input._enhanced = true;
  input.style.width = (opts && opts.inputWidth) || '50px';
  const isStringId = !!(opts && opts.stringId);
  const currentVal = isStringId ? input.value : parseInt(input.value);
  // Pass optionsFn directly so the picker re-evaluates options on every
  // search and reflects newly-added enemies/items/etc.
  const picker = createSearchableSelect(optionsFn, (id) => {
    input.value = id;
    input.dispatchEvent(new Event('change'));
  }, currentVal, (opts && opts.placeholder) || 'Search...');
  input.parentElement.appendChild(picker);
}

// Show a searchable picker dialog and return the selected ID via callback
function showPickerDialog(title, optionsFn, callback) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center';
  const dialog = document.createElement('div');
  dialog.style.cssText = 'background:#1a1820;border:1px solid #555;border-radius:6px;padding:12px;min-width:280px;max-height:400px;display:flex;flex-direction:column';
  const header = document.createElement('div');
  header.style.cssText = 'font-size:13px;color:#c8a86e;margin-bottom:8px;font-weight:bold';
  header.textContent = title;
  const searchInput = document.createElement('input');
  searchInput.type = 'text'; searchInput.placeholder = 'Type to search...';
  searchInput.style.cssText = 'width:100%;font-size:12px;padding:4px 6px;background:#12101a;color:#e0d8c8;border:1px solid #333;margin-bottom:6px;box-sizing:border-box';
  const listDiv = document.createElement('div');
  listDiv.style.cssText = 'overflow-y:auto;max-height:280px';
  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = 'Cancel'; cancelBtn.className = 'btn-pick';
  cancelBtn.style.cssText = 'margin-top:8px;align-self:flex-end';
  cancelBtn.addEventListener('click', () => document.body.removeChild(overlay));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) document.body.removeChild(overlay); });

  function renderList(filter) {
    listDiv.innerHTML = '';
    const lower = (filter || '').toLowerCase();
    const opts = optionsFn();
    let count = 0;
    for (const opt of opts) {
      if (lower && !opt.label.toLowerCase().includes(lower) && !String(opt.id).includes(lower)) continue;
      if (++count > 80) break;
      const row = document.createElement('div');
      row.style.cssText = 'padding:4px 8px;font-size:12px;cursor:pointer;color:#e0d8c8;border-bottom:1px solid #222';
      row.textContent = opt.label;
      row.addEventListener('click', () => { document.body.removeChild(overlay); callback(opt.id); });
      row.addEventListener('mouseenter', () => { row.style.background = '#333'; });
      row.addEventListener('mouseleave', () => { row.style.background = ''; });
      listDiv.appendChild(row);
    }
  }
  searchInput.addEventListener('input', () => renderList(searchInput.value));
  renderList('');
  dialog.append(header, searchInput, listDiv, cancelBtn);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  searchInput.focus();
}

function viewProjGroup() {
  const pgId = parseInt(document.getElementById('dmgProjGroup').value);
  if (pgId < 0) return;
  const group = getProjGroupById(pgId);
  if (!group) { alert('Projectile group ' + pgId + ' not found'); return; }
  selectedProjGroup = group;
  document.getElementById('itemDetail').style.display = 'none';
  showProjGroupDetail(group);
}

function closeProjGroup() {
  selectedProjGroup = null;
  document.getElementById('projGroupDetail').style.display = 'none';
  // If there is navigation history, restore the previous editing context
  if (navHistory.length > 0) {
    restoreNav();
    return;
  }
  if (selectedItem) {
    document.getElementById('itemDetail').style.display = 'block';
  }
}

function showProjGroupDetail(group) {
  const d = document.getElementById('projGroupDetail');
  d.style.display = 'block';
  document.getElementById('projGroupTitle').textContent = `Projectile Group ${group.projectileGroupId}`;
  document.getElementById('pgId').value = group.projectileGroupId;
  document.getElementById('pgSprite').value = group.spriteKey || '';
  document.getElementById('pgRow').value = group.row || 0;
  document.getElementById('pgCol').value = group.col || 0;
  document.getElementById('pgSpriteSize').value = group.spriteSize || 8;
  document.getElementById('pgSpriteHeight').value = group.spriteHeight || 0;
  refreshSpriteHeightHint('pgSpriteSize', 'pgSpriteHeight');
  document.getElementById('pgAngleOffset').value = group.angleOffset || '';

  const cvs = document.getElementById('pgPreviewCanvas');
  drawSpritePreview(cvs, group.spriteKey, group.row || 0, group.col || 0, group.spriteSize, group.spriteHeight);

  renderProjList(group);
}

function makeLabeledField(labelText, key, val, obj, dirtyKey) {
  const lbl = document.createElement('label');
  const span = document.createElement('span');
  span.textContent = labelText;
  lbl.appendChild(span);
  const inp = document.createElement('input');
  inp.type = key === 'angle' ? 'text' : 'number';
  inp.value = val != null ? val : '';
  if (key !== 'angle' && key !== 'flags') inp.step = 'any';
  inp.addEventListener('change', () => {
    if (key === 'angle') { obj[key] = inp.value; }
    else if (key === 'flags') { obj[key] = inp.value.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n)); }
    else { obj[key] = parseFloat(inp.value) || 0; }
    markDirty(dirtyKey);
  });
  lbl.appendChild(inp);
  return lbl;
}

function renderProjList(group) {
  const container = document.getElementById('pgProjectiles');
  container.innerHTML = '';
  if (!group.projectiles) return;

  group.projectiles.forEach((p, idx) => {
    // Row 1: Mode, Angle, Damage, Range, Speed, remove
    const row1 = document.createElement('div');
    row1.className = 'proj-row';

    const numBadge = document.createElement('span');
    numBadge.className = 'proj-num';
    numBadge.textContent = '#' + (idx + 1);

    const modeLbl = document.createElement('label');
    const modeSpan = document.createElement('span'); modeSpan.textContent = 'Mode';
    modeLbl.appendChild(modeSpan);
    const modeSelect = document.createElement('select');
    [0, 2].forEach(m => { const opt = new Option(POS_MODES[m] || m, m); opt.selected = p.positionMode === m; modeSelect.appendChild(opt); });
    modeSelect.addEventListener('change', () => { p.positionMode = parseInt(modeSelect.value); markDirty('projGroups'); });
    modeLbl.appendChild(modeSelect);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '\u00d7';
    removeBtn.addEventListener('click', () => { group.projectiles.splice(idx, 1); markDirty('projGroups'); renderProjList(group); });

    row1.append(numBadge, modeLbl,
      makeLabeledField('Angle', 'angle', p.angle, p, 'projGroups'),
      makeLabeledField('Damage', 'damage', p.damage, p, 'projGroups'),
      makeLabeledField('Range', 'range', p.range, p, 'projGroups'),
      makeLabeledField('Speed', 'magnitude', p.magnitude, p, 'projGroups'),
      removeBtn);
    container.appendChild(row1);

    // Row 2: Size, Amplitude, Frequency, Flags
    const row2 = document.createElement('div');
    row2.className = 'proj-row row2';
    row2.style.borderTop = 'none';
    row2.style.marginTop = '-4px';
    row2.style.paddingTop = '0';
    const spacer = document.createElement('span'); spacer.textContent = '';
    row2.append(spacer,
      makeLabeledField('Size', 'size', p.size, p, 'projGroups'),
      makeLabeledField('Amplitude', 'amplitude', p.amplitude, p, 'projGroups'),
      makeLabeledField('Frequency', 'frequency', p.frequency, p, 'projGroups'));
    container.appendChild(row2);
    const flagRow = document.createElement('div');
    flagRow.className = 'proj-row row2';
    flagRow.style.cssText = 'border-top:none;margin-top:-4px;padding:2px 6px';
    const flagLabel = document.createElement('span');
    flagLabel.style.cssText = 'font-size:10px;color:#aaa;margin-right:4px';
    flagLabel.textContent = 'Flags:';
    flagRow.append(flagLabel, createFlagCheckboxes(p.flags, (flags) => { p.flags = flags; markDirty('projGroups'); }));
    container.appendChild(flagRow);
    // Effects editor (on-hit status effects with durations)
    const effectRow = document.createElement('div');
    effectRow.className = 'proj-row row2';
    effectRow.style.cssText = 'border-top:none;margin-top:-4px;padding:2px 6px';
    const effectLabel = document.createElement('span');
    effectLabel.style.cssText = 'font-size:10px;color:#aaa;margin-right:4px';
    effectLabel.textContent = 'Effects:';
    effectRow.append(effectLabel, createEffectsEditor(p.effects, (effects) => { p.effects = effects; markDirty('projGroups'); }));
    container.appendChild(effectRow);
  });
}

function addProjectile() {
  if (!selectedProjGroup) return;
  if (!selectedProjGroup.projectiles) selectedProjGroup.projectiles = [];
  selectedProjGroup.projectiles.push({
    projectileId: selectedProjGroup.projectiles.length,
    positionMode: 0, angle: '0', range: 6, size: 8, magnitude: 5.0,
    damage: 10, amplitude: 0, frequency: 0, flags: [0, 10]
  });
  markDirty('projGroups');
  renderProjList(selectedProjGroup);
}

function applyProjGroup() {
  if (!selectedProjGroup) return;
  const g = getProjGroupById(selectedProjGroup.projectileGroupId);
  if (!g) return;
  g.spriteKey = document.getElementById('pgSprite').value;
  g.row = parseInt(document.getElementById('pgRow').value) || 0;
  g.col = parseInt(document.getElementById('pgCol').value) || 0;
  g.spriteSize = parseInt(document.getElementById('pgSpriteSize').value) || 8;
  g.spriteHeight = parseInt(document.getElementById('pgSpriteHeight').value) || 0;
  g.angleOffset = document.getElementById('pgAngleOffset').value || undefined;
  markDirty('projGroups');
  const cvs = document.getElementById('pgPreviewCanvas');
  drawSpritePreview(cvs, g.spriteKey, g.row, g.col, g.spriteSize, g.spriteHeight);
}

// ========== ENEMIES EDITOR ==========
function drawEnemySpritePreview(canvas, enemy) {
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const img = images[enemy.spriteKey];
    if (!img) return;
    const ss = enemy.spriteSize || 8;
    const sh = enemy.spriteHeight || ss;
    ctx.drawImage(img, (enemy.col || 0) * ss, (enemy.row || 0) * sh, ss, sh, 0, 0, canvas.width, canvas.height);
}

function renderEnemyList(filter) {
    const list = document.getElementById('enemyListView');
    list.innerHTML = '';
    const lower = (filter || '').toLowerCase();
    enemies.forEach(enemy => {
        if (lower && !enemy.name.toLowerCase().includes(lower) && !String(enemy.enemyId).includes(lower)) return;
        const row = document.createElement('div');
        row.className = 'tile-row' + (selectedEnemy && selectedEnemy.enemyId === enemy.enemyId ? ' selected' : '');
        const cvs = document.createElement('canvas'); cvs.width = 32; cvs.height = 32;
        drawEnemySpritePreview(cvs, enemy);
        const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = enemy.enemyId;
        const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = enemy.name;
        const info = document.createElement('span'); info.style.cssText = 'color:#888;font-size:11px';
        info.textContent = `HP:${enemy.health} XP:${enemy.xp}`;
        const phaseCount = document.createElement('span'); phaseCount.style.cssText = 'color:#8cf;font-size:10px';
        phaseCount.textContent = enemy.phases ? `${enemy.phases.length}P` : '';
        row.append(cvs, id, name, info, phaseCount);
        row.addEventListener('click', () => selectEnemy(enemy));
        list.appendChild(row);
    });
}

function selectEnemy(enemy) {
    selectedEnemy = enemy;
    document.getElementById('enemyListView').style.display = 'none';
    document.querySelector('#enemiesTab .tile-header').style.display = 'none';
    showEnemyDetail(enemy);
}

function deselectEnemy() {
    selectedEnemy = null;
    document.getElementById('enemyDetail').style.display = 'none';
    document.getElementById('enemyListView').style.display = '';
    document.querySelector('#enemiesTab .tile-header').style.display = '';
    renderEnemyList(document.getElementById('enemySearch').value);
}

function showEnemyDetail(enemy) {
    const d = document.getElementById('enemyDetail');
    d.style.display = 'block';
    document.getElementById('enemyTitle').textContent = `${enemy.name} (ID ${enemy.enemyId})`;
    document.getElementById('enemyId').value = enemy.enemyId;
    document.getElementById('enemyName').value = enemy.name || '';
    document.getElementById('enemySprite').value = enemy.spriteKey || '';
    document.getElementById('enemyRow').value = enemy.row || 0;
    document.getElementById('enemyCol').value = enemy.col || 0;
    document.getElementById('enemySpriteSize').value = enemy.spriteSize || 8;
    document.getElementById('enemySpriteHeight').value = enemy.spriteHeight || 0;
    refreshSpriteHeightHint('enemySpriteSize', 'enemySpriteHeight');
    document.getElementById('enemySize').value = enemy.size || 32;
    document.getElementById('enemyAttackId').value = enemy.attackId != null ? enemy.attackId : -1;
    // Show context for attackId: -1 = scripted, >= 0 = projectile group
    const atkId = enemy.attackId != null ? enemy.attackId : -1;
    const atkInfo = document.getElementById('attackIdInfo');
    const atkBtn = document.getElementById('editAttackIdBtn');
    if (atkId === -1) {
        atkInfo.textContent = '(Server-scripted attack)';
        atkInfo.style.color = '#c8a86e';
        atkBtn.style.display = 'none';
    } else {
        const pg = getProjGroupById(atkId);
        atkInfo.textContent = pg ? '(Proj Group exists)' : '(Group not found!)';
        atkInfo.style.color = pg ? '#4a4' : '#e44';
        atkBtn.style.display = 'inline-block';
    }
    document.getElementById('enemyXp').value = enemy.xp || 0;
    document.getElementById('enemyHealth').value = enemy.health || 0;
    document.getElementById('enemyMaxSpeed').value = enemy.maxSpeed || 0;
    document.getElementById('enemyChaseRange').value = enemy.chaseRange || 0;
    document.getElementById('enemyAttackRange').value = enemy.attackRange || 0;
    const s = enemy.stats || {};
    document.getElementById('eStatHp').value = s.hp || 0;
    document.getElementById('eStatMp').value = s.mp || 0;
    document.getElementById('eStatStr').value = s.str || 0;
    document.getElementById('eStatDef').value = s.def || 0;
    document.getElementById('eStatSpd').value = s.spd || 0;
    document.getElementById('eStatDex').value = s.dex || 0;
    document.getElementById('eStatVit').value = s.vit || 0;
    document.getElementById('eStatWis').value = s.wis || 0;
    updateEnemyPreview();
    renderEnemyLootSection(enemy);
    renderPhases(enemy);
}

function updateEnemyPreview() {
    if (!selectedEnemy) return;
    const cvs = document.getElementById('enemyPreviewCanvas');
    const spriteKey = document.getElementById('enemySprite').value;
    const row = parseInt(document.getElementById('enemyRow').value) || 0;
    const col = parseInt(document.getElementById('enemyCol').value) || 0;
    const ss = parseInt(document.getElementById('enemySpriteSize').value) || 8;
    const sh = parseInt(document.getElementById('enemySpriteHeight').value) || ss;
    const ctx = cvs.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    const img = images[spriteKey];
    if (img) ctx.drawImage(img, col * ss, row * sh, ss, sh, 0, 0, cvs.width, cvs.height);
    const sizeLabel = ss === sh ? `${ss}px` : `${ss}x${sh}px`;
    document.getElementById('enemyPreviewLabel').textContent = `[${spriteKey} @ r${row} c${col} ${sizeLabel}]`;
}

function applyEnemyDetail() {
    if (!selectedEnemy) return;
    const enemy = enemies.find(e => e.enemyId === selectedEnemy.enemyId);
    if (!enemy) return;
    enemy.name = document.getElementById('enemyName').value;
    enemy.spriteKey = document.getElementById('enemySprite').value;
    enemy.row = parseInt(document.getElementById('enemyRow').value) || 0;
    enemy.col = parseInt(document.getElementById('enemyCol').value) || 0;
    enemy.spriteSize = parseInt(document.getElementById('enemySpriteSize').value) || 8;
    enemy.spriteHeight = parseInt(document.getElementById('enemySpriteHeight').value) || 0;
    enemy.size = parseInt(document.getElementById('enemySize').value) || 32;
    enemy.attackId = parseInt(document.getElementById('enemyAttackId').value);
    enemy.xp = parseInt(document.getElementById('enemyXp').value) || 0;
    enemy.health = parseInt(document.getElementById('enemyHealth').value) || 0;
    enemy.maxSpeed = parseFloat(document.getElementById('enemyMaxSpeed').value) || 0;
    enemy.chaseRange = parseFloat(document.getElementById('enemyChaseRange').value) || 0;
    enemy.attackRange = parseFloat(document.getElementById('enemyAttackRange').value) || 0;
    if (!enemy.stats) enemy.stats = {};
    enemy.stats.hp = parseInt(document.getElementById('eStatHp').value) || 0;
    enemy.stats.mp = parseInt(document.getElementById('eStatMp').value) || 0;
    enemy.stats.str = parseInt(document.getElementById('eStatStr').value) || 0;
    enemy.stats.def = parseInt(document.getElementById('eStatDef').value) || 0;
    enemy.stats.spd = parseInt(document.getElementById('eStatSpd').value) || 0;
    enemy.stats.dex = parseInt(document.getElementById('eStatDex').value) || 0;
    enemy.stats.vit = parseInt(document.getElementById('eStatVit').value) || 0;
    enemy.stats.wis = parseInt(document.getElementById('eStatWis').value) || 0;
    selectedEnemy = enemy;
    markDirty('enemies');
    renderEnemyList(document.getElementById('enemySearch').value);
}

function addEnemy() {
    const maxId = enemies.reduce((max, e) => Math.max(max, e.enemyId), 0);
    const newEnemy = {
        enemyId: maxId + 1, name: 'New_Enemy_' + (maxId + 1),
        spriteKey: 'lofi_char.png', row: 0, col: 0, spriteSize: 8,
        size: 32, attackId: -1, xp: 100, health: 100,
        maxSpeed: 1.4, chaseRange: 390, attackRange: 210,
        stats: { hp: 100, def: 0, dex: 5 },
        phases: []
    };
    enemies.push(newEnemy);
    enemies.sort((a, b) => a.enemyId - b.enemyId);
    document.getElementById('enemyCount').textContent = enemies.length;
    markDirty('enemies');
    selectEnemy(newEnemy);
}

function deleteEnemy() {
    if (!selectedEnemy) return;
    if (!confirm(`Delete enemy ${selectedEnemy.enemyId} (${selectedEnemy.name})?`)) return;
    enemies = enemies.filter(e => e.enemyId !== selectedEnemy.enemyId);
    document.getElementById('enemyCount').textContent = enemies.length;
    selectedEnemy = null;
    deselectEnemy();
    markDirty('enemies');
}

// --- Phase Editor ---
const MOVEMENT_TYPES = ['CHASE','ORBIT','STRAFE','CHARGE','FLEE','WANDER','ANCHOR','FIGURE_EIGHT'];
const MOVEMENT_FIELDS = {
    CHASE: ['speed'],
    ORBIT: ['speed','radius','direction'],
    STRAFE: ['speed','preferredRange'],
    CHARGE: ['speed','chargeDistanceMin','pauseMs'],
    FLEE: ['speed','fleeRange'],
    WANDER: ['speed'],
    ANCHOR: ['speed','anchorRadius'],
    FIGURE_EIGHT: ['speed','radius'],
};

function makePhaseInput(label, value, onChange, type, step) {
    const lbl = document.createElement('label');
    lbl.textContent = label + ': ';
    const inp = document.createElement('input');
    inp.type = type || 'text';
    inp.value = value;
    if (step) inp.step = step;
    inp.addEventListener('change', () => { onChange(inp.value); markDirty('enemies'); });
    lbl.appendChild(inp);
    return lbl;
}

function renderPhases(enemy) {
    const container = document.getElementById('enemyPhases');
    container.innerHTML = '';
    if (!enemy.phases) enemy.phases = [];

    enemy.phases.forEach((phase, idx) => {
        const card = document.createElement('div');
        card.className = 'phase-card';

        // Header
        const header = document.createElement('div');
        header.className = 'phase-header';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'phase-name';
        nameSpan.textContent = '#' + (idx + 1) + ': ' + (phase.name || 'unnamed');
        const hpSpan = document.createElement('span');
        hpSpan.className = 'phase-hp';
        hpSpan.textContent = 'HP<=' + ((phase.hpThreshold || 1.0) * 100).toFixed(0) + '%';

        const actions = document.createElement('span');
        actions.className = 'phase-actions';
        if (idx > 0) {
            const up = document.createElement('button'); up.textContent = '\u25B2'; up.title = 'Move up';
            up.addEventListener('click', (e) => { e.stopPropagation(); enemy.phases.splice(idx - 1, 0, enemy.phases.splice(idx, 1)[0]); markDirty('enemies'); renderPhases(enemy); });
            actions.appendChild(up);
        }
        if (idx < enemy.phases.length - 1) {
            const dn = document.createElement('button'); dn.textContent = '\u25BC'; dn.title = 'Move down';
            dn.addEventListener('click', (e) => { e.stopPropagation(); enemy.phases.splice(idx + 1, 0, enemy.phases.splice(idx, 1)[0]); markDirty('enemies'); renderPhases(enemy); });
            actions.appendChild(dn);
        }
        const rm = document.createElement('button'); rm.textContent = '\u00D7'; rm.title = 'Remove';
        rm.addEventListener('click', (e) => { e.stopPropagation(); enemy.phases.splice(idx, 1); markDirty('enemies'); renderPhases(enemy); });
        actions.appendChild(rm);

        header.append(nameSpan, hpSpan, actions);
        header.addEventListener('click', () => card.classList.toggle('collapsed'));

        // Body
        const body = document.createElement('div');
        body.className = 'phase-body';

        // Phase name + threshold fields
        const topFields = document.createElement('div');
        topFields.className = 'phase-move-fields';
        topFields.appendChild(makePhaseInput('Name', phase.name || '', (v) => { phase.name = v; nameSpan.textContent = '#' + (idx+1) + ': ' + v; }, 'text'));
        topFields.appendChild(makePhaseInput('HP Threshold', phase.hpThreshold || 1.0, (v) => { phase.hpThreshold = parseFloat(v) || 1.0; hpSpan.textContent = 'HP<=' + (phase.hpThreshold*100).toFixed(0) + '%'; }, 'number', '0.01'));
        body.appendChild(topFields);

        // Movement editor
        renderMovementEditor(body, phase);

        // Attack patterns editor
        renderAttackPatternsEditor(body, phase, enemy);

        card.append(header, body);
        container.appendChild(card);
    });
}

function renderMovementEditor(body, phase) {
    const h = document.createElement('h5'); h.textContent = 'Movement';
    body.appendChild(h);

    if (!phase.movement) phase.movement = { type: 'CHASE', speed: 1.4 };
    const mov = phase.movement;

    const wrap = document.createElement('div');
    wrap.className = 'phase-move-fields';

    // Type dropdown
    const typeLbl = document.createElement('label');
    typeLbl.textContent = 'Type: ';
    const typeSel = document.createElement('select');
    MOVEMENT_TYPES.forEach(t => { const o = new Option(t, t); o.selected = mov.type === t; typeSel.appendChild(o); });
    typeLbl.appendChild(typeSel);
    wrap.appendChild(typeLbl);

    const fieldsDiv = document.createElement('div');
    fieldsDiv.className = 'phase-move-fields';
    fieldsDiv.style.gridColumn = '1 / -1';

    function rebuildFields() {
        fieldsDiv.innerHTML = '';
        const fields = MOVEMENT_FIELDS[mov.type] || ['speed'];
        fields.forEach(f => {
            if (f === 'direction') {
                const lbl = document.createElement('label'); lbl.textContent = 'Direction: ';
                const sel = document.createElement('select');
                ['CW','CCW'].forEach(d => { const o = new Option(d,d); o.selected = mov.direction === d; sel.appendChild(o); });
                sel.addEventListener('change', () => { mov.direction = sel.value; markDirty('enemies'); });
                lbl.appendChild(sel);
                fieldsDiv.appendChild(lbl);
            } else {
                fieldsDiv.appendChild(makePhaseInput(f, mov[f] != null ? mov[f] : 0, (v) => { mov[f] = parseFloat(v) || 0; }, 'number', '0.1'));
            }
        });
    }

    typeSel.addEventListener('change', () => { mov.type = typeSel.value; markDirty('enemies'); rebuildFields(); });
    rebuildFields();
    wrap.appendChild(fieldsDiv);
    body.appendChild(wrap);
}

// Navigate to the Projectiles tab and open a specific group by ID
function navigateToProjGroup(pgId) {
    const group = getProjGroupById(pgId);
    if (!group) { alert('Projectile group ' + pgId + ' not found'); return; }
    // Save current editing context so back button returns here
    if (activeTab === 'enemies' && selectedEnemy) {
        pushNav({ tab: 'enemies', enemyId: selectedEnemy.enemyId });
    } else if (activeTab === 'items' && selectedItem) {
        pushNav({ tab: 'items', itemId: selectedItem.itemId });
    }
    switchTab('projgroups');
    selectPgTab(group);
}

function renderAttackPatternsEditor(body, phase, enemy) {
    const h = document.createElement('h5'); h.textContent = 'Attacks';
    body.appendChild(h);

    if (!phase.attacks) phase.attacks = [];
    const container = document.createElement('div');

    phase.attacks.forEach((atk, atkIdx) => {
        const row = document.createElement('div');
        row.className = 'attack-row';
        const badge = document.createElement('span'); badge.style.cssText = 'color:#c8a86e;font-weight:600';
        badge.textContent = '#' + (atkIdx + 1);

        function mkField(label, key, width, step) {
            const lbl = document.createElement('label'); lbl.textContent = label;
            const inp = document.createElement('input'); inp.type = 'number';
            inp.value = atk[key] != null ? atk[key] : '';
            inp.style.width = Math.max(70, Math.floor((width || 50) * 1.5)) + 'px';
            if (step) inp.step = step;
            inp.addEventListener('change', () => { atk[key] = parseFloat(inp.value) || 0; markDirty('enemies'); });
            lbl.appendChild(inp);
            return lbl;
        }

        const predLbl = document.createElement('label'); predLbl.textContent = 'Pred ';
        const predCb = document.createElement('input'); predCb.type = 'checkbox'; predCb.checked = !!atk.predictive;
        predCb.addEventListener('change', () => { atk.predictive = predCb.checked; markDirty('enemies'); });
        predLbl.appendChild(predCb);

        // Mirror checkbox
        const mirrorLbl = document.createElement('label'); mirrorLbl.textContent = 'Mirror ';
        const mirrorCb = document.createElement('input'); mirrorCb.type = 'checkbox'; mirrorCb.checked = !!atk.mirror;
        mirrorCb.addEventListener('change', () => { atk.mirror = mirrorCb.checked; markDirty('enemies'); });
        mirrorLbl.appendChild(mirrorCb);

        // AimMode dropdown
        const aimLbl = document.createElement('label'); aimLbl.textContent = 'Aim ';
        const aimSel = document.createElement('select');
        aimSel.style.cssText = 'width:70px;font-size:11px';
        ['PLAYER','RING','FIXED'].forEach(m => {
            const opt = document.createElement('option'); opt.value = m; opt.textContent = m;
            if ((atk.aimMode || 'PLAYER') === m) opt.selected = true;
            aimSel.appendChild(opt);
        });
        aimSel.addEventListener('change', () => { atk.aimMode = aimSel.value; markDirty('enemies'); });
        aimLbl.appendChild(aimSel);

        const rmBtn = document.createElement('button'); rmBtn.className = 'tg-remove'; rmBtn.textContent = '\u00D7';
        rmBtn.addEventListener('click', () => { phase.attacks.splice(atkIdx, 1); markDirty('enemies'); renderPhases(enemy); });

        // PG field with searchable dropdown + "Edit" link
        const pgWrapper = document.createElement('div');
        pgWrapper.style.cssText = 'display:flex;align-items:flex-end;gap:4px';
        const pgLabel = document.createElement('span');
        pgLabel.style.cssText = 'font-size:11px;color:#aaa';
        pgLabel.textContent = 'PG:';
        pgWrapper.appendChild(pgLabel);
        pgWrapper.appendChild(createSearchableSelect(projGroupOptions(), (id) => {
          atk.projectileGroupId = id; markDirty('enemies');
        }, atk.projectileGroupId, 'Proj Group...'));
        const editPgBtn = document.createElement('button');
        editPgBtn.className = 'btn-pick';
        editPgBtn.textContent = 'Edit';
        editPgBtn.style.cssText = 'font-size:10px;padding:2px 6px;height:22px';
        editPgBtn.addEventListener('click', () => navigateToProjGroup(atk.projectileGroupId));
        pgWrapper.appendChild(editPgBtn);

        row.append(badge,
            pgWrapper,
            mkField('Cooldown:', 'cooldownMs', 50),
            mkField('Burst:', 'burstCount', 35),
            mkField('Burst Delay:', 'burstDelayMs', 42),
            mkField('Angle Offset:', 'angleOffsetPerBurst', 42),
            mkField('Min Range:', 'minRange', 42),
            mkField('Max Range:', 'maxRange', 45),
            mkField('Shots:', 'shotCount', 35),
            mkField('Spread:', 'spreadAngle', 45, '0.01'),
            mkField('Src Noise:', 'sourceNoise', 45),
            aimLbl, predLbl, mirrorLbl, rmBtn
        );
        container.appendChild(row);
    });

    const addBtn = document.createElement('button'); addBtn.className = 'btn-add';
    addBtn.textContent = '+ Attack'; addBtn.style.cssText = 'margin-top:3px;font-size:11px';
    addBtn.addEventListener('click', () => {
        phase.attacks.push({ projectileGroupId: 0, cooldownMs: 1000, burstCount: 1, burstDelayMs: 100, aimMode: 'PLAYER', shotCount: 1, spreadAngle: 0, mirror: false, sourceNoise: 0 });
        markDirty('enemies');
        renderPhases(enemy);
    });
    container.appendChild(addBtn);
    body.appendChild(container);
}

function addPhase() {
    if (!selectedEnemy) return;
    if (!selectedEnemy.phases) selectedEnemy.phases = [];
    selectedEnemy.phases.push({
        name: 'phase_' + (selectedEnemy.phases.length + 1),
        hpThreshold: selectedEnemy.phases.length === 0 ? 1.0 : 0.5,
        movement: { type: 'CHASE', speed: 1.4 },
        attacks: []
    });
    markDirty('enemies');
    renderPhases(selectedEnemy);
}

// ========== PROJECTILE GROUPS TAB ==========
let selectedPgTab = null;

function renderPgTabList(filter) {
  const list = document.getElementById('pgListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  document.getElementById('pgCount').textContent = projGroups.length;
  projGroups.forEach(group => {
    const idStr = String(group.projectileGroupId);
    const key = (group.spriteKey || '') + ' r' + (group.row||0) + ' c' + (group.col||0);
    if (lower && !idStr.includes(lower) && !key.toLowerCase().includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedPgTab && selectedPgTab.projectileGroupId === group.projectileGroupId ? ' selected' : '');
    const cvs = document.createElement('canvas'); cvs.width = 32; cvs.height = 32;
    drawSpritePreview(cvs, group.spriteKey, group.row || 0, group.col || 0, group.spriteSize, group.spriteHeight);
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = group.projectileGroupId;
    const info = document.createElement('span'); info.className = 'tile-name';
    info.textContent = (group.spriteKey || '?') + ' r' + (group.row||0) + 'c' + (group.col||0);
    const projCount = document.createElement('span'); projCount.style.cssText = 'color:#8cf;font-size:10px';
    projCount.textContent = (group.projectiles ? group.projectiles.length : 0) + ' proj';
    const ao = document.createElement('span'); ao.style.cssText = 'color:#888;font-size:10px';
    ao.textContent = group.angleOffset ? group.angleOffset : '';
    row.append(cvs, id, info, projCount, ao);
    row.addEventListener('click', () => selectPgTab(group));
    list.appendChild(row);
  });
}

function selectPgTab(group) {
  selectedPgTab = group;
  document.getElementById('pgListView').style.display = 'none';
  document.querySelector('#projgroupsTab .tile-header').style.display = 'none';
  showPgTabDetail(group);
}

function deselectPgTab() {
  selectedPgTab = null;
  document.getElementById('pgDetail').style.display = 'none';
  // If there is navigation history, restore the previous editing context
  if (navHistory.length > 0) {
    restoreNav();
    return;
  }
  document.getElementById('pgListView').style.display = '';
  document.querySelector('#projgroupsTab .tile-header').style.display = '';
  renderPgTabList(document.getElementById('pgSearch').value);
}

function showPgTabDetail(group) {
  const d = document.getElementById('pgDetail');
  d.style.display = 'block';
  document.getElementById('pgDetailTitle').textContent = 'Projectile Group ' + group.projectileGroupId;
  document.getElementById('pgDetailId').value = group.projectileGroupId;
  document.getElementById('pgDetailSprite').value = group.spriteKey || '';
  document.getElementById('pgDetailRow').value = group.row || 0;
  document.getElementById('pgDetailCol').value = group.col || 0;
  document.getElementById('pgDetailSpriteSize').value = group.spriteSize || 8;
  document.getElementById('pgDetailSpriteHeight').value = group.spriteHeight || 0;
  refreshSpriteHeightHint('pgDetailSpriteSize', 'pgDetailSpriteHeight');
  document.getElementById('pgDetailAngleOffset').value = group.angleOffset || '';
  updatePgTabPreview();
  renderPgTabProjList(group);
}

function updatePgTabPreview() {
  if (!selectedPgTab) return;
  const cvs = document.getElementById('pgDetailPreview');
  const spriteKey = document.getElementById('pgDetailSprite').value;
  const row = parseInt(document.getElementById('pgDetailRow').value) || 0;
  const col = parseInt(document.getElementById('pgDetailCol').value) || 0;
  const ss = parseInt(document.getElementById('pgDetailSpriteSize').value) || 8;
  const shRaw = parseInt(document.getElementById('pgDetailSpriteHeight').value) || 0;
  drawSpritePreview(cvs, spriteKey, row, col, ss, shRaw || ss);
  const sizeLbl = (shRaw && shRaw !== ss) ? `${ss}x${shRaw}px` : `${ss}px`;
  document.getElementById('pgDetailPreviewLabel').textContent = `[${spriteKey} @ r${row} c${col} ${sizeLbl}]`;
}

function renderPgTabProjList(group) {
  const container = document.getElementById('pgDetailProjectiles');
  container.innerHTML = '';
  if (!group.projectiles) return;

  group.projectiles.forEach((p, idx) => {
    const numBadge = document.createElement('span');
    numBadge.className = 'proj-num';
    numBadge.textContent = '#' + (idx + 1);

    const modeLbl = document.createElement('label');
    const modeSpan = document.createElement('span'); modeSpan.textContent = 'Mode';
    modeLbl.appendChild(modeSpan);
    const modeSelect = document.createElement('select');
    [0, 2].forEach(m => { const opt = new Option(POS_MODES[m] || m, m); opt.selected = p.positionMode === m; modeSelect.appendChild(opt); });
    modeSelect.addEventListener('change', () => { p.positionMode = parseInt(modeSelect.value); markDirty('projGroups'); });
    modeLbl.appendChild(modeSelect);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '\u00d7';
    removeBtn.addEventListener('click', () => { group.projectiles.splice(idx, 1); markDirty('projGroups'); renderPgTabProjList(group); });

    const row1 = document.createElement('div');
    row1.className = 'proj-row';
    row1.append(numBadge, modeLbl,
      makeLabeledField('Angle', 'angle', p.angle, p, 'projGroups'),
      makeLabeledField('Damage', 'damage', p.damage, p, 'projGroups'),
      makeLabeledField('Range', 'range', p.range, p, 'projGroups'),
      makeLabeledField('Speed', 'magnitude', p.magnitude, p, 'projGroups'),
      removeBtn);
    container.appendChild(row1);

    const row2 = document.createElement('div');
    row2.className = 'proj-row row2';
    row2.style.borderTop = 'none'; row2.style.marginTop = '-4px'; row2.style.paddingTop = '0';
    const spacer = document.createElement('span');
    row2.append(spacer,
      makeLabeledField('Size', 'size', p.size, p, 'projGroups'),
      makeLabeledField('Amplitude', 'amplitude', p.amplitude, p, 'projGroups'),
      makeLabeledField('Frequency', 'frequency', p.frequency, p, 'projGroups'));
    container.appendChild(row2);
    const flagRow = document.createElement('div');
    flagRow.className = 'proj-row row2';
    flagRow.style.cssText = 'border-top:none;margin-top:-4px;padding:2px 6px';
    const flagLabel = document.createElement('span');
    flagLabel.style.cssText = 'font-size:10px;color:#aaa;margin-right:4px';
    flagLabel.textContent = 'Flags:';
    flagRow.append(flagLabel, createFlagCheckboxes(p.flags, (flags) => { p.flags = flags; markDirty('projGroups'); }));
    container.appendChild(flagRow);
    // Effects editor (on-hit status effects with durations)
    const effectRow = document.createElement('div');
    effectRow.className = 'proj-row row2';
    effectRow.style.cssText = 'border-top:none;margin-top:-4px;padding:2px 6px';
    const effectLabel = document.createElement('span');
    effectLabel.style.cssText = 'font-size:10px;color:#aaa;margin-right:4px';
    effectLabel.textContent = 'Effects:';
    effectRow.append(effectLabel, createEffectsEditor(p.effects, (effects) => { p.effects = effects; markDirty('projGroups'); }));
    container.appendChild(effectRow);
  });
}

function applyPgTabDetail() {
  if (!selectedPgTab) return;
  const g = getProjGroupById(selectedPgTab.projectileGroupId);
  if (!g) return;
  g.spriteKey = document.getElementById('pgDetailSprite').value;
  g.row = parseInt(document.getElementById('pgDetailRow').value) || 0;
  g.col = parseInt(document.getElementById('pgDetailCol').value) || 0;
  g.spriteSize = parseInt(document.getElementById('pgDetailSpriteSize').value) || 8;
  g.spriteHeight = parseInt(document.getElementById('pgDetailSpriteHeight').value) || 0;
  g.angleOffset = document.getElementById('pgDetailAngleOffset').value || undefined;
  markDirty('projGroups');
  updatePgTabPreview();
  renderPgTabList(document.getElementById('pgSearch').value);
}

function addPgTab() {
  const maxId = projGroups.reduce((max, g) => Math.max(max, g.projectileGroupId), 0);
  const newGroup = {
    projectileGroupId: maxId + 1, row: 0, col: 0,
    spriteKey: 'rotmg-projectiles.png', angleOffset: '0',
    projectiles: [{ projectileId: maxId + 1, positionMode: 0, angle: '0', range: 150, size: 16, magnitude: 5.0, damage: 25, amplitude: 0, frequency: 0, flags: [0] }]
  };
  projGroups.push(newGroup);
  projGroups.sort((a, b) => a.projectileGroupId - b.projectileGroupId);
  markDirty('projGroups');
  selectPgTab(newGroup);
}

function deletePgTab() {
  if (!selectedPgTab) return;
  if (!confirm('Delete projectile group ' + selectedPgTab.projectileGroupId + '?')) return;
  projGroups = projGroups.filter(g => g.projectileGroupId !== selectedPgTab.projectileGroupId);
  selectedPgTab = null;
  deselectPgTab();
  markDirty('projGroups');
}

function addPgTabProjectile() {
  if (!selectedPgTab) return;
  if (!selectedPgTab.projectiles) selectedPgTab.projectiles = [];
  selectedPgTab.projectiles.push({
    projectileId: selectedPgTab.projectileGroupId, positionMode: 0, angle: '0',
    range: 150, size: 16, magnitude: 5.0, damage: 25, amplitude: 0, frequency: 0, flags: [0]
  });
  markDirty('projGroups');
  renderPgTabProjList(selectedPgTab);
}

// ========== MAPS EDITOR ==========
const MAP_TILE_PX = 16; // pixel size per cell on the map canvas

function getMapType(m) {
  if (m.data) return 'static';
  if (m.dungeonId >= 0 && m.dungeonParams) return 'dungeon';
  if (m.terrainId >= 0) return 'terrain';
  return 'unknown';
}

// Resize a static map in-place. Existing tiles are anchored to the
// upper-left (row 0, col 0). When the new dimensions are larger, rows/cols
// are padded with 0s on the right and south. When smaller, rows/cols are
// truncated from the right and south. Static spawns / portals / spawn
// points are NOT auto-removed when shrinking; if any fall outside the new
// bounds a warning is shown so the user can clean them up manually.
function resizeMap(m, newW, newH) {
  newW = Math.max(1, Math.floor(newW));
  newH = Math.max(1, Math.floor(newH));
  if (!m.data) return;  // not a static map
  for (const layerKey of Object.keys(m.data)) {
    const grid = m.data[layerKey];
    if (!Array.isArray(grid)) continue;
    // Resize each surviving row's column count.
    for (let r = 0; r < Math.min(grid.length, newH); r++) {
      const row = grid[r] || [];
      if (row.length > newW) {
        grid[r] = row.slice(0, newW);
      } else if (row.length < newW) {
        const padded = row.slice();
        while (padded.length < newW) padded.push(0);
        grid[r] = padded;
      }
    }
    // Truncate or pad rows.
    if (grid.length > newH) {
      grid.length = newH;
    } else {
      while (grid.length < newH) {
        grid.push(new Array(newW).fill(0));
      }
    }
  }
  m.width = newW;
  m.height = newH;
}

function promptResizeMap() {
  const m = selectedMap;
  if (!m || !m.data) return;
  const widthStr = window.prompt(`Map width (tiles): current ${m.width}`, String(m.width));
  if (widthStr === null) return;
  const heightStr = window.prompt(`Map height (tiles): current ${m.height}`, String(m.height));
  if (heightStr === null) return;
  const newW = Math.max(1, parseInt(widthStr) || m.width);
  const newH = Math.max(1, parseInt(heightStr) || m.height);
  if (newW === m.width && newH === m.height) return;
  const shrinking = newW < m.width || newH < m.height;
  if (shrinking) {
    if (!window.confirm(`Shrink ${m.width}x${m.height} → ${newW}x${newH}? Tiles to the right of x=${newW} and south of y=${newH} will be discarded.`)) return;
  }
  const tileSize = m.tileSize || 32;
  const newPixW = newW * tileSize;
  const newPixH = newH * tileSize;
  resizeMap(m, newW, newH);
  // Surface out-of-bounds static items so the user knows to clean them up.
  if (shrinking) {
    const oob = [];
    const countOut = (arr, xKey, yKey, label) => {
      if (!Array.isArray(arr)) return;
      const n = arr.filter(e => e && (e[xKey] >= newPixW || e[yKey] >= newPixH)).length;
      if (n > 0) oob.push(`${n} ${label}`);
    };
    countOut(m.staticSpawns, 'x', 'y', 'enemy spawn(s)');
    countOut(m.staticPortals, 'x', 'y', 'portal(s)');
    countOut(m.staticSetPieces, 'x', 'y', 'setpiece(s)');
    if (Array.isArray(m.spawnPoints)) {
      const n = m.spawnPoints.filter(p => Array.isArray(p) && (p[0] >= newPixW || p[1] >= newPixH)).length;
      if (n > 0) oob.push(`${n} player spawn point(s)`);
    }
    if (oob.length > 0) {
      window.alert('Resize complete. Out-of-bounds items kept in data (clean up manually if no longer needed):\n  ' + oob.join('\n  '));
    }
  }
  markDirty('maps');
  document.getElementById('mapInfo').textContent = `${m.width}x${m.height}, tileSize: ${m.tileSize}`;
  renderMapCanvas();
  renderMapList(document.getElementById('mapSearch').value);
}

// Rename the selected map. addMap() seeds new maps with "New_Map_<id>" and
// there was no editor path to change that — every map ended up shipping with
// the auto-name unless someone edited maps.json by hand. The name is the only
// human-readable identifier in the list view + party "different realm"
// indicators, so keeping it editable from here is small but high-impact.
function promptRenameMap() {
  const m = selectedMap;
  if (!m) return;
  const current = m.mapName || '';
  const nextRaw = window.prompt(`Rename map (ID ${m.mapId})`, current);
  if (nextRaw === null) return;            // user cancelled
  const next = nextRaw.trim();
  if (!next) { window.alert('Map name cannot be empty.'); return; }
  if (next === current) return;            // no-op
  // Block duplicate names — collisions silently break any lookup that
  // resolves by mapName (e.g. portal targetNodeId mapping in setpieces).
  const clash = maps.find(x => x.mapId !== m.mapId
                              && (x.mapName || '').toLowerCase() === next.toLowerCase());
  if (clash) {
    window.alert(`Another map already uses that name (ID ${clash.mapId}). Pick a unique name.`);
    return;
  }
  m.mapName = next;
  // Sync the live `maps` array entry too — selectedMap is the same reference
  // in current code, but a future refactor that clones into selectedMap
  // would silently desync without this find().
  const live = maps.find(x => x.mapId === m.mapId);
  if (live && live !== m) live.mapName = next;
  markDirty('maps');
  document.getElementById('mapTitle').textContent = `${m.mapName} (ID ${m.mapId})`;
  renderMapList(document.getElementById('mapSearch').value);
}

function addMap() {
  // Prompt for dimensions
  const widthStr = window.prompt('Map width (tiles):', '32');
  if (widthStr === null) return;
  const heightStr = window.prompt('Map height (tiles):', widthStr);
  if (heightStr === null) return;
  const w = Math.max(1, parseInt(widthStr) || 32);
  const h = Math.max(1, parseInt(heightStr) || 32);
  const maxId = maps.reduce((max, m) => Math.max(max, m.mapId), 0);
  // Build layer data as object with 2D arrays (layer "0" = base, "1" = collision)
  const layer0 = [];
  const layer1 = [];
  for (let r = 0; r < h; r++) {
    layer0.push(new Array(w).fill(0));
    layer1.push(new Array(w).fill(0));
  }
  const newMap = {
    mapId: maxId + 1, mapName: 'New_Map_' + (maxId + 1),
    width: w, height: h, tileSize: 32,
    data: { "0": layer0, "1": layer1 }
  };
  maps.push(newMap);
  maps.sort((a, b) => a.mapId - b.mapId);
  document.getElementById('mapCount').textContent = maps.length;
  markDirty('maps');
  selectMap(newMap);
}

function renderMapList(filter = '') {
  const list = document.getElementById('mapListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  maps.forEach(m => {
    if (lower && !m.mapName.toLowerCase().includes(lower) && !String(m.mapId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedMap && selectedMap.mapId === m.mapId ? ' selected' : '');
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = m.mapId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = m.mapName;
    const type = getMapType(m);
    const badge = document.createElement('span');
    badge.className = 'map-type-badge map-type-' + type;
    badge.textContent = type;
    const dims = document.createElement('span'); dims.style.cssText = 'color:#888;font-size:11px';
    dims.textContent = `${m.width}x${m.height}`;
    row.append(id, name, badge, dims);
    row.addEventListener('click', () => selectMap(m));
    list.appendChild(row);
  });
}

function selectMap(m) {
  selectedMap = m;
  mapBrushTileId = -1;
  document.getElementById('mapListView').style.display = 'none';
  document.querySelector('#mapsTab .tile-header').style.display = 'none';
  showMapDetail(m);
}

function deselectMap() {
  selectedMap = null;
  document.getElementById('mapDetail').style.display = 'none';
  document.getElementById('mapListView').style.display = '';
  document.querySelector('#mapsTab .tile-header').style.display = '';
  renderMapList(document.getElementById('mapSearch').value);
}

function showMapDetail(m) {
  const detail = document.getElementById('mapDetail');
  detail.style.display = 'flex';
  document.getElementById('mapTitle').textContent = `${m.mapName} (ID ${m.mapId})`;
  document.getElementById('mapInfo').textContent = `${m.width}x${m.height}, tileSize: ${m.tileSize}`;

  const type = getMapType(m);
  const dungeonEditor = document.getElementById('dungeonParamsEditor');
  const staticEditor = document.getElementById('staticMapEditor');
  const resizeBtn = document.getElementById('mapResizeBtn');

  dungeonEditor.style.display = 'none';
  staticEditor.style.display = 'none';
  if (resizeBtn) resizeBtn.style.display = (type === 'static') ? '' : 'none';

  if (type === 'static') {
    staticEditor.style.display = 'flex';
    staticEditor.style.flexDirection = 'column';
    staticEditor.style.flex = '1';
    staticEditor.style.minHeight = '0';
    updateMapBrushInfo();
    renderMapCanvas();
    renderStaticSpawnList();
    renderSpawnPointList();
    renderStaticPortalList();
    renderStaticSetPieceList();
    cancelPlaceEnemy();
    cancelPlaceSetPiece();
  } else if (type === 'dungeon') {
    dungeonEditor.style.display = 'block';
    showDungeonParams(m);
  } else if (type === 'terrain') {
    const terrain = terrains.find(t => t.terrainId === m.terrainId);
    document.getElementById('mapInfo').textContent += ` | Terrain: ${terrain ? terrain.name : m.terrainId} (edit in Terrains tab)`;
  }
}

// ---- Dungeon params editor ----
function showDungeonParams(m) {
  const dp = m.dungeonParams || {};
  document.getElementById('dpMinRooms').value = dp.minRooms || 10;
  document.getElementById('dpMaxRooms').value = dp.maxRooms || 20;
  document.getElementById('dpMinRoomW').value = dp.minRoomWidth || 6;
  document.getElementById('dpMaxRoomW').value = dp.maxRoomWidth || 14;
  document.getElementById('dpMinRoomH').value = dp.minRoomHeight || 6;
  document.getElementById('dpMaxRoomH').value = dp.maxRoomHeight || 14;
  document.getElementById('dpWallTile').value = dp.wallTileId || 0;
  document.getElementById('dpBossEnemy').value = dp.bossEnemyId != null ? dp.bossEnemyId : -1;
  updateDpWallTilePreview();
  updateDpBossEnemyPreview();

  const shapes = dp.shapeTemplates || [];
  document.querySelectorAll('#dpShapes input').forEach(cb => {
    cb.checked = shapes.includes(cb.value);
  });
  const halls = dp.hallwayStyles || [];
  document.querySelectorAll('#dpHalls input').forEach(cb => {
    cb.checked = halls.includes(cb.value);
  });

  renderDungeonFloorTiles(dp);
}

function renderDungeonFloorTiles(dp) {
  const container = document.getElementById('dpFloorTiles');
  container.innerHTML = '';
  const floorIds = dp.floorTileIds || [];
  floorIds.forEach((tileId, idx) => {
    const tile = getTileById(tileId);
    const row = document.createElement('div');
    row.className = 'tg-tile-row';
    const cvs = document.createElement('canvas'); cvs.width = 24; cvs.height = 24;
    if (tile) drawTilePreview(cvs, tile);
    const idSpan = document.createElement('span'); idSpan.className = 'tile-id'; idSpan.textContent = tileId;
    const nameSpan = document.createElement('span'); nameSpan.className = 'tg-name';
    nameSpan.textContent = tile ? tile.name : '(unknown)';
    const replaceBtn = document.createElement('button');
    replaceBtn.className = 'btn-add'; replaceBtn.textContent = 'Replace';
    replaceBtn.style.cssText = 'padding:2px 8px;font-size:11px';
    replaceBtn.addEventListener('click', () => {
      openTilePicker((newId) => {
        floorIds[idx] = newId;
        markDirty('maps');
        renderDungeonFloorTiles(dp);
      });
    });
    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '\u00d7';
    removeBtn.addEventListener('click', () => {
      floorIds.splice(idx, 1);
      markDirty('maps');
      renderDungeonFloorTiles(dp);
    });
    row.append(cvs, idSpan, nameSpan, replaceBtn, removeBtn);
    container.appendChild(row);
  });
}

function updateDpWallTilePreview() {
  const cvs = document.getElementById('dpWallTilePreview');
  const tileId = parseInt(document.getElementById('dpWallTile').value);
  const tile = getTileById(tileId);
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, cvs.width, cvs.height);
  if (tile) drawTilePreview(cvs, tile);
}

function updateDpBossEnemyPreview() {
  const cvs = document.getElementById('dpBossEnemyPreview');
  const enemyId = parseInt(document.getElementById('dpBossEnemy').value);
  const enemy = enemies.find(e => e.enemyId === enemyId);
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, cvs.width, cvs.height);
  if (enemy) drawEnemySpritePreview(cvs, enemy);
}

function applyDungeonParams() {
  if (!selectedMap) return;
  const m = maps.find(x => x.mapId === selectedMap.mapId);
  if (!m) return;
  if (!m.dungeonParams) m.dungeonParams = {};
  const dp = m.dungeonParams;
  dp.minRooms = parseInt(document.getElementById('dpMinRooms').value) || 10;
  dp.maxRooms = parseInt(document.getElementById('dpMaxRooms').value) || 20;
  dp.minRoomWidth = parseInt(document.getElementById('dpMinRoomW').value) || 6;
  dp.maxRoomWidth = parseInt(document.getElementById('dpMaxRoomW').value) || 14;
  dp.minRoomHeight = parseInt(document.getElementById('dpMinRoomH').value) || 6;
  dp.maxRoomHeight = parseInt(document.getElementById('dpMaxRoomH').value) || 14;
  dp.wallTileId = parseInt(document.getElementById('dpWallTile').value) || 0;
  const boss = parseInt(document.getElementById('dpBossEnemy').value);
  if (boss >= 0) dp.bossEnemyId = boss;
  else delete dp.bossEnemyId;

  dp.shapeTemplates = [];
  document.querySelectorAll('#dpShapes input:checked').forEach(cb => dp.shapeTemplates.push(cb.value));
  dp.hallwayStyles = [];
  document.querySelectorAll('#dpHalls input:checked').forEach(cb => dp.hallwayStyles.push(cb.value));
  if (dp.hallwayStyles.length === 0) delete dp.hallwayStyles;

  markDirty('maps');
}

function addDungeonFloorTile() {
  if (!selectedMap || !selectedMap.dungeonParams) return;
  openTilePicker((tileId) => {
    if (!selectedMap.dungeonParams.floorTileIds) selectedMap.dungeonParams.floorTileIds = [];
    if (selectedMap.dungeonParams.floorTileIds.includes(tileId)) { alert('Tile already in floor list'); return; }
    selectedMap.dungeonParams.floorTileIds.push(tileId);
    markDirty('maps');
    renderDungeonFloorTiles(selectedMap.dungeonParams);
  });
}

// ---- Static map layer canvas editor ----
function getMapLayer() {
  return document.getElementById('mapLayerSelect').value;
}

function updateMapBrushInfo() {
  const info = document.getElementById('mapBrushInfo');
  if (mapBrushTileId < 0) {
    info.innerHTML = 'Brush: (none)';
  } else {
    const tile = getTileById(mapBrushTileId);
    const cvs = document.createElement('canvas'); cvs.width = 20; cvs.height = 20;
    if (tile) drawTilePreview(cvs, tile);
    info.innerHTML = '';
    info.appendChild(document.createTextNode('Brush: '));
    info.appendChild(cvs);
    info.appendChild(document.createTextNode(` ${tile ? tile.name : mapBrushTileId}`));
  }
}

function renderMapCanvas() {
  if (!selectedMap || !selectedMap.data) return;
  const m = selectedMap;
  const layer = getMapLayer();
  const layerData = m.data[layer];
  if (!layerData) return;

  const w = m.width * MAP_TILE_PX;
  const h = m.height * MAP_TILE_PX;
  const canvas = document.getElementById('mapCanvas');
  const overlay = document.getElementById('mapOverlayCanvas');
  canvas.width = w; canvas.height = h;
  overlay.width = w; overlay.height = h;

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, w, h);

  // Draw base layer always
  const baseData = m.data['0'];
  if (baseData) {
    for (let r = 0; r < m.height && r < baseData.length; r++) {
      for (let c = 0; c < m.width && c < baseData[r].length; c++) {
        const tileId = baseData[r][c];
        const tile = getTileById(tileId);
        if (tile) {
          const img = images[tile.spriteKey];
          if (img) {
            const ss = tile.size || 32;
            // Use spriteKey's native tile size for source coords
            const srcSize = gridSize;
            ctx.drawImage(img, tile.col * srcSize, tile.row * srcSize, srcSize, srcSize,
              c * MAP_TILE_PX, r * MAP_TILE_PX, MAP_TILE_PX, MAP_TILE_PX);
          }
        }
      }
    }
  }

  // Draw collision layer on top if viewing layer 1 or always show both
  if (layer === '1' || layer === '0') {
    const colData = m.data['1'];
    if (colData && layer === '1') {
      // Dim the base layer
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(0, 0, w, h);
    }
    if (colData) {
      for (let r = 0; r < m.height && r < colData.length; r++) {
        for (let c = 0; c < m.width && c < colData[r].length; c++) {
          const tileId = colData[r][c];
          if (tileId === 0 && layer === '1') continue; // skip empty on collision layer view
          if (layer === '0') continue; // don't draw collision on base view
          const tile = getTileById(tileId);
          if (tile) {
            const img = images[tile.spriteKey];
            if (img) {
              const srcSize = gridSize;
              ctx.drawImage(img, tile.col * srcSize, tile.row * srcSize, srcSize, srcSize,
                c * MAP_TILE_PX, r * MAP_TILE_PX, MAP_TILE_PX, MAP_TILE_PX);
            }
          }
        }
      }
    }
  }

  drawMapOverlay();
}

function drawMapOverlay() {
  if (!selectedMap || !selectedMap.data) return;
  const m = selectedMap;
  const w = m.width * MAP_TILE_PX;
  const h = m.height * MAP_TILE_PX;
  const ctx = document.getElementById('mapOverlayCanvas').getContext('2d');
  ctx.clearRect(0, 0, w, h);

  if (document.getElementById('mapShowGrid').checked) {
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= w; x += MAP_TILE_PX) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 0; y <= h; y += MAP_TILE_PX) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
  }
  drawEnemySpawnsOnOverlay();
  drawSpawnPointsOnOverlay();
  drawStaticPortalsOnOverlay();
  drawStaticSetPiecesOnOverlay();
}

// ========== PLAYER SPAWN POINTS ==========
let placingSpawnPoint = false;

function renderSpawnPointList() {
  const container = document.getElementById('spawnPointList');
  container.innerHTML = '';
  if (!selectedMap) return;
  const points = selectedMap.spawnPoints || [];
  if (points.length === 0) {
    container.innerHTML = '<span style="color:#666;font-size:12px">No spawn points. Players will spawn at map center.</span>';
    return;
  }
  points.forEach((sp, idx) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:3px 4px;border-bottom:1px solid #222';
    const marker = document.createElement('span');
    marker.style.cssText = 'color:#4f4;font-size:14px;font-weight:bold';
    marker.textContent = '\u25C9'; // circle marker
    const posLabel = document.createElement('span');
    posLabel.style.cssText = 'flex:1;font-size:12px;color:#ccc';
    posLabel.textContent = `(${sp[0]}, ${sp[1]})`;
    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '\u00d7';
    removeBtn.addEventListener('click', () => {
      selectedMap.spawnPoints.splice(idx, 1);
      markDirty('maps');
      renderSpawnPointList();
      drawMapOverlay();
    });
    row.append(marker, posLabel, removeBtn);
    container.appendChild(row);
  });
}

function drawSpawnPointsOnOverlay() {
  if (!selectedMap || !selectedMap.spawnPoints || selectedMap.spawnPoints.length === 0) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const ctx = canvas.getContext('2d');
  const tileSize = selectedMap.tileSize || 32;
  selectedMap.spawnPoints.forEach(sp => {
    const px = (sp[0] / tileSize) * MAP_TILE_PX;
    const py = (sp[1] / tileSize) * MAP_TILE_PX;
    // Green circle marker for player spawn points
    ctx.fillStyle = 'rgba(80, 255, 80, 0.4)';
    ctx.beginPath();
    ctx.arc(px + MAP_TILE_PX / 2, py + MAP_TILE_PX / 2, MAP_TILE_PX / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#4f4';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // "S" label
    ctx.fillStyle = '#fff';
    ctx.font = 'bold ' + Math.max(8, MAP_TILE_PX * 0.6) + 'px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('S', px + MAP_TILE_PX / 2, py + MAP_TILE_PX / 2);
  });
}

function drawStaticPortalsOnOverlay() {
  if (!selectedMap || !selectedMap.staticPortals || selectedMap.staticPortals.length === 0) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const ctx = canvas.getContext('2d');
  const tileSize = selectedMap.tileSize || 32;
  selectedMap.staticPortals.forEach(sp => {
    const px = (sp.x / tileSize) * MAP_TILE_PX;
    const py = (sp.y / tileSize) * MAP_TILE_PX;
    ctx.fillStyle = 'rgba(160, 80, 255, 0.4)';
    ctx.beginPath();
    ctx.arc(px + MAP_TILE_PX / 2, py + MAP_TILE_PX / 2, MAP_TILE_PX * 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#a050ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold ' + Math.max(7, MAP_TILE_PX * 0.5) + 'px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('P', px + MAP_TILE_PX / 2, py + MAP_TILE_PX / 2);
  });
}

document.getElementById('mapAddSpawnPointBtn').addEventListener('click', () => {
  if (!selectedMap) return;
  if (!selectedMap.spawnPoints) selectedMap.spawnPoints = [];
  // Add at map center by default
  const cx = Math.floor(selectedMap.width / 2) * selectedMap.tileSize;
  const cy = Math.floor(selectedMap.height / 2) * selectedMap.tileSize;
  selectedMap.spawnPoints.push([cx, cy]);
  markDirty('maps');
  renderSpawnPointList();
  drawMapOverlay();
});

document.getElementById('mapPlaceSpawnPointBtn').addEventListener('click', () => {
  if (!selectedMap) return;
  placingSpawnPoint = true;
  document.getElementById('mapPlaceSpawnPointBtn').style.display = 'none';
  document.getElementById('mapCancelPlaceSpawnBtn').style.display = '';
  document.getElementById('mapOverlayCanvas').style.cursor = 'crosshair';
});

document.getElementById('mapCancelPlaceSpawnBtn').addEventListener('click', () => {
  placingSpawnPoint = false;
  document.getElementById('mapPlaceSpawnPointBtn').style.display = '';
  document.getElementById('mapCancelPlaceSpawnBtn').style.display = 'none';
  document.getElementById('mapOverlayCanvas').style.cursor = '';
});

function placeSpawnPointOnMap(e) {
  if (!selectedMap) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
  if (row < 0 || row >= selectedMap.height || col < 0 || col >= selectedMap.width) return;
  const pixelX = col * selectedMap.tileSize;
  const pixelY = row * selectedMap.tileSize;
  if (!selectedMap.spawnPoints) selectedMap.spawnPoints = [];
  selectedMap.spawnPoints.push([pixelX, pixelY]);
  markDirty('maps');
  // Stay in placement mode for easy multi-point placement
  renderSpawnPointList();
  drawMapOverlay();
}

// ========== STATIC PORTALS ON MAPS ==========
let placingPortal = false;

function renderStaticPortalList() {
  const container = document.getElementById('staticPortalList');
  if (!container) return;
  container.innerHTML = '';
  if (!selectedMap) return;
  const portals = selectedMap.staticPortals || [];
  if (portals.length === 0) {
    container.innerHTML = '<span style="color:#666;font-size:12px">No static portals on this map.</span>';
    return;
  }
  portals.forEach((sp, idx) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 4px;border-bottom:1px solid #222;font-size:11px';
    const marker = document.createElement('span');
    marker.style.cssText = 'color:#c080ff;font-size:14px';
    marker.textContent = '\u25C6';
    const info = document.createElement('span');
    info.style.cssText = 'flex:1;color:#ccc';
    const portalDef = (typeof portals !== 'undefined' && window._editorPortals) ? window._editorPortals.find(p => p.portalId === sp.portalId) : null;
    const name = sp.label || (portalDef ? portalDef.portalName : 'Portal ' + sp.portalId);
    info.textContent = `${name} @ (${sp.x}, ${sp.y}) -> ${sp.targetNodeId || 'vault'}`;

    const idInput = document.createElement('input'); idInput.type = 'number'; idInput.value = sp.portalId;
    idInput.style.width = '50px'; idInput.title = 'Portal ID';
    idInput.addEventListener('change', () => { sp.portalId = parseInt(idInput.value) || 0; markDirty('maps'); renderStaticPortalList(); });

    const nodeInput = document.createElement('input'); nodeInput.type = 'text'; nodeInput.value = sp.targetNodeId || '';
    nodeInput.style.width = '80px'; nodeInput.placeholder = 'node'; nodeInput.title = 'Target node ID';
    nodeInput.addEventListener('change', () => { sp.targetNodeId = nodeInput.value || null; markDirty('maps'); });

    const labelInput = document.createElement('input'); labelInput.type = 'text'; labelInput.value = sp.label || '';
    labelInput.style.width = '80px'; labelInput.placeholder = 'label';
    labelInput.addEventListener('change', () => { sp.label = labelInput.value || null; markDirty('maps'); });

    const rmBtn = document.createElement('button'); rmBtn.className = 'tg-remove'; rmBtn.textContent = '\u00d7';
    rmBtn.addEventListener('click', () => { selectedMap.staticPortals.splice(idx, 1); markDirty('maps'); renderStaticPortalList(); drawMapOverlay(); });

    row.append(marker, info, idInput, nodeInput, labelInput, rmBtn);
    container.appendChild(row);
  });
}

function addStaticPortal(x, y) {
  if (!selectedMap) return;
  if (!selectedMap.staticPortals) selectedMap.staticPortals = [];
  selectedMap.staticPortals.push({ portalId: 0, x: x, y: y, targetNodeId: 'beach', label: '' });
  markDirty('maps');
  renderStaticPortalList();
  drawMapOverlay();
}

function placePortalOnMap(e) {
  if (!selectedMap) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
  const tileSize = selectedMap.tileSize || 32;
  const pixelX = col * tileSize;
  const pixelY = row * tileSize;
  addStaticPortal(pixelX, pixelY);
}

document.getElementById('addStaticPortalBtn')?.addEventListener('click', () => {
  if (!selectedMap) return;
  const ts = selectedMap.tileSize || 32;
  addStaticPortal(ts * 5, ts * 5);
});

document.getElementById('placePortalOnMapBtn')?.addEventListener('click', () => {
  placingPortal = true;
  document.getElementById('placePortalOnMapBtn').style.display = 'none';
  document.getElementById('cancelPlacePortalBtn').style.display = '';
  document.getElementById('mapOverlayCanvas').style.cursor = 'crosshair';
});

document.getElementById('cancelPlacePortalBtn')?.addEventListener('click', () => {
  placingPortal = false;
  document.getElementById('placePortalOnMapBtn').style.display = '';
  document.getElementById('cancelPlacePortalBtn').style.display = 'none';
  document.getElementById('mapOverlayCanvas').style.cursor = '';
});

// ========== STATIC ENEMY SPAWNS ==========
let placingEnemy = false;
let placingEnemyId = -1;
let enemyPickerCb = null;

function openEnemyPicker(onSelect) {
  enemyPickerCb = onSelect;
  document.getElementById('enemyPickerOverlay').style.display = 'flex';
  const search = document.getElementById('enemyPickerSearch');
  search.value = '';
  renderEnemyPickerList('');
  search.focus();
}

function closeEnemyPicker() {
  document.getElementById('enemyPickerOverlay').style.display = 'none';
  enemyPickerCb = null;
}

function renderEnemyPickerList(filter) {
  const list = document.getElementById('enemyPickerList');
  list.innerHTML = '';
  const lower = filter.toLowerCase();
  enemies.forEach(en => {
    if (lower && !en.name.toLowerCase().includes(lower) && !String(en.enemyId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'picker-row';
    const cvs = document.createElement('canvas'); cvs.width = 28; cvs.height = 28;
    const img = images[en.spriteKey];
    if (img) {
      const ss = en.spriteSize || 8, esh = en.spriteHeight || ss;
      const ctx = cvs.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, en.col * ss, en.row * esh, ss, esh, 0, 0, 28, 28);
    }
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = en.enemyId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = en.name;
    const hp = document.createElement('span'); hp.style.cssText = 'color:#e44;font-size:11px';
    hp.textContent = `HP:${en.health}`;
    row.append(cvs, id, name, hp);
    row.addEventListener('click', () => { if (enemyPickerCb) enemyPickerCb(en); closeEnemyPicker(); });
    list.appendChild(row);
  });
}

function startPlaceEnemy() {
  openEnemyPicker((en) => {
    placingEnemy = true;
    placingEnemyId = en.enemyId;
    document.getElementById('mapPlaceEnemyBtn').style.display = 'none';
    document.getElementById('mapCancelPlaceBtn').style.display = '';
    document.getElementById('mapEnemyPlaceInfo').textContent = `Click map to place: ${en.name} (ID ${en.enemyId})`;
    document.getElementById('mapOverlayCanvas').style.cursor = 'crosshair';
  });
}

function cancelPlaceEnemy() {
  placingEnemy = false;
  placingEnemyId = -1;
  document.getElementById('mapPlaceEnemyBtn').style.display = '';
  document.getElementById('mapCancelPlaceBtn').style.display = 'none';
  document.getElementById('mapEnemyPlaceInfo').textContent = '';
  document.getElementById('mapOverlayCanvas').style.cursor = '';
}

function placeEnemyOnMap(e) {
  if (!selectedMap) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
  if (row < 0 || row >= selectedMap.height || col < 0 || col >= selectedMap.width) return;

  const pixelX = col * selectedMap.tileSize;
  const pixelY = row * selectedMap.tileSize;

  // Moving an existing spawn
  if (movingSpawnIdx >= 0 && selectedMap.staticSpawns && movingSpawnIdx < selectedMap.staticSpawns.length) {
    selectedMap.staticSpawns[movingSpawnIdx].x = pixelX;
    selectedMap.staticSpawns[movingSpawnIdx].y = pixelY;
    movingSpawnIdx = -1;
    document.getElementById('mapEnemyPlaceInfo').textContent = '';
    document.getElementById('mapOverlayCanvas').style.cursor = '';
    markDirty('maps');
    renderStaticSpawnList();
    drawMapOverlay();
    return;
  }

  // Placing a new spawn
  if (!placingEnemy) return;
  if (!selectedMap.staticSpawns) selectedMap.staticSpawns = [];
  selectedMap.staticSpawns.push({ enemyId: placingEnemyId, x: pixelX, y: pixelY });
  markDirty('maps');
  cancelPlaceEnemy();
  renderStaticSpawnList();
  drawMapOverlay();
}

let movingSpawnIdx = -1;

function moveStaticSpawn(idx) {
  movingSpawnIdx = idx;
  const en = enemies.find(e => e.enemyId === selectedMap.staticSpawns[idx].enemyId);
  document.getElementById('mapEnemyPlaceInfo').textContent = `Click map to move ${en ? en.name : 'Enemy'} to new location`;
  document.getElementById('mapOverlayCanvas').style.cursor = 'crosshair';
}

function removeStaticSpawn(idx) {
  if (!selectedMap || !selectedMap.staticSpawns) return;
  if (movingSpawnIdx === idx) movingSpawnIdx = -1;
  selectedMap.staticSpawns.splice(idx, 1);
  markDirty('maps');
  renderStaticSpawnList();
  drawMapOverlay();
}

function renderStaticSpawnList() {
  const container = document.getElementById('staticSpawnList');
  container.innerHTML = '';
  if (!selectedMap) return;
  const spawns = selectedMap.staticSpawns || [];
  if (spawns.length === 0) {
    container.innerHTML = '<span style="color:#666;font-size:12px">No enemy spawns. Click "+ Place Enemy" to add.</span>';
    return;
  }
  spawns.forEach((ss, idx) => {
    const en = enemies.find(e => e.enemyId === ss.enemyId);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 4px;border-bottom:1px solid #222';

    const cvs = document.createElement('canvas'); cvs.width = 20; cvs.height = 20;
    if (en) {
      const img = images[en.spriteKey];
      if (img) {
        const ess = en.spriteSize || 8, esh = en.spriteHeight || ess;
        const ctx = cvs.getContext('2d'); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, en.col * ess, en.row * esh, ess, esh, 0, 0, 20, 20);
      }
    }
    const name = document.createElement('span');
    name.style.cssText = 'flex:1;font-size:12px;color:#ccc';
    name.textContent = en ? `${en.name} (${ss.enemyId})` : `Enemy ${ss.enemyId}`;
    const pos = document.createElement('span');
    pos.style.cssText = 'font-size:11px;color:#888';
    const tileCol = Math.round(ss.x / selectedMap.tileSize);
    const tileRow = Math.round(ss.y / selectedMap.tileSize);
    pos.textContent = `[${tileCol},${tileRow}]`;
    const moveBtn = document.createElement('button');
    moveBtn.className = 'btn-pick'; moveBtn.textContent = 'Move';
    moveBtn.style.cssText = 'font-size:9px;padding:1px 6px';
    moveBtn.addEventListener('click', () => moveStaticSpawn(idx));
    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => removeStaticSpawn(idx));
    row.append(cvs, name, pos, moveBtn, removeBtn);
    container.appendChild(row);
  });
}

function drawEnemySpawnsOnOverlay() {
  if (!selectedMap || !selectedMap.staticSpawns || selectedMap.staticSpawns.length === 0) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const ctx = canvas.getContext('2d');
  const tileSize = selectedMap.tileSize || 32;

  selectedMap.staticSpawns.forEach(ss => {
    const en = enemies.find(e => e.enemyId === ss.enemyId);
    const px = (ss.x / tileSize) * MAP_TILE_PX;
    const py = (ss.y / tileSize) * MAP_TILE_PX;

    // Draw enemy sprite if available
    if (en) {
      const img = images[en.spriteKey];
      if (img) {
        const ess = en.spriteSize || 8, esh = en.spriteHeight || ess;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, en.col * ess, en.row * esh, ess, esh, px, py, MAP_TILE_PX, MAP_TILE_PX);
      }
    }
    // Red diamond marker
    ctx.strokeStyle = '#f44';
    ctx.lineWidth = 1.5;
    const cx = px + MAP_TILE_PX / 2, cy = py + MAP_TILE_PX / 2, r = MAP_TILE_PX / 2 + 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy);
    ctx.closePath(); ctx.stroke();
  });
}

// ========== STATIC SET-PIECES (tracked, non-destructive) ==========
// Distinct from the destructive "Stamp SetPiece" tool above: these placements
// are kept as discrete records `{ setPieceId, x, y }` on the map, so they can
// be moved/deleted without losing the original tile data underneath.
let placingSetPiece = false;
let placingSetPieceId = -1;
let movingSetPieceIdx = -1;
let setPiecePickerCb = null;

function openSetPiecePicker(onSelect) {
  setPiecePickerCb = onSelect;
  document.getElementById('setPiecePickerOverlay').style.display = 'flex';
  const search = document.getElementById('setPiecePickerSearch');
  search.value = '';
  renderSetPiecePickerList('');
  search.focus();
}

function closeSetPiecePicker() {
  document.getElementById('setPiecePickerOverlay').style.display = 'none';
  setPiecePickerCb = null;
}

function renderSetPiecePickerList(filter) {
  const list = document.getElementById('setPiecePickerList');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  setpieces.forEach(sp => {
    if (lower && !(sp.name || '').toLowerCase().includes(lower) && !String(sp.setPieceId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'picker-row';
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = sp.setPieceId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = sp.name || '(unnamed)';
    const dim = document.createElement('span');
    dim.style.cssText = 'color:#888;font-size:11px';
    dim.textContent = `${sp.width}×${sp.height}`;
    row.append(id, name, dim);
    row.addEventListener('click', () => { if (setPiecePickerCb) setPiecePickerCb(sp); closeSetPiecePicker(); });
    list.appendChild(row);
  });
}

function startPlaceSetPiece() {
  if (!selectedMap || !selectedMap.data) { alert('Select a static map first'); return; }
  openSetPiecePicker((sp) => {
    placingSetPiece = true;
    placingSetPieceId = sp.setPieceId;
    document.getElementById('mapPlaceSetPieceBtn').style.display = 'none';
    document.getElementById('mapCancelPlaceSpBtn').style.display = '';
    document.getElementById('mapSetPiecePlaceInfo').textContent =
      `Click map to place: ${sp.name} (${sp.width}×${sp.height})`;
    document.getElementById('mapOverlayCanvas').style.cursor = 'crosshair';
  });
}

function cancelPlaceSetPiece() {
  placingSetPiece = false;
  placingSetPieceId = -1;
  movingSetPieceIdx = -1;
  const btn = document.getElementById('mapPlaceSetPieceBtn');
  const cancel = document.getElementById('mapCancelPlaceSpBtn');
  const info = document.getElementById('mapSetPiecePlaceInfo');
  if (btn) btn.style.display = '';
  if (cancel) cancel.style.display = 'none';
  if (info) info.textContent = '';
  const overlay = document.getElementById('mapOverlayCanvas');
  if (overlay) overlay.style.cursor = '';
}

function placeStaticSetPieceOnMap(e) {
  if (!selectedMap) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
  if (row < 0 || row >= selectedMap.height || col < 0 || col >= selectedMap.width) return;
  const pixelX = col * selectedMap.tileSize;
  const pixelY = row * selectedMap.tileSize;

  // Move existing entry
  if (movingSetPieceIdx >= 0 && selectedMap.staticSetPieces && movingSetPieceIdx < selectedMap.staticSetPieces.length) {
    selectedMap.staticSetPieces[movingSetPieceIdx].x = pixelX;
    selectedMap.staticSetPieces[movingSetPieceIdx].y = pixelY;
    movingSetPieceIdx = -1;
    cancelPlaceSetPiece();
    markDirty('maps');
    renderStaticSetPieceList();
    drawMapOverlay();
    return;
  }

  if (!placingSetPiece) return;
  if (!selectedMap.staticSetPieces) selectedMap.staticSetPieces = [];
  selectedMap.staticSetPieces.push({ setPieceId: placingSetPieceId, x: pixelX, y: pixelY });
  markDirty('maps');
  cancelPlaceSetPiece();
  renderStaticSetPieceList();
  drawMapOverlay();
}

function moveStaticSetPiece(idx) {
  if (!selectedMap || !selectedMap.staticSetPieces) return;
  movingSetPieceIdx = idx;
  const entry = selectedMap.staticSetPieces[idx];
  const sp = entry ? setpieces.find(s => s.setPieceId === entry.setPieceId) : null;
  document.getElementById('mapSetPiecePlaceInfo').textContent =
    `Click map to move ${sp ? sp.name : 'SetPiece'} to new location`;
  document.getElementById('mapOverlayCanvas').style.cursor = 'crosshair';
  document.getElementById('mapCancelPlaceSpBtn').style.display = '';
}

function removeStaticSetPiece(idx) {
  if (!selectedMap || !selectedMap.staticSetPieces) return;
  if (movingSetPieceIdx === idx) movingSetPieceIdx = -1;
  selectedMap.staticSetPieces.splice(idx, 1);
  markDirty('maps');
  renderStaticSetPieceList();
  drawMapOverlay();
}

function renderStaticSetPieceList() {
  const container = document.getElementById('staticSetPieceList');
  if (!container) return;
  container.innerHTML = '';
  if (!selectedMap) return;
  const list = selectedMap.staticSetPieces || [];
  if (list.length === 0) {
    container.innerHTML = '<span style="color:#666;font-size:12px">No set-pieces. Click "+ Place SetPiece" to add one.</span>';
    return;
  }
  list.forEach((entry, idx) => {
    const sp = setpieces.find(s => s.setPieceId === entry.setPieceId);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 4px;border-bottom:1px solid #222';
    const id = document.createElement('span');
    id.style.cssText = 'font-size:11px;color:#888;min-width:22px';
    id.textContent = `#${entry.setPieceId}`;
    const name = document.createElement('span');
    name.style.cssText = 'flex:1;font-size:12px;color:#ccc';
    name.textContent = sp ? sp.name : `SetPiece ${entry.setPieceId} (missing)`;
    const dim = document.createElement('span');
    dim.style.cssText = 'font-size:11px;color:#888';
    dim.textContent = sp ? `${sp.width}×${sp.height}` : '';
    const pos = document.createElement('span');
    pos.style.cssText = 'font-size:11px;color:#888';
    const ts = selectedMap.tileSize || 32;
    pos.textContent = `[${Math.round(entry.x / ts)},${Math.round(entry.y / ts)}]`;
    const moveBtn = document.createElement('button');
    moveBtn.className = 'btn-pick'; moveBtn.textContent = 'Move';
    moveBtn.style.cssText = 'font-size:9px;padding:1px 6px';
    moveBtn.addEventListener('click', () => moveStaticSetPiece(idx));
    const rmBtn = document.createElement('button');
    rmBtn.className = 'tg-remove'; rmBtn.textContent = '×';
    rmBtn.addEventListener('click', () => removeStaticSetPiece(idx));
    row.append(id, name, dim, pos, moveBtn, rmBtn);
    container.appendChild(row);
  });
}

/** Render set-piece footprints + sprite previews on the overlay so the user
 *  can see placement at a glance. We draw a translucent fill per tile that
 *  the set-piece's data covers, plus a cyan border around the bounding box. */
function drawStaticSetPiecesOnOverlay() {
  if (!selectedMap || !selectedMap.staticSetPieces || selectedMap.staticSetPieces.length === 0) return;
  const ctx = document.getElementById('mapOverlayCanvas').getContext('2d');
  const tileSize = selectedMap.tileSize || 32;

  selectedMap.staticSetPieces.forEach(entry => {
    const sp = setpieces.find(s => s.setPieceId === entry.setPieceId);
    if (!sp) return;
    const baseCol = entry.x / tileSize;
    const baseRow = entry.y / tileSize;
    const px = baseCol * MAP_TILE_PX;
    const py = baseRow * MAP_TILE_PX;
    const w = sp.width * MAP_TILE_PX;
    const h = sp.height * MAP_TILE_PX;
    // Translucent fill over occupied cells (read from setpiece's layer data)
    const data = sp.data || {};
    ctx.fillStyle = 'rgba(0, 200, 255, 0.18)';
    for (const layerKey of Object.keys(data)) {
      const layerData = data[layerKey];
      if (!Array.isArray(layerData)) continue;
      for (let dy = 0; dy < sp.height; dy++) {
        const rowArr = layerData[dy];
        if (!rowArr) continue;
        for (let dx = 0; dx < sp.width; dx++) {
          if (rowArr[dx] && rowArr[dx] > 0) {
            ctx.fillRect(px + dx * MAP_TILE_PX, py + dy * MAP_TILE_PX, MAP_TILE_PX, MAP_TILE_PX);
          }
        }
      }
    }
    // Bounding box outline
    ctx.strokeStyle = '#0cf';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px + 0.5, py + 0.5, w - 1, h - 1);
    // Label in top-left corner
    const label = sp.name || ('SP ' + entry.setPieceId);
    ctx.font = '10px sans-serif';
    const tw = ctx.measureText(label).width + 6;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fillRect(px + 1, py + 1, tw, 12);
    ctx.fillStyle = '#0cf';
    ctx.fillText(label, px + 4, py + 11);
  });
}

let stampingSetPiece = null; // SetPiece model being stamped, or null

function fillMapLayer() {
  if (!selectedMap || !selectedMap.data || mapBrushTileId < 0) {
    alert('Select a map and pick a brush tile first.');
    return;
  }
  const layer = getMapLayer();
  if (!selectedMap.data[layer]) return;
  if (!confirm(`Fill ENTIRE layer ${layer} with brush tile? This overwrites every cell.`)) return;
  for (let r = 0; r < selectedMap.height; r++) {
    for (let c = 0; c < selectedMap.width; c++) {
      selectedMap.data[layer][r][c] = mapBrushTileId;
    }
  }
  markDirty('maps');
  renderMapCanvas();
}

function startStampSetPiece() {
  if (!selectedMap || !selectedMap.data) { alert('Select a static map first'); return; }
  // Show a simple prompt to pick a setPieceId
  const idStr = window.prompt('SetPiece ID to stamp:', '0');
  if (idStr === null) return;
  const id = parseInt(idStr);
  const sp = setpieces.find(s => s.setPieceId === id);
  if (!sp) { alert('SetPiece #' + id + ' not found'); return; }
  stampingSetPiece = sp;
  document.getElementById('mapBrushInfo').innerHTML = `<b style="color:#8cf">Stamping: ${sp.name} (${sp.width}x${sp.height}) — click map to place</b>`;
}

function stampSetPieceOnMap(e) {
  const cvs = document.getElementById('mapCanvas');
  const rect = cvs.getBoundingClientRect();
  const col = Math.floor((e.clientX - rect.left) / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) / MAP_TILE_PX);
  const sp = stampingSetPiece;
  const m = selectedMap;
  if (!sp || !m || !m.data) return;

  // Stamp every layer present in the setpiece's data map. Layer keys
  // ('0', '1', ...) match TileManager / static-map indices, so a layer
  // in the setpiece writes to the same-named layer of the target map.
  const spData = sp.data || {};
  for (let dy = 0; dy < sp.height; dy++) {
    for (let dx = 0; dx < sp.width; dx++) {
      const tr = row + dy, tc = col + dx;
      if (tr < 0 || tr >= m.height || tc < 0 || tc >= m.width) continue;
      for (const layerKey of Object.keys(spData)) {
        const src = spData[layerKey];
        if (!src || !src[dy] || src[dy][dx] <= 0) continue;
        const dst = m.data[layerKey];
        if (!dst || !dst[tr]) continue;
        dst[tr][tc] = src[dy][dx];
      }
    }
  }

  stampingSetPiece = null;
  markDirty('maps');
  renderMapCanvas();
  updateMapBrushInfo();
}

function mapCanvasClick(e) {
  if (stampingSetPiece) { stampSetPieceOnMap(e); return; }
  if (placingSpawnPoint) { placeSpawnPointOnMap(e); return; }
  if (placingPortal) { placePortalOnMap(e); return; }
  if (placingEnemy) { placeEnemyOnMap(e); return; }
  if (placingSetPiece || movingSetPieceIdx >= 0) { placeStaticSetPieceOnMap(e); return; }
  if (!selectedMap || !selectedMap.data || mapBrushTileId < 0) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
  paintMapCell(row, col);
}

function mapCanvasDrag(e) {
  if (!mapPainting) return;
  mapCanvasClick(e);
}

function paintMapCell(row, col) {
  if (!selectedMap || !selectedMap.data || mapBrushTileId < 0) return;
  forEachBrushCell(row, col, mapBrushRadius, (r, c) => {
    paintMapCellSingle(r, c, mapBrushTileId);
  });
}

function paintMapCellSingle(row, col, tileId) {
  const m = selectedMap;
  if (!m || !m.data) return;
  const layer = getMapLayer();
  if (row < 0 || row >= m.height || col < 0 || col >= m.width) return;
  if (!m.data[layer]) return;
  if (m.data[layer][row][col] === tileId) return;
  m.data[layer][row][col] = tileId;
  markDirty('maps');
  redrawMapCell(row, col);
}

// Iterate every (r, c) inside a circular brush of the given radius around
// (centerR, centerC), inclusive of the center. radius=1 hits just the
// center cell. Larger radii expand outward in a disc — Euclidean check
// keeps the footprint round (not square) so the visual matches what
// users expect from a "circular" brush.
function forEachBrushCell(centerR, centerC, radius, fn) {
  const r2 = (radius - 1) * (radius - 1);
  for (let dr = -(radius - 1); dr <= radius - 1; dr++) {
    for (let dc = -(radius - 1); dc <= radius - 1; dc++) {
      if (dr * dr + dc * dc > r2) continue;
      fn(centerR + dr, centerC + dc);
    }
  }
}

function redrawMapCell(row, col) {
  const m = selectedMap;
  const canvas = document.getElementById('mapCanvas');
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const layer = getMapLayer();
  const x = col * MAP_TILE_PX, y = row * MAP_TILE_PX;

  // Clear cell
  ctx.fillStyle = '#111';
  ctx.fillRect(x, y, MAP_TILE_PX, MAP_TILE_PX);

  // Draw base tile
  const baseTileId = m.data['0'] ? m.data['0'][row][col] : 0;
  const baseTile = getTileById(baseTileId);
  if (baseTile) {
    const img = images[baseTile.spriteKey];
    if (img) {
      const srcSize = gridSize;
      ctx.drawImage(img, baseTile.col * srcSize, baseTile.row * srcSize, srcSize, srcSize, x, y, MAP_TILE_PX, MAP_TILE_PX);
    }
  }

  // If viewing collision layer, dim base and draw collision tile
  if (layer === '1') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(x, y, MAP_TILE_PX, MAP_TILE_PX);
    const colTileId = m.data['1'] ? m.data['1'][row][col] : 0;
    if (colTileId !== 0) {
      const colTile = getTileById(colTileId);
      if (colTile) {
        const img = images[colTile.spriteKey];
        if (img) {
          const srcSize = gridSize;
          ctx.drawImage(img, colTile.col * srcSize, colTile.row * srcSize, srcSize, srcSize, x, y, MAP_TILE_PX, MAP_TILE_PX);
        }
      }
    }
  }
}

function mapCanvasHover(e) {
  if (!selectedMap || !selectedMap.data) return;
  const canvas = document.getElementById('mapOverlayCanvas');
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
  const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
  const layer = getMapLayer();
  const m = selectedMap;
  if (row < 0 || row >= m.height || col < 0 || col >= m.width) return;
  const tileId = m.data[layer] ? m.data[layer][row][col] : -1;
  const tile = getTileById(tileId);
  document.getElementById('mapHoverInfo').textContent =
    `Row: ${row}, Col: ${col} | Layer ${layer} | Tile: ${tileId} (${tile ? tile.name : '?'})`;
}

// ========== TILE PICKER MODAL ==========
let pickerCallback = null;

function openTilePicker(onSelect) {
  pickerCallback = onSelect;
  const overlay = document.getElementById('tilePickerOverlay');
  overlay.style.display = 'flex';
  const search = document.getElementById('pickerSearch');
  search.value = '';
  renderPickerList('');
  search.focus();
}

function closeTilePicker() {
  document.getElementById('tilePickerOverlay').style.display = 'none';
  pickerCallback = null;
}

function renderPickerList(filter) {
  const list = document.getElementById('pickerList');
  list.innerHTML = '';
  const lower = filter.toLowerCase();
  tiles.forEach(t => {
    if (lower && !t.name.toLowerCase().includes(lower) && !String(t.tileId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'picker-row';

    const cvs = document.createElement('canvas'); cvs.width = 28; cvs.height = 28;
    drawTilePreview(cvs, t);

    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = t.tileId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = t.name;
    const flags = document.createElement('span'); flags.className = 'tile-flags';
    if (t.data && t.data.hasCollision) flags.innerHTML += '<span class="flag flag-c">C</span>';
    if (t.data && t.data.slows) flags.innerHTML += '<span class="flag flag-s">S</span>';
    if (t.data && t.data.damaging) flags.innerHTML += '<span class="flag flag-d">D</span>';
    if (t.data && t.data.isWall) flags.innerHTML += '<span class="flag flag-w">W</span>';

    row.append(cvs, id, name, flags);
    row.addEventListener('click', () => {
      if (pickerCallback) pickerCallback(t.tileId);
      closeTilePicker();
    });
    list.appendChild(row);
  });
}

// ========== ANIMATIONS ==========
const ANIM_SET_NAMES = ['idle_side','walk_side','attack_side','idle_front','walk_front','attack_down','idle_back','walk_back','attack_up'];

function renderAnimList(filter = '') {
  const list = document.getElementById('animListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  animations.forEach(a => {
    const label = a.className || a.objectType + ':' + a.objectId;
    if (lower && !label.toLowerCase().includes(lower) && !String(a.objectId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedAnim && selectedAnim.objectId === a.objectId && selectedAnim.objectType === a.objectType ? ' selected' : '');
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = a.objectId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = label;
    const type = document.createElement('span'); type.style.cssText = 'color:#888;font-size:11px'; type.textContent = a.objectType;
    row.append(id, name, type);
    row.addEventListener('click', () => selectAnim(a));
    list.appendChild(row);
  });
}

function selectAnim(a) {
  selectedAnim = a;
  document.getElementById('animListView').style.display = 'none';
  document.querySelector('#animationsTab .tile-header').style.display = 'none';
  showAnimDetail(a);
}

function deselectAnim() {
  selectedAnim = null;
  animPickingFrame = null;
  document.getElementById('animDetail').style.display = 'none';
  document.getElementById('animListView').style.display = '';
  document.querySelector('#animationsTab .tile-header').style.display = '';
  renderAnimList(document.getElementById('animSearch').value);
}

function showAnimDetail(a) {
  document.getElementById('animDetail').style.display = '';
  document.getElementById('animDetailTitle').textContent = a.className || (a.objectType + ':' + a.objectId);
  document.getElementById('animObjId').value = a.objectId;
  document.getElementById('animObjType').value = a.objectType;
  // Populate sprite key dropdown
  const sel = document.getElementById('animSpriteKey');
  sel.innerHTML = '';
  SPRITE_SHEETS.forEach(s => {
    const opt = document.createElement('option'); opt.value = s; opt.textContent = s;
    if (s === a.spriteKey) opt.selected = true;
    sel.appendChild(opt);
  });
  document.getElementById('animSpriteSize').value = a.spriteSize || 8;
  document.getElementById('animSpriteHeight').value = a.spriteHeight || 0;
  refreshSpriteHeightHint('animSpriteSize', 'animSpriteHeight');
  renderAnimSets(a);
  updateAnimPreview(a);
}

function updateAnimPreview(a) {
  const cvs = document.getElementById('animPreview');
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, 64, 64);
  const idle = a.animations?.idle_side;
  if (!idle || !idle.frames.length) return;
  const frame = idle.frames[0];
  const img = images[a.spriteKey];
  if (!img) return;
  const ss = a.spriteSize || 8;
  const sh = a.spriteHeight || ss;
  // Per-frame override → set override → sheet default. Letterbox-fit so
  // a wider/taller frame still reads correctly inside the 64x64 preview.
  const setW = idle.spriteWidth  > 0 ? idle.spriteWidth  : 0;
  const setH = idle.spriteHeight > 0 ? idle.spriteHeight : 0;
  const fw = frame.spriteWidth  > 0 ? frame.spriteWidth  : (setW > 0 ? setW : ss);
  const fh = frame.spriteHeight > 0 ? frame.spriteHeight : (setH > 0 ? setH : sh);
  ctx.imageSmoothingEnabled = false;
  const scale = Math.min(64 / fw, 64 / fh);
  const drawW = fw * scale, drawH = fh * scale;
  ctx.drawImage(img, frame.col * ss, frame.row * sh, fw, fh,
                (64 - drawW) / 2, (64 - drawH) / 2, drawW, drawH);
}

function renderAnimSets(a) {
  const container = document.getElementById('animSetsContainer');
  container.innerHTML = '';
  if (!a.animations) a.animations = {};
  const ss = a.spriteSize || 8;
  const sh = a.spriteHeight || ss;
  // Persist open/closed state across re-renders. Without this, every
  // "+ Frame" click and every sprite-sheet pick (which both call
  // renderAnimSets) would collapse all sets back to closed.
  const openSets = (renderAnimSets._open ||= new Set());

  ANIM_SET_NAMES.forEach(animName => {
    if (!a.animations[animName]) a.animations[animName] = { frames: [], durations: [] };
    const animSet = a.animations[animName];

    const card = document.createElement('div');
    card.style.cssText = 'border:1px solid #333;border-radius:4px;margin-bottom:4px;background:#1a1820;overflow:hidden';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:4px 6px;cursor:pointer;user-select:none;background:#12122a';
    const titleWrap = document.createElement('div');
    titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px';
    const arrow = document.createElement('span');
    arrow.style.cssText = 'font-size:10px;color:#888;transition:transform 0.15s';
    arrow.textContent = '\u25B6';
    const title = document.createElement('span');
    title.style.cssText = 'font-weight:bold;font-size:12px;color:#c8a86e';
    title.textContent = animName;
    const frameCount = document.createElement('span');
    frameCount.style.cssText = 'font-size:10px;color:#666';
    frameCount.textContent = `(${animSet.frames.length}f)`;
    titleWrap.append(arrow, title, frameCount);
    const addBtn = document.createElement('button');
    addBtn.className = 'btn-add'; addBtn.textContent = '+ Frame';
    addBtn.style.cssText = 'font-size:9px;padding:1px 6px';
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      animSet.frames.push({ row: 0, col: 0 });
      animSet.durations.push(8);
      markDirty('animations');
      renderAnimSets(a);
    });
    header.append(titleWrap, addBtn);
    card.appendChild(header);

    const body = document.createElement('div');
    const startOpen = openSets.has(animName);
    body.style.cssText = `padding:6px;display:${startOpen ? 'block' : 'none'}`;
    if (startOpen) arrow.style.transform = 'rotate(90deg)';

    header.addEventListener('click', () => {
      const open = body.style.display !== 'none';
      body.style.display = open ? 'none' : 'block';
      arrow.style.transform = open ? '' : 'rotate(90deg)';
      if (open) openSets.delete(animName); else openSets.add(animName);
    });

    const framesRow = document.createElement('div');
    framesRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px';

    animSet.frames.forEach((frame, idx) => {
      const frameDiv = document.createElement('div');
      frameDiv.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:2px;border:1px solid #2a2a38;border-radius:3px;padding:3px;background:#12101a';

      // Sprite preview canvas - clickable to pick from sheet
      const cvs = document.createElement('canvas'); cvs.width = 32; cvs.height = 32;
      cvs.style.cssText = 'cursor:pointer;border:1px solid #444;image-rendering:pixelated';
      cvs.title = 'Click to pick from sprite sheet';
      const img = images[a.spriteKey];
      // Per-frame size override — when present, slice with these
      // dimensions so wide/tall attack frames preview correctly.
      const fw = frame.spriteWidth  > 0 ? frame.spriteWidth  : ss;
      const fh = frame.spriteHeight > 0 ? frame.spriteHeight : sh;
      if (img) {
        const ctx = cvs.getContext('2d'); ctx.imageSmoothingEnabled = false;
        // Letterbox: fit the (possibly non-square) frame into 32x32 without
        // distortion, so a 16x8 frame still reads correctly in the preview.
        const scale = Math.min(32 / fw, 32 / fh);
        const drawW = fw * scale, drawH = fh * scale;
        const dx = (32 - drawW) / 2, dy = (32 - drawH) / 2;
        ctx.drawImage(img, frame.col * ss, frame.row * sh, fw, fh, dx, dy, drawW, drawH);
      }
      cvs.addEventListener('click', () => {
        // Enter pick mode without forcing a sheet switch — picking from a
        // different sheet is a valid way to reassign the animation to that
        // sheet (the mouseup handler reads currentSheet into anim.spriteKey).
        animPickingFrame = { anim: a, animName, frameIdx: idx };
        pickMode = true;
        document.querySelectorAll('.btn-pick').forEach(b => b.classList.remove('active'));
        // Only scroll-to-frame when we're already on the animation's sheet;
        // otherwise the row/col coordinates don't map to anything meaningful.
        if (currentSheet === a.spriteKey) {
          const px = frame.col * ss * SCALE, py = frame.row * sh * SCALE;
          const scroll = document.querySelector('.sheet-scroll');
          scroll.scrollTo({ left: px - scroll.clientWidth / 2, top: py - scroll.clientHeight / 2, behavior: 'smooth' });
        }
      });

      // Row/Col + size labels. Size is shown only when the frame overrides
      // the sheet default — keeps the common case visually clean.
      const posLabel = document.createElement('span');
      posLabel.style.cssText = 'font-size:9px;color:#888';
      const sizeStr = (fw !== ss || fh !== sh) ? ` ${fw}×${fh}` : '';
      posLabel.textContent = `r${frame.row} c${frame.col}${sizeStr}`;
      posLabel.title = 'Drag a rectangle on the sheet to pick a wide/tall frame; hold Shift to disable grid snap';

      // Duration input
      const durInput = document.createElement('input');
      durInput.type = 'number'; durInput.min = '1'; durInput.value = animSet.durations[idx] || 8;
      durInput.style.cssText = 'width:30px;font-size:9px;text-align:center';
      durInput.title = 'Frame duration (ticks)';
      durInput.addEventListener('change', () => {
        animSet.durations[idx] = parseInt(durInput.value) || 8;
        markDirty('animations');
      });

      // Remove button
      const rmBtn = document.createElement('button');
      rmBtn.className = 'tg-remove'; rmBtn.textContent = '×';
      rmBtn.style.cssText = 'font-size:10px;padding:0 3px';
      rmBtn.addEventListener('click', () => {
        animSet.frames.splice(idx, 1);
        animSet.durations.splice(idx, 1);
        markDirty('animations');
        renderAnimSets(a);
      });

      frameDiv.append(cvs, posLabel, durInput, rmBtn);
      framesRow.appendChild(frameDiv);
    });

    body.appendChild(framesRow);
    card.appendChild(body);
    container.appendChild(card);
  });
}

function applyAnimDetail() {
  if (!selectedAnim) return;
  selectedAnim.spriteKey = document.getElementById('animSpriteKey').value;
  selectedAnim.spriteSize = parseInt(document.getElementById('animSpriteSize').value) || 8;
  selectedAnim.spriteHeight = parseInt(document.getElementById('animSpriteHeight').value) || 0;
  markDirty('animations');
  renderAnimSets(selectedAnim);
  updateAnimPreview(selectedAnim);
}

// ========== LOOT GROUPS ==========
function renderLgList(filter = '') {
  const list = document.getElementById('lgListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  lootGroups.forEach(lg => {
    if (lower && !lg.lootGroupName.toLowerCase().includes(lower) && !String(lg.lootGroupId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedLootGroup && selectedLootGroup.lootGroupId === lg.lootGroupId ? ' selected' : '');
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = lg.lootGroupId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = lg.lootGroupName;
    const count = document.createElement('span'); count.style.cssText = 'color:#888;font-size:11px';
    count.textContent = `${lg.potentialDrops.length} items`;
    row.append(id, name, count);
    row.addEventListener('click', () => selectLootGroup(lg));
    list.appendChild(row);
  });
}

function selectLootGroup(lg) {
  selectedLootGroup = lg;
  document.getElementById('lgListView').style.display = 'none';
  document.querySelector('#lootgroupsTab .tile-header').style.display = 'none';
  showLgDetail(lg);
}

function deselectLootGroup() {
  selectedLootGroup = null;
  document.getElementById('lgDetail').style.display = 'none';
  document.getElementById('lgListView').style.display = '';
  document.querySelector('#lootgroupsTab .tile-header').style.display = '';
  renderLgList(document.getElementById('lgSearch').value);
}

function showLgDetail(lg) {
  document.getElementById('lgDetail').style.display = '';
  document.getElementById('lgDetailTitle').textContent = lg.lootGroupName;
  document.getElementById('lgDetailId').value = lg.lootGroupId;
  document.getElementById('lgDetailName').value = lg.lootGroupName;
  renderLgItems(lg);
  renderLgEnemyUsage(lg);
}

function renderLgItems(lg) {
  const container = document.getElementById('lgDetailItems');
  container.innerHTML = '';
  lg.potentialDrops.forEach((itemId, idx) => {
    const item = items.find(i => i.itemId === itemId);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 4px;border-bottom:1px solid #222';
    const cvs = document.createElement('canvas'); cvs.width = 24; cvs.height = 24;
    if (item) {
      const img = images[item.spriteKey];
      if (img) {
        const ss = gridSize;
        const ctx = cvs.getContext('2d'); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, (item.col || 0) * ss, (item.row || 0) * ss, ss, ss, 0, 0, 24, 24);
      }
    }
    const idSpan = document.createElement('span'); idSpan.className = 'tile-id'; idSpan.textContent = itemId;
    const nameSpan = document.createElement('span'); nameSpan.style.cssText = 'flex:1;font-size:12px;color:#ccc';
    nameSpan.textContent = item ? item.name : '(unknown)';
    const tierSpan = document.createElement('span'); tierSpan.style.cssText = 'font-size:10px;color:#888';
    tierSpan.textContent = item ? `T${item.tier}` : '';
    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      lg.potentialDrops.splice(idx, 1);
      markDirty('lootGroups');
      renderLgItems(lg);
    });
    row.append(cvs, idSpan, nameSpan, tierSpan, removeBtn);
    container.appendChild(row);
  });
}

function renderLgEnemyUsage(lg) {
  const container = document.getElementById('lgEnemyUsage');
  container.innerHTML = '';
  const groupKey = `group:${lg.lootGroupId}`;
  for (const lt of lootTables) {
    if (lt.drops && lt.drops[groupKey] !== undefined) {
      const en = enemies.find(e => e.enemyId === lt.enemyId);
      const div = document.createElement('div');
      div.style.cssText = 'padding:2px 0';
      div.textContent = `Enemy ${lt.enemyId} (${en ? en.name : '?'}) — ${(lt.drops[groupKey] * 100).toFixed(0)}% chance`;
      container.appendChild(div);
    }
  }
  if (!container.children.length) {
    container.innerHTML = '<span style="color:#555">Not used by any enemy</span>';
  }
}

function applyLgDetail() {
  if (!selectedLootGroup) return;
  selectedLootGroup.lootGroupName = document.getElementById('lgDetailName').value;
  markDirty('lootGroups');
  document.getElementById('lgDetailTitle').textContent = selectedLootGroup.lootGroupName;
}

function addLootGroup() {
  const maxId = lootGroups.reduce((m, g) => Math.max(m, g.lootGroupId), -1);
  const lg = { lootGroupId: maxId + 1, lootGroupName: 'New Loot Group', potentialDrops: [] };
  lootGroups.push(lg);
  markDirty('lootGroups');
  renderLgList();
  selectLootGroup(lg);
}

function deleteLootGroup() {
  if (!selectedLootGroup) return;
  if (!confirm(`Delete loot group "${selectedLootGroup.lootGroupName}"?`)) return;
  lootGroups = lootGroups.filter(g => g.lootGroupId !== selectedLootGroup.lootGroupId);
  markDirty('lootGroups');
  deselectLootGroup();
}

function addItemToLootGroup() {
  if (!selectedLootGroup) return;
  showPickerDialog('Select Item to Add', itemOptions, (itemId) => {
    selectedLootGroup.potentialDrops.push(itemId);
    markDirty('lootGroups');
    renderLgItems(selectedLootGroup);
  });
}

// ========== ENEMY LOOT TABLE INLINE EDITOR ==========
function getLootTableForEnemy(enemyId) {
  return lootTables.find(lt => lt.enemyId === enemyId);
}

function renderEnemyLootSection(enemy) {
  const container = document.getElementById('enemyLootSection');
  if (!container) return;
  container.innerHTML = '';

  let lt = getLootTableForEnemy(enemy.enemyId);
  if (!lt) {
    const btn = document.createElement('button');
    btn.className = 'btn-add'; btn.textContent = '+ Create Loot Table';
    btn.addEventListener('click', () => {
      lootTables.push({ enemyId: enemy.enemyId, drops: { 'group:0': 1.0 }, portalDrops: {} });
      markDirty('lootTables');
      renderEnemyLootSection(enemy);
    });
    container.appendChild(btn);
    return;
  }

  // Drops section
  const dropsH = document.createElement('h4'); dropsH.textContent = 'Drops'; dropsH.style.margin = '4px 0';
  container.appendChild(dropsH);

  const dropsList = document.createElement('div');
  dropsList.style.cssText = 'max-height:150px;overflow-y:auto';
  Object.entries(lt.drops).forEach(([key, prob]) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:4px;padding:2px 0;border-bottom:1px solid #222;font-size:12px';
    const isGroup = key.startsWith('group:');
    const refId = parseInt(key.split(':')[1]);
    const label = document.createElement('span'); label.style.cssText = 'flex:1;color:#ccc';
    if (isGroup) {
      const lg = lootGroups.find(g => g.lootGroupId === refId);
      label.textContent = `${key} (${lg ? lg.lootGroupName : '?'})`;
      label.style.color = '#c8a86e';
    } else {
      const item = items.find(i => i.itemId === refId);
      label.textContent = `${key} (${item ? item.name : '?'})`;
    }
    const probInput = document.createElement('input');
    probInput.type = 'number'; probInput.step = '0.01'; probInput.min = '0'; probInput.max = '1';
    probInput.value = prob; probInput.style.cssText = 'width:55px;font-size:11px';
    probInput.addEventListener('change', () => {
      lt.drops[key] = parseFloat(probInput.value) || 0;
      markDirty('lootTables');
    });
    const removeBtn = document.createElement('button');
    removeBtn.className = 'tg-remove'; removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      delete lt.drops[key];
      markDirty('lootTables');
      renderEnemyLootSection(enemy);
    });
    row.append(label, probInput, removeBtn);
    dropsList.appendChild(row);
  });
  container.appendChild(dropsList);

  // Add drop buttons
  const addRow = document.createElement('div');
  addRow.style.cssText = 'display:flex;gap:4px;margin-top:4px';
  const addGroupBtn = document.createElement('button');
  addGroupBtn.className = 'btn-add'; addGroupBtn.textContent = '+ Group';
  addGroupBtn.style.cssText = 'font-size:10px;padding:2px 6px';
  addGroupBtn.addEventListener('click', () => {
    showPickerDialog('Select Loot Group', lootGroupOptions, (gid) => {
      lt.drops[`group:${gid}`] = 0.1;
      markDirty('lootTables');
      renderEnemyLootSection(enemy);
    });
  });
  const addItemBtn = document.createElement('button');
  addItemBtn.className = 'btn-add'; addItemBtn.textContent = '+ Item';
  addItemBtn.style.cssText = 'font-size:10px;padding:2px 6px';
  addItemBtn.addEventListener('click', () => {
    showPickerDialog('Select Item', itemOptions, (iid) => {
      lt.drops[`item:${iid}`] = 0.05;
      markDirty('lootTables');
      renderEnemyLootSection(enemy);
    });
  });
  addRow.append(addGroupBtn, addItemBtn);
  container.appendChild(addRow);

  // Portal drops — always show the section so editors can add new entries
  // even when none exist yet. Resolves portal id -> name when possible.
  const portalH = document.createElement('h4'); portalH.textContent = 'Portal Drops'; portalH.style.margin = '8px 0 4px';
  container.appendChild(portalH);
  if (!lt.portalDrops) lt.portalDrops = {};
  Object.entries(lt.portalDrops).forEach(([portalId, prob]) => {
    const portal = portals.find(p => String(p.portalId) === String(portalId));
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:4px;padding:2px 0;font-size:12px';
    const label = document.createElement('span'); label.style.cssText = 'flex:1;color:#8080e0';
    label.textContent = `Portal ${portalId}${portal ? ' — ' + portal.name : ''}`;
    const probInput = document.createElement('input');
    probInput.type = 'number'; probInput.step = '0.01'; probInput.min = '0'; probInput.max = '1';
    probInput.value = prob; probInput.style.cssText = 'width:55px;font-size:11px';
    probInput.addEventListener('change', () => {
      lt.portalDrops[portalId] = parseFloat(probInput.value) || 0;
      markDirty('lootTables');
    });
    const rmBtn = document.createElement('button');
    rmBtn.className = 'tg-remove'; rmBtn.textContent = '×';
    rmBtn.addEventListener('click', () => {
      delete lt.portalDrops[portalId];
      markDirty('lootTables');
      renderEnemyLootSection(enemy);
    });
    row.append(label, probInput, rmBtn);
    container.appendChild(row);
  });
  const addPortalBtn = document.createElement('button');
  addPortalBtn.className = 'btn-add'; addPortalBtn.textContent = '+ Portal';
  addPortalBtn.style.cssText = 'font-size:10px;padding:2px 6px;margin-top:4px';
  addPortalBtn.addEventListener('click', () => {
    showPickerDialog('Select Portal', portalOptions, (pid) => {
      lt.portalDrops[pid] = 0.05;
      markDirty('lootTables');
      renderEnemyLootSection(enemy);
    });
  });
  container.appendChild(addPortalBtn);
}

// ========== CLASS DYE MASKS ==========
// Each entry: { classId, className, spriteKey, spriteSize, frames: Frame[] }
// Frame: { row, col, animKeys: string[], mask: number[H][W] }
//   - animKeys is informational ("idle_front[0]", "walk_side[1]", ...) — the
//     mask is keyed by sheet position (row,col) so two animations sharing the
//     same cell share the same mask automatically.
//   - mask values: 0 = none, 1 = accessory dye, 2 = clothing dye
//
// Editing is per-frame because the body shifts between animation frames; one
// global mask wouldn't track the moving pixels. Auto-seed-by-eye-row works
// per frame and there's a class-wide "Auto-seed all" + "Copy from" to make
// painting tractable across the ~15-25 frames a class typically has.

let cmSelectedFrameIdx = 0; // index into selectedClassMask.frames

function _cmCollectFrames(classId) {
  // Walk every animation set's frames and produce a deduped list keyed by
  // sheet position. Returns array of { row, col, animKeys, spriteKey, spriteSize, spriteHeight, className }.
  const a = animations.find(x => x.objectType === 'player' && x.objectId === classId);
  if (!a || !a.animations) return [];
  const ss = a.spriteSize || 8;
  const sh = a.spriteHeight || ss;
  const byKey = new Map();
  for (const animName of Object.keys(a.animations)) {
    const set = a.animations[animName];
    if (!set || !set.frames) continue;
    set.frames.forEach((f, idx) => {
      if (f.row == null || f.col == null) return;
      const k = f.row + '_' + f.col;
      if (!byKey.has(k)) {
        byKey.set(k, {
          row: f.row, col: f.col, animKeys: [],
          spriteKey: a.spriteKey, spriteSize: ss, spriteHeight: sh, className: a.className,
        });
      }
      byKey.get(k).animKeys.push(`${animName}[${idx}]`);
    });
  }
  // Stable order: top-to-bottom, left-to-right.
  return Array.from(byKey.values()).sort((p, q) => p.row - q.row || p.col - q.col);
}

function _cmEnsureEntry(classId) {
  let entry = classMasks.find(m => m.classId === classId);
  const canonFrames = _cmCollectFrames(classId);
  if (!canonFrames.length) return null;
  const ss = canonFrames[0].spriteSize;
  const sh = canonFrames[0].spriteHeight;
  if (!entry) {
    entry = {
      classId,
      className: canonFrames[0].className,
      spriteKey: canonFrames[0].spriteKey,
      spriteSize: ss,
      frames: [],
    };
    classMasks.push(entry);
    classMasks.sort((a, b) => (a.classId ?? 0) - (b.classId ?? 0));
  }
  // If the animation's spriteSize changed since this mask entry was last saved
  // (e.g. user upgraded a class from 8×8 to 16×16 art), the mask arrays no
  // longer match the source cell. Update entry metadata + clear stale masks
  // so the user is prompted to repaint at the new resolution.
  let resizedCount = 0;
  if (entry.spriteSize !== ss) {
    entry.spriteSize = ss;
    if (entry.frames) {
      for (const f of entry.frames) {
        if (f.mask) f.mask = Array.from({ length: sh }, () => new Array(ss).fill(0));
      }
      resizedCount = entry.frames.length;
    }
  }
  entry.spriteKey = canonFrames[0].spriteKey;
  // Migrate any legacy single-mask entries (from the older single-frame
  // schema) into frames[0] so existing data keeps working.
  if (entry.mask && (!entry.frames || entry.frames.length === 0)) {
    entry.frames = [{
      row: entry.row ?? 0, col: entry.col ?? 0,
      animKeys: ['(legacy)'],
      mask: entry.mask,
    }];
    delete entry.mask; delete entry.row; delete entry.col;
  }
  if (!entry.frames) entry.frames = [];
  // Reconcile against the canonical frame list — add any missing frames with
  // a blank mask, update animKeys on existing ones (animations may have been
  // edited since last save). Also handle frames whose mask dimensions drifted
  // out of sync (mid-flight spriteSize changes).
  const existingByKey = new Map(entry.frames.map(f => [f.row + '_' + f.col, f]));
  const merged = [];
  for (const cf of canonFrames) {
    const k = cf.row + '_' + cf.col;
    let frame = existingByKey.get(k);
    if (!frame) {
      const mask = Array.from({ length: sh }, () => new Array(ss).fill(0));
      frame = { row: cf.row, col: cf.col, animKeys: cf.animKeys, mask };
    } else {
      frame.animKeys = cf.animKeys; // refresh
      // Defensive resize if mask dimensions don't match the current ss/sh.
      const maskH = frame.mask?.length || 0;
      const maskW = (frame.mask && frame.mask[0]) ? frame.mask[0].length : 0;
      if (maskH !== sh || maskW !== ss) {
        frame.mask = Array.from({ length: sh }, () => new Array(ss).fill(0));
      }
    }
    merged.push(frame);
  }
  entry.frames = merged;
  if (resizedCount > 0) {
    // Mark dirty so the cleared masks persist; the user can save right away
    // and start repainting at the new resolution.
    markDirty('classMasks');
    console.warn(`[class-masks] class ${classId}: cleared ${resizedCount} mask(s) — animation spriteSize changed to ${ss}×${sh}, repaint required.`);
  }
  return entry;
}

function _cmFrame() {
  if (!selectedClassMask) return null;
  return selectedClassMask.frames[cmSelectedFrameIdx] || null;
}

function _cmCountMaskCells(mask) {
  let acc = 0, cloth = 0;
  if (!mask) return { acc, cloth };
  for (const row of mask) for (const v of row) {
    if (v === 1) acc++;
    else if (v === 2) cloth++;
  }
  return { acc, cloth };
}

function _cmFramePainted(frame) {
  if (!frame) return false;
  for (const row of frame.mask) for (const v of row) if (v !== 0) return true;
  return false;
}

// ========== Abilities Tab — class kit viewer ==========
// Renders one card per class showing:
//   • class sprite (idle frame from rotmg-classes-N.png) + name
//   • passive (name + description)
//   • each of the 4 hotbar abilities with icon, tags, MP/CD, effects,
//     scalings, per-skill-point levers
// Read-only — the JSON is still edited via the regular tabs / file edits.
// The viewer's job is to make a class's full kit legible at a glance.

const _STATUS_NAMES_VIEWER = {
    '0':'INVISIBLE', '1':'HEALING', '2':'PARALYZED', '3':'STUNNED', '4':'SPEEDY',
    '5':'HEAL', '6':'INVINCIBLE', '9':'TELEPORT', '11':'DAZED', '14':'DAMAGING',
    '15':'STASIS', '16':'CURSED', '17':'POISONED', '18':'ARMORED', '19':'BERSERK',
    '21':'SLOWED', '22':'ARMOR_BROKEN', '23':'TAUNT_TARGET', '24':'BRACED',
    '25':'PROTECTED', '26':'PHALANX_DOME',
    // Phase 3 (post-rework) palette + Heavy class additions. Keep in sync
    // with server StatusEffectType.java + webclient game.js STATUS_EFFECT_NAMES.
    '27':'WEAKEN', '28':'BLIND', '29':'WARDED', '30':'MANA_FOUNT',
    '31':'VULNERABLE', '32':'GROUNDED', '33':'MARKED_FOR_LOOT',
    '34':'EMPOWERED_STR', '35':'EMPOWERED_DEX',
    '36':'BLEEDING', '37':'FURY', '38':'WITHER'
};

function _statusNameViewer(id) {
    return _STATUS_NAMES_VIEWER[String(id)] || ('#' + id);
}

function _abilityById(id) {
    return abilitiesData.find(a => a.id === id) || null;
}
function _passiveById(id) {
    return passivesData.find(p => p.id === id) || null;
}
function _itemById(id) {
    return items.find(i => i.itemId === id) || null;
}

function _drawIdleClassSprite(canvas, classId, scale) {
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Preferred: per-class painted mask in character-class-masks.json (has the
    // dye region info). Some classes aren't masked yet (Ninja, the placeholder
    // heavy roles) — for those, fall through to the player animation entry
    // which always carries the canonical idle frame + spriteKey + spriteSize.
    const mask = classMasks.find(c => c.classId === classId);
    if (mask && mask.frames && mask.frames.length) {
        const img = images[mask.spriteKey];
        if (img) {
            const idle = mask.frames.find(f =>
                Array.isArray(f.animKeys) && f.animKeys.some(k => /idle/i.test(k))
            ) || mask.frames[0];
            const size = mask.spriteSize || 8;
            ctx.drawImage(img, idle.col * size, idle.row * size, size, size,
                          0, 0, canvas.width, canvas.height);
            return;
        }
    }
    // Animation fallback — find the matching player entry, prefer idle_side
    // then idle_front, then any frame.
    const anim = animations && animations.find(a => a.objectId === classId && a.objectType === 'player');
    if (!anim || !anim.spriteKey) return;
    const img = images[anim.spriteKey];
    if (!img) return;
    const sw = anim.spriteSize || 8;
    const sh = anim.spriteHeight && anim.spriteHeight > 0 ? anim.spriteHeight : sw;
    const a = anim.animations || {};
    const candidate = (a.idle_side && a.idle_side.frames && a.idle_side.frames[0])
                   || (a.idle_front && a.idle_front.frames && a.idle_front.frames[0])
                   || (a.idle_back && a.idle_back.frames && a.idle_back.frames[0]);
    if (!candidate) return;
    ctx.drawImage(img, candidate.col * sw, candidate.row * sh, sw, sh,
                  0, 0, canvas.width, canvas.height);
}

function _drawAbilityIconForViewer(canvas, ability) {
    if (!ability || !ability.spriteKey) return;
    const sw = ability.spriteSize || 8;
    const sh = ability.spriteHeight || sw;
    const img = images[ability.spriteKey];
    if (!img) return;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, (ability.col || 0) * sw, (ability.row || 0) * sh, sw, sh,
                  0, 0, canvas.width, canvas.height);
}

function _fmtDurMs(ms) {
    if (!ms || ms <= 0) return 'instant';
    if (ms >= 60000) {
        const m = Math.floor(ms / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        return s ? `${m}m ${s}s` : `${m}m`;
    }
    if (ms >= 1000) return (ms / 1000).toFixed(ms % 1000 ? 1 : 0) + 's';
    return ms + 'ms';
}

function _renderEffectLines(effects) {
    if (!Array.isArray(effects) || !effects.length) return '<em style="color:#665">no direct effects</em>';
    const lines = [];
    for (const e of effects) {
        const t = String(e.type || '').toUpperCase();
        if (t === 'STATUS_APPLY') {
            const tgt = (e.target || 'TARGET').replace(/_/g, ' ').toLowerCase();
            lines.push(`Apply <b style="color:#c8a86e">${_statusNameViewer(e.statusId)}</b> for <b>${_fmtDurMs(e.baseDurationMs)}</b> → ${tgt}`);
        } else if (t === 'PROJECTILE_GROUP') {
            lines.push(`Fires projectile group <b>${e.projectileGroupId}</b>`);
        } else if (t === 'HEAL') {
            const tgt = (e.target || 'SELF').replace(/_/g, ' ').toLowerCase();
            lines.push(`Heal <b style="color:#7fd17a">${e.baseMagnitude || 0}</b> HP → ${tgt}`);
        } else if (t === 'CLEANSE') {
            lines.push(`Cleanse status effects (up to <b>${e.baseMagnitude || '∞'}</b>) → allies`);
        } else if (t === 'SHIELD') {
            lines.push(`Shield <b>${e.baseMagnitude || 0}</b> HP`);
        } else if (t === 'TELEPORT') {
            lines.push('Teleport to target');
        } else {
            lines.push(t);
        }
    }
    return lines.map(l => `<div class="kit-effect">• ${l}</div>`).join('');
}

function _renderScalingLines(scalings) {
    if (!Array.isArray(scalings) || !scalings.length) return '<em style="color:#665">no stat scaling</em>';
    const lines = [];
    for (const sc of scalings) {
        const stat = String(sc.stat || '?').toUpperCase();
        const tgt  = String(sc.target || '?').replace(/_/g, ' ');
        const curve = String(sc.curve || 'LINEAR').toUpperCase();
        const cap  = sc.cap || 0;
        const coeff = sc.coeff;
        const isSP = stat === 'SKILL_POINTS' || stat === 'SKILLPOINTS' || stat === 'SP';
        let body;
        if (isSP) {
            body = `<b style="color:#ff9020">+${coeff}</b> ${tgt.toLowerCase()} per skill point`;
        } else if (curve === 'LINEAR_THRESHOLD' && cap) {
            body = `+${coeff}/<b>${stat}</b> over ${cap} → ${tgt.toLowerCase()}`;
        } else {
            body = `+${coeff}×<b>${stat}</b> → ${tgt.toLowerCase()}`;
        }
        lines.push(`<div class="kit-scaling">${body}</div>`);
    }
    return lines.join('');
}

function _renderAbilityCard(ab, slotIdx, classId) {
    if (!ab) return `<div class="kit-ability empty">Slot ${slotIdx + 1}: <em>empty</em></div>`;
    const tagPills = (ab.tags || [])
        .map(t => `<span class="kit-tag">${t}</span>`).join('');
    const mp = ab.mpCost > 0 ? `<span class="kit-stat"><span class="kit-stat-lbl">MP</span>${ab.mpCost}</span>` : '';
    const cd = ab.baseCooldownMs > 0
        ? `<span class="kit-stat"><span class="kit-stat-lbl">CD</span>${_fmtDurMs(ab.baseCooldownMs)}</span>` : '';
    const base = ab.baseDamage > 0
        ? `<span class="kit-stat"><span class="kit-stat-lbl">DMG</span>${ab.baseDamage}</span>` : '';
    const cap = (ab.maxSkillPoints && ab.maxSkillPoints > 0) ? ab.maxSkillPoints : 5;
    const cdRed = ab.cdReductionPerPointMs > 0
        ? `<div class="kit-spline">SP per-level: <b>−${ab.cdReductionPerPointMs}ms</b> CD &nbsp;·&nbsp; cap <b>${cap}</b></div>`
        : `<div class="kit-spline">SP cap: <b>${cap}</b></div>`;
    const iconId = `kit-icon-${classId}-${slotIdx}`;
    return `
      <div class="kit-ability">
        <div class="kit-row">
          <canvas id="${iconId}" class="kit-icon kit-icon-editable"
                  data-ability-id="${ab.id}" title="Click to change sprite"
                  width="40" height="40"></canvas>
          <div class="kit-ability-head">
            <div class="kit-ability-title">
              <span class="kit-slot-label">${slotIdx + 1}</span>
              <b>${ab.name || '?'}</b>
              <span class="kit-id">#${ab.id}</span>
            </div>
            <div class="kit-stats-row">${mp}${cd}${base}</div>
          </div>
        </div>
        <div class="kit-desc">${ab.description || ''}</div>
        <div class="kit-tags">${tagPills}</div>
        <div class="kit-section-hdr">Effects</div>
        ${_renderEffectLines(ab.effects)}
        <div class="kit-section-hdr">Scaling</div>
        ${_renderScalingLines(ab.scalings)}
        ${cdRed}
      </div>`;
}

function _renderClassCard(cls) {
    const passive = cls.abilityTree ? _passiveById(cls.abilityTree.passive) : null;
    const hot = (cls.abilityTree && cls.abilityTree.defaultHotbar) || [0, 0, 0, 0];
    const abs = hot.map(id => _abilityById(id));
    const spriteId = `kit-sprite-${cls.classId}`;
    const passiveHtml = passive
        ? `<div class="kit-passive">
             <div class="kit-section-hdr">Passive — <b style="color:#c8a86e">${passive.name || '?'}</b></div>
             <div class="kit-desc">${passive.description || ''}</div>
           </div>`
        : `<div class="kit-passive"><em style="color:#665">no passive bound</em></div>`;
    return `
      <div class="kit-card" data-class="${(cls.className || '').toLowerCase()}">
        <div class="kit-card-head">
          <canvas id="${spriteId}" class="kit-sprite" width="64" height="64"></canvas>
          <div>
            <div class="kit-class-name">${cls.className || ('Class ' + cls.classId)}</div>
            <div class="kit-class-meta">classId ${cls.classId}</div>
          </div>
        </div>
        ${passiveHtml}
        ${abs.map((a, i) => _renderAbilityCard(a, i, cls.classId)).join('')}
      </div>`;
}

function renderAbilitiesTab() {
    const grid = document.getElementById('abilitiesGrid');
    const countEl = document.getElementById('abilitiesCount');
    const searchEl = document.getElementById('abilitiesSearch');
    if (!grid) return;
    countEl.textContent = characterClasses.length + ' classes';
    const filter = (searchEl?.value || '').trim().toLowerCase();
    grid.innerHTML = characterClasses
        .filter(c => {
            if (!filter) return true;
            if ((c.className || '').toLowerCase().includes(filter)) return true;
            const hot = c.abilityTree?.defaultHotbar || [];
            return hot.some(id => {
                const a = _abilityById(id);
                return a && (a.name || '').toLowerCase().includes(filter);
            });
        })
        .map(_renderClassCard).join('');
    // Draw the sprites + icons after the HTML is in the DOM.
    for (const c of characterClasses) {
        const spr = document.getElementById('kit-sprite-' + c.classId);
        if (spr) _drawIdleClassSprite(spr, c.classId, 8);
        const hot = c.abilityTree?.defaultHotbar || [];
        for (let i = 0; i < hot.length; i++) {
            const canvas = document.getElementById('kit-icon-' + c.classId + '-' + i);
            if (canvas) _drawAbilityIconForViewer(canvas, _abilityById(hot[i]));
        }
    }
    if (searchEl && !searchEl._wired) {
        searchEl._wired = true;
        searchEl.addEventListener('input', renderAbilitiesTab);
    }
    // Click delegation for the editable icons (wired once on the grid root).
    if (grid && !grid._iconClickWired) {
        grid._iconClickWired = true;
        grid.addEventListener('click', (e) => {
            const cnv = e.target.closest && e.target.closest('.kit-icon-editable');
            if (!cnv) return;
            const aid = parseInt(cnv.dataset.abilityId, 10);
            if (!Number.isFinite(aid)) return;
            _openAbilityIconPicker(aid);
        });
    }
}

// ---------------- Ability icon picker ----------------
// Picks an ability's icon using the standard sprite-sheet picker (same one
// every other tab uses): the abilities grid is hidden, the sheet panel is
// shown so you can switch sheets via the dropdown, dial in spriteSize /
// gridHeight if needed, and click a cell. We capture {spriteKey, row, col,
// spriteSize, spriteHeight} from the sheet selector + click, write them to
// the ability, mark dirty, and pop back to the grid.

let abilityPickerTarget = null;  // ability id awaiting an icon pick (null = inactive)

function _openAbilityIconPicker(abilityId) {
    const ability = _abilityById(abilityId);
    if (!ability) return;
    abilityPickerTarget = abilityId;
    // Hide the abilities grid + show the shared sheet panel. Mirrors what
    // switchTab() does for the non-fullscreen tabs but stays on 'abilities'
    // so cancelling lands the user back on the grid.
    document.getElementById('abilitiesTab').style.display = 'none';
    const sheetPanel = document.querySelector('.sheet-panel');
    const handle = document.getElementById('resizeHandle');
    if (sheetPanel) sheetPanel.style.display = '';
    if (handle) handle.style.display = '';
    // Mount + populate the picker banner.
    _ensureAbilityPickerBanner();
    _updateAbilityPickerBanner(ability);
    // Engage standard pick mode so the next sheet click delivers a row/col.
    pickMode = true;
    document.body.style.cursor = 'crosshair';
}

function _ensureAbilityPickerBanner() {
    if (document.getElementById('abilityPickBanner')) return;
    const banner = document.createElement('div');
    banner.id = 'abilityPickBanner';
    banner.style.cssText = [
        'position:fixed', 'top:8px', 'left:50%', 'transform:translateX(-50%)',
        'z-index:9999', 'background:#1c1620', 'border:2px solid #c8a86e',
        'padding:8px 14px', 'border-radius:4px', 'font-size:12px',
        'color:#e8d8b8', 'display:flex', 'gap:12px', 'align-items:center',
        'box-shadow:0 2px 8px rgba(0,0,0,0.5)',
    ].join(';');
    banner.innerHTML = `
      <span style="color:#c8a86e">Picking icon for:</span>
      <span id="abilityPickName" style="color:#fff0a0;font-weight:700">?</span>
      <span style="color:#665">— pick the sheet in the toolbar, then click a cell.</span>
      <button id="abilityPickCancelBtn"
              style="margin-left:8px;background:#533;color:#fcc;border:1px solid #744;padding:3px 10px;border-radius:3px;cursor:pointer;font-size:11px">
        Cancel
      </button>`;
    document.body.appendChild(banner);
    banner.querySelector('#abilityPickCancelBtn').addEventListener('click', _cancelAbilityPick);
}

function _updateAbilityPickerBanner(ability) {
    const banner = document.getElementById('abilityPickBanner');
    if (!banner) return;
    banner.style.display = '';
    banner.querySelector('#abilityPickName').textContent =
        (ability && ability.name) ? ability.name : ('#' + (ability ? ability.id : '?'));
}

function _hideAbilityPickerBanner() {
    const banner = document.getElementById('abilityPickBanner');
    if (banner) banner.style.display = 'none';
}

function _cancelAbilityPick() {
    abilityPickerTarget = null;
    pickMode = false;
    document.body.style.cursor = '';
    _hideAbilityPickerBanner();
    // Re-render the abilities tab by re-entering it via switchTab so the
    // shared sheet panel / handle hide rules apply consistently.
    switchTab('abilities');
}

// Called from the shared sheet-click dispatcher (sheet click handler in
// editor.js). Returns true if it consumed the click, false to let the
// per-tab pick handlers run.
//
// Accepts an optional (wPx, hPx) pair so the multi-cell drag-rect picker
// can pass the actual selection dimensions. When the caller doesn't supply
// them, we fall back to the editor's current Grid W/H (single-cell click).
function _handleAbilitySpritePick(currentSheet, row, col, wPx, hPx) {
    if (abilityPickerTarget == null) return false;
    const ability = _abilityById(abilityPickerTarget);
    if (!ability) { _cancelAbilityPick(); return true; }
    const w = (typeof wPx === 'number' && wPx > 0) ? wPx : gridSize;
    const h = (typeof hPx === 'number' && hPx > 0) ? hPx : ((typeof gridHeight === 'number' && gridHeight > 0) ? gridHeight : w);
    ability.spriteKey    = currentSheet;
    ability.row          = row;
    ability.col          = col;
    ability.spriteSize   = w;
    ability.spriteHeight = (h !== w) ? h : 0;
    markDirty('abilities');
    _cancelAbilityPick();  // also re-renders the tab
    return true;
}

/**
 * Apply a sprite selection to whichever detail view is currently active and
 * in picker mode. Called from both the single-cell click handler (passes the
 * editor's current Grid W/H as the dimensions) and the multi-cell drag-rect
 * handler (passes the rect's actual pixel size). Keeping a single dispatcher
 * here means every detail view picks up multi-cell selection "for free" —
 * before this refactor only the animations tab supported drag-rect picking.
 *
 *   spriteKey  — sheet name
 *   row, col   — top-left CELL of the picked region (in current Grid W/H)
 *   wPx, hPx   — final dimensions in source pixels
 *
 * Per-detail-view spriteHeight is written as 0 when it equals spriteSize
 * (the canonical "same as width" encoding that the renderer expects).
 */
function applyPickToActiveContext(spriteKey, row, col, wPx, hPx) {
  const w = (typeof wPx === 'number' && wPx > 0) ? wPx : gridSize;
  const h = (typeof hPx === 'number' && hPx > 0) ? hPx : ((typeof gridHeight === 'number' && gridHeight > 0) ? gridHeight : w);
  const heightField = (h !== w) ? h : 0;

  // Ability picker takes priority — it's cross-tab (user is editing an
  // ability and the sheet panel happens to be on a different tab).
  if (typeof _handleAbilitySpritePick === 'function'
      && _handleAbilitySpritePick(spriteKey, row, col, w, h)) {
    return true;
  }

  if (activeTab === 'tiles' && selectedTile) {
    document.getElementById('detailSprite').value = spriteKey;
    document.getElementById('detailRow').value = row;
    document.getElementById('detailCol').value = col;
    document.getElementById('detailSpriteSize').value = w;
    document.getElementById('detailSpriteHeight').value = heightField;
    updatePreview();
    applyDetail();
    if (typeof pickBtn !== 'undefined' && pickBtn) {
      pickBtn.classList.remove('active');
      pickBtn.textContent = 'Pick from Sheet';
    }
    return true;
  }
  if (activeTab === 'items' && selectedItem) {
    document.getElementById('itemSprite').value = spriteKey;
    document.getElementById('itemRow').value = row;
    document.getElementById('itemCol').value = col;
    document.getElementById('itemSpriteSize').value = w;
    document.getElementById('itemSpriteHeight').value = heightField;
    applyItemDetail();
    const btn = document.getElementById('pickItemSpriteBtn');
    if (btn) { btn.classList.remove('active'); btn.textContent = 'Pick Sprite'; }
    return true;
  }
  if (activeTab === 'enemies' && selectedEnemy) {
    document.getElementById('enemySprite').value = spriteKey;
    document.getElementById('enemyRow').value = row;
    document.getElementById('enemyCol').value = col;
    document.getElementById('enemySpriteSize').value = w;
    document.getElementById('enemySpriteHeight').value = heightField;
    updateEnemyPreview();
    applyEnemyDetail();
    const btn = document.getElementById('pickEnemySpriteBtn');
    if (btn) { btn.classList.remove('active'); btn.textContent = 'Pick Sprite'; }
    return true;
  }
  if (activeTab === 'projgroups' && selectedPgTab) {
    document.getElementById('pgDetailSprite').value = spriteKey;
    document.getElementById('pgDetailRow').value = row;
    document.getElementById('pgDetailCol').value = col;
    document.getElementById('pgDetailSpriteSize').value = w;
    document.getElementById('pgDetailSpriteHeight').value = heightField;
    updatePgTabPreview();
    applyPgTabDetail();
    const btn = document.getElementById('pickPgSpriteBtn');
    if (btn) { btn.classList.remove('active'); btn.textContent = 'Pick Sprite'; }
    return true;
  }
  if (activeTab === 'portals' && selectedPortal) {
    document.getElementById('portalSprite').value = spriteKey;
    document.getElementById('portalRow').value = row;
    document.getElementById('portalCol').value = col;
    document.getElementById('portalSpriteSize').value = w;
    document.getElementById('portalSpriteHeight').value = heightField;
    updatePortalPreview();
    applyPortalDetail();
    const btn = document.getElementById('pickPortalSpriteBtn');
    if (btn) { btn.classList.remove('active'); btn.textContent = 'Pick Sprite'; }
    return true;
  }
  if (activeTab === 'lootcontainers' && selectedLootContainer) {
    document.getElementById('lcSprite').value = spriteKey;
    document.getElementById('lcRow').value = row;
    document.getElementById('lcCol').value = col;
    document.getElementById('lcSpriteSize').value = w;
    document.getElementById('lcSpriteHeight').value = heightField;
    updateLcPreview();
    applyLcDetail();
    const btn = document.getElementById('pickLcSpriteBtn');
    if (btn) { btn.classList.remove('active'); btn.textContent = 'Pick Sprite'; }
    return true;
  }
  if (activeTab === 'animations' && animPickingFrame) {
    // Animations are different from the other detail views: each frame can
    // override the parent animation's spriteSize with its own
    // spriteWidth/spriteHeight. Only emit those overrides when the picked
    // dimensions differ from the parent so single-cell picks stay clean.
    const { anim, animName, frameIdx } = animPickingFrame;
    if (currentSheet !== anim.spriteKey) {
      anim.spriteKey = currentSheet;
      document.getElementById('animSpriteKey').value = currentSheet;
    }
    if (!anim.spriteSize) anim.spriteSize = gridSize;
    if (anim.spriteHeight == null) anim.spriteHeight = gridHeight;
    document.getElementById('animSpriteSize').value = anim.spriteSize;
    document.getElementById('animSpriteHeight').value = anim.spriteHeight || 0;
    const parentW = anim.spriteSize;
    const parentH = (anim.spriteHeight && anim.spriteHeight > 0) ? anim.spriteHeight : parentW;
    const frame = { row, col };
    if (w !== parentW) frame.spriteWidth  = w;
    if (h !== parentH) frame.spriteHeight = h;
    anim.animations[animName].frames[frameIdx] = frame;
    markDirty('animations');
    renderAnimSets(anim);
    updateAnimPreview(anim);
    animPickingFrame = null;
    return true;
  }
  return false;
}

function renderClassMaskList(filter = '') {
  const list = document.getElementById('cmListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  // Drive the list from the player animations so every class shows up,
  // even ones that don't have a mask saved yet.
  const players = animations.filter(a => a.objectType === 'player').sort((a, b) => a.objectId - b.objectId);
  document.getElementById('cmCount').textContent = players.length;
  players.forEach(a => {
    const label = a.className || ('class:' + a.objectId);
    if (lower && !label.toLowerCase().includes(lower) && !String(a.objectId).includes(lower)) return;
    const entry = classMasks.find(m => m.classId === a.objectId);
    const totalFrames = _cmCollectFrames(a.objectId).length;
    let painted = 0;
    if (entry && entry.frames) {
      for (const f of entry.frames) if (_cmFramePainted(f)) painted++;
    }
    const status = totalFrames === 0
      ? '(no frames)'
      : `${painted} / ${totalFrames} frames painted`;
    const row = document.createElement('div');
    row.className = 'tile-row';
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = a.objectId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = label;
    const stat = document.createElement('span');
    stat.style.cssText = 'color:#888;font-size:11px';
    stat.textContent = status;
    row.append(id, name, stat);
    row.addEventListener('click', () => selectClassMask(a.objectId));
    list.appendChild(row);
  });
}

function selectClassMask(classId) {
  const entry = _cmEnsureEntry(classId);
  if (!entry) return;
  selectedClassMask = entry;
  cmSelectedFrameIdx = 0;
  document.getElementById('cmListView').style.display = 'none';
  document.querySelector('#classmasksTab .tile-header').style.display = 'none';
  document.getElementById('cmDetail').style.display = '';
  showClassMaskDetail(entry);
}

function deselectClassMask() {
  selectedClassMask = null;
  document.getElementById('cmDetail').style.display = 'none';
  document.getElementById('cmListView').style.display = '';
  document.querySelector('#classmasksTab .tile-header').style.display = '';
  renderClassMaskList(document.getElementById('cmSearch').value);
}

function showClassMaskDetail(entry) {
  document.getElementById('cmDetailTitle').textContent = entry.className || ('Class ' + entry.classId);
  document.getElementById('cmClassId').value = entry.classId;
  document.getElementById('cmSpriteKey').value = entry.spriteKey;
  renderFrameList(entry);
  populateCopyFromOptions(entry);
  drawCurrentFrame();
}

function drawCurrentFrame() {
  const frame = _cmFrame();
  const labelEl = document.getElementById('cmFrameLabel');
  const rcEl = document.getElementById('cmRowColLabel');
  if (!frame) {
    labelEl.textContent = '(no frame)';
    rcEl.textContent = '-';
    return;
  }
  labelEl.textContent = frame.animKeys.join(', ');
  rcEl.textContent = `r${frame.row}, c${frame.col}`;
  drawClassMaskSprite();
  drawClassMaskOverlay();
  drawClassMaskPreview();
  updateMaskCounts();
  updateClassTotals();
}

function renderFrameList(entry) {
  const list = document.getElementById('cmFrameList');
  list.innerHTML = '';
  if (!entry.frames || !entry.frames.length) {
    list.innerHTML = '<div style="color:#888;font-size:11px;padding:6px">No frames found in animations.json for this class.</div>';
    return;
  }
  const ss = entry.spriteSize || 8;
  const sh = (entry.frames[0].mask && entry.frames[0].mask.length) || ss;
  const img = images[entry.spriteKey];
  entry.frames.forEach((f, idx) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px;border-radius:3px;cursor:pointer;margin-bottom:2px;' +
      (idx === cmSelectedFrameIdx ? 'background:#2a2030;border:1px solid #c8a86e' : 'border:1px solid transparent');
    // Thumbnail: 32×32 sprite + faint mask overlay
    const thumb = document.createElement('canvas');
    thumb.width = 32; thumb.height = 32;
    const tctx = thumb.getContext('2d');
    tctx.imageSmoothingEnabled = false;
    if (img) tctx.drawImage(img, f.col * ss, f.row * sh, ss, sh, 0, 0, 32, 32);
    // Mask tint
    const cellW = 32 / ss, cellH = 32 / sh;
    for (let y = 0; y < f.mask.length; y++) {
      for (let x = 0; x < (f.mask[y] || []).length; x++) {
        const v = f.mask[y][x];
        if (v === 1) tctx.fillStyle = 'rgba(255,90,40,0.45)';
        else if (v === 2) tctx.fillStyle = 'rgba(60,140,255,0.45)';
        else continue;
        tctx.fillRect(x * cellW, y * cellH, cellW, cellH);
      }
    }
    const label = document.createElement('div');
    label.style.cssText = 'flex:1;min-width:0;font-size:10px';
    const animsText = f.animKeys.join(', ');
    const painted = _cmFramePainted(f);
    const dot = painted ? '<span style="color:#8f8">●</span>' : '<span style="color:#555">○</span>';
    label.innerHTML = `<div style="color:#c8a86e;font-weight:bold">r${f.row}c${f.col} ${dot}</div>` +
                     `<div style="color:#888;font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${animsText}">${animsText}</div>`;
    row.appendChild(thumb);
    row.appendChild(label);
    row.addEventListener('click', () => {
      cmSelectedFrameIdx = idx;
      renderFrameList(entry);
      drawCurrentFrame();
    });
    list.appendChild(row);
  });
}

function populateCopyFromOptions(entry) {
  const sel = document.getElementById('cmCopyFromSelect');
  sel.innerHTML = '';
  if (!entry.frames) return;
  entry.frames.forEach((f, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    const painted = _cmFramePainted(f);
    opt.textContent = `${painted ? '●' : '○'} r${f.row}c${f.col} (${f.animKeys[0] || '-'})`;
    sel.appendChild(opt);
  });
}

function drawClassMaskSprite() {
  const cvs = document.getElementById('cmSpriteCanvas');
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, cvs.width, cvs.height);
  const frame = _cmFrame();
  if (!frame || !selectedClassMask) return;
  const img = images[selectedClassMask.spriteKey];
  if (!img) return;
  const ss = selectedClassMask.spriteSize || 8;
  const sh = frame.mask.length || ss;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, frame.col * ss, frame.row * sh, ss, sh, 0, 0, cvs.width, cvs.height);
}

function drawClassMaskOverlay() {
  const cvs = document.getElementById('cmMaskCanvas');
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, cvs.width, cvs.height);
  const frame = _cmFrame();
  if (!frame || !selectedClassMask) return;
  const ss = selectedClassMask.spriteSize || 8;
  const sh = frame.mask.length || ss;
  const cellW = cvs.width / ss;
  const cellH = cvs.height / sh;
  // Faint grid
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= ss; x++) { ctx.beginPath(); ctx.moveTo(x * cellW, 0); ctx.lineTo(x * cellW, cvs.height); ctx.stroke(); }
  for (let y = 0; y <= sh; y++) { ctx.beginPath(); ctx.moveTo(0, y * cellH); ctx.lineTo(cvs.width, y * cellH); ctx.stroke(); }
  // Mask tints — accessory red, clothing blue
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < ss; x++) {
      const v = frame.mask[y][x];
      if (v === 1) ctx.fillStyle = 'rgba(255,90,40,0.45)';
      else if (v === 2) ctx.fillStyle = 'rgba(60,140,255,0.45)';
      else continue;
      ctx.fillRect(x * cellW, y * cellH, cellW, cellH);
    }
  }
}

function drawClassMaskPreview() {
  // Apply a hue-shifted recolor to mask pixels so the user can see what dyes
  // would do. Accessory tinted to red-orange, clothing to blue. Visual sanity
  // check only — the final renderer will use player-chosen colors.
  const cvs = document.getElementById('cmPreviewCanvas');
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, cvs.width, cvs.height);
  const frame = _cmFrame();
  if (!frame || !selectedClassMask) return;
  const img = images[selectedClassMask.spriteKey];
  if (!img) return;
  const ss = selectedClassMask.spriteSize || 8;
  const sh = frame.mask.length || ss;
  const off = document.createElement('canvas');
  off.width = ss; off.height = sh;
  const offCtx = off.getContext('2d');
  offCtx.imageSmoothingEnabled = false;
  offCtx.drawImage(img, frame.col * ss, frame.row * sh, ss, sh, 0, 0, ss, sh);
  const data = offCtx.getImageData(0, 0, ss, sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < ss; x++) {
      const i = (y * ss + x) * 4;
      if (data.data[i + 3] === 0) continue;
      const v = frame.mask[y][x];
      if (v === 0) continue;
      const r = data.data[i], g = data.data[i + 1], b = data.data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (v === 1) {
        data.data[i] = Math.min(255, lum * 1.2);
        data.data[i + 1] = lum * 0.4;
        data.data[i + 2] = lum * 0.2;
      } else if (v === 2) {
        data.data[i] = lum * 0.2;
        data.data[i + 1] = lum * 0.5;
        data.data[i + 2] = Math.min(255, lum * 1.3);
      }
    }
  }
  offCtx.putImageData(data, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, 0, 0, cvs.width, cvs.height);
}

function updateMaskCounts() {
  const frame = _cmFrame();
  const { acc, cloth } = _cmCountMaskCells(frame && frame.mask);
  document.getElementById('cmAccCount').textContent = acc;
  document.getElementById('cmClothCount').textContent = cloth;
}

function updateClassTotals() {
  if (!selectedClassMask) return;
  const total = selectedClassMask.frames.length;
  let painted = 0;
  for (const f of selectedClassMask.frames) if (_cmFramePainted(f)) painted++;
  document.getElementById('cmPaintedFrames').textContent = painted;
  document.getElementById('cmTotalFrames').textContent = total;
}

function _cmCellFromEvent(e) {
  const frame = _cmFrame();
  if (!frame) return null;
  const cvs = document.getElementById('cmMaskCanvas');
  const rect = cvs.getBoundingClientRect();
  const ss = selectedClassMask.spriteSize || 8;
  const sh = frame.mask.length || ss;
  const x = Math.floor((e.clientX - rect.left) / rect.width * ss);
  const y = Math.floor((e.clientY - rect.top) / rect.height * sh);
  if (x < 0 || x >= ss || y < 0 || y >= sh) return null;
  return { x, y };
}

function paintClassMaskCell(x, y, value) {
  const frame = _cmFrame();
  if (!frame || !frame.mask[y]) return;
  if (frame.mask[y][x] === value) return;
  frame.mask[y][x] = value;
  drawClassMaskOverlay();
  drawClassMaskPreview();
  updateMaskCounts();
  // Cheap incremental update: just redraw the frame strip + class totals so
  // the painted-dot indicator + counts update live without a full rebuild.
  renderFrameList(selectedClassMask);
  populateCopyFromOptions(selectedClassMask);
  updateClassTotals();
  markDirty('classMasks');
}

function _cmEyeRowSeed(frame) {
  // Find the row with the highest count of "dark" pixels (luminance < 60 with
  // alpha > 0) on this frame. Mark every non-transparent pixel above as
  // accessory (1) and below as clothing (2); leave the eye row itself as 0.
  // Returns true on success, false if no recognizable eye row.
  if (!selectedClassMask) return false;
  const img = images[selectedClassMask.spriteKey];
  if (!img) return false;
  const ss = selectedClassMask.spriteSize || 8;
  const sh = frame.mask.length || ss;
  const off = document.createElement('canvas');
  off.width = ss; off.height = sh;
  const offCtx = off.getContext('2d');
  offCtx.imageSmoothingEnabled = false;
  offCtx.drawImage(img, frame.col * ss, frame.row * sh, ss, sh, 0, 0, ss, sh);
  const data = offCtx.getImageData(0, 0, ss, sh).data;
  let bestRow = -1, bestCount = 0;
  for (let y = 0; y < sh; y++) {
    let darkCount = 0;
    for (let x = 0; x < ss; x++) {
      const i = (y * ss + x) * 4;
      if (data[i + 3] === 0) continue;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < 60) darkCount++;
    }
    if (darkCount > bestCount) { bestCount = darkCount; bestRow = y; }
  }
  if (bestRow < 0 || bestCount < 2) return false;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < ss; x++) {
      const i = (y * ss + x) * 4;
      if (data[i + 3] === 0) { frame.mask[y][x] = 0; continue; }
      if (y < bestRow) frame.mask[y][x] = 1;
      else if (y > bestRow) frame.mask[y][x] = 2;
      else frame.mask[y][x] = 0;
    }
  }
  return true;
}

function autoSeedCurrentFrame() {
  const frame = _cmFrame();
  if (!frame) return;
  if (!_cmEyeRowSeed(frame)) {
    alert('Could not auto-detect an eye row on this frame (not enough dark pixels). Paint manually or copy from another frame.');
    return;
  }
  drawClassMaskOverlay();
  drawClassMaskPreview();
  updateMaskCounts();
  renderFrameList(selectedClassMask);
  populateCopyFromOptions(selectedClassMask);
  updateClassTotals();
  markDirty('classMasks');
}

function autoSeedAllFrames() {
  if (!selectedClassMask) return;
  if (!confirm('Run eye-row auto-seed on every frame in this class? Frames where detection fails will be left as-is.')) return;
  let succeeded = 0, failed = 0;
  for (const f of selectedClassMask.frames) {
    if (_cmEyeRowSeed(f)) succeeded++; else failed++;
  }
  drawCurrentFrame();
  renderFrameList(selectedClassMask);
  populateCopyFromOptions(selectedClassMask);
  markDirty('classMasks');
  alert(`Auto-seed complete: ${succeeded} frame(s) seeded, ${failed} skipped (no eye row detected).`);
}

function copyMaskFromFrame() {
  if (!selectedClassMask) return;
  const sel = document.getElementById('cmCopyFromSelect');
  const srcIdx = parseInt(sel.value, 10);
  if (!Number.isFinite(srcIdx) || srcIdx === cmSelectedFrameIdx) return;
  const src = selectedClassMask.frames[srcIdx];
  const dst = _cmFrame();
  if (!src || !dst) return;
  // Copy cell-by-cell — frame masks are the same dimensions because all
  // frames share the class's spriteSize/spriteHeight.
  for (let y = 0; y < dst.mask.length; y++) {
    for (let x = 0; x < dst.mask[y].length; x++) {
      dst.mask[y][x] = (src.mask[y] && src.mask[y][x]) || 0;
    }
  }
  drawClassMaskOverlay();
  drawClassMaskPreview();
  updateMaskCounts();
  renderFrameList(selectedClassMask);
  populateCopyFromOptions(selectedClassMask);
  updateClassTotals();
  markDirty('classMasks');
}

function _cmBindOnce() {
  if (window._cmBound) return;
  window._cmBound = true;
  document.getElementById('cmBackBtn').addEventListener('click', deselectClassMask);
  document.getElementById('cmSearch').addEventListener('input', e => renderClassMaskList(e.target.value));
  document.getElementById('cmAutoSeedBtn').addEventListener('click', autoSeedCurrentFrame);
  document.getElementById('cmAutoSeedAllBtn').addEventListener('click', autoSeedAllFrames);
  document.getElementById('cmCopyFromBtn').addEventListener('click', copyMaskFromFrame);
  document.getElementById('cmClearBtn').addEventListener('click', () => {
    const frame = _cmFrame();
    if (!frame) return;
    if (!confirm('Clear all mask pixels for this frame?')) return;
    for (const row of frame.mask) row.fill(0);
    drawClassMaskOverlay();
    drawClassMaskPreview();
    updateMaskCounts();
    renderFrameList(selectedClassMask);
    populateCopyFromOptions(selectedClassMask);
    updateClassTotals();
    markDirty('classMasks');
  });
  document.getElementById('applyCmBtn').addEventListener('click', () => {
    // No structural changes here — the mask grid is mutated in place. Apply
    // is just a visual confirmation; "Save All" is what writes to disk.
    document.getElementById('saveStatus').textContent = 'Mask updated (use Save All)';
    document.getElementById('saveStatus').style.color = '#8f8';
  });
  document.querySelectorAll('.cm-brush').forEach(btn => {
    btn.addEventListener('click', () => {
      cmCurrentBrush = parseInt(btn.dataset.brush, 10);
      document.querySelectorAll('.cm-brush').forEach(b => {
        const v = parseInt(b.dataset.brush, 10);
        if (v === cmCurrentBrush) {
          b.classList.add('active');
          if (v === 0) { b.style.background = '#444'; b.style.color = '#fff'; b.style.border = '1px solid #888'; }
          else if (v === 1) { b.style.background = '#8a4a3a'; b.style.color = '#fff'; b.style.border = '1px solid #c87060'; }
          else if (v === 2) { b.style.background = '#3a4a8a'; b.style.color = '#fff'; b.style.border = '1px solid #6080c8'; }
        } else {
          b.classList.remove('active');
          b.style.background = '';
          b.style.color = '';
          b.style.border = '';
        }
      });
    });
  });
  const mc = document.getElementById('cmMaskCanvas');
  mc.addEventListener('contextmenu', e => e.preventDefault());
  mc.addEventListener('mousedown', e => {
    if (!_cmFrame()) return;
    cmIsDrawing = true;
    cmIsErasing = (e.button === 2);
    const cell = _cmCellFromEvent(e);
    if (cell) paintClassMaskCell(cell.x, cell.y, cmIsErasing ? 0 : cmCurrentBrush);
  });
  window.addEventListener('mouseup', () => { cmIsDrawing = false; cmIsErasing = false; });
  mc.addEventListener('mousemove', e => {
    if (!cmIsDrawing || !_cmFrame()) return;
    const cell = _cmCellFromEvent(e);
    if (cell) paintClassMaskCell(cell.x, cell.y, cmIsErasing ? 0 : cmCurrentBrush);
  });
}

// ========== TABS ==========
// ========== PORTALS EDITOR ==========
async function loadPortals() {
  portals = await (await fetch(`${BASE}/portals.json`)).json();
  portals.sort((a, b) => a.portalId - b.portalId);
  document.getElementById('portalCount').textContent = portals.length;
}

function portalOptions() { return portals.map(p => ({id: p.portalId, label: `[${p.portalId}] ${p.portalName}`})); }
function mapOptions() { return maps.map(m => ({id: m.mapId, label: `[${m.mapId}] ${m.mapName}`})); }

function renderPortalList(filter) {
  const list = document.getElementById('portalListView');
  list.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  portals.forEach(p => {
    if (lower && !p.portalName.toLowerCase().includes(lower) && !String(p.portalId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedPortal && selectedPortal.portalId === p.portalId ? ' selected' : '');
    const cvs = document.createElement('canvas'); cvs.width = 28; cvs.height = 28;
    drawSpritePreview(cvs, p.spriteKey, p.row || 0, p.col || 0, p.spriteSize, p.spriteHeight);
    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = p.portalId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = p.portalName;
    const mapName = maps.find(m => m.mapId === p.mapId);
    const target = document.createElement('span'); target.style.cssText = 'color:#8080e0;font-size:11px';
    target.textContent = mapName ? `→ ${mapName.mapName}` : `→ map:${p.mapId}`;
    row.append(cvs, id, name, target);
    row.addEventListener('click', () => selectPortal(p));
    list.appendChild(row);
  });
}

function selectPortal(p) {
  selectedPortal = p;
  document.getElementById('portalListView').style.display = 'none';
  document.querySelector('#portalsTab .tile-header').style.display = 'none';
  showPortalDetail(p);
}

function deselectPortal() {
  selectedPortal = null;
  document.getElementById('portalDetail').style.display = 'none';
  document.getElementById('portalListView').style.display = '';
  document.querySelector('#portalsTab .tile-header').style.display = '';
  renderPortalList(document.getElementById('portalSearch').value);
}

function showPortalDetail(p) {
  document.getElementById('portalDetail').style.display = '';
  document.getElementById('portalTitle').textContent = `Portal ${p.portalId}: ${p.portalName}`;
  document.getElementById('portalIdField').value = p.portalId;
  document.getElementById('portalNameField').value = p.portalName || '';
  document.getElementById('portalMapId').value = p.mapId != null ? p.mapId : 0;
  document.getElementById('portalTargetNodeId').value = p.targetNodeId || '';
  document.getElementById('portalSprite').value = p.spriteKey || '';
  document.getElementById('portalRow').value = p.row || 0;
  document.getElementById('portalCol').value = p.col || 0;
  document.getElementById('portalSpriteSize').value = p.spriteSize || 8;
  document.getElementById('portalSpriteHeight').value = p.spriteHeight || 0;
  refreshSpriteHeightHint('portalSpriteSize', 'portalSpriteHeight');
  updatePortalPreview();
  // Enhance target map with dropdown
  enhanceWithDropdown('portalMapId', mapOptions);
}

function updatePortalPreview() {
  const cvs = document.getElementById('portalPreviewCanvas');
  const spriteKey = document.getElementById('portalSprite').value;
  const row = parseInt(document.getElementById('portalRow').value) || 0;
  const col = parseInt(document.getElementById('portalCol').value) || 0;
  const ssEl = document.getElementById('portalSpriteSize');
  const shEl = document.getElementById('portalSpriteHeight');
  const ss = ssEl ? (parseInt(ssEl.value) || 8) : 8;
  const sh = shEl ? (parseInt(shEl.value) || 0) : 0;
  drawSpritePreview(cvs, spriteKey, row, col, ss, sh || ss);
}

function applyPortalDetail() {
  if (!selectedPortal) return;
  const p = portals.find(x => x.portalId === selectedPortal.portalId);
  if (!p) return;
  p.portalName = document.getElementById('portalNameField').value;
  p.mapId = parseInt(document.getElementById('portalMapId').value) || 0;
  const nodeId = document.getElementById('portalTargetNodeId').value.trim();
  if (nodeId) p.targetNodeId = nodeId; else delete p.targetNodeId;
  p.spriteKey = document.getElementById('portalSprite').value;
  p.row = parseInt(document.getElementById('portalRow').value) || 0;
  p.col = parseInt(document.getElementById('portalCol').value) || 0;
  p.spriteSize = parseInt(document.getElementById('portalSpriteSize').value) || 8;
  p.spriteHeight = parseInt(document.getElementById('portalSpriteHeight').value) || 0;
  markDirty('portals');
  document.getElementById('portalTitle').textContent = `Portal ${p.portalId}: ${p.portalName}`;
  updatePortalPreview();
}

function addPortal() {
  const maxId = portals.reduce((max, p) => Math.max(max, p.portalId), 0);
  const newPortal = {
    portalId: maxId + 1, portalName: 'New_Portal_' + (maxId + 1),
    mapId: 0,
    row: 0, col: 0, spriteKey: 'rotmg-tiles-2.png'
  };
  portals.push(newPortal);
  portals.sort((a, b) => a.portalId - b.portalId);
  document.getElementById('portalCount').textContent = portals.length;
  markDirty('portals');
  selectPortal(newPortal);
}

function deletePortal() {
  if (!selectedPortal) return;
  if (!confirm(`Delete portal ${selectedPortal.portalId} (${selectedPortal.portalName})?`)) return;
  portals = portals.filter(p => p.portalId !== selectedPortal.portalId);
  document.getElementById('portalCount').textContent = portals.length;
  markDirty('portals');
  deselectPortal();
}

// ========== LOOT CONTAINERS ==========
async function loadLootContainers() {
  try {
    const res = await fetch(`${BASE}/loot-containers.json`);
    if (!res.ok) { lootContainers = []; return; }
    const data = await res.json();
    lootContainers = Array.isArray(data) ? data : [];
    lootContainers.sort((a, b) => a.tierId - b.tierId);
  } catch (e) { lootContainers = []; }
  document.getElementById('lcCount').textContent = lootContainers.length;
}

function renderLcList(filter = '') {
  const container = document.getElementById('lcListView');
  container.innerHTML = '';
  const lower = (filter || '').toLowerCase();
  lootContainers.forEach(lc => {
    if (lower && !(lc.name || '').toLowerCase().includes(lower) && !String(lc.tierId).includes(lower)) return;
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedLootContainer && selectedLootContainer.tierId === lc.tierId ? ' selected' : '');

    const cvs = document.createElement('canvas'); cvs.width = 32; cvs.height = 32;
    drawSpritePreview(cvs, lc.spriteKey, lc.row || 0, lc.col || 0, lc.spriteSize, lc.spriteHeight);

    const id = document.createElement('span'); id.className = 'tile-id'; id.textContent = lc.tierId;
    const name = document.createElement('span'); name.className = 'tile-name'; name.textContent = lc.name || '(unnamed)';
    row.append(cvs, id, name);
    row.addEventListener('click', () => selectLootContainer(lc));
    container.appendChild(row);
  });
  document.getElementById('lcCount').textContent = lootContainers.length;
}

function selectLootContainer(lc) {
  selectedLootContainer = lc;
  document.getElementById('lcListView').style.display = 'none';
  document.querySelector('#lootcontainersTab .tile-header').style.display = 'none';
  showLootContainerDetail(lc);
}

function deselectLootContainer() {
  selectedLootContainer = null;
  document.getElementById('lcDetail').style.display = 'none';
  document.getElementById('lcListView').style.display = '';
  document.querySelector('#lootcontainersTab .tile-header').style.display = '';
  renderLcList(document.getElementById('lcSearch').value);
}

function showLootContainerDetail(lc) {
  document.getElementById('lcDetail').style.display = '';
  document.getElementById('lcTitle').textContent = `${lc.name || 'Loot Bag'} (tier ${lc.tierId})`;
  document.getElementById('lcTierId').value = lc.tierId;
  document.getElementById('lcName').value = lc.name || '';
  document.getElementById('lcFullSize').checked = !!lc.fullSize;
  document.getElementById('lcSprite').value = lc.spriteKey || '';
  document.getElementById('lcRow').value = lc.row || 0;
  document.getElementById('lcCol').value = lc.col || 0;
  document.getElementById('lcSpriteSize').value = lc.spriteSize || 8;
  document.getElementById('lcSpriteHeight').value = lc.spriteHeight || 0;
  refreshSpriteHeightHint('lcSpriteSize', 'lcSpriteHeight');
  updateLcPreview();
}

function updateLcPreview() {
  const cvs = document.getElementById('lcPreviewCanvas');
  const spriteKey = document.getElementById('lcSprite').value;
  const row = parseInt(document.getElementById('lcRow').value) || 0;
  const col = parseInt(document.getElementById('lcCol').value) || 0;
  const ss = parseInt(document.getElementById('lcSpriteSize').value) || 8;
  const shRaw = parseInt(document.getElementById('lcSpriteHeight').value) || 0;
  drawSpritePreview(cvs, spriteKey, row, col, ss, shRaw || ss);
}

function applyLcDetail() {
  if (!selectedLootContainer) return;
  const lc = lootContainers.find(x => x.tierId === selectedLootContainer.tierId);
  if (!lc) return;
  // Tier ID is the primary key; allow editing but enforce uniqueness.
  const newTierId = parseInt(document.getElementById('lcTierId').value);
  if (!Number.isNaN(newTierId) && newTierId !== lc.tierId) {
    if (lootContainers.some(other => other !== lc && other.tierId === newTierId)) {
      alert(`Tier ID ${newTierId} already in use.`);
      document.getElementById('lcTierId').value = lc.tierId;
    } else {
      lc.tierId = newTierId;
      selectedLootContainer = lc;
    }
  }
  lc.name = document.getElementById('lcName').value;
  lc.fullSize = document.getElementById('lcFullSize').checked;
  lc.spriteKey = document.getElementById('lcSprite').value;
  lc.row = parseInt(document.getElementById('lcRow').value) || 0;
  lc.col = parseInt(document.getElementById('lcCol').value) || 0;
  lc.spriteSize = parseInt(document.getElementById('lcSpriteSize').value) || 8;
  lc.spriteHeight = parseInt(document.getElementById('lcSpriteHeight').value) || 0;
  lootContainers.sort((a, b) => a.tierId - b.tierId);
  markDirty('lootContainers');
  document.getElementById('lcTitle').textContent = `${lc.name || 'Loot Bag'} (tier ${lc.tierId})`;
  updateLcPreview();
  renderLcList(document.getElementById('lcSearch').value);
}

function addLootContainer() {
  const maxId = lootContainers.reduce((m, lc) => Math.max(m, lc.tierId), -2);
  const newLc = {
    tierId: maxId + 1,
    name: 'New_Bag_' + (maxId + 1),
    spriteKey: 'rotmg-misc.png',
    row: 9, col: 0,
    spriteSize: 8,
    fullSize: false
  };
  lootContainers.push(newLc);
  lootContainers.sort((a, b) => a.tierId - b.tierId);
  markDirty('lootContainers');
  selectLootContainer(newLc);
}

function deleteLootContainer() {
  if (!selectedLootContainer) return;
  if (!confirm(`Delete loot bag tier ${selectedLootContainer.tierId} (${selectedLootContainer.name})?`)) return;
  lootContainers = lootContainers.filter(lc => lc.tierId !== selectedLootContainer.tierId);
  markDirty('lootContainers');
  deselectLootContainer();
}

// ========== DELETE HELPERS (items, maps, animations, setpieces, realm events, terrains) ==========
// The data service POSTs the entire array on save, so deletion is purely
// local: drop the entry, mark dirty, refresh the UI. No DELETE endpoint needed.

function deleteItem() {
  if (!selectedItem) return;
  if (!confirm(`Delete item ${selectedItem.itemId} (${selectedItem.name})?`)) return;
  items = items.filter(i => i.itemId !== selectedItem.itemId);
  const cnt = document.getElementById('itemCount');
  if (cnt) cnt.textContent = items.length;
  markDirty('items');
  deselectItem();
}

function deleteMap() {
  if (!selectedMap) return;
  if (!confirm(`Delete map ${selectedMap.mapId} (${selectedMap.mapName})? Static spawns, portals, and set-pieces on this map will be lost.`)) return;
  // Refuse if any portals point at this map — would orphan them silently.
  const inbound = portals.filter(p => p.mapId === selectedMap.mapId);
  if (inbound.length > 0) {
    const names = inbound.map(p => `#${p.portalId} ${p.portalName}`).join(', ');
    if (!confirm(`${inbound.length} portal(s) target this map: ${names}. Delete anyway? Those portals will point at a missing map.`)) return;
  }
  maps = maps.filter(m => m.mapId !== selectedMap.mapId);
  const cnt = document.getElementById('mapCount');
  if (cnt) cnt.textContent = maps.length;
  markDirty('maps');
  deselectMap();
}

function deleteAnimation() {
  if (!selectedAnim) return;
  const label = (selectedAnim.className || 'class') + ' / ' + (selectedAnim.spriteKey || '?');
  if (!confirm(`Delete animation set "${label}"?`)) return;
  animations = animations.filter(a => a !== selectedAnim);
  const cnt = document.getElementById('animCount');
  if (cnt) cnt.textContent = animations.length;
  markDirty('animations');
  deselectAnim();
}

function deleteSetPiece() {
  if (!selectedSetPiece) return;
  const id = selectedSetPiece.setPieceId;
  if (!confirm(`Delete set-piece ${id} (${selectedSetPiece.name})? Any maps placing this set-piece will silently lose it on next reload.`)) return;
  setpieces = setpieces.filter(s => s.setPieceId !== id);
  const cnt = document.getElementById('spCount');
  if (cnt) cnt.textContent = setpieces.length;
  markDirty('setpieces');
  deselectSetPiece();
}

function deleteRealmEventEntry() {
  if (!selectedRealmEvent) return;
  const ev = selectedRealmEvent;
  if (!confirm(`Delete realm event ${ev.eventId} (${ev.name})?`)) return;
  realmEvents = realmEvents.filter(e => e.eventId !== ev.eventId);
  const cnt = document.getElementById('reCount');
  if (cnt) cnt.textContent = realmEvents.length;
  selectedRealmEvent = null;
  const detail = document.getElementById('reDetail');
  if (detail) detail.style.display = 'none';
  markDirty('realmEvents');
  renderRealmEventList(document.getElementById('reSearch') ? document.getElementById('reSearch').value : '');
}

function deleteTerrain() {
  if (!selectedTerrain) return;
  const tid = selectedTerrain.terrainId;
  // Refuse if any maps reference this terrain — silently breaking procedural
  // generation is a worse failure mode than blocking deletion.
  const usingMaps = maps.filter(m => m.terrainId === tid);
  if (usingMaps.length > 0) {
    const names = usingMaps.map(m => `${m.mapId}:${m.mapName}`).join(', ');
    alert(`Cannot delete terrain ${tid}: it is used by ${usingMaps.length} map(s): ${names}.\n\nReassign or delete those maps first.`);
    return;
  }
  if (!confirm(`Delete terrain ${tid} (${selectedTerrain.name})?`)) return;
  terrains = terrains.filter(t => t.terrainId !== tid);
  const cnt = document.getElementById('terrainCount');
  if (cnt) cnt.textContent = terrains.length;
  markDirty('terrains');
  deselectTerrain();
}

// ========== SET PIECES ==========
// Setpieces store tile data in `sp.data` keyed by string layer indices
// ("0" = base, "1" = collision/decoration), exactly matching the static-map
// MapModel structure. The editor below mirrors the static-map editor's
// behavior: per-layer painting, right-click erase, layer-aware rendering.
async function loadSetPieces() {
  try {
    setpieces = await (await fetch(`${BASE}/setpieces.json`)).json();
    setpieces.sort((a, b) => a.setPieceId - b.setPieceId);
    // Defensive: ensure every loaded setpiece has data["0"] and data["1"]
    // sized to width/height. New setpieces created in this session always
    // satisfy this; old ones that somehow lack a layer get zero-filled.
    for (const sp of setpieces) ensureSpLayers(sp);
  } catch (e) { setpieces = []; }
  const el = document.getElementById('spCount');
  if (el) el.textContent = setpieces.length;
}

function ensureSpLayers(sp) {
  if (!sp.data) sp.data = {};
  for (const key of ['0', '1']) {
    if (!sp.data[key] || !Array.isArray(sp.data[key]) || sp.data[key].length !== sp.height) {
      sp.data[key] = makeEmptyLayer(sp.width, sp.height);
    } else {
      // Pad / trim rows to match width.
      for (let r = 0; r < sp.height; r++) {
        if (!sp.data[key][r]) sp.data[key][r] = new Array(sp.width).fill(0);
        else if (sp.data[key][r].length !== sp.width) {
          const old = sp.data[key][r];
          sp.data[key][r] = new Array(sp.width).fill(0);
          for (let c = 0; c < Math.min(old.length, sp.width); c++) sp.data[key][r][c] = old[c];
        }
      }
    }
  }
}

function makeEmptyLayer(w, h) {
  const out = [];
  for (let r = 0; r < h; r++) out.push(new Array(w).fill(0));
  return out;
}

function renderSetPieceList(filter = '') {
  const list = document.getElementById('spListView');
  if (!list) return;
  list.innerHTML = '';
  const lf = filter.toLowerCase();
  setpieces.filter(sp => !lf || sp.name.toLowerCase().includes(lf) || String(sp.setPieceId).includes(lf))
    .forEach(sp => {
      const row = document.createElement('div');
      row.className = 'tile-row' + (selectedSetPiece === sp ? ' selected' : '');
      row.innerHTML = `<span class="tile-id">${sp.setPieceId}</span><span class="tile-name">${sp.name} (${sp.width}x${sp.height})</span>`;
      row.addEventListener('click', () => selectSetPiece(sp));
      list.appendChild(row);
    });
}

function selectSetPiece(sp) {
  selectedSetPiece = sp;
  ensureSpLayers(sp);
  renderSetPieceList();
  const detail = document.getElementById('spDetail');
  if (!detail) return;
  detail.style.display = '';
  document.getElementById('spId').value = sp.setPieceId;
  document.getElementById('spName').value = sp.name;
  document.getElementById('spWidth').value = sp.width;
  document.getElementById('spHeight').value = sp.height;
  renderSpCanvas();
  const search = document.getElementById('spBrushSearch');
  renderSpBrushList(search ? search.value : '');
}

function applySetPiece() {
  if (!selectedSetPiece) return;
  selectedSetPiece.name = document.getElementById('spName').value;
  const newW = parseInt(document.getElementById('spWidth').value) || selectedSetPiece.width;
  const newH = parseInt(document.getElementById('spHeight').value) || selectedSetPiece.height;
  if (newW !== selectedSetPiece.width || newH !== selectedSetPiece.height) {
    // Resize every layer in `data`. Anything in the new bounds that wasn't
    // present in the old layout is zero-filled.
    const data = selectedSetPiece.data || {};
    for (const key of Object.keys(data)) {
      data[key] = resizeLayout(data[key], selectedSetPiece.width, selectedSetPiece.height, newW, newH);
    }
    selectedSetPiece.width = newW;
    selectedSetPiece.height = newH;
  }
  markDirty('setpieces');
  renderSetPieceList();
  renderSpCanvas();
}

function resizeLayout(layout, oldW, oldH, newW, newH) {
  const result = [];
  for (let r = 0; r < newH; r++) {
    const row = [];
    for (let c = 0; c < newW; c++) {
      row.push(layout && r < oldH && c < oldW && layout[r] ? layout[r][c] : 0);
    }
    result.push(row);
  }
  return result;
}

function addSetPiece() {
  const maxId = setpieces.reduce((max, sp) => Math.max(max, sp.setPieceId), -1);
  const w = 7, h = 7;
  const sp = {
    setPieceId: maxId + 1,
    name: 'New_SetPiece_' + (maxId + 1),
    width: w,
    height: h,
    data: { '0': makeEmptyLayer(w, h), '1': makeEmptyLayer(w, h) }
  };
  setpieces.push(sp);
  setpieces.sort((a, b) => a.setPieceId - b.setPieceId);
  markDirty('setpieces');
  selectSetPiece(sp);
  renderSetPieceList();
}

const SP_TILE_PX = 24;

function getSpLayer() {
  const el = document.getElementById('spLayerSelect');
  return el ? el.value : '0';
}

// Mirrors renderMapCanvas: base layer always drawn, collision layer drawn
// only when the active layer is '1' (and the base is dimmed for contrast).
// This makes WHICH layer is being edited visually obvious — same as the
// static-map editor — instead of always overlaying both.
function renderSpCanvas() {
  const cvs = document.getElementById('spCanvas');
  if (!cvs || !selectedSetPiece) return;
  const sp = selectedSetPiece;
  ensureSpLayers(sp);
  const w = sp.width * SP_TILE_PX;
  const h = sp.height * SP_TILE_PX;
  cvs.width = w; cvs.height = h;
  const overlay = document.getElementById('spOverlayCanvas');
  if (overlay) { overlay.width = w; overlay.height = h; }

  const ctx = cvs.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, w, h);

  const layer = getSpLayer();

  // Base layer always drawn underneath.
  const baseData = sp.data['0'];
  if (baseData) {
    for (let r = 0; r < sp.height && r < baseData.length; r++) {
      for (let c = 0; c < sp.width && c < baseData[r].length; c++) {
        const tileId = baseData[r][c];
        const tile = getTileById(tileId);
        if (tile) drawTileAt(ctx, tile, c * SP_TILE_PX, r * SP_TILE_PX, SP_TILE_PX);
      }
    }
  }

  // Collision layer: only when actually editing it (matches map editor).
  if (layer === '1') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(0, 0, w, h);
    const colData = sp.data['1'];
    if (colData) {
      for (let r = 0; r < sp.height && r < colData.length; r++) {
        for (let c = 0; c < sp.width && c < colData[r].length; c++) {
          const tileId = colData[r][c];
          if (tileId === 0) continue;
          const tile = getTileById(tileId);
          if (tile) drawTileAt(ctx, tile, c * SP_TILE_PX, r * SP_TILE_PX, SP_TILE_PX);
        }
      }
    }
  }

  drawSpOverlay();
}

function drawSpOverlay() {
  const overlay = document.getElementById('spOverlayCanvas');
  if (!overlay || !selectedSetPiece) return;
  const sp = selectedSetPiece;
  const w = sp.width * SP_TILE_PX;
  const h = sp.height * SP_TILE_PX;
  const ctx = overlay.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const showGrid = document.getElementById('spShowGrid');
  if (!showGrid || showGrid.checked) {
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= w; x += SP_TILE_PX) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 0; y <= h; y += SP_TILE_PX) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
  }
}

function drawTileAt(ctx, tile, x, y, size) {
  const img = images[tile.spriteKey];
  if (!img) { ctx.fillStyle = '#555'; ctx.fillRect(x, y, size, size); return; }
  const ts = tile.size || 32;
  const srcSize = ts === 32 ? 8 : ts;
  ctx.drawImage(img, tile.col * srcSize, tile.row * srcSize, srcSize, srcSize, x, y, size, size);
}

function updateSpBrushInfo() {
  const info = document.getElementById('spBrushInfo');
  if (!info) return;
  if (spBrushTileId < 0) {
    info.innerHTML = 'Brush: (none)';
  } else {
    const tile = getTileById(spBrushTileId);
    const cvs = document.createElement('canvas'); cvs.width = 20; cvs.height = 20;
    if (tile) drawTilePreview(cvs, tile);
    info.innerHTML = '';
    info.appendChild(document.createTextNode('Brush: '));
    info.appendChild(cvs);
    info.appendChild(document.createTextNode(` ${tile ? tile.name : spBrushTileId}`));
  }
}

function paintSpCell(row, col) {
  if (!selectedSetPiece || spBrushTileId < 0) return;
  forEachBrushCell(row, col, spBrushRadius, (r, c) => paintSpCellSingle(r, c, spBrushTileId));
}

function paintSpCellSingle(row, col, tileId) {
  const sp = selectedSetPiece;
  if (!sp) return;
  if (row < 0 || row >= sp.height || col < 0 || col >= sp.width) return;
  const layer = getSpLayer();
  if (!sp.data[layer] || !sp.data[layer][row]) return;
  if (sp.data[layer][row][col] === tileId) return;
  sp.data[layer][row][col] = tileId;
  markDirty('setpieces');
  redrawSpCell(row, col);
}

function eraseSpCell(row, col) {
  if (!selectedSetPiece) return;
  forEachBrushCell(row, col, spBrushRadius, (r, c) => eraseSpCellSingle(r, c));
}

function eraseSpCellSingle(row, col) {
  const sp = selectedSetPiece;
  if (!sp) return;
  if (row < 0 || row >= sp.height || col < 0 || col >= sp.width) return;
  const layer = getSpLayer();
  if (!sp.data[layer] || !sp.data[layer][row]) return;
  if (sp.data[layer][row][col] === 0) return;
  sp.data[layer][row][col] = 0;
  markDirty('setpieces');
  redrawSpCell(row, col);
}

function fillSpLayer() {
  if (!selectedSetPiece || spBrushTileId < 0) {
    alert('Select a setpiece and pick a brush tile first.');
    return;
  }
  const sp = selectedSetPiece;
  const layer = getSpLayer();
  if (!sp.data[layer]) return;
  if (!confirm(`Fill ENTIRE layer ${layer} with brush tile? This overwrites every cell.`)) return;
  for (let r = 0; r < sp.height; r++) {
    for (let c = 0; c < sp.width; c++) {
      sp.data[layer][r][c] = spBrushTileId;
    }
  }
  markDirty('setpieces');
  renderSpCanvas();
}

// Return to the setpiece list (clears selection + hides detail panel).
function deselectSetPiece() {
  selectedSetPiece = null;
  const detail = document.getElementById('spDetail');
  if (detail) detail.style.display = 'none';
  renderSetPieceList();
}

function redrawSpCell(row, col) {
  const sp = selectedSetPiece;
  const cvs = document.getElementById('spCanvas');
  const ctx = cvs.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const layer = getSpLayer();
  const x = col * SP_TILE_PX, y = row * SP_TILE_PX;

  ctx.fillStyle = '#111';
  ctx.fillRect(x, y, SP_TILE_PX, SP_TILE_PX);

  const baseId = sp.data['0'] && sp.data['0'][row] ? sp.data['0'][row][col] : 0;
  const baseTile = getTileById(baseId);
  if (baseTile) drawTileAt(ctx, baseTile, x, y, SP_TILE_PX);

  if (layer === '1') {
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(x, y, SP_TILE_PX, SP_TILE_PX);
    const colId = sp.data['1'] && sp.data['1'][row] ? sp.data['1'][row][col] : 0;
    if (colId !== 0) {
      const colTile = getTileById(colId);
      if (colTile) drawTileAt(ctx, colTile, x, y, SP_TILE_PX);
    }
  }
}

function spCanvasCoords(e) {
  const overlay = document.getElementById('spOverlayCanvas');
  const target = overlay || document.getElementById('spCanvas');
  const rect = target.getBoundingClientRect();
  const scaleX = target.width / rect.width;
  const scaleY = target.height / rect.height;
  return {
    col: Math.floor((e.clientX - rect.left) * scaleX / SP_TILE_PX),
    row: Math.floor((e.clientY - rect.top) * scaleY / SP_TILE_PX)
  };
}

function spCanvasClick(e) {
  if (!selectedSetPiece || spBrushTileId < 0) return;
  const { row, col } = spCanvasCoords(e);
  paintSpCell(row, col);
}

function spCanvasHover(e) {
  if (!selectedSetPiece) return;
  const { row, col } = spCanvasCoords(e);
  const sp = selectedSetPiece;
  if (row < 0 || row >= sp.height || col < 0 || col >= sp.width) return;
  const info = document.getElementById('spHoverInfo');
  if (!info) return;
  const layer = getSpLayer();
  const tileId = sp.data[layer] && sp.data[layer][row] ? sp.data[layer][row][col] : 0;
  const tile = getTileById(tileId);
  info.textContent = `Row: ${row}, Col: ${col} | Layer ${layer} | Tile: ${tileId} (${tile ? tile.name : '?'})`;
}

function initSpCanvasEvents() {
  const overlay = document.getElementById('spOverlayCanvas');
  const target = overlay || document.getElementById('spCanvas');
  if (!target) return;
  target.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    spPainting = true; spCanvasClick(e);
  });
  target.addEventListener('mousemove', (e) => {
    spCanvasHover(e);
    if (spPainting) spCanvasClick(e);
  });
  document.addEventListener('mouseup', () => { spPainting = false; });
  target.addEventListener('mouseleave', () => { spPainting = false; });
  // Right-click erases the cell on the active layer (mirrors map editor).
  target.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const { row, col } = spCanvasCoords(e);
    eraseSpCell(row, col);
  });
}

// Look up a tile by its sprite-sheet position. The sheet click handler
// uses this to decide between "use existing brush" and "quick-create".
function findTileByCell(spriteKey, row, col) {
  return tiles.find(t => t.spriteKey === spriteKey && t.row === row && t.col === col);
}

// Scan every game-data array for an existing sprite reference at the
// given (sheet, row, col). Used to warn the user when they're about to
// quick-create a tile on top of a cell that's already in use elsewhere
// (item icon, enemy sprite, projectile graphic, portal art, animation
// frame). Returns an array of {kind, name, id} hits.
function findSpriteRefsAt(spriteKey, row, col) {
  const hits = [];
  // Tiles handled separately by findTileByCell — caller already checked.
  for (const it of (items || [])) {
    if (it && it.spriteKey === spriteKey && it.row === row && it.col === col) {
      hits.push({ kind: 'item', name: it.name, id: it.itemId });
    }
  }
  for (const en of (enemies || [])) {
    if (en && en.spriteKey === spriteKey && en.row === row && en.col === col) {
      hits.push({ kind: 'enemy', name: en.name, id: en.enemyId });
    }
  }
  // Projectile groups: each tab in pg.projTabs has its own row/col.
  for (const pg of (projGroups || [])) {
    const tabs = pg && pg.projTabs ? pg.projTabs : [];
    for (const tab of tabs) {
      if (tab && tab.spriteKey === spriteKey && tab.row === row && tab.col === col) {
        hits.push({ kind: 'projGroup', name: pg.name + ' (tab)', id: pg.projGroupId });
      }
    }
  }
  for (const p of (portals || [])) {
    if (p && p.spriteKey === spriteKey && p.row === row && p.col === col) {
      hits.push({ kind: 'portal', name: p.portalName || p.name, id: p.portalId });
    }
  }
  // Animations: each named anim has a frames[] array of {row,col} on the
  // top-level spriteKey.
  for (const a of (animations || [])) {
    if (!a || a.spriteKey !== spriteKey || !a.animations) continue;
    for (const animName of Object.keys(a.animations)) {
      const frames = a.animations[animName] && a.animations[animName].frames;
      if (!frames) continue;
      for (const f of frames) {
        if (f && f.row === row && f.col === col) {
          hits.push({ kind: 'animation', name: `${a.name || a.entityType || 'anim'}/${animName}`, id: a.entityId });
          break;
        }
      }
    }
  }
  return hits;
}

// Sheet click while editing a setpiece: pick existing tile as brush, or
// open the quick-create dialog if nothing is registered at that cell.
// Other game-data types referencing the same cell are surfaced as a
// warning in the dialog (so we don't silently shadow an item / enemy
// sprite with a fresh tile entry).
function handleSheetClickForSetPiece(spriteKey, row, col) {
  const existing = findTileByCell(spriteKey, row, col);
  if (existing) {
    spBrushTileId = existing.tileId;
    updateSpBrushInfo();
    return;
  }
  const otherUses = findSpriteRefsAt(spriteKey, row, col);
  openQuickCreateTile(spriteKey, row, col, otherUses);
}

// ========== INLINE SETPIECE BRUSH LIST ==========
function renderSpBrushList(filter = '') {
  const list = document.getElementById('spBrushList');
  if (!list) return;
  list.innerHTML = '';
  const lf = (filter || '').toLowerCase();
  const matched = tiles.filter(t => !lf || (t.name || '').toLowerCase().includes(lf) || String(t.tileId).includes(lf))
                       .slice(0, 200); // cap row count for performance
  for (const t of matched) {
    const row = document.createElement('div');
    row.className = 'tile-row' + (spBrushTileId === t.tileId ? ' selected' : '');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 4px;cursor:pointer;font-size:11px';
    const cvs = document.createElement('canvas');
    cvs.width = 18; cvs.height = 18;
    cvs.style.imageRendering = 'pixelated';
    drawTilePreview(cvs, t);
    row.appendChild(cvs);
    const label = document.createElement('span');
    label.textContent = `${t.tileId}: ${t.name || ''}`;
    row.appendChild(label);
    row.addEventListener('click', () => {
      spBrushTileId = t.tileId;
      updateSpBrushInfo();
      renderSpBrushList(document.getElementById('spBrushSearch').value || '');
    });
    list.appendChild(row);
  }
}

// ========== QUICK CREATE TILE ==========
// Lightweight tile registration used by the SetPiece editor. Pre-fills a
// new tile at the clicked sheet cell; the user picks flags and a name and
// the new tile is appended to tiles[] (auto-incremented tileId), then
// immediately set as the SetPiece brush.
let _quickTilePending = null;

function openQuickCreateTile(spriteKey, row, col, otherUses) {
  _quickTilePending = { spriteKey, row, col };
  const overlay = document.getElementById('quickTileOverlay');
  const nextId = tiles.reduce((m, t) => Math.max(m, t.tileId), -1) + 1;
  document.getElementById('quickTileName').value = 'New_Tile_' + nextId;
  document.getElementById('quickTileSize').value = 32;
  document.getElementById('quickTileCollision').checked = false;
  document.getElementById('quickTileWall').checked = false;
  document.getElementById('quickTileSlows').checked = false;
  document.getElementById('quickTileDamaging').checked = false;
  document.getElementById('quickTileInteraction').value = '';
  let info = `Sheet: ${spriteKey} | Row ${row} Col ${col} | Next ID: ${nextId}`;
  if (otherUses && otherUses.length > 0) {
    const summary = otherUses.slice(0, 4)
        .map(u => `${u.kind} "${u.name}"`)
        .join(', ');
    info += `<br><span style="color:#fa5">Note: this sprite is also used by ${summary}${otherUses.length > 4 ? '…' : ''}</span>`;
  }
  document.getElementById('quickTilePreviewInfo').innerHTML = info;
  // Render preview using the same sprite-sampling rules drawTilePreview uses.
  const previewCanvas = document.getElementById('quickTilePreviewCanvas');
  const ctx = previewCanvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
  const img = images[spriteKey];
  if (img) {
    // The detail-grid stores its sprite size in `gridSize` for the active
    // sheet. Source rect = (col*gridSize, row*gridH, gridSize, gridH).
    const gh = getGridH();
    ctx.drawImage(img, col * gridSize, row * gh, gridSize, gh,
        0, 0, previewCanvas.width, previewCanvas.height);
  }
  overlay.style.display = 'flex';
  document.getElementById('quickTileName').focus();
}

function closeQuickCreateTile() {
  _quickTilePending = null;
  document.getElementById('quickTileOverlay').style.display = 'none';
}

function confirmQuickCreateTile() {
  if (!_quickTilePending) return;
  const { spriteKey, row, col } = _quickTilePending;
  const nextId = tiles.reduce((m, t) => Math.max(m, t.tileId), -1) + 1;
  const size = parseInt(document.getElementById('quickTileSize').value) || 32;
  const interactionType = document.getElementById('quickTileInteraction').value.trim();
  const newTile = {
    tileId: nextId,
    name: document.getElementById('quickTileName').value || ('Tile_' + nextId),
    spriteKey,
    row,
    col,
    size,
    data: {
      hasCollision: document.getElementById('quickTileCollision').checked ? 1 : 0,
      slows: document.getElementById('quickTileSlows').checked ? 1 : 0,
      damaging: document.getElementById('quickTileDamaging').checked ? 1 : 0,
      isWall: document.getElementById('quickTileWall').checked ? 1 : 0,
    }
  };
  if (interactionType) newTile.interactionType = interactionType;
  tiles.push(newTile);
  tiles.sort((a, b) => a.tileId - b.tileId);
  markDirty('tiles');
  // Refresh the tile-list panel + sheet overlay so the new registration
  // shows up immediately (highlighted cell on the sheet, count bumped).
  if (typeof renderTileList === 'function') renderTileList(document.getElementById('tileSearch').value || '');
  if (typeof drawOverlay === 'function') drawOverlay();
  const tileCountEl = document.getElementById('tileCount');
  if (tileCountEl) tileCountEl.textContent = tiles.length;
  // Use the freshly-created tile as the SetPiece brush.
  spBrushTileId = newTile.tileId;
  updateSpBrushInfo();
  // Refresh inline brush list so the new tile shows up at the bottom.
  const search = document.getElementById('spBrushSearch');
  renderSpBrushList(search ? search.value : '');
  closeQuickCreateTile();
}

// ========== REALM EVENTS ==========
async function loadRealmEvents() {
  try {
    realmEvents = await (await fetch(`${BASE}/realm-events.json`)).json();
    realmEvents.sort((a, b) => a.eventId - b.eventId);
  } catch (e) { realmEvents = []; }
  const el = document.getElementById('reCount');
  if (el) el.textContent = realmEvents.length;
}

// ========== WEAPON ARCHETYPES ==========
// One row per archetype id; drives attack-speed, damage, range, fan, piercing
// for any weapon item that references it. Mirrors WeaponArchetypeModel.java.

const ARCH_STAT_LABELS = ['VIT','WIS','HP','MP','STR','DEF','SPD','DEX'];

async function loadArchetypes() {
  try {
    const res = await fetch(`${BASE}/weapon-archetypes.json`);
    archetypes = res.ok ? await res.json() : [];
  } catch (e) {
    archetypes = [];
  }
  if (!Array.isArray(archetypes)) archetypes = [];
  archetypes.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  const el = document.getElementById('archCount');
  if (el) el.textContent = archetypes.length;
}

function renderArchetypeList(filter = '') {
  const list = document.getElementById('archListView');
  if (!list) return;
  list.innerHTML = '';
  const lf = (filter || '').toLowerCase();
  const rows = archetypes.filter(a => !lf
      || (a.name && a.name.toLowerCase().includes(lf))
      || (a.family && a.family.toLowerCase().includes(lf))
      || String(a.id ?? '').includes(lf));
  for (const a of rows) {
    const row = document.createElement('div');
    row.className = 'tile-row' + (selectedArchetype === a ? ' selected' : '');
    const ss = ARCH_STAT_LABELS[a.scalingStat] || '?';
    const pierce = a.piercing ? ' · pierce' : '';
    row.innerHTML =
        `<span class="tile-id">${a.id ?? '?'}</span>` +
        `<span class="tile-name">${a.name || '(unnamed)'}</span>` +
        `<span class="tile-flags">` +
        `<span class="flag flag-c">${a.family || 'NONE'}</span>` +
        `<span class="flag flag-c">${ss}</span>` +
        `<span class="flag flag-c">×${(a.damageMul ?? 1).toFixed(2)} dmg</span>` +
        `<span class="flag flag-c">×${(a.attackSpeedMul ?? 1).toFixed(2)} rate${pierce}</span>` +
        `</span>`;
    row.addEventListener('click', () => selectArchetype(a));
    list.appendChild(row);
  }
  const el = document.getElementById('archCount');
  if (el) el.textContent = archetypes.length;
}

function selectArchetype(a) {
  selectedArchetype = a;
  renderArchetypeList(document.getElementById('archSearch') ? document.getElementById('archSearch').value : '');
  const detail = document.getElementById('archDetail');
  if (!detail) return;
  detail.style.display = '';
  document.getElementById('archId').value = a.id ?? 0;
  document.getElementById('archName').value = a.name || '';
  document.getElementById('archFamily').value = a.family || 'NONE';
  document.getElementById('archScalingStat').value = a.scalingStat != null ? a.scalingStat : 4;
  document.getElementById('archAttackSpeedMul').value = a.attackSpeedMul != null ? a.attackSpeedMul : 1.0;
  document.getElementById('archDamageMul').value = a.damageMul != null ? a.damageMul : 1.0;
  document.getElementById('archRangeMul').value = a.rangeMul != null ? a.rangeMul : 1.0;
  document.getElementById('archProjectileCount').value = a.projectileCount != null ? a.projectileCount : 1;
  document.getElementById('archSpreadRad').value = a.spreadRad != null ? a.spreadRad : 0.10;
  document.getElementById('archPiercing').checked = !!a.piercing;
}

function applyArchetype() {
  if (!selectedArchetype) return;
  const a = selectedArchetype;
  const newId = parseInt(document.getElementById('archId').value);
  if (Number.isFinite(newId) && newId !== a.id) {
    // Reject ID collisions — archetype id is the join key items use.
    if (archetypes.some(x => x !== a && x.id === newId)) {
      alert('Archetype id ' + newId + ' is already used by another row.');
      return;
    }
    a.id = newId;
  }
  a.name = document.getElementById('archName').value || ('Archetype ' + a.id);
  a.family = document.getElementById('archFamily').value || 'NONE';
  a.scalingStat = parseInt(document.getElementById('archScalingStat').value);
  a.attackSpeedMul = parseFloat(document.getElementById('archAttackSpeedMul').value);
  a.damageMul = parseFloat(document.getElementById('archDamageMul').value);
  a.rangeMul = parseFloat(document.getElementById('archRangeMul').value);
  a.projectileCount = parseInt(document.getElementById('archProjectileCount').value) || 1;
  a.spreadRad = parseFloat(document.getElementById('archSpreadRad').value);
  if (!Number.isFinite(a.attackSpeedMul) || a.attackSpeedMul <= 0) a.attackSpeedMul = 1.0;
  if (!Number.isFinite(a.damageMul) || a.damageMul <= 0) a.damageMul = 1.0;
  if (!Number.isFinite(a.rangeMul) || a.rangeMul <= 0) a.rangeMul = 1.0;
  if (!Number.isFinite(a.spreadRad) || a.spreadRad < 0) a.spreadRad = 0;
  a.piercing = !!document.getElementById('archPiercing').checked;
  archetypes.sort((x, y) => (x.id ?? 0) - (y.id ?? 0));
  markDirty('archetypes');
  renderArchetypeList(document.getElementById('archSearch') ? document.getElementById('archSearch').value : '');
}

function addArchetype() {
  // Pick the next free id. Built-ins live at 1-3 / 10-12 / 20-22 so jump
  // into a free byte the user can then rename via the form.
  let id = 30;
  while (archetypes.some(a => a.id === id)) id++;
  const a = {
    id,
    name: 'New Archetype ' + id,
    family: 'NONE',
    scalingStat: 4,
    attackSpeedMul: 1.0,
    damageMul: 1.0,
    rangeMul: 1.0,
    piercing: false,
    projectileCount: 1,
    spreadRad: 0.10
  };
  archetypes.push(a);
  archetypes.sort((x, y) => (x.id ?? 0) - (y.id ?? 0));
  markDirty('archetypes');
  selectArchetype(a);
  renderArchetypeList();
}

function deleteArchetype() {
  if (!selectedArchetype) return;
  const a = selectedArchetype;
  // Warn if items reference this archetype — the server would silently lose
  // the gameplay-shape mods, so let the editor flag it before save.
  const refs = (items || []).filter(it => it && it.weaponArchetype === a.id);
  const msg = refs.length > 0
      ? `Delete archetype ${a.id} (${a.name})? ${refs.length} item(s) still reference it and would fall back to baseline shape.`
      : `Delete archetype ${a.id} (${a.name})?`;
  if (!confirm(msg)) return;
  archetypes = archetypes.filter(x => x !== a);
  selectedArchetype = null;
  const detail = document.getElementById('archDetail');
  if (detail) detail.style.display = 'none';
  markDirty('archetypes');
  renderArchetypeList();
}

function renderRealmEventList(filter = '') {
  const list = document.getElementById('reListView');
  if (!list) return;
  list.innerHTML = '';
  const lf = filter.toLowerCase();
  realmEvents.filter(ev => !lf || ev.name.toLowerCase().includes(lf) || String(ev.eventId).includes(lf))
    .forEach(ev => {
      const row = document.createElement('div');
      row.className = 'tile-row' + (selectedRealmEvent === ev ? ' selected' : '');
      const bossName = enemies.find(e => e.enemyId === ev.bossEnemyId);
      row.innerHTML = `<span class="tile-id">${ev.eventId}</span><span class="tile-name">${ev.name}</span><span class="tile-flags"><span class="flag flag-c">${ev.durationSeconds}s</span></span>`;
      row.addEventListener('click', () => selectRealmEvent(ev));
      list.appendChild(row);
    });
}

function selectRealmEvent(ev) {
  selectedRealmEvent = ev;
  renderRealmEventList();
  const detail = document.getElementById('reDetail');
  if (!detail) return;
  detail.style.display = '';
  document.getElementById('reId').value = ev.eventId;
  document.getElementById('reName').value = ev.name;
  document.getElementById('reBossId').value = ev.bossEnemyId;
  document.getElementById('reEventMult').value = ev.eventMultiplier;
  document.getElementById('reSetPieceId').value = ev.setPieceId;
  document.getElementById('reDuration').value = ev.durationSeconds;
  document.getElementById('reAnnounce').value = ev.announceMessage || '';
  document.getElementById('reDefeat').value = ev.defeatMessage || '';
  document.getElementById('reTimeout').value = ev.timeoutMessage || '';
  document.getElementById('reZones').value = (ev.allowedZones || []).join(', ');
  renderMinionWaves();
}

function applyRealmEvent() {
  if (!selectedRealmEvent) return;
  const ev = selectedRealmEvent;
  ev.name = document.getElementById('reName').value;
  ev.bossEnemyId = parseInt(document.getElementById('reBossId').value) || 0;
  ev.eventMultiplier = parseInt(document.getElementById('reEventMult').value) || 1;
  ev.setPieceId = parseInt(document.getElementById('reSetPieceId').value) || -1;
  ev.durationSeconds = parseInt(document.getElementById('reDuration').value) || 300;
  ev.announceMessage = document.getElementById('reAnnounce').value;
  ev.defeatMessage = document.getElementById('reDefeat').value;
  ev.timeoutMessage = document.getElementById('reTimeout').value;
  ev.allowedZones = document.getElementById('reZones').value.split(',').map(s => s.trim()).filter(Boolean);
  markDirty('realmEvents');
  renderRealmEventList();
}

function addRealmEvent() {
  const maxId = realmEvents.reduce((max, ev) => Math.max(max, ev.eventId), -1);
  const ev = {
    eventId: maxId + 1, name: 'New_Event_' + (maxId + 1),
    announceMessage: 'A %s has appeared!', defeatMessage: 'The event boss has been defeated!',
    timeoutMessage: 'The event boss has vanished...', bossEnemyId: 1, eventMultiplier: 4,
    setPieceId: -1, allowedZones: ['grasslands'], durationSeconds: 300, minionWaves: []
  };
  realmEvents.push(ev);
  realmEvents.sort((a, b) => a.eventId - b.eventId);
  markDirty('realmEvents');
  selectRealmEvent(ev);
  renderRealmEventList();
}

function renderMinionWaves() {
  const container = document.getElementById('reWaves');
  if (!container || !selectedRealmEvent) return;
  container.innerHTML = '';
  const waves = selectedRealmEvent.minionWaves || [];

  function mkNum(label, val, onChange, step) {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'font-size:10px;color:#aaa;display:flex;flex-direction:column;gap:1px';
    const span = document.createElement('span'); span.textContent = label; lbl.appendChild(span);
    const inp = document.createElement('input');
    inp.type = 'number'; inp.value = val ?? 0;
    if (step) inp.step = step;
    inp.style.cssText = 'width:64px;font-size:11px;background:#12101a;color:#e0d8c8;border:1px solid #333;padding:2px 4px';
    inp.addEventListener('change', () => onChange(parseFloat(inp.value)));
    lbl.appendChild(inp);
    return lbl;
  }

  waves.forEach((w, i) => {
    const div = document.createElement('div');
    div.style.cssText = 'background:#1a1a2e;padding:6px;border-radius:4px;margin-bottom:6px;display:flex;flex-wrap:wrap;align-items:flex-end;gap:6px;font-size:11px';
    const badge = document.createElement('span');
    badge.style.cssText = 'color:#c8a86e;font-weight:600;align-self:center';
    badge.textContent = '#' + (i + 1);

    // Enemy picker (was raw int field).
    const enemyLabel = document.createElement('label');
    enemyLabel.style.cssText = 'font-size:10px;color:#aaa;display:flex;flex-direction:column;gap:1px';
    const enemySpan = document.createElement('span'); enemySpan.textContent = 'Enemy';
    enemyLabel.appendChild(enemySpan);
    enemyLabel.appendChild(createSearchableSelect(enemyOptions, (id) => {
      w.enemyId = id; markDirty('realmEvents');
    }, w.enemyId, 'Pick enemy…'));

    div.append(badge, enemyLabel,
      mkNum('Trigger HP%', w.triggerHpPercent ?? 0.5, v => { w.triggerHpPercent = v; markDirty('realmEvents'); }, '0.05'),
      mkNum('Count', w.count ?? 1, v => { w.count = Math.max(1, Math.floor(v)); markDirty('realmEvents'); }),
      mkNum('HP×', w.eventMultiplier ?? 1, v => { w.eventMultiplier = v; markDirty('realmEvents'); }, '0.1'),
      mkNum('Offset px', w.offset ?? 128, v => { w.offset = Math.floor(v); markDirty('realmEvents'); })
    );

    const rm = document.createElement('button');
    rm.textContent = 'X'; rm.style.cssText = 'font-size:10px;color:#f66;background:none;border:1px solid #f66;padding:1px 6px;cursor:pointer;align-self:center';
    rm.addEventListener('click', () => removeWave(i));
    div.appendChild(rm);

    container.appendChild(div);
  });
}

function addMinionWave() {
  if (!selectedRealmEvent) return;
  if (!selectedRealmEvent.minionWaves) selectedRealmEvent.minionWaves = [];
  selectedRealmEvent.minionWaves.push({ triggerHpPercent: 0.5, enemyId: 1, count: 4, eventMultiplier: 2, offset: 128 });
  markDirty('realmEvents');
  renderMinionWaves();
}

function removeWave(idx) {
  if (!selectedRealmEvent || !selectedRealmEvent.minionWaves) return;
  selectedRealmEvent.minionWaves.splice(idx, 1);
  markDirty('realmEvents');
  renderMinionWaves();
}

function switchTab(tab) {
  // If the ability icon picker is mid-pick and the user navigates anywhere
  // other than back into the abilities tab, drop the pending pick so the
  // sheet click handler doesn't accidentally apply a sprite to a stale
  // ability target. The picker cancels itself on completion, so this
  // branch only matters for manual tab switches.
  if (typeof abilityPickerTarget !== 'undefined' && abilityPickerTarget != null && tab !== 'abilities') {
    abilityPickerTarget = null;
    pickMode = false;
    document.body.style.cursor = '';
    _hideAbilityPickerBanner && _hideAbilityPickerBanner();
  }
  activeTab = tab;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.getElementById('tilesTab').style.display = tab === 'tiles' ? '' : 'none';
  document.getElementById('terrainsTab').style.display = tab === 'terrains' ? '' : 'none';
  document.getElementById('mapsTab').style.display = tab === 'maps' ? '' : 'none';
  document.getElementById('itemsTab').style.display = tab === 'items' ? '' : 'none';
  document.getElementById('enemiesTab').style.display = tab === 'enemies' ? '' : 'none';
  document.getElementById('projgroupsTab').style.display = tab === 'projgroups' ? '' : 'none';
  document.getElementById('lootgroupsTab').style.display = tab === 'lootgroups' ? '' : 'none';
  document.getElementById('animationsTab').style.display = tab === 'animations' ? '' : 'none';
  document.getElementById('classmasksTab').style.display = tab === 'classmasks' ? '' : 'none';
  document.getElementById('portalsTab').style.display = tab === 'portals' ? '' : 'none';
  document.getElementById('lootcontainersTab').style.display = tab === 'lootcontainers' ? '' : 'none';
  document.getElementById('setpiecesTab').style.display = tab === 'setpieces' ? '' : 'none';
  document.getElementById('realmeventsTab').style.display = tab === 'realmevents' ? '' : 'none';
  document.getElementById('archetypesTab').style.display = tab === 'archetypes' ? '' : 'none';
  if (tab === 'lootgroups') renderLgList();
  if (tab === 'animations') renderAnimList();
  if (tab === 'classmasks') renderClassMaskList();
  if (tab === 'portals') renderPortalList();
  if (tab === 'lootcontainers') renderLcList();
  if (tab === 'setpieces') renderSetPieceList();
  if (tab === 'realmevents') renderRealmEventList();
  if (tab === 'archetypes') renderArchetypeList();

  // UI Atlas owns its own canvas in the right-hand panel; hide the shared
  // sheet panel + resize handle when active so it can use the full width.
  document.getElementById('uiatlasTab').style.display = tab === 'uiatlas' ? 'flex' : 'none';
  // Abilities tab is similarly full-width — hide the shared sheet panel.
  document.getElementById('abilitiesTab').style.display = tab === 'abilities' ? 'flex' : 'none';
  const _shared = document.querySelector('.sheet-panel');
  const _handle = document.getElementById('resizeHandle');
  const _fullWidthTabs = (tab === 'uiatlas' || tab === 'abilities');
  if (_shared) _shared.style.display = _fullWidthTabs ? 'none' : '';
  if (_handle) _handle.style.display = _fullWidthTabs ? 'none' : '';
  if (tab === 'uiatlas' && typeof uiAtlasOnShow === 'function') uiAtlasOnShow();
  if (tab === 'abilities') renderAbilitiesTab();
}

// ========== SAVE ==========
function markDirty(which) {
  if (which === 'tiles') dirtyTiles = true;
  if (which === 'terrains') dirtyTerrains = true;
  if (which === 'items') dirtyItems = true;
  if (which === 'projGroups') dirtyProjGroups = true;
  if (which === 'maps') dirtyMaps = true;
  if (which === 'enemies') dirtyEnemies = true;
  if (which === 'lootGroups') dirtyLootGroups = true;
  if (which === 'lootTables') dirtyLootTables = true;
  if (which === 'animations') dirtyAnimations = true;
  if (which === 'classMasks') dirtyClassMasks = true;
  if (which === 'portals') dirtyPortals = true;
  if (which === 'lootContainers') dirtyLootContainers = true;
  if (which === 'setpieces') dirtySetPieces = true;
  if (which === 'realmEvents') dirtyRealmEvents = true;
  if (which === 'abilities') dirtyAbilities = true;
  if (which === 'archetypes') dirtyArchetypes = true;
  saveBtn.disabled = false;
  const parts = [];
  if (dirtyTiles) parts.push('tiles');
  if (dirtyTerrains) parts.push('terrains');
  if (dirtyItems) parts.push('items');
  if (dirtyProjGroups) parts.push('projectiles');
  if (dirtyMaps) parts.push('maps');
  if (dirtyEnemies) parts.push('enemies');
  if (dirtyLootGroups) parts.push('loot groups');
  if (dirtyLootTables) parts.push('loot tables');
  if (dirtyAnimations) parts.push('animations');
  if (dirtyPortals) parts.push('portals');
  if (dirtyLootContainers) parts.push('loot bags');
  if (dirtySetPieces) parts.push('set pieces');
  if (dirtyRealmEvents) parts.push('realm events');
  if (typeof dirtyUiAtlas !== 'undefined' && dirtyUiAtlas) parts.push('ui atlas');
  if (dirtyAbilities) parts.push('abilities');
  if (dirtyArchetypes) parts.push('archetypes');
  saveStatus.textContent = `(unsaved: ${parts.join(', ')})`;
  saveStatus.style.color = '#fa0';
}

function _isLocalhost() {
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function _downloadJson(filename, data, indent) {
  const blob = new Blob([JSON.stringify(data, null, indent || '\t')], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);
}

// Scan every collection that the game server resolves by NAME from admin
// commands (/spawn, /item, /portal etc — see GameDataLookup.java in the
// openrealm repo) and report any duplicate names. Duplicates make those
// commands throw "ambiguous" with the colliding ids, which is loud and
// recoverable — but it's still better to catch it at the editor save
// boundary so the data file never reaches prod with the conflict.
//
// Returns null when clean, or a human-readable error message otherwise.
// Comparison is case-insensitive (matches the server-side lookup).
function findDuplicateNames() {
  const collisions = [];
  const checkColl = (rows, label, nameKey, idKey) => {
    if (!Array.isArray(rows)) return;
    const byLower = new Map(); // lowerName -> [ids]
    for (const r of rows) {
      if (!r) continue;
      const raw = r[nameKey];
      if (raw == null || String(raw).trim() === '') continue;
      const key = String(raw).trim().toLowerCase();
      if (!byLower.has(key)) byLower.set(key, []);
      byLower.get(key).push(r[idKey] != null ? r[idKey] : '?');
    }
    for (const [key, ids] of byLower) {
      if (ids.length > 1) {
        collisions.push(`  ${label}: "${key}" used by ${ids.length} records (ids=${ids.join(', ')})`);
      }
    }
  };
  checkColl(maps,       'maps',        'mapName',    'mapId');
  checkColl(enemies,    'enemies',     'name',       'enemyId');
  checkColl(items,      'items',       'name',       'itemId');
  checkColl(portals,    'portals',     'portalName', 'portalId');
  checkColl(tiles,      'tiles',       'name',       'tileId');
  checkColl(setpieces,  'setpieces',   'name',       'setPieceId');
  checkColl(lootGroups, 'lootGroups',  'name',       'lootGroupId');
  checkColl(terrains,   'terrains',    'name',       'terrainId');
  if (collisions.length === 0) return null;
  return 'Duplicate names detected — server-side /spawn /item /portal etc '
       + 'would throw "ambiguous" on these. Rename in the editor first:\n'
       + collisions.join('\n');
}

async function saveAll() {
  // Hard guard at the save boundary so duplicate names never ship.
  const dupMsg = findDuplicateNames();
  if (dupMsg) {
    saveStatus.textContent = 'Save blocked: duplicate names';
    saveStatus.style.color = '#f88';
    window.alert(dupMsg);
    return;
  }
  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving...';
  saveStatus.style.color = '#ff0';

  // Map of dirty flag -> { endpoint, filename, data, indent, dirtyRef }
  const sections = [
    { dirty: () => dirtyTiles,       clear: () => { dirtyTiles = false; },       endpoint: '/gamedata/tiles',       filename: 'tiles.json',        data: tiles,       indent: 4,     label: 'tiles' },
    { dirty: () => dirtyTerrains,    clear: () => { dirtyTerrains = false; },    endpoint: '/gamedata/terrains',    filename: 'terrains.json',     data: terrains,    indent: '\t',  label: 'terrains' },
    { dirty: () => dirtyItems,       clear: () => { dirtyItems = false; },       endpoint: '/gamedata/items',       filename: 'game-items.json',   data: items,       indent: '\t',  label: 'items' },
    { dirty: () => dirtyProjGroups,  clear: () => { dirtyProjGroups = false; },  endpoint: '/gamedata/projectiles', filename: 'projectile-groups.json', data: projGroups, indent: '\t', label: 'projectiles' },
    { dirty: () => dirtyMaps,        clear: () => { dirtyMaps = false; },        endpoint: '/gamedata/maps',        filename: 'maps.json',         data: maps,        indent: '\t',  label: 'maps' },
    { dirty: () => dirtyEnemies,     clear: () => { dirtyEnemies = false; },     endpoint: '/gamedata/enemies',     filename: 'enemies.json',      data: enemies,     indent: '\t',  label: 'enemies' },
    { dirty: () => dirtyLootGroups,  clear: () => { dirtyLootGroups = false; },  endpoint: '/gamedata/lootgroups',  filename: 'loot-groups.json',  data: lootGroups,  indent: '\t',  label: 'loot groups' },
    { dirty: () => dirtyLootTables,  clear: () => { dirtyLootTables = false; },  endpoint: '/gamedata/loottables',  filename: 'loot-tables.json',  data: lootTables,  indent: '\t',  label: 'loot tables' },
    { dirty: () => dirtyAnimations,  clear: () => { dirtyAnimations = false; },  endpoint: '/gamedata/animations',  filename: 'animations.json',   data: animations,  indent: '\t',  label: 'animations' },
    { dirty: () => dirtyClassMasks,  clear: () => { dirtyClassMasks = false; },  endpoint: '/gamedata/class-masks', filename: 'character-class-masks.json', data: classMasks, indent: '\t', label: 'class masks' },
    { dirty: () => dirtyPortals,     clear: () => { dirtyPortals = false; },     endpoint: '/gamedata/portals',     filename: 'portals.json',      data: portals,     indent: '\t',  label: 'portals' },
    { dirty: () => dirtyLootContainers, clear: () => { dirtyLootContainers = false; }, endpoint: '/gamedata/file/loot-containers.json', filename: 'loot-containers.json', data: lootContainers, indent: '\t', label: 'loot bags' },
    { dirty: () => dirtySetPieces,   clear: () => { dirtySetPieces = false; },   endpoint: '/gamedata/setpieces',   filename: 'setpieces.json',    data: setpieces,   indent: '\t',  label: 'set pieces' },
    { dirty: () => dirtyRealmEvents, clear: () => { dirtyRealmEvents = false; }, endpoint: '/gamedata/realm-events', filename: 'realm-events.json', data: realmEvents, indent: '\t',  label: 'realm events' },
    { dirty: () => (typeof dirtyUiAtlas !== 'undefined' && dirtyUiAtlas), clear: () => { if (typeof dirtyUiAtlas !== 'undefined') dirtyUiAtlas = false; }, endpoint: '/gamedata/file/ui-components.json', filename: 'ui-components.json', data: (typeof uiAtlasData !== 'undefined' ? uiAtlasData : null), indent: 2, label: 'ui atlas' },
    { dirty: () => dirtyAbilities,   clear: () => { dirtyAbilities = false; },   endpoint: '/gamedata/file/abilities.json', filename: 'abilities.json', data: abilitiesData, indent: '\t', label: 'abilities' },
    { dirty: () => dirtyArchetypes,  clear: () => { dirtyArchetypes = false; },  endpoint: '/gamedata/file/weapon-archetypes.json', filename: 'weapon-archetypes.json', data: archetypes, indent: '\t', label: 'archetypes' },
  ];

  try {
    const results = [];
    for (const sec of sections) {
      if (!sec.dirty()) continue;
      const headers = { ...authHeaders(), 'Content-Type': 'application/json' };
      // Optimistic concurrency: send the mtime we last loaded so the server
      // can 409 if someone else wrote this file in the meantime.
      if (mtimes[sec.filename] != null && mtimes[sec.filename] >= 0) {
        headers['If-Unmodified-Since-Mtime'] = String(mtimes[sec.filename]);
      }
      const res = await fetch(sec.endpoint, {
        method: 'PUT',
        headers,
        body: JSON.stringify(sec.data, null, sec.indent)
      });
      if (res.status === 409) {
        const msg = `${sec.label}: file changed on the server since you loaded it.\n\n`
          + `Reload to get the latest copy? (your unsaved edits will be lost)`;
        if (confirm(msg)) {
          window.location.reload();
          return;
        }
        throw new Error(sec.label + ': stale write rejected (409)');
      }
      if (!res.ok) throw new Error(sec.label + ': ' + res.statusText);
      // Update our mtime token from the server's response so subsequent
      // saves in the same session don't false-positive on staleness.
      try {
        const body = await res.json();
        if (body && body.mtime != null) mtimes[sec.filename] = body.mtime;
      } catch (e) { /* response body is informational only */ }
      sec.clear();
      results.push(sec.label);
    }
    if (results.length === 0) {
      saveStatus.textContent = 'Nothing to save';
      saveStatus.style.color = '#aaa';
    } else {
      saveStatus.textContent = `Saved ${results.join(', ')}!`;
      saveStatus.style.color = '#8f8';
    }
  } catch (e) {
    saveStatus.textContent = 'Error: ' + e.message;
    saveStatus.style.color = '#f88';
  }
  saveBtn.disabled = false;
}

// ========== EVENTS ==========
function bindEvents() {
  sheetSelect.addEventListener('change', () => { currentSheet = sheetSelect.value; renderSheet(); });
  gridSizeSelect.addEventListener('change', () => { gridSize = parseInt(gridSizeSelect.value) || 8; renderSheet(); });
  document.getElementById('gridHeight').addEventListener('change', () => { gridHeight = parseInt(document.getElementById('gridHeight').value) || 0; renderSheet(); });

  // Class dye mask UI bindings.
  _cmBindOnce();

  // Tabs
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Sheet hover
  const scrollEl = document.querySelector('.sheet-scroll');
  scrollEl.addEventListener('mousemove', (e) => {
    const rect = sheetCanvas.getBoundingClientRect();
    const col = Math.floor((e.clientX - rect.left) / (gridSize * SCALE));
    const row = Math.floor((e.clientY - rect.top) / (getGridH() * SCALE));
    if (activeTab === 'setpieces' && selectedSetPiece) {
      const existing = findTileByCell(currentSheet, row, col);
      hoverInfo.textContent = existing
        ? `Brush: ${existing.name} (id ${existing.tileId}) — click to use`
        : `Row ${row} Col ${col} — click to QUICK CREATE tile`;
      scrollEl.style.cursor = 'crosshair';
      return;
    }
    // pickArmed mirrors _dragSelArmed(): any active picker (per-tab pickMode,
    // ability picker, or animation frame picker) shows the crosshair + the
    // "click to pick" hint. Hint also advertises drag-rectangle multi-cell
    // selection so artists know they can grab a 16x16 sprite from an 8x8
    // sheet without first changing Grid W.
    const pickArmed = pickMode || abilityPickerTarget != null
        || (activeTab === 'animations' && animPickingFrame);
    hoverInfo.textContent = pickArmed
      ? `Click to pick: Row ${row}, Col ${col} — drag to select multiple cells (Shift = no snap)`
      : `Row: ${row}  Col: ${col}  (px: ${col * gridSize}, ${row * getGridH()})`;
    scrollEl.style.cursor = pickArmed ? 'crosshair' : '';
  });

  // Sheet click - pick sprite (works for both tiles and items).
  // SetPieces tab is special: clicks always set the brush — no pickMode
  // toggle needed. If the (sheet,row,col) cell maps to a registered tile,
  // it becomes the brush directly. If not, the quick-create dialog opens
  // so the user can register a fresh tile (with flag checkboxes) without
  // leaving the setpiece editor.
  scrollEl.addEventListener('click', (e) => {
    const rect = sheetCanvas.getBoundingClientRect();
    const col = Math.floor((e.clientX - rect.left) / (gridSize * SCALE));
    const row = Math.floor((e.clientY - rect.top) / (getGridH() * SCALE));

    if (activeTab === 'setpieces' && selectedSetPiece) {
      handleSheetClickForSetPiece(currentSheet, row, col);
      return;
    }
    if (!pickMode && !animPickingFrame && abilityPickerTarget == null) return;

    // Single-cell click: dimensions are the editor's current Grid W/H.
    applyPickToActiveContext(currentSheet, row, col, gridSize, getGridH());
    pickMode = false;
  });

  // ─────────────────────────────────────────────────────────────────────
  // Drag-rectangle selection — works in any tab that's currently in pick
  // mode (item/enemy/projgroup/portal/lootcontainer/ability/tile) plus the
  // animations frame-picker. Drag across multiple cells to pick a sprite
  // larger than one cell; hold Shift to disable snapping for free-pixel
  // rectangles. Routed through applyPickToActiveContext so the multi-cell
  // dimensions land in the right detail-view fields.
  // ─────────────────────────────────────────────────────────────────────
  function _dragSelArmed() {
    return (activeTab === 'animations' && animPickingFrame)
        || abilityPickerTarget != null
        || pickMode;
  }
  let _dragSel = null;        // { startPxX, startPxY, snap, moved }
  scrollEl.addEventListener('mousedown', (e) => {
    if (!_dragSelArmed()) return;
    if (e.button !== 0) return;
    const rect = sheetCanvas.getBoundingClientRect();
    const px = (e.clientX - rect.left) / SCALE;
    const py = (e.clientY - rect.top)  / SCALE;
    _dragSel = { startPxX: px, startPxY: py, curPxX: px, curPxY: py, snap: !e.shiftKey, moved: false };
  });
  scrollEl.addEventListener('mousemove', (e) => {
    if (!_dragSel) return;
    const rect = sheetCanvas.getBoundingClientRect();
    _dragSel.curPxX = (e.clientX - rect.left) / SCALE;
    _dragSel.curPxY = (e.clientY - rect.top)  / SCALE;
    const dx = _dragSel.curPxX - _dragSel.startPxX;
    const dy = _dragSel.curPxY - _dragSel.startPxY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) _dragSel.moved = true;
    _drawDragSelOverlay();
  });
  scrollEl.addEventListener('mouseup', (e) => {
    if (!_dragSel) return;
    const sel = _dragSel;
    _dragSel = null;
    drawOverlay();    // wipe the in-progress selection rectangle
    if (!sel.moved) return;     // no drag → let the click handler do the single-cell pick
    if (!_dragSelArmed()) return;
    e.preventDefault();
    e.stopPropagation();

    // Resolve final rect in source pixels.
    const ss = gridSize, sh = getGridH();
    let x0 = Math.min(sel.startPxX, sel.curPxX);
    let y0 = Math.min(sel.startPxY, sel.curPxY);
    let x1 = Math.max(sel.startPxX, sel.curPxX);
    let y1 = Math.max(sel.startPxY, sel.curPxY);
    if (sel.snap) {
      // Snap top-left DOWN to a cell origin and bottom-right UP to a cell
      // boundary. Guarantees the rect spans whole cells and never zero.
      x0 = Math.floor(x0 / ss) * ss;
      y0 = Math.floor(y0 / sh) * sh;
      x1 = Math.ceil (x1 / ss) * ss;
      y1 = Math.ceil (y1 / sh) * sh;
    } else {
      x0 = Math.round(x0); y0 = Math.round(y0);
      x1 = Math.round(x1); y1 = Math.round(y1);
    }
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    const col = Math.floor(x0 / ss);
    const row = Math.floor(y0 / sh);
    applyPickToActiveContext(currentSheet, row, col, w, h);
    pickMode = false;
  });

  /** Repaint the sheet overlay with a translucent rectangle showing the
   *  current drag selection. Called from mousemove. */
  function _drawDragSelOverlay() {
    if (!_dragSel) return;
    drawOverlay();    // restore grid + tile highlights
    const ctx = sheetOverlay.getContext('2d');
    const ss = gridSize, sh = getGridH();
    let x0 = Math.min(_dragSel.startPxX, _dragSel.curPxX);
    let y0 = Math.min(_dragSel.startPxY, _dragSel.curPxY);
    let x1 = Math.max(_dragSel.startPxX, _dragSel.curPxX);
    let y1 = Math.max(_dragSel.startPxY, _dragSel.curPxY);
    if (_dragSel.snap) {
      x0 = Math.floor(x0 / ss) * ss;
      y0 = Math.floor(y0 / sh) * sh;
      x1 = Math.ceil (x1 / ss) * ss;
      y1 = Math.ceil (y1 / sh) * sh;
    } else {
      // Shift-drag: free-form, but still snap to whole source pixels so the
      // live preview rect / size label match what gets committed on mouseup.
      x0 = Math.round(x0); y0 = Math.round(y0);
      x1 = Math.round(x1); y1 = Math.round(y1);
    }
    const sx = x0 * SCALE, sy = y0 * SCALE;
    const sw = (x1 - x0) * SCALE, shh = (y1 - y0) * SCALE;
    ctx.fillStyle = 'rgba(80, 220, 120, 0.25)';
    ctx.fillRect(sx, sy, sw, shh);
    ctx.strokeStyle = '#5cdc78';
    ctx.lineWidth = 2;
    ctx.strokeRect(sx + 1, sy + 1, sw - 2, shh - 2);
    // Live size label
    const wPx = Math.max(1, x1 - x0);
    const hPx = Math.max(1, y1 - y0);
    const cellsW = (wPx / ss).toFixed((wPx % ss) ? 2 : 0);
    const cellsH = (hPx / sh).toFixed((hPx % sh) ? 2 : 0);
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(sx, sy - 16, 110, 14);
    ctx.fillStyle = '#5cdc78';
    ctx.font = '11px monospace';
    ctx.fillText(`${wPx}×${hPx}px (${cellsW}×${cellsH})`, sx + 4, sy - 5);
  }

  tileSearch.addEventListener('input', () => renderTileList(tileSearch.value));
  document.getElementById('terrainSearch').addEventListener('input', (e) => renderTerrainList(e.target.value));

  saveBtn.addEventListener('click', saveAll);
  bindSheetManager();
  bindPublishButton();
  addTileBtn.addEventListener('click', addTile);
  deleteTileBtn.addEventListener('click', deleteTile);
  applyBtn.addEventListener('click', applyDetail);
  goToSheetBtn.addEventListener('click', goToSheet);

  pickBtn.addEventListener('click', () => {
    pickMode = !pickMode;
    pickBtn.classList.toggle('active', pickMode);
    pickBtn.textContent = pickMode ? 'Click on Sheet...' : 'Pick from Sheet';
  });

  ['detailRow', 'detailCol', 'detailSprite', 'detailSpriteSize', 'detailSpriteHeight'].forEach(id => {
    document.getElementById(id).addEventListener('change', updatePreview);
    document.getElementById(id).addEventListener('input', updatePreview);
  });

  document.getElementById('terrainBackBtn').addEventListener('click', deselectTerrain);
  document.getElementById('saveTerrainBtn').addEventListener('click', () => { markDirty('terrains'); });

  // Items
  document.getElementById('itemSearch').addEventListener('input', (e) => renderItemList(e.target.value));
  document.getElementById('addItemBtn').addEventListener('click', addItem);
  document.getElementById('itemBackBtn').addEventListener('click', deselectItem);
  document.getElementById('applyItemBtn').addEventListener('click', applyItemDetail);
  ['itemSprite', 'itemRow', 'itemCol', 'itemSpriteSize', 'itemSpriteHeight'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = () => {
      if (!selectedItem) return;
      applyItemDetail();
      renderItemList(document.getElementById('itemSearch').value);
    };
    el.addEventListener('change', handler);
    el.addEventListener('input', handler);
  });
  document.getElementById('viewProjGroupBtn').addEventListener('click', viewProjGroup);
  document.getElementById('editProjGroupTabBtn').addEventListener('click', () => {
    const pgId = parseInt(document.getElementById('dmgProjGroup').value);
    if (pgId >= 0) navigateToProjGroup(pgId);
  });
  document.getElementById('pickItemSpriteBtn').addEventListener('click', () => {
    pickMode = !pickMode;
    const btn = document.getElementById('pickItemSpriteBtn');
    btn.classList.toggle('active', pickMode);
    btn.textContent = pickMode ? 'Click on Sheet...' : 'Pick Sprite';
  });
  document.getElementById('goToItemSheetBtn').addEventListener('click', () => {
    if (!selectedItem) return;
    navigateToSpriteCell(selectedItem.spriteKey, selectedItem.row, selectedItem.col,
                         selectedItem.spriteSize, selectedItem.spriteHeight);
  });

  // Simulate from item detail — fires the item's projectile group in player mode
  document.getElementById('simItemProjBtn').addEventListener('click', () => {
    const pgId = parseInt(document.getElementById('dmgProjGroup').value);
    if (pgId < 0) return;
    applyItemDetail();
    const pg = getProjGroupById(pgId);
    if (!pg) { alert('Projectile group ' + pgId + ' not found'); return; }
    const name = selectedItem ? selectedItem.name : 'Item';
    document.getElementById('simMode').value = 'player';
    const dex = selectedItem && selectedItem.stats ? (selectedItem.stats.dex || 0) : 0;
    document.getElementById('simDex').value = Math.max(10, 30 + dex);
    SIM.open(pg, `${name} — Simulate (Group ${pgId})`);
  });

  // Simulate from inline projectile group editor
  document.getElementById('simInlinePgBtn').addEventListener('click', () => {
    if (!selectedProjGroup) return;
    applyProjGroup();
    document.getElementById('simMode').value = 'player';
    SIM.open(selectedProjGroup, `Projectile Group ${selectedProjGroup.projectileGroupId} — Simulate`);
  });

  // Projectile groups
  document.getElementById('projGroupBackBtn').addEventListener('click', closeProjGroup);
  document.getElementById('applyProjGroupBtn').addEventListener('click', applyProjGroup);
  document.getElementById('addProjBtn').addEventListener('click', addProjectile);
  ['pgSprite','pgRow','pgCol','pgSpriteSize','pgSpriteHeight'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = () => { if (selectedProjGroup) applyProjGroup(); };
    el.addEventListener('change', handler);
    el.addEventListener('input', handler);
  });

  // Maps
  document.getElementById('mapSearch').addEventListener('input', (e) => renderMapList(e.target.value));
  document.getElementById('addMapBtn').addEventListener('click', addMap);
  document.getElementById('mapBackBtn').addEventListener('click', deselectMap);
  const _resizeBtn = document.getElementById('mapResizeBtn');
  if (_resizeBtn) _resizeBtn.addEventListener('click', promptResizeMap);
  const _renameBtn = document.getElementById('mapRenameBtn');
  if (_renameBtn) _renameBtn.addEventListener('click', promptRenameMap);
  document.getElementById('mapLayerSelect').addEventListener('change', renderMapCanvas);
  document.getElementById('mapShowGrid').addEventListener('change', drawMapOverlay);
  document.getElementById('mapPickTileBtn').addEventListener('click', () => {
    openTilePicker((tileId) => {
      mapBrushTileId = tileId;
      updateMapBrushInfo();
    });
  });

  // Map setpiece stamping
  document.getElementById('mapStampSpBtn').addEventListener('click', startStampSetPiece);

  // SetPiece editor
  // Brush is now picked via the main sprite-sheet panel OR via the inline
  // searchable list under the canvas — no modal overlay needed.
  document.getElementById('spLayerSelect').addEventListener('change', renderSpCanvas);
  document.getElementById('spShowGrid').addEventListener('change', drawSpOverlay);
  document.getElementById('spBrushSearch').addEventListener('input', (e) => renderSpBrushList(e.target.value));
  document.getElementById('spBackBtn').addEventListener('click', deselectSetPiece);
  document.getElementById('spFillLayerBtn').addEventListener('click', fillSpLayer);
  const spBrushSizeEl = document.getElementById('spBrushSize');
  const spBrushSizeLabel = document.getElementById('spBrushSizeLabel');
  spBrushSizeEl.addEventListener('input', () => {
    spBrushRadius = parseInt(spBrushSizeEl.value) || 1;
    spBrushSizeLabel.textContent = String(spBrushRadius);
  });
  // Map brush size + fill controls
  document.getElementById('mapFillLayerBtn').addEventListener('click', fillMapLayer);
  const mapBrushSizeEl = document.getElementById('mapBrushSize');
  const mapBrushSizeLabel = document.getElementById('mapBrushSizeLabel');
  mapBrushSizeEl.addEventListener('input', () => {
    mapBrushRadius = parseInt(mapBrushSizeEl.value) || 1;
    mapBrushSizeLabel.textContent = String(mapBrushRadius);
  });
  initSpCanvasEvents();
  // Quick-create-tile dialog buttons
  document.getElementById('quickTileCloseBtn').addEventListener('click', closeQuickCreateTile);
  document.getElementById('quickTileCancelBtn').addEventListener('click', closeQuickCreateTile);
  document.getElementById('quickTileCreateBtn').addEventListener('click', confirmQuickCreateTile);
  document.getElementById('applyMapBtn').addEventListener('click', () => { markDirty('maps'); });
  document.getElementById('mapPlaceEnemyBtn').addEventListener('click', startPlaceEnemy);
  document.getElementById('mapCancelPlaceBtn').addEventListener('click', cancelPlaceEnemy);
  // Static set-piece placement (tracked, non-destructive)
  document.getElementById('mapPlaceSetPieceBtn').addEventListener('click', startPlaceSetPiece);
  document.getElementById('mapCancelPlaceSpBtn').addEventListener('click', cancelPlaceSetPiece);
  document.getElementById('setPiecePickerCloseBtn').addEventListener('click', closeSetPiecePicker);
  document.getElementById('setPiecePickerSearch').addEventListener('input', (e) => renderSetPiecePickerList(e.target.value));
  document.getElementById('setPiecePickerOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'setPiecePickerOverlay') closeSetPiecePicker();
  });

  // Delete buttons for resources that previously lacked one. The save endpoint
  // (POST of the full array) treats omitted entries as deleted, so deletion is
  // purely local: remove from the in-memory array, mark dirty, refresh UI.
  const wireDelete = (btnId, fn) => {
    const el = document.getElementById(btnId);
    if (el) el.addEventListener('click', fn);
  };
  wireDelete('deleteItemBtn', deleteItem);
  wireDelete('deleteMapBtn', deleteMap);
  wireDelete('deleteAnimBtn', deleteAnimation);
  wireDelete('deleteSpBtn', deleteSetPiece);
  wireDelete('deleteRealmEventBtn', deleteRealmEventEntry);
  wireDelete('deleteTerrainBtn', deleteTerrain);
  document.getElementById('applyDungeonBtn').addEventListener('click', applyDungeonParams);
  document.getElementById('dpAddFloorTileBtn').addEventListener('click', addDungeonFloorTile);
  document.getElementById('dpWallTile').addEventListener('change', updateDpWallTilePreview);
  document.getElementById('dpBossEnemy').addEventListener('change', updateDpBossEnemyPreview);
  document.getElementById('dpPickWallTileBtn').addEventListener('click', () => {
    openTilePicker((tileId) => {
      document.getElementById('dpWallTile').value = tileId;
      updateDpWallTilePreview();
    });
  });
  document.getElementById('dpPickBossEnemyBtn').addEventListener('click', () => {
    openEnemyPicker((enemy) => {
      document.getElementById('dpBossEnemy').value = enemy.enemyId;
      updateDpBossEnemyPreview();
    });
  });

  // Erase one disc-shaped brush footprint at the row/col under the event.
  // Shared by the right-click handler (single click) AND the hold-to-erase
  // drag handler below — keeping the math in one place so the two paths
  // can never drift in how they compute cell coords or honor brush radius.
  function eraseAtEvent(e) {
    if (!selectedMap || !selectedMap.data) return;
    const rect = mapOverlay.getBoundingClientRect();
    const scaleX = mapOverlay.width / rect.width;
    const scaleY = mapOverlay.height / rect.height;
    const col = Math.floor((e.clientX - rect.left) * scaleX / MAP_TILE_PX);
    const row = Math.floor((e.clientY - rect.top) * scaleY / MAP_TILE_PX);
    const layer = getMapLayer();
    forEachBrushCell(row, col, mapBrushRadius, (r, c) => {
      if (r < 0 || r >= selectedMap.height || c < 0 || c >= selectedMap.width) return;
      if (selectedMap.data[layer][r][c] === 0) return;
      selectedMap.data[layer][r][c] = 0;
      markDirty('maps');
      redrawMapCell(r, c);
    });
  }

  // Map canvas paint events. Left-button = paint; right-button = erase.
  // The erase path used to fire only on the `contextmenu` event, which
  // is a single discrete click — holding right-mouse down and dragging
  // did nothing. Mirror the left-button paint flow with a `mapErasing`
  // flag so drag-erase works the same way drag-paint does.
  const mapOverlay = document.getElementById('mapOverlayCanvas');
  mapOverlay.addEventListener('mousedown', (e) => {
    if (e.button === 2) {
      // Right-button: start an erase drag. preventDefault here too so
      // the browser doesn't try to start a text selection during the
      // hold; the contextmenu handler below still suppresses the menu.
      e.preventDefault();
      mapErasing = true;
      eraseAtEvent(e);
      return;
    }
    if (e.button === 0) {
      mapPainting = true;
      mapCanvasClick(e);
    }
  });
  mapOverlay.addEventListener('mousemove', (e) => {
    mapCanvasHover(e);
    if (mapErasing) {
      // The user might release the right button outside the canvas
      // before mouseup fires — `e.buttons` is the live bitmask of
      // currently-held buttons (bit 2 = right). Bail when it clears.
      if ((e.buttons & 2) === 0) { mapErasing = false; return; }
      eraseAtEvent(e);
      return;
    }
    mapCanvasDrag(e);
  });
  document.addEventListener('mouseup', () => { mapPainting = false; mapErasing = false; });
  mapOverlay.addEventListener('mouseleave', () => { mapPainting = false; mapErasing = false; });

  // Right-click on the overlay: suppress the OS context menu. The erase
  // action itself lives on the mousedown path above so a single right
  // click + a held right drag both flow through the same eraseAtEvent.
  mapOverlay.addEventListener('contextmenu', (e) => { e.preventDefault(); });

  // Enemies
  document.getElementById('enemySearch').addEventListener('input', (e) => renderEnemyList(e.target.value));
  document.getElementById('enemyBackBtn').addEventListener('click', deselectEnemy);
  document.getElementById('applyEnemyBtn').addEventListener('click', applyEnemyDetail);
  document.getElementById('addEnemyBtn').addEventListener('click', addEnemy);
  document.getElementById('deleteEnemyBtn').addEventListener('click', deleteEnemy);
  document.getElementById('addPhaseBtn').addEventListener('click', addPhase);
  document.getElementById('editAttackIdBtn').addEventListener('click', () => {
    const atkId = parseInt(document.getElementById('enemyAttackId').value);
    if (atkId >= 0) navigateToProjGroup(atkId);
  });
  document.getElementById('enemyAttackId').addEventListener('change', () => {
    if (!selectedEnemy) return;
    const atkId = parseInt(document.getElementById('enemyAttackId').value);
    const info = document.getElementById('attackIdInfo');
    const btn = document.getElementById('editAttackIdBtn');
    if (atkId === -1) { info.textContent = '(Server-scripted attack)'; info.style.color = '#c8a86e'; btn.style.display = 'none'; }
    else { const pg = getProjGroupById(atkId); info.textContent = pg ? '(Proj Group exists)' : '(Group not found!)'; info.style.color = pg ? '#4a4' : '#e44'; btn.style.display = 'inline-block'; }
  });
  document.getElementById('pickEnemySpriteBtn').addEventListener('click', () => {
    pickMode = !pickMode;
    const btn = document.getElementById('pickEnemySpriteBtn');
    btn.classList.toggle('active', pickMode);
    btn.textContent = pickMode ? 'Click on Sheet...' : 'Pick Sprite';
  });
  document.getElementById('goToEnemySheetBtn').addEventListener('click', () => {
    if (!selectedEnemy) return;
    navigateToSpriteCell(selectedEnemy.spriteKey, selectedEnemy.row, selectedEnemy.col,
                         selectedEnemy.spriteSize, selectedEnemy.spriteHeight);
  });
  ['enemyRow','enemyCol','enemySprite','enemySpriteSize','enemySpriteHeight'].forEach(id => {
    document.getElementById(id).addEventListener('change', updateEnemyPreview);
    document.getElementById(id).addEventListener('input', updateEnemyPreview);
  });

  // Projectile Groups tab
  document.getElementById('pgSearch').addEventListener('input', (e) => renderPgTabList(e.target.value));
  document.getElementById('pgBackBtn').addEventListener('click', deselectPgTab);
  document.getElementById('applyPgDetailBtn').addEventListener('click', applyPgTabDetail);
  document.getElementById('addPgBtn').addEventListener('click', addPgTab);
  document.getElementById('deletePgBtn').addEventListener('click', deletePgTab);
  document.getElementById('addPgProjBtn').addEventListener('click', addPgTabProjectile);
  document.getElementById('pickPgSpriteBtn').addEventListener('click', () => {
    pickMode = !pickMode;
    const btn = document.getElementById('pickPgSpriteBtn');
    btn.classList.toggle('active', pickMode);
    btn.textContent = pickMode ? 'Click on Sheet...' : 'Pick Sprite';
  });
  document.getElementById('goToPgSheetBtn').addEventListener('click', () => {
    if (!selectedPgTab) return;
    navigateToSpriteCell(selectedPgTab.spriteKey, selectedPgTab.row, selectedPgTab.col,
                         selectedPgTab.spriteSize, selectedPgTab.spriteHeight);
  });
  ['pgDetailRow','pgDetailCol','pgDetailSprite','pgDetailSpriteSize','pgDetailSpriteHeight'].forEach(id => {
    document.getElementById(id).addEventListener('change', updatePgTabPreview);
    document.getElementById(id).addEventListener('input', updatePgTabPreview);
  });

  // Animations tab
  document.getElementById('animSearch').addEventListener('input', (e) => renderAnimList(e.target.value));
  document.getElementById('animBackBtn').addEventListener('click', deselectAnim);
  document.getElementById('applyAnimBtn').addEventListener('click', applyAnimDetail);
  document.getElementById('animSpriteKey').addEventListener('change', () => {
    applyAnimDetail();
    // Sync top sheet dropdown to the animation's sheet so picking works
    const newSheet = document.getElementById('animSpriteKey').value;
    if (newSheet !== currentSheet) {
      currentSheet = newSheet;
      sheetSelect.value = currentSheet;
      renderSheet();
    }
  });
  document.getElementById('animSpriteSize').addEventListener('change', () => {
    applyAnimDetail();
    // Sync grid size to the animation's sprite size
    const newSize = parseInt(document.getElementById('animSpriteSize').value) || 8;
    if (newSize !== gridSize) {
      gridSize = newSize;
      gridSizeSelect.value = gridSize;
      renderSheet();
    }
  });
  document.getElementById('animSpriteHeight').addEventListener('change', () => {
    applyAnimDetail();
    const newH = parseInt(document.getElementById('animSpriteHeight').value) || 0;
    if (newH !== gridHeight) {
      gridHeight = newH;
      document.getElementById('gridHeight').value = gridHeight;
      renderSheet();
    }
  });

  // Loot Groups tab
  document.getElementById('lgSearch').addEventListener('input', (e) => renderLgList(e.target.value));
  document.getElementById('lgBackBtn').addEventListener('click', deselectLootGroup);
  document.getElementById('applyLgBtn').addEventListener('click', applyLgDetail);
  document.getElementById('addLgBtn').addEventListener('click', addLootGroup);
  document.getElementById('deleteLgBtn').addEventListener('click', deleteLootGroup);
  document.getElementById('lgAddItemBtn').addEventListener('click', addItemToLootGroup);

  // Portals
  document.getElementById('portalSearch').addEventListener('input', (e) => renderPortalList(e.target.value));
  document.getElementById('portalBackBtn').addEventListener('click', deselectPortal);
  document.getElementById('applyPortalBtn').addEventListener('click', applyPortalDetail);
  document.getElementById('addPortalBtn').addEventListener('click', addPortal);
  document.getElementById('deletePortalBtn').addEventListener('click', deletePortal);
  document.getElementById('pickPortalSpriteBtn').addEventListener('click', () => {
    pickMode = !pickMode;
    const btn = document.getElementById('pickPortalSpriteBtn');
    btn.classList.toggle('active', pickMode);
    btn.textContent = pickMode ? 'Click on Sheet...' : 'Pick Sprite';
  });
  ['portalSprite','portalRow','portalCol','portalSpriteSize','portalSpriteHeight'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', updatePortalPreview);
    el.addEventListener('input', updatePortalPreview);
  });

  // Loot Containers
  document.getElementById('lcSearch').addEventListener('input', (e) => renderLcList(e.target.value));
  document.getElementById('addLcBtn').addEventListener('click', addLootContainer);
  document.getElementById('lcBackBtn').addEventListener('click', deselectLootContainer);
  document.getElementById('applyLcBtn').addEventListener('click', applyLcDetail);
  document.getElementById('deleteLcBtn').addEventListener('click', deleteLootContainer);
  document.getElementById('pickLcSpriteBtn').addEventListener('click', () => {
    pickMode = !pickMode;
    const btn = document.getElementById('pickLcSpriteBtn');
    btn.classList.toggle('active', pickMode);
    btn.textContent = pickMode ? 'Click on Sheet...' : 'Pick Sprite';
  });
  ['lcSprite','lcRow','lcCol','lcSpriteSize','lcSpriteHeight'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', updateLcPreview);
    el.addEventListener('input', updateLcPreview);
  });

  // Tile picker modal
  document.getElementById('pickerCloseBtn').addEventListener('click', closeTilePicker);
  document.getElementById('pickerSearch').addEventListener('input', (e) => renderPickerList(e.target.value));
  document.getElementById('tilePickerOverlay').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeTilePicker();
  });

  // Enemy picker modal
  document.getElementById('enemyPickerCloseBtn').addEventListener('click', closeEnemyPicker);
  document.getElementById('enemyPickerSearch').addEventListener('input', (e) => renderEnemyPickerList(e.target.value));
  document.getElementById('enemyPickerOverlay').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeEnemyPicker();
  });

  window.addEventListener('beforeunload', (e) => {
    if (dirtyTiles || dirtyTerrains || dirtyItems || dirtyProjGroups || dirtyMaps || dirtyEnemies || dirtyLootGroups || dirtyLootTables || dirtyAnimations || dirtyPortals || dirtyLootContainers) { e.preventDefault(); e.returnValue = ''; }
  });

  // Resize handle drag
  const handle = document.getElementById('resizeHandle');
  let resizing = false;
  handle.addEventListener('mousedown', (e) => {
    resizing = true;
    handle.classList.add('dragging');
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const panels = document.querySelectorAll('.tile-panel');
    const newWidth = Math.max(300, window.innerWidth - e.clientX);
    panels.forEach(p => p.style.width = newWidth + 'px');
  });
  document.addEventListener('mouseup', () => {
    if (resizing) {
      resizing = false;
      handle.classList.remove('dragging');
    }
  });
}

// ========== PROJECTILE SIMULATOR ==========
const SIM = {
  overlay: null, canvas: null, ctx: null,
  bullets: [], animId: null, lastTime: 0,
  mouseX: 0, mouseY: 0, mouseDown: false,
  lastShotTime: 0, projGroup: null, attackPattern: null,
  burstState: null, // for multi-burst tracking
  enemy: null, // set when opened from enemy simulate button

  parseAngle(str) {
    if (str == null || str === '') return 0;
    if (typeof str === 'number') return str;
    const m = String(str).match(/\{\{(.+?)\}\}/);
    if (!m) return parseFloat(str) || 0;
    let expr = m[1].trim();
    expr = expr.replace(/(\d*\.?\d*)PI/g, (_, c) => ((c === '' ? 1 : parseFloat(c)) * Math.PI).toString());
    try { return Function('"use strict"; return (' + expr + ')')(); } catch { return 0; }
  },

  open(pgGroup, title, enemy) {
    this.projGroup = pgGroup;
    this.enemy = enemy || null;
    this.overlay = document.getElementById('projSimOverlay');
    this.canvas = document.getElementById('simCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.bullets = [];
    this.lastShotTime = 0;
    this.burstState = null;
    document.getElementById('simTitle').textContent = title || 'Projectile Simulator';
    document.getElementById('simSubtitle').textContent = pgGroup ? `Group ${pgGroup.projectileGroupId}` : '';
    if (enemy) this._populatePhases(enemy);
    this.overlay.style.display = 'flex';
    this.resize();
    this.bindEvents();
    this.lastTime = performance.now();
    this.loop();
  },

  close() {
    this.overlay.style.display = 'none';
    if (this.animId) cancelAnimationFrame(this.animId);
    this.animId = null;
    this.enemy = null;
    this.unbindEvents();
  },

  _populatePhases(enemy) {
    const sel = document.getElementById('simPhaseSelect');
    sel.innerHTML = '';
    const phases = enemy.phases || [];
    phases.forEach((p, i) => {
      const opt = document.createElement('option');
      opt.value = i;
      const pct = Math.round((p.hpThreshold || 1) * 100);
      opt.textContent = `${p.name || 'Phase ' + i} (HP≤${pct}%)`;
      sel.appendChild(opt);
    });
    sel.value = '0';
    this._populateAttacks(phases[0]);
  },

  _populateAttacks(phase) {
    const sel = document.getElementById('simAttackSelect');
    sel.innerHTML = '';
    const attacks = (phase && phase.attacks) || [];
    attacks.forEach((atk, i) => {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = `#${i + 1} (Group ${atk.projectileGroupId})`;
      sel.appendChild(opt);
    });
    sel.value = '0';
    if (attacks.length > 0) this._loadAttack(attacks[0]);
  },

  _loadAttack(atk) {
    const pg = projGroups.find(g => g.projectileGroupId === atk.projectileGroupId);
    if (pg) {
      this.projGroup = pg;
      document.getElementById('simSubtitle').textContent = `Group ${pg.projectileGroupId}`;
    }
    document.getElementById('simAimMode').value = atk.aimMode || 'PLAYER';
    document.getElementById('simCooldown').value = atk.cooldownMs || 1000;
    document.getElementById('simShotCount').value = atk.shotCount || 1;
    document.getElementById('simSpread').value = atk.spreadAngle || 0;
    document.getElementById('simBurstCount').value = atk.burstCount || 1;
    document.getElementById('simBurstDelay').value = atk.burstDelayMs || 100;
    document.getElementById('simBurstAngle').value = atk.angleOffsetPerBurst || 0;
    document.getElementById('simMirror').checked = !!atk.mirror;
    this.bullets = []; // clear bullets on attack switch
  },

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = r.width;
    this.canvas.height = r.height;
  },

  _bound: {},
  bindEvents() {
    this._bound.mm = (e) => { const r = this.canvas.getBoundingClientRect(); this.mouseX = e.clientX - r.left; this.mouseY = e.clientY - r.top; };
    this._bound.md = (e) => { if (e.button === 0) this.mouseDown = true; };
    this._bound.mu = (e) => { if (e.button === 0) this.mouseDown = false; };
    this._bound.rs = () => this.resize();
    this.canvas.addEventListener('mousemove', this._bound.mm);
    this.canvas.addEventListener('mousedown', this._bound.md);
    this.canvas.addEventListener('mouseup', this._bound.mu);
    window.addEventListener('resize', this._bound.rs);
  },
  unbindEvents() {
    this.canvas.removeEventListener('mousemove', this._bound.mm);
    this.canvas.removeEventListener('mousedown', this._bound.md);
    this.canvas.removeEventListener('mouseup', this._bound.mu);
    window.removeEventListener('resize', this._bound.rs);
  },

  getCenter() { return { x: this.canvas.width / 2, y: this.canvas.height / 2 }; },

  getAngle(sx, sy, tx, ty) {
    // Negate dy to convert screen-space (Y-down) to game-space (Y-up) before
    // computing the game-engine angle convention (atan2 - PI/2).
    return Math.atan2(-(ty - sy), tx - sx) - Math.PI / 2;
  },

  fireProjGroup(pg, srcX, srcY, baseAngle) {
    if (!pg || !pg.projectiles) return;
    for (const proj of pg.projectiles) {
      const posMode = proj.positionMode || 0;
      let angle;
      if (posMode === 0) { // TARGET_PLAYER - relative to aim direction
        angle = baseAngle + this.parseAngle(proj.angle);
      } else {
        angle = this.parseAngle(proj.angle);
      }
      const flags = proj.flags || [];
      const isParametric = flags.includes(12) || flags.includes(13);
      const isOrbital = flags.includes(20);
      const invert = flags.includes(13);

      const b = {
        x: srcX, y: srcY,
        angle, magnitude: proj.magnitude || 3,
        range: proj.range || 400,
        maxRange: proj.range || 400,
        size: proj.size || 16,
        damage: proj.damage || 0,
        amplitude: proj.amplitude || 0,
        frequency: proj.frequency || 0,
        timeStep: 0, invert,
        isParametric, isOrbital,
        orbitCX: srcX, orbitCY: srcY,
        orbitRadius: Math.abs(proj.amplitude || 50),
        orbitPhase: angle,
        createdTime: performance.now()
      };
      this.bullets.push(b);
    }
  },

  fireAttackPattern(pg, srcX, srcY, targetX, targetY) {
    const mode = document.getElementById('simAimMode').value;
    const shotCount = parseInt(document.getElementById('simShotCount').value) || 1;
    const spread = parseFloat(document.getElementById('simSpread').value) || 0;
    const burstCount = parseInt(document.getElementById('simBurstCount').value) || 1;
    const burstDelay = parseInt(document.getElementById('simBurstDelay').value) || 100;
    const burstAngleOff = parseFloat(document.getElementById('simBurstAngle').value) || 0;
    const mirror = document.getElementById('simMirror').checked;

    const doFire = (burstIdx) => {
      const fireAngle = (angle) => {
        this.fireProjGroup(pg, srcX, srcY, angle);
        if (mirror) this.fireProjGroup(pg, srcX, srcY, -angle);
      };

      if (mode === 'RING') {
        for (let s = 0; s < shotCount; s++) {
          const angle = (s * 2 * Math.PI / shotCount) + burstAngleOff * burstIdx;
          this.fireProjGroup(pg, srcX, srcY, angle); // ring doesn't mirror
        }
      } else if (mode === 'FIXED') {
        const fixedAngle = 0 + burstAngleOff * burstIdx;
        if (shotCount <= 1) {
          fireAngle(fixedAngle);
        } else {
          const half = spread / 2;
          for (let s = 0; s < shotCount; s++) {
            const t = shotCount > 1 ? s / (shotCount - 1) : 0.5;
            const a = fixedAngle - half + t * spread;
            fireAngle(a);
          }
        }
      } else { // PLAYER
        let baseAngle = this.getAngle(srcX, srcY, targetX, targetY);
        baseAngle += burstAngleOff * burstIdx;
        if (shotCount <= 1) {
          fireAngle(baseAngle);
        } else {
          const half = spread / 2;
          for (let s = 0; s < shotCount; s++) {
            const t = shotCount > 1 ? s / (shotCount - 1) : 0.5;
            const a = baseAngle - half + t * spread;
            fireAngle(a);
          }
        }
      }
    };

    // Handle burst
    if (burstCount <= 1) {
      doFire(0);
    } else {
      for (let b = 0; b < burstCount; b++) {
        setTimeout(() => doFire(b), b * burstDelay);
      }
    }
  },

  updateBullet(b, dt) {
    const scale = dt * 64;
    if (b.isOrbital) {
      b.orbitPhase += (b.frequency * scale) * Math.PI / 180;
      b.x = b.orbitCX + b.orbitRadius * Math.cos(b.orbitPhase);
      b.y = b.orbitCY + b.orbitRadius * Math.sin(b.orbitPhase);
      b.range -= b.orbitRadius * Math.abs((b.frequency * scale) * Math.PI / 180);
    } else if (b.isParametric) {
      const prevOff = b.amplitude * Math.sin(b.timeStep * Math.PI / 180);
      b.timeStep = (b.timeStep + b.frequency * scale) % 360;
      const currOff = b.amplitude * Math.sin(b.timeStep * Math.PI / 180);
      const perpDelta = (currOff - prevOff) * (b.invert ? -1 : 1);
      const fwdX = Math.sin(b.angle) * b.magnitude * scale;
      const fwdY = -Math.cos(b.angle) * b.magnitude * scale;
      const perpX = Math.cos(b.angle);
      const perpY = Math.sin(b.angle);
      b.x += fwdX + perpX * perpDelta;
      b.y += fwdY + perpY * perpDelta;
      b.range -= b.magnitude * scale;
    } else {
      const vx = Math.sin(b.angle) * b.magnitude * scale;
      const vy = -Math.cos(b.angle) * b.magnitude * scale;
      b.x += vx;
      b.y += vy;
      b.range -= Math.sqrt(vx * vx + vy * vy);
    }
  },

  loop() {
    const now = performance.now();
    const dt = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    const showTrails = document.getElementById('simShowTrails').checked;

    // Clear
    if (showTrails) {
      ctx.fillStyle = 'rgba(10,10,18,0.15)';
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.fillStyle = '#0a0a12';
      ctx.fillRect(0, 0, W, H);
    }

    // Grid
    ctx.strokeStyle = 'rgba(255,255,255,0.04)';
    ctx.lineWidth = 1;
    const gs = 32;
    for (let x = (W / 2) % gs; x < W; x += gs) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = (H / 2) % gs; y < H; y += gs) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    const center = this.getCenter();
    const simMode = document.getElementById('simMode').value;

    // Draw player/enemy source
    ctx.beginPath();
    ctx.arc(center.x, center.y, 14, 0, Math.PI * 2);
    ctx.fillStyle = simMode === 'player' ? 'rgba(64,192,64,0.6)' : 'rgba(224,64,64,0.6)';
    ctx.fill();
    ctx.strokeStyle = simMode === 'player' ? '#4c4' : '#e44';
    ctx.lineWidth = 2;
    ctx.stroke();

    // In enemy mode, draw a target dummy
    if (simMode === 'enemy') {
      ctx.beginPath();
      ctx.arc(this.mouseX, this.mouseY, 10, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(64,128,224,0.4)';
      ctx.fill();
      ctx.strokeStyle = '#48e';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#48e';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('target', this.mouseX, this.mouseY - 14);
    }

    // Shooting
    const dex = parseInt(document.getElementById('simDex').value) || 0;
    document.getElementById('simDexVal').textContent = dex;
    const dexRate = (6.5 * (dex + 17.3)) / 75;
    const playerCooldownMs = 1000 / dexRate;
    // Enemy mode uses the attack's cooldownMs (not DEX rate)
    const enemyCooldownMs = parseInt(document.getElementById('simCooldown').value) || 1000;

    if (this.projGroup) {
      if (simMode === 'player') {
        if (this.mouseDown && now - this.lastShotTime > playerCooldownMs) {
          const angle = this.getAngle(center.x, center.y, this.mouseX, this.mouseY);
          this.fireProjGroup(this.projGroup, center.x, center.y, angle);
          this.lastShotTime = now;
        }
      } else {
        // Enemy mode: auto-fire using attack cooldown
        if (now - this.lastShotTime > enemyCooldownMs) {
          this.fireAttackPattern(this.projGroup, center.x, center.y, this.mouseX, this.mouseY);
          this.lastShotTime = now;
        }
      }
    }

    // Update and draw bullets
    const angleOffset = this.projGroup ? this.parseAngle(this.projGroup.angleOffset) : 0;
    const alive = [];
    for (const b of this.bullets) {
      this.updateBullet(b, dt);
      if (b.range <= 0 || now - b.createdTime > 10000) continue;
      if (b.x < -100 || b.x > W + 100 || b.y < -100 || b.y > H + 100) continue;
      alive.push(b);

      // Draw bullet
      const sz = b.size * 0.5;
      const tfAngle = Math.PI / 2;
      const rot = -b.angle + tfAngle + (angleOffset > 0 ? angleOffset : 0);

      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(rot);

      // Range fade
      const life = b.range / b.maxRange;
      const alpha = Math.max(0.2, life);

      // Colored rectangle representing the sprite
      ctx.globalAlpha = alpha;
      ctx.fillStyle = b.isParametric ? '#80c0ff' : b.isOrbital ? '#ff80ff' : '#ffee80';
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);

      // Direction indicator line
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -sz * 0.7);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.stroke();

      ctx.globalAlpha = 1;
      ctx.restore();
    }
    this.bullets = alive;

    // HUD text
    ctx.fillStyle = '#888';
    ctx.font = '11px monospace';
    ctx.textAlign = 'left';
    if (simMode === 'player') {
      ctx.fillText(`Bullets: ${alive.length}  |  Fire rate: ${dexRate.toFixed(1)}/s  |  Cooldown: ${playerCooldownMs.toFixed(0)}ms`, 8, 16);
      ctx.fillText('Hold left click to fire toward cursor', 8, 30);
    } else {
      const mirror = document.getElementById('simMirror').checked;
      ctx.fillText(`Bullets: ${alive.length}  |  CD: ${enemyCooldownMs}ms${mirror ? '  |  Mirror: ON' : ''}`, 8, 16);
      ctx.fillText('Enemy auto-fires at target (move cursor to reposition)', 8, 30);
    }

    // Show/hide controls based on mode
    const isEnemy = simMode === 'enemy';
    const hasEnemy = !!this.enemy;
    document.getElementById('simPhaseLabel').style.display = isEnemy && hasEnemy ? '' : 'none';
    document.getElementById('simAttackLabel').style.display = isEnemy && hasEnemy ? '' : 'none';
    document.getElementById('simAimModeLabel').style.display = isEnemy ? '' : 'none';
    document.getElementById('simCooldownLabel').style.display = isEnemy ? '' : 'none';
    document.getElementById('simShotCountLabel').style.display = isEnemy ? '' : 'none';
    document.getElementById('simSpreadLabel').style.display = isEnemy ? '' : 'none';
    document.getElementById('simBurstLabel').style.display = isEnemy ? '' : 'none';
    document.getElementById('simMirrorLabel').style.display = isEnemy ? '' : 'none';

    this.animId = requestAnimationFrame(() => this.loop());
  }
};

function openProjSimulator(pgGroup, title) {
  SIM.open(pgGroup, title);
}

// Bind simulator buttons
document.getElementById('simCloseBtn').addEventListener('click', () => SIM.close());
document.getElementById('projSimOverlay').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) SIM.close();
});
document.getElementById('simPgBtn').addEventListener('click', () => {
  if (!selectedPgTab) return;
  applyPgTabDetail(); // Save current edits first
  openProjSimulator(selectedPgTab, `Projectile Group ${selectedPgTab.projectileGroupId}`);
});

document.getElementById('simEnemyBtn').addEventListener('click', () => {
  if (!selectedEnemy) return;
  applyEnemyDetail();
  const phases = selectedEnemy.phases || [];
  // Verify at least one attack has a valid projectile group
  let anyPg = false;
  for (const phase of phases) {
    for (const atk of (phase.attacks || [])) {
      if (projGroups.find(g => g.projectileGroupId === atk.projectileGroupId)) { anyPg = true; break; }
    }
    if (anyPg) break;
  }
  if (!anyPg) { alert('No attack with a valid projectile group found in this enemy\'s phases.'); return; }
  document.getElementById('simMode').value = 'enemy';
  const edex = selectedEnemy.stats ? selectedEnemy.stats.dex : 10;
  document.getElementById('simDex').value = edex;
  // open() will call _populatePhases → _populateAttacks → _loadAttack for first phase/attack
  SIM.open(null, `${selectedEnemy.name} — Simulate`, selectedEnemy);
});

// Phase selector change → repopulate attacks
document.getElementById('simPhaseSelect').addEventListener('change', () => {
  if (!SIM.enemy) return;
  const phases = SIM.enemy.phases || [];
  const idx = parseInt(document.getElementById('simPhaseSelect').value) || 0;
  SIM._populateAttacks(phases[idx]);
});

// Attack selector change → load that attack
document.getElementById('simAttackSelect').addEventListener('change', () => {
  if (!SIM.enemy) return;
  const phaseIdx = parseInt(document.getElementById('simPhaseSelect').value) || 0;
  const atkIdx = parseInt(document.getElementById('simAttackSelect').value) || 0;
  const phase = (SIM.enemy.phases || [])[phaseIdx];
  const atk = (phase && phase.attacks || [])[atkIdx];
  if (atk) SIM._loadAttack(atk);
});

// ========== SPRITE SHEET MANAGER ==========
function bindSheetManager() {
  const btn = document.getElementById('manageSheetsBtn');
  const overlay = document.getElementById('sheetsOverlay');
  const closeBtn = document.getElementById('sheetsCloseBtn');
  const uploadBtn = document.getElementById('sheetUploadBtn');
  if (!btn || !overlay) return;

  btn.addEventListener('click', () => {
    renderSheetManager();
    overlay.style.display = 'flex';
  });
  closeBtn.addEventListener('click', () => { overlay.style.display = 'none'; });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
  uploadBtn.addEventListener('click', uploadSheet);
}

async function uploadSheet() {
  const fileInput = document.getElementById('sheetUploadInput');
  const nameInput = document.getElementById('sheetUploadName');
  const overwriteCb = document.getElementById('sheetUploadOverwrite');
  const status = document.getElementById('sheetUploadStatus');
  status.textContent = '';
  status.style.color = '#aaa';

  const file = fileInput.files && fileInput.files[0];
  if (!file) { status.textContent = 'Pick a PNG first.'; status.style.color = '#f88'; return; }

  const name = (nameInput.value || '').trim();
  const fd = new FormData();
  fd.append('file', file);
  if (name) fd.append('name', name);
  fd.append('overwrite', overwriteCb.checked ? 'true' : 'false');

  status.textContent = 'Uploading...'; status.style.color = '#ff0';
  try {
    const headers = {};
    if (editorSessionToken) headers['Authorization'] = editorSessionToken;
    const res = await fetch(`/gamedata/sprites`, { method: 'POST', headers, body: fd });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body && (body.reason || body.message)) || res.statusText);
    status.textContent = `Uploaded ${body.name} (${body.sizeBytes} bytes).`;
    status.style.color = '#8f8';
    fileInput.value = ''; nameInput.value = '';
    // Refresh manifest, sheet selects, and preloaded Image() cache.
    await loadSpriteSheets();
    populateSheetSelect();
    await reloadOneSheet(body.name);
    renderSheetManager();
  } catch (e) {
    status.textContent = 'Error: ' + e.message;
    status.style.color = '#f88';
  }
}

async function reloadOneSheet(name) {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { images[name] = img; resolve(); };
    img.onerror = resolve;
    // Cache-bust so the browser fetches the freshly-uploaded bytes.
    img.src = `${BASE}/${name}?t=${Date.now()}`;
  });
}

function renderSheetManager() {
  const list = document.getElementById('sheetsList');
  if (!list) return;
  list.innerHTML = '';
  if (!SPRITE_SHEET_META || SPRITE_SHEET_META.length === 0) {
    list.innerHTML = '<div style="color:#888;padding:20px;text-align:center">No sheets yet — upload one above.</div>';
    return;
  }
  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px';
  for (const meta of SPRITE_SHEET_META) {
    const card = document.createElement('div');
    card.style.cssText = 'background:#181420;border:1px solid #2a2030;border-radius:4px;padding:6px;font-size:11px;color:#bbb;display:flex;flex-direction:column;gap:4px;align-items:center';
    const thumb = document.createElement('img');
    thumb.src = `${BASE}/${meta.name}?t=${meta.modifiedAt || ''}`;
    thumb.style.cssText = 'max-width:160px;max-height:120px;background:#0a080c;image-rendering:pixelated;border:1px solid #2a2030';
    thumb.loading = 'lazy';
    const nameRow = document.createElement('div');
    nameRow.style.cssText = 'word-break:break-all;text-align:center;color:#c8a86e;font-size:10px';
    nameRow.textContent = meta.name;
    const dimRow = document.createElement('div');
    dimRow.style.cssText = 'color:#666;font-size:10px';
    dimRow.textContent = `${meta.width}x${meta.height}px · ${(meta.sizeBytes/1024).toFixed(1)} KB`;
    const delBtn = document.createElement('button');
    delBtn.className = 'btn-delete';
    delBtn.textContent = 'Delete';
    delBtn.style.cssText = 'font-size:10px;padding:2px 8px';
    delBtn.addEventListener('click', () => deleteSheet(meta.name));
    card.append(thumb, nameRow, dimRow, delBtn);
    grid.appendChild(card);
  }
  list.appendChild(grid);
}

async function deleteSheet(name) {
  if (!confirm(`Archive sprite sheet "${name}"?\n\nThe file is moved to .archive/ on the server, not hard-deleted.`)) return;
  try {
    const res = await fetch(`/gamedata/sprites/${encodeURIComponent(name)}`, {
      method: 'DELETE', headers: authHeaders()
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body && (body.reason || body.message)) || res.statusText);
    await loadSpriteSheets();
    populateSheetSelect();
    delete images[name];
    renderSheetManager();
  } catch (e) {
    alert('Failed to delete: ' + e.message);
  }
}

// ========== PUBLISH ==========
function bindPublishButton() {
  const btn = document.getElementById('publishBtn');
  if (!btn) return;
  btn.addEventListener('click', publishLive);
}

async function publishLive() {
  // Refuse to publish while there are unsaved edits — saves are local until
  // they hit the server, so publishing without saving would push stale data.
  const dirty = [dirtyTiles, dirtyTerrains, dirtyItems, dirtyProjGroups, dirtyMaps,
    dirtyEnemies, dirtyLootGroups, dirtyLootTables, dirtyAnimations, dirtyClassMasks,
    dirtyPortals, dirtySetPieces, dirtyRealmEvents].some(Boolean);
  if (dirty) {
    if (!confirm('You have unsaved edits. Publish only pushes saved data — continue anyway?')) return;
  }
  if (!confirm('Publish saved data to the live game servers?\n\n'
    + 'This reloads in-memory game data on the data service AND every game\n'
    + 'server. Players in-game may briefly experience inconsistent state.')) return;

  const status = document.getElementById('saveStatus');
  status.textContent = 'Publishing...'; status.style.color = '#ff0';
  try {
    const res = await fetch(`/gamedata/publish`, { method: 'POST', headers: authHeaders() });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body && (body.reason || body.message)) || res.statusText);
    const msg = body && body.servers
      ? `Published. Reloaded: ${body.servers.map(s => s.name + (s.ok ? '' : ' (FAIL)')).join(', ')}`
      : 'Published.';
    status.textContent = msg; status.style.color = '#8f8';
  } catch (e) {
    status.textContent = 'Publish failed: ' + e.message;
    status.style.color = '#f88';
  }
}

init();
