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

/** Open the modal, populating the 32 slots from the server's snapshot. */
export function openPotionStorageModal(items) {
    if (!_root) return;
    refreshPotionStorage(items);
    _root.hidden = false;
    _isOpen = true;
}

export function closePotionStorageModal() {
    if (!_root) return;
    _root.hidden = true;
    _isOpen = false;
    _dragSrcStorageIdx = -1;
}

export function isPotionStorageOpen() { return _isOpen; }

/** Authoritative refresh from POTION_STORAGE_UPDATE. */
export function refreshPotionStorage(items) {
    _items = new Array(STORAGE_SIZE).fill(null);
    if (Array.isArray(items)) {
        for (let i = 0; i < STORAGE_SIZE && i < items.length; i++) {
            const it = items[i];
            // NetGameItem with itemId == 0 represents an empty slot.
            _items[i] = (it && it.itemId) ? it : null;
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
        // Storage→inventory / storage→storage drags
        cell.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            if (!_items[i]) return;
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
    for (let i = 0; i < STORAGE_SIZE; i++) {
        const side = i < 16 ? 'left' : 'right';
        const cell = _grid[side].children[i % 16];
        if (!cell) continue;
        cell.innerHTML = '';
        const it = _items[i];
        if (!it) continue;
        // Sprite resolver lets us reuse the main inventory's image-cache so
        // we don't have to know about itemId -> sheet/row/col mapping here.
        const url = _itemSpriteResolver ? _itemSpriteResolver(it.itemId) : null;
        if (url) {
            const img = document.createElement('img');
            img.src = url;
            img.draggable = false;
            cell.appendChild(img);
        }
        const stack = it.stackCount || 0;
        if (it.stackable && stack > 1) {
            const badge = document.createElement('span');
            badge.className = 'ps-stack';
            badge.textContent = '×' + stack;
            cell.appendChild(badge);
        }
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
    if (document.getElementById('ps-style')) return;
    const style = document.createElement('style');
    style.id = 'ps-style';
    style.textContent = `
        #potion-storage-modal { position: fixed; inset: 0; z-index: 100;
            display: flex; align-items: center; justify-content: center; }
        #potion-storage-modal[hidden] { display: none; }
        #potion-storage-backdrop { position: absolute; inset: 0;
            background: rgba(0,0,0,.65); }
        .ps-panel { position: relative; width: 540px;
            background: #181621; border: 2px solid #2c2738;
            border-radius: 6px; box-shadow: 0 8px 32px rgba(0,0,0,.6);
            color: #d6d3df; font-family: inherit; }
        .ps-header { display: flex; align-items: center; gap: 12px;
            padding: 10px 14px; border-bottom: 1px solid #2c2738;
            background: #14121b; border-radius: 6px 6px 0 0; }
        .ps-title { font-weight: 700; letter-spacing: .04em; }
        .ps-hint  { color: #8a849a; font-size: 12px; flex: 1; }
        .ps-close { background: none; border: none; color: #d6d3df;
            font-size: 22px; cursor: pointer; line-height: 1; padding: 0 6px; }
        .ps-close:hover { color: #fff; }
        .ps-body { display: flex; gap: 32px; justify-content: center;
            padding: 18px; }
        .ps-grid { display: grid; grid-template-columns: repeat(4, 48px);
            grid-auto-rows: 48px; gap: 4px; }
        .ps-cell { width: 48px; height: 48px; background: #2a2433;
            border: 1px solid #3a3247; border-radius: 3px; position: relative;
            cursor: grab; user-select: none; }
        .ps-cell:hover { background: #322a3f; border-color: #6f5fa3; }
        .ps-cell img { width: 40px; height: 40px; image-rendering: pixelated;
            position: absolute; top: 4px; left: 4px; pointer-events: none; }
        .ps-stack { position: absolute; right: 2px; bottom: 0;
            color: #ffd86b; font-size: 12px; font-weight: 700;
            text-shadow: 1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000; }
        .ps-footer { padding: 8px 14px 14px; color: #8a849a; font-size: 12px;
            text-align: center; }
    `;
    document.head.appendChild(style);
}
