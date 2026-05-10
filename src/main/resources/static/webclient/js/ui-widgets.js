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

    // Layout (uses the new dedicated panels — names match the atlas
    // components exactly):
    //   LEFT  : playerInfo → chat (top-down)
    //   RIGHT : minimap → equipStats → invOnly → invExt (top-down)
    //   BOTTOM-CENTER: hotbar (panel.hud.equipment) with HP/MP potion ovals
    _mountPanel('playerInfo', 'panel.hud.player_info',          { left: 16, top: 16 });
    _mountPanel('nearby',     'panel.container.small',          { left: 16, top: 0 });    // top resolved: playerInfo.bottom + 8
    _mountPanel('chat',       'panel.hud.chat',                 { left: 16, bottom: 16 });
    _mountPanel('minimap',    'panel.container.small',          { right: 16, top: 16 });
    _mountPanel('equipStats', 'panel.hud.equipment_with_stats', { right: 16, top: 0 });   // resolved: minimap.bottom + 8
    _mountPanel('invOnly',    'panel.hud.inv_only',             { right: 16, top: 0 });   // resolved: equipStats.bottom + 8
    _mountPanel('invExt',     'panel.hud.inv_ext',              { right: 16, top: 0, hidden: true });
    _mountPanel('hotbar',     'panel.hud.equipment',            { centerX: 0,  bottom: 16 });
    _mountPanel('hpPot',      'panel.hud.potion',               { bottom: 16 });          // x resolved from hotbar
    _mountPanel('mpPot',      'panel.hud.potion',               { bottom: 16 });

    _bindPlayerInfoPanel();
    _bindEquipStatsPanel();
    _bindInvOnlyPanel();
    _bindLootExtSlots();
    _bindHotbarSlots();
    _attachReparentedDom();

    requestAnimationFrame(() => {
        _resolveDependentPositions();
        _logPanelPositions();
    });

    _mounted = true;
    window.addEventListener('resize', () => requestAnimationFrame(_resolveDependentPositions));
    console.info('[ui-widgets] sprite HUD mounted', Object.keys(_panelEls));
}

/** Show or hide every sprite-HUD panel at once. Called from main.js'
 *  showScreen() so the atlas panels (player bars, nearby, minimap,
 *  equip+stats, inventory, hotbar, chat, potion buttons) don't float
 *  over the login / character-select screens after the user leaves
 *  game. Loot-ext stays hidden on re-show — the next updateLootExt()
 *  tick reveals it only if the player is actually standing on loot. */
export function setSpriteHudVisible(visible) {
    if (!_mounted) return;
    for (const ref of Object.keys(_panelEls)) {
        const el = _panelEls[ref];
        if (!el) continue;
        if (visible) {
            // Loot-ext is data-driven — leave it hidden so it doesn't
            // pop in empty between charselect and the first loot tick.
            el.style.display = (ref === 'invExt') ? 'none' : '';
        } else {
            el.style.display = 'none';
        }
    }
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
        { ref: 'playerInfo', startTop: 16 },         // LEFT column (chat is bottom-anchored, no resolve)
        { ref: 'nearby',     below: 'playerInfo' },
        { ref: 'minimap',    startTop: 16 },         // RIGHT column resets here
        { ref: 'equipStats', below: 'minimap' },
        { ref: 'invOnly',    below: 'equipStats' },
        { ref: 'invExt',     below: 'invOnly' },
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
// panel.hud.player_info — class-sprite preview + name + HP/MP/Fame bars
// -------------------------------------------------------------------

function _bindPlayerInfoPanel() {
    const root = _panelEls.playerInfo;
    const panel = componentOf('panel.hud.player_info');
    const playerRect = componentOf('panel.hud.player_info.player');
    if (!root || !panel) return;
    const s = getDisplayScale();

    // Player class-sprite canvas. Sized + positioned from the
    // panel.hud.player_info.player rect so it lands exactly inside the
    // recessed preview square baked into the chrome art.
    if (playerRect) {
        const cnv = document.createElement('canvas');
        cnv.id = 'ui-atlas-player-canvas';
        cnv.width  = playerRect.w * s;
        cnv.height = playerRect.h * s;
        Object.assign(cnv.style, _localPosStyle(panel, playerRect, s));
        cnv.style.position = 'absolute';
        cnv.style.imageRendering = 'pixelated';
        cnv.style.pointerEvents = 'none';
        root.appendChild(cnv);
        _startPlayerSpriteLoop(cnv);
    }
}

// -------------------------------------------------------------------
// panel.hud.equipment_with_stats — 1×4 equip slots + stats grid
// -------------------------------------------------------------------

function _bindEquipStatsPanel() {
    const root = _panelEls.equipStats;
    const panel = componentOf('panel.hud.equipment_with_stats');
    if (!root || !panel) return;
    const s = getDisplayScale();

    // 4 equipment slot rects. Indices 0..3 = inventory equip slots —
    // same backing items as the bottom-center hotbar.
    for (let i = 0; i < 4; i++) {
        const eq = componentOf('panel.hud.equipment_with_stats.' + i);
        if (!eq) continue;
        const slot = _makeSlot(panel, eq, s, i);
        _wireSlotInteractions(slot, i);
        root.appendChild(slot);
        _slotEls[i] = slot;
    }
    // (#stats-panel content is reparented INTO panel.hud.equipment_with_stats.stats
    //  via _attachReparentedDom — see tweaks list.)
}

// -------------------------------------------------------------------
// panel.hud.inv_only — 4×4 inventory grid (slots 4..19)
// -------------------------------------------------------------------

function _bindInvOnlyPanel() {
    const root = _panelEls.invOnly;
    const panel = componentOf('panel.hud.inv_only');
    if (!root || !panel) {
        console.warn('[ui-widgets] panel.hud.inv_only not in atlas — redeploy data-service?',
            { hasPanel: !!panel, hasRoot: !!root });
        return;
    }
    const s = getDisplayScale();
    const cells = gridCells('panel.hud.inv_only.grid');
    if (cells.length === 0) {
        console.warn('[ui-widgets] panel.hud.inv_only.grid has no cells — atlas missing cols/rows/cellW/cellH/spacing fields');
        return;
    }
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
    // *after* the panels exist. Each tweak object pulls coordinates from
    // the atlas component rect — so tweaks track the JSON automatically.
    _reparentTargets.length = 0;

    // Helper: compute child-relative left/top/width/height from atlas rects.
    const rect = (parentId, childId) => {
        const p = componentOf(parentId);
        const c = componentOf(childId);
        if (!p || !c) return null;
        const s = getDisplayScale();
        return {
            left: ((c.x - p.x) * s) + 'px',
            top:  ((c.y - p.y) * s) + 'px',
            width:  (c.w * s) + 'px',
            height: (c.h * s) + 'px',
        };
    };

    const rPlayerName = rect('panel.hud.player_info', 'panel.hud.player_info.player_name');
    const rHp         = rect('panel.hud.player_info', 'panel.hud.player_info.hp');
    const rMp         = rect('panel.hud.player_info', 'panel.hud.player_info.mp');
    const rFame       = rect('panel.hud.player_info', 'panel.hud.player_info.fame');
    const rStats      = rect('panel.hud.equipment_with_stats', 'panel.hud.equipment_with_stats.stats');
    const rChatText   = rect('panel.hud.chat',                  'panel.hud.chat.text_area');
    const rChatInput  = rect('panel.hud.chat',                  'panel.hud.chat.input_box');

    _reparentTargets.push(
        // Minimap canvas — fills the small container interior with a small inset.
        { srcId: 'minimap-container', panelRef: 'minimap',
          tweaks: { position: 'absolute', left: '12px', top: '12px',
                    right: '12px', bottom: '12px', width: 'auto', height: 'auto',
                    margin: '0', pointerEvents: 'auto' } },
        // Player name + level + class. Lands in the dedicated player_name rect.
        { srcId: 'player-identity',   panelRef: 'playerInfo',
          tweaks: rPlayerName ? Object.assign({
                    position: 'absolute', margin: '0', borderBottom: 'none',
                    padding: '0', pointerEvents: 'auto',
                    fontSize: '13px', whiteSpace: 'nowrap', overflow: 'hidden',
                  }, rPlayerName) : null },
        // 8-stat grid sits in equipment_with_stats.stats rect.
        { srcId: 'stats-panel',       panelRef: 'equipStats',
          tweaks: rStats ? Object.assign({
                    position: 'absolute', margin: '0', pointerEvents: 'auto',
                    fontSize: '11px', background: 'transparent', border: 'none',
                    overflow: 'hidden',
                  }, rStats) : null },
        // Nearby-players list — fills the small panel between playerInfo and chat.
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
        // Chat content — text_area (messages) + input_box rects from atlas.
        { srcId: 'chat-toggle',       panelRef: 'chat',
          tweaks: { position: 'absolute', top: '4px', right: '4px',
                    pointerEvents: 'auto', zIndex: '2' } },
        { srcId: 'chat-messages',     panelRef: 'chat',
          tweaks: rChatText ? Object.assign({
                    position: 'absolute', overflowY: 'auto', overflowX: 'hidden',
                    margin: '0', padding: '4px 6px',
                    background: 'transparent', border: 'none', borderRadius: '0',
                    pointerEvents: 'auto', fontSize: '11px', color: '#cdb',
                  }, rChatText) : null },
        { srcId: 'chat-input',        panelRef: 'chat',
          tweaks: rChatInput ? Object.assign({
                    position: 'absolute', margin: '0', pointerEvents: 'auto',
                    background: 'rgba(0,0,0,0.4)', color: '#e0d8c8',
                    border: '1px solid #3a2a38', padding: '2px 6px',
                    fontFamily: 'inherit', fontSize: '11px',
                  }, rChatInput) : null },
    );

    // Stash the per-bar rects so _attachReparentedDom can apply them
    // after #hud-bars is inserted (the legacy markup nests the three
    // .bar-container children inside #hud-bars; we reparent the parent
    // and then position each child individually).
    _hpBarRect   = rHp;
    _mpBarRect   = rMp;
    _fameBarRect = rFame;
}

let _hpBarRect = null;
let _mpBarRect = null;
let _fameBarRect = null;

function _attachReparentedDom() {
    for (const t of _reparentTargets) {
        if (!t.tweaks) continue; // atlas component missing; skip
        const src = document.getElementById(t.srcId);
        const dst = _panelEls[t.panelRef];
        if (!src || !dst) continue;
        dst.appendChild(src);
        Object.assign(src.style, t.tweaks);
    }

    // The HP/MP/Fame bars get their own dedicated rects on the player_info
    // panel. Reparent #hud-bars's three .bar-container children INTO the
    // playerInfo panel directly and pin each to its rect from the atlas.
    const hudBarsLegacy = document.getElementById('hud-bars');
    const playerInfoPanel = _panelEls.playerInfo;
    if (hudBarsLegacy && playerInfoPanel && _hpBarRect && _mpBarRect && _fameBarRect) {
        const containers = Array.from(hudBarsLegacy.querySelectorAll('.bar-container'));
        // Order in legacy markup: HP, MP, XP. Map to .hp / .mp / .fame rects.
        const rects = [_hpBarRect, _mpBarRect, _fameBarRect];
        for (let i = 0; i < containers.length && i < rects.length; i++) {
            const bc = containers[i];
            playerInfoPanel.appendChild(bc);
            Object.assign(bc.style, rects[i]);
            bc.style.position = 'absolute';
            bc.style.margin = '0';
            bc.style.padding = '0';
            bc.style.border = 'none';
            bc.style.background = 'transparent';
            bc.style.borderRadius = '0';
            bc.style.overflow = 'hidden';
            bc.style.pointerEvents = 'auto';
            // Inner .bar fills the container.
            const inner = bc.querySelector('.bar');
            if (inner) {
                inner.style.height = '100%';
                inner.style.borderRadius = '0';
            }
            const span = bc.querySelector('.bar span');
            if (span) {
                span.style.fontSize = '11px';
                span.style.lineHeight = (parseFloat(rects[i].height) || 22) + 'px';
            }
        }
        hudBarsLegacy.style.display = 'none';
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

    // (Bar styling now happens INLINE during the bar-container reparent
    //  loop above — each bar gets sized to its specific atlas rect.)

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
    // On mobile chat occupies the same bottom-left corner as the movement
     // joystick. Rather than reposition either, the joystick lives BEHIND
     // the chat — chat expanded covers it, chat collapsed exposes it. We
     // toggle the joystick's display whenever chat-toggle flips so it
     // stays aligned with chat state. Effect is mobile-only because the
     // joystick element only renders on touch devices (touch.js).
    const _syncJoystickToChat = (chatCollapsed) => {
        const js = document.getElementById('touch-joystick');
        if (!js) return;
        // Only re-show on mobile (touch.js sets display:block at boot on
        // touch devices; on desktop we leave it hidden).
        if (chatCollapsed) {
            if (js.dataset._mobileShown === '1') js.style.display = 'block';
        } else {
            js.style.display = 'none';
        }
    };
    const chatToggle = document.getElementById('chat-toggle');
    if (chatToggle && !chatToggle.dataset._spriteHandler) {
        chatToggle.dataset._spriteHandler = '1';
        chatToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const chatPanel = _panelEls.chat;
            if (!chatPanel) {
                console.warn('[ui-widgets] chat-toggle click but _panelEls.chat is null');
                return;
            }
            const wasCollapsed = chatPanel.dataset._collapsed === '1';
            if (wasCollapsed) {
                chatPanel.style.display = '';
                chatPanel.dataset._collapsed = '0';
                _syncJoystickToChat(false);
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
                _syncJoystickToChat(true);
                document.body.appendChild(chatToggle);
                // Bigger + more visible than the default 22×18 chat-toggle
                // chrome — that was nearly invisible against the dark
                // background once the chat panel disappeared.
                // Explicit 'auto' (NOT '') for top/right because legacy
                // CSS sets #chat-toggle { top: -20px; right: 0; } — empty
                // string only clears the inline value, leaving the CSS
                // rule applied → toggle was sticking to the top of the
                // screen instead of bottom-left.
                Object.assign(chatToggle.style, {
                    position: 'fixed', left: '16px', bottom: '16px',
                    top: 'auto', right: 'auto', zIndex: '10000',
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
    // Initial sync: chat mounts in the expanded state by default, so the
    // movement joystick (which lives at the same bottom-left corner)
    // starts hidden on mobile. Deferred via rAF so touch.js has marked
    // _mobileShown by the time we read it on touch devices.
    requestAnimationFrame(() => _syncJoystickToChat(false));

    // Stats grid lives inside panel.hud.main's recessed center square (a
    // ~110-px-wide band between the equip ring's left and right columns).
    // Default 3-col grid + 12 px font overflows; force 2 cols + 10 px font
    // with an explicit 12-px line-height so 4 rows clear ~48 px and stay
    // legible (9 px tipped into hard-to-read territory).
    // Stats: SINGLE column of 6 rows (HP/MP excluded — already shown as
    // bars in preview). Smaller font + overflow:hidden so a long bonus
    // value can't spill into the adjacent equip slots.
    // Stats grid sits in equipment_with_stats.stats (114×32 sheet = 228×64
    // screen at scale 2). 3 cols × 2 rows; tight font + minimal padding so
    // "ATT 91 +16" doesn't get clipped on the rightmost column.
    const statsPanel = document.getElementById('stats-panel');
    if (statsPanel) {
        statsPanel.style.gridTemplateColumns = '1fr 1fr 1fr';
        statsPanel.style.fontSize = '9px';
        statsPanel.style.lineHeight = '11px';
        statsPanel.style.padding = '2px 2px';
        statsPanel.style.gap = '1px 4px';
        statsPanel.style.background = 'transparent';
        statsPanel.style.border = 'none';
        statsPanel.style.overflow = 'hidden';
        for (const row of statsPanel.querySelectorAll('.stat-row')) {
            row.style.fontSize = '9px';
            row.style.lineHeight = '11px';
            row.style.overflow = 'hidden';
            row.style.whiteSpace = 'nowrap';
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

// Last touchstart timestamp from any atlas slot — used by the mousedown
// handler to suppress synthesized mouse events on touch devices.
let _lastSlotTouchTime = 0;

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
        // Skip synthesized mouse events on touch devices. The legacy
        // createSlotElement in main.js does the same — atlas-mounted
        // slots were missing this guard, so on mobile a tap fired the
        // synthesized mousedown which called startDrag → that clears
        // selectedSlot. Tapping populated A then populated B then
        // dragged-but-immediately-canceled, leaving the click on B
        // to just re-select instead of completing the swap.
        if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
        if (Date.now() - _lastSlotTouchTime < 500) return;
        const item = get();
        if (item && item.itemId >= 0 && typeof window.startDrag === 'function') {
            e.preventDefault();
            window.startDrag(invIdx, item, e);
        }
    });
    // Touch-based drag (mirrors createSlotElement in main.js): hold for
    // 300 ms before drag begins so a quick tap still falls through to
    // the click handler (tap-to-select / tap-to-swap). Without this,
    // the only path to drag was synthesized mousedown — which fires
    // unconditionally on tap and broke the two-tap swap flow.
    let _touchHoldTimer = null;
    el.addEventListener('touchstart', (e) => {
        _lastSlotTouchTime = Date.now();
        const item = get();
        if (!item || item.itemId < 0) return;
        const touch = e.touches[0];
        _touchHoldTimer = setTimeout(() => {
            if (typeof window.startDrag === 'function') {
                window.startDrag(invIdx, item, { clientX: touch.clientX, clientY: touch.clientY });
            }
        }, 300);
    }, { passive: true });
    el.addEventListener('touchend', () => {
        if (_touchHoldTimer) { clearTimeout(_touchHoldTimer); _touchHoldTimer = null; }
    });
    el.addEventListener('touchmove', () => {
        if (_touchHoldTimer) { clearTimeout(_touchHoldTimer); _touchHoldTimer = null; }
    }, { passive: true });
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
        _setStackBadge(el, null);
        return;
    }
    const url = (typeof window.getItemSpriteUrl === 'function')
        ? window.getItemSpriteUrl(item)
        : null;
    el.style.backgroundImage = url ? `url("${url}")` : '';
    _setStackBadge(el, item);
}

/** Lazily attach a "×N" badge to a sprite-HUD slot. The legacy createSlot()
 *  path in main.js adds a `.item-stack` span styled by `.inv-slot .item-stack`
 *  in style.css, but that CSS rule is scoped to `.inv-slot` and doesn't
 *  apply to atlas-mounted slots, so they showed item sprites with no count.
 *  We mirror the legacy badge here, inlining the styles so we don't depend
 *  on CSS-class scoping. Badge re-uses one child node per slot — no DOM
 *  churn on inventory updates. */
function _setStackBadge(el, item) {
    const show = item && item.stackable && (item.stackCount || 1) > 1;
    let badge = el._stackBadge;
    if (!show) {
        if (badge) badge.style.display = 'none';
        return;
    }
    if (!badge) {
        badge = document.createElement('span');
        badge.style.cssText =
            'position:absolute;bottom:1px;right:2px;' +
            'font-size:10px;font-weight:bold;color:#ffd86b;' +
            'text-shadow:1px 1px 0 #000,-1px 1px 0 #000,1px -1px 0 #000,-1px -1px 0 #000;' +
            'pointer-events:none;line-height:1;font-family:OryxSimplex,monospace;';
        el.style.position = el.style.position || 'relative';
        el.appendChild(badge);
        el._stackBadge = badge;
    }
    badge.style.display = '';
    badge.textContent = '×' + item.stackCount;
}
