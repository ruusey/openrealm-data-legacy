// OpenRealm Web Client - Main Entry Point

// Strip credentials from URL immediately on load (prevents login data leaking via GET params)
if (window.location.search) {
    window.history.replaceState({}, '', window.location.pathname);
}

import { ApiClient } from './api.js?v=20260517b';
import { GameNetwork } from './network.js?v=20260517b';
import { GameState, CLASS_NAMES, setClassNames, ProjectileFlag, StatusEffect, saveSettings } from './game.js?v=20260517b';
import { GameRenderer } from './renderer.js?v=20260517b';
import { InputHandler } from './input.js?v=20260517b';
import { PacketId, PacketWriters } from './codec.js?v=20260517b';
import { initTradeUI, updateNearbyPlayers, updateTradeOverlay } from './trade.js?v=20260517b';
import { initTouchControls, isTouchDevice, getJoystickDir, getAimDir, setDoubleTapHandler } from './touch.js?v=20260517b';
import { Minimap } from './minimap.js?v=20260517b';
import { initForgeUI, openForgeModal, closeForgeModal, isForgeOpen, tryForgeDrop, notifyInventoryChanged as forgeInventoryChanged } from './forge.js?v=20260517b';
import { initPotionStorageUI, openPotionStorageModal, closePotionStorageModal, isPotionStorageOpen, refreshPotionStorage, tryPotionStorageDrop } from './potion-storage.js?v=20260517b';
import { initUiAtlas } from './ui-atlas.js?v=20260517b';
import { mountSpriteHud, updateSpriteHud, updateLootExt, setSpriteHudVisible, updateAbilityBar, triggerHotbarCooldown, isHotbarOnCooldown, clearAllHotbarCooldowns } from './ui-widgets.js?v=20260517b';

// Boot the UI atlas loader as soon as the module evaluates. Mount happens
// later from startGame() so the sprite HUD doesn't float over the login
// screen during the lobby.
initUiAtlas().catch(e => console.warn('[ui-atlas] preload failed', e));

// --- App State ---
const api = new ApiClient();
const network = new GameNetwork();
const game = new GameState();
const input = new InputHandler();
let renderer = null;

let currentScreen = 'login';
let account = null;
let selectedCharacter = null;
let gameServerHost = 'useast';
let loginEmail = '';
let loginPassword = '';
let loginToken = null;
// Movement: track X and Y axes independently for diagonal support
// Server Cardinality: NORTH=0, SOUTH=1, EAST=2, WEST=3, NONE=4
let lastXDir = null; // null=none, 2=EAST, 3=WEST
let lastYDir = null; // null=none, 0=NORTH, 1=SOUTH
let shootCooldown = 0;
let projectileCounter = 0;
let minimap = null;

// --- Sprite sheets to load ---
// Must match Java GameSpriteManager.SPRITE_NAMES exactly
const SPRITE_SHEETS = [
    'rotmg-projectiles.png',
    'rotmg-bosses.png', 'rotmg-bosses-1.png',
    'rotmg-items.png', 'rotmg-items-1.png',
    'rotmg-tiles.png', 'rotmg-tiles-1.png', 'rotmg-tiles-2.png', 'rotmg-tiles-all.png',
    'rotmg-abilities.png', 'rotmg-misc.png',
    'rotmg-classes-0.png', 'rotmg-classes-1.png', 'rotmg-classes-2.png', 'rotmg-classes-3.png',
    'lofiObj2.png', 'lofiObj3.png', 'lofiObjBig.png',
    'lofiEnvironment2.png', 'lofiEnvironment3.png',
    'lofi_dungeon_features.png',
    'chars8x8rBeach.png', 'chars8x8rHero2.png', 'cursedLibraryChars16x16.png',
    'd1Chars16x16r.png', 'd3Chars8x8r.png', 'cursedLibraryChars8x8.png', 'cursedLibraryObjects8x8.png',
    'd2LofiObj.png', 'd3LofiObj.png', 'lofiProjs.png', 'chars16x16dEncounters.png',
    'archbishopObjects16x16.png', 'autumnNexusObjects16x16.png',
    'chars16x16dEncounters2.png', 'crystalCaveChars16x16.png',
    'crystalCaveObjects8x8.png', 'fungalCavernObjects8x8.png',
    'epicHiveChars8x8.png', 'lairOfDraconisChars8x8.png', 'lairOfDraconisObjects8x8.png',
    'lostHallsObjects8x8.png', 'magicWoodsObjects8x8.png', 'mountainTempleObjects8x8.png',
    'summerNexusObjects8x8.png',
    'oryxHordeChars16x16.png', 'oryxHordeChars8x8.png',
    'secludedThicketChars16x16.png',
    'lofiWorld.png', 'lofiBosses16x16.png', 'lofiBosses16x20.png',
    'lofiCharacter10x10.png', 'lofiProjectiles.png',
    'battleOryxObjects8x8.png',
    'openrealm-items.png', 'openrealm-classes.png', 'openrealm-bosses.png'
];

// --- Screen Management ---
function showScreen(name) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(`${name}-screen`).classList.add('active');
    currentScreen = name;
    // Drop focus from any input/button so mobile keyboards dismiss and the
    // game canvas immediately receives touch/key events (e.g. shooting joystick
    // works without an extra tap after login).
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
    }
    // The difficulty icon and account-fame badge are fixed-position overlays
    // that live OUTSIDE the screen containers, so they don't auto-hide on
    // screen change. Only reveal them while playing — updateHUD() will set
    // display:'' on the fame badge once it has a value. Difficulty icon stays
    // managed by its existing show/hide path.
    if (name !== 'game') {
        const fameEl = document.getElementById('account-fame-display');
        if (fameEl) fameEl.style.display = 'none';

        // Every other overlay that lives outside #game-screen and was made
        // visible by gameplay must also be torn down on exit, otherwise it
        // floats over the login / character-select screens. Routes that
        // need this: death → char-select, death → quit, options "Home
        // Menu", logout, plus any future exit path. Belt-and-suspenders
        // here is cheaper than re-discovering the bug.
        const stylesToHide = [
            'touch-joystick', 'touch-aim', 'mobile-buttons',
            'portal-prompt', 'interact-prompt',
        ];
        for (const id of stylesToHide) {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        }
        const modalsToHide = [
            'fame-store-modal', 'forge-modal', 'options-menu',
        ];
        for (const id of modalsToHide) {
            const el = document.getElementById(id);
            if (el) el.setAttribute('hidden', '');
        }
        // Options menu open-state flag is read by the input layer to gate
        // movement keys; reset it so character-select doesn't think we're
        // mid-pause if the player exited via "Home Menu".
        if (typeof input !== 'undefined' && input) input.menuOpen = false;

        // Sprite-HUD panels (player bars, minimap, equip+stats, inventory,
        // hotbar, chat, nearby, potion buttons) are mounted via mountSpriteHud
        // directly to document.body — they live OUTSIDE #game-screen, so the
        // .screen.active swap doesn't auto-hide them. Without this, they
        // float on top of the login / character-select screens.
        try { setSpriteHudVisible(false); } catch (e) { /* fail-soft */ }
    } else {
        // Re-show on game entry. Loot-ext stays hidden until the next loot
        // tick decides whether to reveal it (see ui-widgets.js).
        try { setSpriteHudVisible(true); } catch (e) { /* fail-soft */ }
    }
}

// Auto-login using saved session token
(async () => {
    try {
        if (api.restoreSession()) {
            // Validate the token is still good by resolving the account
            const authAccount = await api.getMyAccount();
            loginToken = api.sessionToken;
            // Fetch the full player account (with characters, etc.)
            account = await api.getAccount(authAccount.accountGuid);
            await preloadCharSelectData();
            showCharacterSelect();
            return;
        }
    } catch (e) {
        // Token expired or invalid, clear it and fall through to login screen
        api.clearSession();
    }
    // Fallback: auto-login returning guest accounts (legacy)
    try {
        const savedGuest = localStorage.getItem('or_guest_email');
        if (savedGuest) {
            setTimeout(() => document.getElementById('guest-btn')?.click(), 100);
        }
    } catch (e) {}
})();

// --- Login ---
document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('email').value;
    const password = document.getElementById('password').value;
    const errorEl = document.getElementById('login-error');
    const btn = document.getElementById('login-btn');

    errorEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Logging in...';

    try {
        const loginData = await api.login(email, password);
        loginEmail = email;
        loginPassword = password;
        loginToken = loginData.token;
        api.saveSession();
        account = await api.getAccount(loginData.accountGuid);
        await preloadCharSelectData();
        showCharacterSelect();
    } catch (err) {
        errorEl.textContent = err.message;
    } finally {
        btn.disabled = false;
        btn.textContent = 'Login';
    }
});

// --- Register ---
document.getElementById('show-register').addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('login-form').style.display = 'none';
    document.getElementById('register-form').style.display = 'block';
});
document.getElementById('show-login').addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('register-form').style.display = 'none';
    document.getElementById('login-form').style.display = 'block';
});

document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('reg-name').value;
    const email = document.getElementById('reg-email').value;
    const password = document.getElementById('reg-password').value;
    const errorEl = document.getElementById('register-error');
    const btn = document.getElementById('register-btn');

    errorEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Registering...';

    try {
        await api.register(email, password, name);
        // Auto-login after registration
        const loginData = await api.login(email, password);
        loginToken = loginData.token;
        api.saveSession();
        account = await api.getAccount(loginData.accountGuid);
        document.getElementById('register-form').style.display = 'none';
        document.getElementById('login-form').style.display = 'block';
        showCharacterSelect();
    } catch (err) {
        errorEl.textContent = err.message;
    } finally {
        btn.disabled = false;
        btn.textContent = 'Register';
    }
});

// --- Guest Login ---
const GUEST_NAMES = [
    "Utanu", "Gharr", "Yimi", "Idrae", "Odaru", "Scheev", "Zhiar", "Itani",
    "Serl", "Oeti", "Tiar", "Issz", "Oshyu", "Deyst", "Oalei", "Vorv",
    "Iatho", "Uoro", "Urake", "Eashy", "Queq", "Rayr", "Tal", "Drac",
    "Yangu", "Eango", "Rilr", "Ehoni", "Risrr", "Sek", "Eati", "Laen",
    "Eendi", "Ril", "Darq", "Seus", "Radph", "Orothi", "Vorck", "Saylt",
    "Iawa", "Iri", "Lauk", "Lorz"
];
let localChatRole = null; // Tracks local player's chatRole for client-side checks

document.getElementById('guest-btn').addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    // Clear form fields so browser autofill doesn't interfere
    document.getElementById('email').value = '';
    document.getElementById('password').value = '';
    const errorEl = document.getElementById('login-error');
    const btn = document.getElementById('guest-btn');

    errorEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Connecting...';

    try {

        let email = null;
        let password = null;

        // Check localStorage for existing guest credentials
        try {
            email = localStorage.getItem('or_guest_email');
            password = localStorage.getItem('or_guest_password');
        } catch (e) { /* storage unavailable */ }

        if (email && password) {
            // Try to login with existing guest credentials
            try {
                const loginData = await api.login(email, password);
                loginEmail = email;
                loginPassword = password;
                loginToken = loginData.token;
                api.saveSession();
                account = await api.getAccount(loginData.accountGuid);
                await preloadCharSelectData();
                localChatRole = 'demo';
                showCharacterSelect();
                return;
            } catch (loginErr) {
                // Credentials invalid/expired, create new guest
                try { localStorage.removeItem('or_guest_email'); localStorage.removeItem('or_guest_password'); } catch (e) {}
            }
        }

        // Generate new guest credentials
        const randHex = () => Math.random().toString(16).slice(2, 10);
        const guestId = randHex();
        email = `guest_${guestId}@openrealm.net`;
        password = randHex() + randHex();
        const accountName = GUEST_NAMES[Math.floor(Math.random() * GUEST_NAMES.length)];

        // Register guest account
        await api.register(email, password, accountName, true);

        // Login
        const loginData = await api.login(email, password);
        loginEmail = email;
        loginPassword = password;
        loginToken = loginData.token;
        api.saveSession();
        try {
            localStorage.setItem('or_guest_email', email);
            localStorage.setItem('or_guest_password', password);
        } catch (e) { /* storage unavailable */ }
        account = await api.getAccount(loginData.accountGuid);
        await preloadCharSelectData();
        localChatRole = 'demo';

        // Show guest credentials popup so the user can save them
        const popup = document.createElement('div');
        popup.innerHTML = `
            <div style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);
                        background:#2a2030;border:2px solid #c8a86e;border-radius:8px;
                        padding:24px;z-index:999;color:#e0d8c8;text-align:center;max-width:400px">
                <h3 style="color:#c8a86e;margin-bottom:12px">Guest Account Created</h3>
                <p style="font-size:13px;margin-bottom:8px">Save these credentials to recover your account later:</p>
                <div style="background:#1a1218;padding:8px;border-radius:4px;margin-bottom:8px;font-family:monospace;font-size:12px;user-select:all">
                    Email: ${email}<br>Password: ${password}
                </div>
                <button onclick="this.parentElement.parentElement.remove()"
                        style="padding:8px 24px;background:#c8a86e;color:#1a1218;border:none;border-radius:4px;cursor:pointer;font-weight:bold">
                    Got it!
                </button>
            </div>
        `;
        document.body.appendChild(popup);

        showCharacterSelect();
    } catch (err) {
        errorEl.textContent = err.message;
    } finally {
        btn.disabled = false;
        btn.textContent = 'Play as Guest';
    }
});

// --- Character sprite sheets (preloaded for character select) ---
// Lazy cache keyed by sheet name without .png suffix. Populated by both the
// legacy preloader (kept for fast first-paint of vanilla classes) and the
// runtime ensure-loader, which fetches any new sheet referenced by an
// animation in animations.json — so a 16x16 custom class sheet works on the
// home screen without a code change.
const _charSpriteSheets = {};
const _charSpriteSheetPending = {}; // key -> Promise<HTMLImageElement>

function _ensureCharSpriteSheet(sheetKey, redraw) {
    if (!sheetKey) return null;
    if (_charSpriteSheets[sheetKey]) return _charSpriteSheets[sheetKey];
    if (!_charSpriteSheetPending[sheetKey]) {
        _charSpriteSheetPending[sheetKey] = new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                _charSpriteSheets[sheetKey] = img;
                resolve(img);
                if (typeof redraw === 'function') {
                    try { redraw(); } catch (e) { /* swallow — caller is best-effort */ }
                }
            };
            img.onerror = () => { resolve(null); };
            img.src = api.getSpriteUrl(`${sheetKey}.png`);
        });
    }
    return null; // caller should fall back this frame; redraw fires when ready
}

(function preloadClassSprites() {
    for (let i = 0; i < 4; i++) _ensureCharSpriteSheet(`rotmg-classes-${i}`);
})();

// --- Character Select & Management ---
// Populated dynamically from character-classes.json by preloadCharSelectData.
// The hardcoded list is just a fallback in case the data fetch fails — every
// classId/className that actually ships is sourced from JSON so adding a new
// class only requires a data-file edit.
let ALL_CLASSES = [
    'Barbarian', 'Assassin', 'Wizard', 'Duelist', 'Trapper', 'Necromancer',
    'Paladin', 'Druid', 'Priest', 'Knight', 'Ninja', 'Cultist'
];
// Full class entries (classId, className, …) for the create-character picker.
// Populated alongside ALL_CLASSES from character-classes.json. The picker
// iterates this directly so non-contiguous classIds work fine.
let _characterClassEntries = null;
let selectedClassId = null;
let _animDataByClass = {}; // classId -> animation model, loaded once for char select icons

// Cache of dyed 8x8 canvases keyed by `${classId}:${row}:${col}:${dyeId}`.
// Declared BEFORE drawClassIcon so the function body never hits a TDZ
// reference if it's called before the let initializer runs.
let _dyedIconCache = null;

// Draw the idle_front frame for a class, applying the per-character dyeId
// (luminance-preserving recolor through the class mask). Mirrors the in-game
// renderer's getDyedRegion so a black-dyed wizard on the char-select screen
// looks the same as in-game. dyeId is optional — 0 / undefined renders the
// bare sprite.
function drawClassIcon(canvas, classId, dyeId) {
    try {
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const anim = _animDataByClass[classId];
    let frame, sheetKey, animSpriteSize, animSpriteHeight;
    if (anim && anim.animations && anim.animations.idle_front) {
        frame = anim.animations.idle_front.frames[0];
        sheetKey = anim.spriteKey.replace('.png', '');
        animSpriteSize = anim.spriteSize || 8;
        animSpriteHeight = anim.spriteHeight || animSpriteSize;
    } else {
        // Fallback: legacy side-idle on the bundled class sheet.
        const sheetIdx = Math.floor(classId / 3);
        const localRow = (classId % 3) * 4;
        frame = { row: localRow, col: 0 };
        sheetKey = `rotmg-classes-${sheetIdx}`;
        animSpriteSize = 8;
        animSpriteHeight = 8;
    }
    // Tag the canvas so a late-arriving sheet load can find this canvas to
    // re-render it (see preloadCharSelectData).
    canvas.setAttribute('data-class-icon', String(classId));
    canvas.setAttribute('data-dye-id', String(dyeId || 0));
    let img = _charSpriteSheets[sheetKey];
    if (!img) {
        // Trigger lazy load + redraw when ready. Bail this frame.
        _ensureCharSpriteSheet(sheetKey, () => drawClassIcon(canvas, classId, dyeId));
        return;
    }

    const SPRITE_W = animSpriteSize, SPRITE_H = animSpriteHeight;
    const dye = (dyeId && dyeId > 0 && game.dyeAssets) ? game.dyeAssets[dyeId] : null;
    const maskKey = `${classId}:${frame.row}:${frame.col}`;
    const maskFrame = (dye && game.classMaskFrameIndex) ? game.classMaskFrameIndex[maskKey] : null;

    // No dye / no mask available → blit the raw cell (existing behaviour).
    if (!dye || !maskFrame || !maskFrame.mask) {
        ctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H, SPRITE_W, SPRITE_H,
                0, 0, canvas.width, canvas.height);
        return;
    }

    // Render the cell to an 8x8 offscreen canvas at 1:1, recolour masked
    // pixels, then upscale into the target canvas. Cached per
    // (classId, row, col, dyeId) so repeated renders skip the work.
    if (!_dyedIconCache) _dyedIconCache = {};
    const cacheKey = `${classId}:${frame.row}:${frame.col}:${dyeId}`;
    let dyedCanvas = _dyedIconCache[cacheKey];
    if (!dyedCanvas) {
        dyedCanvas = document.createElement('canvas');
        dyedCanvas.width = SPRITE_W; dyedCanvas.height = SPRITE_H;
        const dctx = dyedCanvas.getContext('2d');
        dctx.imageSmoothingEnabled = false;
        try {
            dctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H,
                    SPRITE_W, SPRITE_H, 0, 0, SPRITE_W, SPRITE_H);
        } catch (e) {
            // CORS-tainted canvas — fall back to raw blit.
            ctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H, SPRITE_W, SPRITE_H,
                    0, 0, canvas.width, canvas.height);
            return;
        }
        let imgData;
        try { imgData = dctx.getImageData(0, 0, SPRITE_W, SPRITE_H); }
        catch (e) {
            ctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H, SPRITE_W, SPRITE_H,
                    0, 0, canvas.width, canvas.height);
            return;
        }
        const px = imgData.data;
        if (dye.type === 'solid') {
            const dr = (dye.color >> 16) & 0xff;
            const dg = (dye.color >> 8) & 0xff;
            const db = dye.color & 0xff;
            for (let y = 0; y < SPRITE_H; y++) {
                const maskRow = maskFrame.mask[y];
                if (!maskRow) continue;
                for (let x = 0; x < SPRITE_W; x++) {
                    if (!maskRow[x]) continue;
                    const i = (y * SPRITE_W + x) * 4;
                    if (px[i + 3] === 0) continue;
                    // Luminance-preserving channel scale (matches renderer)
                    const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
                    const scale = lum / 128;
                    px[i]     = Math.min(255, Math.max(0, dr * scale));
                    px[i + 1] = Math.min(255, Math.max(0, dg * scale));
                    px[i + 2] = Math.min(255, Math.max(0, db * scale));
                }
            }
            dctx.putImageData(imgData, 0, 0);
        }
        _dyedIconCache[cacheKey] = dyedCanvas;
    }
    ctx.drawImage(dyedCanvas, 0, 0, SPRITE_W, SPRITE_H, 0, 0, canvas.width, canvas.height);
    } catch (err) {
        // Swallow render errors so a single bad dye/mask/sprite can't
        // halt the surrounding script (e.g. char-select panel build).
        console.warn('[drawClassIcon] render failed for class', classId, 'dye', dyeId, err);
    }
}

// Preloaded item definitions for graveyard display (loaded once)
let _graveyardItemDefs = null;
async function ensureItemDefs() {
    if (_graveyardItemDefs) return _graveyardItemDefs;
    try {
        const data = await api.getGameData('game-items.json');
        _graveyardItemDefs = {};
        if (Array.isArray(data)) data.forEach(i => _graveyardItemDefs[i.itemId] = i);
        else _graveyardItemDefs = data;
    } catch (e) { _graveyardItemDefs = {}; }
    return _graveyardItemDefs;
}

// Stateless level/fame computation from raw xp. Mirrors GameState.getPlayerLevel
// / getBaseFame so the character-select cards can display the same lvl + xp/fame
// the in-game HUD and leaderboard do, without needing a player instance.
let _expMapCache = null;

// Preload data needed by the character-select screen (anim icons + exp levels
// for level/fame display). All login paths funnel through showCharacterSelect,
// and exp-levels.json is otherwise only loaded once the user enters the game —
// without this preload, every char card renders "Lv 1 · Fame 0" regardless of
// the actual XP. Each fetch is wrapped so a single failure doesn't block render.
async function preloadCharSelectData() {
    try {
        const animData = await api.getGameData('animations.json');
        _animDataByClass = {};
        if (Array.isArray(animData)) {
            animData.forEach(a => { if (a.objectType === 'player') _animDataByClass[a.objectId] = a; });
        }
        // Discover every sheet referenced by a player animation and kick off
        // an Image() load. Without this, custom class sheets (e.g. uploaded
        // 16x16 art) never enter _charSpriteSheets and the character-select
        // icon canvas comes up blank.
        const seen = new Set();
        for (const a of Object.values(_animDataByClass)) {
            if (!a || !a.spriteKey) continue;
            const k = a.spriteKey.replace('.png', '');
            if (seen.has(k)) continue;
            seen.add(k);
            _ensureCharSpriteSheet(k, () => {
                // Re-render any visible character cards so a late-arriving
                // sheet paints in. Cheap — just iterates the existing DOM.
                document.querySelectorAll('canvas[data-class-icon]').forEach(cvs => {
                    const cid = parseInt(cvs.getAttribute('data-class-icon'));
                    const did = parseInt(cvs.getAttribute('data-dye-id') || '0');
                    if (!Number.isNaN(cid)) drawClassIcon(cvs, cid, did);
                });
            });
        }
    } catch (e) { /* non-critical */ }
    try {
        const expData = await api.getGameData('exp-levels.json');
        if (expData) {
            game.expLevels = expData;
            _expMapCache = null; // invalidate so first computeLevelFame rebuilds
        }
    } catch (e) { /* non-critical */ }
    // Load dye assets + class-recolor masks so character icons honour the
    // dyeId stored on each character. Without these, char-select shows the
    // bare sprite even for a black-dyed wizard.
    try {
        const dyeAssets = await api.getGameData('dye-assets.json');
        if (Array.isArray(dyeAssets)) {
            game.dyeAssets = {};
            for (const d of dyeAssets) game.dyeAssets[d.dyeId] = d;
        }
    } catch (e) { /* non-critical */ }
    try {
        const classMaskData = await api.getGameData('character-class-masks.json');
        if (Array.isArray(classMaskData)) {
            game.classMasks = {};
            game.classMaskFrameIndex = {};
            for (const entry of classMaskData) {
                game.classMasks[entry.classId] = entry;
                if (Array.isArray(entry.frames)) {
                    for (const f of entry.frames) {
                        game.classMaskFrameIndex[`${entry.classId}:${f.row}:${f.col}`] = f;
                    }
                }
            }
        }
    } catch (e) { /* non-critical */ }
    // Item defs needed for the equipment hover tooltip + weapon sprite.
    try { await ensureItemDefs(); } catch (e) { /* non-critical */ }
    // Character class roster — drives both the class-picker iteration and the
    // ALL_CLASSES name lookup. Without this fetch the hardcoded ALL_CLASSES
    // is the only source of truth and any class added in JSON is invisible
    // here until someone edits this file.
    try {
        const ccData = await api.getGameData('character-classes.json');
        if (Array.isArray(ccData) && ccData.length) {
            const sorted = ccData.slice().sort((a, b) => (a.classId ?? 0) - (b.classId ?? 0));
            _characterClassEntries = sorted;
            const maxId = sorted.reduce((m, c) => Math.max(m, c.classId ?? 0), 0);
            const names = new Array(maxId + 1);
            for (const c of sorted) names[c.classId] = c.className || ('Class ' + c.classId);
            ALL_CLASSES = names;
            // Mirror into the shared CLASS_NAMES (imported from game.js). That
            // module's array is what the in-game HUD, welcome message, and
            // settings panel use — without this call, classId 14+ shows up
            // as "Unknown" because game.js still has the cold-start fallback
            // (14-entry hardcoded list pre-Phase-3).
            try { setClassNames(names); } catch (e) { /* non-critical */ }
        }
    } catch (e) { /* non-critical — falls back to hardcoded ALL_CLASSES */ }
}
function getExpMap() {
    if (_expMapCache) return _expMapCache;
    if (!game.expLevels || !game.expLevels.levelExperienceMap) return null;
    const map = {};
    let maxLvl = 1, maxExp = 0;
    for (const [lvl, range] of Object.entries(game.expLevels.levelExperienceMap)) {
        const [min, max] = range.split('-').map(Number);
        const l = parseInt(lvl);
        map[l] = { min, max };
        if (l > maxLvl) maxLvl = l;
        if (max > maxExp) maxExp = max;
    }
    _expMapCache = { map, maxLvl, maxExp };
    return _expMapCache;
}
function computeLevelFame(xp) {
    const exp = Number(xp) || 0;
    const m = getExpMap();
    if (!m) return { level: 1, fame: 0, isFame: false };
    if (exp > m.maxExp) {
        return { level: m.maxLvl + 1, fame: Math.floor((exp - m.maxExp) / 2500), isFame: true };
    }
    let level = 1;
    for (const [lvl, range] of Object.entries(m.map)) {
        if (range.min <= exp && range.max >= exp) level = parseInt(lvl);
    }
    return { level, fame: 0, isFame: false };
}

function showCharacterSelect() {
    showScreen('charselect');
    selectedCharacter = null;
    selectedClassId = null;
    document.getElementById('play-btn').disabled = true;
    document.getElementById('delete-char-btn').disabled = true;
    document.getElementById('create-char-btn').disabled = true;
    document.getElementById('char-error').textContent = '';

    // Populate account info header
    if (account) {
        const name = account.accountName || 'Unknown';
        const email = account.email || '';
        const af = (Number.isFinite(Number(account.accountFame))) ? Number(account.accountFame) : 0;
        const fameLine = af > 0
            ? `<div style="font-size:11px;color:#c8a86e;margin-top:4px">✦ ${af.toLocaleString()} Account Fame</div>`
            : '';
        document.getElementById('account-display-info').innerHTML = `${name} - ${email}${fameLine}`;
    }

    // Split characters into alive and dead
    const allChars = account.characters || [];
    const aliveChars = allChars.filter(c => !c.deleted);
    const deadChars = allChars.filter(c => c.deleted);

    // Reset to characters tab
    document.getElementById('tab-characters').classList.add('active');
    document.getElementById('tab-graveyard').classList.remove('active');
    document.getElementById('characters-panel').style.display = '';
    document.getElementById('graveyard-panel').style.display = 'none';

    // Character list (alive only)
    const listEl = document.getElementById('char-list');
    listEl.innerHTML = '';
    if (aliveChars.length === 0) {
        listEl.innerHTML = '<p style="color:#887868">No characters yet. Create one below!</p>';
    } else {
        // Item defs are needed for the hover tooltip's equipment names/sprites.
        // Fire and forget — the tooltip handler reads from game.itemData /
        // _graveyardItemDefs at render time, so a delayed populate is fine.
        ensureItemDefs();
        for (const char of aliveChars) {
            const card = document.createElement('div');
            card.className = 'char-card';
            const className = ALL_CLASSES[char.characterClass] || `Class ${char.characterClass}`;
            const stats = char.stats || {};
            // Show level + fame; pre-max characters always sit at "Fame 0",
            // raw XP isn't useful info on the char-select screen.
            const lf = computeLevelFame(stats.xp);
            const xpFameLabel = lf.isFame
                ? `Lv 20 · Fame ${lf.fame.toLocaleString()}`
                : `Lv ${lf.level} · Fame 0`;
            const iconDiv = document.createElement('div');
            iconDiv.className = 'char-icon';
            const classId = char.characterClass || 0;
            const cvs = document.createElement('canvas');
            cvs.width = 40; cvs.height = 40;
            // Apply the character's dye if set so the card shows their
            // actual cosmetic, not the bare sprite.
            drawClassIcon(cvs, classId, stats.dyeId || 0);
            iconDiv.appendChild(cvs);

            const infoDiv = document.createElement('div');
            infoDiv.className = 'char-info';
            infoDiv.innerHTML = `
                <div class="char-name">${className} <span class="char-level">${xpFameLabel}</span></div>
                <div class="char-details">
                    HP: ${stats.hp ?? '?'} | MP: ${stats.mp ?? '?'} |
                    STR: ${stats.str ?? '?'} | DEF: ${stats.def ?? '?'} |
                    SPD: ${stats.spd ?? '?'} | DEX: ${stats.dex ?? '?'}
                </div>
                <div class="char-details char-uuid">${char.characterUuid}</div>
            `;
            card.appendChild(iconDiv);
            card.appendChild(infoDiv);
            card.addEventListener('click', () => {
                document.querySelectorAll('#char-list .char-card').forEach(c => c.classList.remove('selected'));
                card.classList.add('selected');
                selectedCharacter = char;
                document.getElementById('play-btn').disabled = false;
                document.getElementById('delete-char-btn').disabled = false;
            });

            // Hover tooltip — same data and styling as the leaderboard rows.
            // Build a leaderboard-shaped entry so showEquipmentTooltip works
            // without changes. Mobile (no hover) gets the lvl + xp/fame inline
            // on the card already, plus a tap-to-toggle handler below.
            const entryShape = {
                accountName: account.accountName || 'You',
                className: className,
                characterClass: classId,
                level: lf.level,
                fame: lf.fame,
                stats: stats,
                equipment: char.items || []
            };
            card.addEventListener('mouseenter', (e) => showEquipmentTooltip(e, entryShape));
            card.addEventListener('mouseleave', () => hideEquipmentTooltip());
            listEl.appendChild(card);
        }
    }

    // Graveyard list (dead characters)
    renderGraveyard(deadChars);

    // Class picker for creating new characters. Driven by the JSON roster
    // when available (so new classes show up automatically), with a fallback
    // to ALL_CLASSES indices for the older hardcoded layout.
    const pickerEl = document.getElementById('class-picker');
    pickerEl.innerHTML = '';
    const pickerEntries = Array.isArray(_characterClassEntries) && _characterClassEntries.length
        ? _characterClassEntries.map(c => ({ classId: c.classId, name: c.className || ('Class ' + c.classId) }))
        : ALL_CLASSES.map((name, i) => ({ classId: i, name }));
    for (const entry of pickerEntries) {
        const opt = document.createElement('div');
        opt.className = 'class-option';
        const cCvs = document.createElement('canvas');
        cCvs.width = 28; cCvs.height = 28;
        cCvs.style.cssText = 'vertical-align:middle;margin-right:6px;';
        drawClassIcon(cCvs, entry.classId);
        opt.appendChild(cCvs);
        opt.appendChild(document.createTextNode(entry.name));
        opt.addEventListener('click', () => {
            document.querySelectorAll('.class-option').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            selectedClassId = entry.classId;
            document.getElementById('create-char-btn').disabled = false;
        });
        pickerEl.appendChild(opt);
    }

    // Vault chest count
    const chestCount = account.playerVault ? account.playerVault.length : 0;
    document.getElementById('chest-count').textContent = `Vault Chests: ${chestCount}/10`;

    // Load leaderboard
    loadLeaderboard();
}

async function renderGraveyard(deadChars) {
    const listEl = document.getElementById('graveyard-list');
    listEl.innerHTML = '';
    if (deadChars.length === 0) {
        listEl.innerHTML = '<p style="color:#887868">No fallen characters.</p>';
        return;
    }

    const itemDefs = await ensureItemDefs();
    const slotNames = ['Weapon', 'Armor', 'Gauntlets', 'Boots', 'Ring'];

    for (const char of deadChars) {
        const card = document.createElement('div');
        card.className = 'char-card';
        const className = ALL_CLASSES[char.characterClass] || `Class ${char.characterClass}`;
        const stats = char.stats || {};
        const classId = char.characterClass || 0;

        const iconDiv = document.createElement('div');
        iconDiv.className = 'char-icon';
        const cvs = document.createElement('canvas');
        cvs.width = 40; cvs.height = 40;
        cvs.style.opacity = '0.5';
        cvs.style.filter = 'grayscale(80%)';
        drawClassIcon(cvs, classId, char.stats?.dyeId || 0);
        iconDiv.appendChild(cvs);

        const infoDiv = document.createElement('div');
        infoDiv.className = 'char-info';

        const deathDate = char.deleted ? new Date(char.deleted).toLocaleDateString() : 'Unknown';

        // Build equipment list
        const items = char.items || [];
        let equipHtml = '';
        for (let i = 0; i < 5; i++) {
            const equip = items.find(e => e.slotIdx === i);
            if (equip && equip.itemId >= 0) {
                const def = itemDefs[equip.itemId];
                const name = def ? def.name : `Item #${equip.itemId}`;
                equipHtml += `<span style="color:#a89888;font-size:10px" title="${slotNames[i]}">${name}</span> `;
            }
        }

        infoDiv.innerHTML = `
            <div class="char-name">${className}</div>
            <div class="char-details">
                HP: ${stats.hp ?? '?'} | MP: ${stats.mp ?? '?'} |
                STR: ${stats.str ?? '?'} | DEF: ${stats.def ?? '?'} |
                SPD: ${stats.spd ?? '?'} | DEX: ${stats.dex ?? '?'}
            </div>
            <div class="grave-date">Died: ${deathDate}</div>
            ${equipHtml ? `<div class="char-details" style="margin-top:2px">${equipHtml}</div>` : ''}
        `;
        card.appendChild(iconDiv);
        card.appendChild(infoDiv);
        listEl.appendChild(card);
    }
}

// Tab switching for Characters / Graveyard
document.getElementById('tab-characters').addEventListener('click', () => {
    document.getElementById('tab-characters').classList.add('active');
    document.getElementById('tab-graveyard').classList.remove('active');
    document.getElementById('characters-panel').style.display = '';
    document.getElementById('graveyard-panel').style.display = 'none';
});
document.getElementById('tab-graveyard').addEventListener('click', () => {
    document.getElementById('tab-graveyard').classList.add('active');
    document.getElementById('tab-characters').classList.remove('active');
    document.getElementById('characters-panel').style.display = 'none';
    document.getElementById('graveyard-panel').style.display = '';
});

async function loadLeaderboard() {
    const listEl = document.getElementById('leaderboard-list');
    listEl.innerHTML = '<p style="color:#887868">Loading...</p>';
    // Ensure item definitions are available for equipment tooltips
    await ensureItemDefs();
    try {
        const entries = await api.request('GET', '/data/stats/top?count=25');
        if (!entries || entries.length === 0) {
            listEl.innerHTML = '<p style="color:#887868">No characters yet.</p>';
            return;
        }
        listEl.innerHTML = '';
        entries.forEach((entry, idx) => {
            const row = document.createElement('div');
            row.className = 'leaderboard-row';

            const rank = document.createElement('span');
            rank.className = 'lb-rank';
            rank.textContent = `#${idx + 1}`;

            const icon = document.createElement('canvas');
            icon.width = 24; icon.height = 24;
            icon.style.cssText = 'vertical-align:middle;margin-right:6px';
            drawClassIcon(icon, entry.characterClass || 0,
                    entry.dyeId || entry.stats?.dyeId || 0);

            const info = document.createElement('span');
            info.className = 'lb-info';
            const isFameMode = (entry.fame || 0) > 0;
            info.textContent = `${entry.accountName} - ${entry.className} Lv. ${isFameMode ? 20 : entry.level}`;

            const fame = document.createElement('span');
            fame.className = 'lb-fame';
            // Pre-max characters always show "Fame 0"; raw XP is too noisy.
            fame.textContent = isFameMode
                ? `Fame: ${entry.fame.toLocaleString()}`
                : `Fame: 0`;

            row.append(rank, icon, info, fame);

            // Equipment tooltip on hover
            if (entry.equipment && entry.equipment.length > 0) {
                row.addEventListener('mouseenter', (e) => {
                    showEquipmentTooltip(e, entry);
                });
                row.addEventListener('mouseleave', () => {
                    hideEquipmentTooltip();
                });
            }
            listEl.appendChild(row);
        });
    } catch (e) {
        listEl.innerHTML = `<p style="color:#c44">${e.message}</p>`;
    }
}

function showEquipmentTooltip(event, entry) {
    let tip = document.getElementById('lb-tooltip');
    if (!tip) {
        tip = document.createElement('div');
        tip.id = 'lb-tooltip';
        document.body.appendChild(tip);
    }
    const slotNames = ['Weapon', 'Armor', 'Gauntlets', 'Boots', 'Ring'];
    let html = `<div class="lb-tooltip-title">${entry.accountName}'s ${entry.className}</div>`;
    // Second header line: Lv + Fame. Used by the character-select card hover
    // tooltip; leaderboard rows already show this info inline. Pre-max chars
    // show "Fame 0" — raw XP isn't useful here.
    const isFame = (entry.fame || 0) > 0;
    if (entry.level != null || isFame) {
        const lvlPart = isFame ? 'Lv 20' : (entry.level != null ? `Lv ${entry.level}` : '');
        const fameAmount = isFame ? (entry.fame || 0) : 0;
        const progPart = `Fame ${fameAmount.toLocaleString()}`;
        const sep = lvlPart ? ' · ' : '';
        html += `<div class="lb-tooltip-sub">${lvlPart}${sep}${progPart}</div>`;
    }
    html += '<div class="lb-tooltip-equip">';
    for (let i = 0; i < 5; i++) {
        const equip = entry.equipment.find(e => e.slotIdx === i);
        if (equip && equip.itemId >= 0) {
            const itemDef = game.itemData?.[equip.itemId] || _graveyardItemDefs?.[equip.itemId];
            const name = itemDef?.name || `Item ${equip.itemId}`;
            // Pass the equip directly so enchantments paint onto the
            // sprite — without this, char-select hover showed the bare
            // item even when the player had forged on it.
            const spriteUrl = getItemSpriteUrl({
                itemId: equip.itemId,
                uid: equip.itemUuid || equip.uid,
                enchantments: equip.enchantments || []
            });
            const imgTag = spriteUrl
                ? `<img src="${spriteUrl}" class="lb-tooltip-sprite">`
                : '<span class="lb-tooltip-sprite-empty"></span>';
            const tierTag = itemDef?.tier >= 0 ? `<span class="lb-tooltip-tier">T${itemDef.tier}</span>` : '';
            html += `<div class="lb-tooltip-item">${imgTag}<span class="lb-tooltip-slot">${slotNames[i]}:</span> ${name}${tierTag}</div>`;
        } else {
            html += `<div class="lb-tooltip-item" style="color:#665848"><span class="lb-tooltip-sprite-empty"></span><span class="lb-tooltip-slot">${slotNames[i]}:</span> Empty</div>`;
        }
    }
    html += '</div>';
    if (entry.stats) {
        const s = entry.stats;
        html += '<div class="lb-tooltip-stats">'
            + `<div class="lb-stat"><span class="lb-stat-label">HP</span><span class="lb-stat-val lb-stat-hp">${s.hp ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">MP</span><span class="lb-stat-val lb-stat-mp">${s.mp ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">STR</span><span class="lb-stat-val">${s.str ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">DEF</span><span class="lb-stat-val">${s.def ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">SPD</span><span class="lb-stat-val">${s.spd ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">DEX</span><span class="lb-stat-val">${s.dex ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">VIT</span><span class="lb-stat-val">${s.vit ?? 0}</span></div>`
            + `<div class="lb-stat"><span class="lb-stat-label">WIS</span><span class="lb-stat-val">${s.wis ?? 0}</span></div>`
            + '</div>';
    }
    tip.innerHTML = html;
    tip.style.display = 'block';
    tip.style.left = (event.pageX + 12) + 'px';
    tip.style.top = (event.pageY - 10) + 'px';
}

function hideEquipmentTooltip() {
    const tip = document.getElementById('lb-tooltip');
    if (tip) tip.style.display = 'none';
}

// ────────────────────────────────────────────────────────────────────────
// Fame Store — modal triggered by interacting with a fame_store tile.
// Server is the source of truth for fame balance and item grants. The UI
// displays the items, sends a buy request, and re-renders on the refreshed
// OPEN_FAME_STORE packet (server resends after each successful purchase).
// ────────────────────────────────────────────────────────────────────────

// Per-tier fame costs. MUST stay in sync with ServerFameStoreHelper:
//   DYE_FAME_COST     = 500
//   CRYSTAL_FAME_COST = 1000
//   GEM_FAME_COST     = 5000
// The server is authoritative; these values are display-only so the
// player can see the price and we can disable the Buy button when the
// balance is too low.
const FAME_STORE_DYE_COST     = 500;
const FAME_STORE_CRYSTAL_COST = 1000;
const FAME_STORE_GEM_COST     = 5000;

/** Fame cost for a given fame-shop item def. Falls back to the dye
 *  price for unrecognized categories so a future cosmetic addition
 *  doesn't price at zero. */
function fameStoreCostFor(def) {
    if (!def) return FAME_STORE_DYE_COST;
    switch (def.category) {
        case 'crystal': return FAME_STORE_CRYSTAL_COST;
        case 'gem':     return FAME_STORE_GEM_COST;
        case 'dye':
        default:        return FAME_STORE_DYE_COST;
    }
}

let _fameStoreCurrentBalance = 0;
let _fameStoreInitialized = false;

function _fameStoreItemList() {
    // Fame-shop items, grouped:
    //   dyes      (cosmetic, items 821–828)
    //   crystals  (forge fodder, items 808–815)
    //   gems      (endgame power-ups, items 830–836)
    if (!game.itemData) return [];
    const list = [];
    for (const def of Object.values(game.itemData)) {
        if (!def) continue;
        if (def.category === 'dye' || def.category === 'crystal' || def.category === 'gem') {
            list.push(def);
        }
    }
    // Group dyes → crystals → gems; itemId-asc within each group.
    const groupOrder = (cat) => cat === 'dye' ? 0 : cat === 'crystal' ? 1 : 2;
    list.sort((a, b) => {
        const ca = groupOrder(a.category);
        const cb = groupOrder(b.category);
        if (ca !== cb) return ca - cb;
        return (a.itemId || 0) - (b.itemId || 0);
    });
    return list;
}

function _setFameStoreStatus(text, kind) {
    const el = document.getElementById('fame-store-status');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'fame-store-status' + (kind ? ' ' + kind : '');
}

function renderFameStoreList() {
    const list = document.getElementById('fame-store-list');
    if (!list) return;
    list.innerHTML = '';
    const items = _fameStoreItemList();
    if (items.length === 0) {
        list.innerHTML = '<div style="grid-column:1/-1;padding:12px;color:#887868;text-align:center">Nothing for sale.</div>';
        return;
    }
    for (const def of items) {
        const row = document.createElement('div');
        row.className = 'fame-store-row';

        const icon = document.createElement('div');
        icon.className = 'fame-store-icon';
        // getItemSpriteUrl returns a data URL; fall back to a blank tile if
        // the renderer hasn't loaded the sheet yet.
        const url = getItemSpriteUrl({ itemId: def.itemId });
        if (url) icon.style.cssText += `background-image:url('${url}');background-size:contain;background-repeat:no-repeat;background-color:#1a1218`;
        row.appendChild(icon);

        const info = document.createElement('div');
        info.className = 'fame-store-info';
        const cost = fameStoreCostFor(def);
        info.innerHTML = `<div class="fame-store-name">${def.name || ('Item ' + def.itemId)}</div>
                          <div class="fame-store-cost">✦ ${cost} Fame</div>`;
        row.appendChild(info);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Buy';
        btn.disabled = _fameStoreCurrentBalance < cost;
        btn.addEventListener('click', () => {
            if (game.playerId == null) return;
            _setFameStoreStatus('Purchasing…', '');
            // Disable the row briefly so double-clicks don't fire two buys
            // before the server response lands.
            btn.disabled = true;
            try {
                network.send(PacketWriters.buyFameItem(game.playerId, def.itemId));
            } catch (e) {
                _setFameStoreStatus('Network error: ' + (e.message || e), 'error');
                btn.disabled = false;
            }
        });
        row.appendChild(btn);

        list.appendChild(row);
    }
}

function openFameStore(accountFame) {
    const modal = document.getElementById('fame-store-modal');
    if (!modal) return;
    _fameStoreCurrentBalance = Number(accountFame) || 0;
    document.getElementById('fame-store-fame').textContent = _fameStoreCurrentBalance.toLocaleString();
    // Clear stale status from any prior session.
    _setFameStoreStatus('');
    renderFameStoreList();
    modal.removeAttribute('hidden');
    // Bind once: close button + backdrop click.
    if (!_fameStoreInitialized) {
        _fameStoreInitialized = true;
        document.getElementById('fame-store-close-btn').addEventListener('click', closeFameStore);
        document.getElementById('fame-store-backdrop').addEventListener('click', closeFameStore);
    }
    // Cache the live account fame on the global account so the HUD stays
    // in sync without an extra REST roundtrip.
    if (account) account.accountFame = _fameStoreCurrentBalance;
}

function closeFameStore() {
    const modal = document.getElementById('fame-store-modal');
    if (modal) modal.setAttribute('hidden', '');
}

function isFameStoreOpen() {
    const modal = document.getElementById('fame-store-modal');
    return !!(modal && !modal.hasAttribute('hidden'));
}

document.getElementById('play-btn').addEventListener('click', () => {
    if (selectedCharacter) {
        gameServerHost = document.getElementById('server-addr').value || 'useast';
        startGame();
    }
});

document.getElementById('delete-char-btn').addEventListener('click', async () => {
    if (!selectedCharacter) return;
    const className = ALL_CLASSES[selectedCharacter.characterClass] || 'Character';
    if (!confirm(`Delete ${className}? This is permanent!`)) return;

    const errorEl = document.getElementById('char-error');
    try {
        await api.deleteCharacter(selectedCharacter.characterUuid);
        account = await api.getAccount(api.accountGuid);
        selectedCharacter = null;
        showCharacterSelect();
    } catch (err) {
        errorEl.textContent = err.message;
    }
});

document.getElementById('create-char-btn').addEventListener('click', async () => {
    if (selectedClassId === null) return;
    const errorEl = document.getElementById('char-error');
    // Count only LIVE characters (no `deleted` timestamp). Soft-deleted
    // chars stay on the account for graveyard/leaderboard purposes — they
    // must NOT eat slots. Cap matches PlayerDataService.MAX_CHARACTERS.
    const aliveCount = account.characters
            ? account.characters.filter(c => c && !c.deleted).length
            : 0;
    const MAX_ALIVE = 15;
    if (aliveCount >= MAX_ALIVE) {
        errorEl.textContent = `Character limit reached (${MAX_ALIVE} max alive).`;
        return;
    }
    const btn = document.getElementById('create-char-btn');
    btn.disabled = true;
    btn.textContent = 'Creating...';
    try {
        await api.createCharacter(api.accountGuid, selectedClassId);
        account = await api.getAccount(api.accountGuid);
        showCharacterSelect();
    } catch (err) {
        errorEl.textContent = err.message;
    } finally {
        btn.disabled = false;
        btn.textContent = 'Create';
    }
});

document.getElementById('add-chest-btn').addEventListener('click', async () => {
    const errorEl = document.getElementById('char-error');
    const chestCount = account.playerVault ? account.playerVault.length : 0;
    if (chestCount >= 10) {
        errorEl.textContent = 'Vault chest limit reached (10 max).';
        return;
    }
    try {
        await api.createChest(api.accountGuid);
        account = await api.getAccount(api.accountGuid);
        const newCount = account.playerVault ? account.playerVault.length : 0;
        document.getElementById('chest-count').textContent = `Vault Chests: ${newCount}/10`;
    } catch (err) {
        errorEl.textContent = err.message;
    }
});

document.getElementById('change-pw-btn').addEventListener('click', async () => {
    const curr = document.getElementById('current-pw').value;
    const newPw = document.getElementById('new-pw').value;
    const confirm = document.getElementById('confirm-pw').value;
    const status = document.getElementById('pw-status');
    status.className = 'error';
    if (!curr || !newPw) { status.textContent = 'Fill in all fields'; return; }
    if (newPw !== confirm) { status.textContent = 'Passwords do not match'; return; }
    if (newPw.length < 4) { status.textContent = 'Password too short'; return; }
    try {
        await api.changePassword(curr, newPw);
        status.textContent = 'Password changed! Signing you back in...';
        status.className = 'error success';
        // Re-login with new password to get fresh session token
        const email = document.getElementById('email').value;
        const loginData = await api.login(email, newPw);
        account = await api.getAccount(loginData.accountGuid);
        status.textContent = 'Password changed successfully!';
        document.getElementById('current-pw').value = '';
        document.getElementById('new-pw').value = '';
        document.getElementById('confirm-pw').value = '';
        // Update the login form password field so next login works
        document.getElementById('password').value = newPw;
    } catch (e) {
        status.textContent = e.message;
    }
});

document.getElementById('logout-btn').addEventListener('click', () => {
    network.disconnect();
    api.clearSession();
    account = null;
    selectedCharacter = null;
    localChatRole = null;
    loginToken = null;
    loginEmail = '';
    loginPassword = '';
    // Clear guest credentials so a fresh guest account is created next time
    try {
        localStorage.removeItem('or_guest_email');
        localStorage.removeItem('or_guest_password');
        localStorage.removeItem('or_token');
    } catch (e) {}
    showScreen('login');
});

// --- Player Death ---
// Matches Java: GAME_OVER flag, send DeathAck, disconnect, show death screen
function handlePlayerDeath() {
    console.log('[GAME] Player died!');

    // Send DeathAckPacket to server
    network.send(PacketWriters.deathAck(game.playerId));

    // Disconnect from game server
    network.disconnect();

    // Stop game loop from processing input/rendering
    game.playerId = null;

    // Show death overlay
    showDeathScreen();
}

function showDeathScreen() {
    // Create overlay
    const overlay = document.createElement('div');
    overlay.id = 'death-overlay';
    overlay.innerHTML = `
        <div class="death-content">
            <h1 class="death-title">GAME OVER</h1>
            <p class="death-subtitle">${game.playerName} has fallen.</p>
            <p class="death-info">Your character has been lost to the realm.</p>
            <button id="death-charselect-btn">Select Character</button>
            <button id="death-quit-btn" class="secondary">Quit</button>
        </div>
    `;
    document.getElementById('game-screen').appendChild(overlay);

    const doCharSelect = () => {
        const ol = document.getElementById('death-overlay');
        if (ol) ol.remove();
        game.fullReset();
        lastXDir = null; lastYDir = null;
        selectedSlot = -1;
        lastInvKey = ''; lastLootKey = '';
        updateInventoryUI._logged = false;
        if (renderer) { renderer.destroy(); renderer = null; }

        if (account && api.sessionToken) {
            api.getAccount(api.accountGuid).then(acc => {
                account = acc;
                showCharacterSelect();
            }).catch(() => showScreen('login'));
        } else {
            showScreen('login');
        }
    };

    const doQuit = () => {
        const ol = document.getElementById('death-overlay');
        if (ol) ol.remove();
        game.fullReset();
        if (renderer) { renderer.destroy(); renderer = null; }
        showScreen('login');
    };

    // Use onclick instead of addEventListener to avoid duplicate handler issues
    document.getElementById('death-charselect-btn').onclick = doCharSelect;
    document.getElementById('death-quit-btn').onclick = doQuit;
}

// Realm transition: matches Java PlayState portal handling
// 1. Send UsePortalPacket  2. Clear local state  3. Send LoginAckPacket
function doRealmTransition(portal, isVault) {
    console.log(`[REALM] Starting transition, vault=${isVault}, portal=${portal?.id}`);

    // Send UsePortalPacket matching Java factory methods exactly:
    // toVault(): portalId=-1, toVault=1, toNexus=-1
    // from():    portalId=id, toVault=-1, toNexus=-1
    // Server checks: isToVault() = toVault != -1, isToNexus() = toNexus != -1
    // So we MUST send -1 (not 0) for "false" flags!
    // Check if portal is a vault portal (portalId=2) — treat as vault entry
    const isVaultPortal = portal && portal.portalId === 2;
    if (isVault || isVaultPortal) {
        // Prevent double vault entry
        if (game.mapId === 1) return;
        network.sendUsePortal(-1n, game.realmId || 0n, game.playerId, 1, -1);
    } else if (portal) {
        network.sendUsePortal(portal.id, game.realmId || 0n, game.playerId, -1, -1);
    }

    // Clear local state (matches Java Realm.loadMap)
    game.prepareRealmTransition();
    showTransitionScreen();

    // Reset renderer tile debug flag so new tiles get logged
    if (renderer) {
        renderer._tileDebugLogged = false;
        renderer._debugLogged = false;
    }

    // Reset movement state
    lastXDir = null; lastYDir = null;
    lastInvKey = ''; lastLootKey = '';

    // Tell server we're ready for new tiles (triggers sendImmediateLoadMap)
    network.sendLoginAck(game.playerId);
}

function returnToCharacterSelect() {
    network.disconnect();
    game.fullReset();
    lastXDir = null; lastYDir = null;
    selectedSlot = -1;
    lastInvKey = ''; lastLootKey = '';
    updateInventoryUI._logged = false;

    // Destroy renderer
    if (renderer) {
        renderer.destroy();
        renderer = null;
    }

    // Close the options menu if it's open (we're leaving the game screen)
    closeOptionsMenu();

    // Refresh account data and show character select
    if (account && api.sessionToken) {
        api.getAccount(api.accountGuid).then(acc => {
            account = acc;
            showCharacterSelect();
        }).catch(() => showCharacterSelect());
    } else {
        showCharacterSelect();
    }
}

// ────────────────────────────────────────────────────────────────────────
// In-game options menu
// ────────────────────────────────────────────────────────────────────────
// The menu is an overlay on top of the #game-screen. Opening it sets
// input.menuOpen = true which blocks movement/shoot/ability/chat keys.
// The game keeps ticking behind the menu — this is a multiplayer online
// game, so the world can't be paused. Close via ESC, backdrop click,
// "Return to Game" button. The "Home Menu" button calls
// returnToCharacterSelect() (full disconnect + char-select screen).

function openOptionsMenu() {
    const menuEl = document.getElementById('options-menu');
    if (!menuEl || !menuEl.hasAttribute('hidden')) return;
    menuEl.removeAttribute('hidden');
    input.menuOpen = true;
    // Clear any held movement keys so the player stops moving when the menu
    // pops up mid-stride. Otherwise they'll coast in whatever direction they
    // were moving while the menu is open.
    input.keys = {};
}

function closeOptionsMenu() {
    const menuEl = document.getElementById('options-menu');
    if (!menuEl || menuEl.hasAttribute('hidden')) return;
    // Cancel any in-progress key rebind so its capture-phase listener doesn't
    // leak past the menu close and silently capture the next key the user presses.
    if (_rebindCleanup) _rebindCleanup();
    menuEl.setAttribute('hidden', '');
    input.menuOpen = false;
    // Persist any changes made in the menu
    if (game && game.settings) saveSettings(game.settings);
}

function toggleOptionsMenu() {
    const menuEl = document.getElementById('options-menu');
    if (!menuEl) return;
    if (menuEl.hasAttribute('hidden')) openOptionsMenu();
    else closeOptionsMenu();
}

// Bind the menu's event handlers once at startup. Called from the end of
// initialization so DOM elements are guaranteed to exist.
function initOptionsMenu() {
    const menuEl = document.getElementById('options-menu');
    if (!menuEl) return;

    // Backdrop click = close (but clicks on the panel itself stay open)
    document.getElementById('options-backdrop').addEventListener('click', closeOptionsMenu);

    // Tab switching
    const tabBtns = menuEl.querySelectorAll('.options-tab');
    const tabPanels = menuEl.querySelectorAll('.options-tab-panel');
    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            tabBtns.forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
            tabPanels.forEach(p => p.classList.toggle('active', p.dataset.tab === tab));
        });
    });

    // Footer buttons
    document.getElementById('options-resume-btn').addEventListener('click', closeOptionsMenu);
    document.getElementById('options-home-btn').addEventListener('click', () => {
        closeOptionsMenu();
        returnToCharacterSelect();
    });

    // Mobile gear button opens the menu
    const mobileOptBtn = document.getElementById('mobile-options-btn');
    if (mobileOptBtn) {
        mobileOptBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openOptionsMenu();
        });
    }

    // ── Form control wiring — read initial values from game.settings ──
    const s = game.settings;

    // Graphics
    bindCheckbox('opt-hide-other-bullets', () => s.graphics.hideOtherPlayerBullets,
        v => s.graphics.hideOtherPlayerBullets = v);
    bindCheckbox('opt-show-damage-numbers', () => s.graphics.showDamageNumbers,
        v => s.graphics.showDamageNumbers = v);
    bindCheckbox('opt-show-player-names', () => s.graphics.showPlayerNames,
        v => s.graphics.showPlayerNames = v);
    bindCheckbox('opt-show-transition', () => s.graphics.showTransitionScreen,
        v => s.graphics.showTransitionScreen = v);
    bindSelect('opt-render-quality', () => s.graphics.renderQuality,
        v => s.graphics.renderQuality = v);
    bindSelect('opt-max-bullets', () => String(s.graphics.maxBulletsOnScreen),
        v => s.graphics.maxBulletsOnScreen = parseInt(v, 10));

    // Mobile controls
    bindRange('opt-joystick-sens', 'opt-joystick-sens-val',
        () => s.mobile.joystickSensitivity, v => s.mobile.joystickSensitivity = v,
        v => v.toFixed(1));
    bindCheckbox('opt-left-handed', () => s.mobile.leftHanded, v => s.mobile.leftHanded = v);
    bindCheckbox('opt-haptic', () => s.mobile.haptic, v => s.mobile.haptic = v);

    // Audio
    bindRange('opt-vol-master', 'opt-vol-master-val', () => s.audio.master,
        v => s.audio.master = v, v => Math.round(v * 100) + '%');
    bindRange('opt-vol-sfx', 'opt-vol-sfx-val', () => s.audio.sfx,
        v => s.audio.sfx = v, v => Math.round(v * 100) + '%');
    bindRange('opt-vol-music', 'opt-vol-music-val', () => s.audio.music,
        v => s.audio.music = v, v => Math.round(v * 100) + '%');

    // Keybind table (desktop controls tab)
    buildKeybindTable();
}

function bindCheckbox(id, get, set) {
    const el = document.getElementById(id);
    if (!el) return;
    el.checked = !!get();
    el.addEventListener('change', () => set(el.checked));
}

function bindSelect(id, get, set) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = String(get());
    el.addEventListener('change', () => set(el.value));
}

function bindRange(id, labelId, get, set, format) {
    const el = document.getElementById(id);
    const labelEl = document.getElementById(labelId);
    if (!el) return;
    el.value = String(get());
    if (labelEl) labelEl.textContent = format(get());
    el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        set(v);
        if (labelEl) labelEl.textContent = format(v);
    });
}

// Keybind table rows — only movement keys are actually rebindable for now.
// The rest are rendered as "locked" with a "coming soon" tag.
const KEYBIND_ROWS = [
    { action: 'moveUp',    label: 'Move Up',         locked: false },
    { action: 'moveDown',  label: 'Move Down',       locked: false },
    { action: 'moveLeft',  label: 'Move Left',       locked: false },
    { action: 'moveRight', label: 'Move Right',      locked: false },
    { action: 'shoot',     label: 'Shoot',           locked: true  },
    { action: 'ability',   label: 'Ability',         locked: true  },
    { action: 'chat',      label: 'Open Chat',       locked: true  },
    { action: 'autofire',  label: 'Toggle Autofire', locked: true  },
    { action: 'inventory', label: 'Open Inventory',  locked: true  },
    { action: 'menu',      label: 'Open Menu',       locked: true  },
    { action: 'hpPotion',  label: 'Use HP Potion',   locked: false },
    { action: 'mpPotion',  label: 'Use MP Potion',   locked: false },
    { action: 'rotateLeft',  label: 'Rotate Camera Left',  locked: false },
    { action: 'rotateRight', label: 'Rotate Camera Right', locked: false },
    { action: 'resetCamera', label: 'Reset Camera',        locked: false },
    { action: 'lootPickup',  label: 'Pick Up Loot',        locked: false }
];

function formatKeyCode(code) {
    if (!code) return '—';
    if (code.startsWith('Key')) return code.substring(3);
    if (code.startsWith('Mouse')) return 'Mouse' + code.substring(5);
    return code;
}

function buildKeybindTable() {
    const tableEl = document.getElementById('opt-keybind-table');
    if (!tableEl) return;
    tableEl.innerHTML = '';
    const bindings = game.settings.controls.bindings;
    for (const row of KEYBIND_ROWS) {
        const rowEl = document.createElement('div');
        rowEl.className = 'keybind-row' + (row.locked ? ' locked' : '');
        rowEl.innerHTML = `
            <span class="keybind-label">${row.label}</span>
            <span class="keybind-value">${formatKeyCode(bindings[row.action])}</span>
            ${row.locked ? '' : '<button type="button" class="keybind-rebind-btn">Rebind</button>'}
        `;
        if (!row.locked) {
            const btn = rowEl.querySelector('.keybind-rebind-btn');
            btn.addEventListener('click', () => startRebind(row.action, rowEl));
        }
        tableEl.appendChild(rowEl);
    }
}

let _rebindCleanup = null;
function startRebind(action, rowEl) {
    // Cancel any in-progress rebind
    if (_rebindCleanup) _rebindCleanup();

    rowEl.classList.add('rebinding');
    const valueEl = rowEl.querySelector('.keybind-value');
    valueEl.textContent = 'press key';

    const listener = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
            // Cancel rebind, restore original
            cleanup();
            valueEl.textContent = formatKeyCode(game.settings.controls.bindings[action]);
            return;
        }
        game.settings.controls.bindings[action] = e.code;
        valueEl.textContent = formatKeyCode(e.code);
        cleanup();
    };
    const cleanup = () => {
        rowEl.classList.remove('rebinding');
        window.removeEventListener('keydown', listener, true);
        _rebindCleanup = null;
    };
    _rebindCleanup = cleanup;
    // Capture phase so we intercept the key before the chat handler etc.
    window.addEventListener('keydown', listener, true);
}

// --- Game Start ---
async function startGame() {
    showScreen('game');

    // Mount the sprite-HUD prototype now that the game screen is visible.
    // Idempotent — re-entering startGame (reconnect) won't double-mount.
    mountSpriteHud().catch(e => console.warn('[ui-widgets] mount failed', e));

    // Make sure the chat panel is visible — a stale `.collapsed` class from
    // a previous session (or persisted DOM state across hot reload) would
    // hide #chat-messages and make every incoming SYSTEM / player message
    // appear silently dropped.
    const chatPanelEl = document.getElementById('chat-panel');
    if (chatPanelEl) chatPanelEl.classList.remove('collapsed');

    // Clean reset for reconnection — clear old handlers, state, renderer
    network.reset();
    game.fullReset();
    lastXDir = null; lastYDir = null;
    selectedSlot = -1;
    lastInvKey = ''; lastLootKey = '';
    if (renderer) { renderer.destroy(); renderer = null; }

    const statusEl = document.getElementById('connection-status');
    statusEl.textContent = 'Loading assets...';
    statusEl.className = '';

    // Init renderer
    const container = document.getElementById('game-canvas-container');
    renderer = new GameRenderer(container);
    await renderer.init();

    // Load game data
    try {
        const [tileData, enemyData, itemData, charClasses, portalData, projGroups, expLevels, mapData, lootContainerDefs, animData, classMaskData, dyeAssets, abilityData, passiveData, archetypeData] = await Promise.all([
            api.getGameData('tiles.json'),
            api.getGameData('enemies.json'),
            api.getGameData('game-items.json'),
            api.getGameData('character-classes.json'),
            api.getGameData('portals.json'),
            api.getGameData('projectile-groups.json'),
            api.getGameData('exp-levels.json'),
            api.getGameData('maps.json'),
            api.getGameData('loot-containers.json'),
            api.getGameData('animations.json'),
            // Per-class pixel masks (accessory vs clothing) painted in the
            // editor. Renderer uses them to recolor regions by dye id.
            api.getGameData('character-class-masks.json').catch(() => []),
            // Dye registry — maps dyeId to a recolor strategy. Solid colors
            // today; patterned cloths slot in here later without a wire change.
            api.getGameData('dye-assets.json').catch(() => []),
            // Phase 2: combat-rework ability + passive registries. Tolerate
            // empty/missing files — Phase 2A scaffolds, Phase 2B fills them.
            api.getGameData('abilities.json').catch(() => []),
            api.getGameData('passives.json').catch(() => []),
            // Weapon archetypes — drives client-side shot prediction's
            // attackSpeedMul / damageMul / rangeMul / projectileCount /
            // spreadRad / piercing so the predicted bullet shape matches
            // the server's authoritative spawn exactly. Without this load,
            // the client predicts plain shots and the server fires e.g. a
            // hammer's 0.55× attack rate + 1.55× damage shape — every shot
            // dedups poorly and the player sees ghosts.
            api.getGameData('weapon-archetypes.json').catch(() => [])
        ]);

        // Index by ID
        if (Array.isArray(tileData)) tileData.forEach(t => game.tileData[t.tileId] = t);
        else game.tileData = tileData;

        if (Array.isArray(enemyData)) enemyData.forEach(e => game.enemyData[e.enemyId] = e);
        else game.enemyData = enemyData;

        if (Array.isArray(itemData)) itemData.forEach(i => game.itemData[i.itemId] = i);
        else game.itemData = itemData;

        if (Array.isArray(charClasses)) charClasses.forEach(c => game.characterClasses[c.classId] = c);
        else game.characterClasses = charClasses;

        // Phase 2: index ability + passive data by id for hotbar resolution.
        game.abilityData = {};
        if (Array.isArray(abilityData)) abilityData.forEach(a => game.abilityData[a.id] = a);
        game.passiveData = {};
        if (Array.isArray(passiveData)) passiveData.forEach(p => game.passiveData[p.id] = p);

        // Index loot container definitions by tierId
        game.lootContainerDefs = {};
        if (Array.isArray(lootContainerDefs)) lootContainerDefs.forEach(d => game.lootContainerDefs[d.tierId] = d);

        // Index animation definitions by "type:id" key
        game.animations = {};
        if (Array.isArray(animData)) animData.forEach(a => game.animations[`${a.objectType}:${a.objectId}`] = a);

        if (Array.isArray(portalData)) portalData.forEach(p => game.portalData[p.portalId] = p);
        else game.portalData = portalData;

        if (Array.isArray(projGroups)) projGroups.forEach(p => game.projectileGroups[p.projectileGroupId] = p);
        else game.projectileGroups = projGroups;

        // Index weapon archetypes by id for shot prediction.
        game.weaponArchetypes = {};
        if (Array.isArray(archetypeData)) archetypeData.forEach(a => game.weaponArchetypes[a.id] = a);

        game.expLevels = expLevels;

        // Index class masks by classId, and a secondary index by (classId, row, col)
        // for fast lookup at render time.
        game.classMasks = {};
        game.classMaskFrameIndex = {}; // key: `${classId}:${row}:${col}` -> frame
        if (Array.isArray(classMaskData)) {
            for (const entry of classMaskData) {
                game.classMasks[entry.classId] = entry;
                if (Array.isArray(entry.frames)) {
                    for (const f of entry.frames) {
                        game.classMaskFrameIndex[`${entry.classId}:${f.row}:${f.col}`] = f;
                    }
                }
            }
        }

        // Index dye assets by dyeId.
        game.dyeAssets = {};
        if (Array.isArray(dyeAssets)) {
            for (const d of dyeAssets) game.dyeAssets[d.dyeId] = d;
        }

        // Store map data in renderer for tile size lookups
        renderer.setMapData(mapData);
    } catch (e) {
        console.error('Failed to load game data:', e);
    }

    // Load sprite sheets — union of the hardcoded baseline (HUD chrome,
    // legacy bundled art) and every spriteKey referenced by the loaded
    // game-data JSONs. This matches the native client's
    // GameSpriteManager.collectAllSpriteKeys() so newly-uploaded sheets
    // (e.g. a 16x16 class sheet added via the editor) are auto-discovered
    // without a code change here.
    statusEl.textContent = 'Loading sprites...';
    const spriteSheetSet = new Set(SPRITE_SHEETS);
    const _addKey = (k) => { if (k && typeof k === 'string') spriteSheetSet.add(k); };
    const _walkSpriteKey = (obj) => { if (obj && obj.spriteKey) _addKey(obj.spriteKey); };
    Object.values(game.tileData || {}).forEach(_walkSpriteKey);
    Object.values(game.enemyData || {}).forEach(_walkSpriteKey);
    Object.values(game.itemData || {}).forEach(_walkSpriteKey);
    Object.values(game.portalData || {}).forEach(_walkSpriteKey);
    Object.values(game.projectileGroups || {}).forEach(_walkSpriteKey);
    Object.values(game.lootContainerDefs || {}).forEach(_walkSpriteKey);
    Object.values(game.animations || {}).forEach(_walkSpriteKey);
    Object.values(game.dyeAssets || {}).forEach(_walkSpriteKey);
    for (const sheet of spriteSheetSet) {
        const key = sheet.replace('.png', '');
        await renderer.loadTexture(key, api.getSpriteUrl(sheet));
    }

    // Build tile textures from definitions
    renderer.buildTileTextures(game.tileData);

    // Connect to game server
    statusEl.textContent = 'Connecting to game server...';
    setupNetworkHandlers();

    network.onConnect = () => {
        // Race: the WebSocket can complete its handshake AFTER the user has
        // navigated back to character select (which clears selectedCharacter
        // -> null). Without this guard the login send threw
        //   "Cannot read properties of null (reading 'characterUuid')"
        // — visible to the user as a hard error in the JS console even
        // though there's nothing to do here anymore.
        if (!selectedCharacter) {
            console.warn('[NET] onConnect fired but no character selected — ignoring.');
            return;
        }
        statusEl.textContent = 'Logging in...';
        statusEl.className = '';
        // Send login command (prefer token-based auth, fall back to email+password)
        network.sendLogin(
            selectedCharacter.characterUuid,
            loginToken ? '' : loginEmail,
            loginToken ? '' : loginPassword,
            loginToken
        );
    };

    network.onDisconnect = () => {
        statusEl.textContent = 'Disconnected';
        statusEl.className = 'error';
    };

    network.connect(gameServerHost);

    // Init mobile touch controls
    initTouchControls(input);

    // Double-tap = use ability at tap location
    setDoubleTapHandler((screenX, screenY) => {
        if (!game.playerId || !renderer) return;
        const world = renderer.getWorldCoords(screenX, screenY, game);
        tryUseAbility(world.x, world.y);
    });

    // Start game loop
    requestAnimationFrame(gameLoop);
}

// --- Network Handlers ---
function setupNetworkHandlers() {
    network.on(PacketId.COMMAND, (data) => {
        // commandId 2 = LOGIN_RESPONSE
        if (data.commandId === 2) {
            try {
                const loginResp = JSON.parse(data.command);
                if (loginResp.success) {
                    // Use playerId from binary CommandPacket (exact BigInt),
                    // NOT from JSON (loses precision for int64 > 2^53)
                    game.playerId = data.playerId;
                    game.classId = loginResp.classId;
                    game.cameraX = loginResp.spawnX;
                    game.cameraY = loginResp.spawnY;
                    // Clear any pending click state so stale right-clicks
                    // from the login screen don't fire an ability on join
                    input.mouseClicked = [false, false, false];
                    console.log(`[LOGIN] playerId=${game.playerId} (type=${typeof game.playerId}), ` +
                        `classId=${game.classId}, spawn=(${game.cameraX}, ${game.cameraY})`);

                    // Store local player's chatRole from server
                    if (loginResp.chatRole) localChatRole = loginResp.chatRole;

                    // Create local player entity
                    game.players.set(game.playerId, {
                        id: game.playerId,
                        name: account.accountName || 'Player',
                        chatRole: localChatRole || null,
                        classId: loginResp.classId,
                        pos: { x: loginResp.spawnX, y: loginResp.spawnY },
                        targetX: loginResp.spawnX,
                        targetY: loginResp.spawnY,
                        dx: 0, dy: 0,
                        size: 32,
                        animFrame: 0, animTimer: 0, facing: 'right'
                    });

                    // Initialize inventory from login account data
                    // (don't wait for first UpdatePacket which may be delayed)
                    if (loginResp.account && loginResp.account.characters) {
                        const myChar = loginResp.account.characters.find(
                            c => c.characterUuid === selectedCharacter.characterUuid
                        );
                        if (myChar && myChar.items) {
                            // Build inventory array from GameItemRefDto set.
                            // Phase 1B: inventory grew from 20 -> 21 slots
                            // (5 equipment + 16 backpack).
                            const inv = new Array(21).fill(null);
                            for (const ref of myChar.items) {
                                if (ref.slotIdx >= 0 && ref.slotIdx < 21) {
                                    const itemDef = game.itemData[ref.itemId];
                                    if (itemDef) {
                                        inv[ref.slotIdx] = { ...itemDef, uid: ref.itemUuid || '' };
                                    }
                                }
                            }
                            game.inventory = inv;
                            lastInvKey = '';
                        }
                    }

                    // Send login ack and start heartbeat
                    network.sendLoginAck(game.playerId);
                    network.onHeartbeatSend = () => perfMetrics.recordHeartbeatSend();
                    network.startHeartbeat(game.playerId);

                    const statusEl = document.getElementById('connection-status');
                    statusEl.textContent = 'Connected';
                    statusEl.className = 'connected';

                    addChatMessage('SYSTEM', `Welcome to OpenRealm Server 0.6.0 — Playing as ${CLASS_NAMES[loginResp.classId]}`);
                } else {
                    const statusEl = document.getElementById('connection-status');
                    statusEl.textContent = 'Login failed';
                    statusEl.className = 'error';
                }
            } catch (e) {
                console.error('Failed to parse login response:', e);
            }
        }
        // commandId 4 = SERVER_ERROR
        else if (data.commandId === 4) {
            try {
                const err = JSON.parse(data.command);
                addChatMessage('SYSTEM', `Error: ${err.message}`);
            } catch (e) {}
        }
        // commandId 5 = PLAYER_ACCOUNT
        else if (data.commandId === 5) {
            try {
                const accMsg = JSON.parse(data.command);
                if (accMsg.account) account = accMsg.account;
            } catch (e) {}
        }
    });

    network.on(PacketId.LOAD_MAP, (data) => {
        // Detect realm/map change BEFORE handleLoadMap mutates game state.
        // The server streams LoadMapPacket at ~4 Hz to deliver incremental
        // tile data on the SAME map; we must not reap entities or rebuild
        // the entire tile layer for those — that's what was making portals
        // and enemies blink while the player walked around the nexus.
        const realmChanged = game.realmId !== data.realmId || game.mapId !== data.mapId;
        console.log(`[GAME] LoadMap: realmId=${data.realmId}, mapId=${data.mapId}, ` +
            `size=${data.mapWidth}x${data.mapHeight}, tiles=${data.tiles.length}, ` +
            `realmChanged=${realmChanged}`);
        // Tile data for the new realm has arrived — clear the awaiting flag
        // so the transition screen can dismiss even if the local player's
        // teleport ObjectMovePacket gets dropped or arrives out of order.
        // Previously the screen could stay grey forever when ObjectMove was
        // missed, since that was the only signal that flipped the flag.
        if (realmChanged && game.awaitingRealmTransition) {
            game.awaitingRealmTransition = false;
        }
        game.handleLoadMap(data);
        if (realmChanged) {
            // Defensive entity wipe on a confirmed realm transition. The
            // client-initiated transition path (game.prepareRealmTransition,
            // fired on portal click / F2-tp) clears entity maps too, but
            // there's a window — typically 100-500 ms — between that
            // initiation and the server's LoadMapPacket landing. Any
            // LoadPacket / UpdatePacket that arrives in that window can
            // repopulate the maps with stale entities from the OLD realm
            // (other players, portals, sometimes enemies). They then sit
            // in the new realm at their old-world coords because the
            // server never explicitly Unloads them (the new ledger
            // doesn't contain them, so no diff fires). Re-clear here on
            // the server-confirmed transition to flush any that snuck in.
            // Local player stays in this.players (cleared separately on
            // logout / death).
            const localId = game.playerId;
            const localPlayer = game.players.get(localId);
            game.players.clear();
            if (localPlayer != null) game.players.set(localId, localPlayer);
            game.enemies.clear();
            game.bullets.clear();
            if (game.lootContainers) game.lootContainers.clear();
            game.portals.clear();
            // Drop the fixed-timestep tick backlog. If the LoadMap arrived
            // during a long frame (asset decode, GC pause) the accumulator
            // may hold up to 250 ms of "owed" ticks from the OLD realm — the
            // very next processInput() call would drain them all at once and
            // send ~16 stale-direction packets at the new realm spawn before
            // the keyboard sample for the new frame even runs. Wipe so the
            // new realm starts from a clean 0-tick budget.
            simAccumulator = 0;
        }
        if (renderer) {
            renderer.updateTileSize(data.mapId);
            if (realmChanged) {
                // True realm change: drop entity pool + force tile rebuild.
                renderer.prepareForNewRealm();
            } else if (data.tiles.length > 0) {
                // Same-map LoadMap stream is delivering new tiles. We must
                // rebuild the tile layer or the player will outrun the
                // cached region and walk into "void". Entities are NOT
                // touched here (the entity reap is gated to actual realm
                // changes via prepareForNewRealm) — that's what fixed the
                // 4 Hz portal/enemy blink without breaking tile streaming.
                renderer.invalidateTileCache();
            }
            game.tileSize = renderer.tileSize;
            renderer._tileDebugLogged = false;
        }
        // Build minimap tile cache only on actual map change
        if (!minimap) {
            minimap = new Minimap(document.getElementById('minimap-canvas'));
            minimap.onTeleport = (playerName) => {
                handleChatCommand('/tp ' + playerName);
                addChatMessage('SYSTEM', `Teleporting to ${playerName}...`);
            };
        }
        // Initialize/resize minimap tile cache on map dimension change,
        // then paint the tiles that just arrived
        minimap.buildTileCache(game);
        minimap.paintTiles(game, data.tiles);
    });
    network.on(PacketId.LOAD, (data) => {
        game.handleLoad(data);
        // Force loot UI refresh when containers change
        if (data.containers.length > 0) {
            lastLootKey = '';
            for (const c of data.containers) {
                const itemIds = c.items.map(i => i ? i.itemId : -1);
                // Loot container log removed for performance
            }
        }
    });
    network.on(PacketId.UNLOAD, (data) => {
        game.handleUnload(data);
        if (data.containers.length > 0) { lastLootKey = ''; }
    });
    network.on(PacketId.OBJECT_MOVE, (data) => game.handleObjectMove(data));
    network.on(PacketId.UPDATE, (data) => {
        game.handleUpdate(data);
        // Force inv refresh when our inventory updates
        if (data.playerId === game.playerId) {
            lastInvKey = ''; lastLootKey = '';
            forgeInventoryChanged();
        }
    });

    network.on(PacketId.TEXT, (data) => {
        console.log('[CHAT] TEXT packet received: from=', data.from, ' to=', data.to, ' msg=', data.message);
        // EVENT_MARKER packets are out-of-band minimap updates, not chat.
        // Body is one of:
        //   "ADD|eventId|bossId|x|y|name"
        //   "REMOVE|bossId"
        // The server re-broadcasts ADD every ~3s so newly-joined clients
        // pick up active events without needing snapshot history.
        if (data.from === 'EVENT_MARKER') {
            try {
                const parts = (data.message || '').split('|');
                if (parts[0] === 'ADD' && parts.length >= 6) {
                    if (!game.eventMarkers) game.eventMarkers = new Map();
                    const bossId = parts[2];
                    game.eventMarkers.set(bossId, {
                        eventId: parseInt(parts[1]),
                        bossId,
                        x: parseFloat(parts[3]),
                        y: parseFloat(parts[4]),
                        name: parts.slice(5).join('|'),
                        lastSeen: Date.now()
                    });
                } else if (parts[0] === 'REMOVE' && parts.length >= 2) {
                    if (game.eventMarkers) game.eventMarkers.delete(parts[1]);
                }
            } catch (e) { /* malformed marker — ignore */ }
            return; // never display in chat
        }

        // Any failure in the SYSTEM-sniff blocks below must NOT prevent the
        // chat line from rendering — that's the path that broke "chat looks
        // dead even though the server is broadcasting fine". Wrap the
        // optional side-effects in try/catch so addChatMessage always runs.
        try { game.handleText(data); } catch (e) { console.warn('[CHAT] handleText error:', e); }
        try {
            // Capture zone name during realm transitions (server no longer
            // sends Difficulty/Enemies lines — those skulls are gone now).
            if (game.transitionActive && data.from === 'SYSTEM' && !game.transitionZoneName) {
                game.transitionZoneName = data.message;
            }
            // Party-invite hook: server sends "X invited you to a party. Type
            // /party accept or /party decline." We sniff that pattern and
            // surface a left-side prompt with Accept / Decline buttons so the
            // invitee doesn't have to type the chat command.
            if (data.from === 'SYSTEM') {
                const m = String(data.message || '').match(/^(.+?) invited you to a party/);
                if (m) _showPartyInvitePrompt(m[1]);
                if (String(data.message || '').toLowerCase() === 'cooldowns reset') {
                    clearAllHotbarCooldowns();
                    _lastAbilityCastMs = 0;
                }
            }
        } catch (e) { console.warn('[CHAT] system-sniff error:', e); }
        // Look up sender's chatRole from player map for name coloring.
        // Never let a lookup miss stop the chat line from rendering.
        let senderRole = null;
        try { senderRole = game.getPlayerRoleByName(data.from); } catch (e) { /* ignore */ }
        addChatMessage(data.from, data.message, senderRole);
    });

    network.on(PacketId.TEXT_EFFECT, (data) => {
        game.handleTextEffect(data);
    });

    network.on(PacketId.PLAYER_DEATH, (data) => {
        if (data.playerId === game.playerId) {
            handlePlayerDeath();
        }
    });

    network.on(PacketId.PLAYER_STATE, (data) => {
        game.handlePlayerState(data);
    });

    // Phase 4 — party MVP. Server pushes the full roster snapshot on roster
    // change + at ~2Hz. partyId=0 means "you are no longer in a party" → the
    // client tears down the party UI rows.
    network.on(PacketId.PARTY_UPDATE, (data) => {
        game.partyId = data.partyId || 0;
        game.partyMembers = Array.isArray(data.members) ? data.members : [];
    });

    // Server reconciliation: server sends authoritative position + last processed input seq.
    // Client discards acknowledged inputs and replays remaining ones from server position.
    network.on(PacketId.PLAYER_POS_ACK, (data) => {
        game.handlePosAck(data);
    });

    network.on(PacketId.GLOBAL_PLAYER_POSITION, (data) => {
        game.handleGlobalPlayerPosition(data);
    });

    network.on(PacketId.HEARTBEAT, (data) => {
        // Server echoes our heartbeat back with our original timestamp.
        // Measure true RTT from the timestamp we sent.
        const sent = Number(data.timestamp);
        const rtt = Date.now() - sent;
        if (rtt > 0 && rtt < 5000) {
            perfMetrics.recordHeartbeatResponse(rtt);
        }
    });

    network.on(PacketId.ABILITY_CAST_START, (data) => {
        // Track an in-progress cast per visible player. The renderer reads
        // game.activeCasts[playerId] to draw a sprite-fill overlay (bottom→
        // top) while the cast is active. Auto-cleared on completion by the
        // renderer (no explicit cast-finish packet).
        if (!data || data.playerId == null || !data.durationMs) return;
        if (!game.activeCasts) game.activeCasts = {};
        game.activeCasts[data.playerId] = {
            abilityId: data.abilityId,
            startTime: Date.now(),
            durationMs: data.durationMs
        };
    });
    network.on(PacketId.CREATE_EFFECT, (data) => {
        // Visual particle effect — add to game's effect queue for rendering
        game.addVisualEffect({
            type: data.effectType,
            x: data.posX, y: data.posY,
            radius: data.radius,
            duration: data.duration,
            targetX: data.targetPosX, targetY: data.targetPosY,
            tier: data.tier || 0,
            startTime: Date.now()
        });
    });

    network.on(PacketId.OPEN_FORGE, (data) => {
        if (data && data.playerId != null) openForgeModal();
    });

    network.on(PacketId.OPEN_POTION_STORAGE, (data) => {
        if (!data || data.playerId == null) return;
        openPotionStorageModal(data.items || []);
    });

    network.on(PacketId.POTION_STORAGE_UPDATE, (data) => {
        if (!data || data.playerId == null) return;
        refreshPotionStorage(data.items || []);
    });

    // Potion-storage UI module — built on first init, reused thereafter.
    initPotionStorageUI({ network, game, getItemSpriteUrl });

    network.on(PacketId.OPEN_FAME_STORE, (data) => {
        if (!data || data.playerId == null) return;
        // Server sends the fresh fame total in the packet so we don't need to
        // re-fetch the account REST endpoint to display it.
        openFameStore(Number(data.accountFame) || 0);
    });

    // Trading handlers managed by trade.js module
    initTradeUI(game, network, addChatMessage, () => {
        lastInvKey = ''; lastLootKey = '';
    });

    // Forge UI handlers (forge.js module). Expose getItemSpriteUrl so the
    // forge can render the dropped sprite in its zones and pixel editor.
    window.getItemSpriteUrl = getItemSpriteUrl;

    // Sprite-HUD player viewport — ui-widgets.js's playerView canvas calls
    // this every frame to redraw the local player's class sprite with
    // the current dye applied. Reuses drawClassIcon (idle-front frame).
    // Static idle-front frame for the HUD preview — drawClassIcon already
    // uses idle_front (not the live walk/attack frame) so it never mirrors
    // the in-world animation. We also skip the redraw entirely when class
    // + dye haven't changed; saves a per-frame canvas blit.
    window.renderHudPlayerSprite = (canvas) => {
        if (!canvas) return;
        const me = game.players?.get?.(game.playerId);
        const classId = (me && me.classId != null)
            ? me.classId
            : (selectedCharacter?.characterClass ?? 0);
        const dyeId = (game.dyeId != null) ? game.dyeId : (me?.dyeId ?? 0);
        const key = classId + ':' + dyeId;
        if (canvas.dataset.lastKey === key) return; // no change — skip redraw
        canvas.dataset.lastKey = key;
        drawClassIcon(canvas, classId, dyeId);
    };

    // Slot interaction handlers — sprite-HUD slots in ui-widgets.js call
    // these on click/right-click/drag/hover. Same code path the legacy
    // #inv-slots / #equip-slots use; only the slot DOM differs.
    window.__game = game; // ui-widgets.js reads inventory from here
    window.drawClassIcon = drawClassIcon; // trade.js nearby-list class sprites
    window.handleChatCommand = handleChatCommand; // trade overlay confirm/cancel
    window.toggleTradeSelection = toggleTradeSelection; // trade overlay slot click
    window.onSlotClick = onSlotClick;
    window.onSlotRightClick = onSlotRightClick;
    window.startDrag = startDrag;
    window.showItemTooltip = showItemTooltip;
    window.positionItemTooltip = positionItemTooltip;
    window.hideItemTooltip = hideItemTooltip;
    window.getItemBaseSpriteUrl = (item) => {
        // Always return the un-enchanted sprite for use in the pixel editor.
        if (!item) return null;
        const def = game.itemData?.[item.itemId];
        if (!def || !def.spriteKey) return null;
        if (renderer) {
            const url = renderer.getSpriteDataUrl(def.spriteKey, def.col || 0, def.row || 0,
                def.spriteSize || 8, def.spriteHeight || 0);
            if (url) return url;
        }
        _ensureSpriteSheet(def.spriteKey);
        return _extractSprite(def.spriteKey, def.col || 0, def.row || 0, def.spriteSize || 8, def.spriteHeight || 0);
    };
    initForgeUI({ game, network, renderer, refreshInventory: () => {
        lastInvKey = ''; lastLootKey = '';
    }});
}

// --- Performance Metrics ---
const perfMetrics = {
    fps: 0, _frameCount: 0, _lastFpsSample: 0,
    ping: 0, jitter: 0,
    _pingSamples: [], _lastHeartbeatSend: 0,
    _lastServerPacketTime: 0,
    memoryMB: 0,
    update(timestamp) {
        // FPS counter (sampled every 500ms)
        this._frameCount++;
        if (timestamp - this._lastFpsSample >= 500) {
            this.fps = Math.round(this._frameCount / ((timestamp - this._lastFpsSample) / 1000));
            this._frameCount = 0;
            this._lastFpsSample = timestamp;
        }
        // Memory (if available)
        if (performance.memory) {
            this.memoryMB = (performance.memory.usedJSHeapSize / 1048576).toFixed(1);
        }
    },
    recordHeartbeatSend() {
        this._lastHeartbeatSend = Date.now();
    },
    // Called when the server echoes back our heartbeat with the original timestamp.
    // rtt = actual round-trip time measured from our timestamp.
    recordHeartbeatResponse(rtt) {
        this._pingSamples.push(rtt);
        if (this._pingSamples.length > 10) this._pingSamples.shift();
        // Ping = average RTT / 2 (one-way estimate)
        const avg = this._pingSamples.reduce((a, b) => a + b, 0) / this._pingSamples.length;
        this.ping = Math.round(avg / 2);
        // Jitter = stddev of one-way samples
        const pingAvg = avg / 2;
        const variance = this._pingSamples.reduce((sum, s) => sum + ((s / 2) - pingAvg) ** 2, 0) / this._pingSamples.length;
        this.jitter = Math.round(Math.sqrt(variance));
    }
};

// --- Game Loop ---
let lastTime = 0;
function gameLoop(timestamp) {
    if (lastTime === 0) lastTime = timestamp; // prevent massive first-frame dt
    const dt = Math.min((timestamp - lastTime) / 1000, 0.05); // Cap delta at 50ms
    lastTime = timestamp;
    perfMetrics.update(timestamp);
    // Feed measured RTT into game state for bullet fast-forward calculations.
    // perfMetrics.ping is one-way (RTT/2), so multiply back to get full RTT.
    game._lastPingMs = perfMetrics.ping * 2;

    if (currentScreen === 'game' && game.playerId !== null) {
        // Process input
        processInput(dt);

        // Update interpolation
        game.updateInterpolation(dt);

        // Render
        if (renderer) {
            renderer.render(game);
        }

        // Update minimap
        if (minimap) minimap.render(game);

        // Update HUD + perf overlay
        updateHUD();
        updatePerfOverlay();
    }

    requestAnimationFrame(gameLoop);
}

// --- Fixed 64Hz Simulation Tick ---
// Decoupled from render frame rate. Client simulates at exactly 64Hz to match server.
const SIM_TICK_RATE = 64;
const SIM_TICK_MS = 1000.0 / SIM_TICK_RATE;
const SIM_TICK_SEC = 1.0 / SIM_TICK_RATE;
let simAccumulator = 0; // ms of unprocessed time

// Build dirFlags bitmask from current keyboard/touch state
function sampleDirFlags() {
    if (input.chatMode || input.menuOpen) return 0;
    let flags = 0;
    if (isTouchDevice()) {
        const joy = getJoystickDir();
        if (joy.yDir === 0) flags |= 0x01; // up
        if (joy.yDir === 1) flags |= 0x02; // down
        if (joy.xDir === 3) flags |= 0x04; // left
        if (joy.xDir === 2) flags |= 0x08; // right
    } else {
        // Movement keys are rebindable via the options menu (settings.controls.bindings).
        // Arrow keys are always available as a fallback regardless of rebindings.
        const b = (game.settings && game.settings.controls && game.settings.controls.bindings) || {};
        if (input.isKeyDown(b.moveUp    || 'KeyW') || input.isKeyDown('ArrowUp'))    flags |= 0x01;
        if (input.isKeyDown(b.moveDown  || 'KeyS') || input.isKeyDown('ArrowDown'))  flags |= 0x02;
        if (input.isKeyDown(b.moveLeft  || 'KeyA') || input.isKeyDown('ArrowLeft'))  flags |= 0x04;
        if (input.isKeyDown(b.moveRight || 'KeyD') || input.isKeyDown('ArrowRight')) flags |= 0x08;
    }
    // Cancel opposing directions
    if ((flags & 0x01) && (flags & 0x02)) flags &= ~(0x01 | 0x02);
    if ((flags & 0x04) && (flags & 0x08)) flags &= ~(0x04 | 0x08);
    return flags;
}

// Camera rotation speed (radians/sec) — continuous while Q/E held
const CAM_ROTATE_SPEED = Math.PI; // 180 deg/sec

// Convert screen-space cardinal dirFlags into a world-space unit vector,
// rotated by -cameraAngle so a key press of "north" walks the player toward
// camera-relative-up regardless of how the camera is rotated.
//
// The previous rotateDirectionFlags() snapped to nearest of 8 directions (the
// 4-bit dirFlags wire format couldn't carry an angle). The new wire format
// (PlayerMovePacket vx/vy) is continuous, so any camera angle now produces
// continuous movement direction.
function screenDirFlagsToWorldVector(flags, cameraAngle) {
    if (flags === 0) return { vx: 0, vy: 0 };
    let dx = 0, dy = 0;
    if (flags & 0x01) dy -= 1; // up
    if (flags & 0x02) dy += 1; // down
    if (flags & 0x04) dx -= 1; // left
    if (flags & 0x08) dx += 1; // right
    const len = Math.hypot(dx, dy);
    if (len === 0) return { vx: 0, vy: 0 };
    dx /= len; dy /= len;
    if (cameraAngle === 0) return { vx: dx, vy: dy };
    // Rotate screen-space → world-space by -cameraAngle
    const c = Math.cos(-cameraAngle);
    const s = Math.sin(-cameraAngle);
    return { vx: dx * c - dy * s, vy: dx * s + dy * c };
}

// Cast the equipped ability (slot 1) at world coords (tx, ty) iff the
// player has enough MP. Returns true on success (packet sent + mana
// optimistically deducted), false if the cast was suppressed.
//
// Why this exists: previously the right-click handler called
// network.sendUseAbility unconditionally and predicted projectile
// spawn locally. The server *does* enforce MP gating, so the cast was
// silently rejected when out of mana — but the client still drew the
// predicted bullets for a brief window before they were unloaded, and
// the player saw "I'm casting!" feedback that wasn't real. Gating the
// send (and the prediction) up-front fixes the false feedback loop.
//
// Optimistic mana deduction: spam-clicks within a single round-trip
// would otherwise all see the un-deducted mana and pass the gate,
// queuing N sends for a single allowed cast. Deducting immediately
// keeps the gate honest until the next UpdatePacket reconciles.
// Client-side cooldown matching the server's 1s ability gate. Without this,
// spam-clicking right-click within a single round-trip queued N sends for
// the single allowed cast — the server rejects the extras silently but the
// client still spawned predicted projectiles for each, and abilities whose
// item def has no .effect (so cost==0) had no mana gate either, letting
// them fire effectively unlimited until the server reply caught up.
const ABILITY_COOLDOWN_MS = 1000;
let _lastAbilityCastMs = 0;

/** Resolve the local player's class. */
function _localClass() {
    const local = game.getLocalPlayer ? game.getLocalPlayer() : null;
    const classId = local ? local.classId : game.classId;
    return game.characterClasses ? game.characterClasses[classId] : null;
}

/** Phase 2: get the ability id bound to a hotbar slot for the local player.
 *  Reads class.abilityTree.defaultHotbar (transient — no per-player binding
 *  persistence yet, hotswap lands in Phase 2C/server). Returns 0 if empty. */
function getHotbarAbilityId(slot) {
    const cls = _localClass();
    if (!cls || !cls.abilityTree || !cls.abilityTree.defaultHotbar) return 0;
    return cls.abilityTree.defaultHotbar[slot] || 0;
}

/** Get the {Ability} data object for a hotbar slot, or null. */
function getHotbarAbility(slot) {
    const id = getHotbarAbilityId(slot);
    if (!id || !game.abilityData) return null;
    return game.abilityData[id] || null;
}

/** Class always-on passive (far-left slot of the ability bar). */
function getClassPassive() {
    const cls = _localClass();
    if (!cls || !cls.abilityTree) return null;
    const pid = cls.abilityTree.passive || 0;
    if (!pid || !game.passiveData) return null;
    return game.passiveData[pid] || null;
}

/** Phase 1B compat: legacy class ability (read via item table) — used as
 *  fallback for the MP cost gate when the new abilities.json is empty. */
function getLegacyAbilityItem() {
    const cls = _localClass();
    const aid = cls ? cls.classAbilityId : 0;
    if (!aid || !game.itemData) return null;
    return game.itemData[aid] || null;
}

/**
 * Send the ability and locally predict any projectile_group projectiles
 * for it. SHARED by right-click and the 1/2/3/4 hotbar keys — without this
 * helper, the right-click path was predicting bullets (snappy feel) while
 * the keypress path was not (projectiles only appeared after the server
 * round-trip), producing inconsistent behaviour for the same ability.
 *
 * Returns true if the cast was actually issued (mana/cd ok), false otherwise.
 */
function castWithPrediction(world, abilityIndex) {
    const local = game.getLocalPlayer();
    if (!tryUseAbility(world.x, world.y, abilityIndex) || !local) return false;

    // Predict any PROJECTILE_GROUP projectiles. AoE-only abilities (no
    // projectile group) have nothing to predict — the server's
    // CreateEffectPacket carries the visual when it arrives.
    const ab = getHotbarAbility(abilityIndex);
    const legacyAb = (abilityIndex === 0) ? getLegacyAbilityItem() : null;
    let projGroupId = 0;
    if (ab && ab.effects) {
        const pgEffect = ab.effects.find(e => e.type === 'PROJECTILE_GROUP');
        if (pgEffect) projGroupId = pgEffect.projectileGroupId;
    }
    if (!projGroupId && legacyAb && legacyAb.damage) projGroupId = legacyAb.damage.projectileGroupId || 0;
    const pg = projGroupId ? game.projectileGroups[projGroupId] : null;
    if (!pg || !pg.projectiles || pg.projectiles.length === 0) return true;

    const halfSize = (local.size || 28) / 2;
    const cx = local.pos.x + halfSize;
    const cy = local.pos.y + halfSize;
    const baseAngle = -(Math.atan2(world.y - cy, world.x - cx) - Math.PI / 2);
    // Mirror server's two paths from RealmManagerServer.handleUseAbility:
    //   has-effect + damage  → angle = playerToCursor + proj.angle
    //                          source = PLAYER unless positionMode != TARGET_PLAYER.
    //   damage-only          → angle = proj.angle (raw), source = CURSOR.
    const hasEffect = !!(legacyAb && legacyAb.effect && legacyAb.effect.effectId);
    const shootSeq = ++projectileCounter;
    for (let pi = 0; pi < pg.projectiles.length; pi++) {
        const proj = pg.projectiles[pi];
        const projAngleOffset = parseFloat(proj.angle) || 0;
        const localId = -(shootSeq * 100 + pi);
        let startX, startY, finalAngle;
        if (hasEffect) {
            const targetsPlayer = (proj.positionMode == null) || (proj.positionMode === 0);
            if (targetsPlayer) { startX = cx - halfSize; startY = cy - halfSize; }
            else { startX = world.x - halfSize; startY = world.y - halfSize; }
            finalAngle = baseAngle + projAngleOffset;
        } else {
            // Ability-only (no legacy item effect) — TARGET_PLAYER projectiles
            // still spawn at the player and aim at cursor; everything else
            // spawns at cursor with its own preset angle.
            const targetsPlayer = (proj.positionMode == null) || (proj.positionMode === 0);
            if (targetsPlayer) {
                startX = cx - halfSize; startY = cy - halfSize;
                finalAngle = baseAngle + projAngleOffset;
            } else {
                startX = world.x - halfSize; startY = world.y - halfSize;
                finalAngle = projAngleOffset;
            }
        }
        game.bullets.set(localId, {
            id: localId,
            projectileId: projGroupId,
            pos: { x: startX, y: startY },
            angle: finalAngle,
            magnitude: proj.magnitude || 3,
            range: proj.range || 400,
            size: proj.size || 16,
            damage: 0,
            amplitude: proj.amplitude || 0,
            frequency: proj.frequency || 0,
            flags: proj.flags || [],
            invert: (proj.flags || []).includes(13),
            _traveled: 0,
            _clientCreatedTime: Date.now(),
            _predicted: true,
        });
    }
    return true;
}

function tryUseAbility(tx, ty, abilityIndex = 0) {
    if (!game.playerId) return false;
    const now = Date.now();
    if (now - _lastAbilityCastMs < ABILITY_COOLDOWN_MS) return false;
    // Per-ability cooldown — block the cast (and the optimistic mana
    // deduction) while the slot's CD overlay is still draining. Without
    // this gate, spamming the key during CD burns mana on every press
    // since the server silently rejects the duplicate sends.
    if (isHotbarOnCooldown(abilityIndex + 1)) return false;
    // Cost: prefer the new Ability data; fall back to the legacy GameItem.
    const ab = getHotbarAbility(abilityIndex);
    let cost = ab ? (ab.mpCost || 0) : 0;
    if (!ab && abilityIndex === 0) {
        const legacy = getLegacyAbilityItem();
        cost = (legacy && legacy.effect) ? (legacy.effect.mpCost || 0) : 0;
    }
    if (cost > 0 && game.mana < cost) return false;
    network.sendUseAbility(game.playerId, tx, ty, abilityIndex);
    _lastAbilityCastMs = now;
    if (cost > 0) game.mana = Math.max(0, game.mana - cost);
    // Cooldown overlay — drive it off the bound Ability's baseCooldownMs.
    // Fall back to the global ABILITY_COOLDOWN_MS for legacy slots with no
    // ability data. The overlay slot index is 1-based (cell 0 = passive),
    // so add 1 to the active-slot index.
    const cdMs = (ab && ab.baseCooldownMs && Number(ab.baseCooldownMs) > 0)
        ? Number(ab.baseCooldownMs)
        : ABILITY_COOLDOWN_MS;
    triggerHotbarCooldown(abilityIndex + 1, cdMs);
    return true;
}

// --- Input Processing ---
function processInput(dt) {
    const local = game.getLocalPlayer();
    if (!local) return;

    game.removeExpiredEffects();

    // Camera rotation — continuous while held, snaps to nearest 45° on release
    const b = (game.settings && game.settings.controls && game.settings.controls.bindings) || {};
    const rotLeftKey = b.rotateLeft || 'KeyQ';
    const rotRightKey = b.rotateRight || 'KeyE';
    const resetCamKey = b.resetCamera || 'KeyC';
    if (input.isKeyDown(rotLeftKey) && !input.chatMode && !input.menuOpen) {
        game.cameraAngle += CAM_ROTATE_SPEED * dt;
    }
    if (input.isKeyDown(rotRightKey) && !input.chatMode && !input.menuOpen) {
        game.cameraAngle -= CAM_ROTATE_SPEED * dt;
    }
    if (input.isKeyDown(resetCamKey) && !input.chatMode && !input.menuOpen) {
        input.keys[resetCamKey] = false;
        game.cameraAngle = 0;
    }

    // Sample screen-space direction → unit-vector world-space (vx, vy).
    // Continuous angles, no 22.5° snap behavior.
    const screenDirFlags = sampleDirFlags();
    let { vx, vy } = screenDirFlagsToWorldVector(screenDirFlags, game.cameraAngle);
    if (game.hasEffect(StatusEffect.PARALYZED)) { vx = 0; vy = 0; }

    // Run fixed-timestep simulation ticks (64Hz, matching server exactly)
    simAccumulator += dt * 1000;
    // Cap to prevent spiral of death (e.g., tabbed out for 2 seconds)
    if (simAccumulator > 250) simAccumulator = 250;

    if (!game._pendingInputs) game._pendingInputs = [];
    if (!game._inputSeq) game._inputSeq = 0;

    const preTickX = local.pos.x;
    const preTickY = local.pos.y;
    let ticksRan = 0;

    while (simAccumulator >= SIM_TICK_MS) {
        simAccumulator -= SIM_TICK_MS;
        game._inputSeq++;
        ticksRan++;

        // Snapshot effect state at send time so replay during reconciliation
        // applies the SAME modifiers the server used when it processed this
        // input. Without this, a SPEEDY/SLOWED that lands mid-burst causes
        // the replay to compute a divergent position every ack until the
        // pending buffer drains.
        const _spd = (local.stats && local.stats.spd) != null ? local.stats.spd : 10;
        const _speedy    = local.hasEffect && local.hasEffect(StatusEffect.SPEEDY);
        const _slowed    = local.hasEffect && local.hasEffect(StatusEffect.SLOWED);
        const _paralyzed = local.hasEffect && local.hasEffect(StatusEffect.PARALYZED);
        const _snapshot = { spd: _spd, speedy: !!_speedy, slowed: !!_slowed, paralyzed: !!_paralyzed };

        // Predict movement locally using IDENTICAL physics to server
        game.simulateTick(local, vx, vy, _snapshot);

        // Buffer this input for reconciliation (includes the effect snapshot)
        game._pendingInputs.push({ seq: game._inputSeq, vx, vy, ..._snapshot });

        // Cap buffer (64 ticks = 1s)
        if (game._pendingInputs.length > 64) {
            game._pendingInputs.shift();
        }

        // Send moves only when meaningful:
        //   - any non-zero input vector
        //   - the transition tick (last vector was non-zero, this one is zero —
        //     send one zero packet so the server stops the player)
        //   - a low-rate idle keepalive (every 16 ticks ≈ 4 Hz) so the server's
        //     reconciliation can still trust client position when idle
        // Without this gate the client blasted ~64 Hz of (0,0) PlayerMovePackets
        // while standing still — ~12 kbit/s of pure noise on the inbound side.
        if (game._lastSentVx === undefined) game._lastSentVx = 0;
        if (game._lastSentVy === undefined) game._lastSentVy = 0;
        if (game._idleSendCounter === undefined) game._idleSendCounter = 0;
        const moving = (vx !== 0 || vy !== 0);
        const wasMoving = (game._lastSentVx !== 0 || game._lastSentVy !== 0);
        let shouldSend = false;
        if (moving) {
            shouldSend = true;
            game._idleSendCounter = 0;
        } else if (wasMoving) {
            // Stop-edge: ensure server sees the (0,0) so prediction halts.
            shouldSend = true;
            game._idleSendCounter = 0;
        } else if ((game._idleSendCounter = (game._idleSendCounter + 1)) >= 16) {
            // Idle keepalive at ~4 Hz so reconciliation stays anchored.
            shouldSend = true;
            game._idleSendCounter = 0;
        }
        if (shouldSend) {
            network.sendPlayerMove(game.playerId, game._inputSeq, vx, vy);
            game._lastSentVx = vx;
            game._lastSentVy = vy;
        }
    }

    // Interpolation between 64Hz ticks for smooth rendering at any fps.
    // We lerp between the pre-tick and post-tick positions rather than
    // extrapolating past the target, which caused overshoot jitter.
    if (ticksRan > 0) {
        local._interpFromX = preTickX;
        local._interpFromY = preTickY;
        local._interpToX = local.pos.x;
        local._interpToY = local.pos.y;
    }
    const interpFrac = simAccumulator / SIM_TICK_MS; // 0.0 – 1.0
    if (local._interpToX !== undefined) {
        // Standard lerp: from + (to - from) * t
        local._renderX = local._interpFromX + (local._interpToX - local._interpFromX) * interpFrac;
        local._renderY = local._interpFromY + (local._interpToY - local._interpFromY) * interpFrac;
    } else {
        local._renderX = local.pos.x;
        local._renderY = local.pos.y;
    }

    // Store screen-space flags for rendering (facing direction, animation)
    // Use screenDirFlags so sprite faces the screen-relative direction
    const up = !!(screenDirFlags & 0x01), down = !!(screenDirFlags & 0x02);
    const left = !!(screenDirFlags & 0x04), right = !!(screenDirFlags & 0x08);
    if (left) lastXDir = 3;
    else if (right) lastXDir = 2;
    else lastXDir = null;
    if (up) lastYDir = 0;
    else if (down) lastYDir = 1;
    else lastYDir = null;

    // Update dx/dy for animation and other systems
    const computed = game.getComputedStats();
    const spdStat = computed ? computed.spd : 10;
    let tilesPerSec = 4.0 + 5.6 * (spdStat / 75.0);
    if (game.hasEffect(StatusEffect.SPEEDY)) tilesPerSec *= 1.5;
    if (game.hasEffect(StatusEffect.PARALYZED)) tilesPerSec = 0;
    let spd = tilesPerSec * 32.0 / 64.0;
    let pdx = 0, pdy = 0;
    if (up) pdy = -1; if (down) pdy = 1;
    if (right) pdx = 1; if (left) pdx = -1;
    if (pdx !== 0 && pdy !== 0) spd = spd * Math.sqrt(2) / 2;
    local.dx = pdx * spd;
    local.dy = pdy * spd;

    // Shooting — uses wall-clock timestamp to match server's absolute time check.
    // Server: canShoot = (now - lastShotTime) > (1000 / dex)
    if (!game._lastShotTime) game._lastShotTime = 0;
    const aim = isTouchDevice() ? getAimDir() : null;
    const wantsShoot = aim ? aim.shooting : input.wantsShoot();
    // Tick down shooting animation timer
    if (game.shootingAnimTimer > 0) {
        game.shootingAnimTimer -= dt;
        if (game.shootingAnimTimer <= 0) {
            game.shootingAnim = null;
            game.attackFrame = 0;
            game.attackFrameTimer = 0;
        }
    }
    // Cycle attack animation frames while shooting
    if (game.shootingAnim) {
        game.attackFrameTimer += dt;
        if (game.attackFrameTimer > 0.08) { // ~80ms per frame
            game.attackFrameTimer = 0;
            game.attackFrame++;
        }
    }

    // Compute cooldown from stats + weapon archetype attack-speed multiplier.
    // Mirrors ServerGameLogic.handlePlayerShoot: dex value derived from stat,
    // then scaled by the equipped weapon's archetype.attackSpeedMul (hammers
    // swing slower, daggers faster). BERSERK applies last as a +50% bump.
    const shootComputed = game.getComputedStats();
    const shootDexStat = shootComputed ? shootComputed.dex : 10;
    let shootDex = Math.floor((6.5 * (shootDexStat + 17.3)) / 75);
    {
        const _w0 = game.inventory && game.inventory.length > 0 ? game.inventory[0] : null;
        const _wdef = _w0 && game.itemData ? game.itemData[_w0.itemId] : null;
        const _aid = _w0 && _w0.archetypeId != null ? _w0.archetypeId
                   : (_wdef && _wdef.archetypeId != null ? _wdef.archetypeId : 0);
        const _arch = _aid && game.weaponArchetypes ? game.weaponArchetypes[_aid] : null;
        if (_arch && _arch.attackSpeedMul && _arch.attackSpeedMul > 0) {
            shootDex = Math.floor(shootDex * _arch.attackSpeedMul);
        }
    }
    const shootEffects = game.effectIds || [];
    // BERSERK (19) grants +50% fire rate. SPEEDY (4) is movement-only now —
    // mirrors the split in ServerGameLogic.java / PlayState.java on native.
    if (shootEffects.some(id => id === 19)) shootDex = Math.floor(shootDex * 1.5);
    if (shootEffects.some(id => id === 11)) shootDex = 1;
    const shootCooldownMs = 1000 / Math.max(shootDex, 1) + 10;
    const canShoot = (performance.now() - game._lastShotTime) > shootCooldownMs;

    // STUNNED (3) blocks shooting — matches server's canShoot check
    const isStunned = game.hasEffect(StatusEffect.STUNNED);
    if (wantsShoot && !isMouseOverHud && canShoot && !isStunned && renderer) {
        let world;
        if (aim && aim.shooting) {
            // Aim joystick: project direction from player position
            const local = game.getLocalPlayer();
            if (local) {
                world = { x: local.pos.x + aim.dx * 300, y: local.pos.y + aim.dy * 300 };
            } else {
                world = { x: 0, y: 0 };
            }
        } else {
            world = renderer.getWorldCoords(input.mouseX, input.mouseY, game);
        }
        const local = game.getLocalPlayer();
        if (local) {
            // Determine attack animation from aim direction relative to player
            const relX = world.x - local.pos.x;
            const relY = world.y - local.pos.y;
            if (Math.abs(relX) > Math.abs(relY)) {
                game.shootingAnim = 'attack_side';
                // Flip sprite to face aim direction
                local.facing = relX < 0 ? 'left' : 'right';
            } else if (relY > 0) {
                game.shootingAnim = 'attack_down';
            } else {
                game.shootingAnim = 'attack_up';
            }
            game.shootingAnimTimer = 0.3; // hold attack anim; refreshes each shot
            const weapon = game.inventory.length > 0 ? game.inventory[0] : null;
            const projGroupId = weapon ? weapon.damage.projectileGroupId : 0;
            const shootSeq = ++projectileCounter;
            network.sendShoot(
                shootSeq, game.playerId, projGroupId,
                world.x, world.y, local.pos.x, local.pos.y
            );
            game._lastShotTime = performance.now();

            // Client-side predictive bullets: spawn local visual bullets immediately
            // so the player sees shots without waiting for the server round-trip.
            // Uses negative IDs; removed when server bullets arrive in LoadPacket.
            const pg = game.projectileGroups[projGroupId];
            if (pg && pg.projectiles) {
                // Match server: angle computed from player CENTER (pos + size/2)
                const halfSize = (local.size || 28) / 2;
                const cx = local.pos.x + halfSize;
                const cy = local.pos.y + halfSize;
                const baseAngle = -(Math.atan2(world.y - cy, world.x - cx) - Math.PI / 2);
                // Mirror the server's symmetric multishot fan. Without this
                // the predicted bullet count, spread, range, and piercing
                // flag all diverge from the server's authoritative spawn —
                // every shot dedups poorly and the player sees ghost bullets.
                //
                // Sources of extra projectiles:
                //   - archetype.projectileCount  (built-in fan: e.g. a future
                //     scattershot bow with count=3)
                //   - Multishot Gem (gemstoneType=3): +2 extra bullets,
                //     mirrors MultishotGem.modifyShot on the server.
                //
                // The legacy enchantment effectType-2 PROJECTILE_COUNT path
                // is GONE post-rewrite — that data is no longer authored.
                const _wdef2 = weapon && game.itemData ? game.itemData[weapon.itemId] : null;
                const _aid2 = weapon && weapon.archetypeId != null ? weapon.archetypeId
                            : (_wdef2 && _wdef2.archetypeId != null ? _wdef2.archetypeId : 0);
                const _arch2 = _aid2 && game.weaponArchetypes ? game.weaponArchetypes[_aid2] : null;
                const archCount  = (_arch2 && _arch2.projectileCount && _arch2.projectileCount > 0)
                    ? _arch2.projectileCount : 1;
                const gemMulti   = (weapon && weapon.gemstoneType === 3 /* MultishotGem */) ? 2 : 0;
                const archSpread = (_arch2 && _arch2.spreadRad && _arch2.spreadRad > 0)
                    ? _arch2.spreadRad : 0.12;  // legacy default for gem-driven extras
                const rangeMul   = (_arch2 && _arch2.rangeMul && _arch2.rangeMul > 0)
                    ? _arch2.rangeMul : 1.0;
                const archPierces = !!(_arch2 && _arch2.piercing);
                const totalBullets = archCount + gemMulti;
                let bulletIdx = 0;
                for (let pi = 0; pi < pg.projectiles.length; pi++) {
                    const proj = pg.projectiles[pi];
                    const projBaseAngle = baseAngle + (parseFloat(proj.angle) || 0);
                    // Build the effective flags list once per projectile —
                    // adds PASS_THROUGH_ENEMIES (25) if the archetype pierces
                    // and the projectile-group def doesn't already carry it.
                    let effFlags = proj.flags || [];
                    if (archPierces && !effFlags.includes(25)) {
                        effFlags = effFlags.concat([25]);
                    }
                    for (let i = 0; i < totalBullets; i++) {
                        const deltaA = (i - (totalBullets - 1) / 2) * archSpread;
                        const projAngle = projBaseAngle + deltaA;
                        const localId = -(shootSeq * 100 + bulletIdx++);
                        game.bullets.set(localId, {
                            id: localId,
                            projectileId: projGroupId,
                            pos: { x: cx - halfSize, y: cy - halfSize },
                            angle: projAngle,
                            magnitude: proj.magnitude || 3,
                            range: (proj.range || 400) * rangeMul,
                            size: proj.size || 16,
                            damage: 0,
                            amplitude: proj.amplitude || 0,
                            frequency: proj.frequency || 0,
                            flags: effFlags,
                            invert: effFlags.includes(13),
                            _traveled: 0,
                            _clientCreatedTime: Date.now(),
                            _predicted: true
                        });
                    }
                }
            }
        }
    }

    // Ability (right click). Predict bullets locally — without prediction,
    // an ability fired during a slow tick can spawn server-side and die
    // entirely between two LoadPackets, so the player never sees their
    // ability projectile even though it dealt damage. This mirrors the
    // weapon-shot prediction above; cooldown / pos mismatches with the
    // server still self-correct within a tick or two via UnloadPacket.
    // MP cost is gated up-front in tryUseAbility so an out-of-mana cast
    // never reaches the server and never spawns predicted projectiles
    // (without that, the player would see ghost shots that the server
    // refused to fire).
    if (input.wantsAbility() && !isMouseOverHud && renderer) {
        // Right-click is a shortcut for hotbar slot 0. Same path as the "1"
        // key — castWithPrediction handles the send + projectile prediction.
        const world = renderer.getWorldCoords(input.mouseX, input.mouseY, game);
        castWithPrediction(world, 0);
    }

    // Phase 2: plain 1..4 fire hotbar abilities 0..3 at the current cursor
    // world position. The 1s global ability cooldown in tryUseAbility()
    // doubles as a debounce so holding the key only fires once per cooldown.
    //
    // NOTE: shift+1..5 USED to auto-find the first matching equippable
    // item by type and equip it. That collided with the positional
    // "shift+# = equip the item at bag slot #" handler below and made
    // shift behavior unpredictable for gauntlets/boots. We now leave
    // shift+# entirely to the positional handler.
    if (renderer && !input.chatMode && !input.menuOpen) {
        const slotKeys = ['Digit1', 'Digit2', 'Digit3', 'Digit4'];
        const shiftHeld = input.isKeyDown('ShiftLeft') || input.isKeyDown('ShiftRight');
        if (!shiftHeld) {
            for (let i = 0; i < slotKeys.length; i++) {
                if (!input.isKeyDown(slotKeys[i])) continue;
                const world = renderer.getWorldCoords(input.mouseX, input.mouseY, game);
                // Same path as right-click (which is the slot-0 shortcut) —
                // both go through castWithPrediction so projectile prediction
                // and send-gating are identical.
                castWithPrediction(world, i);
                break;
            }
        }
    }

    // ESC = Open/close the in-game options menu. (Used to instant-return to
    // the character select screen, which was dangerous during combat.) The
    // "Home Menu" button inside the menu still calls returnToCharacterSelect.
    if (input.isKeyDown('Escape')) {
        input.keys['Escape'] = false;
        toggleOptionsMenu();
        return;
    }

    // I = Toggle autofire
    if (input.isKeyDown('KeyI') && !input.chatMode) {
        input.keys['KeyI'] = false;
        const on = input.toggleAutofire();
        addChatMessage('SYSTEM', on ? 'Autofire enabled' : 'Autofire disabled');
    }

    // F1 or R = Go to nexus
    if (input.isKeyDown('F1') || (input.isKeyDown('KeyR') && !input.chatMode)) {
        input.keys['F1'] = false;
        input.keys['KeyR'] = false;
        network.sendUsePortal(-1n, game.realmId || 0n, game.playerId, -1, 1);
        game.prepareRealmTransition();
        showTransitionScreen();
    }

    // F2 = Use nearest portal
    if (input.isKeyDown('F2') || input.isKeyDown('Space')) {
        input.keys['F2'] = false;
        input.keys['Space'] = false;
        const local = game.getLocalPlayer();
        if (local) {
            let closest = null, closestDist = Infinity;
            for (const [id, portal] of game.portals) {
                const dx = portal.pos.x - local.pos.x;
                const dy = portal.pos.y - local.pos.y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist < closestDist) { closestDist = dist; closest = portal; }
            }
            if (closest && closestDist < 64) {
                doRealmTransition(closest, false);
            }
        }
    }

    // Number keys 1-8 = Smart inventory action (consume or equip-swap).
    // Plain 1-8  → backpack slots 5..12 (Phase 1B layout; equipment is now
    //              5 slots [0..4] so the bag starts at 5, not 4).
    // Shift+1-8  → backpack slots 13..20 (second 8-slot half).
    // For the item at that slot:
    //   - consumable → use it
    //   - equippable → swap into its targetSlot (any of 0..4: weapon, armor,
    //     gauntlets, boots, ring) if class allows.
    // Covers ALL equipment types — previously the targetSlot range capped at
    // 3, silently ignoring rings; and bagStart used the pre-Phase-1B offsets
    // (4/12) so plain 1 was reading the ring equipment slot instead of the
    // first bag slot, which is what made shift+# look broken for gauntlets
    // and boots.
    const shiftHeld = input.isKeyDown('ShiftLeft') || input.isKeyDown('ShiftRight');
    // Inventory hot-swap now REQUIRES shift. Plain 1-4 is reserved for ability
    // casts (handled above); without this gate, pressing 1 to cast also moved
    // the item in bag slot 5 into the weapon slot, swapping equipment mid-fight.
    // Shift+1..8 acts on whichever bag tab is active (bag 1 = slots 5..12,
    // bag 2 = slots 13..20) so the digit always lines up with the visible
    // bag-slot label the player is looking at.
    for (let n = 1; n <= 8 && shiftHeld; n++) {
        const key = `Digit${n}`;
        if (input.isKeyDown(key) && !input.chatMode && !input.menuOpen) {
            input.keys[key] = false;
            const bagStart = activeBag === 1 ? 5 : 13;
            const slotIdx = bagStart + (n - 1);
            const item = game.inventory[slotIdx];
            if (item && item.itemId >= 0) {
                if (item.consumable) {
                    // Use consumable
                    network.sendMoveItem(game.playerId, slotIdx, slotIdx, false, true);
                    lastInvKey = '';
                } else if (item.targetSlot >= 0 && item.targetSlot <= 4) {
                    // Equipable item — must match the slot AND be useable by
                    // the player's class. canEquipInSlot mirrors the server
                    // check.
                    if (canEquipInSlot(item, item.targetSlot, game.classId)) {
                        network.sendMoveItem(game.playerId, item.targetSlot, slotIdx, false, false);
                        lastInvKey = '';
                    }
                }
            }
        }
    }

    // HP Potion hotkey (rebindable, default Z)
    {
        const hpKey = (game.settings?.controls?.bindings?.hpPotion) || 'KeyZ';
        if (input.isKeyDown(hpKey) && !input.chatMode && !input.menuOpen) {
            if (!updatePotionUI._hpCooldown || Date.now() - updatePotionUI._hpCooldown > 500) {
                updatePotionUI._hpCooldown = Date.now();
                if (game.hpPotions > 0) {
                    // Phase 1B shifted HP_POTION_SLOT 28 -> 29 (equipment grew to 5 slots).
                    network.sendMoveItem(game.playerId, -1, 29, false, true);
                }
            }
        }
    }
    // MP Potion hotkey (rebindable, default X)
    {
        const mpKey = (game.settings?.controls?.bindings?.mpPotion) || 'KeyX';
        if (input.isKeyDown(mpKey) && !input.chatMode && !input.menuOpen) {
            if (!updatePotionUI._mpCooldown || Date.now() - updatePotionUI._mpCooldown > 500) {
                updatePotionUI._mpCooldown = Date.now();
                if (game.mpPotions > 0) {
                    // Phase 1B shifted MP_POTION_SLOT 29 -> 30.
                    network.sendMoveItem(game.playerId, -1, 30, false, true);
                }
            }
        }
    }

    // F = Interact with nearby tile (forge, etc.) if any, else pick up loot
    const lootKey = b.lootPickup || 'KeyF';
    if (input.isKeyDown(lootKey) && !input.chatMode && !input.menuOpen) {
        input.keys[lootKey] = false;
        if (_interactCandidate) {
            triggerNearbyInteract();
        } else {
            const loot = game.getNearbyLootContainer(64);
            if (loot && loot.items) {
                for (let i = 0; i < loot.items.length; i++) {
                    if (loot.items[i] && loot.items[i].itemId > 0) {
                        // Phase 1B: ground-loot slot base shifted 20 -> 21.
                        network.sendMoveItem(game.playerId, -1, 21 + i, false, false);
                        break;
                    }
                }
            }
        }
    }
}

// --- Collision Check (matches Java TileManager.collisionTile exactly) ---
// Server uses: Rectangle(futurePos, size*0.85, size*0.85) at top-left corner
function checkCollision(entity, dx, dy) {
    if (!game.mapTiles || !renderer) return false;
    const ts = renderer.tileSize || 32;
    const size = entity.size || 32;
    const futureX = entity.pos.x + dx;
    const futureY = entity.pos.y + dy;

    // Map bounds (matches Java collidesXLimit/collidesYLimit)
    const mapW = game.mapWidth * ts, mapH = game.mapHeight * ts;
    if (futureX <= 0 || futureX + size >= mapW) return true;
    if (futureY <= 0 || futureY + size >= mapH) return true;

    // Hitbox: same as server (size * 0.85) at top-left of future position
    const hitSize = Math.floor(size * 0.85);
    const bx = futureX;
    const by = futureY;

    // Check collision tiles in 5x5 area around player center
    const cx = Math.floor((futureX + size / 2) / ts);
    const cy = Math.floor((futureY + size / 2) / ts);
    for (let ty = cy - 2; ty <= cy + 2; ty++) {
        for (let tx = cx - 2; tx <= cx + 2; tx++) {
            if (ty < 0 || ty >= game.mapHeight || tx < 0 || tx >= game.mapWidth) continue;
            const tile = game.mapTiles[ty]?.[tx];
            if (!tile || tile.collision <= 0) continue;
            const tileDef = game.tileData[tile.collision];
            if (!tileDef?.data?.hasCollision) continue;
            // AABB intersection (same as server Rectangle.intersect)
            const tl = tx * ts, tt = ty * ts;
            if (bx < tl + ts && bx + hitSize > tl && by < tt + ts && by + hitSize > tt) return true;
        }
    }

    // Void tile check
    if (cx >= 0 && cx < game.mapWidth && cy >= 0 && cy < game.mapHeight) {
        const baseTile = game.mapTiles[cy]?.[cx];
        if (baseTile && baseTile.base === 0) return true;
    }
    return false;
}

// --- Performance Overlay ---
let _perfEl = null;
function updatePerfOverlay() {
    if (!_perfEl || !_perfEl.parentNode) {
        _perfEl = document.createElement('div');
        _perfEl.id = 'perf-overlay';
        _perfEl.style.cssText = 'position:absolute;top:10px;left:10px;margin-top:28px;color:#aaa;font:11px monospace;z-index:11;pointer-events:none;text-shadow:1px 1px 2px #000;line-height:1.4;background:#1a1218cc;padding:4px 10px;border-radius:3px;';
        const gameScreen = document.getElementById('game-screen');
        if (gameScreen) gameScreen.appendChild(_perfEl);
        else document.body.appendChild(_perfEl);
    }
    const m = perfMetrics;
    const fpsColor = m.fps >= 55 ? '#6f6' : m.fps >= 30 ? '#ff6' : '#f66';
    const pingColor = m.ping < 50 ? '#6f6' : m.ping < 120 ? '#ff6' : '#f66';
    const memStr = m.memoryMB > 0 ? `MEM: ${m.memoryMB}MB<br>` : '';
    _perfEl.innerHTML =
        `FPS: <span style="color:${fpsColor}">${m.fps}</span><br>` +
        `${memStr}` +
        `PING: <span style="color:${pingColor}">${m.ping}ms</span><br>` +
        `JITTER: ${m.jitter}ms`;
}

// --- HUD Update ---
function updateHUD() {
    // Use computed stats (base + equipment bonuses) for display
    const computed = game.getComputedStats();

    // Player identity header: Name Lv. X ClassName
    const level = game.getPlayerLevel();
    const className = CLASS_NAMES[game.classId] || 'Unknown';
    const pName = game.playerName || 'Player';
    const identityEl = document.getElementById('player-identity');
    if (identityEl) {
        identityEl.textContent = `${pName}  Lv. ${level}  ${className}`;
    }

    // Account fame badge — lifetime fame banked from dead characters. Source
    // of truth is the REST account payload (account.accountFame), which gets
    // refreshed on death/return-to-charselect. Hidden when null/zero so new
    // accounts don't see an empty badge.
    const fameEl = document.getElementById('account-fame-display');
    if (fameEl) {
        const af = (account && Number.isFinite(Number(account.accountFame))) ? Number(account.accountFame) : 0;
        if (af > 0) {
            const valEl = document.getElementById('account-fame-value');
            if (valEl) valEl.textContent = af.toLocaleString();
            fameEl.style.display = '';
        } else {
            fameEl.style.display = 'none';
        }
    }

    // HP bar - max HP from computed stats
    const maxHp = computed ? computed.hp : game.maxHealth;
    const hpPct = maxHp > 0 ? Math.min(100, game.health / maxHp * 100) : 100;
    // Check max stats for gold highlighting
    const maxStats = game.getMaxStats();
    const isMaxed = (stat, val) => maxStats && val >= maxStats[stat];

    const hpSpan = document.getElementById('hp-text');
    hpSpan.textContent = `${game.health}/${maxHp}`;
    hpSpan.style.color = isMaxed('hp', game.stats?.hp) ? '#c8a86e' : '#fff';
    document.getElementById('hp-bar').style.width = `${hpPct}%`;

    // MP bar
    const maxMp = computed ? computed.mp : game.maxMana;
    const mpPct = maxMp > 0 ? Math.min(100, game.mana / maxMp * 100) : 100;
    const mpSpan = document.getElementById('mp-text');
    mpSpan.textContent = `${game.mana}/${maxMp}`;
    mpSpan.style.color = isMaxed('mp', game.stats?.mp) ? '#c8a86e' : '#fff';
    document.getElementById('mp-bar').style.width = `${mpPct}%`;

    // XP/Level/Fame bar
    const expInfo = game.getExpDisplayInfo();
    document.getElementById('xp-text').textContent = expInfo.text;
    document.getElementById('xp-bar').style.width = `${expInfo.pct}%`;
    // Gold bar for fame, green for XP
    document.getElementById('xp-bar').style.background = expInfo.isFame ? '#c8a86e' : '#40a040';

    // Stats panel — yellow when stat is maxed for class; bonus rendered
    // inline as a small green (+N) / red (-N) suffix so the player sees
    // base + equipment contribution at a glance. The grid is now 3 cols
    // × 2 rows (matching panel.hud.equipment_with_stats.stats's wide
    // aspect ratio); the wider cells give the bonus room to fit without
    // clipping. Tooltip still breaks down the math in detail on hover.
    if (computed) {
        const base = game.stats;
        const statHtml = (label, statKey, baseVal, compVal) => {
            const bonus = compVal - baseVal;
            const maxed = isMaxed(statKey, baseVal);
            const valColor = maxed ? '#c8a86e' : '#e0d8c8';
            const tooltip = bonus === 0
                ? `${label}: ${compVal} (base ${baseVal})`
                : `${label}: ${compVal} = ${baseVal} (base) ${bonus > 0 ? '+' : ''}${bonus} (equipment)`;
            let bonusHtml = '';
            if (bonus > 0) {
                bonusHtml = ` <span class="stat-bonus" style="color:#40c040">+${bonus}</span>`;
            } else if (bonus < 0) {
                bonusHtml = ` <span class="stat-bonus" style="color:#e85050">${bonus}</span>`;
            }
            return `<div class="stat-row" title="${tooltip}">`
                +    `<span class="stat-label">${label}</span>`
                +    `<span class="stat-value" style="color:${valColor}">${compVal}${bonusHtml}</span>`
                + `</div>`;
        };
        document.getElementById('stats-panel').innerHTML =
            statHtml('STR', 'str', base.str, computed.str) +
            statHtml('DEF', 'def', base.def, computed.def) +
            statHtml('SPD', 'spd', base.spd, computed.spd) +
            statHtml('DEX', 'dex', base.dex, computed.dex) +
            statHtml('VIT', 'vit', base.vit, computed.vit) +
            statHtml('WIS', 'wis', base.wis, computed.wis);
    }

    // Inventory
    updateInventoryUI();
    updatePotionUI();
    updateTransitionScreen();

    // Legacy trade buttons strip — superseded by the dedicated
    // #trade-overlay (two panel.hud.inv_only chromes side-by-side).
    // Force-hidden so the old "YOUR OFFER" + "X's items" hack inside
    // the right HUD column doesn't double-render alongside the overlay.
    const tradeBtns = document.getElementById('trade-buttons');
    if (tradeBtns) tradeBtns.style.display = 'none';

    // New dedicated trade overlay (centered, two atlas inv panels).
    updateTradeOverlay(game, network, addChatMessage);

    // Nearby players with tooltips and context menu (trade.js module)
    updateNearbyPlayers(game, network, renderer, addChatMessage);

    // Portal proximity prompt — show "Enter [Dungeon Name]" when near a portal
    const portalPrompt = document.getElementById('portal-prompt');
    const local = game.getLocalPlayer();
    if (local && game.portals.size > 0) {
        let nearPortal = null, nearDist = Infinity;
        for (const [id, portal] of game.portals) {
            const pdx = portal.pos.x - local.pos.x, pdy = portal.pos.y - local.pos.y;
            const d = Math.sqrt(pdx * pdx + pdy * pdy);
            if (d < nearDist) { nearDist = d; nearPortal = portal; }
        }
        if (nearPortal && nearDist < 64) {
            const portalDef = game.portalData[nearPortal.portalId];
            const name = portalDef ? portalDef.portalName || 'Portal' : 'Portal';
            document.getElementById('portal-name').textContent = name.replace(/_/g, ' ');
            portalPrompt.style.display = 'flex';
        } else {
            portalPrompt.style.display = 'none';
        }
    } else {
        portalPrompt.style.display = 'none';
    }

    // Interactive tile prompt — scan a 5x5 region around the player for any tile
    // whose definition has a non-empty interactionType. Currently only "forge".
    updateInteractPrompt(local);
}

// Tracks the candidate tile shown in the interact prompt so the click/key
// handler knows what to send.
let _interactCandidate = null; // {tileX, tileY, type}

function updateInteractPrompt(local) {
    const prompt = document.getElementById('interact-prompt');
    if (!prompt) return;
    if (!local || !game.mapTiles || !game.tileData) {
        prompt.style.display = 'none';
        _interactCandidate = null;
        return;
    }
    const ts = game.tileSize || 32;
    const px = Math.floor(local.pos.x / ts);
    const py = Math.floor(local.pos.y / ts);
    let found = null;
    let bestDist = Infinity;
    // 5x5 search window (3-tile radius, capped at distance 3)
    for (let dy = -2; dy <= 2 && !found; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
            const tx = px + dx, ty = py + dy;
            if (ty < 0 || tx < 0) continue;
            const row = game.mapTiles[ty];
            if (!row) continue;
            const cell = row[tx];
            if (!cell) continue;
            // Check both layers for an interactive definition
            const ids = [cell.collision, cell.base];
            for (const id of ids) {
                if (id == null || id < 0) continue;
                const def = game.tileData[id];
                if (!def || !def.interactionType) continue;
                const cx = (tx + 0.5) * ts;
                const cy = (ty + 0.5) * ts;
                const d2 = (cx - local.pos.x) * (cx - local.pos.x) + (cy - local.pos.y) * (cy - local.pos.y);
                if (d2 < bestDist) {
                    bestDist = d2;
                    found = { tileX: tx, tileY: ty, type: def.interactionType, name: def.name || def.interactionType };
                }
            }
        }
    }
    if (found && bestDist <= (3 * ts) * (3 * ts)) {
        _interactCandidate = found;
        const label = document.getElementById('interact-label');
        const btn = document.getElementById('interact-btn');
        const verb = found.type === 'forge' ? 'Use Forge'
            : found.type === 'fame_store' ? 'Open Fame Store'
            : found.type === 'potion_storage' ? 'Open Potion Storage'
            : `Use ${found.name}`;
        if (label) label.textContent = verb + ' (F)';
        if (btn) btn.textContent = 'Use';
        prompt.style.display = 'flex';
    } else {
        _interactCandidate = null;
        prompt.style.display = 'none';
    }
}

export function triggerNearbyInteract() {
    if (!_interactCandidate || game.playerId == null) return;
    network.sendInteractTile(game.playerId, _interactCandidate.tileX, _interactCandidate.tileY);
}

// --- Inventory System ---
let selectedSlot = -1; // Currently selected slot for swap (-1 = none)
let activeBag = 1; // 1 = slots 5-12, 2 = slots 13-20 (Phase 1B layout)
// Per-slot last-click timestamp (slotIdx -> ms). Module-level so it survives
// the inventory rebuild triggered by single-click selection — otherwise the
// second click of a double-click lands on a freshly created DOM node and the
// timer resets, breaking double-click-to-consume.
const _slotClickTimes = new Map();
let lastInvKey = '';
let isMouseOverHud = false; // Prevents shooting/ability when hovering over UI
let dragSlot = -1; // Slot being dragged (-1 = none)
let dragEl = null; // Floating drag element
let _dragOverBag = 0; // Target bag number hovered during drag (0 = none)
let lastLootKey = '';
let lastTouchTime = 0; // Tracks recent touch events to filter synthetic mouse events
// Sprite data URL cache to avoid re-extracting every frame
const spriteCache = {};
// Preloaded sprite sheet images for canvas-based extraction (works without renderer)
const _spriteSheetImages = {};

/** Load a sprite sheet image if not already cached. Returns the Image or null. */
function _ensureSpriteSheet(spriteKey) {
    const key = spriteKey.replace('.png', '');
    if (_spriteSheetImages[key]) return _spriteSheetImages[key];
    // Start async load — returns null this call, cached next time
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = api.getSpriteUrl(spriteKey);
    img.onload = () => { _spriteSheetImages[key] = img; };
    _spriteSheetImages[key] = null; // Mark as loading (prevents re-requesting)
    return null;
}

/**
 * Extract a sprite from a sheet image using a plain canvas (no PIXI required).
 * Returns a data URL or null if the sheet isn't loaded yet.
 */
function _extractSprite(spriteKey, col, row, spriteSize, spriteHeight) {
    const key = spriteKey.replace('.png', '');
    const img = _spriteSheetImages[key];
    if (!img) return null;
    const sw = spriteSize || 8;
    const sh = spriteHeight || sw;
    const canvas = document.createElement('canvas');
    canvas.width = sw; canvas.height = sh;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, col * sw, row * sh, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL();
}

function getItemSpriteUrl(item) {
    if (!item || item.itemId < 0) return null;

    // Try game.itemData first, fall back to preloaded defs for char select screen
    const itemDef = game.itemData[item.itemId] || _graveyardItemDefs?.[item.itemId] || item;
    if (!itemDef.spriteKey) return null;

    // Cache by (itemId, uid, enchantments-hash). Items without enchantments share
    // the cache entry across instances (cacheKey = itemId).
    const ench = item.enchantments || [];
    let cacheKey;
    if (ench.length === 0) {
        cacheKey = `${item.itemId}`;
    } else {
        const sig = ench.map(e => `${e.pixelX},${e.pixelY},${e.pixelColor}`).join('|');
        cacheKey = `${item.itemId}#${item.uid || ''}#${sig}`;
    }
    if (spriteCache[cacheKey]) return spriteCache[cacheKey];

    // Get the base sprite data URL
    let baseUrl = null;
    if (renderer) {
        baseUrl = renderer.getSpriteDataUrl(itemDef.spriteKey, itemDef.col || 0,
            itemDef.row || 0, itemDef.spriteSize || 8, itemDef.spriteHeight || 0);
    }
    if (!baseUrl) {
        _ensureSpriteSheet(itemDef.spriteKey);
        baseUrl = _extractSprite(itemDef.spriteKey, itemDef.col || 0,
            itemDef.row || 0, itemDef.spriteSize || 8, itemDef.spriteHeight || 0);
    }
    if (!baseUrl) return null;

    // No enchantments — return base URL directly
    if (ench.length === 0) {
        spriteCache[cacheKey] = baseUrl;
        return baseUrl;
    }

    // Composite enchantment pixels onto the base sprite via canvas. The image
    // load is async, so synchronously return the base URL while a re-render
    // happens once the composite finishes — we cache the composite for next call.
    const sw = itemDef.spriteSize || 8;
    const sh = itemDef.spriteHeight || sw;
    const tmp = document.createElement('canvas');
    tmp.width = sw; tmp.height = sh;
    const ctx = tmp.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const img = new Image();
    img.onload = () => {
        ctx.drawImage(img, 0, 0, sw, sh);
        for (const e of ench) {
            const a = ((e.pixelColor >>> 24) & 0xff) / 255;
            const r = (e.pixelColor >>> 16) & 0xff;
            const g = (e.pixelColor >>> 8) & 0xff;
            const b = e.pixelColor & 0xff;
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a || 1})`;
            ctx.fillRect(e.pixelX, e.pixelY, 1, 1);
        }
        spriteCache[cacheKey] = tmp.toDataURL();
        // Force inventory rebuild on the next frame so the painted sprite shows
        lastInvKey = '';
    };
    img.src = baseUrl;
    // First call: hand back the base URL while the composite renders in the background
    return baseUrl;
}

function updateInventoryUI() {
    const equipEl = document.getElementById('equip-slots');
    const invEl = document.getElementById('inv-slots');

    // Only rebuild if inventory CONTENTS changed. selectedSlot is intentionally
    // NOT in the cache key — single-click selects a slot, and if that triggered
    // a full DOM rebuild, the second click of a double-click landed on a
    // freshly detached DOM node (so dblclick never registered, and consume
    // failed). Selection highlight is applied via _refreshSelectedHighlight
    // below instead of rebuilding.
    const invKey = game.inventory.map(i => i ? `${i.itemId}x${i.stackCount || 1}#${(i.enchantments || []).length}` : -1).join(',') + ':bag' + activeBag;
    if (!updateInventoryUI._logged && game.inventory.length > 0) {
        updateInventoryUI._logged = true;
        // Inventory log removed for performance
    }
    // Include trade selection state in cache key during trading
    const tradeKey = game.isTrading && game.myTradeSelected
        ? ':t:' + game.myTradeSelected.join(',') : '';
    const fullKey = invKey + tradeKey;
    if (lastInvKey === fullKey) { updateGroundLootUI(); return; }
    lastInvKey = fullKey;

    // Trade UI now lives in the dedicated #trade-overlay; keep the
    // sidebar inventory panel unchanged while trading so the player
    // can still see the rest of their gear / bag tabs.
    const invTabs = document.getElementById('inv-tabs');
    if (invTabs) invTabs.style.display = '';
    const invLabel = document.getElementById('inv-label');
    if (invLabel) invLabel.style.display = 'none';

    // Detached slot elements never fire mouseleave; hide any stuck tooltip.
    hideItemTooltip();
    equipEl.innerHTML = '';
    invEl.innerHTML = '';

    // Phase 1B equipment layout: weapon, armor, gauntlets, boots, ring.
    const labels = ['Wpn', 'Amr', 'Gnt', 'Bts', 'Rng'];
    for (let i = 0; i < 5; i++) {
        equipEl.appendChild(createSlot(game.inventory[i], labels[i], i));
    }

    // Render the active bag (bag 1 = slots 5-12, bag 2 = slots 13-20).
    // Mirrors MoveItemPacket.INV_IDX1 / INV_IDX2 on the server. The dedicated
    // trade overlay handles the trade view independently; the sidebar
    // inventory follows the active bag tab regardless.
    const currentBag = activeBag;
    const bagStart = currentBag === 1 ? 5 : 13;
    const bagEnd = bagStart + 8;
    for (let i = bagStart; i < bagEnd; i++) {
        invEl.appendChild(createSlot(game.inventory[i], `${i - bagStart + 1}`, i));
    }

    updateGroundLootUI();

    // Mirror inventory state into the sprite-HUD prototype (no-op until
    // mountSpriteHud() resolves). Cheap diff on its end.
    try { updateSpriteHud(game.inventory); } catch (e) { /* fail-soft */ }

    // Phase 2C: refresh the ability bar icons. Reads the local player's
    // class.abilityTree.defaultHotbar + passive id and paints cells 0..4.
    try {
        const cls = _localClass();
        if (cls) updateAbilityBar({
            classModel:   cls,
            abilityData:  game.abilityData  || {},
            passiveData:  game.passiveData  || {},
            itemData:     game.itemData     || {}
        });
    } catch (e) { /* fail-soft */ }

    // Phase 4: party frames now live in the nearby side panel ("Players In
    // Party" section) — see trade.js _renderPartySection. The earlier
    // floating-frames overlay was removed since the side-panel rows already
    // carry name + HP/MP + realm-dim and feel more native to the HUD.

    _refreshSelectedHighlight();
}

// Apply the .selected highlight to whichever slot matches selectedSlot
// without rebuilding the DOM. Called from updateInventoryUI and from
// onSlotClick so single-click selection no longer detaches the slot's DOM
// node (which broke double-click-to-consume).
function _refreshSelectedHighlight() {
    document.querySelectorAll('#equip-slots .inv-slot, #inv-slots .inv-slot')
        .forEach(el => {
            const idx = parseInt(el.dataset.slotIdx);
            if (!Number.isNaN(idx) && idx === selectedSlot) el.classList.add('selected');
            else el.classList.remove('selected');
        });
}

// Mobile "tap to arm, tap world to cast" state. -1 = no pending ability.
// First tap on a hotbar slot arms it visually; the next canvas tap reads
// this and fires the ability at the world-coord of that tap. Tapping a
// different ability slot rotates the armed selection; tapping outside the
// inventory pane while armed clears it WITHOUT firing if no world tap
// landed (consistent with the drop-selected-item-on-canvas-tap path).
let _pendingAbilitySlot = -1;

function _setPendingAbilitySlot(idx) {
    _pendingAbilitySlot = idx;
    // Visual cue — outline the armed hotbar cell. The cell's dataset
    // .abilitySlot is the UI cell index (0 = passive, 1..4 = active
    // hotbar). Our `idx` is the hotbar slot (0..3), so match against
    // (idx + 1). -1 disarms all cells.
    const targetCellIdx = idx >= 0 ? idx + 1 : -1;
    document.querySelectorAll('[data-ability-slot]')
        .forEach(el => {
            const cell = parseInt(el.dataset.abilitySlot);
            if (!Number.isNaN(cell) && cell === targetCellIdx) el.classList.add('ability-armed');
            else el.classList.remove('ability-armed');
        });
}

// Expose a global the ui-widgets ability-slot click handler can call without
// importing main.js (circular). On desktop fires immediately at the cursor;
// on mobile/touch first arms the slot, second canvas tap fires at the world
// coord of that tap.
window.__webclientFireAbilityFromUI = function(idx) {
    if (typeof renderer === 'undefined' || !renderer) return;
    if (isTouchDevice()) {
        // Mobile: arm-then-tap. Re-tapping the same slot disarms.
        if (_pendingAbilitySlot === idx) {
            _setPendingAbilitySlot(-1);
        } else {
            _setPendingAbilitySlot(idx);
        }
        return;
    }
    const world = renderer.getWorldCoords(input.mouseX, input.mouseY, game);
    // Same predict-and-send path as right-click + 1-key so UI-driven casts
    // produce identical visual behaviour.
    castWithPrediction(world, idx);
};

// Phase 2D — right-click on an ability cell opens an "Invest 1 skill point?"
// confirm modal. On confirm, send InvestSkillPointPacket. Locked-once-spent,
// so the modal explicitly says so. No-ops if the slot is unbound, the pool
// is empty, or the ability is already at its cap (server re-validates).
window.__webclientInvestSkillPoint = function(slotIdx) {
    if (!game.playerId) return;
    const cls = game.characterClasses && game.characterClasses[game.classId];
    const tree = cls && cls.abilityTree;
    if (!tree || !tree.defaultHotbar) return;
    const abilityId = tree.defaultHotbar[slotIdx] || 0;
    const ab = abilityId && game.abilityData ? game.abilityData[abilityId] : null;
    if (!ab) return;
    const cap = (ab.maxSkillPoints && ab.maxSkillPoints > 0) ? ab.maxSkillPoints : 5;
    const current = (game.hotbarInvested && game.hotbarInvested[slotIdx]) || 0;
    if (current >= cap) {
        addChatMessage('SYSTEM', `${ab.name} is already at the skill cap (${cap}/${cap}).`);
        return;
    }
    if ((game.availableSkillPoints || 0) <= 0) {
        addChatMessage('SYSTEM', 'No skill points available.');
        return;
    }
    _showInvestSkillPointModal(ab, current, cap, () => {
        network.sendInvestSkillPoint(game.playerId, slotIdx);
    });
};

function _showInvestSkillPointModal(ab, current, cap, onConfirm) {
    // Remove any prior modal to avoid stacking.
    document.querySelectorAll('.invest-sp-modal').forEach(n => n.remove());
    const overlay = document.createElement('div');
    overlay.className = 'invest-sp-modal';
    overlay.style.cssText = [
        'position:fixed', 'inset:0', 'background:rgba(0,0,0,0.55)',
        'z-index:9999', 'display:flex', 'align-items:center',
        'justify-content:center', 'font-family:sans-serif',
    ].join(';');
    const box = document.createElement('div');
    box.style.cssText = [
        'background:#1c1418', 'border:2px solid #c8a86e', 'color:#e8d8b8',
        'padding:18px 22px', 'min-width:340px', 'max-width:440px',
        'box-shadow:0 6px 20px rgba(0,0,0,0.6)', 'border-radius:4px',
    ].join(';');
    box.innerHTML =
        `<div style="font-size:16px;font-weight:700;margin-bottom:8px;color:#ff9020">` +
        `Spend 1 skill point?</div>` +
        `<div style="font-size:13px;line-height:1.4;margin-bottom:8px">` +
        `Add a point to <b style="color:#fff0a0">${(ab.name||'?')}</b>.<br>` +
        `Currently <b>${current}/${cap}</b> — this confirms once and only adds 1 point.` +
        `</div>` +
        `<div style="font-size:11px;line-height:1.3;color:#a09080;margin-bottom:12px">` +
        `Skill points are <b>locked once spent</b>. There is no respec.</div>` +
        `<div style="display:flex;gap:8px;justify-content:flex-end">` +
        `<button class="sp-cancel" style="padding:6px 14px;background:#3a2a2a;` +
        `color:#e8d8b8;border:1px solid #5a4040;cursor:pointer">Cancel</button>` +
        `<button class="sp-confirm" style="padding:6px 14px;background:#ff9020;` +
        `color:#1c1418;border:1px solid #ffb050;font-weight:700;cursor:pointer">Confirm (+1)</button>` +
        `</div>`;
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    box.querySelector('.sp-cancel').addEventListener('click', close);
    box.querySelector('.sp-confirm').addEventListener('click', () => {
        close();
        if (typeof onConfirm === 'function') onConfirm();
    });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', function esc(e) {
        if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
    });
}

// ---- Realm Transition Screen ----
const TRANSITION_DURATION_MS = 2000;
const TRANSITION_FADE_MS = 400;
// Hard ceiling: even if the awaiting flag is stuck (no ObjectMove + no
// LoadMap from the new realm), force-dismiss after this elapses so the
// player isn't stranded on a grey screen.
const TRANSITION_MAX_MS = 6000;
let _transitionAnimFrame = 0;
let _transitionAnimMs = 0;
let _transitionLastFrameTime = 0;
let _transitionSpriteFrames = null;

function showTransitionScreen() {
    if (!game.settings?.graphics?.showTransitionScreen) return;
    const el = document.getElementById('realm-transition');
    if (!el) return;
    el.style.display = 'flex';
    el.classList.remove('fade-out');
    document.getElementById('transition-zone').textContent = '';
    document.getElementById('transition-skulls').innerHTML = '';
    document.getElementById('transition-diff-label').textContent = '';
    _transitionAnimFrame = 0;
    _transitionAnimMs = 0;
    _transitionLastFrameTime = 0;
    _transitionSpriteFrames = null;
    // Clear sprite canvas
    const canvas = document.getElementById('transition-player-sprite');
    if (canvas) canvas.getContext('2d').clearRect(0, 0, 64, 64);
}

function updateTransitionScreen() {
    if (!game.transitionActive) return;
    const el = document.getElementById('realm-transition');
    if (!el || el.style.display === 'none') return;

    const elapsed = Date.now() - game.transitionStartTime;
    const dataReady = !game.awaitingRealmTransition || elapsed >= TRANSITION_MAX_MS;

    // Update zone name when available
    const zoneEl = document.getElementById('transition-zone');
    if (zoneEl && game.transitionZoneName && zoneEl.textContent !== game.transitionZoneName) {
        zoneEl.textContent = game.transitionZoneName;
    }

    // Update difficulty skulls when available
    const skullsEl = document.getElementById('transition-skulls');
    const diffLabel = document.getElementById('transition-diff-label');
    if (skullsEl && game.transitionDifficulty > 0 && !skullsEl.dataset.set) {
        const diff = Math.round(game.transitionDifficulty);
        const maxSkulls = 7;
        let html = '';
        for (let i = 1; i <= maxSkulls; i++) {
            html += i <= diff
                ? '<span class="skull-filled">\u2620</span>'
                : '<span class="skull-empty">\u2620</span>';
        }
        skullsEl.innerHTML = html;
        skullsEl.dataset.set = '1';
        if (diffLabel) diffLabel.textContent = `Difficulty ${game.transitionDifficulty.toFixed(1)}`;
    }

    // Animate player walking sprite
    renderTransitionSprite();

    // Dismiss: wait for both minimum duration AND data loaded
    if (elapsed >= TRANSITION_DURATION_MS && dataReady) {
        el.classList.add('fade-out');
        setTimeout(() => {
            el.style.display = 'none';
            el.classList.remove('fade-out');
            game.transitionActive = false;
            // Reset skulls dataset for next transition
            if (skullsEl) delete skullsEl.dataset.set;
        }, TRANSITION_FADE_MS);
        game.transitionActive = false; // prevent re-entry
    }
}

function renderTransitionSprite() {
    const canvas = document.getElementById('transition-player-sprite');
    if (!canvas || !renderer) return;
    const ctx = canvas.getContext('2d');

    // Load animation frames on first call. Frames are stored as
    // {row, col} pairs so we can recolor on the fly with the local
    // player's dye — pre-rendering data URLs once would freeze the
    // dye to whatever was set at first call.
    if (!_transitionSpriteFrames) {
        const animKey = `player:${game.transitionClassId}`;
        const animDef = game.animations?.[animKey];
        if (!animDef) return;
        const walkAnim = animDef.animations['walk_front'] || animDef.animations['walk_side'];
        if (!walkAnim) return;
        _transitionSpriteFrames = walkAnim.frames.map(f => ({ row: f.row, col: f.col }));
        _transitionSpriteAnimDef = animDef;
        if (_transitionSpriteFrames.length === 0) { _transitionSpriteFrames = null; return; }
    }

    // Match in-game walk cadence exactly: leg swap every 24px traveled at
    // the character's spd-derived movement speed. Server formula is
    // tiles/sec = 4 + 5.6 * (spd/75), and a tile is 32px. So:
    //   FRAME_MS = 24000 / ((4 + 5.6 * spd/75) * 32)
    // Yields ~188ms at spd=0, ~78ms at spd=75 — same gait the in-world
    // sprite would show at this character's speed. Snapshot is taken at
    // transition start since the player record clears mid-transition.
    const spd = (typeof game.transitionSpd === 'number') ? game.transitionSpd : 30;
    const tilesPerSec = 4.0 + 5.6 * (spd / 75.0);
    const pxPerSec = tilesPerSec * 32.0;
    const FRAME_MS = 24000.0 / pxPerSec;
    const now = Date.now();
    if (_transitionLastFrameTime === 0) _transitionLastFrameTime = now;
    _transitionAnimMs += (now - _transitionLastFrameTime);
    _transitionLastFrameTime = now;
    if (_transitionAnimMs >= FRAME_MS) {
        _transitionAnimMs = 0;
        _transitionAnimFrame = (_transitionAnimFrame + 1) % _transitionSpriteFrames.length;
    }

    const frame = _transitionSpriteFrames[_transitionAnimFrame];
    const animDef = _transitionSpriteAnimDef;
    if (!frame || !animDef) return;

    // Resolve player dye. Local player's dye id is stored on game.dyeId
    // (set when own UpdatePacket arrives) — fall back to the player
    // record if for any reason it hasn't been pushed yet.
    const dyeId = game.dyeId
            || game.players?.get?.(game.playerId)?.dyeId
            || 0;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, 64, 64);
    _drawDyedFrameToCanvas(ctx, animDef, game.transitionClassId, frame, dyeId, 64);
}
let _transitionSpriteAnimDef = null;

// Draw a dyed sprite frame to a 2D canvas (for transition + char-select).
// Mirrors the in-game renderer's getDyedRegion logic at 1:1 scale, then
// upscales into the destination. dyeId=0 / no mask falls back to a raw blit.
function _drawDyedFrameToCanvas(ctx, animDef, classId, frame, dyeId, destSize) {
    try {
        const sheetKey = animDef.spriteKey.replace('.png', '');
        const img = _charSpriteSheets[sheetKey];
        const SPRITE_W = animDef.spriteSize || 8;
        const SPRITE_H = animDef.spriteHeight || SPRITE_W;
        if (!img) return;
        const dye = (dyeId && dyeId > 0 && game.dyeAssets) ? game.dyeAssets[dyeId] : null;
        const maskFrame = (dye && game.classMaskFrameIndex)
                ? game.classMaskFrameIndex[`${classId}:${frame.row}:${frame.col}`] : null;
        if (!dye || !maskFrame || !maskFrame.mask) {
            ctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H,
                    SPRITE_W, SPRITE_H, 0, 0, destSize, destSize);
            return;
        }
        if (!_dyedIconCache) _dyedIconCache = {};
        const cacheKey = `${classId}:${frame.row}:${frame.col}:${dyeId}`;
        let dyedCanvas = _dyedIconCache[cacheKey];
        if (!dyedCanvas) {
            dyedCanvas = document.createElement('canvas');
            dyedCanvas.width = SPRITE_W; dyedCanvas.height = SPRITE_H;
            const dctx = dyedCanvas.getContext('2d');
            dctx.imageSmoothingEnabled = false;
            try {
                dctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H,
                        SPRITE_W, SPRITE_H, 0, 0, SPRITE_W, SPRITE_H);
            } catch (e) {
                ctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H,
                        SPRITE_W, SPRITE_H, 0, 0, destSize, destSize);
                return;
            }
            let imgData;
            try { imgData = dctx.getImageData(0, 0, SPRITE_W, SPRITE_H); }
            catch (e) {
                ctx.drawImage(img, frame.col * SPRITE_W, frame.row * SPRITE_H,
                        SPRITE_W, SPRITE_H, 0, 0, destSize, destSize);
                return;
            }
            const px = imgData.data;
            if (dye.type === 'solid') {
                const dr = (dye.color >> 16) & 0xff;
                const dg = (dye.color >> 8) & 0xff;
                const db = dye.color & 0xff;
                for (let y = 0; y < SPRITE_H; y++) {
                    const maskRow = maskFrame.mask[y];
                    if (!maskRow) continue;
                    for (let x = 0; x < SPRITE_W; x++) {
                        if (!maskRow[x]) continue;
                        const i = (y * SPRITE_W + x) * 4;
                        if (px[i + 3] === 0) continue;
                        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
                        const scale = lum / 128;
                        px[i]     = Math.min(255, Math.max(0, dr * scale));
                        px[i + 1] = Math.min(255, Math.max(0, dg * scale));
                        px[i + 2] = Math.min(255, Math.max(0, db * scale));
                    }
                }
                dctx.putImageData(imgData, 0, 0);
            }
            _dyedIconCache[cacheKey] = dyedCanvas;
        }
        ctx.drawImage(dyedCanvas, 0, 0, SPRITE_W, SPRITE_H, 0, 0, destSize, destSize);
    } catch (err) {
        console.warn('[drawDyedFrame] failed', classId, dyeId, err);
    }
}

// Consumable potion display
let _lastPotionKey = '';
function updatePotionUI() {
    const key = `${game.hpPotions}:${game.mpPotions}`;
    if (key === _lastPotionKey) return;
    _lastPotionKey = key;

    const hpCount = document.getElementById('hp-potion-count');
    const mpCount = document.getElementById('mp-potion-count');
    if (hpCount) hpCount.textContent = game.hpPotions;
    if (mpCount) mpCount.textContent = game.mpPotions;

    // Update hotkey labels from rebindable settings
    const hpKeyEl = document.getElementById('hp-potion-key');
    const mpKeyEl = document.getElementById('mp-potion-key');
    const hpBind = (game.settings?.controls?.bindings?.hpPotion) || 'KeyZ';
    const mpBind = (game.settings?.controls?.bindings?.mpPotion) || 'KeyX';
    if (hpKeyEl) hpKeyEl.textContent = hpBind.replace('Key', '').replace('Digit', '');
    if (mpKeyEl) mpKeyEl.textContent = mpBind.replace('Key', '').replace('Digit', '');

    // Load potion icons if not yet loaded
    const hpIcon = document.getElementById('hp-potion-icon');
    const mpIcon = document.getElementById('mp-potion-icon');
    if (hpIcon && !hpIcon.dataset.loaded && renderer) {
        const url = renderer.getSpriteDataUrl('lofiObj2.png', 2, 3, 8, 0);
        if (url) {
            hpIcon.innerHTML = `<img src="${url}">`;
            hpIcon.dataset.loaded = '1';
        }
    }
    if (mpIcon && !mpIcon.dataset.loaded && renderer) {
        const url = renderer.getSpriteDataUrl('lofiObj2.png', 3, 3, 8, 0);
        if (url) {
            mpIcon.innerHTML = `<img src="${url}">`;
            mpIcon.dataset.loaded = '1';
        }
    }
}

// Double-click to consume potions, single-click to drop one
// Phase 1B slot constants. Keep in sync with MoveItemPacket.java (server)
// and the native MoveItemPacket.java. Centralize so future shifts only touch
// one place.
const HP_POTION_SLOT  = 29;
const MP_POTION_SLOT  = 30;
const GROUND_LOOT_BASE = 21;  // ground-loot slot 0..7 == 21..28
const GROUND_LOOT_END  = 28;
const EQUIP_SLOT_COUNT = 5;   // 0..4 = equipment
const BACKPACK_BASE    = 5;   // first backpack slot
const BACKPACK_END     = 20;  // last backpack slot

document.getElementById('hp-potion-slot')?.addEventListener('dblclick', (e) => {
    e.preventDefault();
    if (game.hpPotions > 0) {
        network.sendMoveItem(game.playerId, -1, HP_POTION_SLOT, false, true);
    }
});
document.getElementById('mp-potion-slot')?.addEventListener('dblclick', (e) => {
    e.preventDefault();
    if (game.mpPotions > 0) {
        network.sendMoveItem(game.playerId, -1, MP_POTION_SLOT, false, true);
    }
});
document.getElementById('hp-potion-slot')?.addEventListener('click', (e) => {
    if (game.hpPotions > 0) {
        network.sendMoveItem(game.playerId, -1, HP_POTION_SLOT, true, false);
    }
});
document.getElementById('mp-potion-slot')?.addEventListener('click', (e) => {
    if (game.mpPotions > 0) {
        network.sendMoveItem(game.playerId, -1, MP_POTION_SLOT, true, false);
    }
});

// Inventory bag tab switching
document.querySelectorAll('#inv-tabs .inv-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const bag = parseInt(tab.dataset.bag);
        if (bag === activeBag) return;
        activeBag = bag;
        selectedSlot = -1;
        document.querySelectorAll('#inv-tabs .inv-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        lastInvKey = '';
    });
});

function updateGroundLootUI() {
    const lootPanel = document.getElementById('ground-loot-panel');
    const lootEl = document.getElementById('ground-loot-slots');

    // The trade view is now its own dedicated overlay. While trading,
    // hide the ground-loot panel entirely (no chest pickups during a
    // trade anyway) so it doesn't compete with the centered overlay.
    if (game.isTrading) {
        lootPanel.style.display = 'none';
        lastLootKey = '';
        return;
    }

    document.querySelector('#ground-loot-panel h4').textContent = 'Loot Bag';

    const nearbyLoot = game.getNearbyLootContainer();
    if (!nearbyLoot || !nearbyLoot.items || nearbyLoot.items.length === 0) {
        lootPanel.style.display = 'none';
        lastLootKey = '';
        try { updateLootExt(null); } catch (e) { /* fail-soft */ }
        return;
    }

    // Rebuild when contents change (compare item IDs)
    const lootKey = nearbyLoot.lootContainerId + ':' +
        nearbyLoot.items.map(i => i ? i.itemId : 0).join(',');
    if (lastLootKey === lootKey) return;
    lastLootKey = lootKey;

    lootPanel.style.display = 'block';
    lootEl.innerHTML = '';
    for (let i = 0; i < Math.min(8, nearbyLoot.items.length); i++) {
        const item = nearbyLoot.items[i];
        // Phase 1B: ground-loot slot base shifted 20 -> 21.
        const slot = createSlot(item, `${i + 1}`, 21 + i, true);
        lootEl.appendChild(slot);
    }

    // Mirror the loot bag into the sprite HUD's inv_ext panel so it shows
    // up under the main inventory grid on the right.
    try { updateLootExt(nearbyLoot.items); } catch (e) { /* fail-soft */ }
}

// ---- Custom themed item tooltip ----
// Single shared element, populated on hover. Cursor-follow with edge-aware
// flipping so it never clips outside the viewport.
let _itemTooltipEl = null;
function _ensureItemTooltipEl() {
    if (_itemTooltipEl && _itemTooltipEl.parentNode) return _itemTooltipEl;
    _itemTooltipEl = document.createElement('div');
    _itemTooltipEl.id = 'item-tooltip';
    _itemTooltipEl.style.display = 'none';
    document.body.appendChild(_itemTooltipEl);
    return _itemTooltipEl;
}
function showItemTooltip(item, ev) {
    const html = game.getItemTooltipHTML(item);
    if (!html) return;
    const el = _ensureItemTooltipEl();
    el.innerHTML = html;
    el.style.display = 'block';
    positionItemTooltip(ev);
}
function positionItemTooltip(ev) {
    if (!_itemTooltipEl || _itemTooltipEl.style.display === 'none') return;
    const pad = 14;
    const w = _itemTooltipEl.offsetWidth;
    const h = _itemTooltipEl.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Default: above-left of cursor; flip to right/below if it would clip.
    let x = ev.clientX - w - pad;
    let y = ev.clientY - h - pad;
    if (x < 8) x = ev.clientX + pad;
    if (y < 8) y = ev.clientY + pad;
    if (x + w > vw - 8) x = vw - w - 8;
    if (y + h > vh - 8) y = vh - h - 8;
    _itemTooltipEl.style.left = x + 'px';
    _itemTooltipEl.style.top = y + 'px';
}
function hideItemTooltip() {
    if (_itemTooltipEl) _itemTooltipEl.style.display = 'none';
}

function createSlot(item, label, slotIdx, isLoot = false) {
    const div = document.createElement('div');
    div.className = 'inv-slot' + (isLoot ? ' loot-slot' : '');
    div.dataset.slotIdx = slotIdx;
    if (slotIdx === selectedSlot) div.classList.add('selected');

    // Trade selection highlight — use local tracking
    // Phase 1B: bag1 view is backpack slots 5..12 (was 4..11).
    if (game.isTrading && slotIdx >= 5 && slotIdx <= 12 && game.myTradeSelected) {
        if (game.myTradeSelected[slotIdx - 5]) {
            div.classList.add('trade-selected');
        }
    }

    if (item && item.itemId >= 0) {
        // Custom themed tooltip on hover (replaces the unstyled native
        // div.title, which couldn't carry the OryxSimplex font / palette).
        div.addEventListener('mouseenter', (ev) => showItemTooltip(item, ev));
        div.addEventListener('mousemove', (ev) => positionItemTooltip(ev));
        div.addEventListener('mouseleave', hideItemTooltip);

        const spriteUrl = getItemSpriteUrl(item);
        if (spriteUrl) {
            const img = document.createElement('img');
            img.src = spriteUrl;
            div.appendChild(img);
        } else {
            const dot = document.createElement('div');
            dot.style.cssText = 'width:32px;height:32px;background:#c8a86e;border-radius:3px;';
            div.appendChild(dot);
        }

        if (item.tier >= 0) {
            const tierEl = document.createElement('span');
            tierEl.className = `item-tier tier-${Math.min(item.tier, 5)}`;
            tierEl.textContent = `T${item.tier}`;
            div.appendChild(tierEl);
        }

        // Stack count overlay (×N) for stackable items with count > 1
        if (item.stackable && (item.stackCount || 1) > 1) {
            const stackEl = document.createElement('span');
            stackEl.className = 'item-stack';
            stackEl.textContent = `×${item.stackCount}`;
            div.appendChild(stackEl);
        }
    }

    const lbl = document.createElement('span');
    lbl.className = 'slot-label';
    lbl.textContent = label;
    div.appendChild(lbl);

    // Click / double-click: single click = select/swap, double click = use
    // consumable / auto-equip. lastClickTime is keyed by slotIdx on a
    // module-level map so the timer survives the inventory rebuild that
    // single-click triggers (otherwise the second click lands on a freshly
    // recreated DOM node with no timer and dblclick never registers).
    div.addEventListener('click', (e) => {
        e.stopPropagation();
        // Skip click if we just finished a drag
        if (dragSlot >= 0) return;
        const now = Date.now();
        // Shift+click on a backpack item: auto-equip / auto-swap into the
        // item's targetSlot. Lets the player one-tap gauntlets/boots/etc.
        // without dragging onto the correct equip cell.
        if (e.shiftKey && item && item.itemId >= 0 && slotIdx >= 5 && slotIdx <= 20
                && typeof item.targetSlot === 'number'
                && item.targetSlot >= 0 && item.targetSlot < 5
                && !item.consumable && !item.stackable) {
            network.sendMoveItem(game.playerId, item.targetSlot, slotIdx, false, false);
            lastInvKey = '';
            _slotClickTimes.delete(slotIdx);
            return;
        }
        const prev = _slotClickTimes.get(slotIdx) || 0;
        if (now - prev < 400 && item && item.itemId >= 0
                && slotIdx >= 5 && slotIdx <= 20) {
            if (item.consumable) {
                // Double-click — consume the item. Equivalent to pressing
                // the bound HP/MP-potion key (sendMoveItem(..., consume=true)
                // for the same slot). Works for both stackable potions and
                // any non-stackable consumable.
                network.sendMoveItem(game.playerId, slotIdx, slotIdx, false, true);
            } else if (typeof item.targetSlot === 'number'
                    && item.targetSlot >= 0 && item.targetSlot < 5
                    && !item.stackable
                    && canEquipInSlot(item, item.targetSlot, game.classId)) {
                // Double-click on equipment — auto-equip into its targetSlot.
                network.sendMoveItem(game.playerId, item.targetSlot, slotIdx, false, false);
            }
            lastInvKey = '';
            _slotClickTimes.delete(slotIdx);
            return;
        }
        _slotClickTimes.set(slotIdx, now);
        onSlotClick(slotIdx, item);
    });
    // Native dblclick as a backup — covers fast double-clicks that arrive
    // before our 400ms window or land outside the click-time map.
    div.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!item || item.itemId < 0 || slotIdx < 5 || slotIdx > 20) return;
        if (item.consumable) {
            network.sendMoveItem(game.playerId, slotIdx, slotIdx, false, true);
            lastInvKey = '';
            _slotClickTimes.delete(slotIdx);
        } else if (typeof item.targetSlot === 'number'
                && item.targetSlot >= 0 && item.targetSlot < 5
                && !item.stackable
                && canEquipInSlot(item, item.targetSlot, game.classId)) {
            network.sendMoveItem(game.playerId, item.targetSlot, slotIdx, false, false);
            lastInvKey = '';
            _slotClickTimes.delete(slotIdx);
        }
    });
    // Right click (desktop) = drop
    div.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); onSlotRightClick(slotIdx, item, e); });

    // Drag start (desktop only - skip on touch devices to not interfere with taps).
    // We do NOT call e.preventDefault() here — preventDefault on mousedown can
    // suppress the subsequent click/dblclick event chain in some browsers,
    // which breaks the double-click-to-consume flow. The cost is just that the
    // browser may briefly highlight the slot as text-selectable during a drag,
    // which user-select: none on .inv-slot already prevents visually.
    div.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return; // left click only
        // Skip if this is a touch-originated mouse event
        if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
        // Fallback: skip if we've seen a recent touch event (within 500ms)
        if (Date.now() - lastTouchTime < 500) return;
        if (item && item.itemId >= 0) {
            startDrag(slotIdx, item, e);
        }
    });

    // Mobile/touch interaction is purely selection-based — no drag. The
    // touchstart only records lastTouchTime so the mouse-side drag handler
    // suppresses itself for synthetic mouse events. The actual selection /
    // swap / consume logic comes from the synthesized click + dblclick the
    // browser fires after the tap, which our click handler above already
    // services (tap selects, second tap on another slot swaps, tap-tap on
    // a consumable consumes one, tap on a loot slot picks up).
    div.addEventListener('touchstart', () => { lastTouchTime = Date.now(); },
            { passive: true });
    div.addEventListener('touchend',   () => { lastTouchTime = Date.now(); },
            { passive: true });

    return div;
}

// Empty item placeholder (matches server's empty slot representation)
const EMPTY_ITEM = { itemId: 0, uid: '', name: '', description: '',
    stats: {hp:0,mp:0,def:0,str:0,spd:0,dex:0,vit:0,wis:0},
    damage: {projectileGroupId:0,min:0,max:0},
    effect: {self:false,effectId:0,duration:0n,cooldownDuration:0n,mpCost:0},
    consumable: false, tier: -1, targetSlot: 0, targetClass: -1, fameBonus: 0 };

function onSlotClick(slotIdx, item, isRightClick = false) {
    // During trading, clicking inventory slots 4-11 toggles trade selection
    // Phase 1B: bag1 view is backpack slots 5..12 (was 4..11).
    if (game.isTrading && slotIdx >= 5 && slotIdx <= 12) {
        toggleTradeSelection(slotIdx);
        return;
    }

    // Potion-storage quick-store: when the modal is open, left-click on any
    // eligible (stackable / gem) inventory item routes it to the first empty
    // storage cell via the auto-place sentinel (toIdx=-1). Saves the user from
    // having to drag every stack across the screen. Mirrors the right-click
    // shortcut already wired into onSlotRightClick.
    if (isPotionStorageOpen() && !isRightClick && item && item.itemId >= 0
            && slotIdx >= 0 && slotIdx <= 20) {
        const eligible = !!item.stackable || item.category === 'gem';
        if (eligible) {
            network.sendPotionStorageMove(game.playerId, 0, slotIdx, 1, -1);
            return;
        }
    }

    // Ground loot: single click = pick up to first empty inv slot.
    // Phase 1B: ground-loot range shifted 20-27 -> 21-28.
    if (slotIdx >= 21 && slotIdx <= 28 && item && item.itemId >= 0) {
        // Send with target=BACKPACK_BASE (first backpack slot) so server's
        // isInv1 check passes; server uses firstEmptyInvSlot() regardless.
        network.sendMoveItem(game.playerId, 5, slotIdx, false, false);
        lastInvKey = ''; lastLootKey = '';
        return;
    }

    if (selectedSlot === -1) {
        // Nothing selected - select this slot if it has an item
        if (item && item.itemId >= 0) {
            selectedSlot = slotIdx;
        }
    } else {
        if (slotIdx === selectedSlot) {
            selectedSlot = -1; // Deselect
        } else if (selectedSlot >= 0 && selectedSlot <= 20 && slotIdx >= 0 && slotIdx <= 20) {
            // Phase 1B: swap range 0-20 (5 equip + 16 backpack = 21 slots).
            network.sendMoveItem(game.playerId, slotIdx, selectedSlot, false, false);
            selectedSlot = -1;
        } else {
            selectedSlot = -1;
        }
        lastLootKey = '';
    }
    // Update just the .selected CSS without rebuilding the slot DOM, so a
    // pending second click of a double-click lands on the same element and
    // the native dblclick/timer-based path fires.
    _refreshSelectedHighlight();
}

function onSlotRightClick(slotIdx, item, ev) {
    if (game.isTrading) {
        onSlotClick(slotIdx, item, true);
        return;
    }
    // Shift+right-click on a stackable item with stackCount > 1: split.
    // Server keeps ceil(N/2) at source and drops floor(N/2) into the first
    // empty backpack slot; rejects if the inventory is full so we never
    // silently lose half the stack. Phase 1B: backpack is slots 5..20.
    if (ev && ev.shiftKey && item && item.stackable && (item.stackCount || 0) > 1
            && slotIdx >= 5 && slotIdx <= 20) {
        network.sendSplitStack(game.playerId, slotIdx);
        lastInvKey = '';
        return;
    }
    // Full shard stack of 10? Right-click forges it into a Crystal in place.
    if (item && item.category === 'shard' && (item.stackCount || 0) >= 10
            && slotIdx >= 5 && slotIdx <= 20) {
        network.sendConsumeShardStack(game.playerId, slotIdx);
        lastInvKey = '';
        return;
    }
    // Quick-store: when potion-storage is open and the item is eligible,
    // route right-click to the auto-place flow instead of the
    // "drop to ground" default. The server figures out the destination
    // (first mergeable stack, else first empty slot) so the user doesn't
    // have to drag.
    if (isPotionStorageOpen() && item && slotIdx >= 0 && slotIdx <= 20) {
        const eligible = !!item.stackable || item.category === 'gem';
        if (eligible) {
            // SIDE_INV=0, SIDE_STORAGE=1, toIdx=-1 = auto-place sentinel.
            network.sendPotionStorageMove(game.playerId, 0, slotIdx, 1, -1);
            lastInvKey = '';
            return;
        }
    }
    // Right-click: drop item to ground
    if (item && item.itemId >= 0 && slotIdx >= 0 && slotIdx <= 20) {
        network.sendMoveItem(game.playerId, -1, slotIdx, true, false);
        lastInvKey = '';
    }
}

function toggleTradeSelection(slotIdx) {
    if (!game.myTradeSelected) game.myTradeSelected = new Array(8).fill(false);
    const selIdx = slotIdx - 4;
    if (selIdx < 0 || selIdx >= 8) return;

    // Toggle selection
    game.myTradeSelected[selIdx] = !game.myTradeSelected[selIdx];
    game.tradeConfirmed = false;

    // Send UpdatePlayerTradeSelectionPacket to server
    network.send(PacketWriters.tradeSelection(game.playerId, game.myTradeSelected));
    lastInvKey = ''; lastLootKey = '';
}

// Drop selected item when clicking game canvas (outside inventory).
// Shared between mouse click + touch tap so mobile users can also tap
// outside the inventory panel to drop a selected item to the ground.
function _dropSelectedToGround() {
    if (selectedSlot >= 0 && selectedSlot <= 19 && currentScreen === 'game') {
        network.sendMoveItem(game.playerId, -1, selectedSlot, true, false);
        selectedSlot = -1;
        lastInvKey = '';
    }
}
document.getElementById('game-canvas-container').addEventListener('click', () => {
    // Blur chat input when clicking on game canvas — returns keyboard to game
    document.getElementById('chat-input').blur();
    _dropSelectedToGround();
});
// Mobile: some browsers don't synthesize click after touchend on canvas
// (especially with the touch-controls overlay capturing pointer events),
// so wire touchend directly. The HUD / inventory panel already stops
// propagation on their own touch handlers, so a tap there won't drop.
//
// This handler also doubles as the SECOND tap of the mobile ability-cast
// flow: if an ability slot was previously armed, the tap location becomes
// the cast target (world coord). Item drop only happens when no ability
// is armed, so the two flows don't fight each other.
document.getElementById('game-canvas-container').addEventListener('touchend', (e) => {
    // Ignore multi-touch — the joystick + aim use two fingers and we
    // don't want a stray release to drop the held item or fire abilities.
    if (e.touches && e.touches.length > 0) return;
    if (_pendingAbilitySlot >= 0 && renderer) {
        const t = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0]
                  : { clientX: input.mouseX, clientY: input.mouseY };
        const world = renderer.getWorldCoords(t.clientX, t.clientY, game);
        const slot = _pendingAbilitySlot;
        _setPendingAbilitySlot(-1);
        tryUseAbility(world.x, world.y, slot);
        return;
    }
    if (selectedSlot >= 0) _dropSelectedToGround();
}, { passive: true });

// --- HUD hover detection (blocks shooting/ability over UI) ---
document.getElementById('hud').addEventListener('mouseenter', () => { isMouseOverHud = true; });
document.getElementById('hud').addEventListener('mouseleave', () => { isMouseOverHud = false; });
document.getElementById('chat-panel').addEventListener('mouseenter', () => { isMouseOverHud = true; });
document.getElementById('chat-panel').addEventListener('mouseleave', () => { isMouseOverHud = false; });

// --- Drag and Drop for inventory slots ---
function startDrag(slotIdx, item, e) {
    if (!item || item.itemId < 0) return;
    dragSlot = slotIdx;
    selectedSlot = -1;
    // Cross-module flag so other UIs (potion-storage, etc.) know a drag
    // started in inventory and can suppress their own mousedown handlers
    // until cleanupDrag clears it. Prevents storage cells from snagging
    // a stored item when the cursor passes over them mid-drag.
    window.__invDragActive = true;

    dragEl = document.createElement('div');
    dragEl.className = 'inv-slot dragging';
    dragEl.style.cssText = 'position:fixed;pointer-events:none;z-index:200;opacity:0.8;width:40px;height:40px;';
    const spriteUrl = getItemSpriteUrl(item);
    if (spriteUrl) {
        const img = document.createElement('img');
        img.src = spriteUrl;
        img.style.cssText = 'width:100%;height:100%;image-rendering:pixelated;';
        dragEl.appendChild(img);
    }
    document.body.appendChild(dragEl);
    moveDrag(e);
}

function moveDrag(e) {
    if (!dragEl) return;
    dragEl.style.left = (e.clientX - 20) + 'px';
    dragEl.style.top = (e.clientY - 20) + 'px';
    // Track which bag tab the cursor is hovering over during drag
    _dragOverBag = 0;
    document.querySelectorAll('.inv-tab').forEach(t => t.classList.remove('drag-hover'));
    if (dragSlot >= 4 && dragSlot <= 19) {
        const hoverTarget = document.elementFromPoint(e.clientX, e.clientY);
        const tabEl = hoverTarget ? hoverTarget.closest('.inv-tab') : null;
        if (tabEl) {
            const targetBag = parseInt(tabEl.dataset.bag);
            const fromBag = dragSlot < 12 ? 1 : 2;
            if (targetBag && targetBag !== fromBag) {
                _dragOverBag = targetBag;
                tabEl.classList.add('drag-hover');
            }
        }
    }
    // Highlight forge dropzone under cursor (modal is open)
    if (isForgeOpen()) {
        document.querySelectorAll('.forge-dropzone').forEach(z => z.classList.remove('drag-hover'));
        const hover = document.elementFromPoint(e.clientX, e.clientY);
        const zone = hover ? hover.closest('.forge-dropzone') : null;
        if (zone) {
            zone.classList.add('drag-hover');
            window.__forgeHoverZone = zone.dataset.zone;
        } else {
            window.__forgeHoverZone = null;
        }
    }
}

function endDrag(e) {
    if (dragSlot < 0 || !dragEl) { cleanupDrag(); return; }

    // Find which slot we dropped on
    const dropTarget = document.elementFromPoint(e.clientX, e.clientY);

    // Forge dropzone takes precedence when the modal is open
    if (isForgeOpen()) {
        const fz = dropTarget ? dropTarget.closest('.forge-dropzone') : null;
        if (fz && tryForgeDrop(dragSlot, fz.dataset.zone)) {
            cleanupDrag();
            return;
        }
    }

    // Potion-storage drop target: any .ps-cell inside the storage modal.
    // tryPotionStorageDrop returns true when the cursor is over a storage
    // cell — we rely on the server's whitelist check rather than gating
    // here, so non-stackable, non-gem items just bounce server-side.
    if (isPotionStorageOpen()) {
        if (tryPotionStorageDrop(dragSlot, e.clientX, e.clientY)) {
            cleanupDrag();
            return;
        }
    }

    const slotEl = dropTarget ? dropTarget.closest('.inv-slot') : null;
    const targetIdx = slotEl ? parseInt(slotEl.dataset.slotIdx) : -1;

    if (targetIdx >= 0 && targetIdx !== dragSlot && targetIdx <= 27) {
        if (targetIdx >= 20) {
            // Drop to ground
            network.sendMoveItem(game.playerId, -1, dragSlot, true, false);
        } else {
            // Equipment-slot validation. The server swaps the two slots
            // when both contain items, so a swap into OR out of an equip
            // slot must validate the item that ends up equipped.
            //
            // Case A — dragging INTO an equip slot (targetIdx 0-3): the
            //   dragged item ends up equipped. Validate dragged item.
            // Case B — dragging OUT OF an equip slot (dragSlot 0-3) onto
            //   an inventory slot that already has an item: the inventory
            //   item ends up equipped via swap. Validate that item against
            //   dragSlot. If the destination slot is empty, no swap-in
            //   happens, so no validation is needed.
            if (targetIdx >= 0 && targetIdx <= 3) {
                const dragItem = game.inventory && game.inventory[dragSlot];
                const def = dragItem && game.itemData ? game.itemData[dragItem.itemId] : null;
                if (def && !canEquipInSlot(def, targetIdx, game.classId)) {
                    cleanupDrag();
                    return;
                }
            }
            if (dragSlot >= 0 && dragSlot <= 3 && targetIdx >= 4) {
                const tgtItem = game.inventory && game.inventory[targetIdx];
                if (tgtItem && tgtItem.itemId >= 0) {
                    const tgtDef = game.itemData ? game.itemData[tgtItem.itemId] : null;
                    if (!tgtDef || !canEquipInSlot(tgtDef, dragSlot, game.classId)) {
                        cleanupDrag();
                        return;
                    }
                }
            }
            // Swap between inventory/equipment slots
            network.sendMoveItem(game.playerId, targetIdx, dragSlot, false, false);
        }
        lastInvKey = ''; lastLootKey = '';
    } else if (_dragOverBag > 0 && dragSlot >= 4 && dragSlot <= 19) {
        // Dropped while hovering over another bag tab — move to first empty slot
        const bagStart = _dragOverBag === 1 ? 4 : 12;
        const bagEnd = bagStart + 8;
        let emptySlot = -1;
        for (let i = bagStart; i < bagEnd; i++) {
            if (!game.inventory[i] || game.inventory[i].itemId < 0) {
                emptySlot = i;
                break;
            }
        }
        if (emptySlot >= 0) {
            network.sendMoveItem(game.playerId, emptySlot, dragSlot, false, false);
            lastInvKey = ''; lastLootKey = '';
        }
    }

    cleanupDrag();
}

// Equipment-slot compatibility check — mirrors CharacterClass.isValidUser
// + the targetSlot match in ServerItemHelper.handleMoveItem. Used by
// drag-drop and the keyboard equip hotkeys to reject mismatched moves
// before we send them to the server.
//
// targetClass values follow the server enum:
//   >= 0  : exact class id (must match playerClassId)
//   -1    : ROBE   (Wizard/Necromancer/Priest/Cultist)
//   -2    : LIGHT  (Assassin/Trapper/Druid/Ninja)
//   -3    : HEAVY  (Barbarian/Duelist/Paladin/Knight)
//   -4    : ALL    (any class)
//   -5..-8: legacy weapon-type groups (STAFF/WAND/DAGGER/BOW user). The new
//           equip system encodes weapon eligibility via the item's
//           archetypeId + the class's allowedWeaponArchetypes list — these
//           negative codes only exist on legacy item entries.
function canEquipInSlot(itemDef, targetSlotIdx, playerClassId) {
    if (!itemDef) return false;
    // Consumable + stackable items can't be equipped at all.
    if (itemDef.consumable) return false;
    if (itemDef.stackable) return false;
    // Item must belong in this slot. targetSlot >= 0 means "this exact slot".
    // targetSlot -1 (auto-assign) is permissive.
    if (itemDef.targetSlot != null && itemDef.targetSlot >= 0
            && itemDef.targetSlot !== targetSlotIdx) return false;
    // Class compatibility.
    const tc = itemDef.targetClass;
    if (tc == null || tc === -4) return true; // ALL
    if (tc >= 0) return tc === playerClassId;
    // Class groups (post-2026-05-18 rewrite, 12-class roster).
    //   ROBE  = Wizard 2 / Necromancer 5 / Priest 8 / Cultist 11
    //   LIGHT = Assassin 1 / Trapper 4 / Druid 7 / Ninja 10
    //   HEAVY = Barbarian 0 / Duelist 3 / Paladin 6 / Knight 9
    const ROBE    = new Set([2, 5, 8, 11]);
    const LEATHER = new Set([1, 4, 7, 10]);
    const HEAVY   = new Set([0, 3, 6, 9]);
    // Legacy weapon-type sets — kept as empty placeholders so any items still
    // carrying targetClass -5..-8 fail closed (server will reject via the
    // archetype-aware canEquip path anyway).
    const STAFF  = new Set();
    const WAND   = new Set();
    const DAGGER = new Set();
    const BOW    = new Set();
    switch (tc) {
        case -1: return ROBE.has(playerClassId);
        case -2: return LEATHER.has(playerClassId);
        case -3: return HEAVY.has(playerClassId);
        case -5: return STAFF.has(playerClassId);
        case -6: return WAND.has(playerClassId);
        case -7: return DAGGER.has(playerClassId);
        case -8: return BOW.has(playerClassId);
        default: return false;
    }
}

function cleanupDrag() {
    dragSlot = -1;
    _dragOverBag = 0;
    if (dragEl) { dragEl.remove(); dragEl = null; }
    document.querySelectorAll('.inv-tab').forEach(t => t.classList.remove('drag-hover'));
    window.__invDragActive = false;
}

document.addEventListener('mousemove', moveDrag);
document.addEventListener('mouseup', endDrag);

// Touch event handlers for drag operations (ensures cleanup on mobile)
document.addEventListener('touchmove', (e) => {
    if (dragSlot < 0 || !dragEl) return;
    const touch = e.touches[0];
    if (touch) moveDrag({ clientX: touch.clientX, clientY: touch.clientY });
}, { passive: true });

document.addEventListener('touchend', (e) => {
    if (dragSlot < 0) return;
    const touch = e.changedTouches[0];
    if (touch) {
        endDrag({ clientX: touch.clientX, clientY: touch.clientY });
    } else {
        cleanupDrag();
    }
});

document.addEventListener('touchcancel', cleanupDrag);

// --- Chat ---
const CHAT_ROLE_COLORS = {
    'sysadmin': '#ff4040',
    'admin':    '#4080e0',
    'mod':      '#40c040',
    'editor':   '#a040c0',
    'demo':     '#cccccc',
};
const CHAT_NAME_COLORS = {
    'SYSTEM':   '#c8a86e',
    'Overseer': '#e8c840',
};

// ---- Party invite prompt ---------------------------------------------------
// Left-side floating panel with Accept / Decline buttons. Triggered when the
// server's "X invited you to a party" system message lands; auto-dismisses
// after 60s (matches the server-side invite TTL). Sends the same chat
// command the player would have typed, so the existing server handler
// processes it unchanged.
let _partyInviteEl = null;
let _partyInviteTimer = null;
function _showPartyInvitePrompt(inviterName) {
    _hidePartyInvitePrompt();
    if (!inviterName || game.playerId == null) return;
    const wrap = document.createElement('div');
    _partyInviteEl = wrap;
    wrap.id = 'party-invite-prompt';
    // Anchor BELOW the nearby atlas panel — query its bottom edge at show
    // time and pin the prompt 8px under it. Falls back to a fixed top
    // offset if the atlas hasn't mounted yet (pre-game / mobile).
    const nearbyAtlas = document.getElementById('ui-atlas-hud-nearby');
    let topPx = null;
    if (nearbyAtlas) {
        const r = nearbyAtlas.getBoundingClientRect();
        if (r.bottom > 0) topPx = Math.round(r.bottom + 8);
    }
    const topRule = (topPx != null) ? ('top:' + topPx + 'px') : 'top:28%';
    wrap.style.cssText = [
        'position:fixed', 'left:14px',
        topRule, 'z-index:9000',
        'min-width:200px', 'padding:10px 12px',
        'background:#1a1218ee', 'border:1px solid #5a4458',
        'border-radius:6px',
        'color:#e8d8b8', 'font-family:OryxSimplex, monospace',
        'box-shadow:0 4px 18px rgba(0,0,0,0.55)',
    ].join(';');
    wrap.innerHTML =
        `<div style="font-size:11px;color:#c8a86e;letter-spacing:1px;margin-bottom:4px">PARTY INVITE</div>` +
        `<div style="font-size:13px;margin-bottom:10px"><b style="color:#fff0a0">${_escHtml(inviterName)}</b> wants you in their party.</div>` +
        `<div style="display:flex;gap:6px">` +
            `<button id="party-invite-accept" style="flex:1;padding:6px 10px;background:#2a4a2a;color:#fff;border:1px solid #4f8c4f;border-radius:3px;cursor:pointer;font-weight:700">Accept</button>` +
            `<button id="party-invite-decline" style="flex:1;padding:6px 10px;background:#4a2a2a;color:#fff;border:1px solid #8c4f4f;border-radius:3px;cursor:pointer;font-weight:700">Decline</button>` +
        `</div>`;
    document.body.appendChild(wrap);
    document.getElementById('party-invite-accept').addEventListener('click', () => {
        _sendPartyCmd('accept');
        _hidePartyInvitePrompt();
    });
    document.getElementById('party-invite-decline').addEventListener('click', () => {
        _sendPartyCmd('decline');
        _hidePartyInvitePrompt();
    });
    // Auto-dismiss after 60s — matches PartyManager invite TTL so the
    // prompt doesn't linger after the server already evicted the invite.
    _partyInviteTimer = setTimeout(_hidePartyInvitePrompt, 60_000);
}
function _hidePartyInvitePrompt() {
    if (_partyInviteTimer) { clearTimeout(_partyInviteTimer); _partyInviteTimer = null; }
    if (_partyInviteEl && _partyInviteEl.parentNode) {
        _partyInviteEl.parentNode.removeChild(_partyInviteEl);
    }
    _partyInviteEl = null;
}
function _sendPartyCmd(sub) {
    network.send(PacketWriters.command(game.playerId, 3,
            JSON.stringify({ command: 'party', args: [sub] })));
}
function _escHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
        '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'
    })[c]);
}
const DEFAULT_NAME_COLOR = '#4080e0';

function getNameColor(from, role) {
    if (CHAT_NAME_COLORS[from]) return CHAT_NAME_COLORS[from];
    if (role && CHAT_ROLE_COLORS[role]) return CHAT_ROLE_COLORS[role];
    return DEFAULT_NAME_COLOR;
}

// Cap retained chat lines. Without this, addChatMessage appends a new DOM
// node forever; 5-10 players chatting = ~30-60 msgs/min, so after 30 min
// the panel holds 1500-3000 nodes and the `scrollTop = scrollHeight` assign
// below starts costing 2-5 ms/frame for layout recalc. That stall is one of
// the long-session frame-drop sources that compounds into the server
// reconciliation desync (frame drop -> sim ticks bunch up -> ack jitter).
const MAX_CHAT_MESSAGES = 200;

function addChatMessage(from, message, role) {
    const el = document.getElementById('chat-messages');
    // Trim oldest lines first so the panel never exceeds the cap.
    while (el.children.length >= MAX_CHAT_MESSAGES) {
        el.removeChild(el.firstChild);
    }
    const div = document.createElement('div');
    if (from === 'SYSTEM') {
        div.className = 'msg-system';
        div.textContent = message;
    } else {
        div.className = 'msg-player';
        const color = getNameColor(from, role);
        const nameSpan = `<span class="msg-name" style="color:${color}">[${escapeHtml(from)}]</span>`;
        div.innerHTML = `${nameSpan}: ${escapeHtml(message)}`;
    }
    el.appendChild(div);
    el.scrollTop = el.scrollHeight;
}

function escapeHtml(s) {
    const div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
}

// Chat input
const chatInput = document.getElementById('chat-input');
chatInput.addEventListener('focus', () => { input.chatMode = true; });
chatInput.addEventListener('blur', () => { input.chatMode = false; });
// Click anywhere outside chat = return focus to game
document.getElementById('hud').addEventListener('mousedown', (e) => {
    if (e.target !== chatInput) chatInput.blur();
});
chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        const msg = chatInput.value.trim();
        console.log('[CHAT] enter pressed, msg=', JSON.stringify(msg),
                    ' wsConnected=', network && network.connected,
                    ' playerId=', game.playerId);
        if (msg) {
            if (msg.startsWith('/')) {
                console.log('[CHAT] dispatching /command:', msg);
                handleChatCommand(msg);
            } else {
                const from = game.playerName || 'Player';
                console.log('[CHAT] sending TEXT packet from=', from, ' msg=', msg);
                network.sendText(from, 'Player', msg);
            }
            chatInput.value = '';
        }
        chatInput.blur();
        // CRITICAL: stop this Enter from bubbling to the window-level
        // "Enter opens chat" listener below. Without this, the same Enter
        // press that sends the message also re-focuses the input, so the
        // player has to click the game canvas to escape chat.
        e.preventDefault();
        e.stopPropagation();
    }
    if (e.key === 'Escape') {
        chatInput.value = '';
        chatInput.blur();
        e.preventDefault();
        e.stopPropagation();
    }
});

function handleChatCommand(msg) {
    // ServerCommandMessage format: {"command": "cmdname", "args": ["arg1", "arg2"]}
    // Matches Java's ServerCommandMessage.parseFromInput(): command = first word, args = rest
    const parts = msg.substring(1).split(' '); // Remove leading /
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    // Client-only commands
    if (cmd === 'clear') {
        game.chatMessages = [];
        document.getElementById('chat-messages').innerHTML = '';
        return;
    }

    // Block trade commands for demo/guest accounts
    if ((cmd === 'trade' || cmd === 'accept') && localChatRole === 'demo') {
        addChatMessage('SYSTEM', 'Guest accounts cannot trade');
        return;
    }

    // Send as ServerCommandMessage via CommandPacket (commandId byte = 3 = SERVER_COMMAND)
    const payload = JSON.stringify({ command: cmd, args: args });
    network.send(PacketWriters.command(game.playerId, 3, payload));

    // Local feedback for known commands
    if (cmd === 'trade' && args.length > 0) {
        addChatMessage('SYSTEM', `Trade request sent to ${args[0]}`);
    } else if (cmd === 'confirm' && args[0] === 'true') {
        game.tradeConfirmed = true;
        addChatMessage('SYSTEM', 'Trade confirmed. Waiting for partner...');
    }
}

// Position joystick sticky above chat panel
function repositionJoystick() {
    const joystick = document.getElementById('touch-joystick');
    const panel = document.getElementById('chat-panel');
    if (joystick && panel) {
        const chatRect = panel.getBoundingClientRect();
        joystick.style.bottom = (window.innerHeight - chatRect.top + 4) + 'px';
    }
}

// Chat toggle button
document.getElementById('chat-toggle').addEventListener('click', () => {
    const panel = document.getElementById('chat-panel');
    panel.classList.toggle('collapsed');
    requestAnimationFrame(repositionJoystick);
});

// Position joystick on load and resize
repositionJoystick();
window.addEventListener('resize', repositionJoystick);

// Enter key opens chat (but not while the options menu is open — Enter inside
// the menu would otherwise pop chat open behind the modal)
window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter'
            && document.activeElement !== chatInput
            && currentScreen === 'game'
            && !input.menuOpen) {
        chatInput.focus();
    }
});

// In-game logout button removed — logout is only available on the character-select
// screen (#logout-btn). Keeping it out of the HUD frees vertical space so the
// ground loot panel stays visible on small/mobile viewports.

// --- Trade Buttons ---
document.getElementById('trade-confirm-btn').addEventListener('click', () => {
    handleChatCommand('/confirm true');
});
document.getElementById('trade-cancel-btn').addEventListener('click', () => {
    handleChatCommand('/decline');
});

// --- Mobile Action Buttons ---
document.getElementById('mobile-ability-btn')?.addEventListener('click', () => {
    if (!game.playerId || !renderer) return;
    const local = game.getLocalPlayer();
    if (!local) return;
    // Use ability toward the center of screen (default target)
    const world = renderer.getWorldCoords(window.innerWidth / 2, window.innerHeight / 2, game);
    tryUseAbility(world.x, world.y);
});

document.getElementById('mobile-vault-btn')?.addEventListener('click', () => {
    if (!game.playerId) return;
    doRealmTransition(null, true);
});

// --- View Mode Toggle (mobile/desktop) ---
// Use the same detection logic as renderer.js and touch.js to determine current mode.
// Cannot rely on joystick DOM state — it's set later during network setup.
function isCurrentlyMobile() {
    const override = localStorage.getItem('openrealm_viewmode');
    if (override === 'mobile') return true;
    if (override === 'desktop') return false;
    const smallScreen = window.innerWidth < 900 && window.innerHeight < 600;
    const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    return smallScreen || mobileUA;
}
const viewToggle = document.getElementById('viewmode-toggle');
if (viewToggle) {
    const mobileNow = isCurrentlyMobile();
    viewToggle.textContent = mobileNow ? 'Desktop View' : 'Mobile View';
    viewToggle.addEventListener('click', () => {
        localStorage.setItem('openrealm_viewmode', mobileNow ? 'desktop' : 'mobile');
        window.location.reload();
    });
}

document.getElementById('portal-enter-btn')?.addEventListener('click', () => {
    if (!game.playerId) return;
    const local = game.getLocalPlayer();
    if (!local) return;
    let closest = null, closestDist = Infinity;
    for (const [id, portal] of game.portals) {
        const pdx = portal.pos.x - local.pos.x, pdy = portal.pos.y - local.pos.y;
        const d = Math.sqrt(pdx * pdx + pdy * pdy);
        if (d < closestDist) { closestDist = d; closest = portal; }
    }
    if (closest && closestDist < 64) {
        doRealmTransition(closest, false);
    }
});

document.getElementById('interact-btn')?.addEventListener('click', () => {
    triggerNearbyInteract();
});

// --- Init ---
showScreen('login');
initOptionsMenu();
