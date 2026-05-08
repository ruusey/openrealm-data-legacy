// UI Atlas annotator — sibling to editor.js. Provides a self-contained tab
// for slicing the HUD sprite sheet into named component rects, persisted in
// ui-components.json via the same /gamedata/file/ endpoint everything else
// in the editor uses.
//
// Globals exposed for editor.js to hook into:
//   - uiAtlasData    : the parsed JSON document (live; reused by saveAll)
//   - dirtyUiAtlas   : flag the saveAll loop checks
//   - initUiAtlas()  : one-time setup (called from editor.js init())
//   - uiAtlasOnShow(): called when the tab becomes visible (resize/redraw)

let uiAtlasData = null;
let dirtyUiAtlas = false;

// Local module state
let _uaSheetImg = null;       // HTMLImageElement of the current sheet
let _uaZoom = 2;
let _uaSnap = 28;
let _uaShowLabels = true;
let _uaShowGrids = true;
let _uaSelectedId = null;     // id of the selected component, or null
let _uaSearch = '';
let _uaDrag = null;           // { x0, y0, x1, y1 } in sheet pixels while drawing
let _uaMoving = null;         // { startX, startY, origX, origY } when dragging an existing rect
let _uaResizing = null;       // { handle, startX, startY, orig: {x,y,w,h} }
let _uaInited = false;
// When true, the next mousedown ignores hit-testing and starts a new rect
// even if it lands inside an existing component. Set by the "+ New (drag)"
// button (one-shot) or held continuously while Alt is pressed.
let _uaForceDraw = false;

// Common component-id suggestions for the new-component prompt's datalist.
const _UA_SUGGESTIONS = [
  'slot.inventory', 'slot.equip', 'slot.potion',
  'panel.player', 'panel.inventory.full', 'panel.inventory.minimal',
  'bar.equipment', 'bar.potion.cap.left', 'bar.potion.cap.right',
  'loot.tile'
];

const _UA_DEFAULT = {
  sheet: 'Open_Realm_User_Interface_V1.png',
  displayScale: 2,
  iconScale: 2,
  contentInset: 4,
  components: [],
  layouts: []
};

function _uaMarkDirty() {
  dirtyUiAtlas = true;
  if (typeof markDirty === 'function') markDirty('uiAtlas');  // best-effort; editor's
  // markDirty has a switch but ignores unknown keys gracefully
  if (typeof saveBtn !== 'undefined' && saveBtn) saveBtn.disabled = false;
  _uaUpdateStatus();
}

function _uaUpdateStatus() {
  const el = document.getElementById('uaStatus');
  if (!el) return;
  const n = uiAtlasData ? uiAtlasData.components.length : 0;
  el.textContent = (dirtyUiAtlas ? '● ' : '') + n + ' component' + (n === 1 ? '' : 's');
  el.style.color = dirtyUiAtlas ? '#fa0' : '#888';
}

async function _uaLoadJson() {
  try {
    const res = await fetch('/game-data/ui-components.json', { cache: 'no-store' });
    if (res.ok) {
      uiAtlasData = await res.json();
    } else {
      uiAtlasData = JSON.parse(JSON.stringify(_UA_DEFAULT));
    }
  } catch (e) {
    console.warn('ui-components.json fetch failed, starting blank', e);
    uiAtlasData = JSON.parse(JSON.stringify(_UA_DEFAULT));
  }
  if (!Array.isArray(uiAtlasData.components)) uiAtlasData.components = [];
  if (!Array.isArray(uiAtlasData.layouts)) uiAtlasData.layouts = [];
  if (!uiAtlasData.sheet) uiAtlasData.sheet = _UA_DEFAULT.sheet;
  if (uiAtlasData.displayScale == null) uiAtlasData.displayScale = 2;
  if (uiAtlasData.iconScale == null) uiAtlasData.iconScale = 2;
  if (uiAtlasData.contentInset == null) uiAtlasData.contentInset = 4;
}

function _uaLoadSheet(path) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => { _uaSheetImg = img; resolve(img); };
    img.onerror = (e) => reject(new Error('Failed to load sheet ' + path));
    // /game-data/** falls back to classpath:/ui/ so the bundled UI sheet
    // resolves at /game-data/<filename> (see ExternalDataConfig.java).
    img.src = '/game-data/' + encodeURIComponent(path) + '?t=' + Date.now();
  });
}

function _uaDrawSheet() {
  const can = document.getElementById('uaSheetCanvas');
  if (!can || !_uaSheetImg) return;
  const W = _uaSheetImg.width, H = _uaSheetImg.height;
  can.width = W * _uaZoom;
  can.height = H * _uaZoom;
  can.style.width = (W * _uaZoom) + 'px';
  can.style.height = (H * _uaZoom) + 'px';
  const ctx = can.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, can.width, can.height);
  ctx.drawImage(_uaSheetImg, 0, 0, W * _uaZoom, H * _uaZoom);

  // Size the input + overlay canvases identically.
  const ov = document.getElementById('uaOverlayCanvas');
  const inp = document.getElementById('uaInputCanvas');
  for (const c of [ov, inp]) {
    if (!c) continue;
    c.width = can.width;
    c.height = can.height;
    c.style.width = can.style.width;
    c.style.height = can.style.height;
  }
}

function _uaDrawOverlay() {
  const ov = document.getElementById('uaOverlayCanvas');
  if (!ov || !uiAtlasData) return;
  const ctx = ov.getContext('2d');
  ctx.clearRect(0, 0, ov.width, ov.height);
  ctx.imageSmoothingEnabled = false;

  for (const c of uiAtlasData.components) {
    // Hide components flagged as grids (id ends in .grid OR has cols/rows)
    // when the grid-visibility toggle is off — keeps the view clean while
    // working on panel chrome.
    const isGrid = (c.id && c.id.endsWith('.grid')) || (c.cols && c.rows);
    if (isGrid && !_uaShowGrids) continue;
    const isSel = c.id === _uaSelectedId;
    const x = c.x * _uaZoom, y = c.y * _uaZoom;
    const w = c.w * _uaZoom, h = c.h * _uaZoom;
    ctx.lineWidth = isSel ? 2 : 1;
    ctx.strokeStyle = isSel ? '#ffe066' : '#7cf';
    ctx.fillStyle = isSel ? 'rgba(255,224,102,0.18)' : 'rgba(120,200,255,0.14)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    if (_uaShowLabels) {
      ctx.font = '10px monospace';
      const text = c.id;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(x, Math.max(0, y - 12), tw + 6, 12);
      ctx.fillStyle = isSel ? '#ffe066' : '#7cf';
      ctx.fillText(text, x + 3, Math.max(9, y - 3));
    }
    // Grid sub-cells — when a component declares cols/rows/cellW/cellH,
    // overlay each individual slot rect so the user can verify the math
    // visually. Cells are derived from the component's origin; we don't
    // create per-cell components in the data.
    if (c.cols && c.rows && c.cellW && c.cellH) {
      const sp = c.spacing || 0;
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#ffaa00';
      ctx.fillStyle = 'rgba(255,170,0,0.18)';
      for (let r = 0; r < c.rows; r++) {
        for (let col = 0; col < c.cols; col++) {
          const cx = (c.x + col * (c.cellW + sp)) * _uaZoom;
          const cy = (c.y + r   * (c.cellH + sp)) * _uaZoom;
          const cw = c.cellW * _uaZoom;
          const ch = c.cellH * _uaZoom;
          ctx.fillRect(cx, cy, cw, ch);
          ctx.strokeRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);
        }
      }
    }
    // Resize handles on the selected component
    if (isSel) {
      const hs = 6;
      ctx.fillStyle = '#ffe066';
      const handles = [
        [x, y], [x + w, y], [x, y + h], [x + w, y + h]
      ];
      for (const [hx, hy] of handles) {
        ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
      }
    }
  }

  // Live in-progress drag
  if (_uaDrag) {
    const x = Math.min(_uaDrag.x0, _uaDrag.x1) * _uaZoom;
    const y = Math.min(_uaDrag.y0, _uaDrag.y1) * _uaZoom;
    const w = Math.abs(_uaDrag.x1 - _uaDrag.x0) * _uaZoom;
    const h = Math.abs(_uaDrag.y1 - _uaDrag.y0) * _uaZoom;
    ctx.strokeStyle = '#9f9';
    ctx.fillStyle = 'rgba(150,255,150,0.15)';
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
}

function _uaSnapVal(v) {
  const s = _uaSnap || 1;
  if (s <= 1) return Math.round(v);
  return Math.round(v / s) * s;
}

function _uaCanvasToSheet(e) {
  const inp = document.getElementById('uaInputCanvas');
  const r = inp.getBoundingClientRect();
  const sx = (e.clientX - r.left) / _uaZoom;
  const sy = (e.clientY - r.top) / _uaZoom;
  return { x: sx, y: sy };
}

function _uaHitTest(sx, sy) {
  // Topmost first (last-drawn). Returns { id, handle } or null.
  // handle: 'nw'|'ne'|'sw'|'se'|'body'
  if (!uiAtlasData) return null;
  const handlePx = 6 / _uaZoom;
  const comps = uiAtlasData.components;
  // Check selected first for handles
  const sel = comps.find(c => c.id === _uaSelectedId);
  if (sel) {
    const corners = {
      nw: [sel.x, sel.y],
      ne: [sel.x + sel.w, sel.y],
      sw: [sel.x, sel.y + sel.h],
      se: [sel.x + sel.w, sel.y + sel.h]
    };
    for (const k of Object.keys(corners)) {
      const [hx, hy] = corners[k];
      if (Math.abs(sx - hx) <= handlePx && Math.abs(sy - hy) <= handlePx) {
        return { id: sel.id, handle: k };
      }
    }
  }
  // Then any component body, topmost (iterate reversed for z-order)
  for (let i = comps.length - 1; i >= 0; i--) {
    const c = comps[i];
    if (sx >= c.x && sx <= c.x + c.w && sy >= c.y && sy <= c.y + c.h) {
      return { id: c.id, handle: 'body' };
    }
  }
  return null;
}

function _uaSelect(id) {
  _uaSelectedId = id;
  _uaRenderList();
  _uaRenderDetail();
  _uaDrawOverlay();
}

function _uaRenderList() {
  const list = document.getElementById('uaCompList');
  const cnt = document.getElementById('uaCompCount');
  if (!list || !uiAtlasData) return;
  cnt.textContent = uiAtlasData.components.length;
  const q = _uaSearch.trim().toLowerCase();
  const filtered = uiAtlasData.components.filter(c => !q || c.id.toLowerCase().includes(q));
  list.innerHTML = '';
  for (const c of filtered) {
    const row = document.createElement('div');
    row.style.cssText = 'padding:5px 10px;font-size:11px;cursor:pointer;border-bottom:1px solid #2a2030;font-family:monospace;color:#cdb';
    if (c.id === _uaSelectedId) {
      row.style.background = '#3a2a38';
      row.style.color = '#ffe066';
    }
    row.textContent = `${c.id}  (${c.x},${c.y} ${c.w}×${c.h})`;
    row.addEventListener('click', () => _uaSelect(c.id));
    list.appendChild(row);
  }
}

function _uaRenderDetail() {
  const detail = document.getElementById('uaCompDetail');
  if (!detail) return;
  const c = uiAtlasData?.components.find(x => x.id === _uaSelectedId);
  if (!c) { detail.style.display = 'none'; return; }
  detail.style.display = '';
  document.getElementById('uaDetailId').value = c.id;
  document.getElementById('uaDetailX').value = c.x;
  document.getElementById('uaDetailY').value = c.y;
  document.getElementById('uaDetailW').value = c.w;
  document.getElementById('uaDetailH').value = c.h;
  document.getElementById('uaDetailInset').value = (c.contentInset == null) ? '' : c.contentInset;
}

function _uaApplyDetailEdits() {
  const c = uiAtlasData?.components.find(x => x.id === _uaSelectedId);
  if (!c) return;
  const newId = document.getElementById('uaDetailId').value.trim();
  if (newId && newId !== c.id) {
    if (uiAtlasData.components.some(o => o !== c && o.id === newId)) {
      alert('Component id "' + newId + '" already exists.');
      document.getElementById('uaDetailId').value = c.id;
      return;
    }
    c.id = newId;
    _uaSelectedId = newId;
  }
  c.x = Math.max(0, parseInt(document.getElementById('uaDetailX').value) || 0);
  c.y = Math.max(0, parseInt(document.getElementById('uaDetailY').value) || 0);
  c.w = Math.max(1, parseInt(document.getElementById('uaDetailW').value) || 1);
  c.h = Math.max(1, parseInt(document.getElementById('uaDetailH').value) || 1);
  const insVal = document.getElementById('uaDetailInset').value;
  if (insVal === '' || insVal == null) {
    delete c.contentInset;
  } else {
    c.contentInset = Math.max(0, parseInt(insVal) || 0);
  }
  _uaMarkDirty();
  _uaRenderList();
  _uaDrawOverlay();
}

function _uaPromptId() {
  const used = new Set(uiAtlasData.components.map(c => c.id));
  let proposed = _UA_SUGGESTIONS.find(s => !used.has(s)) || 'component.new';
  // Make unique
  let base = proposed, n = 1;
  while (used.has(proposed)) { proposed = base + '.' + (++n); }
  const id = prompt('Component id:', proposed);
  if (id == null) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  if (used.has(trimmed)) {
    alert('Component id "' + trimmed + '" already exists.');
    return null;
  }
  return trimmed;
}

function _uaBindCanvasEvents() {
  const inp = document.getElementById('uaInputCanvas');
  if (!inp || inp._uaBound) return;
  inp._uaBound = true;

  inp.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const { x, y } = _uaCanvasToSheet(e);
    // Shift- or Alt-drag (or one-shot from "+ New" button) forces draw-new
    // even when clicking inside an existing rect — needed for nested
    // children (e.g. drawing the inventory grid INSIDE panel.hud.main).
    const force = _uaForceDraw || e.shiftKey || e.altKey;
    _uaForceDraw = false; // consume the one-shot flag
    const hit = force ? null : _uaHitTest(x, y);
    if (hit) {
      _uaSelect(hit.id);
      const c = uiAtlasData.components.find(o => o.id === hit.id);
      if (hit.handle === 'body') {
        _uaMoving = { startX: x, startY: y, origX: c.x, origY: c.y };
      } else {
        _uaResizing = { handle: hit.handle, startX: x, startY: y, orig: { x: c.x, y: c.y, w: c.w, h: c.h } };
      }
    } else {
      // Begin new rect
      const sx = _uaSnapVal(x);
      const sy = _uaSnapVal(y);
      _uaDrag = { x0: sx, y0: sy, x1: sx, y1: sy };
      _uaSelect(null);
    }
    _uaDrawOverlay();
  });

  inp.addEventListener('mousemove', (e) => {
    const { x, y } = _uaCanvasToSheet(e);
    if (_uaDrag) {
      _uaDrag.x1 = _uaSnapVal(x);
      _uaDrag.y1 = _uaSnapVal(y);
      _uaDrawOverlay();
    } else if (_uaMoving) {
      const c = uiAtlasData.components.find(o => o.id === _uaSelectedId);
      if (c) {
        const dx = _uaSnapVal(x - _uaMoving.startX);
        const dy = _uaSnapVal(y - _uaMoving.startY);
        c.x = Math.max(0, _uaMoving.origX + dx);
        c.y = Math.max(0, _uaMoving.origY + dy);
        _uaRenderDetail();
        _uaDrawOverlay();
      }
    } else if (_uaResizing) {
      const c = uiAtlasData.components.find(o => o.id === _uaSelectedId);
      if (c) {
        const o = _uaResizing.orig;
        let nx = o.x, ny = o.y, nw = o.w, nh = o.h;
        const sx = _uaSnapVal(x), sy = _uaSnapVal(y);
        if (_uaResizing.handle.includes('w')) { nx = Math.min(o.x + o.w - 1, sx); nw = (o.x + o.w) - nx; }
        if (_uaResizing.handle.includes('e')) { nw = Math.max(1, sx - o.x); }
        if (_uaResizing.handle.includes('n')) { ny = Math.min(o.y + o.h - 1, sy); nh = (o.y + o.h) - ny; }
        if (_uaResizing.handle.includes('s')) { nh = Math.max(1, sy - o.y); }
        c.x = Math.max(0, nx); c.y = Math.max(0, ny);
        c.w = Math.max(1, nw); c.h = Math.max(1, nh);
        _uaRenderDetail();
        _uaDrawOverlay();
      }
    } else {
      // Hover cursor — Shift or Alt held shows crosshair so the user
      // knows the next drag will create a new rect even over existing ones.
      const force = _uaForceDraw || e.shiftKey || e.altKey;
      const hit = force ? null : _uaHitTest(x, y);
      if (hit) {
        if (hit.handle === 'nw' || hit.handle === 'se') inp.style.cursor = 'nwse-resize';
        else if (hit.handle === 'ne' || hit.handle === 'sw') inp.style.cursor = 'nesw-resize';
        else inp.style.cursor = 'move';
      } else {
        inp.style.cursor = 'crosshair';
      }
    }
  });

  inp.addEventListener('mouseup', (e) => {
    if (_uaDrag) {
      const w = Math.abs(_uaDrag.x1 - _uaDrag.x0);
      const h = Math.abs(_uaDrag.y1 - _uaDrag.y0);
      if (w >= 2 && h >= 2) {
        const id = _uaPromptId();
        if (id) {
          const comp = {
            id,
            x: Math.min(_uaDrag.x0, _uaDrag.x1),
            y: Math.min(_uaDrag.y0, _uaDrag.y1),
            w, h
          };
          uiAtlasData.components.push(comp);
          _uaSelectedId = id;
          _uaMarkDirty();
          _uaRenderList();
          _uaRenderDetail();
        }
      }
      _uaDrag = null;
      _uaDrawOverlay();
    }
    if (_uaMoving || _uaResizing) {
      _uaMarkDirty();
      _uaRenderList();
      _uaRenderDetail();
    }
    _uaMoving = null;
    _uaResizing = null;
  });

  inp.addEventListener('mouseleave', () => {
    if (_uaDrag) { _uaDrag = null; _uaDrawOverlay(); }
    _uaMoving = null;
    _uaResizing = null;
  });
}

function _uaBindKeyboard() {
  // Arrow-key nudge while a component is selected and the user is not in a
  // text input field. Bound once.
  if (window._uaKeyBound) return;
  window._uaKeyBound = true;
  window.addEventListener('keydown', (e) => {
    if (typeof activeTab === 'undefined' || activeTab !== 'uiatlas') return;
    if (!_uaSelectedId) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    const c = uiAtlasData.components.find(x => x.id === _uaSelectedId);
    if (!c) return;
    const step = e.shiftKey ? Math.max(1, _uaSnap) : 1;
    let dx = 0, dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      uiAtlasData.components = uiAtlasData.components.filter(x => x.id !== _uaSelectedId);
      _uaSelectedId = null;
      _uaMarkDirty();
      _uaRenderList();
      _uaRenderDetail();
      _uaDrawOverlay();
      e.preventDefault();
      return;
    } else return;
    e.preventDefault();
    c.x = Math.max(0, c.x + dx);
    c.y = Math.max(0, c.y + dy);
    _uaMarkDirty();
    _uaRenderList();
    _uaRenderDetail();
    _uaDrawOverlay();
  });
}

function _uaBindControls() {
  document.getElementById('uaZoom').addEventListener('change', (e) => {
    _uaZoom = Math.max(1, parseInt(e.target.value) || 2);
    _uaDrawSheet();
    _uaDrawOverlay();
  });
  document.getElementById('uaSnap').addEventListener('change', (e) => {
    _uaSnap = Math.max(1, parseInt(e.target.value) || 1);
  });
  document.getElementById('uaShowLabels').addEventListener('change', (e) => {
    _uaShowLabels = !!e.target.checked;
    _uaDrawOverlay();
  });
  const showGridsEl = document.getElementById('uaShowGrids');
  if (showGridsEl) {
    showGridsEl.addEventListener('change', (e) => {
      _uaShowGrids = !!e.target.checked;
      _uaDrawOverlay();
    });
  }
  document.getElementById('uaCompSearch').addEventListener('input', (e) => {
    _uaSearch = e.target.value;
    _uaRenderList();
  });
  document.getElementById('uaReloadBtn').addEventListener('click', async () => {
    const path = document.getElementById('uaSheetPath').value.trim() || _UA_DEFAULT.sheet;
    uiAtlasData.sheet = path;
    try {
      await _uaLoadSheet(path);
      _uaDrawSheet();
      _uaDrawOverlay();
      _uaMarkDirty();
    } catch (e) {
      alert('Failed to load sheet: ' + e.message);
    }
  });
  document.getElementById('uaAddBtn').addEventListener('click', () => {
    _uaForceDraw = true;
    const s = document.getElementById('uaStatus');
    if (s) {
      const prev = s.textContent;
      s.textContent = 'Draw-new armed — your next drag will create a new rect.';
      s.style.color = '#9f9';
      setTimeout(() => { _uaUpdateStatus(); }, 2500);
    }
  });
  document.getElementById('uaDeleteBtn').addEventListener('click', () => {
    if (!_uaSelectedId) return;
    if (!confirm('Delete component "' + _uaSelectedId + '"?')) return;
    uiAtlasData.components = uiAtlasData.components.filter(x => x.id !== _uaSelectedId);
    _uaSelectedId = null;
    _uaMarkDirty();
    _uaRenderList();
    _uaRenderDetail();
    _uaDrawOverlay();
  });
  document.getElementById('uaDuplicateBtn').addEventListener('click', () => {
    const c = uiAtlasData.components.find(x => x.id === _uaSelectedId);
    if (!c) return;
    const id = _uaPromptId();
    if (!id) return;
    uiAtlasData.components.push({ ...c, id, x: c.x + 4, y: c.y + 4 });
    _uaSelectedId = id;
    _uaMarkDirty();
    _uaRenderList();
    _uaRenderDetail();
    _uaDrawOverlay();
  });
  for (const f of ['uaDetailId', 'uaDetailX', 'uaDetailY', 'uaDetailW', 'uaDetailH', 'uaDetailInset']) {
    document.getElementById(f).addEventListener('change', _uaApplyDetailEdits);
  }
  document.getElementById('uaExportBtn').addEventListener('click', () => {
    if (typeof _downloadJson === 'function') {
      _downloadJson('ui-components.json', uiAtlasData, 2);
    } else {
      const blob = new Blob([JSON.stringify(uiAtlasData, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'ui-components.json';
      a.click();
    }
  });
  document.getElementById('uaImportBtn').addEventListener('click', () => {
    document.getElementById('uaImportFile').click();
  });
  document.getElementById('uaImportFile').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = async () => {
      try {
        const obj = JSON.parse(r.result);
        if (!Array.isArray(obj.components)) throw new Error('missing components[]');
        uiAtlasData = obj;
        if (uiAtlasData.sheet) {
          document.getElementById('uaSheetPath').value = uiAtlasData.sheet;
          // Reload the sheet image in case the import points at a different
          // file — also forces canvas resize so the overlay matches.
          try { await _uaLoadSheet(uiAtlasData.sheet); } catch (_) { /* keep current sheet */ }
        }
        _uaSelectedId = null;
        _uaMarkDirty();
        _uaDrawSheet();   // resize canvases
        _uaRenderList();
        _uaRenderDetail();
        _uaDrawOverlay(); // draw all imported rects + grid cells
        const s = document.getElementById('uaStatus');
        if (s) {
          s.textContent = 'Imported ' + uiAtlasData.components.length + ' component(s).';
          s.style.color = '#9f9';
          setTimeout(_uaUpdateStatus, 2500);
        }
      } catch (err) {
        alert('Import failed: ' + err.message);
      }
      e.target.value = '';
    };
    r.readAsText(f);
  });
}

async function initUiAtlas() {
  if (_uaInited) return;
  _uaInited = true;
  await _uaLoadJson();
  document.getElementById('uaSheetPath').value = uiAtlasData.sheet;
  try {
    await _uaLoadSheet(uiAtlasData.sheet);
  } catch (e) {
    console.warn(e);
  }
  _uaBindControls();
  _uaBindCanvasEvents();
  _uaBindKeyboard();
  _uaRenderList();
  _uaRenderDetail();
  _uaUpdateStatus();
}

// Called by switchTab when this tab becomes visible — the canvas needs to
// be re-laid-out because it was hidden (display:none) during init.
function uiAtlasOnShow() {
  if (!_uaSheetImg) return;
  _uaDrawSheet();
  _uaDrawOverlay();
}
