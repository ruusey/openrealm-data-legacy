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

// Phase 1B: inventory is now 21 slots (5 equipment + 16 backpack). Ground
// loot still 8 slots, but offset by +1. _slotEls keeps room for both.
const _slotEls = new Array(29); // 0..20 inv + 21..28 ground/hotbar mirror
// Phase 2C: the bottom-center hotbar is now 5 cells. Cell 0 = class passive
// (always-on, no click). Cells 1..4 = hotbar abilities (keys 1..4).
const _hotbarSlotEls = new Array(5);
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
    // Party panel — same small-container chrome as nearby. Mounts hidden;
    // trade.js _renderPartySection toggles visibility via direct ID lookup
    // (#ui-atlas-hud-party) so we never depend on an import resolving.
    // Stacking: playerInfo → party → nearby (top-down).
    _mountPanel('party',      'panel.container.small',          { left: 16, top: 0, hidden: true });
    _mountPanel('nearby',     'panel.container.small',          { left: 16, top: 0 });    // top resolved: party.bottom + 8 (party hidden → falls back below playerInfo)
    _mountPanel('chat',       'panel.hud.chat',                 { left: 16, bottom: 16 });
    _mountPanel('minimap',    'panel.container.small',          { right: 16, top: 16 });
    _mountPanel('equipStats', 'panel.hud.equipment_with_stats', { right: 16, top: 0 });   // resolved: minimap.bottom + 8
    _mountPanel('invOnly',    'panel.hud.inv_only',             { right: 16, top: 0 });   // resolved: equipStats.bottom + 8
    _mountPanel('invExt',     'panel.hud.inv_ext',              { right: 16, top: 0, hidden: true });
    _mountPanel('hotbar',     'panel.hud.equipment',            { centerX: 0,  bottom: 16 });
    _mountPanel('hpPot',      'panel.hud.potion',               { bottom: 16 });          // x resolved from hotbar
    _mountPanel('mpPot',      'panel.hud.potion',               { bottom: 16 });
    // Phase 2C: the bottom-center hotbar (panel.hud.equipment) becomes the
    // ABILITY bar. The same 4 cells now render hotbar abilities instead of
    // equipment items; click + hover behavior is ability-aware (see
    // _bindHotbarSlots and updateAbilityBar).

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
// -------------------------------------------------------------------
// Phase 4 — Party MVP UI.
// Renders a stack of teammate cards in the upper-left corner: name +
// HP bar + MP bar + level pill. Local player is skipped (already shown
// in the main HUD). Members in a different realm are dimmed.
// -------------------------------------------------------------------

let _partyContainer = null;
let _partyMemberEls = new Map();  // playerId → row element

function _ensurePartyContainer() {
    if (_partyContainer) return _partyContainer;
    _partyContainer = document.createElement('div');
    _partyContainer.id = 'party-frames';
    _partyContainer.style.cssText = [
        'position:fixed', 'top:54px', 'left:10px', 'z-index:50',
        'display:flex', 'flex-direction:column', 'gap:4px',
        'font-family:sans-serif', 'pointer-events:none', 'user-select:none',
    ].join(';');
    document.body.appendChild(_partyContainer);
    return _partyContainer;
}

function _buildPartyRow(m) {
    const row = document.createElement('div');
    row.dataset.playerId = String(m.playerId);
    row.style.cssText = [
        'width:160px', 'padding:4px 6px',
        'background:rgba(20,16,24,0.85)', 'border:1px solid #4a3a4a',
        'box-sizing:border-box', 'color:#e8d8b8', 'font-size:11px',
        'box-shadow:0 1px 3px rgba(0,0,0,0.45)',
    ].join(';');
    const head = document.createElement('div');
    head.className = 'pf-head';
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:3px';
    const name = document.createElement('span');
    name.className = 'pf-name';
    name.style.cssText = 'font-weight:700;color:#fff0a0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:115px';
    const lvl = document.createElement('span');
    lvl.className = 'pf-lvl';
    lvl.style.cssText = 'font-size:10px;color:#a09080;flex-shrink:0';
    head.appendChild(name); head.appendChild(lvl);
    row.appendChild(head);

    const hpWrap = document.createElement('div');
    hpWrap.style.cssText = 'position:relative;height:8px;background:#2a1010;border:1px solid #3a2020;margin-bottom:2px';
    const hpBar = document.createElement('div');
    hpBar.className = 'pf-hp';
    hpBar.style.cssText = 'position:absolute;left:0;top:0;bottom:0;background:#c81030;transition:width 200ms linear';
    hpWrap.appendChild(hpBar);
    row.appendChild(hpWrap);

    const mpWrap = document.createElement('div');
    mpWrap.style.cssText = 'position:relative;height:6px;background:#101020;border:1px solid #2a2050';
    const mpBar = document.createElement('div');
    mpBar.className = 'pf-mp';
    mpBar.style.cssText = 'position:absolute;left:0;top:0;bottom:0;background:#5070ff;transition:width 200ms linear';
    mpWrap.appendChild(mpBar);
    row.appendChild(mpWrap);

    return row;
}

/** Repaint the party frames against the current game.partyMembers list. Skips
 *  the local player (already in the main HUD) and dims rows for members in
 *  another realm. Idempotent — safe to call every frame. */
export function updatePartyFrames(localPlayerId, localRealmId, partyMembers) {
    const c = _ensurePartyContainer();
    const list = Array.isArray(partyMembers) ? partyMembers : [];
    if (list.length === 0) {
        c.style.display = 'none';
        _partyMemberEls.clear();
        c.innerHTML = '';
        return;
    }
    c.style.display = '';
    const seen = new Set();
    for (const m of list) {
        if (!m || m.playerId === localPlayerId) continue;
        seen.add(m.playerId);
        let row = _partyMemberEls.get(m.playerId);
        if (!row) {
            row = _buildPartyRow(m);
            c.appendChild(row);
            _partyMemberEls.set(m.playerId, row);
        }
        // Name + level
        row.querySelector('.pf-name').textContent = m.name || '?';
        row.querySelector('.pf-lvl').textContent = 'L' + (m.level || 0);
        // HP/MP fill widths
        const hpPct = m.maxHealth > 0 ? Math.max(0, Math.min(100, (m.health / m.maxHealth) * 100)) : 0;
        const mpPct = m.maxMana   > 0 ? Math.max(0, Math.min(100, (m.mana   / m.maxMana  ) * 100)) : 0;
        row.querySelector('.pf-hp').style.width = hpPct + '%';
        row.querySelector('.pf-mp').style.width = mpPct + '%';
        // Dim if in a different realm
        const sameRealm = !localRealmId || !m.realmId || m.realmId === localRealmId;
        row.style.opacity = sameRealm ? '1.0' : '0.45';
    }
    // Remove rows for members no longer in the party.
    for (const [pid, row] of Array.from(_partyMemberEls.entries())) {
        if (!seen.has(pid)) {
            row.remove();
            _partyMemberEls.delete(pid);
        }
    }
}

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
 *  updateInventoryUI(). Cheap.
 *
 *  Phase 2C: the bottom-center hotbar is now the ABILITY bar, not an inv
 *  mirror. Inventory items must NOT be painted into _hotbarSlotEls anymore —
 *  doing so left the equipped weapon/armor sprites visible underneath the
 *  ability icons, and the inv-slot tooltip wiring showed BOTH the weapon
 *  tooltip and the ability tooltip when you hovered. updateAbilityBar() owns
 *  hotbar paint exclusively.
 */
export function updateSpriteHud(inventory) {
    if (!_mounted || !inventory) return;
    for (let i = 0; i < _slotEls.length; i++) {
        const el = _slotEls[i];
        if (!el) continue;
        el._currentItem = inventory[i] || null;
        _setSlotIcon(el, inventory[i]);
    }
    // (Intentionally no longer painting _hotbarSlotEls from inventory.)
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
    if (anchor.noChrome) {
        // Just size the container — no atlas-sourced background. Children
        // (the slot cells) supply their own visual via _styleIconHolder.
        const s = getDisplayScale();
        el.style.width  = (comp.w * s) + 'px';
        el.style.height = (comp.h * s) + 'px';
        el.style.background = 'none';
    } else {
        _spritedBg(el, comp);
    }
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
        { ref: 'party',      below: 'playerInfo' },  // hidden by default; trade.js toggles
        { ref: 'nearby',     below: 'party', fallbackBelow: 'playerInfo' },
        { ref: 'minimap',    startTop: 16 },         // RIGHT column resets here
        // The minimap canvas renders larger than its chrome's DOM bounds
        // (content overflows the chrome box on the bottom). Push equipStats
        // further down so the full minimap is visible. 48 px clearance is
        // enough for the canvas overflow at default zoom without leaving
        // an obvious gap.
        { ref: 'equipStats', below: 'minimap', extraGap: 48 },
        { ref: 'invOnly',    below: 'equipStats' },
        { ref: 'invExt',     below: 'invOnly' },
    ];
    let cursorTop = 16;
    for (const item of stack) {
        const el = _panelEls[item.ref];
        if (!el) continue;
        const gap = 8 + (item.extraGap || 0);
        if (item.startTop != null) {
            cursorTop = item.startTop;             // reset for a new column
        } else if (item.below) {
            const ref = _panelEls[item.below];
            if (ref && ref.style.display !== 'none') {
                const r = ref.getBoundingClientRect();
                cursorTop = r.bottom + gap;
            } else if (item.fallbackBelow) {
                // The dependency above us is hidden — fall back to the next
                // visible anchor (e.g. party hidden → nearby pins under
                // playerInfo, not party's collapsed slot).
                const fb = _panelEls[item.fallbackBelow];
                if (fb && fb.style.display !== 'none') {
                    cursorTop = fb.getBoundingClientRect().bottom + gap;
                }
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
        // Flush with the GRID edges, not the panel chrome. The hotbar panel
        // is 120 atlas-px wide but the 5-cell grid only spans 110 (5 px of
        // chrome border on each side). HP pot sits flush against the first
        // cell's left edge, MP pot flush against the last cell's right edge.
        const s = getDisplayScale();
        const panelComp = componentOf('panel.hud.equipment');
        const gridComp  = componentOf('panel.hud.equipment.grid');
        let leftOffset  = 0;
        let rightOffset = hr.width;
        if (panelComp && gridComp) {
            leftOffset  = (gridComp.x - panelComp.x) * s;                   // gap on the left
            rightOffset = leftOffset + (gridComp.cellW * gridComp.cols) * s; // right edge of last cell
        }
        const gridLeft  = hr.left + leftOffset;
        const gridRight = hr.left + rightOffset;
        hp.style.left = (gridLeft - hpW) + 'px';
        hp.style.right = '';
        hp.style.top = (hr.top + (hr.height - hpH) / 2) + 'px';
        hp.style.bottom = '';
        hp.style.transform = '';
        mp.style.left = gridRight + 'px';
        mp.style.right = '';
        mp.style.top = (hr.top + (hr.height - hpH) / 2) + 'px';
        mp.style.bottom = '';
        mp.style.transform = '';
    }
}

/** Show or hide the atlas-mounted PARTY panel chrome and re-flow the
 *  nearby panel below it. trade.js _renderPartySection calls this on
 *  every party state change so the chrome lines up with the legacy
 *  #party-section content (which we reparented inside it). */
export function setPartyPanelVisible(visible) {
    const party = _panelEls && _panelEls.party;
    if (!party) {
        console.warn('[ui-widgets] setPartyPanelVisible — no party panel mounted');
        return;
    }
    // Force-clear inline display (and any !important) so the panel becomes
    // visible regardless of how it got hidden. The mount sets display:none
    // via the `hidden:true` flag, and we set it back to 'block' here.
    if (visible) {
        party.style.setProperty('display', 'block', 'important');
    } else {
        party.style.setProperty('display', 'none', 'important');
    }
    requestAnimationFrame(() => {
        _resolveDependentPositions();
        const r = party.getBoundingClientRect();
        console.log('[ui-widgets] party panel —',
            'visible=', visible,
            ' inlineDisplay=', party.style.display,
            ' rect=', Math.round(r.x) + ',' + Math.round(r.y) +
                       ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    });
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

    // 5 equipment slot rects (Phase 1B: weapon/armor/gauntlets/boots/ring).
    // Indices 0..4 = inventory equip slots — same backing items as the
    // bottom-center hotbar.
    for (let i = 0; i < 5; i++) {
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
// panel.hud.inv_only — 4×4 inventory grid (backpack slots, base 5 after Phase 1B)
// -------------------------------------------------------------------

const EQ_COUNT = 5; // Phase 1B: 5 equipment slots before backpack starts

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
        slot.dataset.invIdx = String(EQ_COUNT + i);
        slot.dataset.slotIdx = String(EQ_COUNT + i);
        slot.style.position = 'absolute';
        slot.style.left = ((cell.x - panel.x) * s) + 'px';
        slot.style.top  = ((cell.y - panel.y) * s) + 'px';
        slot.style.width  = (cell.w * s) + 'px';
        slot.style.height = (cell.h * s) + 'px';
        _styleIconHolder(slot);
        _wireSlotInteractions(slot, EQ_COUNT + i);
        root.appendChild(slot);
        _slotEls[EQ_COUNT + i] = slot;
    }
}

// -------------------------------------------------------------------
// Ability tooltip + paint helpers (used by the repurposed hotbar slots).
// Per the design: the existing bottom-center 4-cell hotbar (panel.hud.equipment)
// now renders ability icons instead of equipment. No new panel is added.
// -------------------------------------------------------------------

// ---- Ability tooltip (item-tooltip-style rich card) ----
const _STAT_INDEX = { VIT: 0, WIS: 1, HP: 2, MP: 3, STR: 4, DEF: 5, SPD: 6, DEX: 7 };
const _STAT_COLOR = {
    VIT: '#c81f1f', WIS: '#3f6cff', HP: '#f0a3a3', MP: '#a070d8',
    STR: '#c850dc', DEF: '#1a1a1a', SPD: '#5fd06f', DEX: '#f08c2c'
};
const _STATUS_NAMES = {
    '0': 'INVISIBLE', '1': 'HEALING', '2': 'PARALYZED', '3': 'STUNNED',
    '4': 'SPEEDY',    '5': 'HEAL',    '6': 'INVINCIBLE','9': 'TELEPORT',
    '11': 'DAZED',   '14': 'DAMAGING','15': 'STASIS',  '16': 'CURSED',
    '17': 'POISONED','18': 'ARMORED', '19': 'BERSERK', '21': 'SLOWED',
    '22': 'ARMOR_BROKEN', '23': 'TAUNT_TARGET', '24': 'BRACED', '25': 'PROTECTED',
    '26': 'PHALANX_DOME',
    // Phase 3 (post-rework) palette — keep in sync with the server's
    // StatusEffectType enum and the webclient game.js StatusEffect map.
    // Without these, tooltips fell back to "#21" / "#32" placeholders.
    '27': 'WEAKEN', '28': 'BLIND', '29': 'WARDED', '30': 'MANA_FOUNT',
    '31': 'VULNERABLE', '32': 'GROUNDED', '33': 'MARKED',
    '34': 'EMPOWERED_STR', '35': 'EMPOWERED_DEX'
};
const _EVENT_LABEL = {
    ON_PROJECTILE_HIT_SELF: 'When struck by a projectile',
    ON_BASIC_ATTACK:        'On basic attack',
    ON_BULLET_HIT_ENEMY:    'When a basic-attack bullet lands',
    ON_ABILITY_CAST:        'When casting an ability',
    ON_KILL:                'On kill',
    ON_TAKE_DAMAGE:         'On taking damage',
    ON_HEAL_RECEIVED:       'On healing received',
    ON_TICK:                'Periodic',
    ON_HP_THRESHOLD:        'At HP threshold',
    ON_ALLY_CAST:           'When ally casts',
    ON_ALLY_KILL:           'On ally kill nearby'
};

function _statValue(stats, statName) {
    if (!stats || !statName) return 0;
    const idx = _STAT_INDEX[String(statName).toUpperCase()];
    if (idx === undefined) return 0;
    const lower = String(statName).toLowerCase();
    return Number(stats[lower] || 0);
}

/** Mirror of server-side ScalingCurve.apply — keep in sync with
 *  com/openrealm/game/contants/ScalingCurve.java. */
function _applyScalingCurve(curveName, stat, coeff, cap) {
    const curve = String(curveName || 'LINEAR').toUpperCase();
    switch (curve) {
        case 'DIMINISHING':
            if (!cap || cap <= 0) return stat * coeff;
            return cap * (1 - Math.exp(-stat * coeff / cap));
        case 'THRESHOLD':
            return stat >= cap ? coeff : 0;
        case 'LINEAR_THRESHOLD':
            return coeff * Math.max(0, stat - cap);
        case 'LINEAR':
        default: {
            const raw = stat * coeff;
            return cap > 0 && raw > cap ? cap : raw;
        }
    }
}

/** Returns true for the synthetic SKILL_POINTS stat — these scalings read
 *  off the player's INVESTED level for the parent ability, not a real stat.
 *  Server mirror lives in {@code AbilityScaling.isSkillPointScaling} /
 *  statIndex() == 8. Without this gate, _statValue's lookup miss returned
 *  0 and every SP-scaled damage line silently contributed nothing to the
 *  tooltip total. */
function _isSkillPointStat(stat) {
    const s = String(stat || '').toUpperCase();
    return s === 'SKILL_POINTS' || s === 'SKILLPOINTS' || s === 'SP';
}

function _scalingContribution(scaling, stats, investedLevel) {
    const stat = _isSkillPointStat(scaling.stat)
        ? (investedLevel | 0)
        : _statValue(stats, scaling.stat);
    return _applyScalingCurve(scaling.curve, stat, scaling.coeff || 0, scaling.cap || 0);
}

function _esc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _statSpan(name) {
    const upper = String(name || '').toUpperCase();
    const color = _STAT_COLOR[upper] || '#c8a86e';
    return `<span style="color:${color};font-weight:600">${_esc(upper)}</span>`;
}

/**
 * Substitute live-computed stat templates in ability/passive descriptions.
 * Lets a designer write descriptions like:
 *   "Adds {WIS/5} to STR and DEX of allies"
 * and have the tooltip render the actual current number (e.g. "Adds 10").
 *
 * Supported syntax:
 *   {STAT}         — raw stat value (e.g. {WIS} → "50")
 *   {STAT/N}       — stat divided by N, floored (e.g. {WIS/5} → "10")
 *   {STAT*N}       — stat multiplied by N (integer)
 *   {STAT+N}       — stat plus N
 *   {STAT-N}       — stat minus N (floored at 0)
 *
 * STAT is the 3-letter name (STR, DEF, SPD, DEX, VIT, WIS, HP, MP), case-
 * insensitive. {STAT} with no operator returns the raw value. Unknown stats
 * leave the placeholder untouched so a typo is visible in the UI.
 *
 * @param {string} desc — the raw description text from JSON
 * @param {object} stats — the player's computed stats (Stats DTO shape)
 * @returns {string} description with all {STAT/N}-style placeholders replaced
 */
function _substituteStatTemplates(desc, stats) {
    if (!desc || typeof desc !== 'string') return desc;
    if (!stats) return desc;
    const statLookup = {
        STR: stats.str || 0, DEF: stats.def || 0,
        SPD: stats.spd || 0, DEX: stats.dex || 0,
        VIT: stats.vit || 0, WIS: stats.wis || 0,
        HP:  stats.hp  || 0, MP:  stats.mp  || 0
    };
    return desc.replace(/\{([A-Za-z]{2,3})\s*(?:([\/\*\+\-])\s*(\d+))?\}/g,
        (match, statName, op, n) => {
            const stat = statLookup[statName.toUpperCase()];
            if (stat == null) return match;  // leave typo visible
            if (!op) return String(stat);
            const num = parseInt(n, 10);
            switch (op) {
                case '/': return String(num > 0 ? Math.floor(stat / num) : 0);
                case '*': return String(stat * num);
                case '+': return String(stat + num);
                case '-': return String(Math.max(0, stat - num));
                default:  return match;
            }
        });
}

function _buildAbilityTooltipHTML(data, cellIdx, overrideInvested) {
    const stats = (typeof window !== 'undefined' && window.__game && window.__game.getComputedStats)
        ? window.__game.getComputedStats() : null;
    const kind = data.__kind;
    const lines = [];

    // ---- Header: name + subtitle ----
    const nameClass = kind === 'passive' ? 'atip-name atip-name-passive' : 'atip-name';
    lines.push(`<div class="${nameClass}">${_esc(data.name || 'Unknown')}</div>`);
    let subtitle = '';
    if (kind === 'active') {
        const keyLabel = cellIdx >= 1 ? `Key ${cellIdx}` : '';
        const tagPills = (data.tags || []).filter(t => t && !t.startsWith('visual_at_self')).slice(0, 3);
        subtitle = `Active Ability${keyLabel ? ' — ' + keyLabel : ''}${tagPills.length ? ' • ' + tagPills.join(' · ') : ''}`;
    } else if (kind === 'passive') {
        subtitle = 'Class Passive — always on';
    }
    if (subtitle) lines.push(`<div class="atip-subtitle">${_esc(subtitle)}</div>`);

    // ---- Description (with live stat-template substitution) ----
    if (data.description) {
        lines.push(`<div class="atip-desc">${_esc(_substituteStatTemplates(data.description, stats))}</div>`);
    }

    if (kind === 'active') {
        // Compute invested level. For the local player's own hotbar we read
        // window.__game.hotbarInvested[cellIdx-1]. When this tooltip is
        // rendered for a PARTY MEMBER's ability (hover on party panel cell),
        // the caller passes `overrideInvested` so we use THEIR level instead.
        const investedHere = (typeof overrideInvested === 'number')
            ? (overrideInvested | 0)
            : ((window.__game && window.__game.hotbarInvested && cellIdx >= 1)
                ? (window.__game.hotbarInvested[cellIdx - 1] || 0) : 0);

        // ---- Damage line with breakdown ----
        if (data.baseDamage > 0) {
            let total = data.baseDamage;
            const parts = [`${data.baseDamage}`];
            for (const sc of (data.scalings || [])) {
                if (String(sc.target || '').toUpperCase() !== 'DAMAGE') continue;
                const contrib = _scalingContribution(sc, stats, investedHere);
                if (contrib > 0) {
                    total += contrib;
                    // Per-scaling label — show SP as "SP×N" so the player
                    // sees their invested level contributing to the total
                    // (otherwise an SP scaling at 0 invested silently
                    // doesn't show but at 3 invested adds e.g. +1500).
                    const lbl = _isSkillPointStat(sc.stat) ? `SP×${investedHere}` : _esc(sc.stat);
                    parts.push(`<span style="color:#40c040">+${Math.floor(contrib)} (${lbl})</span>`);
                }
            }
            const isPierce = (data.tags || []).includes('armor_pierce');
            const dmgColor = isPierce ? '#60a0ff' : '#e0a060';
            const dmgLabel = isPierce ? 'Armor-Pierce Damage' : 'Damage';
            lines.push(
                `<div class="atip-damage"><span class="atip-stat-label">${dmgLabel}</span>`
                + `<span class="atip-damage-val" style="color:${dmgColor}">${Math.floor(total)}</span></div>`
                + `<div class="atip-damage-breakdown">= ${parts.join(' ')}</div>`
            );
        }

        // ---- Cost/CD/Cast grid ----
        // Phase 2D — show effective cooldown given invested skill points
        // (investedHere was computed at the top of this branch so the
        // damage block could include SP scalings).
        const effCd = (data.baseCooldownMs > 0)
            ? Math.max(500, data.baseCooldownMs - investedHere * (data.cdReductionPerPointMs || 0))
            : 0;
        const rows = [];
        if (data.mpCost > 0)            rows.push(['MP Cost',  `${data.mpCost}`,                    '#a070d8']);
        if (effCd > 0) {
            const cdLabel = (effCd === data.baseCooldownMs)
                ? `${(effCd/1000).toFixed(1)}s`
                : `${(effCd/1000).toFixed(1)}s (base ${(data.baseCooldownMs/1000).toFixed(1)}s)`;
            rows.push(['Cooldown', cdLabel, '#c8a86e']);
        }
        // Cast time mirrors the server's gate: castMs = max(150,
        // baseCastMs − invested × cdReductionPerPointMs / 2). Without
        // this, the tooltip always shows the unreduced base.
        const effCastMs = (data.baseCastMs > 0)
            ? Math.max(150, data.baseCastMs
                - investedHere * Math.floor((data.cdReductionPerPointMs || 0) / 2))
            : 0;
        const castLabel = effCastMs > 0
            ? ((effCastMs === data.baseCastMs)
                ? `${(effCastMs/1000).toFixed(1)}s`
                : `${(effCastMs/1000).toFixed(1)}s (base ${(data.baseCastMs/1000).toFixed(1)}s)`)
            : 'Instant';
        rows.push(['Cast', castLabel, '#b8b0a0']);
        if (rows.length) {
            lines.push('<div class="atip-stats">' +
                rows.map(([l, v, c]) =>
                    `<div class="atip-stat"><span class="atip-stat-label">${l}</span>`
                    + `<span style="color:${c};font-weight:600">${_esc(v)}</span></div>`
                ).join('') +
                '</div>');
        }

        // ---- Skill level + per-level effect (Phase 2D) ----
        if (data.__kind === 'active') {
            const cap = (data.maxSkillPoints && data.maxSkillPoints > 0) ? data.maxSkillPoints : 5;
            const lvl = investedHere;
            const perLevelBits = [];
            if (data.cdReductionPerPointMs > 0) {
                perLevelBits.push(`−${(data.cdReductionPerPointMs/1000).toFixed(1)}s cooldown`);
            }
            // SKILL_POINTS scalings contribute "+coeff per level" toward target.
            if (Array.isArray(data.scalings)) {
                for (const sc of data.scalings) {
                    const stat = String(sc.stat || '').toUpperCase();
                    if (stat !== 'SKILL_POINTS' && stat !== 'SKILLPOINTS' && stat !== 'SP') continue;
                    const tgt = String(sc.target || '?').replace(/_/g, ' ').toLowerCase();
                    perLevelBits.push(`+${sc.coeff} ${tgt}`);
                }
            }
            const perLevel = perLevelBits.length ? perLevelBits.join(' · ') : 'no level effect declared';
            const colour = lvl >= cap ? '#ffd060' : '#ff9020';
            lines.push(
                `<div class="atip-section-header">Skill Level</div>` +
                `<div class="atip-stat" style="margin-bottom:2px">` +
                `<span class="atip-stat-label">Invested</span>` +
                `<span style="color:${colour};font-weight:700">${lvl}/${cap}</span></div>` +
                `<div class="atip-effect-line">Per level: ${_esc(perLevel)}</div>` +
                ((window.__game && (window.__game.availableSkillPoints || 0) > 0 && lvl < cap)
                    ? `<div class="atip-effect-line" style="color:#a0c0a0">Right-click to invest (pool: ${window.__game.availableSkillPoints})</div>`
                    : '')
            );
        }

        // Sum scaling contributions targeting a given upper-cased
        // target (e.g. "HEAL", "STATUS_DURATION_MS", "COUNT"). Mirrors
        // how server-side resolves the total in RealmManagerServer's
        // ability dispatch loops. Returns the raw additive number, not
        // floored — caller decides display precision.
        const sumScalingFor = (targetName) => {
            let acc = 0;
            for (const sc of (data.scalings || [])) {
                if (String(sc.target || '').toUpperCase() !== targetName) continue;
                acc += _scalingContribution(sc, stats, investedHere);
            }
            return acc;
        };
        // Effect targets we've already folded into their effect line, so
        // the "Other scalings" section can skip them. Adding a fold here
        // means a player sees the CURRENT-value number inline and we
        // don't double-list its breakdown below.
        const foldedTargets = new Set();

        // ---- Effects list ----
        if (Array.isArray(data.effects) && data.effects.length) {
            const out = ['<div class="atip-section-header">Effects</div>'];
            for (const e of data.effects) {
                const t = String(e.type || '').toUpperCase();
                if (t === 'PROJECTILE_GROUP') {
                    // Skip: the description already conveys what the ability fires,
                    // and the raw projectileGroupId is meaningless to players.
                } else if (t === 'STATUS_APPLY') {
                    const status = _STATUS_NAMES[String(e.statusId)] || `#${e.statusId}`;
                    // Fold STATUS_DURATION_MS scalings into the displayed
                    // duration so the player sees the actual seconds the
                    // status will land for, not the unmodified base.
                    const baseDurMs = e.baseDurationMs || 0;
                    const durBonusMs = sumScalingFor('STATUS_DURATION_MS');
                    if (durBonusMs > 0) foldedTargets.add('STATUS_DURATION_MS');
                    const totalDurMs = Math.max(0, baseDurMs + durBonusMs);
                    let dur = '';
                    if (totalDurMs > 0) {
                        const same = Math.round(totalDurMs) === Math.round(baseDurMs);
                        dur = same
                            ? ` for <b>${(totalDurMs/1000).toFixed(1)}s</b>`
                            : ` for <b style="color:#7fd17a">${(totalDurMs/1000).toFixed(1)}s</b>`
                                + ` <span style="color:#887868">(base ${(baseDurMs/1000).toFixed(1)}s)</span>`;
                    }
                    const tgt = (e.target || 'TARGET').replace(/_/g, ' ').toLowerCase();
                    out.push(`<div class="atip-effect-line">• Apply <b style="color:#c8a86e">${_esc(status)}</b>${dur} to ${_esc(tgt)}</div>`);
                } else if (t === 'TELEPORT') {
                    out.push(`<div class="atip-effect-line">• Teleport to target</div>`);
                } else if (t === 'HEAL') {
                    // Fold HEAL scalings into the displayed heal value.
                    // Server sums: base + every WIS×coeff and
                    // SP×coeff scaling whose target is "HEAL".
                    const baseHeal = e.baseMagnitude || 0;
                    const healBonus = sumScalingFor('HEAL');
                    if (healBonus > 0) foldedTargets.add('HEAL');
                    const totalHeal = Math.floor(baseHeal + healBonus);
                    const tgt = (e.target || 'SELF').replace(/_/g, ' ').toLowerCase();
                    const same = totalHeal === baseHeal;
                    const valStr = same
                        ? `<b style="color:#7fd17a">${totalHeal}</b>`
                        : `<b style="color:#7fd17a">${totalHeal}</b>`
                            + ` <span style="color:#887868">(base ${baseHeal})</span>`;
                    out.push(`<div class="atip-effect-line">• Heal ${valStr} HP to ${_esc(tgt)}</div>`);
                } else if (t === 'CLEANSE') {
                    const cap = e.baseMagnitude > 0 ? ` up to <b>${e.baseMagnitude}</b>` : '';
                    const tgt = (e.target || 'ALLIES_HIT').replace(/_/g, ' ').toLowerCase();
                    out.push(`<div class="atip-effect-line">• Cleanse status effects on${cap} ${_esc(tgt)}</div>`);
                } else if (t === 'SHIELD') {
                    // Fold SHIELD scalings the same way HEAL is folded.
                    const baseShield = e.baseMagnitude || 0;
                    const shieldBonus = sumScalingFor('SHIELD');
                    if (shieldBonus > 0) foldedTargets.add('SHIELD');
                    const totalShield = Math.floor(baseShield + shieldBonus);
                    const same = totalShield === baseShield;
                    const valStr = same
                        ? `<b style="color:#7fd17a">${totalShield}</b>`
                        : `<b style="color:#7fd17a">${totalShield}</b>`
                            + ` <span style="color:#887868">(base ${baseShield})</span>`;
                    out.push(`<div class="atip-effect-line">• Shield ${valStr} HP</div>`);
                } else if (t === 'REFLECT_PROJECTILE') {
                    out.push(`<div class="atip-effect-line">• Reflect incoming projectile ×${e.damageMul || 1}</div>`);
                } else if (t === 'EMPOWER_NEXT_BASIC') {
                    out.push(`<div class="atip-effect-line">• Empower next basic attack (+${e.baseMagnitude || 50}%)</div>`);
                } else if (t === 'SPAWN_POTIONS') {
                    // Holy Bounty-style: base potion count + COUNT
                    // scalings (typically SP × 1). Server caps at 6 of
                    // each in RealmManagerServer; mirror that here so
                    // the tooltip doesn't promise 7 at 6 invested.
                    const baseCount = e.baseMagnitude || 0;
                    const countBonus = sumScalingFor('COUNT');
                    if (countBonus > 0) foldedTargets.add('COUNT');
                    const perType = Math.min(6, Math.floor(baseCount + countBonus));
                    out.push(`<div class="atip-effect-line">• Drop <b style="color:#7fd17a">${perType}</b> HP + <b style="color:#7fd17a">${perType}</b> MP potions on the ground</div>`);
                } else {
                    out.push(`<div class="atip-effect-line">• ${_esc(t)}</div>`);
                }
            }
            lines.push(out.join(''));
        }

        // ---- Other scalings ----
        // Skip targets that have already been folded into an effect line
        // above (HEAL/STATUS_DURATION_MS/SHIELD/COUNT) and DAMAGE which
        // was folded into the top damage line. What's left here is the
        // breakdown for live-but-not-yet-shown scalings (RADIUS, RANGE,
        // STATUS_MAGNITUDE, etc.) — useful for ability designers but
        // doesn't deceive a player about the action's actual numbers.
        const foldedAll = new Set([...foldedTargets, 'DAMAGE']);
        const otherScalings = (data.scalings || []).filter(sc => !foldedAll.has(String(sc.target || '').toUpperCase()));
        if (otherScalings.length) {
            const out = ['<div class="atip-section-header">Scaling</div>'];
            for (const sc of otherScalings) {
                const contrib = _scalingContribution(sc, stats, investedHere);
                const curve = String(sc.curve || 'LINEAR').toUpperCase();
                const curveStr = curve === 'LINEAR' ? '' : ` <span style="color:#887868">[${curve}]</span>`;
                const statLbl = _isSkillPointStat(sc.stat) ? `SP×${investedHere}` : _statSpan(sc.stat);
                out.push(
                    `<div class="atip-effect-line">• ${statLbl} × ${sc.coeff} → `
                    + `<span style="color:#c8a86e">${_esc(String(sc.target).replace(/_/g, ' '))}</span>`
                    + curveStr
                    + ` <span style="color:#40c040">(current +${contrib.toFixed(2)})</span></div>`
                );
            }
            lines.push(out.join(''));
        }

        // ---- Tag pips ----
        const visibleTags = (data.tags || []).filter(t => t && !t.startsWith('visual_at_self'));
        if (visibleTags.length) {
            lines.push('<div class="atip-tags">' +
                visibleTags.map(t => `<span class="atip-tag-pip">${_esc(t)}</span>`).join('') +
                '</div>');
        }
    } else if (kind === 'passive') {
        if (Array.isArray(data.triggers) && data.triggers.length) {
            for (const trig of data.triggers) {
                const ev = String(trig.event || '').toUpperCase();
                const evLabel = _EVENT_LABEL[ev] || ev;
                lines.push(`<div class="atip-section-header">Trigger</div>`);
                lines.push(`<div class="atip-effect-line"><b style="color:#c8a86e">${_esc(evLabel)}</b></div>`);

                // Conditions (typically proc chance)
                for (const cond of (trig.conditions || [])) {
                    const target = String(cond.target || '').toUpperCase();
                    const contrib = _scalingContribution(cond, stats);
                    if (target === 'PROC_CHANCE') {
                        lines.push(
                            `<div class="atip-effect-line">• Proc chance: `
                            + `<span style="color:#40c040;font-weight:600">${(contrib * 100).toFixed(1)}%</span> `
                            + `<span style="color:#887868">(${_statSpan(cond.stat)} × ${cond.coeff}, capped at ${(cond.cap*100).toFixed(0)}%)</span></div>`
                        );
                    } else {
                        lines.push(`<div class="atip-effect-line">• ${_statSpan(cond.stat)} × ${cond.coeff} → ${target}</div>`);
                    }
                }

                // Effects
                for (const e of (trig.effects || [])) {
                    const t = String(e.type || '').toUpperCase();
                    if (t === 'EMPOWER_NEXT_BASIC') {
                        lines.push(`<div class="atip-effect-line">• Empowered shot: +${e.baseMagnitude || 50}% damage</div>`);
                    } else if (t === 'REFLECT_PROJECTILE') {
                        lines.push(`<div class="atip-effect-line">• Reflect projectile at attacker</div>`);
                    } else {
                        lines.push(`<div class="atip-effect-line">• ${_esc(t)}</div>`);
                    }
                }

                // Scalings — e.g. EMPOWER_FREQUENCY for Arcane Surge
                for (const sc of (trig.scalings || [])) {
                    const target = String(sc.target || '').toUpperCase();
                    const contrib = _scalingContribution(sc, stats);
                    if (target === 'EMPOWER_FREQUENCY') {
                        const N = Math.max(2, 5 - Math.floor(contrib));
                        lines.push(
                            `<div class="atip-effect-line">• Empowered every `
                            + `<b style="color:#40c040">${N}</b> basic attacks `
                            + `<span style="color:#887868">(${_statSpan(sc.stat)} × ${sc.coeff})</span></div>`
                        );
                    } else if (target === 'REFLECT_DAMAGE_MUL') {
                        const total = 1 + contrib;
                        lines.push(
                            `<div class="atip-effect-line">• Reflected damage: `
                            + `<span style="color:#40c040;font-weight:600">×${total.toFixed(2)}</span> `
                            + `<span style="color:#887868">(${_statSpan(sc.stat)} × ${sc.coeff})</span></div>`
                        );
                    } else {
                        lines.push(`<div class="atip-effect-line">• ${_statSpan(sc.stat)} × ${sc.coeff} → ${target} <span style="color:#40c040">(+${contrib.toFixed(2)})</span></div>`);
                    }
                }
            }
        }
    }

    return lines.join('');
}

// Track which ability cell is currently hovered so we can re-render the
// tooltip the moment a SkillPoint change arrives via UpdatePacket.
let _hoveredAbilityCell = null;
let _hoveredAbilityIdx = -1;
let _lastSeenSpStateVersion = -1;

function _onAbilitySlotHover(el, cellIdx) {
    _hoveredAbilityCell = el;
    _hoveredAbilityIdx = cellIdx;
    const tip = _ensureAbilityTooltip();
    const data = el._abilityData || null;
    if (!data) { tip.style.display = 'none'; return; }
    tip.innerHTML = _buildAbilityTooltipHTML(data, cellIdx);
    const rect = el.getBoundingClientRect();
    // Default: above slot, centered. Flip to below if it would clip.
    tip.style.transform = 'translate(-50%, -100%)';
    tip.style.left = `${rect.left + rect.width / 2}px`;
    tip.style.top  = `${rect.top - 6}px`;
    tip.style.display = 'block';
    // Edge-aware flip — if tooltip would clip above the viewport, place below.
    requestAnimationFrame(() => {
        const trect = tip.getBoundingClientRect();
        if (trect.top < 4) {
            tip.style.transform = 'translate(-50%, 0)';
            tip.style.top = `${rect.bottom + 6}px`;
        }
    });
}
function _onAbilitySlotLeave() {
    _hoveredAbilityCell = null;
    _hoveredAbilityIdx = -1;
    const tip = _abilityTipEl;
    if (tip) tip.style.display = 'none';
}

// Globals exposed for the party-panel cells in trade.js — same tooltip,
// rendered with the TEAMMATE's invested level instead of the local one.
window.__showPartyAbilityTooltip = function(abilityData, teammateInvested, ev, teammateStats) {
    if (!abilityData) return;
    const tip = _ensureAbilityTooltip();
    const data = Object.assign({ __kind: 'active' }, abilityData);
    // Stash the teammate's server-broadcast computed stats so
    // _buildAbilityTooltipHTML uses THEM (not the local viewer's stats)
    // when computing scaling contributions. Restored after the build so
    // the local hotbar path's stat lookup isn't perturbed.
    let _restoreGetStats = null;
    if (teammateStats && typeof window !== 'undefined' && window.__game
            && typeof window.__game.getComputedStats === 'function') {
        _restoreGetStats = window.__game.getComputedStats;
        window.__game.getComputedStats = () => teammateStats;
    }
    try {
        // cellIdx is irrelevant when overrideInvested is supplied — the
        // function skips the local hotbarInvested lookup. Pass 1 just so
        // the "Key 1" subtitle doesn't blow up.
        tip.innerHTML = _buildAbilityTooltipHTML(data, 1, teammateInvested | 0);
    } finally {
        if (_restoreGetStats) window.__game.getComputedStats = _restoreGetStats;
    }
    tip.style.display = 'block';
    // Party-panel cells live on the LEFT edge of the HUD. Anchoring the
    // tooltip centered-above-the-cursor (the old behavior) caused the
    // panel to clip off-screen to the left. Anchor it to the RIGHT of
    // the cell instead, with a small gap. Auto-flip below if the cell
    // is near the top of the screen.
    if (ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect) {
        const cellRect = ev.currentTarget.getBoundingClientRect();
        const gap = 10;
        tip.style.transform = 'translate(0, -50%)';
        tip.style.left = (cellRect.right + gap) + 'px';
        tip.style.top  = (cellRect.top + cellRect.height / 2) + 'px';
        requestAnimationFrame(() => {
            const trect = tip.getBoundingClientRect();
            // If clipped on the right, fall back to placing the tooltip
            // ABOVE the cell (still readable, doesn't clip horizontally).
            if (trect.right > window.innerWidth - 8) {
                tip.style.transform = 'translate(0, -100%)';
                tip.style.left = (cellRect.left) + 'px';
                tip.style.top  = (cellRect.top - 6) + 'px';
            }
            // If clipped vertically (cell near top of screen), drop below.
            const t2 = tip.getBoundingClientRect();
            if (t2.top < 4) {
                tip.style.transform = 'translate(0, 0)';
                tip.style.top = (cellRect.bottom + 6) + 'px';
            }
        });
    } else if (ev && typeof ev.clientX === 'number') {
        // Defensive fallback when the caller didn't pass a DOM event.
        tip.style.transform = 'translate(0, -50%)';
        tip.style.left = (ev.clientX + 12) + 'px';
        tip.style.top  = (ev.clientY) + 'px';
    }
};
window.__moveAbilityTooltip = function(ev) {
    // No-op — party tooltip is now anchored to the cell, not the cursor.
    // The mouseenter call positions it once; mousemove shouldn't drag it.
};
window.__hideAbilityTooltip = function() {
    const tip = _abilityTipEl;
    if (tip) tip.style.display = 'none';
};
let _abilityTipEl = null;
function _ensureAbilityTooltip() {
    if (_abilityTipEl) return _abilityTipEl;
    const t = document.createElement('div');
    t.id = 'ability-tooltip';
    t.style.position = 'fixed';
    t.style.pointerEvents = 'none';
    t.style.zIndex = 10001;
    t.style.display = 'none';
    t.style.background = '#1a1218ee';
    t.style.color = '#b8b0a0';
    t.style.border = '1px solid #4a3a58';
    t.style.borderRadius = '6px';
    t.style.padding = '10px 12px';
    t.style.minWidth = '220px';
    t.style.maxWidth = '320px';
    t.style.fontFamily = "'OryxSimplex','Segoe UI',Tahoma,sans-serif";
    t.style.fontSize = '12px';
    t.style.lineHeight = '1.45';
    t.style.boxShadow = '0 6px 16px rgba(0,0,0,0.55)';
    // Inline rule block so the rich classes paint without touching style.css.
    const css = document.createElement('style');
    css.textContent = `
        #ability-tooltip .atip-name { font-weight: bold; font-size: 14px; color: #c8a86e; margin-bottom: 2px; }
        #ability-tooltip .atip-name-passive { color: #b08be8; }
        #ability-tooltip .atip-subtitle { color: #887868; font-size: 11px; margin-bottom: 6px; }
        #ability-tooltip .atip-desc { color: #b8a898; font-style: italic; font-size: 11px;
            margin: 4px 0 8px 0; border-left: 2px solid #3a2a38; padding-left: 6px; }
        #ability-tooltip .atip-damage { display: flex; justify-content: space-between;
            color: #d8c8b0; margin: 4px 0 2px 0; font-size: 12px; }
        #ability-tooltip .atip-damage-val { font-weight: bold; font-size: 13px; }
        #ability-tooltip .atip-damage-breakdown { font-size: 10px; color: #887868; margin-bottom: 6px; padding-left: 4px; }
        #ability-tooltip .atip-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 14px;
            margin-top: 6px; padding-top: 6px; border-top: 1px solid #3a2a38; }
        #ability-tooltip .atip-stat { display: flex; justify-content: space-between; font-size: 11px; }
        #ability-tooltip .atip-stat-label { color: #887868; }
        #ability-tooltip .atip-section-header { color: #c8a86e; font-size: 11px;
            margin-top: 6px; padding-top: 6px; border-top: 1px solid #3a2a38; margin-bottom: 2px; }
        #ability-tooltip .atip-effect-line { font-size: 11px; color: #c0b8a8; padding: 1px 0; }
        #ability-tooltip .atip-tags { display: flex; flex-wrap: wrap; gap: 4px;
            margin-top: 8px; padding-top: 6px; border-top: 1px solid #3a2a38; }
        #ability-tooltip .atip-tag-pip { background: #2a2030; border: 1px solid #4a3a58;
            color: #887868; border-radius: 3px; padding: 1px 5px; font-size: 10px; }
    `;
    document.head.appendChild(css);
    document.body.appendChild(t);
    _abilityTipEl = t;
    return t;
}

/**
 * Repaint the 5 bottom-center hotbar cells with ability icons.
 *   cell 0 = class always-on passive (no click, just hover tooltip)
 *   cells 1..4 = hotbar bindings (keys 1..4)
 * Called whenever inventory updates run.
 *
 * @param {object} ctx  {classModel, abilityData, passiveData, itemData}
 */
export function updateAbilityBar(ctx) {
    if (!_mounted || !ctx || !ctx.classModel) return;
    // Auto-refresh the ability tooltip whenever the SP state version bumps,
    // so investing a point updates the displayed level + effective CD without
    // requiring a mouse-off/mouse-on.
    const spVer = (window.__game && window.__game._spStateVersion) || 0;
    if (spVer !== _lastSeenSpStateVersion && _hoveredAbilityCell) {
        _lastSeenSpStateVersion = spVer;
        const tip = _abilityTipEl;
        const data = _hoveredAbilityCell._abilityData || null;
        if (tip && data && tip.style.display !== 'none') {
            tip.innerHTML = _buildAbilityTooltipHTML(data, _hoveredAbilityIdx);
        }
    } else {
        _lastSeenSpStateVersion = spVer;
    }
    const tree = ctx.classModel.abilityTree;
    const hotbar = (tree && tree.defaultHotbar) || [0, 0, 0, 0];
    const passiveId = (tree && tree.passive) || 0;

    // Cell 0 — class passive (always-on, not pressable).
    const c0 = _hotbarSlotEls[0];
    if (c0) {
        const p = passiveId ? (ctx.passiveData && ctx.passiveData[passiveId]) : null;
        if (p) {
            c0._abilityData = Object.assign({ __kind: 'passive' }, p);
            _paintPassiveNameLabel(c0, p);
            if (!c0._passiveWired) {
                c0._passiveWired = true;
                c0.style.cursor = 'default';
                c0.title = 'Class Passive (always on)';
                c0.addEventListener('mouseenter', () => _onAbilitySlotHover(c0, 0));
                c0.addEventListener('mouseleave', _onAbilitySlotLeave);
            }
        } else {
            c0._abilityData = null;
            _clearAbilityIcon(c0);
        }
    }

    // Cells 1..4 — hotbar bindings (slot 0..3).
    // Always read invested counts fresh — even if the cell is wired, the pip
    // refresh must run every frame so SP investment is reflected immediately.
    const investedArr = (window.__game && window.__game.hotbarInvested) || [0,0,0,0];
    for (let s = 0; s < 4; s++) {
        const el = _hotbarSlotEls[s + 1];
        if (!el) continue;
        const aid = hotbar[s] || 0;
        const ab  = aid ? (ctx.abilityData && ctx.abilityData[aid]) : null;
        if (ab) {
            el._abilityData = Object.assign({ __kind: 'active' }, ab);
            _paintAbilityIcon(el, ab, ctx);
            // Phase 2D — pips reflect invested level / cap. Default cap is 5;
            // ultimates (or any ability that declares it) override via
            // maxSkillPoints in abilities.json.
            const cap = (ab.maxSkillPoints && ab.maxSkillPoints > 0) ? ab.maxSkillPoints : 5;
            _paintHotbarPips(s + 1, investedArr[s] || 0, cap);
            if (!el._abilityWired) {
                el._abilityWired = true;
                el.style.cursor = 'pointer';
                el.title = `Key ${s + 1}`;
                el.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (typeof window.__webclientFireAbilityFromUI === 'function') {
                        window.__webclientFireAbilityFromUI(s);
                    }
                });
                el.addEventListener('contextmenu', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (typeof window.__webclientInvestSkillPoint === 'function') {
                        window.__webclientInvestSkillPoint(s);
                    }
                });
                el.addEventListener('mouseenter', () => _onAbilitySlotHover(el, s + 1));
                el.addEventListener('mouseleave', _onAbilitySlotLeave);
            }
        } else {
            el._abilityData = null;
            _clearAbilityIcon(el);
            _paintHotbarPips(s + 1, 0, 0);
        }
    }
}

/** Render an icon inside a slot div.
 *  Ability sprites use the standard spriteKey/row/col convention (same as
 *  items, enemies, tiles). Falls back to a name-label tile if the sprite
 *  can't be resolved (missing sheet / 0 spriteSize / etc.). */
function _paintAbilityIcon(el, data, _ctx) {
    _clearAbilityIcon(el);
    if (data.spriteKey && typeof window.getItemSpriteUrl === 'function') {
        // getItemSpriteUrl reads spriteKey / row / col / spriteSize /
        // spriteHeight off any object. We pass a synthetic item-like
        // object with itemId set so the function's cache-key + early
        // returns behave correctly.
        const url = window.getItemSpriteUrl({
            itemId:       data.id,
            spriteKey:    data.spriteKey,
            row:          data.row || 0,
            col:          data.col || 0,
            spriteSize:   data.spriteSize || 8,
            spriteHeight: data.spriteHeight || 0,
        });
        if (url) {
            el.style.backgroundImage = `url("${url}")`;
            return;
        }
    }
    // No usable sprite — render the name as a label so the cell isn't blank.
    const label = document.createElement('div');
    label.className = 'ability-cell-label';
    label.textContent = data.name ? data.name.slice(0, 8) : '?';
    label.style.fontSize = '10px';
    label.style.color = '#e8d8b8';
    label.style.textAlign = 'center';
    label.style.lineHeight = el.style.height || '28px';
    label.style.pointerEvents = 'none';
    el.appendChild(label);
}

function _clearAbilityIcon(el) {
    // Remove icon/label children but PRESERVE the cooldown overlay AND the
    // skill-point pip column — repaints happen every UI tick and these are
    // stateful DOM nodes that animate or read from game state independently.
    const children = Array.from(el.childNodes);
    for (const c of children) {
        if (c.classList && c.classList.contains('ability-cd-overlay')) continue;
        if (c.classList && c.classList.contains('ability-sp-pipcol')) continue;
        el.removeChild(c);
    }
}

/** Render the passive's NAME as the slot content (no icon — we don't have
 *  dedicated passive iconography). Multi-line wrap so longer names fit. */
function _paintPassiveNameLabel(el, passive) {
    _clearAbilityIcon(el);
    const label = document.createElement('div');
    label.textContent = passive && passive.name ? passive.name : 'Passive';
    label.style.width = '100%';
    label.style.height = '100%';
    label.style.display = 'flex';
    label.style.alignItems = 'center';
    label.style.justifyContent = 'center';
    label.style.textAlign = 'center';
    label.style.fontSize = '10px';
    label.style.lineHeight = '11px';
    label.style.padding = '2px';
    label.style.color = '#e8d8b8';
    label.style.fontWeight = '600';
    label.style.pointerEvents = 'none';
    label.style.wordBreak = 'break-word';
    label.style.boxSizing = 'border-box';
    el.appendChild(label);
}

// -------------------------------------------------------------------
// panel.hud.equipment hotbar — Phase 2C ABILITY BAR.
// 4 cells, each renders the player's hotbar-bound ability (keys 1..4).
// NOT wired as inv-slots: no inv-tooltip, no drag/drop, no swap. Click + hover
// behavior is added by updateAbilityBar() the first time an ability lands.
// -------------------------------------------------------------------

function _bindHotbarSlots() {
    const root = _panelEls.hotbar;
    const panel = componentOf('panel.hud.equipment');
    if (!root || !panel) return;
    const s = getDisplayScale();
    const cells = gridCells('panel.hud.equipment.grid');
    // Phase 2D — only the first and last cells get an INWARD nudge so the
    // bar has a few pixels of breathing room on each side (HP potion on
    // the left, MP potion on the right). Middle cells stay put so spacing
    // between adjacent cells doesn't change.
    const EDGE_GAP_PX = 6;
    const cellCount = cells.length;
    for (let i = 0; i < cellCount; i++) {
        const cell = cells[i];
        const slot = document.createElement('div');
        slot.className = 'ui-atlas-slot ability-slot';
        slot.dataset.abilitySlot = String(i);
        slot.style.position = 'absolute';
        let offsetPx = 0;
        if (i === 0)            offsetPx =  EDGE_GAP_PX;   // first cell — gap from HP potion
        else if (i === cellCount - 1) offsetPx = -EDGE_GAP_PX; // last cell — gap from MP potion
        slot.style.left = (((cell.x - panel.x) * s) + offsetPx) + 'px';
        slot.style.top  = ((cell.y - panel.y) * s) + 'px';
        slot.style.width  = (cell.w * s) + 'px';
        slot.style.height = (cell.h * s) + 'px';
        // Match the visible "box" appearance of equipment slots: dark
        // maroon background + dark border, like the .inv-slot CSS class.
        // Without these, the ability cells render invisible against the
        // dark world background (chrome panel doesn't supply per-cell
        // backplates — the boxes you see for equipment come from this CSS).
        slot.style.background = '#2a2030';
        slot.style.border = '2px solid #3a2a38';
        slot.style.boxSizing = 'border-box';
        _styleIconHolder(slot);
        root.appendChild(slot);
        _hotbarSlotEls[i] = slot;

        // Cooldown overlay — semi-opaque black anchored to the TOP of the cell,
        // height = remaining/total. Shrinks downward as the cooldown ticks, so
        // the bottom of the cell is revealed first. Pointer-events:none so the
        // overlay never eats clicks. Started hidden; triggerHotbarCooldown()
        // wakes it up.
        const cd = document.createElement('div');
        cd.className = 'ability-cd-overlay';
        cd.style.position = 'absolute';
        cd.style.left = '0';
        cd.style.right = '0';
        cd.style.top = '0';
        cd.style.height = '0';
        cd.style.background = 'rgba(0, 0, 0, 0.65)';
        cd.style.pointerEvents = 'none';
        cd.style.zIndex = '5';
        slot.appendChild(cd);
        _hotbarCdOverlays[i] = cd;

        // Phase 2D — skill-point pips. Stack of small orange squares anchored
        // to the right edge, top-down. We always create the maximum 5 (so the
        // DOM nodes are stable) and let _paintAbilityIcon hide the extras for
        // ult cells. The passive cell (i === 0) doesn't show pips.
        const pipCol = document.createElement('div');
        pipCol.className = 'ability-sp-pipcol';
        pipCol.style.position = 'absolute';
        // Sit INSIDE the cell on the right edge so the pips never escape the
        // cell footprint into the adjacent HUD elements (potion containers).
        pipCol.style.right = '2px';
        pipCol.style.top = '2px';
        pipCol.style.display = 'flex';
        pipCol.style.flexDirection = 'column';
        pipCol.style.gap = '1px';
        pipCol.style.pointerEvents = 'none';
        pipCol.style.zIndex = '6';
        const pipNodes = [];
        for (let p = 0; p < 5; p++) {
            const pip = document.createElement('div');
            pip.className = 'ability-sp-pip';
            pip.style.width = '5px';
            pip.style.height = '5px';
            pip.style.border = '1px solid #2a1a08';
            pip.style.boxSizing = 'border-box';
            pip.style.background = '#3a2a20';  // empty (dark)
            pipCol.appendChild(pip);
            pipNodes.push(pip);
        }
        slot.appendChild(pipCol);
        _hotbarPipCols[i] = pipCol;
        _hotbarPipNodes[i] = pipNodes;
    }
}

// Phase 2D — skill-point pip state per cell (5 cells: 0 = passive, 1..4 = slots).
const _hotbarPipCols = new Array(5).fill(null);
const _hotbarPipNodes = new Array(5).fill(null);

/**
 * Refresh the orange pip column for cell `cellIdx` based on the current
 * invested level + cap. cellIdx 0 (passive) always hides. cellIdx 1..4 show
 * up to {@code cap} pips with {@code invested} filled orange. Pass cap=0 to
 * hide entirely (no ability bound).
 */
function _paintHotbarPips(cellIdx, invested, cap) {
    const col = _hotbarPipCols[cellIdx];
    const pips = _hotbarPipNodes[cellIdx];
    if (!col || !pips) return;
    if (cellIdx === 0 || cap <= 0) {
        col.style.display = 'none';
        return;
    }
    col.style.display = 'flex';
    const max = Math.max(0, Math.min(5, cap));
    for (let i = 0; i < pips.length; i++) {
        if (i >= max) {
            pips[i].style.display = 'none';
            continue;
        }
        pips[i].style.display = 'block';
        pips[i].style.background = (i < invested) ? '#ff9020' : '#3a2a20';
    }
}

// -------------------------------------------------------------------
// Hotbar cooldown overlay state — see _bindHotbarSlots above.
// -------------------------------------------------------------------
const _hotbarCdOverlays = new Array(5).fill(null);  // 0 = passive, 1..4 = slots
// {startMs, totalMs} per hotbar slot index (0..4). Null = not cooling down.
const _hotbarCdState   = new Array(5).fill(null);
let   _hotbarCdLoopRunning = false;

/** Wipe every hotbar cooldown overlay + state entry. Used by the admin
 *  /cdreset command — the server zeros its per-slot cooldowns and broadcasts
 *  "Cooldowns reset" via SYSTEM chat; main.js sniffs that and calls us so the
 *  local CD overlay (and the isHotbarOnCooldown gate that blocks resends)
 *  doesn't keep us locked out. */
export function clearAllHotbarCooldowns() {
    for (let i = 1; i <= 4; i++) {
        _hotbarCdState[i] = null;
        if (_hotbarCdOverlays[i]) _hotbarCdOverlays[i].style.height = '0';
    }
}

/** Returns true if the given hotbar cell (1..4) is currently cooling. Used by
 *  the cast gate so spam-pressing during a cooldown doesn't burn MP / send
 *  packets the server will reject. */
export function isHotbarOnCooldown(slotIdx) {
    if (slotIdx < 1 || slotIdx > 4) return false;
    const st = _hotbarCdState[slotIdx];
    if (!st) return false;
    return (performance.now() - st.startMs) < st.totalMs;
}

/** Start (or restart) a cooldown shade on hotbar cell `slotIdx`. Cell 0 is the
 *  passive cell — we never trigger cooldowns there. Cells 1..4 are the actives.
 *  durationMs: total cooldown duration in milliseconds. */
export function triggerHotbarCooldown(slotIdx, durationMs) {
    if (slotIdx < 1 || slotIdx > 4) return;
    if (!_hotbarCdOverlays[slotIdx]) return;
    if (!durationMs || durationMs <= 0) {
        _hotbarCdState[slotIdx] = null;
        _hotbarCdOverlays[slotIdx].style.height = '0';
        return;
    }
    _hotbarCdState[slotIdx] = { startMs: performance.now(), totalMs: durationMs };
    _hotbarCdOverlays[slotIdx].style.height = '100%';
    if (!_hotbarCdLoopRunning) {
        _hotbarCdLoopRunning = true;
        requestAnimationFrame(_hotbarCdTick);
    }
}

function _hotbarCdTick() {
    const now = performance.now();
    let anyActive = false;
    for (let i = 1; i <= 4; i++) {
        const st = _hotbarCdState[i];
        const ov = _hotbarCdOverlays[i];
        if (!st || !ov) continue;
        const remaining = st.totalMs - (now - st.startMs);
        if (remaining <= 0) {
            _hotbarCdState[i] = null;
            ov.style.height = '0';
        } else {
            ov.style.height = ((remaining / st.totalMs) * 100).toFixed(1) + '%';
            anyActive = true;
        }
    }
    if (anyActive) {
        requestAnimationFrame(_hotbarCdTick);
    } else {
        _hotbarCdLoopRunning = false;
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
        // Phase 1B: ground-loot slot range shifted 20..27 -> 21..28.
        slot.className = 'ui-atlas-slot inv-slot loot-slot';
        slot.dataset.invIdx = String(21 + i);
        slot.dataset.slotIdx = String(21 + i);
        slot.style.position = 'absolute';
        slot.style.left = ((cell.x - panel.x) * s) + 'px';
        slot.style.top  = ((cell.y - panel.y) * s) + 'px';
        slot.style.width  = (cell.w * s) + 'px';
        slot.style.height = (cell.h * s) + 'px';
        _styleIconHolder(slot);
        _wireSlotInteractions(slot, 21 + i);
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
        // Party members — own atlas chrome stacked ABOVE nearby. Same
        // overflow/position tweaks so the chrome holds the content snugly.
        { srcId: 'party-section',     panelRef: 'party',
          tweaks: { position: 'absolute', top: '8px', bottom: '8px',
                    left: '8px', right: '8px',
                    margin: '0', pointerEvents: 'auto', fontSize: '11px',
                    overflowY: 'auto', overflowX: 'hidden',
                    background: 'transparent', border: 'none', padding: '0' } },
        // Nearby-players list — fills the small panel between playerInfo and chat.
        { srcId: 'nearby-section',    panelRef: 'nearby',
          tweaks: { position: 'absolute', top: '8px', bottom: '8px',
                    left: '8px', right: '8px',
                    margin: '0', pointerEvents: 'auto', fontSize: '11px',
                    overflowY: 'auto', overflowX: 'hidden',
                    background: 'transparent', border: 'none', padding: '0' } },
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
    // "STR 91 +16" doesn't get clipped on the rightmost column.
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
        if (typeof window.onSlotRightClick === 'function') window.onSlotRightClick(invIdx, item, e);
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
