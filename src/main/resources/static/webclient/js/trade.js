// Trade system and nearby players UI module
import { PacketWriters, PacketId } from './codec.js';
import { GameRenderer } from './renderer.js';

// Track trade-related UI state
let tradeRequestFrom = null; // Name of player who sent us a trade request

export function initTradeUI(game, network, addChatMessage, invalidateUI) {
    network.on(PacketId.REQUEST_TRADE, (data) => {
        game.handleRequestTrade(data);
        tradeRequestFrom = data.requestingPlayerName;
        showTradeRequestPopup(data.requestingPlayerName, network, game, addChatMessage);
    });

    network.on(PacketId.ACCEPT_TRADE, (data) => {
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
const CLASS_NAMES = ['Rogue','Archer','Wizard','Priest','Warrior','Knight','Paladin',
    'Assassin','Necromancer','Mystic','Trickster','Sorcerer','Huntress'];
let lastNearbyUpdate = 0;
let contextMenuPlayer = null;

export function updateNearbyPlayers(game, network, renderer, addChatMessage) {
    const now = Date.now();
    if (now - lastNearbyUpdate < 500) return;
    lastNearbyUpdate = now;

    const container = document.getElementById('nearby-players');
    if (!container) return;

    const nearby = game.getNearbyPlayers(16);
    if (nearby.length === 0) {
        container.innerHTML = '<span style="color:#665848;font-size:10px">No players nearby</span>';
        return;
    }

    // Diff against existing entries by player id so we don't blow away
    // <canvas> sprites every 500ms (they need _drawClassIconWithDye to
    // re-fire and that's expensive + flickers). Map keyed by playerId.
    const existing = new Map();
    for (const child of Array.from(container.children)) {
        if (child.dataset && child.dataset.pid) existing.set(child.dataset.pid, child);
    }
    const seen = new Set();

    container.innerHTML = ''; // re-append in correct order below
    for (const p of nearby) {
        const pid = String(p.id != null ? p.id : p.shortId);
        seen.add(pid);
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

            entry.addEventListener('mouseenter', () => showPlayerTooltip(p, game, renderer, entry));
            entry.addEventListener('mouseleave', hidePlayerTooltip);
            entry.addEventListener('click', (e) => {
                e.stopPropagation();
                showPlayerContextMenu(e, p, game, network, addChatMessage);
            });
        }

        // Always refresh sprite + name color (class/dye/role can change live).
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
            // Bold for elevated roles so the colored name reads as a badge.
            nameSpan.style.fontWeight = (p.chatRole === 'sysadmin' || p.chatRole === 'admin')
                ? '700' : '600';
        }
        container.appendChild(entry);
    }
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
    let equipCellsHtml = '';
    for (let i = 0; i < 4; i++) {
        const it = (Array.isArray(player.inventory) && player.inventory[i]) || null;
        if (it && it.itemId >= 0) {
            const url = (typeof window.getItemSpriteUrl === 'function')
                ? window.getItemSpriteUrl(it) : null;
            const def = game.itemData ? game.itemData[it.itemId] : null;
            const name = (def && def.name) || '#' + it.itemId;
            const bg = url ? `background-image:url("${url}");background-size:contain;background-repeat:no-repeat;background-position:center;` : '';
            equipCellsHtml += `<div class="tooltip-equip-cell" title="${escHtml(name)}" style="${bg}"></div>`;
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
    document.getElementById('hud').appendChild(tip);

    // Position next to the entry rather than relative to the panel — the
    // nearby panel itself is now a sprite chrome with `pointer-events:none`
    // and the legacy `right:0; bottom:100%` rule placed the tooltip off the
    // top-left of the screen.
    if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        tip.style.position = 'fixed';
        tip.style.left = (r.right + 8) + 'px';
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
function showPlayerContextMenu(event, player, game, network, addChatMessage) {
    hideContextMenu();
    const menu = document.createElement('div');
    menu.id = 'player-context-menu';

    const name = player.name || 'Player';
    menu.innerHTML = `
        <div class="ctx-header">${escHtml(name)}</div>
        <div class="ctx-option" data-action="trade">Trade</div>
        <div class="ctx-option" data-action="tp">Teleport</div>
    `;

    // Position near the click
    const hud = document.getElementById('hud');
    const hudRect = hud.getBoundingClientRect();
    menu.style.top = `${event.clientY - hudRect.top}px`;
    menu.style.right = '0px';
    hud.appendChild(menu);

    menu.querySelector('[data-action="trade"]').onclick = () => {
        // Block trading for demo/guest accounts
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

    // Close on click elsewhere
    setTimeout(() => {
        document.addEventListener('click', hideContextMenu, { once: true });
    }, 10);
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
