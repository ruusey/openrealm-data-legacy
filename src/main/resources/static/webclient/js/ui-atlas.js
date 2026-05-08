// Runtime UI Atlas — webclient companion to UiAtlas.java. Loads
// ui-components.json once at boot and exposes lookup helpers used by the
// HUD widget layer (see js/ui-widgets.js, coming next step).
//
// This is the *runtime* loader. The annotator/editor at
// /game-data/editor/ui-atlas.js is a different file.

let _model = null;
let _byId = new Map();
let _sheetUrl = null;

const DEFAULT_MODEL = {
    sheet: 'Open_Realm_User_Interface_V1.png',
    displayScale: 2,
    iconScale: 2,
    contentInset: 4,
    components: [],
    layouts: {},
};

/**
 * Fetch the atlas JSON. Idempotent — repeated calls return the same model.
 * Failure is non-fatal: the rest of the HUD continues with shape-renderer
 * fallbacks until the file lands.
 */
export async function loadUiAtlas() {
    if (_model) return _model;
    try {
        const res = await fetch('/game-data/ui-components.json', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        _model = await res.json();
    } catch (e) {
        console.warn('[ui-atlas] load failed, using empty default', e);
        _model = JSON.parse(JSON.stringify(DEFAULT_MODEL));
    }
    if (!Array.isArray(_model.components)) _model.components = [];
    if (_model.displayScale == null) _model.displayScale = 2;
    if (_model.iconScale == null)    _model.iconScale = 2;
    if (_model.contentInset == null) _model.contentInset = 4;
    _byId = new Map(_model.components.filter(c => c.id).map(c => [c.id, c]));
    _sheetUrl = '/game-data/' + encodeURIComponent(_model.sheet);
    console.info('[ui-atlas] loaded', _byId.size, 'components, sheet=', _model.sheet);
    return _model;
}

export function isReady()        { return _model != null; }
export function getModel()       { return _model; }
export function getDisplayScale(){ return _model ? _model.displayScale : 2; }
export function getIconScale()   { return _model ? _model.iconScale    : 2; }
export function getContentInset(){ return _model ? _model.contentInset : 4; }
export function getSheetUrl()    { return _sheetUrl; }

export function componentOf(id) {
    return _byId.get(id) || null;
}

/**
 * Apply a component's atlas region as a CSS background on a DOM element.
 * Uses image-rendering:pixelated and scales by displayScale so the chrome
 * draws at HUD scale without per-element transforms.
 *
 *   <div id="x"></div>
 *   applyComponent(document.getElementById('x'), 'panel.hud.equipment')
 *
 * Sets width/height on the element to the on-screen pixel size. Caller
 * places the element wherever it wants in the layout.
 */
export function applyComponent(el, id) {
    if (!el) return false;
    const c = _byId.get(id);
    if (!c) {
        console.warn('[ui-atlas] applyComponent: unknown id', id);
        return false;
    }
    const s = getDisplayScale();
    el.style.backgroundImage = `url("${_sheetUrl}")`;
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundPosition = `-${c.x * s}px -${c.y * s}px`;
    // The background image is scaled to displayScale × the sheet's natural
    // size so coordinates match. Browsers respect imageRendering:pixelated.
    el.style.backgroundSize = `auto`;  // computed via the size of the background-image; we'll rely on image-rendering scaling
    el.style.imageRendering = 'pixelated';
    el.style.width = (c.w * s) + 'px';
    el.style.height = (c.h * s) + 'px';
    // The browser doesn't natively support "scale just this background"
    // alongside background-position offsets — set background-size to the
    // sheet's full scaled dimensions instead. Caller passes a pre-loaded
    // <img> via setSheetSize() once natural size is known.
    if (_sheetW > 0 && _sheetH > 0) {
        el.style.backgroundSize = (_sheetW * s) + 'px ' + (_sheetH * s) + 'px';
    }
    return true;
}

let _sheetW = 0, _sheetH = 0;
function _measureSheet() {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => { _sheetW = img.naturalWidth; _sheetH = img.naturalHeight; resolve(); };
        img.onerror = () => { resolve(); };
        img.src = _sheetUrl;
    });
}

/**
 * Convenience: load JSON + measure sheet PNG dims so applyComponent's
 * background-size is correct. Call this once on boot before mounting any
 * HUD widgets.
 */
export async function initUiAtlas() {
    await loadUiAtlas();
    await _measureSheet();
}

/**
 * Per-cell rects for a grid component. Returns [{x,y,w,h}, ...] in sheet
 * pixels (left-to-right, top-to-bottom).
 */
export function gridCells(id) {
    const c = _byId.get(id);
    if (!c || c.cols == null || c.rows == null || c.cellW == null || c.cellH == null) return [];
    const sp = c.spacing || 0;
    const out = [];
    for (let r = 0; r < c.rows; r++) {
        for (let col = 0; col < c.cols; col++) {
            out.push({
                x: c.x + col * (c.cellW + sp),
                y: c.y + r   * (c.cellH + sp),
                w: c.cellW,
                h: c.cellH,
            });
        }
    }
    return out;
}

/**
 * Components whose id starts with parentId + ".". Useful for iterating
 * a panel's anchor children (panel.hud.main.player, .equip.0..3, etc.).
 */
export function childrenOf(parentId) {
    if (!_model) return [];
    const prefix = parentId + '.';
    return _model.components.filter(c => c.id && c.id.startsWith(prefix));
}
