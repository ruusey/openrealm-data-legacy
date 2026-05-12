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
// Set on mousemove while a storage-cell mousedown is held — lets the click
// handler distinguish a click (no movement) from the end of a drag.
let _dragMovedFromCell = false;
let _dragStartX = 0, _dragStartY = 0;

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
    // 1:1 port of native PotionStorageWindow layout:
    //   dialog 488x276 (max of native content needs vs chrome at displayScale=2)
    //   grids 222x224 positioned at y=28 (headerH), centered horizontally
    //   12px gap between grids, 16px L/R margin
    //   no wrapping body/header/footer divs — every child is absolutely
    //   positioned, so nothing can flex-overflow into a phantom row.
    _root.innerHTML = `
        <div id="potion-storage-backdrop"></div>
        <div id="potion-storage-panel" class="ps-panel" data-panel-id="panel.hud.chat.text_area">
            <span class="ps-title">POTION STORAGE</span>
            <button class="ps-close" type="button" aria-label="Close">×</button>
            <div class="ps-grid" id="potion-storage-grid-left"  data-panel-id="panel.hud.inv_only.grid" data-side="left"></div>
            <div class="ps-grid" id="potion-storage-grid-right" data-panel-id="panel.hud.inv_only.grid" data-side="right"></div>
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

    // Build 32 cells (16 left, 16 right). Each cell is absolutely positioned
    // inside its grid via top/left computed from its 4x4 local index, so the
    // grid container can't ever flow into a 5th implicit row.
    //   cell pitch: 54 (cell) + 2 (gap) = 56 px on both axes
    for (let i = 0; i < STORAGE_SIZE; i++) {
        const side = i < 16 ? 'left' : 'right';
        const local = i % 16;
        const col = local % 4;
        const row = (local / 4) | 0;
        const cell = document.createElement('div');
        cell.className = 'ps-cell';
        cell.style.left = (col * 56) + 'px';
        cell.style.top  = (row * 56) + 'px';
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
            _dragMovedFromCell = false;
            _dragStartX = e.clientX; _dragStartY = e.clientY;
            // Intentionally NO e.preventDefault() — preventDefault on
            // mousedown can suppress the subsequent click event chain, and
            // we rely on click to trigger the storage→inventory shortcut.
        });
        // Left-click on a non-empty storage cell sends the stack to the
        // first empty inventory slot (no drag required). Skipped if the
        // mousedown turned into an actual drag (movement detected in
        // window mousemove below) so drag-and-drop still works.
        cell.addEventListener('click', (e) => {
            if (e.button !== 0) return;
            if (_dragMovedFromCell) return;
            if (!_items[i]) return;
            const invIdx = _firstEmptyInvSlot();
            if (invIdx >= 0 && _network && _game && _game.playerId != null) {
                _network.sendPotionStorageMove(_game.playerId, 1, i, 0, invIdx);
            }
        });
        // Right-click — same as left-click. Symmetric with the inventory's
        // right-click-to-storage shortcut so the user can move stacks in
        // both directions with whichever mouse button is closer to hand.
        cell.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!_items[i]) return;
            const invIdx = _firstEmptyInvSlot();
            if (invIdx >= 0 && _network && _game && _game.playerId != null) {
                _network.sendPotionStorageMove(_game.playerId, 1, i, 0, invIdx);
            }
        });
        _grid[side].appendChild(cell);
    }

    // Track pointer movement after a storage-cell press so the click handler
    // can distinguish a stationary click (transfer to first-empty-inv) from
    // a drag (drop on target cell).
    window.addEventListener('mousemove', (e) => {
        if (_dragSrcStorageIdx < 0 || _dragMovedFromCell) return;
        const dx = e.clientX - _dragStartX;
        const dy = e.clientY - _dragStartY;
        if (dx * dx + dy * dy > 16) _dragMovedFromCell = true;
    });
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

/** First empty inventory backpack slot (5..20), or -1 if all full. Skips the
 *  equipment slots (0..4) since potion storage items aren't equippable. */
function _firstEmptyInvSlot() {
    if (!_game || !_game.inventory) return -1;
    for (let i = 5; i <= 20; i++) {
        const it = _game.inventory[i];
        if (!it || it.itemId < 0 || !it.uid) return i;
    }
    return -1;
}

/** First empty potion-storage slot, or -1 if storage is full. */
export function firstEmptyStorageSlot() {
    for (let i = 0; i < STORAGE_SIZE; i++) {
        if (!_items[i]) return i;
    }
    return -1;
}

/** Send an inventory slot's contents to the first empty storage cell.
 *  Server-side whitelist will reject non-stackable, non-gem items. Returns
 *  true if a packet was sent (a target slot was found and we had network
 *  state available). */
export function sendInvToStorage(invSlotIdx) {
    if (!_isOpen) return false;
    const dstStorage = firstEmptyStorageSlot();
    if (dstStorage < 0) return false;
    if (!_network || !_game || _game.playerId == null) return false;
    _network.sendPotionStorageMove(_game.playerId, 0, invSlotIdx, 1, dstStorage);
    return true;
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
        /* 1:1 port of native PotionStorageWindow. Every child of .ps-panel
           is absolutely positioned with hand-computed offsets so NOTHING
           can overflow into a phantom row/column.

           Atlas math at displayScale=2:
             chrome panel.hud.chat.text_area  src(864,73) 242x109 -> bg-pos -1728 -146
             grid   panel.hud.inv_only.grid   src(452,127) 111x112 -> bg-pos  -904 -254
               cells: 4x4 of 54x54 with 2px gap (cellW=27 cellH=27 spacing=1 at 2x)

           Native sizing (from PotionStorageWindow.computeLayout):
             grid w/h     = 111*2 / 112*2 = 222 / 224
             contentW     = 222*2 + 12 (gap) + 32 (16 l+r margin) = 488
             contentH     = 28 (header) + 224 (grid) + 24 (bottom)= 276
             dialog       = max(content, chrome) = 488 x 276 */

        /* z-index 10001 above atlas HUD panels at 9999 so the modal panel
           sits on top visually. The container itself is pointer-events:
           none so its viewport-filling box doesn't swallow clicks
           destined for the inventory / HUD beneath — only the actual
           .ps-panel inside re-enables events (rule below). Without this,
           the surrounding fullscreen container intercepted right-click
           and drag-start on inventory slots even though it was visually
           invisible. */
        #potion-storage-modal { position: fixed; inset: 0; z-index: 10001;
            display: flex; align-items: center; justify-content: center;
            pointer-events: none; }
        #potion-storage-modal[hidden] { display: none; }
        /* Re-enable events on the actual panel so its title, close button,
           and grid cells stay clickable. Children inherit auto from here. */
        #potion-storage-panel { pointer-events: auto; }
        /* No dim at all. The modal panel floats over the game; everything
           around it stays fully visible and fully clickable so the user
           can drag back and forth between inventory and storage without
           any focus-trap. pointer-events: none means the backdrop neither
           dims pixels nor intercepts clicks — it's effectively absent.
           Kept as a positioned element so the JS close-on-click handler
           still has something to listen to (no-op while pointer-events
           is none, but here as a structural placeholder). */
        #potion-storage-backdrop { position: absolute; inset: 0;
            background: transparent; pointer-events: none; }

        /* Stretching the text_area slice to fill the 488x276 panel.
           Source slice is 242x109 at displayScale=2 = 484x218 natural —
           BUT the dialog needs to be 488x276 to host both grids comfortably.
           Native handles this with batch.draw(region, x, y, dialogW, dialogH)
           which stretches the texture. In CSS the equivalent is bg-size
           scaled so the SLICE (not the whole sheet at natural 2x) fills
           the element. Math:
             scale_x = 488 / 242 = 2.0165
             scale_y = 276 / 109 = 2.532
             bg-size = sheet_w * scale_x, sheet_h * scale_y = 3009 x 1337
             bg-pos  = -src_x * scale_x, -src_y * scale_y = -1742 x -185

           Without this, the leftover 4 px horizontal + 58 px vertical of
           the element showed sheet pixels ADJACENT to the text_area
           annotation — which is what was "poking up inside the modal." */
        .ps-panel[data-panel-id="panel.hud.chat.text_area"] {
            position: relative;
            width: 488px; height: 276px;
            background-image: url('/game-data/Open_Realm_User_Interface_V1.png');
            background-position: -1742px -185px;
            background-size: 3009px 1337px;
            background-repeat: no-repeat;
            image-rendering: pixelated;
            color: #e8d8b8;
            font-family: monospace;
            box-shadow: 0 6px 24px rgba(0,0,0,0.6);
            overflow: hidden;
        }

        /* Title text overlaid on chrome at top-left of the 28px header band. */
        .ps-panel .ps-title {
            position: absolute; left: 14px; top: 8px;
            font-weight: 700; letter-spacing: 2px;
            color: #ffd86b; font-size: 12px;
        }

        /* Close button at top-right of the header band. */
        .ps-panel .ps-close {
            position: absolute; right: 8px; top: 4px;
            background: none; border: none; color: #c8a86e;
            font-size: 18px; cursor: pointer; line-height: 1; padding: 0 6px;
            width: auto;
        }
        .ps-panel .ps-close:hover { color: #ffd86b; }

        /* Two grids absolutely positioned. dialog is 488 wide, grids are
           222 each, 12px gap. (488 - 222*2 - 12) / 2 = 16 left/right margin.
           Top: y=28 (header). */
        .ps-panel .ps-grid[data-panel-id="panel.hud.inv_only.grid"] {
            position: absolute; top: 28px;
            width: 222px; height: 224px;
            background-image: url('/game-data/Open_Realm_User_Interface_V1.png');
            background-position: -904px -254px;
            background-size: 2984px 1056px;
            background-repeat: no-repeat;
            image-rendering: pixelated;
            overflow: hidden;
        }
        .ps-panel #potion-storage-grid-left  { left: 16px; }
        .ps-panel #potion-storage-grid-right { left: 250px; } /* 16 + 222 + 12 = 250 */

        /* Cells positioned absolutely INSIDE each grid via JS-computed
           top/left coords (set in _buildModal). No CSS grid/flex layout
           on the grid container so cells can't reflow into extra rows. */
        .ps-panel .ps-cell {
            position: absolute;
            width: 54px; height: 54px;
            box-sizing: border-box;
            cursor: grab; user-select: none;
            background: transparent;
            border: 1px solid transparent;
        }
        .ps-panel .ps-cell:hover { border-color: #ffd86b; }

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
