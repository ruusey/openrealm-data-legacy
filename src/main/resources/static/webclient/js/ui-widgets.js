// ui-widgets.js — sprite-HUD prototype for the webclient (step 2 of the
// migration). Mounts every chrome panel at its final-target screen
// position, and re-parents the legacy HUD's interactive elements
// (minimap canvas, HP/MP/XP bars, stats panel, chat input, potion slots)
// into them so existing update + event-handler code keeps working.
//
// Layout (final desktop):
//   top-left  : panel.container.large   →  minimap
//   top-right : panel.container.small   →  stats / HP/MP/XP / name / nearby
//   right     : panel.hud.main          →  inventory + equip ring + player
//   below main: panel.hud.inv_ext       →  ground loot (conditional)
//   bot-cent. : panel.hud.equipment     →  4-slot equipment hotbar
//   flank ↑   : panel.hud.potion ×2     →  HP & MP potions + counts
//   bot-left  : panel.container.small   →  chat input + history

import {
    componentOf, gridCells, getDisplayScale, getSheetUrl, isReady,
    initUiAtlas
} from './ui-atlas.js';

let _mounted = false;
let _sheetW = 0, _sheetH = 0;

const _slotEls = new Array(28); // 0..19 inv + 20..27 hotbar mirror (re-uses 0..3 logically; we keep separate refs for safety)
const _hotbarSlotEls = new Array(4);
const _panelEls = {};

export async function mountSpriteHud() {
    if (_mounted) return;
    if (!isReady()) await initUiAtlas();
    if (!isReady()) {
        console.warn('[ui-widgets] atlas not ready, deferring mount');
        return;
    }
    await _ensureSheetSize();

    // Hide the legacy HUD container so its CSS positioning doesn't conflict
    // with the new panels. We re-parent specific children OUT of it before
    // the parent itself goes display:none.
    _reparentLegacyChildren();
    const legacyHud = document.getElementById('hud');
    if (legacyHud) legacyHud.style.display = 'none';

    // Layout (matches the native client + image.png reference):
    //   LEFT  : preview (player + bars) → nearby → chat (top-down)
    //   RIGHT : minimap → main inventory → loot ext (top-down)
    //   BOTTOM-CENTER: hotbar with HP/MP potion ovals
    _mountPanel('preview', 'panel.container.small', { left: 16, top: 16 });
    _mountPanel('nearby',  'panel.container.small', { left: 16, top: 0 });    // resolved: preview.bottom + 8
    _mountPanel('chat',    'panel.container.large', { left: 16, bottom: 16 });
    // Smaller minimap container so panel.hud.main can sit visibly in the
    // UPPER-right rather than getting shoved 260+ px down. The tall
    // panel.container.large was pushing the inventory toward mid-screen.
    _mountPanel('minimap', 'panel.container.small', { right: 16, top: 16 });
    _mountPanel('main',    'panel.hud.main',        { right: 16, top: 0 });   // resolved: minimap.bottom + 8
    _mountPanel('invExt',  'panel.hud.inv_ext',     { right: 16, top: 0, hidden: true });
    _mountPanel('hotbar',  'panel.hud.equipment',   { centerX: 0,  bottom: 16 });
    _mountPanel('hpPot',   'panel.hud.potion',      { bottom: 16 });          // x resolved from hotbar
    _mountPanel('mpPot',   'panel.hud.potion',      { bottom: 16 });

    _bindMainPanelChildren();
    _bindHotbarSlots();
    _bindLootExtSlots();
    _bindPreviewPanelChildren();
    _attachReparentedDom();

    requestAnimationFrame(() => {
        _resolveDependentPositions();
        _logPanelPositions();
    });

    _mounted = true;
    window.addEventListener('resize', () => requestAnimationFrame(_resolveDependentPositions));
    console.info('[ui-widgets] sprite HUD mounted', Object.keys(_panelEls));
}

/** Update inventory icons + potion counts. Called from main.js'
 *  updateInventoryUI(). Cheap. */
export function updateSpriteHud(inventory) {
    if (!_mounted || !inventory) return;
    for (let i = 0; i < _slotEls.length; i++) {
        const el = _slotEls[i];
        if (!el) continue;
        el._currentItem = inventory[i] || null;
        _setSlotIcon(el, inventory[i]);
    }
    for (let i = 0; i < 4; i++) {
        const el = _hotbarSlotEls[i];
        if (el) {
            el._currentItem = inventory[i] || null;
            _setSlotIcon(el, inventory[i]);
        }
    }
}

/**
 * Show/populate the loot extension panel below the main inventory panel.
 * Pass the loot container's items array (length up to 8). Pass null/empty
 * to hide.
 */
export function updateLootExt(items) {
    const el = _panelEls.invExt;
    if (!el) return;
    const has = Array.isArray(items) && items.some(i => i && i.itemId >= 0);
    el.style.display = has ? '' : 'none';
    for (let i = 0; i < 8; i++) {
        const slot = _lootExtSlotEls[i];
        if (!slot) continue;
        const item = has ? (items[i] || null) : null;
        slot._currentItem = item;
        _setSlotIcon(slot, item);
    }
    requestAnimationFrame(_resolveDependentPositions);
}

const _lootExtSlotEls = new Array(8);

// -------------------------------------------------------------------
// Panel mounting
// -------------------------------------------------------------------

function _mountPanel(ref, componentId, anchor) {
    const comp = componentOf(componentId);
    if (!comp) {
        console.warn('[ui-widgets] missing atlas component', componentId);
        return;
    }
    const el = document.createElement('div');
    el.id = 'ui-atlas-hud-' + ref;
    el.className = 'ui-atlas-panel';
    el.dataset.ref = ref;
    el.style.position = 'fixed';
    el.style.zIndex = '9999';
    // Panels themselves swallow no events; interactive children opt in.
    el.style.pointerEvents = 'none';
    if (anchor.hidden) el.style.display = 'none';
    if (anchor.left   != null) el.style.left   = anchor.left   + 'px';
    if (anchor.right  != null) el.style.right  = anchor.right  + 'px';
    if (anchor.top    != null) el.style.top    = anchor.top    + 'px';
    if (anchor.bottom != null) el.style.bottom = anchor.bottom + 'px';
    if (anchor.centerX != null) {
        el.style.left = '50%';
        el.style.transform = `translateX(calc(-50% + ${anchor.centerX}px))`;
    }
    _spritedBg(el, comp);
    document.body.appendChild(el);
    _panelEls[ref] = el;
}

function _resolveDependentPositions() {
    // Two independent stacks — one per column. The previous version shared
    // a single cursorTop across both, causing the RIGHT column (minimap +
    // main) to start below the LEFT column's nearby panel. That's why the
    // main inventory was appearing in the middle of the screen instead of
    // anchored to the top-right.
    const stack = [
        { ref: 'preview', startTop: 16 },          // LEFT column
        { ref: 'nearby',  below: 'preview' },
        { ref: 'minimap', startTop: 16 },          // RIGHT column resets here
        { ref: 'main',    below: 'minimap' },
        { ref: 'invExt',  below: 'main' },
    ];
    let cursorTop = 16;
    for (const item of stack) {
        const el = _panelEls[item.ref];
        if (!el) continue;
        if (item.startTop != null) {
            cursorTop = item.startTop;             // reset for a new column
        } else if (item.below) {
            const ref = _panelEls[item.below];
            if (ref && ref.style.display !== 'none') {
                const r = ref.getBoundingClientRect();
                cursorTop = r.bottom + 8;
            }
        }
        el.style.top = cursorTop + 'px';
        el.style.bottom = '';
        if (el.style.display !== 'none') {
            cursorTop = parseFloat(el.style.top) + el.getBoundingClientRect().height;
        }
    }

    // Nearby panel is now in the LEFT stack (resolved above) — no extra
    // bottom-up positioning needed.

    const hot = _panelEls.hotbar, hp = _panelEls.hpPot, mp = _panelEls.mpPot;
    if (hot && hp && mp) {
        const hr = hot.getBoundingClientRect();
        const hpW = hp.getBoundingClientRect().width;
        const hpH = hp.getBoundingClientRect().height;
        hp.style.left = (hr.left - hpW - 8) + 'px';
        hp.style.right = '';
        hp.style.top = (hr.top + (hr.height - hpH) / 2) + 'px';
        hp.style.bottom = '';
        hp.style.transform = '';
        mp.style.left = (hr.right + 8) + 'px';
        mp.style.right = '';
        mp.style.top = (hr.top + (hr.height - hpH) / 2) + 'px';
        mp.style.bottom = '';
        mp.style.transform = '';
    }
}

function _logPanelPositions() {
    const rows = Object.entries(_panelEls).map(([ref, el]) => {
        const r = el.getBoundingClientRect();
        return { ref, left: r.left | 0, top: r.top | 0, w: r.width | 0, h: r.height | 0,
                 visible: el.style.display !== 'none' };
    });
    console.table(rows);
}

// -------------------------------------------------------------------
// LEFT preview panel — player sprite + name + bars
// -------------------------------------------------------------------

function _bindPreviewPanelChildren() {
    const root = _panelEls.preview;
    if (!root) return;
    // Player class-sprite canvas hugs the left edge of the preview chrome.
    const cnv = document.createElement('canvas');
    cnv.id = 'ui-atlas-player-canvas';
    cnv.width  = 64;
    cnv.height = 64;
    Object.assign(cnv.style, {
        position: 'absolute',
        left: '12px', top: '50%',
        width: '64px', height: '64px',
        transform: 'translateY(-50%)',
        imageRendering: 'pixelated',
        pointerEvents: 'none',
    });
    root.appendChild(cnv);
    _startPlayerSpriteLoop(cnv);
}

// -------------------------------------------------------------------
// panel.hud.main children
// -------------------------------------------------------------------

function _bindMainPanelChildren() {
    const root = _panelEls.main;
    const panel = componentOf('panel.hud.main');
    if (!root || !panel) return;
    const s = getDisplayScale();

    // panel.hud.main.player is the recessed dark square in the center —
    // we DO NOT render the player sprite here (that lives in the LEFT
    // preview panel now). Instead the stats grid + name/level get
    // re-parented INTO this rect, so the dark square doubles as the
    // stats display area. See _attachReparentedDom.

    for (let i = 0; i < 4; i++) {
        const eq = componentOf('panel.hud.main.equip.' + i);
        if (!eq) continue;
        const slot = _makeSlot(panel, eq, s, i);
        _wireSlotInteractions(slot, i);
        root.appendChild(slot);
        _slotEls[i] = slot;
    }

    const cells = gridCells('panel.hud.main.grid');
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const slot = document.createElement('div');
        slot.className = 'ui-atlas-slot inv-slot';
        slot.dataset.invIdx = String(4 + i);
        slot.dataset.slotIdx = String(4 + i);
        slot.style.position = 'absolute';
        slot.style.left = ((cell.x - panel.x) * s) + 'px';
        slot.style.top  = ((cell.y - panel.y) * s) + 'px';
        slot.style.width  = (cell.w * s) + 'px';
        slot.style.height = (cell.h * s) + 'px';
        _styleIconHolder(slot);
        _wireSlotInteractions(slot, 4 + i);
        root.appendChild(slot);
        _slotEls[4 + i] = slot;
    }
}

// -------------------------------------------------------------------
// panel.hud.equipment hotbar — mirrors inventory[0..3]
// -------------------------------------------------------------------

function _bindHotbarSlots() {
    const root = _panelEls.hotbar;
    const panel = componentOf('panel.hud.equipment');
    if (!root || !panel) return;
    const s = getDisplayScale();
    const cells = gridCells('panel.hud.equipment.grid');
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const slot = document.createElement('div');
        // Hotbar slots also count as inv-slots so the existing drag/drop
        // and click handlers find them. They share inventory index i (0..3)
        // with the main equip ring — both edit the same backing item.
        slot.className = 'ui-atlas-slot inv-slot';
        slot.dataset.invIdx = String(i);
        slot.dataset.slotIdx = String(i);
        slot.style.position = 'absolute';
        slot.style.left = ((cell.x - panel.x) * s) + 'px';
        slot.style.top  = ((cell.y - panel.y) * s) + 'px';
        slot.style.width  = (cell.w * s) + 'px';
        slot.style.height = (cell.h * s) + 'px';
        _styleIconHolder(slot);
        _wireSlotInteractions(slot, i);
        root.appendChild(slot);
        _hotbarSlotEls[i] = slot;
    }
}

// -------------------------------------------------------------------
// panel.hud.inv_ext — ground loot grid (slot indices 20..27)
// -------------------------------------------------------------------

function _bindLootExtSlots() {
    const root = _panelEls.invExt;
    const panel = componentOf('panel.hud.inv_ext');
    if (!root || !panel) return;
    const s = getDisplayScale();
    const cells = gridCells('panel.hud.inv_ext.grid');
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const slot = document.createElement('div');
        // Loot slots use indices 20..27 — see onSlotClick branch in main.js.
        slot.className = 'ui-atlas-slot inv-slot loot-slot';
        slot.dataset.invIdx = String(20 + i);
        slot.dataset.slotIdx = String(20 + i);
        slot.style.position = 'absolute';
        slot.style.left = ((cell.x - panel.x) * s) + 'px';
        slot.style.top  = ((cell.y - panel.y) * s) + 'px';
        slot.style.width  = (cell.w * s) + 'px';
        slot.style.height = (cell.h * s) + 'px';
        _styleIconHolder(slot);
        _wireSlotInteractions(slot, 20 + i);
        root.appendChild(slot);
        _lootExtSlotEls[i] = slot;
    }
}

// -------------------------------------------------------------------
// Re-parent legacy HUD elements into the sprite panels
// -------------------------------------------------------------------

const _reparentTargets = []; // { srcId, panelRef, styleTweaks } pending placement

function _reparentLegacyChildren() {
    // List the elements we'll move. Actual move happens in _attachReparentedDom
    // *after* the panels exist. Each entry's styleTweaks override the legacy
    // CSS so the element fits cleanly inside the sprite panel.
    _reparentTargets.length = 0;
    _reparentTargets.push(
        // Minimap canvas — fills the panel interior, leaving 16px around
        // for the chrome border.
        { srcId: 'minimap-container', panelRef: 'minimap',
          tweaks: { position: 'absolute', left: '16px', top: '16px',
                    right: '16px', bottom: '16px', width: 'auto', height: 'auto',
                    margin: '0', pointerEvents: 'auto' } },
        // LEFT preview panel — name above bars, both right of the player
        // class-sprite canvas (mounted in _bindPreviewPanelChildren).
        { srcId: 'player-identity',   panelRef: 'preview',
          tweaks: { position: 'absolute', top: '8px', left: '88px', right: '8px',
                    margin: '0', borderBottom: 'none', padding: '0',
                    pointerEvents: 'auto', fontSize: '12px' } },
        // Badges no longer share the preview panel — they're moved to a
        // floating element to the RIGHT of the preview. This frees up the
        // preview's vertical real-estate so HP/MP/Fame bars can be taller.
        { srcId: 'hud-badges',        panelRef: 'preview',
          tweaks: { position: 'fixed', top: '16px', left: '272px',
                    width: 'auto', height: 'auto',
                    margin: '0', pointerEvents: 'auto',
                    display: 'flex', flexDirection: 'column', gap: '4px',
                    fontSize: '12px', zIndex: '9999' } },
        { srcId: 'hud-bars',          panelRef: 'preview',
          tweaks: { position: 'absolute', top: '32px', left: '88px', right: '8px',
                    margin: '0', pointerEvents: 'auto' } },
        // 6-stat grid (HP/MP excluded) in a SINGLE column. Positioned to
        // sit BETWEEN the equip slots vertically (their top row is at
        // sheet y=56→panel y=30 px, bottom row ends at y=142 px) and
        // horizontally (NW slot ends at 68 px, NE starts at 172 px), so
        // 96-px-wide column at top:34 doesn't bleed into the slots.
        { srcId: 'stats-panel',       panelRef: 'main',
          tweaks: { position: 'absolute', top: '34px', left: '72px', right: '72px',
                    margin: '0', pointerEvents: 'auto', fontSize: '10px' } },
        { srcId: 'nearby-section',    panelRef: 'nearby',
          tweaks: { position: 'absolute', top: '8px', bottom: '8px',
                    left: '8px', right: '8px',
                    margin: '0', pointerEvents: 'auto', fontSize: '11px',
                    overflowY: 'auto', overflowX: 'hidden' } },
        // Potions — center inside the small oval panels, transparent to
        // let the sprite chrome show through.
        { srcId: 'hp-potion-slot',    panelRef: 'hpPot',
          tweaks: { position: 'absolute', left: '0', top: '0', right: '0', bottom: '0',
                    margin: '0', border: 'none', background: 'transparent',
                    pointerEvents: 'auto', display: 'flex', alignItems: 'center',
                    justifyContent: 'center' } },
        { srcId: 'mp-potion-slot',    panelRef: 'mpPot',
          tweaks: { position: 'absolute', left: '0', top: '0', right: '0', bottom: '0',
                    margin: '0', border: 'none', background: 'transparent',
                    pointerEvents: 'auto', display: 'flex', alignItems: 'center',
                    justifyContent: 'center' } },
        // Chat — inside the bottom-left small panel.
        { srcId: 'chat-toggle',       panelRef: 'chat',
          tweaks: { position: 'absolute', top: '4px', right: '4px',
                    pointerEvents: 'auto', zIndex: '2' } },
        { srcId: 'chat-messages',     panelRef: 'chat',
          tweaks: { position: 'absolute', left: '8px', right: '8px', top: '8px',
                    bottom: '36px', height: 'auto',  // legacy CSS forces 140 px; auto lets top/bottom fill
                    overflowY: 'auto', overflowX: 'hidden',
                    margin: '0', padding: '4px 6px', background: 'transparent',
                    border: 'none', borderRadius: '0',
                    pointerEvents: 'auto', fontSize: '11px', color: '#cdb' } },
        { srcId: 'chat-input',        panelRef: 'chat',
          tweaks: { position: 'absolute', left: '8px', right: '8px', bottom: '6px',
                    margin: '0', pointerEvents: 'auto',
                    background: 'rgba(0,0,0,0.4)', color: '#e0d8c8',
                    border: '1px solid #3a2a38', padding: '4px 6px',
                    fontFamily: 'inherit', fontSize: '11px' } },
    );
}

function _attachReparentedDom() {
    for (const t of _reparentTargets) {
        const src = document.getElementById(t.srcId);
        const dst = _panelEls[t.panelRef];
        if (!src || !dst) continue;
        dst.appendChild(src);
        Object.assign(src.style, t.tweaks);
    }
    // Hide the now-empty legacy chat panel — its chrome would otherwise
    // float at the bottom of the screen on top of nothing.
    const legacyChat = document.getElementById('chat-panel');
    if (legacyChat) legacyChat.style.display = 'none';
    // Likewise the legacy ground-loot-panel — its content has been replaced
    // by panel.hud.inv_ext, but the empty <div> still has reserved space
    // inside the (hidden) #hud column.
    const legacyLoot = document.getElementById('ground-loot-panel');
    if (legacyLoot) legacyLoot.style.display = 'none';

    // Bars: 24-px tall now that badges are out of the preview panel.
    // Three bars at 24 + 4 spacing = 84 px, plus 24 px name = 108 px,
    // comfortably inside the 148-px-tall preview chrome.
    const hudBars = document.getElementById('hud-bars');
    if (hudBars) {
        hudBars.style.lineHeight = '24px';
        for (const bc of hudBars.querySelectorAll('.bar-container')) {
            bc.style.height = '24px';
            bc.style.marginBottom = '4px';
            bc.style.borderRadius = '3px';
        }
        for (const txt of hudBars.querySelectorAll('.bar span')) {
            txt.style.fontSize = '12px';
            txt.style.lineHeight = '24px';
        }
    }

    // The XP/Fame bar text was "Lv 20 (12345 XP)" or similar. The user
    // wants ONLY the fame count once the player is past max level, so we
    // intercept the update and rewrite the text. Done via a polling
    // timer because main.js's update path is unaware of this widget.
    if (typeof window !== 'undefined') {
        const xpTextEl = document.getElementById('xp-text');
        if (xpTextEl && !xpTextEl.dataset._fameOnly) {
            xpTextEl.dataset._fameOnly = '1';
            const obs = new MutationObserver(() => {
                const txt = xpTextEl.textContent || '';
                // Strip leading "Lv N " / "Lv N — " — keep only the fame
                // half. Example: "Lv 20  +99,022 FAME" → "+99,022 FAME".
                const m = txt.match(/(?:Lv\s*\d+\s*[—\-:]?\s*)?(.+)/i);
                if (m && m[1] && m[1] !== txt) {
                    obs.disconnect();
                    xpTextEl.textContent = m[1].trim();
                    obs.observe(xpTextEl, { childList: true, characterData: true, subtree: true });
                }
            });
            obs.observe(xpTextEl, { childList: true, characterData: true, subtree: true });
        }
    }

    // Hide the legacy mobile/desktop viewmode toggle button — no longer
    // relevant once the new HUD is in place.
    const vm = document.getElementById('viewmode-toggle');
    if (vm) vm.style.display = 'none';

    // Wire chat-toggle so collapsing actually hides the new chat panel
    // (the legacy class-toggle on #chat-panel only affected the now-hidden
    // legacy DOM). Toggle button floats at bottom-left while collapsed
    // so the player can reopen.
    const chatToggle = document.getElementById('chat-toggle');
    if (chatToggle && !chatToggle.dataset._spriteHandler) {
        chatToggle.dataset._spriteHandler = '1';
        chatToggle.addEventListener('click', () => {
            const chatPanel = _panelEls.chat;
            if (!chatPanel) return;
            const wasCollapsed = chatPanel.dataset._collapsed === '1';
            if (wasCollapsed) {
                chatPanel.style.display = '';
                chatPanel.dataset._collapsed = '0';
                chatPanel.appendChild(chatToggle);
                // Restore the original chat-toggle chrome (small dark
                // pill at top-right of the chat panel). textContent is
                // restored to the down-arrow glyph the legacy markup uses.
                Object.assign(chatToggle.style, {
                    position: 'absolute', top: '4px', right: '4px',
                    left: '', bottom: '', zIndex: '2',
                    width: '', height: '', background: '', color: '',
                    border: '', borderRadius: '', fontSize: '',
                    lineHeight: '', textAlign: '', padding: '',
                    transform: '',
                });
                chatToggle.textContent = '▼';  // ▼ (matches legacy markup)
                chatToggle.title = 'Toggle chat';
            } else {
                chatPanel.style.display = 'none';
                chatPanel.dataset._collapsed = '1';
                document.body.appendChild(chatToggle);
                // Bigger + more visible than the default 22×18 chat-toggle
                // chrome — that was nearly invisible against the dark
                // background once the chat panel disappeared.
                Object.assign(chatToggle.style, {
                    position: 'fixed', left: '16px', bottom: '16px',
                    top: '', right: '', zIndex: '10000',
                    pointerEvents: 'auto', cursor: 'pointer',
                    width: '44px', height: '34px',
                    background: '#1a1218', color: '#c8a86e',
                    border: '1px solid #c8a86e', borderRadius: '6px',
                    fontSize: '18px', lineHeight: '34px',
                    textAlign: 'center', padding: '0',
                    transform: 'none',
                });
                chatToggle.textContent = '💬';
                chatToggle.title = 'Open chat';
            }
        });
    }

    // Stats grid lives inside panel.hud.main's recessed center square (a
    // ~110-px-wide band between the equip ring's left and right columns).
    // Default 3-col grid + 12 px font overflows; force 2 cols + 10 px font
    // with an explicit 12-px line-height so 4 rows clear ~48 px and stay
    // legible (9 px tipped into hard-to-read territory).
    // Stats: SINGLE column of 6 rows (HP/MP excluded — already shown as
    // bars in preview). Smaller font + overflow:hidden so a long bonus
    // value can't spill into the adjacent equip slots.
    const statsPanel = document.getElementById('stats-panel');
    if (statsPanel) {
        statsPanel.style.gridTemplateColumns = '1fr';
        statsPanel.style.fontSize = '9px';
        statsPanel.style.lineHeight = '11px';
        statsPanel.style.padding = '2px 4px';
        statsPanel.style.gap = '1px 0';
        statsPanel.style.background = 'transparent'; // chrome already provides bg
        statsPanel.style.border = 'none';
        statsPanel.style.overflow = 'hidden';
        for (const row of statsPanel.querySelectorAll('.stat-row')) {
            row.style.fontSize = '9px';
            row.style.lineHeight = '11px';
            row.style.overflow = 'hidden';
        }
    }
    // Unhide the moved children — they were hidden via the parent #hud's
    // display:none, but they have inline style.display set elsewhere too.
    // Force display:'' via tweaks where needed. Above tweaks include flex
    // for potion slots which is correct; chat-input default is inline-block.
}

function _makeSlot(panel, comp, s, invIdx) {
    const slot = document.createElement('div');
    slot.className = 'ui-atlas-slot inv-slot';
    slot.dataset.invIdx = String(invIdx);
    slot.dataset.slotIdx = String(invIdx);
    Object.assign(slot.style, _localPosStyle(panel, comp, s));
    slot.style.position = 'absolute';
    _styleIconHolder(slot);
    return slot;
}

function _wireSlotInteractions(el, invIdx) {
    // Item ref is stashed on the DOM node by updateSpriteHud (inv 0..19)
    // / updateLootExt (loot 20..27). Reading from window.__game.inventory
    // would miss loot items entirely (those live in nearbyLoot.items),
    // which broke click-to-pick-up.
    el._currentItem = null;
    const get = () => el._currentItem;
    el.addEventListener('mouseenter', (e) => {
        const item = get();
        if (item && item.itemId >= 0 && typeof window.showItemTooltip === 'function') {
            window.showItemTooltip(item, e);
        }
    });
    el.addEventListener('mousemove', (e) => {
        if (typeof window.positionItemTooltip === 'function') window.positionItemTooltip(e);
    });
    el.addEventListener('mouseleave', () => {
        if (typeof window.hideItemTooltip === 'function') window.hideItemTooltip();
    });
    el.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = get();
        if (typeof window.onSlotClick === 'function') window.onSlotClick(invIdx, item);
    });
    el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const item = get();
        if (typeof window.onSlotRightClick === 'function') window.onSlotRightClick(invIdx, item);
    });
    el.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const item = get();
        if (item && item.itemId >= 0 && typeof window.startDrag === 'function') {
            e.preventDefault();
            window.startDrag(invIdx, item, e);
        }
    });
}

function _startPlayerSpriteLoop(canvas) {
    const tick = () => {
        if (!canvas.isConnected) return;
        if (typeof window.renderHudPlayerSprite === 'function') {
            try { window.renderHudPlayerSprite(canvas); } catch (e) { /* fail-soft */ }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

// -------------------------------------------------------------------
// Style helpers
// -------------------------------------------------------------------

function _ensureSheetSize() {
    if (_sheetW > 0 && _sheetH > 0) return Promise.resolve();
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => { _sheetW = img.naturalWidth; _sheetH = img.naturalHeight; resolve(); };
        img.onerror = () => { resolve(); };
        img.src = getSheetUrl();
    });
}

function _spritedBg(el, comp) {
    const s = getDisplayScale();
    el.style.backgroundImage = `url("${getSheetUrl()}")`;
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundPosition = `-${comp.x * s}px -${comp.y * s}px`;
    el.style.backgroundSize = `${_sheetW * s}px ${_sheetH * s}px`;
    el.style.imageRendering = 'pixelated';
    el.style.width = (comp.w * s) + 'px';
    el.style.height = (comp.h * s) + 'px';
}

function _localPosStyle(panel, child, s) {
    return {
        left:   ((child.x - panel.x) * s) + 'px',
        top:    ((child.y - panel.y) * s) + 'px',
        width:  (child.w * s) + 'px',
        height: (child.h * s) + 'px',
    };
}

function _styleIconHolder(el) {
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundPosition = 'center center';
    const px = 8 * 2 * getDisplayScale(); // source 8 × iconScale 2 × displayScale
    el.style.backgroundSize = px + 'px ' + px + 'px';
    el.style.imageRendering = 'pixelated';
    el.style.cursor = 'pointer';
    el.style.pointerEvents = 'auto';
}

function _setSlotIcon(el, item) {
    if (!item || item.itemId == null || item.itemId < 0) {
        el.style.backgroundImage = '';
        return;
    }
    const url = (typeof window.getItemSpriteUrl === 'function')
        ? window.getItemSpriteUrl(item)
        : null;
    el.style.backgroundImage = url ? `url("${url}")` : '';
}
