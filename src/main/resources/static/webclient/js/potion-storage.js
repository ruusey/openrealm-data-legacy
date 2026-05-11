// potion-storage.js
//
// Webclient UI for the persistent Potion Storage container (32 slots,
// stackables + gems only). Mirrors forge.js conventions:
//
//   - Server -> OPEN_POTION_STORAGE  -> openPotionStorageModal(items)
//   - Server -> POTION_STORAGE_UPDATE -> refreshPotionStorage(items)
//   - Drop inventory item onto a storage cell -> tryPotionStorageDrop(srcSlotIdx)
//
// Whitelist enforcement is server-authoritative; the client simply sends
// the move and waits for the authoritative refresh. Rejected moves are
// silently no-ops on the server.

const STORAGE_SIZE = 32;
const COLS_PER_SIDE = 4;
const ROWS_PER_SIDE = 4;

let _root = null;
let _backdrop = null;
let _grid = null;
let _isOpen = false;
let _items = new Array(STORAGE_SIZE).fill(null);
let _network = null;
let _game = null;
let _itemSpriteResolver = null;
let _dragSrcStorageIdx = -1;

/** Initialize the UI module. Wires the network reference + game state +
 *  sprite-url resolver so we don't need to reach into globals at call
 *  sites. Idempotent. */
export function initPotionStorageUI({ network, game, getItemSpriteUrl }) {
    _network = network;
    _game = game;
    _itemSpriteResolver = getItemSpriteUrl;
    if (_root) return; // already constructed

    _ensureStyles();
    _buildModal();
}

/** Open the modal, populating the 32 slots from the server's snapshot.
 *  Adds `body.potion-storage-open` so the HUD/inventory CSS can lift
 *  itself above the modal backdrop, mirroring the forge's behavior. */
export function openPotionStorageModal(items) {
    if (!_root) return;
    refreshPotionStorage(items);
    _root.hidden = false;
    _isOpen = true;
    document.body.classList.add('potion-storage-open');
}

export function closePotionStorageModal() {
    if (!_root) return;
    _root.hidden = true;
    _isOpen = false;
    _dragSrcStorageIdx = -1;
    document.body.classList.remove('potion-storage-open');
}

export function isPotionStorageOpen() { return _isOpen; }

/** Authoritative refresh from POTION_STORAGE_UPDATE. */
export function refreshPotionStorage(items) {
    _items = new Array(STORAGE_SIZE).fill(null);
    if (Array.isArray(items)) {
        for (let i = 0; i < STORAGE_SIZE && i < items.length; i++) {
            const it = items[i];
            // Empty slots arrive as `new NetGameItem()` with default fields:
            // itemId=0, uid="", name="". We CANNOT key off itemId because
            // Potion of Defense is legitimately itemId 0 — keying on uid
            // (empty string for empties, randomly generated for real items)
            // is the correct discriminator.
            _items[i] = (it && it.uid) ? it : null;
        }
    }
    _renderGrid();
}

/** Called from main.js's drag-end handler when an inventory item is
 *  dropped onto a potion-storage cell. Returns true if the drop was
 *  consumed (cell hit-test matched and a move packet was sent). */
export function tryPotionStorageDrop(srcSlotIdx, clientX, clientY) {
    if (!_isOpen || !_grid) return false;
    const target = _hitTestStorageCell(clientX, clientY);
    if (target < 0) return false;
    if (_network && _game && _game.playerId != null) {
        // SIDE_INV = 0, SIDE_STORAGE = 1 (matches PotionStorageMovePacket).
        _network.sendPotionStorageMove(_game.playerId, 0, srcSlotIdx, 1, target);
    }
    return true;
}

// ---- internals ----

function _buildModal() {
    _root = document.createElement('div');
    _root.id = 'potion-storage-modal';
    _root.className = 'modal-overlay';
    _root.hidden = true;
    _root.innerHTML = `
        <div id="potion-storage-backdrop" class="modal-backdrop"></div>
        <div id="potion-storage-panel" class="ps-panel" data-panel-id="panel.hud.chat.text_area">
            <div class="ps-header">
                <span class="ps-title">Potion Storage</span>
                <span class="ps-hint">Stackable items &amp; gems only</span>
                <button class="ps-close" type="button" aria-label="Close">×</button>
            </div>
            <div class="ps-body">
                <div class="ps-grid" id="potion-storage-grid-left"  data-panel-id="panel.hud.inv_only.grid" data-side="left"></div>
                <div class="ps-grid" id="potion-storage-grid-right" data-panel-id="panel.hud.inv_only.grid" data-side="right"></div>
            </div>
            <div class="ps-footer">
                <span>Drop a stackable item or gem onto a slot to store it. Drag back to your inventory to retrieve it.</span>
            </div>
        </div>
    `;
    document.body.appendChild(_root);

    _backdrop = _root.querySelector('#potion-storage-backdrop');
    _grid = {
        left:  _root.querySelector('#potion-storage-grid-left'),
        right: _root.querySelector('#potion-storage-grid-right'),
    };
    _backdrop.addEventListener('click', closePotionStorageModal);
    _root.querySelector('.ps-close').addEventListener('click', closePotionStorageModal);

    // Build 32 cells (16 left, 16 right), each as a drop target accepting
    // both inventory drags (handled in main.js endDrag) and intra-storage
    // drags initiated below.
    for (let i = 0; i < STORAGE_SIZE; i++) {
        const side = i < 16 ? 'left' : 'right';
        const local = i % 16;
        const cell = document.createElement('div');
        cell.className = 'ps-cell';
        cell.dataset.psIdx = String(i);
        cell.dataset.local = String(local);
        // Storage-side drag: starts ONLY when the user presses on a
        // non-empty cell with no active drag elsewhere. We guard against
        // main.js's inventory drag being in flight (window.__invDragActive)
        // so a mid-drag mouseover that lands on a storage cell can't
        // accidentally pick up a stored item. Without this guard, dropping
        // an inventory item into the modal could "snag" a stored item
        // because the press-time mousedown latched on the storage cell.
        cell.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            if (!_items[i]) return;
            if (window.__invDragActive) return;
            _dragSrcStorageIdx = i;
            e.preventDefault();
        });
        _grid[side].appendChild(cell);
    }

    // Window-level mouseup catches storage→inventory drops anywhere.
    window.addEventListener('mouseup', (e) => {
        if (_dragSrcStorageIdx < 0) return;
        const src = _dragSrcStorageIdx;
        _dragSrcStorageIdx = -1;
        if (!_isOpen) return;
        const targetStorage = _hitTestStorageCell(e.clientX, e.clientY);
        if (targetStorage >= 0 && targetStorage !== src) {
            _network.sendPotionStorageMove(_game.playerId, 1, src, 1, targetStorage);
            return;
        }
        // Try the inventory drop area.
        const invIdx = _hitTestInventory(e.clientX, e.clientY);
        if (invIdx >= 0) {
            _network.sendPotionStorageMove(_game.playerId, 1, src, 0, invIdx);
        }
    });
}

function _renderGrid() {
    if (!_grid) return;
    // Defensive: prune any DOM children past the expected 16 per grid.
    // _buildModal appends exactly 16 to each, but if init runs in an odd
    // order (HMR reload, double-import) we don't want stray cells leaking
    // past the modal as a phantom row.
    for (const side of ['left', 'right']) {
        const g = _grid[side];
        if (!g) continue;
        while (g.children.length > 16) g.removeChild(g.lastChild);
    }
    for (let i = 0; i < STORAGE_SIZE; i++) {
        const side = i < 16 ? 'left' : 'right';
        const cell = _grid[side].children[i % 16];
        if (!cell) continue;
        cell.innerHTML = '';
        // Detach any prior tooltip listeners (cells get re-rendered each
        // refresh; without this, stale closures keep firing for items
        // that have moved or been removed from the cell).
        if (cell._psTooltipDetach) { cell._psTooltipDetach(); cell._psTooltipDetach = null; }
        const it = _items[i];
        if (!it) continue;
        // Sprite resolver expects the full NetGameItem-shaped object (it
        // looks up itemId in game.itemData internally + composes
        // enchantment pixels). Passing just an int silently returns null
        // and the cell ends up blank — including for single-stack items,
        // since the badge branch below also short-circuits at stack=1.
        const url = _itemSpriteResolver ? _itemSpriteResolver(it) : null;
        if (url) {
            const img = document.createElement('img');
            img.src = url;
            img.draggable = false;
            cell.appendChild(img);
        }
        const stack = it.stackCount || 1;
        if (it.stackable && stack > 1) {
            const badge = document.createElement('span');
            badge.className = 'ps-stack';
            badge.textContent = '×' + stack;
            cell.appendChild(badge);
        }
        // Hover tooltip — reuse the inventory tooltip so storage items
        // get the same name/stat/enchantment readout as backpack items.
        // Capture `it` in the closure so the tooltip points at the right
        // payload even if _items[] is reassigned after this loop runs.
        const tooltipItem = it;
        const onEnter = (ev) => { try { window.showItemTooltip && window.showItemTooltip(tooltipItem, ev); } catch (_) {} };
        const onMove  = (ev) => { try { window.positionItemTooltip && window.positionItemTooltip(ev); } catch (_) {} };
        const onLeave = ()    => { try { window.hideItemTooltip && window.hideItemTooltip(); } catch (_) {} };
        cell.addEventListener('mouseenter', onEnter);
        cell.addEventListener('mousemove',  onMove);
        cell.addEventListener('mouseleave', onLeave);
        cell._psTooltipDetach = () => {
            cell.removeEventListener('mouseenter', onEnter);
            cell.removeEventListener('mousemove',  onMove);
            cell.removeEventListener('mouseleave', onLeave);
        };
    }
}

function _hitTestStorageCell(clientX, clientY) {
    if (!_grid) return -1;
    const cells = [..._grid.left.children, ..._grid.right.children];
    for (let i = 0; i < cells.length; i++) {
        const r = cells[i].getBoundingClientRect();
        if (clientX >= r.left && clientX < r.right && clientY >= r.top && clientY < r.bottom) {
            return Number(cells[i].dataset.psIdx);
        }
    }
    return -1;
}

/** Walk the existing inventory cells (slots 0-19) to find which one the
 *  cursor is over. Slots 20-27 are ground loot — we ignore those because
 *  potion storage shouldn't shortcut into the ground-loot bag. */
function _hitTestInventory(clientX, clientY) {
    // Inventory + equipment slots are .inv-slot with data-slot-idx (slots 0-19);
    // 20-27 are ground loot which we exclude — potion storage shouldn't shortcut
    // items into the dropped-loot bag.
    const slots = document.querySelectorAll('.inv-slot');
    for (const el of slots) {
        const idx = Number(el.dataset.slotIdx);
        if (!(idx >= 0 && idx <= 19)) continue;
        const r = el.getBoundingClientRect();
        if (clientX >= r.left && clientX < r.right && clientY >= r.top && clientY < r.bottom) {
            return idx;
        }
    }
    return -1;
}

function _ensureStyles() {
    // Always REPLACE any existing #ps-style element with the current
    // ruleset. The previous early-return-if-exists meant stale CSS from
    // a prior session (HMR reload, dual init) would persist in the DOM
    // even after a hard refresh re-loaded this JS, which is what the
    // user kept hitting when fixes didn't visually land.
    const existing = document.getElementById('ps-style');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    const style = document.createElement('style');
    style.id = 'ps-style';
    // Atlas math (sheet 1492x528 -> 2x = 2984x1056):
    //   panel.hud.chat.text_area    src (864, 73)  242x109 -> bg-pos -1728 -146
    //   panel.hud.inv_only.grid     src (452,127)  111x112 -> bg-pos  -904 -254
    //     cells: 4 cols x 4 rows, cellW=27 cellH=27 spacing=1
    //     => rendered cell is 54x54, gap 2, 4 cells = 4*54 + 3*2 = 222x222
    // The text_area chrome stretches in CSS so the dialog can host both
    // 4x4 grids comfortably (text_area is narrower than 2 grids side-by-side
    // at native scale).
    style.textContent = `
        /* z-index 10001 sits ABOVE the atlas-mounted HUD panels
           (ui-widgets._mountPanel sets them at z-index: 9999). Without
           this lift, the bottom hotbar, equip-stats column, and other
           atlas panels rendered ON TOP of the modal backdrop, appearing
           as "extra grids" hovering around the modal. */
        #potion-storage-modal { position: fixed; inset: 0; z-index: 10001;
            display: flex; align-items: center; justify-content: center; }
        #potion-storage-modal[hidden] { display: none; }
        /* Backdrop fully covers + dims the atlas panels behind. pointer-events
           none lets clicks on inventory cells (right-click quick-store,
           drag-into-storage) pass through to the atlas-mounted slots
           since they sit BELOW the backdrop in the stacking context now. */
        #potion-storage-backdrop { position: absolute; inset: 0;
            background: rgba(0,0,0,.85); pointer-events: none; }

        /* Parent panel uses panel.hud.chat.text_area atlas chrome.
           overflow: hidden so any child that miscomputes its size cannot
           leak outside the modal box and look like a stray third panel. */
        .ps-panel[data-panel-id="panel.hud.chat.text_area"] {
            position: relative;
            width: 520px; height: 320px;
            background-image: url('/game-data/Open_Realm_User_Interface_V1.png');
            background-position: -1728px -146px;
            background-size: 2984px 1056px;
            background-repeat: no-repeat;
            image-rendering: pixelated;
            color: #e8d8b8;
            font-family: monospace;
            box-shadow: 0 6px 24px rgba(0,0,0,0.6);
            overflow: hidden;
        }
        .ps-header {
            position: absolute; left: 0; top: 0; right: 0;
            display: flex; align-items: center; gap: 12px;
            padding: 10px 14px; box-sizing: border-box;
            color: #e8d8b8;
        }
        .ps-title { font-weight: 700; letter-spacing: 2px; color: #ffd86b; font-size: 13px; }
        .ps-hint  { color: #b8a89a; font-size: 11px; flex: 1; }
        .ps-close { background: none; border: none; color: #c8a86e;
            font-size: 18px; cursor: pointer; line-height: 1; padding: 0 6px; }
        .ps-close:hover { color: #ffd86b; }

        /* Body holds two grids side by side. align-items: flex-start so any
           grid overflow drops downward (where .ps-panel's overflow:hidden
           clips it) instead of being split top+bottom by center alignment. */
        .ps-body {
            position: absolute; left: 24px; right: 24px; top: 44px; bottom: 32px;
            display: flex; gap: 24px; justify-content: center; align-items: flex-start;
        }

        /* Each grid uses panel.hud.inv_only.grid atlas chrome — sized to fit
           a 4x4 layout of 54px cells with 2px gap. grid-template-rows lock
           the grid to EXACTLY 4 rows (was grid-auto-rows, which would create
           a 5th implicit row if any cell overflowed its track and pushed
           the layout). overflow: hidden on the grid itself catches anything
           the row-lock can't (e.g. browsers that handle box-sizing oddly). */
        .ps-grid[data-panel-id="panel.hud.inv_only.grid"] {
            width: 222px; height: 222px;
            background-image: url('/game-data/Open_Realm_User_Interface_V1.png');
            background-position: -904px -254px;
            background-size: 2984px 1056px;
            background-repeat: no-repeat;
            image-rendering: pixelated;
            display: grid;
            grid-template-columns: repeat(4, 54px);
            grid-template-rows: repeat(4, 54px);
            gap: 2px;
            padding: 0;
            box-sizing: border-box;
            overflow: hidden;
        }

        /* Cells are transparent so the grid chrome shows through; only the
           item icon + stack badge are painted in each non-empty cell.
           box-sizing: border-box keeps the 1px hover border INSIDE the
           54x54 box — without it, content-box adds 2px to each cell so a
           4-row grid wants 230px height, overflowing the 222px container
           and rendering a phantom 5th row below the modal. */
        .ps-cell {
            width: 54px; height: 54px;
            box-sizing: border-box;
            position: relative;
            cursor: grab; user-select: none;
            background: transparent;
            border: 1px solid transparent;
        }
        .ps-cell:hover { border-color: #ffd86b; }
        .ps-cell img {
            width: 44px; height: 44px;
            image-rendering: pixelated;
            position: absolute; top: 5px; left: 5px;
            pointer-events: none;
        }
        .ps-stack {
            position: absolute; right: 3px; bottom: 1px;
            color: #ffd86b; font-size: 12px; font-weight: 700;
            text-shadow: 1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000;
            pointer-events: none;
        }
        .ps-footer {
            position: absolute; left: 0; right: 0; bottom: 0;
            padding: 6px 14px; color: #8a849a; font-size: 11px;
            text-align: center;
        }
    `;
    document.head.appendChild(style);
}
