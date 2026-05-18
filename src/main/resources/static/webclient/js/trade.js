// Trade system and nearby players UI module
import { PacketWriters, PacketId } from './codec.js';
import { GameRenderer } from './renderer.js';
import { CLASS_NAMES as GAME_CLASS_NAMES } from './game.js';
import { setPartyPanelVisible } from './ui-widgets.js';

// Track trade-related UI state
let tradeRequestFrom = null; // Name of player who sent us a trade request

export function initTradeUI(game, network, addChatMessage, invalidateUI) {
    network.on(PacketId.REQUEST_TRADE, (data) => {
        game.handleRequestTrade(data);
        tradeRequestFrom = data.requestingPlayerName;
        showTradeRequestPopup(data.requestingPlayerName, network, game, addChatMessage);
    });

    network.on(PacketId.ACCEPT_TRADE, (data) => {
        // If the server is closing a trade (accepted=false), defer the
        // actual game-state mutation by 1 second so both clients see
        // the dual-CONFIRMED state before the overlay clears. We still
        // hide the request popup + log the message immediately. Mirrors
        // the native client's PlayerUI.scheduleTradeOverlayClose.
        if (!data.accepted && game.isTrading) {
            const closingPartner = game.tradePartnerName;
            tradeRequestFrom = null;
            hideTradeRequestPopup();
            // Mark "trade closing" so the overlay's status renderer can
            // show 'CONFIRMED' on both sides for the held second even if
            // the server's last UpdateTradePacket hasn't landed yet.
            game._tradeClosingAt = Date.now();
            setTimeout(() => {
                game._tradeClosingAt = 0;
                game.handleAcceptTrade(data);
                invalidateUI();
                addChatMessage('SYSTEM', closingPartner
                        ? `Trade ended with ${closingPartner}.`
                        : 'Trade ended.');
            }, 1000);
            return;
        }
        game.handleAcceptTrade(data);
        tradeRequestFrom = null;
        hideTradeRequestPopup();
        invalidateUI();
        if (data.accepted) {
            addChatMessage('SYSTEM', `Trade started with ${game.tradePartnerName}`);
        } else {
            addChatMessage('SYSTEM', 'Trade ended.');
        }
    });

    network.on(PacketId.UPDATE_TRADE, (data) => {
        game.handleUpdateTrade(data);
        invalidateUI();
    });

    network.on(PacketId.UPDATE_TRADE_SELECTION, (data) => {
        game.handleUpdateTradeSelection(data);
        invalidateUI();
    });
}

// --- Trade Request Popup ---
function showTradeRequestPopup(fromName, network, game, addChatMessage) {
    hideTradeRequestPopup();
    const popup = document.createElement('div');
    popup.id = 'trade-request-popup';
    popup.innerHTML = `
        <div class="trade-popup-content">
            <p><strong>${escHtml(fromName)}</strong> wants to trade</p>
            <div class="trade-popup-buttons">
                <button class="trade-popup-btn accept">Accept</button>
                <button class="trade-popup-btn decline">Decline</button>
            </div>
        </div>
    `;
    // Append to HUD sidebar (below inventory/player list) instead of
    // game-screen center, so it doesn't block the character view.
    const hud = document.getElementById('hud');
    if (hud) {
        hud.appendChild(popup);
    } else {
        document.getElementById('game-screen').appendChild(popup);
    }

    popup.querySelector('.accept').onclick = () => {
        // Block trading for demo/guest accounts
        const localPlayer = game.players.get(game.playerId);
        if (localPlayer && localPlayer.chatRole === 'demo') {
            addChatMessage('SYSTEM', 'Guest accounts cannot trade');
            hideTradeRequestPopup();
            return;
        }
        network.send(PacketWriters.command(game.playerId, 3,
            JSON.stringify({ command: 'accept', args: [] })));
        hideTradeRequestPopup();
    };
    popup.querySelector('.decline').onclick = () => {
        network.send(PacketWriters.command(game.playerId, 3,
            JSON.stringify({ command: 'decline', args: [] })));
        hideTradeRequestPopup();
    };

    // Auto-dismiss after 15 seconds (matches server TTL)
    setTimeout(() => hideTradeRequestPopup(), 15000);
}

function hideTradeRequestPopup() {
    const el = document.getElementById('trade-request-popup');
    if (el) el.remove();
    tradeRequestFrom = null;
}

// --- Nearby Players List with Tooltips and Context Menu ---
// Reuse the canonical class list from game.js (which includes Ninja at
// id 13). The local copy we used to maintain here was stale and showed
// 'Unknown' for any player with classId >= 13.
const CLASS_NAMES = GAME_CLASS_NAMES;
let lastNearbyUpdate = 0;
let contextMenuPlayer = null;

// In-memory map of pid -> player object. Refreshed on every
// updateNearbyPlayers() call and consulted by the delegated event
// handlers below. We can't close over `p` inside per-entry listeners
// because the listeners survive across rebuilds — so resolve the
// player fresh from this map at event time.
let _nearbyById = new Map();
let _nearbyDeps = null; // { game, network, renderer, addChatMessage }
let _nearbyDelegationWired = false;

export function updateNearbyPlayers(game, network, renderer, addChatMessage) {
    const now = Date.now();
    if (now - lastNearbyUpdate < 500) return;
    lastNearbyUpdate = now;

    const container = document.getElementById('nearby-players');
    if (!container) return;

    _nearbyDeps = { game, network, renderer, addChatMessage };

    // Phase 4 — render the party section above the nearby list (idempotent).
    _renderPartySection(game, network, addChatMessage);

    // Collect party member ids so we can exclude them from the nearby list
    // (they have their own dedicated section above).
    const partyIds = new Set();
    const partyMembers = Array.isArray(game.partyMembers) ? game.partyMembers : [];
    for (const m of partyMembers) {
        if (m && m.playerId != null) partyIds.add(String(m.playerId));
    }

    const nearbyAll = game.getNearbyPlayers(16);
    const nearby = nearbyAll.filter(p => {
        const pid = String(p.id != null ? p.id : p.shortId);
        return !partyIds.has(pid);
    });
    _nearbyById.clear();
    for (const p of nearby) {
        _nearbyById.set(String(p.id != null ? p.id : p.shortId), p);
    }

    // Wire delegated hover/click handlers ONCE on the container. Since
    // updateNearbyPlayers rebuilds the entry DOM every 500ms (replacing
    // children), per-entry listeners would either get blown away or
    // become stale closures over a player snapshot from 500ms ago.
    // Container delegation is rebuild-proof and always sees the latest
    // player object via _nearbyById.
    if (!_nearbyDelegationWired) {
        _wireNearbyDelegation(container);
        _nearbyDelegationWired = true;
    }

    if (nearby.length === 0) {
        container.innerHTML = '<span style="color:#665848;font-size:10px">No players nearby</span>';
        return;
    }

    // Diff entries by pid so the <canvas> class sprites don't flicker
    // every refresh tick.
    const existing = new Map();
    for (const child of Array.from(container.children)) {
        if (child.dataset && child.dataset.pid) existing.set(child.dataset.pid, child);
    }

    container.innerHTML = '';
    for (const p of nearby) {
        const pid = String(p.id != null ? p.id : p.shortId);
        let entry = existing.get(pid);
        if (!entry) {
            entry = document.createElement('div');
            entry.className = 'nearby-player';
            entry.dataset.pid = pid;

            const cnv = document.createElement('canvas');
            cnv.className = 'np-icon';
            cnv.width = 32;
            cnv.height = 32;
            entry.appendChild(cnv);

            const nameSpan = document.createElement('span');
            nameSpan.className = 'np-name';
            entry.appendChild(nameSpan);
        }

        const cnv = entry.querySelector('.np-icon');
        const nameSpan = entry.querySelector('.np-name');
        if (cnv && typeof window.drawClassIcon === 'function') {
            const classId = p.classId || 0;
            const dyeId = p.dyeId || 0;
            const key = classId + ':' + dyeId;
            if (cnv.dataset.lastKey !== key) {
                cnv.dataset.lastKey = key;
                window.drawClassIcon(cnv, classId, dyeId);
            }
        }
        if (nameSpan) {
            const name = (p.name || CLASS_NAMES[p.classId || 0] || '?').substring(0, 14);
            nameSpan.textContent = name;
            nameSpan.style.color = GameRenderer.getNameColorCSS(p.chatRole);
            nameSpan.style.fontWeight = (p.chatRole === 'sysadmin' || p.chatRole === 'admin')
                ? '700' : '600';
        }
        container.appendChild(entry);
    }
}

// Phase 4 — party section.
// Renders the "Players In Party" list above the nearby list. Mirrors the
// .nearby-player row styling so the panel feels consistent. Gold-highlights
// names so party members are visually distinct. Idempotent — rebuilds the
// list each refresh tick so HP/MP updates from PartyUpdatePacket land here
// without extra plumbing.

let _partyLeaveWired = false;
let _partySectionMissingLogged = false;
let _lastPartyVisible = false;
let _lastPartyDiagAt = 0;
// Tracks the DOM-affecting "shape" of the last party render. Used to skip
// full rebuilds when only HP/MP/cooldown VALUES changed — those are
// patched in place to avoid the rebuild-induced overlay flicker.
let _lastPartyShapeKey = '';

function _renderPartySection(game, network, addChatMessage) {
    const section = document.getElementById('party-section');
    const list = document.getElementById('party-players');
    const countEl = document.getElementById('party-count');
    const leaveBtn = document.getElementById('party-leave-btn');
    if (!section || !list || !countEl) {
        if (!_partySectionMissingLogged) {
            _partySectionMissingLogged = true;
            console.warn('[PARTY] DOM nodes missing — section=', !!section,
                         ' list=', !!list, ' count=', !!countEl);
        }
        return;
    }

    const members = Array.isArray(game.partyMembers) ? game.partyMembers : [];
    // Atlas chrome wrapping #party-section — toggle by direct ID lookup so
    // we never depend on a module-import resolving. Falls back gracefully
    // before the sprite-HUD has mounted (atlasPanel == null → no-op).
    const atlasPanel = document.getElementById('ui-atlas-hud-party');
    if (!game.partyId || members.length === 0) {
        if (_lastPartyVisible) console.log('[PARTY] hide — partyId=', game.partyId, ' members=', members.length);
        _lastPartyVisible = false;
        section.style.display = 'none';
        list.innerHTML = '';
        _lastPartyShapeKey = '';
        if (atlasPanel && atlasPanel.style.display !== 'none') {
            atlasPanel.style.setProperty('display', 'none', 'important');
            // Trigger re-flow so #nearby slides up under playerInfo.
            window.dispatchEvent(new Event('resize'));
        }
        return;
    }
    if (!_lastPartyVisible) console.log('[PARTY] show — partyId=', game.partyId, ' members=', members.length);
    _lastPartyVisible = true;
    section.style.setProperty('display', 'block', 'important');
    section.style.setProperty('visibility', 'visible', 'important');
    countEl.textContent = members.length + '/4';
    if (atlasPanel && atlasPanel.style.display === 'none') {
        atlasPanel.style.setProperty('display', 'block', 'important');
        window.dispatchEvent(new Event('resize'));
    }
    // Diagnostic — log the *post-apply* computed style every ~2s while the
    // party is active so we can see if anything else hides the element.
    const _now = Date.now();
    if (!_lastPartyDiagAt || _now - _lastPartyDiagAt > 2000) {
        _lastPartyDiagAt = _now;
        const cs = window.getComputedStyle(section);
        const rect = section.getBoundingClientRect();
        console.log('[PARTY] post-show — partyId=', game.partyId,
                    ' members=', members.length,
                    ' inlineDisplay=', section.style.display,
                    ' computedDisplay=', cs.display,
                    ' computedVisibility=', cs.visibility,
                    ' rect=', Math.round(rect.x) + ',' + Math.round(rect.y) +
                              ' ' + Math.round(rect.width) + 'x' + Math.round(rect.height),
                    ' parentId=', section.parentElement && section.parentElement.id);
    }

    if (!_partyLeaveWired && leaveBtn) {
        _partyLeaveWired = true;
        leaveBtn.addEventListener('click', () => {
            if (!game.playerId) return;
            network.send(PacketWriters.command(game.playerId, 3,
                JSON.stringify({ command: 'party', args: ['leave'] })));
            if (addChatMessage) addChatMessage('SYSTEM', 'Leaving party…');
        });
    }

    // Build a "shape key" from data that affects DOM STRUCTURE (which
    // rows exist, which slot has which ability, who's in which realm).
    // HP/MP/cooldown VALUES are intentionally NOT in the key — those
    // mutate frequently and are patched in-place by the bar/rAF updates
    // below. Without this guard the full panel rebuilt every game tick,
    // which is why the cooldown overlays flashed: each rebuild reset the
    // overlay height to 0 for one frame before the rAF ticker corrected
    // it on the next.
    const shapeBits = [String(game.partyId)];
    for (const m of members) {
        if (!m) continue;
        const hb = Array.isArray(m.hotbarBindings) ? m.hotbarBindings.join('-') : '0-0-0-0';
        const inv = Array.isArray(m.hotbarInvested) ? m.hotbarInvested.join('-') : '0-0-0-0';
        shapeBits.push(m.playerId + ':' + m.classId + ':' + hb + ':' + inv + ':' + (m.realmId || 0));
    }
    const shapeKey = shapeBits.join('|');
    const sameShape = (_lastPartyShapeKey === shapeKey);
    _lastPartyShapeKey = shapeKey;

    // Same shape — just patch live values (HP/MP bars + cooldown packet
    // data on each cell) without touching the DOM tree.
    if (sameShape && list.children.length > 0) {
        _patchPartyMemberRows(game, members);
        _ensurePartyCooldownTicker();
        return;
    }

    list.innerHTML = '';
    for (const m of members) {
        if (!m || m.playerId === game.playerId) continue; // skip self
        const row = document.createElement('div');
        row.className = 'nearby-player party-player';
        row.dataset.pid = String(m.playerId);
        // gold-tinted background so party rows pop against the nearby list
        row.style.background = 'rgba(60,48,18,0.45)';

        const cnv = document.createElement('canvas');
        cnv.className = 'np-icon';
        cnv.width = 32;
        cnv.height = 32;
        if (typeof window.drawClassIcon === 'function') {
            window.drawClassIcon(cnv, m.classId || 0, 0);
        }
        row.appendChild(cnv);

        const nameWrap = document.createElement('div');
        nameWrap.style.cssText = 'display:flex;flex-direction:column;gap:1px;flex:1;min-width:0';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'np-name';
        nameSpan.textContent = (m.name || '?').substring(0, 14);
        nameSpan.style.color = '#fff0a0';
        nameSpan.style.fontWeight = '700';
        nameWrap.appendChild(nameSpan);

        // HP + MP mini bars
        const hpPct = m.maxHealth > 0 ? Math.max(0, Math.min(100, (m.health / m.maxHealth) * 100)) : 0;
        const mpPct = m.maxMana > 0 ? Math.max(0, Math.min(100, (m.mana / m.maxMana) * 100)) : 0;
        const bars = document.createElement('div');
        bars.style.cssText = 'display:flex;flex-direction:column;gap:1px;width:100%';
        bars.innerHTML =
            `<div style="position:relative;height:5px;background:#2a1010;border:1px solid #3a2020">` +
            `<div style="position:absolute;left:0;top:0;bottom:0;background:#c81030;width:${hpPct}%"></div></div>` +
            `<div style="position:relative;height:4px;background:#101020;border:1px solid #2a2050">` +
            `<div style="position:absolute;left:0;top:0;bottom:0;background:#5070ff;width:${mpPct}%"></div></div>`;
        nameWrap.appendChild(bars);

        // Ability cooldown strip — 4 mini icons under the HP/MP bars showing
        // each hotbar slot's current cooldown. cdEnd is an epoch-millis from
        // the server; the live tick loop (_paintPartyCooldowns) recomputes
        // remaining fraction each frame so the dark overlay drains smoothly
        // between the 0.5s PartyUpdatePacket refreshes.
        const cdStrip = document.createElement('div');
        cdStrip.className = 'party-cd-strip';
        cdStrip.style.cssText = 'display:flex;gap:2px;margin-top:2px';
        const bindings = Array.isArray(m.hotbarBindings) ? m.hotbarBindings : [];
        const cdEnds   = Array.isArray(m.abilityCooldownEnds) ? m.abilityCooldownEnds : [];
        const teammateInvested = Array.isArray(m.hotbarInvested) ? m.hotbarInvested : [0,0,0,0];
        // Server-broadcast computed stats for this party member. Used by
        // the ability hover tooltip so stat-scaled damage (STR/DEX/VIT/etc)
        // reflects the OWNER's real numbers — matching what they see on
        // their own hotbar — instead of the local viewer's stats.
        const teammateStats = m.stats || null;
        for (let i = 0; i < 4; i++) {
            const cell = document.createElement('div');
            cell.className = 'party-cd-cell';
            cell.style.cssText = 'position:relative;width:18px;height:18px;background:#1a1208;border:1px solid #3a2a18;image-rendering:pixelated;background-size:contain;background-repeat:no-repeat;background-position:center;cursor:help';
            const aid = bindings[i] || 0;
            const ab  = aid && game.abilityData ? game.abilityData[aid] : null;
            if (ab && ab.spriteKey && typeof window.getItemSpriteUrl === 'function') {
                const url = window.getItemSpriteUrl({
                    itemId:       ab.id,
                    spriteKey:    ab.spriteKey,
                    row:          ab.row || 0,
                    col:          ab.col || 0,
                    spriteSize:   ab.spriteSize || 8,
                    spriteHeight: ab.spriteHeight || 0,
                });
                if (url) cell.style.backgroundImage = `url("${url}")`;
            }
            const overlay = document.createElement('div');
            overlay.className = 'party-cd-overlay';
            // Compute the cooldown fill height INLINE so the overlay paints
            // at the correct value on the very first frame after the DOM
            // is rebuilt. Without this, the rebuild-rate path was setting
            // height: 0%, the rAF ticker corrected to e.g. 60% on the next
            // frame, and the overlay visibly flashed every refresh tick.
            const baseCd = (ab && ab.baseCooldownMs) ? ab.baseCooldownMs : 0;
            // cdEnds is r.readLongArray() → BigInt[]. Coerce to Number BEFORE
            // any arithmetic — `BigInt > Date.now()` throws "Cannot mix BigInt
            // and other types", which hard-crashed the joining player as soon
            // as the first PartyUpdatePacket carrying another member's cooldown
            // data landed. epoch-ms fits safely in a Number for ~285k years,
            // so Number() loses no precision here.
            const cdEnd  = cdEnds[i] != null ? Number(cdEnds[i]) : 0;
            let initialPct = 0;
            if (baseCd > 0 && cdEnd > Date.now()) {
                const remaining = Math.min(cdEnd - Date.now(), baseCd);
                initialPct = Math.max(0, Math.min(100, (remaining / baseCd) * 100));
            }
            overlay.style.cssText = 'position:absolute;left:0;right:0;top:0;background:rgba(0,0,0,0.65);height:' + initialPct + '%;pointer-events:none';
            cell.appendChild(overlay);
            cell.dataset.cdEnd  = String(cdEnd);
            cell.dataset.baseCd = String(baseCd);
            // Hover the teammate's ability slot — opens the SAME ability
            // tooltip the player sees on their own hotbar, but rendered
            // against the TEAMMATE's invested level so the damage / scaling /
            // effective CD shown is accurate to what that player would do.
            if (ab && typeof window.__showPartyAbilityTooltip === 'function') {
                const teammateInv = teammateInvested[i] || 0;
                cell.addEventListener('mouseenter', (ev) => {
                    window.__showPartyAbilityTooltip(ab, teammateInv, ev, teammateStats);
                });
                cell.addEventListener('mousemove', (ev) => {
                    if (typeof window.__moveAbilityTooltip === 'function') window.__moveAbilityTooltip(ev);
                });
                cell.addEventListener('mouseleave', () => {
                    if (typeof window.__hideAbilityTooltip === 'function') window.__hideAbilityTooltip();
                });
            }
            cdStrip.appendChild(cell);
        }
        nameWrap.appendChild(cdStrip);
        row.appendChild(nameWrap);

        // Dim if member is in a different realm.
        const sameRealm = !game.realmId || !m.realmId || m.realmId === game.realmId;
        row.style.opacity = sameRealm ? '1.0' : '0.55';

        list.appendChild(row);
    }
    _ensurePartyCooldownTicker();
}

// rAF loop that drains the dark overlay on every .party-cd-cell smoothly
// between server-side party refreshes. Started lazily on first party render
// and never torn down — costs ~4 cells × 4 members per frame.
let _partyCdTickerStarted = false;
// Patch live values (HP/MP bar widths, party-cd-cell dataset cooldown
// end-times, realm-dim opacity) on the EXISTING rows without touching
// the DOM tree. Called every refresh when the party "shape" hasn't
// changed — see _lastPartyShapeKey above.
function _patchPartyMemberRows(game, members) {
    const list = document.getElementById('party-players');
    if (!list) return;
    const rows = list.querySelectorAll('.party-player');
    let rowIdx = 0;
    for (const m of members) {
        if (!m || m.playerId === game.playerId) continue;
        const row = rows[rowIdx++];
        if (!row) continue;
        // HP / MP bars — width % only. innerHTML of `bars` is the second
        // child of nameWrap (first is the name span). Walk the bar fill
        // children directly.
        const fills = row.querySelectorAll('.party-player div[style*="background:#c81030"], ' +
                                            '.party-player div[style*="background:#5070ff"]');
        const hpPct = m.maxHealth > 0 ? Math.max(0, Math.min(100, (m.health / m.maxHealth) * 100)) : 0;
        const mpPct = m.maxMana   > 0 ? Math.max(0, Math.min(100, (m.mana   / m.maxMana)   * 100)) : 0;
        if (fills.length >= 2) {
            fills[0].style.width = hpPct + '%';
            fills[1].style.width = mpPct + '%';
        }
        // Cooldown cell data — feed the rAF ticker fresh end-times. The
        // ticker recomputes overlay height from these every frame so we
        // don't touch the overlay element directly here.
        const cells = row.querySelectorAll('.party-cd-cell');
        const cdEnds = Array.isArray(m.abilityCooldownEnds) ? m.abilityCooldownEnds : [];
        for (let i = 0; i < cells.length; i++) {
            const c = cells[i];
            // Coerce BigInt → Number before stringifying; parseFloat reads it
            // back in _ensurePartyCooldownTicker.
            c.dataset.cdEnd = String(cdEnds[i] != null ? Number(cdEnds[i]) : 0);
        }
        // Realm-dim opacity.
        const sameRealm = !game.realmId || !m.realmId || m.realmId === game.realmId;
        row.style.opacity = sameRealm ? '1.0' : '0.55';
    }
}

function _ensurePartyCooldownTicker() {
    if (_partyCdTickerStarted) return;
    _partyCdTickerStarted = true;
    const tick = () => {
        const now = Date.now();
        document.querySelectorAll('.party-cd-cell').forEach(cell => {
            const end  = parseFloat(cell.dataset.cdEnd) || 0;
            const base = parseFloat(cell.dataset.baseCd) || 0;
            const overlay = cell.querySelector('.party-cd-overlay');
            if (!overlay) return;
            if (end <= now || base <= 0) {
                overlay.style.height = '0%';
                return;
            }
            const remaining = Math.min(end - now, base);
            const pct = Math.max(0, Math.min(100, (remaining / base) * 100));
            overlay.style.height = pct + '%';
        });
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

function _wireNearbyDelegation(container) {
    // mouseover/mouseout (which bubble) instead of mouseenter/mouseleave
    // (which don't) — needed for delegation. We track which entry the
    // pointer is currently inside and only fire show/hide on transitions.
    let currentEntry = null;
    container.addEventListener('mouseover', (e) => {
        const entry = e.target.closest('.nearby-player');
        if (!entry || entry === currentEntry) return;
        currentEntry = entry;
        const p = _nearbyById.get(entry.dataset.pid);
        if (p && _nearbyDeps) {
            showPlayerTooltip(p, _nearbyDeps.game, _nearbyDeps.renderer, entry);
        }
    });
    container.addEventListener('mouseout', (e) => {
        const entry = e.target.closest('.nearby-player');
        // relatedTarget may be inside the same entry (e.g. moving from
        // canvas to span) — ignore those internal moves.
        const to = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.nearby-player');
        if (entry && to !== entry) {
            currentEntry = null;
            hidePlayerTooltip();
        }
    });
    container.addEventListener('click', (e) => {
        const entry = e.target.closest('.nearby-player');
        if (!entry) return;
        e.stopPropagation();
        const p = _nearbyById.get(entry.dataset.pid);
        if (p && _nearbyDeps) {
            showPlayerContextMenu(e, p, entry, _nearbyDeps.game,
                    _nearbyDeps.network, _nearbyDeps.addChatMessage);
        }
    });
}

// --- Player Tooltip (on hover) ---
function showPlayerTooltip(player, game, renderer, anchorEl) {
    hidePlayerTooltip();
    const tip = document.createElement('div');
    tip.id = 'player-tooltip';

    const cls = CLASS_NAMES[player.classId || 0] || 'Unknown';
    const hp = player.health != null ? player.health : '?';
    const maxHp = player.maxHealth || player.stats?.hp || '?';
    const mp = player.mana != null ? player.mana : (player.stats?.mp || '?');
    const maxMp = player.maxMana || player.stats?.mp || '?';
    // Level: derive from broadcast experience. UpdatePacket carries
    // experience for every player so this is correct for nearby players,
    // not just self.
    let level = '?';
    try {
        if (player.experience != null && typeof game.getPlayerLevel === 'function') {
            level = game.getPlayerLevel(player.experience);
        }
    } catch (e) { /* leave as ? */ }

    const nameColor = GameRenderer.getNameColorCSS(player.chatRole);
    const roleBadge = player.chatRole && player.chatRole !== ''
        ? `<span class="tooltip-role" style="color:${nameColor}">[${escHtml(player.chatRole)}]</span>`
        : '';

    // 4-slot equipment strip wrapped in panel.hud.equipment chrome (the
    // small horizontal 4-slot bar in the atlas). The chrome is mounted
    // by ui-widgets._mountEquipPanelInTooltip so the same sprite art
    // matches the bottom-center hotbar visually.
    // Build the equipment row using <img> elements (same approach as
    // the local-player inventory in createSlot). The previous version
    // used inline background-image on a <div> and rendered nothing for
    // remote players — the empty-slot path of NetGameItem ships
    // itemId=0 over the wire (the framework's primitive-int default,
    // not -1), so getItemSpriteUrl was being called for a sentinel
    // item that has no itemData entry, returning null. Skipping
    // itemId<=0 here (matches createSlot's `>= 0` but excludes 0
    // since that's the empty sentinel) reliably renders empty cells
    // for unequipped slots and the actual sprite for equipped items.
    let equipCellsHtml = '';
    const equipImgs = []; // {idx, item} pairs we'll wire after innerHTML below
    // Phase 1B: 5 equipment slots
    for (let i = 0; i < 5; i++) {
        const it = (Array.isArray(player.inventory) && player.inventory[i]) || null;
        const isReal = it && typeof it.itemId === 'number' && it.itemId > 0;
        if (isReal) {
            const def = game.itemData ? game.itemData[it.itemId] : null;
            const name = (def && def.name) || '#' + it.itemId;
            // Tier badge mirrors the inventory slot's `.item-tier`.
            const tierHtml = (it.tier != null && it.tier >= 0)
                ? `<span class="tooltip-equip-tier tier-${Math.min(it.tier, 5)}">T${it.tier}</span>`
                : '';
            equipCellsHtml += `<div class="tooltip-equip-cell" title="${escHtml(name)}"`
                + ` data-equip-idx="${i}">${tierHtml}</div>`;
            equipImgs.push({ idx: i, item: it });
        } else {
            equipCellsHtml += `<div class="tooltip-equip-cell tooltip-equip-empty"></div>`;
        }
    }

    tip.innerHTML = `
        <div class="tooltip-header">
          <div class="tooltip-name" style="color:${nameColor}">${escHtml(player.name || cls)}</div>
          ${roleBadge}
        </div>
        <div class="tooltip-class">Lv ${level} ${cls}</div>
        <div class="tooltip-stat tooltip-hp">HP: ${hp}/${maxHp}</div>
        <div class="tooltip-stat tooltip-mp">MP: ${mp}/${maxMp}</div>
        <div class="tooltip-equip-strip">${equipCellsHtml}</div>
    `;
    // After innerHTML is committed, attach actual <img> elements per
    // populated equipment cell. Doing it post-innerHTML lets us reuse
    // window.getItemSpriteUrl (returns a data URL) without smuggling
    // it through the HTML string and risking quote/escape issues.
    if (equipImgs.length) {
        const strip = tip.querySelector('.tooltip-equip-strip');
        for (const { idx, item } of equipImgs) {
            const cell = strip ? strip.querySelector(`[data-equip-idx="${idx}"]`) : null;
            if (!cell) continue;
            const url = (typeof window.getItemSpriteUrl === 'function')
                ? window.getItemSpriteUrl(item) : null;
            if (!url) continue;
            const img = document.createElement('img');
            img.src = url;
            img.style.cssText = 'width:100%;height:100%;image-rendering:pixelated;'
                + 'position:absolute;inset:2px;width:calc(100% - 4px);height:calc(100% - 4px);';
            cell.appendChild(img);
        }
    }
    // Append to body so we never get clipped by an overflow:hidden
    // ancestor (the nearby sprite chrome panel would otherwise hide
    // tooltips that extend past its right edge).
    document.body.appendChild(tip);
    if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        tip.style.position = 'fixed';
        // After the tooltip is in the DOM we know its width — flip to
        // the LEFT side of the entry if there isn't room on the right
        // (nearby panel is on the LEFT column of the HUD, so right is
        // usually fine, but defensive against window resizes).
        const tipW = tip.getBoundingClientRect().width;
        const spaceRight = window.innerWidth - r.right - 8;
        if (spaceRight >= tipW) {
            tip.style.left = (r.right + 8) + 'px';
        } else {
            tip.style.left = Math.max(8, r.left - tipW - 8) + 'px';
        }
        tip.style.top = r.top + 'px';
        tip.style.right = 'auto';
        tip.style.bottom = 'auto';
    }
}

function hidePlayerTooltip() {
    const el = document.getElementById('player-tooltip');
    if (el) el.remove();
}

// --- Context Menu (on click) ---
function showPlayerContextMenu(event, player, anchorEl, game, network, addChatMessage) {
    hideContextMenu();
    const menu = document.createElement('div');
    menu.id = 'player-context-menu';

    const name = player.name || 'Player';
    const nameColor = GameRenderer.getNameColorCSS(player.chatRole);
    menu.innerHTML = `
        <div class="ctx-header" style="color:${nameColor}">${escHtml(name)}</div>
        <div class="ctx-option" data-action="trade">Trade with ${escHtml(name)}</div>
        <div class="ctx-option" data-action="tp">Teleport to ${escHtml(name)}</div>
        <div class="ctx-option" data-action="party-invite" style="color:#fff0a0">Invite to Party</div>
    `;

    // Append to body and position next to the clicked entry. Tooltip
    // hides on click so the menu lands cleanly to the entry's right.
    document.body.appendChild(menu);
    const r = anchorEl ? anchorEl.getBoundingClientRect() : null;
    menu.style.position = 'fixed';
    if (r) {
        const menuRect = menu.getBoundingClientRect();
        const spaceRight = window.innerWidth - r.right - 8;
        if (spaceRight >= menuRect.width) {
            menu.style.left = (r.right + 8) + 'px';
        } else {
            menu.style.left = Math.max(8, r.left - menuRect.width - 8) + 'px';
        }
        menu.style.top = r.top + 'px';
    } else {
        menu.style.left = (event.clientX + 4) + 'px';
        menu.style.top  = (event.clientY + 4) + 'px';
    }
    menu.style.right = 'auto';
    menu.style.bottom = 'auto';

    menu.querySelector('[data-action="trade"]').onclick = () => {
        const localPlayer = game.players.get(game.playerId);
        if (localPlayer && localPlayer.chatRole === 'demo') {
            addChatMessage('SYSTEM', 'Guest accounts cannot trade');
            hideContextMenu();
            return;
        }
        network.send(PacketWriters.command(game.playerId, 3,
            JSON.stringify({ command: 'trade', args: [name] })));
        addChatMessage('SYSTEM', `Trade request sent to ${name}`);
        hideContextMenu();
    };

    menu.querySelector('[data-action="tp"]').onclick = () => {
        network.send(PacketWriters.command(game.playerId, 3,
            JSON.stringify({ command: 'tp', args: [name] })));
        addChatMessage('SYSTEM', `Teleporting to ${name}`);
        hideContextMenu();
    };

    menu.querySelector('[data-action="party-invite"]').onclick = () => {
        network.send(PacketWriters.command(game.playerId, 3,
            JSON.stringify({ command: 'party', args: ['invite', name] })));
        addChatMessage('SYSTEM', `Party invite sent to ${name}`);
        hideContextMenu();
    };

    // Hide tooltip while menu is open — they'd otherwise overlap.
    hidePlayerTooltip();

    // Close on the next outside click. mousedown beats click on the
    // event order so a click inside the menu fires its onclick first
    // and isn't dismissed by this listener.
    setTimeout(() => {
        const off = (e) => {
            if (menu.contains(e.target)) return;
            hideContextMenu();
            document.removeEventListener('mousedown', off, true);
        };
        document.addEventListener('mousedown', off, true);
    }, 0);
}

function hideContextMenu() {
    const el = document.getElementById('player-context-menu');
    if (el) el.remove();
}

function escHtml(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
}

// ====================================================================
// Dedicated trade overlay — two panel.hud.inv_only-style grids stuck
// side-by-side with panel.container.inventory headers on top, centered
// on the screen. Mirrors the native client's renderTradeOverlay.
//
// Driven by:
//   game.isTrading             on/off
//   game.tradePartnerName      partner display name
//   game.tradePartnerInv       full partner inventory (slots 0..19)
//   game.myTradeSelected       Boolean[8] — my selected slots 4..11
//   game.getPartnerTradeSelection().selection   partner's Boolean[8]
//   game.tradeConfirmed        I have hit confirm
//
// Click on my slot toggles selection (fires CHANGE_TRADE_SELECTION
// via toggleTradeSelection in main.js — kept there because it owns
// the network handle). Partner's grid is read-only.
// ====================================================================

let _tradeOverlayWired = false;
let _lastTradeKey = '';

export function updateTradeOverlay(game, network, addChatMessage) {
    const overlay = document.getElementById('trade-overlay');
    if (!overlay) return;

    if (!game.isTrading) {
        if (overlay.style.display !== 'none') {
            overlay.style.display = 'none';
            _lastTradeKey = '';
        }
        return;
    }

    // The overlay element is authored inside #hud (where the rest of
    // the trade-related markup lives), but #hud has overflow + its own
    // stacking context. Even with position:fixed, that combination can
    // hide a centered overlay. Move it to <body> on first show so it
    // is unconditionally visible above everything HUD-related.
    if (overlay.parentElement !== document.body) {
        document.body.appendChild(overlay);
    }
    if (overlay.style.display === 'none' || !overlay.style.display) {
        overlay.style.display = 'flex';
    }

    if (!_tradeOverlayWired) {
        _wireTradeOverlay(game, network, addChatMessage);
        _tradeOverlayWired = true;
    }

    const partnerInv = game.tradePartnerInv || [];
    const partnerSel = game.getPartnerTradeSelection?.() || null;
    const mySel      = game.getMyTradeSelection?.() || null;
    const partnerSelected = partnerSel && partnerSel.selection ? partnerSel.selection : [];
    const mySelected = game.myTradeSelected || new Array(8).fill(false);
    // Confirmed flags now come from the server (NetInventorySelection
    // .confirmed broadcast in UpdateTradePacket). When the overlay is
    // in its 1-second post-trade hold, force both sides to 'confirmed'
    // since that's the state that triggered the close.
    const myConfirmed     = (game._tradeClosingAt && game._tradeClosingAt > 0)
            || !!game.tradeConfirmed
            || !!(mySel && mySel.confirmed);
    const partnerConfirmed = (game._tradeClosingAt && game._tradeClosingAt > 0)
            || !!(partnerSel && partnerSel.confirmed);

    // Cheap diff key — skip rebuild if nothing changed.
    const myKey = (game.inventory || []).slice(4, 12)
        .map((it, i) => (mySelected[i] ? '*' : '') + (it ? it.itemId + ':' + (it.tier ?? -1) : 'x'))
        .join(',');
    const theirKey = partnerInv.slice(4, 12)
        .map((it, i) => (partnerSelected[i] ? '*' : '') + (it ? it.itemId + ':' + (it.tier ?? -1) : 'x'))
        .join(',');
    const confirmKey = (myConfirmed ? '1' : '0') + ':' + (partnerConfirmed ? '1' : '0');
    const fullKey = myKey + '|' + theirKey + '|' + confirmKey + '|' + (game.tradePartnerName || '');
    if (fullKey === _lastTradeKey) return;
    _lastTradeKey = fullKey;

    // ---- Headers ----
    const mineSide   = document.getElementById('trade-side-mine');
    const theirsSide = document.getElementById('trade-side-theirs');
    const myName     = (game.players?.get?.(game.playerId)?.name) || 'YOU';
    const theirName  = game.tradePartnerName || 'PARTNER';
    mineSide.querySelector('.trade-name').textContent = myName;
    theirsSide.querySelector('.trade-name').textContent = theirName;
    mineSide.querySelector('.trade-status').textContent =
        myConfirmed ? 'Confirmed ✓' : 'Picking…';
    theirsSide.querySelector('.trade-status').textContent =
        partnerConfirmed ? 'Confirmed ✓' : 'Picking…';
    mineSide.classList.toggle('trade-confirmed', !!myConfirmed);
    theirsSide.classList.toggle('trade-confirmed', !!partnerConfirmed);

    // Class portraits (uses the same drawClassIcon helper as the
    // nearby-list. Falls back to an empty canvas if the helper isn't
    // exposed yet.)
    const myPlayer = game.players?.get?.(game.playerId);
    _drawTradePortrait(mineSide.querySelector('.trade-portrait'),
            myPlayer?.classId, myPlayer?.dyeId);
    const partnerPlayer = _findPartnerByName(game, theirName);
    _drawTradePortrait(theirsSide.querySelector('.trade-portrait'),
            partnerPlayer?.classId, partnerPlayer?.dyeId);

    // ---- Slot grids ----
    _renderTradeGrid(document.getElementById('trade-mine-slots'),
            (game.inventory || []), 4, mySelected, game,
            /*readOnly=*/ false, network, addChatMessage);
    _renderTradeGrid(document.getElementById('trade-theirs-slots'),
            partnerInv, 4, partnerSelected, game,
            /*readOnly=*/ true, network, addChatMessage);
}

function _wireTradeOverlay(game, network, addChatMessage) {
    const confirm = document.getElementById('trade-confirm-btn-new');
    const cancel  = document.getElementById('trade-cancel-btn-new');
    if (confirm) confirm.addEventListener('click', () => {
        if (typeof window.handleChatCommand === 'function') {
            window.handleChatCommand('/confirm true');
        } else if (network) {
            // Fallback: send raw command if main.js handle isn't exposed.
            network.send(PacketWriters.command(game.playerId, 3,
                JSON.stringify({ command: 'confirm', args: ['true'] })));
            game.tradeConfirmed = true;
            addChatMessage?.('SYSTEM', 'Trade confirmed. Waiting for partner...');
        }
    });
    if (cancel) cancel.addEventListener('click', () => {
        if (typeof window.handleChatCommand === 'function') {
            window.handleChatCommand('/decline');
        } else if (network) {
            network.send(PacketWriters.command(game.playerId, 3,
                JSON.stringify({ command: 'decline', args: [] })));
        }
    });
}

function _renderTradeGrid(container, inv, baseSlot, selectedFlags, game,
                            readOnly, network, addChatMessage) {
    if (!container) return;
    container.innerHTML = '';
    // 4×2 visible cells = the 8 BAG 1 slots, the only slots tradable.
    // (panel.hud.inv_only is 4×4, but only 8 slots participate in
    // trade; the bottom rows are intentionally empty placeholders so
    // the chrome's recessed grid lines up visually with the active
    // cells without showing inventory the server won't accept.)
    for (let i = 0; i < 8; i++) {
        const slot = document.createElement('div');
        slot.className = 'trade-slot' + (readOnly ? ' read-only' : '');
        if (selectedFlags && selectedFlags[i]) slot.classList.add('selected');
        slot.dataset.tradeIdx = String(i);
        const item = inv[baseSlot + i];
        if (item && item.itemId >= 0) {
            const url = (typeof window.getItemSpriteUrl === 'function')
                ? window.getItemSpriteUrl(item) : null;
            if (url) {
                const img = document.createElement('img');
                img.src = url;
                slot.appendChild(img);
            }
            if (item.tier != null && item.tier >= 0) {
                const t = document.createElement('span');
                t.className = 'trade-tier';
                t.textContent = 'T' + item.tier;
                slot.appendChild(t);
            }
            slot.addEventListener('mouseenter', (ev) => {
                if (typeof window.showItemTooltip === 'function') {
                    window.showItemTooltip(item, ev);
                }
            });
            slot.addEventListener('mousemove', (ev) => {
                if (typeof window.positionItemTooltip === 'function') {
                    window.positionItemTooltip(ev);
                }
            });
            slot.addEventListener('mouseleave', () => {
                if (typeof window.hideItemTooltip === 'function') {
                    window.hideItemTooltip();
                }
            });
            if (!readOnly) {
                // Toggle selection for MY side. Reuses the existing
                // toggleTradeSelection global which owns the
                // CHANGE_TRADE_SELECTION packet write so we don't
                // duplicate that packet plumbing here.
                slot.addEventListener('click', () => {
                    if (typeof window.toggleTradeSelection === 'function') {
                        window.toggleTradeSelection(baseSlot + i);
                    }
                });
            }
        }
        container.appendChild(slot);
    }
}

function _drawTradePortrait(canvas, classId, dyeId) {
    if (!canvas || typeof window.drawClassIcon !== 'function') return;
    const key = (classId || 0) + ':' + (dyeId || 0);
    if (canvas.dataset.lastKey === key) return;
    canvas.dataset.lastKey = key;
    try { window.drawClassIcon(canvas, classId || 0, dyeId || 0); } catch (e) { /* fail-soft */ }
}

function _findPartnerByName(game, name) {
    if (!game || !game.players || !name) return null;
    for (const p of game.players.values()) {
        if (p && p.name === name) return p;
    }
    return null;
}
