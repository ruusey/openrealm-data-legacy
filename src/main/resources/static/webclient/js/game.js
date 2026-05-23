// Game state management - entities, map, player data, trading, damage text

// Projectile behavior flags — control how a bullet moves (stored in Bullet.flags)
export const ProjectileFlag = {
    PLAYER_PROJECTILE: 10, PARAMETRIC: 12, INVERTED_PARAMETRIC: 13, ORBITAL: 20,
    ARMOR_PIERCING: 23, PASS_THROUGH_TERRAIN: 24,
    // Pierces every enemy on its path (server tracks per-enemy hit dedup).
    // Client uses this to skip the local "delete on first enemy hit" behavior
    // for predicted player bullets so the visual matches the server.
    PASS_THROUGH_ENEMIES: 25
};

// Entity status effects — applied on-hit or from abilities (stored in entity.effectIds)
export const StatusEffect = {
    INVISIBLE: 0, HEALING: 1, PARALYZED: 2, STUNNED: 3, SPEEDY: 4,
    HEAL: 5, INVINCIBLE: 6, NONE: 8, TELEPORT: 9, DAZED: 11,
    DAMAGING: 14, STASIS: 15, CURSED: 16, POISONED: 17,
    ARMORED: 18, BERSERK: 19, SLOWED: 21, ARMOR_BROKEN: 22,
    // Phase 3 — class kit-specific status effects added during the combat rework.
    TAUNT_TARGET: 23, BRACED: 24, PROTECTED: 25, PHALANX_DOME: 26,
    // Phase 3 (post-rework) — expanded debuff palette so kits aren't all
    // "apply slow + do damage". WEAKEN trims outgoing damage. BLIND clamps
    // the local viewport. WARDED makes future debuffs no-op. MANA_FOUNT is
    // HEALING's MP twin. VULNERABLE doubles incoming debuff duration.
    // GROUNDED is slow + dash veto. MARKED_FOR_LOOT is the trickster passive.
    WEAKEN: 27, BLIND: 28, WARDED: 29, MANA_FOUNT: 30,
    VULNERABLE: 31, GROUNDED: 32, MARKED_FOR_LOOT: 33,
    // Heavy Buffer "Guiding Light" aura — split into two parallel statuses
    // so the HUD stacks two icons (STR, DEX) above the player. Always
    // applied together; magnitude per-instance, server-authoritative.
    EMPOWERED_STR: 34, EMPOWERED_DEX: 35
};

// Class-name lookup used by HUD/tooltip/welcome-message code. The const
// binding is preserved (so existing imports stay valid) but the array
// contents are mutated in place by setClassNames() once character-classes.json
// has loaded. This keeps every consumer in sync without per-site rewrites and
// covers new classes added in JSON without a code change.
// IDs 0-13 are the base classes; 14-17 are heavy-armor role classes (Phase 3
// role-test scaffolding). Names must match CharacterClass.java on the native
// client and abilities/passives.json on the server.
export const CLASS_NAMES = ['Barbarian', 'Assassin', 'Wizard', 'Duelist', 'Trapper', 'Necromancer', 'Paladin', 'Druid', 'Priest', 'Knight', 'Ninja', 'Cultist'];

/** Replace the CLASS_NAMES array contents in place with values from
 *  character-classes.json. The hardcoded list above is the cold-start
 *  fallback; this overwrites it once preloadCharSelectData runs. */
export function setClassNames(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return;
    CLASS_NAMES.length = 0;
    for (const name of arr) CLASS_NAMES.push(name);
}

// Rarity tiers (mirror Java Rarity enum — 2026-05-18 reshape).
// RARITY_CRYSTAL_SLOTS: how many crystal enchantments fit on an item at this
// rarity. RARITY_HAS_GEM: whether the item also gets the high-impact gem
// socket (only EPIC + LEGENDARY). Tooltip + Forge UI key off these.
export const RARITY_NAMES = ['Mundane', 'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
export const RARITY_CRYSTAL_SLOTS = [0, 1, 2, 3, 4, 5];
export const RARITY_HAS_GEM = [false, false, false, false, true, true];
// Back-compat alias for older code paths that still read gem slots count.
export const RARITY_GEM_SLOTS = RARITY_CRYSTAL_SLOTS;

// Mirror server Stats column order: 0=VIT 1=WIS 2=HP 3=MP 4=STR 5=DEF 6=SPD 7=DEX.
// Used for affix/enchantment labels.
export const STAT_LABELS = ['VIT', 'WIS', 'HP', 'MP', 'STR', 'DEF', 'SPD', 'DEX'];

// StatusEffect names (for ON_HIT_EFFECT gem tooltip text). Indexed by id.
const STATUS_EFFECT_NAMES = {
    0: 'Invisible', 1: 'Healing', 2: 'Paralyzed', 3: 'Stunned', 4: 'Speedy',
    5: 'Healed', 6: 'Invincible', 8: 'None', 9: 'Teleported', 11: 'Dazed',
    14: 'Damaging', 15: 'Stasis', 16: 'Cursed', 17: 'Poisoned',
    18: 'Armored', 19: 'Berserk', 21: 'Slowed', 22: 'Armor Broken',
    23: 'Taunt Target', 24: 'Braced', 25: 'Protected', 26: 'Phalanx Dome',
    27: 'Weakened', 28: 'Blinded', 29: 'Warded', 30: 'Mana Fount',
    31: 'Vulnerable', 32: 'Grounded', 33: 'Marked',
    34: 'Empowered STR', 35: 'Empowered DEX'
};

const ENCH_COLORS = {
    0: '#C81F1F', 1: '#3F6CFF', 2: '#F0A3A3', 3: '#A070D8',
    4: '#C850DC', 5: '#1A1A1A', 6: '#5FD06F', 7: '#F08C2C'
};

const GEM_EFFECT_COLORS = {
    2: '#FFD700', 3: '#FF4040', 4: '#A040FF', 5: '#40FF80', 6: '#FFA000'
};

// ─── Class-compatibility — new modular system (2026-05-18).
//     Items declare `itemClass` (HEAVY/LIGHT/MAGIC × WEAPON/ARMOR or ROBE_ARMOR)
//     and `weaponArchetype` (Sword/Axe/Hammer/Dagger/Bow/Chakram/Tome/Staff/Wand).
//     Each character class JSON declares allowedArmorClasses, allowedWeaponClasses,
//     and (optional) allowedWeaponArchetypes — a null/missing list means
//     "any archetype within the allowed weapon class".
//     The old targetClass byte system is gone — items with no itemClass set
//     fall back to "any class" so legacy potions / dyes / etc still show.

// ItemClass enum ids (must mirror server src/.../item/ItemClass.java).
const IC_NONE = 0;
const IC_HEAVY_WEAPON = 1, IC_LIGHT_WEAPON = 2, IC_MAGIC_WEAPON = 3;
const IC_HEAVY_ARMOR = 10, IC_LIGHT_ARMOR = 11, IC_ROBE_ARMOR = 12;
const IC_UNIVERSAL = 99;
// WeaponArchetype enum ids.
const WA_SWORD = 1, WA_AXE = 2, WA_HAMMER = 3;
const WA_DAGGER = 10, WA_BOW = 11, WA_CHAKRAM = 12;
const WA_TOME = 20, WA_STAFF = 21, WA_WAND = 22;

const ITEM_CLASS_LABEL = {
    [IC_HEAVY_WEAPON]: 'Heavy Weapon',
    [IC_LIGHT_WEAPON]: 'Light Weapon',
    [IC_MAGIC_WEAPON]: 'Magic Weapon',
    [IC_HEAVY_ARMOR]:  'Heavy Armor',
    [IC_LIGHT_ARMOR]:  'Light Armor',
    // Internally still ItemClass.ROBE_ARMOR (the enum byte stays at 12) —
    // user-facing label is "Cloak Armor" per the 2026-05-18 rename.
    [IC_ROBE_ARMOR]:   'Cloak Armor',
    [IC_UNIVERSAL]:    'Any class',
};
const WEAPON_ARCH_LABEL = {
    [WA_SWORD]:  'Sword',  [WA_AXE]:     'Axe',   [WA_HAMMER]:  'Hammer',
    // CHAKRAM enum byte stays at 12 — label is "Knife" per the 2026-05-18 rename.
    [WA_DAGGER]: 'Dagger', [WA_BOW]:     'Bow',   [WA_CHAKRAM]: 'Knife',
    [WA_TOME]:   'Tome',   [WA_STAFF]:   'Staff', [WA_WAND]:    'Wand',
};

/** Human-readable requirement label. Modern items use itemClass +
 *  weaponArchetype (e.g. "Heavy Sword / Axe users"). Legacy items with
 *  no itemClass fall through to "Any class". */
export function itemClassRequirementLabel(item) {
    const ic = item && item.itemClass ? item.itemClass : IC_NONE;
    if (ic === IC_NONE) return 'Any class';
    const arch = item && item.archetypeId ? item.archetypeId : 0;
    if (ic === IC_HEAVY_WEAPON || ic === IC_LIGHT_WEAPON || ic === IC_MAGIC_WEAPON) {
        const archName = WEAPON_ARCH_LABEL[arch];
        if (archName) return `${ITEM_CLASS_LABEL[ic]} (${archName})`;
        return ITEM_CLASS_LABEL[ic];
    }
    return ITEM_CLASS_LABEL[ic] || 'Unknown';
}

/** True iff the viewer's class (looked up in {@code characterClasses})
 *  is permitted to equip {@code item}. Mirrors server
 *  CharacterClassModel.allowsItemClass + allowsWeaponArchetype. */
export function isItemEquippableByClass(item, classDef) {
    const ic = item && item.itemClass ? item.itemClass : IC_NONE;
    if (ic === IC_NONE) return true; // unmigrated catalog entry — let server gate
    if (ic === IC_UNIVERSAL) return true; // explicitly any-class
    if (!classDef) return false;
    const isWeapon = (ic === IC_HEAVY_WEAPON || ic === IC_LIGHT_WEAPON || ic === IC_MAGIC_WEAPON);
    const isArmor  = (ic === IC_HEAVY_ARMOR  || ic === IC_LIGHT_ARMOR  || ic === IC_ROBE_ARMOR);
    if (isWeapon) {
        const allowed = classDef.allowedWeaponClasses;
        if (!Array.isArray(allowed) || !allowed.includes(ic)) return false;
        const archetypes = classDef.allowedWeaponArchetypes;
        if (Array.isArray(archetypes) && archetypes.length > 0) {
            const arch = item.archetypeId || 0;
            if (!archetypes.includes(arch)) return false;
        }
        return true;
    }
    if (isArmor) {
        const allowed = classDef.allowedArmorClasses;
        return Array.isArray(allowed) && allowed.includes(ic);
    }
    return false;
}

/** Plain-text description of an enchantment, e.g. "+1 STR". Enchantments
 *  are now pure stat-delta crystals; behavioral effects live on gemstones. */
export function describeEnchantment(e) {
    if (!e) return '';
    const mag = e.deltaValue || 0;
    const sign = mag > 0 ? '+' : '';
    return `${sign}${mag} ${STAT_LABELS[e.statId] || '?'}`;
}

/** Color used for the dot indicator next to an enchantment line. */
export function enchColor(e) {
    if (!e) return '#FFFFFF';
    return ENCH_COLORS[e.statId] || '#FFFFFF';
}

/** Display strings keyed by gemstoneType — keep in sync with the server's
 *  GemstoneRegistry. typeId 0 means "no gem". */
export const GEMSTONE_NAMES = {
    1: 'Vampiric Gem',
    2: 'Crit Gem',
    3: 'Multishot Gem',
    4: 'Venom Gem',
    5: 'Frost Gem',
    6: 'Thorns Gem',
    7: 'Crushing Gem',
    8: 'Wisdom Scaling Gem',
    9: 'Swift Scaling Gem',
};

export const GEMSTONE_DESCRIPTIONS = {
    1: 'Heals 8% of damage dealt on basic attack hits.',
    2: '+15% chance per shot to deal double damage.',
    3: 'Fires +2 extra projectiles per basic attack.',
    4: 'Basic attacks poison targets for 4s.',
    5: 'Basic attacks slow targets for 2s.',
    6: 'Reflects 20% of damage taken back to enemy attackers.',
    7: '+15% basic attack damage.',
    8: '+10% Wisdom while equipped.',
    9: '+10% Speed while equipped.',
};

// Circle-collision radius factor for projectile vs entity hit detection.
// radius = sprite_size * BULLET_HIT_RADIUS_FACTOR. Mirrors GlobalConstants.HIT_RADIUS_FACTOR
// in the Java server — keep these two values in sync or hits will desync.
export const BULLET_HIT_RADIUS_FACTOR = 0.4;

// Default user settings — applied on first run and merged over any stored
// settings when the game loads. Most of these are stubbed for now (stored but
// not yet wired to gameplay); see the in-game options menu for details.
export const DEFAULT_SETTINGS = {
    graphics: {
        hideOtherPlayerBullets: false,  // Wired: renderer.js bullet loop
        showDamageNumbers: true,        // Stub
        showPlayerNames: true,          // Stub
        renderQuality: 'high',          // Stub
        maxBulletsOnScreen: 0,          // Stub (0 = unlimited)
        showTransitionScreen: true
    },
    controls: {
        // Empty overrides = use hardcoded defaults. Movement keys are wired
        // for real; other actions are stored but ignored by the game loop.
        bindings: {
            moveUp: 'KeyW',
            moveDown: 'KeyS',
            moveLeft: 'KeyA',
            moveRight: 'KeyD',
            shoot: 'Mouse0',
            ability: 'Mouse2',
            chat: 'Enter',
            autofire: 'KeyI',
            inventory: 'KeyR',
            menu: 'Escape',
            hpPotion: 'KeyZ',
            mpPotion: 'KeyX',
            rotateLeft: 'KeyQ',
            rotateRight: 'KeyE',
            resetCamera: 'KeyC',
            lootPickup: 'KeyF'
        }
    },
    mobile: {
        joystickSensitivity: 1.0,   // Stub
        leftHanded: false,          // Stub
        haptic: false               // Stub
    },
    audio: {
        master: 1.0,                // Stub (no audio engine yet)
        sfx: 1.0,                   // Stub
        music: 0.7                  // Stub
    }
};

// Deep-merge helper — preserves stored values while picking up new default
// keys added in future releases (backwards-compatible settings migration).
function mergeSettings(defaults, stored) {
    if (!stored || typeof stored !== 'object') return JSON.parse(JSON.stringify(defaults));
    const result = {};
    for (const key in defaults) {
        if (typeof defaults[key] === 'object' && defaults[key] !== null && !Array.isArray(defaults[key])) {
            result[key] = mergeSettings(defaults[key], stored[key]);
        } else {
            result[key] = (key in stored) ? stored[key] : defaults[key];
        }
    }
    return result;
}

export function loadSettings() {
    try {
        const raw = localStorage.getItem('or_settings');
        if (!raw) return mergeSettings(DEFAULT_SETTINGS, null);
        return mergeSettings(DEFAULT_SETTINGS, JSON.parse(raw));
    } catch (e) {
        return mergeSettings(DEFAULT_SETTINGS, null);
    }
}

export function saveSettings(settings) {
    try {
        localStorage.setItem('or_settings', JSON.stringify(settings));
    } catch (e) {
        // localStorage unavailable (private mode / quota) — silently ignore
    }
}

export class GameState {
    constructor() {
        this.playerId = null;
        this.playerName = '';
        this.classId = 0;

        // User settings (loaded from localStorage, edited via options menu).
        // Guaranteed to be populated with the default schema on every construct
        // so code can read e.g. this.settings.graphics.hideOtherPlayerBullets
        // without null checks.
        this.settings = loadSettings();

        // Entities keyed by ID (BigInt)
        this.players = new Map();
        this.enemies = new Map();
        this.bullets = new Map();
        this.lootContainers = new Map();
        this.portals = new Map();

        // Map data
        this.mapTiles = null;
        this.mapWidth = 0;
        this.mapHeight = 0;
        this.mapId = 0;
        this.realmId = null;
        this.tileSize = 32;

        // Player stats
        this.stats = null;
        this.health = 0;
        this.maxHealth = 0;
        this.mana = 0;
        this.maxMana = 0;
        this.experience = 0;
        this.inventory = [];
        this.effectIds = [];
        this.effectTimes = [];

        // Consumable potion storage
        this.hpPotions = 0;
        this.mpPotions = 0;

        // Cosmetic dye id for the local player (0 = no dye). Renderer reads
        // this in renderPlayer so a dye applies instantly on the dyer's
        // screen, before the UpdatePacket round-trip.
        this.dyeId = 0;

        // Phase 2D — skill point pool + per-hotbar-slot invested counts. Wired
        // by handleUpdate() from the server's UpdatePacket. Drives the orange
        // pips next to each ability cell and the "Skill Level X/Y" line in
        // the ability tooltip.
        this.availableSkillPoints = 0;
        this.hotbarInvested = [0, 0, 0, 0];

        // Phase 4 — party MVP. partyId == 0 → not in a party. partyMembers is
        // the full roster snapshot from the latest PartyUpdatePacket; the
        // local player is included so the UI can render themselves at the
        // top of the stack with consistent styling. ui-widgets reads this
        // every render frame to draw teammate HP/MP bars.
        this.partyId = 0;
        this.partyMembers = [];

        // Realm transition screen state
        this.transitionActive = false;
        this.transitionStartTime = 0;
        this.transitionZoneName = '';
        this.transitionDifficulty = 0;
        this.transitionClassId = 0;

        // Camera
        this.cameraX = 0;
        this.cameraY = 0;
        this.cameraAngle = 0; // radians, 0 = north-up. Persists across realm transitions and death.

        // Realm transition
        this.awaitingRealmTransition = false;

        // Minimap global player positions (1 Hz from server)
        this.minimapPlayers = [];

        // Current zone/realm difficulty (from LoadPacket)
        this.difficulty = 0;

        // Chat
        this.chatMessages = [];

        // Trading
        this.isTrading = false;
        this.tradePartnerName = '';
        this.tradePartnerInv = null; // Partner's full inventory from AcceptTradePacket
        this.myTradeSelected = null; // Boolean[8] for our inventory slots 4-11
        this.tradeSelection = null;  // NetTradeSelection from server
        this.tradeConfirmed = false;

        // Shooting animation state: set to attack anim name while firing, null otherwise
        this.shootingAnim = null;
        this.shootingAnimTimer = 0;
        this.attackFrame = 0;
        this.attackFrameTimer = 0;

        // Floating damage text
        this.damageTexts = []; // {text, x, y, color, life}

        // Visual particle effects from CreateEffectPacket
        this.visualEffects = []; // {type, x, y, radius, duration, targetX, targetY, startTime}

        // Game data definitions (loaded from HTTP)
        this.tileData = {};
        this.enemyData = {};
        this.itemData = {};
        this.characterClasses = {};
        this.portalData = {};
        this.projectileGroups = {};
        this.expLevels = null;
    }

    getLocalPlayer() {
        return this.players.get(this.playerId);
    }

    // Full reset for death/disconnect/character switch
    fullReset() {
        this.playerId = null;
        this.playerName = '';
        this.classId = 0;
        this.players.clear();
        this.enemies.clear();
        this.bullets.clear();
        this.lootContainers.clear();
        this.portals.clear();
        this.mapTiles = null;
        this.mapWidth = 0;
        this.mapHeight = 0;
        this.mapId = 0;
        this.realmId = null;
        this.stats = null;
        this.health = 0;
        this.maxHealth = 0;
        this.mana = 0;
        this.maxMana = 0;
        this.experience = 0;
        this.inventory = [];
        this.effectIds = [];
        this.effectTimes = [];
        this.cameraX = 0;
        this.cameraY = 0;
        this.awaitingRealmTransition = false;
        this.minimapPlayers = [];
        this.chatMessages = [];
        this.isTrading = false;
        this.tradePartnerName = '';
        this.tradePartnerInv = null;
        this.myTradeSelected = null;
        this.tradeSelection = null;
        this.tradeConfirmed = false;
        this.damageTexts = [];
        this.visualEffects = [];
        // Clear internal caches
        this._firstInvLog = false;
        this._parsedExpMap = null;
        this._maxExpLevel = 1;
        this._maxExperience = 0;
    }

    // Clear state for realm transition (matches Java Realm.loadMap)
    prepareRealmTransition() {
        // Re-entry guard: if a transition is already in flight, don't reset
        // its start time. Without this, a stray re-trigger (e.g. holding F2
        // near a portal, or a bogus auto-portal proximity hit caused by a
        // mispredicted player position) would restart the timer and keep
        // the screen up indefinitely instead of letting it dismiss.
        if (this.transitionActive) return;
        this.bullets.clear();
        this.enemies.clear();
        this.lootContainers.clear();
        this.portals.clear();
        // Keep players (local player persists across realms)
        // Clear map - will be filled by incoming LoadMapPacket
        this.mapTiles = null;
        this.mapWidth = 0;
        this.mapHeight = 0;
        // Capture transition info for loading screen.
        // Snapshot the local player's SPD stat now — once the realm flips,
        // the player record is cleared and the loading-screen sprite would
        // otherwise fall back to a default and walk way too fast.
        this.transitionClassId = this.classId || 0;
        const localStats = (this.playerId != null) ? this.players.get(this.playerId)?.stats : null;
        this.transitionSpd = (localStats && typeof localStats.spd === 'number') ? localStats.spd : 30;
        this.transitionActive = true;
        this.transitionStartTime = Date.now();
        this.transitionZoneName = '';
        this.transitionDifficulty = 0;
        this.awaitingRealmTransition = true;
    }

    // Expire effects locally using effectTimes, matching server's removeExpiredEffects().
    // Must be called every frame so client and server agree on when effects end.
    removeExpiredEffects() {
        const now = Date.now();
        for (let i = 0; i < this.effectIds.length; i++) {
            if (this.effectIds[i] !== -1 && this.effectTimes[i] !== -1) {
                if (now > this.effectTimes[i]) {
                    this.effectIds[i] = -1;
                    this.effectTimes[i] = -1;
                }
            }
        }
    }

    // Check if a specific effect is currently active
    hasEffect(effectId) {
        return this.effectIds.some(id => id === effectId);
    }

    // Simulate one 64Hz tick of movement for an entity with the given (vx, vy)
    // unit vector. MUST produce identical results to the server's movePlayer()
    // / applyMovementTick(). Both: speed = tilesPerSec * 32 / 64; client and
    // server clamp |v| ≤ 1 then apply spd to each component (so a 45° diagonal
    // gets the natural √2/2 reduction from the unit vector itself — no separate
    // diagonal scaling like the dirFlags era needed).
    // snapshot (optional) — captured per pending input at send time so that
    // replay during reconciliation uses the same SPD/SPEEDY/SLOWED/PARALYZED
    // state the server processed the input with. Without this, a buff that
    // landed mid-burst causes the replay (using current effects) to compute
    // a different position than the server (which processed each input under
    // the effect state at that tick) — i.e. guaranteed rubberband on every
    // status change.
    simulateTick(entity, vx, vy, snapshot) {
        // PARALYZED: server returns early, zero movement, no collision checks.
        const paralyzed = snapshot ? snapshot.paralyzed : this.hasEffect(StatusEffect.PARALYZED);
        if (paralyzed) return;

        // Defensively clamp magnitude to 1 (matches server)
        const mag = Math.sqrt(vx * vx + vy * vy);
        if (mag < 0.001) return; // not moving
        if (mag > 1.0) { vx /= mag; vy /= mag; }

        let spdStat;
        if (snapshot) {
            spdStat = snapshot.spd;
        } else {
            const computed = this.getComputedStats();
            spdStat = computed ? computed.spd : 10;
        }
        let tilesPerSec = 4.0 + 5.6 * (spdStat / 75.0);
        const speedy = snapshot ? snapshot.speedy : this.hasEffect(StatusEffect.SPEEDY);
        const slowed = snapshot ? snapshot.slowed : this.hasEffect(StatusEffect.SLOWED);
        if (speedy) tilesPerSec *= 1.5;
        if (slowed) tilesPerSec *= 0.5;
        const spd = tilesPerSec * 32.0 / 64.0;

        let dx = vx * spd;
        let dy = vy * spd;

        // Update entity velocity so the renderer's animation picker (which
        // chooses walk_front/walk_back/walk_side from sign(dx)/sign(dy)) reacts
        // immediately rather than waiting for the next server LoadPacket.
        entity.dx = dx;
        entity.dy = dy;

        if (dx === 0 && dy === 0) return;

        const slow = this._isOnSlowTile(entity) ? 3.0 : 1.0;
        const effDx = dx / slow;
        const effDy = dy / slow;

        const origX = entity.pos.x;
        const origY = entity.pos.y;

        let xBlocked = this._checkCollision(entity, effDx, 0);
        let yBlocked = this._checkCollision(entity, 0, effDy);

        // Diagonal corner cutting prevention (matches server exactly)
        if (!xBlocked && !yBlocked && effDx !== 0 && effDy !== 0) {
            if (this._checkCollision(entity, effDx, effDy)) {
                if (Math.abs(effDx) >= Math.abs(effDy)) yBlocked = true;
                else xBlocked = true;
            }
        }

        if (!xBlocked) entity.pos.x = origX + effDx;
        if (!yBlocked) entity.pos.y = origY + effDy;
    }

    // Computed stats = base stats + equipment bonuses + enchantment bonuses.
    // Phase 1B: 5 equipment slots (weapon, armor, gauntlets, boots, ring).
    // Server is authoritative — UpdatePacket already contains the fully-
    // computed stats (base + equipment + enchantments + active buffs/auras)
    // via Player.getComputedStats() on the Java side. Re-summing equipment
    // here would double-count every equipped item: e.g. a +100 HP amulet
    // would push the local maxHealth from 820 to 920. Just return what the
    // server gave us.
    getComputedStats() {
        if (!this.stats) return null;
        return { ...this.stats };
    }

    // Get item definition with all sprite/stat info
    getItemDef(itemId) {
        return this.itemData[itemId] || null;
    }

    // Build tooltip text for an item
    getItemTooltip(item) {
        if (!item || item.itemId < 0) return null;
        const def = this.getItemDef(item.itemId) || {};
        const lines = [];
        lines.push(item.name || def.name || 'Unknown Item');
        if (item.description || def.description) lines.push(item.description || def.description);
        if (item.tier >= 0) lines.push(`Tier ${item.tier}`);
        if (item.damage && (item.damage.min > 0 || item.damage.max > 0)) {
            lines.push(`Damage: ${item.damage.min}-${item.damage.max}`);
        }
        const s = item.stats;
        if (s) {
            const statNames = ['HP','MP','DEF','STR','SPD','DEX','VIT','WIS'];
            const vals = [s.hp, s.mp, s.def, s.str, s.spd, s.dex, s.vit, s.wis];
            const bonuses = vals.map((v, i) => v !== 0 ? `${v > 0 ? '+' : ''}${v} ${statNames[i]}` : null).filter(Boolean);
            if (bonuses.length) lines.push(bonuses.join(', '));
        }
        // Forged enchantments — group by stat, sum deltas. Five +1 DEX
        // enchantments show as "+5 DEX" instead of five separate lines.
        if (item.enchantments && item.enchantments.length > 0) {
            const statLabel = ['VIT','WIS','HP','MP','STR','DEF','SPD','DEX'];
            lines.push(`Forged (${item.enchantments.length}/5):`);
            const totals = new Map();
            for (const e of item.enchantments) {
                totals.set(e.statId, (totals.get(e.statId) || 0) + (e.deltaValue || 1));
            }
            for (const [statId, sum] of totals) {
                lines.push(`  +${sum} ${statLabel[statId] || '?'}`);
            }
        }
        if (item.stackable && (item.stackCount || 1) > 1) {
            lines.push(`Stack: ×${item.stackCount}/${item.maxStack}`);
        }
        if (item.consumable) lines.push('Consumable');
        const cls = item.targetClass;
        if (cls >= 0 && cls < CLASS_NAMES.length) lines.push(`Class: ${CLASS_NAMES[cls]}`);
        return lines.join('\n');
    }

    /** Rich HTML tooltip used by the custom hover popup (see main.js
     *  showItemTooltip). Mirrors getItemTooltip's content but with semantic
     *  classes so the existing OryxSimplex / palette styles can theme it. */
    getItemTooltipHTML(item) {
        if (!item || item.itemId < 0) return null;
        const def = this.getItemDef(item.itemId) || {};
        const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => (
            {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        const parts = [];
        const name = item.name || def.name || 'Unknown Item';
        const rarityIdx = item.rarity == null ? 0 : item.rarity;
        const rarityName = RARITY_NAMES[rarityIdx] || 'Mundane';
        const rarityClass = `it-rarity-${rarityIdx}`;
        const tierClass = item.tier >= 0 ? `it-name-tier-${Math.min(item.tier, 5)}` : '';
        // Item name uses the rarity color so the player's eye lands on it first.
        parts.push(`<div class="it-name ${rarityClass} ${tierClass}">${esc(name)}</div>`);
        const subtitleBits = [];
        // Lead the subtitle with rarity — top-of-mind for the player.
        subtitleBits.push(`<span class="${rarityClass}">${rarityName}</span>`);
        if (item.tier >= 0) subtitleBits.push(`Tier ${item.tier}`);
        const cls = item.targetClass;
        if (cls >= 0 && cls < CLASS_NAMES.length) subtitleBits.push(esc(CLASS_NAMES[cls]));
        if (item.consumable) subtitleBits.push('Consumable');
        if (subtitleBits.length) {
            parts.push(`<div class="it-subtitle">${subtitleBits.join(' · ')}</div>`);
        }
        // Class-compatibility row — modular itemClass + weaponArchetype check
        // against the viewer's character class JSON. Suppressed if we don't
        // yet know the viewer's classId (login race) so we don't flash a
        // false negative.
        if (this.classId != null && this.classId >= 0) {
            // Pull itemClass / weaponArchetype from the instance first, then
            // from the catalog template — consumables and legacy items lack
            // these fields, in which case the helper short-circuits to true.
            const itemForCheck = {
                itemClass: (item.itemClass != null ? item.itemClass : (def.itemClass || 0)),
                archetypeId: (item.archetypeId != null ? item.archetypeId : (def.archetypeId || 0)),
            };
            const ic = itemForCheck.itemClass;
            if (ic === 0) {
                parts.push(`<div class="it-compat it-compat-any">Usable by: Any class</div>`);
            } else {
                const classDef = this.characterClasses ? this.characterClasses[this.classId] : null;
                const ok = isItemEquippableByClass(itemForCheck, classDef);
                const label = itemClassRequirementLabel(itemForCheck);
                const css = ok ? 'it-compat it-compat-ok' : 'it-compat it-compat-no';
                const prefix = ok ? 'Compatible — ' : 'Cannot equip — requires ';
                parts.push(`<div class="${css}">${prefix}${esc(label)}</div>`);
            }
        }
        const desc = item.description || def.description;
        if (desc) parts.push(`<div class="it-desc">${esc(desc)}</div>`);
        if (item.damage && (item.damage.min > 0 || item.damage.max > 0)) {
            // Surface the weapon's scaling stat next to the damage range so
            // a glance at the tooltip explains why a DEX dagger isn't
            // scaling off STR. Falls back through three levels:
            //   1. explicit per-instance scalingStat
            //   2. catalog template scalingStat
            //   3. derive from archetype (light = DEX, magic = WIS, heavy = STR)
            // Default = STR (legacy items pre-archetype rewrite).
            let ss = (item.scalingStat != null ? item.scalingStat
                    : (def.scalingStat != null ? def.scalingStat : null));
            if (ss == null) {
                const aid = item.archetypeId != null ? item.archetypeId
                          : (def.archetypeId != null ? def.archetypeId : 0);
                // Archetype IDs from weapon-archetypes.json:
                //   1-3   = Heavy (Sword/Axe/Hammer) -> STR (4)
                //   10-12 = Light (Dagger/Bow/Chakram) -> DEX (7)
                //   20-22 = Magic (Tome/Staff/Wand) -> WIS (1)
                if (aid >= 20 && aid <= 22)      ss = 1;
                else if (aid >= 10 && aid <= 12) ss = 7;
                else                              ss = 4;
            }
            const ssLabel = STAT_LABELS[ss] || '?';
            parts.push(`<div class="it-damage">Damage: <span class="it-damage-val">${item.damage.min}–${item.damage.max}</span>` +
                ` <span class="it-scaling-stat">(scales with ${ssLabel})</span></div>`);
        }
        const s = item.stats;
        if (s) {
            const statNames = ['HP','MP','DEF','STR','SPD','DEX','VIT','WIS'];
            const vals = [s.hp, s.mp, s.def, s.str, s.spd, s.dex, s.vit, s.wis];
            const cells = [];
            for (let i = 0; i < statNames.length; i++) {
                const v = vals[i];
                if (!v) continue;
                const sign = v > 0 ? '+' : '';
                const cls2 = v > 0 ? 'it-stat-pos' : 'it-stat-neg';
                cells.push(`<span class="it-stat"><span class="it-stat-label">${statNames[i]}</span><span class="${cls2}">${sign}${v}</span></span>`);
            }
            if (cells.length) parts.push(`<div class="it-stats">${cells.join('')}</div>`);
        }
        // Random attribute-modifier affixes ("of the Bear: +2 VIT"). Surface
        // them as a distinct line above the gem block so the player can see
        // both the rolled affix and the gem'd enhancements.
        if (item.attributeModifiers && item.attributeModifiers.length > 0) {
            const modLabels = item.attributeModifiers.map(m => {
                const sign = m.deltaValue > 0 ? '+' : '';
                const cls = m.deltaValue > 0 ? 'it-mod-pos' : 'it-mod-neg';
                const stat = STAT_LABELS[m.statId] || '?';
                return `<span class="${cls}">${sign}${m.deltaValue} ${esc(stat)}</span>`;
            }).join(' · ');
            parts.push(`<div class="it-modifiers"><span class="it-mod-header">Affix:</span> ${modLabels}</div>`);
        }
        // Gem template: items in the "gem" category describe their effect so
        // the player knows what they're forging into a piece before they spend
        // essence. Drawn even when the item itself can't be enchanted.
        if (def.category === 'gem' || item.category === 'gem') {
            const gType = item.gemstoneType ?? def.gemstoneType;
            if (gType && GEMSTONE_DESCRIPTIONS[gType]) {
                parts.push(`<div class="it-gem-effect"><span class="it-mod-header">Gem Effect:</span> ${esc(GEMSTONE_DESCRIPTIONS[gType])}</div>`);
            }
        }
        // Forged crystal enchantments: render each on its own line with a readable
        // effect description, capped by the item's rarity-derived slot count.
        // MUNDANE items have 0 crystal slots, so the empty-slot line is suppressed.
        const slotCap = (RARITY_CRYSTAL_SLOTS[rarityIdx] ?? 0);
        if (item.enchantments && item.enchantments.length > 0) {
            const lines = item.enchantments.map(e => {
                const text = describeEnchantment(e);
                return `<div class="it-ench-line"><span class="it-ench-dot" style="background:${enchColor(e)}"></span>${esc(text)}</div>`;
            }).join('');
            parts.push(
                `<div class="it-ench"><div class="it-ench-header">Crystals (${item.enchantments.length}/${slotCap})</div>` +
                `<div class="it-ench-list">${lines}</div></div>`);
        } else if (slotCap > 0 && item.targetSlot >= 0 && item.targetSlot <= 3) {
            parts.push(`<div class="it-ench it-ench-empty">Crystal slots: 0/${slotCap}</div>`);
        }
        // Gem socket — distinct, high-impact slot present only on EPIC/LEGENDARY
        // items per the new design. Drawn below the crystal block so the player
        // can read the item in tier order (rarity → stats → crystals → gem).
        if (RARITY_HAS_GEM[rarityIdx] && item.targetSlot >= 0 && item.targetSlot <= 3) {
            const gType = item.gemstoneType;
            if (gType && gType > 0) {
                const label = GEMSTONE_NAMES[gType] || `Gem ${gType}`;
                const desc = GEMSTONE_DESCRIPTIONS[gType];
                parts.push(`<div class="it-gem-socket"><span class="it-mod-header">Gem:</span> ${esc(label)}${desc ? ' — ' + esc(desc) : ''}</div>`);
            } else {
                parts.push(`<div class="it-gem-socket it-gem-empty">Gem socket: empty</div>`);
            }
        }
        if (item.stackable && (item.stackCount || 1) > 1) {
            parts.push(`<div class="it-stack">Stack ×${item.stackCount}<span class="it-stack-max">/${item.maxStack}</span></div>`);
        }
        return parts.join('');
    }

    handleLoadMap(packet) {
        const sameMap = this.mapTiles && this.realmId === packet.realmId && this.mapId === packet.mapId;
        this.realmId = packet.realmId;
        this.mapId = packet.mapId;
        this.mapWidth = packet.mapWidth;
        this.mapHeight = packet.mapHeight;

        if (!sameMap) {
            this.mapTiles = [];
            for (let r = 0; r < this.mapHeight; r++) {
                this.mapTiles[r] = [];
                for (let c = 0; c < this.mapWidth; c++) {
                    this.mapTiles[r][c] = { base: -1, collision: -1 };
                }
            }
        }

        let baseCount = 0, collCount = 0, outOfBounds = 0;
        for (const tile of packet.tiles) {
            // Server swaps x/y: new NetTile(id, layer, y, x) → xIndex=row, yIndex=col
            const r = tile.xIndex;
            const c = tile.yIndex;
            if (r >= 0 && r < this.mapHeight && c >= 0 && c < this.mapWidth) {
                if (tile.layer === 0) { this.mapTiles[r][c].base = tile.tileId; baseCount++; }
                else { this.mapTiles[r][c].collision = tile.tileId; collCount++; }
            } else { outOfBounds++; }
        }
        if (baseCount > 0 || collCount > 0 || outOfBounds > 0) {
            // Map load log removed for performance
        }
    }

    handleLoad(packet) {
        for (const p of packet.players) {
            if (p.id === this.playerId) {
                // Local player: update metadata only. Position is fully client-predicted.
                // Do NOT set targetX/targetY — it causes snapping on slow connections.
                const existing = this.players.get(p.id);
                if (existing) {
                    existing.classId = p.classId;
                    existing.name = p.name;
                    existing.chatRole = p.chatRole;
                    existing.size = p.size || 28;
                    existing.dyeId = p.dyeId || 0;
                    continue;
                }
            }
            // The server now sends the full player set every tick (so a
            // dropped packet self-heals next tick). When we already track
            // this player, refresh their authoritative fields in place so we
            // don't reset their animation/interpolation state every tick.
            const existing = this.players.get(p.id);
            if (existing) {
                existing.classId = p.classId;
                existing.name = p.name;
                existing.chatRole = p.chatRole;
                existing.size = p.size || existing.size || 28;
                existing.dyeId = p.dyeId || 0;
                // Position interpolation: only update target if the server's
                // position diverges from our last snapshot — otherwise we'd
                // re-snap every tick. Threshold is in *squared* pixels: 16px²
                // = 4px linear, well above the floating-point rounding noise
                // the server emits (each ObjectMovePacket has tiny per-tick
                // jitter from velocity×dt rounding). The old 0.5px² threshold
                // tripped on that noise and reset the smooth interpolation
                // on remote players every tick, producing visible micro-snap
                // stutter on every other character on screen.
                const dxErr = (p.pos.x - existing._snapX) * (p.pos.x - existing._snapX);
                const dyErr = (p.pos.y - existing._snapY) * (p.pos.y - existing._snapY);
                if (dxErr + dyErr > 16) {
                    existing._prevX = existing.targetX != null ? existing.targetX : existing._snapX;
                    existing._prevY = existing.targetY != null ? existing.targetY : existing._snapY;
                    existing.targetX = p.pos.x; existing.targetY = p.pos.y;
                    existing._snapX = p.pos.x; existing._snapY = p.pos.y;
                    existing._snapTime = performance.now();
                }
                existing.dx = p.dX; existing.dy = p.dY;
                existing._lastVelUpdate = performance.now();
                continue;
            }
            this.players.set(p.id, {
                ...p, dx: p.dX, dy: p.dY,
                targetX: p.pos.x, targetY: p.pos.y,
                _prevX: p.pos.x, _prevY: p.pos.y,
                _snapX: p.pos.x, _snapY: p.pos.y,
                _snapTime: performance.now(),
                _lastVelUpdate: performance.now(),
                animFrame: 0, animTimer: 0, facing: 'right'
            });
        }
        for (const e of packet.enemies) {
            // Preserve effectIds from PlayerStatePacket (LoadPacket overwrites otherwise)
            const existing = this.enemies.get(e.id);
            // Server health is authoritative — use it if provided, overriding predictions.
            // Only keep predicted health if server sent 0 (meaning it hasn't changed).
            const serverHealth = e.health;
            const useHealth = (serverHealth > 0) ? serverHealth : (existing?.health ?? serverHealth);
            // Server now re-broadcasts the full enemy set every tick. For
            // already-tracked enemies, refresh authoritative fields in place
            // WITHOUT touching existing.pos — the per-frame interpolator
            // (movement loop above) walks pos toward targetX/Y smoothly.
            // Object.assign would overwrite pos with the latest snapshot
            // every tick and the enemy would visibly teleport.
            if (existing) {
                existing.enemyId = e.enemyId;
                existing.weaponId = e.weaponId;
                existing.size = e.size || existing.size;
                existing.shortId = e.shortId;
                existing.difficulty = e.difficulty;
                existing.maxHealth = e.maxHealth;
                existing.dx = e.dX; existing.dy = e.dY;
                existing.health = useHealth;
                // Refresh velocity timestamp + record the authoritative
                // server position. The extrapolation cap in
                // updateInterpolation() uses _lastVelUpdate to detect a
                // stale entity and snaps pos back to _serverPosX/Y so an
                // enemy that drifted off-screen during the silent window
                // is yanked back to its last on-map position instead of
                // freezing in the void.
                existing._lastVelUpdate = performance.now();
                existing._serverPosX = e.pos.x;
                existing._serverPosY = e.pos.y;
                // Update interpolation target only when the server position
                // actually changed. Tiny floats (sub-pixel) are no-ops to
                // avoid resetting _snapTime on every tick which would also
                // visibly stutter motion.
                const dxErr = (e.pos.x - existing.targetX) * (e.pos.x - existing.targetX);
                const dyErr = (e.pos.y - existing.targetY) * (e.pos.y - existing.targetY);
                if (dxErr + dyErr > 0.25) {
                    existing.targetX = e.pos.x;
                    existing.targetY = e.pos.y;
                }
                continue;
            }
            this.enemies.set(e.id, {
                ...e, dx: e.dX, dy: e.dY,
                targetX: e.pos.x, targetY: e.pos.y,
                _prevX: e.pos.x, _prevY: e.pos.y,
                _snapX: e.pos.x, _snapY: e.pos.y,
                _snapTime: performance.now(),
                _lastVelUpdate: performance.now(),
                _serverPosX: e.pos.x, _serverPosY: e.pos.y,
                animFrame: 0, animTimer: 0,
                effectIds: [],
                health: useHealth,
            });
        }
        // Predicted bullets (negative IDs) are never bulk-deleted. They expire
        // naturally via range/lifetime. When the server sends the "real" version of
        // our own bullet, we skip it — the predicted copy is already rendering and
        // doing hit detection with zero latency. This eliminates visual gaps under
        // high latency where the old approach deleted all predictions on every
        // LoadPacket, even for shots the server hadn't confirmed yet.
        for (const b of packet.bullets) {
            // If we already track this exact bullet (by server ID), just refresh
            // authoritative fields without snapping position (deterministic physics).
            const existing = this.bullets.get(b.id);
            if (existing) {
                const dxErr = existing.pos.x - b.pos.x;
                const dyErr = existing.pos.y - b.pos.y;
                const errSq = dxErr * dxErr + dyErr * dyErr;
                if (errSq < 128 * 128) {
                    existing.range = b.range;
                    existing.damage = b.damage;
                    existing.flags = b.flags;
                    continue;
                }
            }

            // Skip server-sent copies of our OWN bullets — the predicted version
            // is already in flight with the correct trajectory.
            //
            // Originally gated on `b.flags.includes(PLAYER_PROJECTILE)`, but
            // a number of ability projectile groups (e.g. wizard's Penetrating
            // Blast Spell, group 15) ship with `flags: []` in the data —
            // PLAYER_PROJECTILE never gets set for those, so the dedup
            // skipped them entirely and BOTH the predicted bullet and the
            // server's authoritative copy rendered, producing the visible
            // duplicate ghosts at off-axis cast angles.
            //
            // Match by projectileId + position-proximity-to-a-predicted-bullet
            // instead. Position guard (≤96 px) keeps an enemy bullet that
            // happens to share a projectileId from being mistakenly deduped
            // against a far-away predicted player shot.
            const flaggedPlayer = b.flags && b.flags.includes(ProjectileFlag.PLAYER_PROJECTILE);
            let hasPrediction = false;
            for (const [pid, pb] of this.bullets) {
                if (pid >= 0 || !pb._predicted) continue;
                if (pb.projectileId !== b.projectileId) continue;
                const dx = pb.pos.x - b.pos.x;
                const dy = pb.pos.y - b.pos.y;
                const distSq = dx * dx + dy * dy;
                const angleDiff = Math.abs(pb.angle - b.angle);
                const angleNear = angleDiff < 0.12 || angleDiff > Math.PI * 2 - 0.12;
                if (flaggedPlayer) {
                    // Trust the flag — angle match alone is enough.
                    if (angleNear) { hasPrediction = true; break; }
                } else {
                    // Unflagged: require close position AND close angle.
                    if (distSq < 96 * 96 && angleNear) { hasPrediction = true; break; }
                }
            }
            if (hasPrediction) continue;

            const bullet = {
                ...b, dx: b.dX, dy: b.dY,
                targetX: b.pos.x, targetY: b.pos.y,
                _clientCreatedTime: Date.now()
            };
            // Fast-forward STRAIGHT bullets to approximate current server position.
            const oneWayMs = (this._lastPingMs || 0) / 2;
            const catchupSec = Math.min(oneWayMs / 1000, 0.25);
            const catchupScale = catchupSec * 64;
            const isOrb = b.flags && b.flags.includes(ProjectileFlag.ORBITAL);
            const isParametric = (b.amplitude || 0) !== 0 && (b.frequency || 0) !== 0;
            if (catchupScale > 0.5 && b.magnitude > 0 && !isOrb && !isParametric) {
                bullet.pos = { ...bullet.pos };
                bullet.pos.x += Math.sin(b.angle) * b.magnitude * catchupScale;
                bullet.pos.y += Math.cos(b.angle) * b.magnitude * catchupScale;
                bullet._traveled = b.magnitude * catchupScale;
                bullet._clientCreatedTime = Date.now() - oneWayMs;
            }
            this.bullets.set(b.id, bullet);
        }
        for (const c of packet.containers) {
            // Always replace - server sends updated container with new items
            this.lootContainers.set(c.lootContainerId, c);
        }
        for (const p of packet.portals) {
            this.portals.set(p.id, p);
        }
        if (packet.difficulty !== undefined) {
            this.difficulty = packet.difficulty;
        }
    }

    handleUnload(packet) {
        for (const id of packet.players) this.players.delete(id);
        for (const id of packet.bullets) this.bullets.delete(id);
        for (const id of packet.enemies) this.enemies.delete(id);
        for (const id of packet.containers) this.lootContainers.delete(id);
        for (const id of packet.portals) this.portals.delete(id);
    }

    // Server reconciliation with sequence-numbered inputs.
    // The server ack contains the last client input seq it processed + its authoritative position.
    // We discard all inputs up to that seq (exact match, no tick/frame conversion),
    // then replay remaining inputs from the server position using simulateTick().
    // Because both client and server run identical physics at exactly 64Hz,
    // the replay produces the same result as the client's prediction — zero error
    // unless there's a genuine collision mismatch.
    handlePosAck(data) {
        const local = this.getLocalPlayer();
        if (!local) return;

        if (!this._pendingInputs) this._pendingInputs = [];

        // 1. Discard all inputs the server has confirmed (seq <= ack.seq)
        while (this._pendingInputs.length > 0 && this._pendingInputs[0].seq <= data.seq) {
            this._pendingInputs.shift();
        }

        // 2. Save current client position
        const savedX = local.pos.x;
        const savedY = local.pos.y;

        // 3. Start from server's authoritative position
        local.pos.x = data.posX;
        local.pos.y = data.posY;

        // 4. Replay all unacknowledged inputs using the same simulateTick().
        //    Pass the per-input effect snapshot so SPD/SPEEDY/SLOWED match
        //    whatever the server saw at the tick it processed each input.
        for (const inp of this._pendingInputs) {
            this.simulateTick(local, inp.vx, inp.vy, inp);
        }

        // 5. Compare replayed position with where client currently is
        const replayX = local.pos.x;
        const replayY = local.pos.y;
        const errX = replayX - savedX;
        const errY = replayY - savedY;
        const err = Math.sqrt(errX * errX + errY * errY);

        // Debug: log significant corrections (remove after debugging)
        if (err > 2.0) {
            console.log(`[RECONCILE] err=${err.toFixed(2)}px pending=${this._pendingInputs.length} ackSeq=${data.seq} server=(${data.posX.toFixed(1)},${data.posY.toFixed(1)}) saved=(${savedX.toFixed(1)},${savedY.toFixed(1)}) replay=(${replayX.toFixed(1)},${replayY.toFixed(1)})`);
        }

        if (err > 64) {
            // Teleport / realm transition — hard snap, clear smoothing
            local.pos.x = replayX;
            local.pos.y = replayY;
            local._smoothX = 0;
            local._smoothY = 0;
        } else if (err > 2.0) {
            // Mismatch detected (wall collision, slow tile edge case).
            // Snap logical position to replay result immediately so collision
            // detection is accurate, then absorb the visual difference into a
            // smoothing offset that decays over time (updateInterpolation).
            //
            // SET, don't ACCUMULATE: the previous version did
            //     _smoothX += (saved - replay)
            // and then clamped at 6px. At 30+ acks/sec each contributing
            // ~0.5-2 px of divergence, the offset rode the 6px clamp
            // continuously and produced a constant sticky-jitter feel during
            // rapid input. Setting it directly to the current divergence
            // (still capped) lets the 50ms half-life decay actually win
            // between acks instead of fighting accumulating new additions.
            const dx = savedX - replayX;
            const dy = savedY - replayY;
            const dmag = Math.sqrt(dx * dx + dy * dy);
            const SMOOTH_CAP = 6;
            if (dmag > SMOOTH_CAP) {
                local._smoothX = dx * (SMOOTH_CAP / dmag);
                local._smoothY = dy * (SMOOTH_CAP / dmag);
            } else {
                local._smoothX = dx;
                local._smoothY = dy;
            }
            local.pos.x = replayX;
            local.pos.y = replayY;
        } else {
            // Under 2px: still adopt the REPLAY result, not the saved
            // prediction. Even tiny per-ack errors compound — using
            // savedX/savedY here meant the client clung to its own
            // slightly-divergent prediction every ack, drifting from
            // server pos by ~0.5-2 px per ack. Over a few minutes of play
            // the diff grew large enough that a subsequent reconciliation
            // crossed the 2 px threshold mid-game and snapped the player
            // visibly. Always trusting the replay keeps the client
            // anchored to the server's authoritative position; with
            // identical physics on both sides the replay essentially
            // equals saved anyway (within floating-point noise), so
            // there's no visible jerk under normal conditions.
            local.pos.x = replayX;
            local.pos.y = replayY;
        }
    }

    handleObjectMove(packet) {
        for (const mov of packet.movements) {
            const t = mov.entityType, id = mov.entityId;
            if (t === 0) {
                const p = this.players.get(id);
                if (p) {
                    if (id === this.playerId) {
                        // Local player only receives ObjectMovePacket on teleport
                        // (server skips local player for normal movement).
                        // Normal reconciliation handled by PlayerPosAckPacket.
                        if (this.awaitingRealmTransition) {
                            p.pos.x = mov.posX; p.pos.y = mov.posY;
                            p.targetX = mov.posX; p.targetY = mov.posY;
                            this.cameraX = mov.posX; this.cameraY = mov.posY;
                            this.awaitingRealmTransition = false;
                            // CRITICAL: clear the pending-input replay buffer
                            // AND the per-tick interp endpoints. _inputBuffer
                            // below was a stale field — the live buffer is
                            // _pendingInputs (drained by handlePosAck). With
                            // it never cleared on teleport, any PosAck that
                            // landed AFTER the local snap to the new realm
                            // position would (1) yank the player back to the
                            // server's PRE-teleport pos via line 959-960,
                            // (2) replay leftover seqs from before teleport,
                            // (3) produce err > 64 px and re-snap. That
                            // post-transition mid-snap window was the
                            // "occasional desync" the user was seeing
                            // resolve on realm change — each realm change
                            // would land the player at a fresh server pos
                            // so the stale-buffer drift was being masked
                            // ONLY because the very next ack snapped them
                            // to the right spot. Same fix on the teleport
                            // path below.
                            this._inputBuffer = [];
                            this._pendingInputs = [];
                            p._smoothX = 0; p._smoothY = 0;
                            p._interpFromX = mov.posX; p._interpFromY = mov.posY;
                            p._interpToX   = mov.posX; p._interpToY   = mov.posY;
                            p._renderX = mov.posX; p._renderY = mov.posY;
                        } else {
                            // Teleport (planewalker etc) — snap + clear input buffer
                            p.pos.x = mov.posX; p.pos.y = mov.posY;
                            p.targetX = mov.posX; p.targetY = mov.posY;
                            this._inputBuffer = [];
                            this._pendingInputs = [];
                            p._smoothX = 0; p._smoothY = 0;
                            p._interpFromX = mov.posX; p._interpFromY = mov.posY;
                            p._interpToX   = mov.posX; p._interpToY   = mov.posY;
                            p._renderX = mov.posX; p._renderY = mov.posY;
                        }
                    } else {
                        p.targetX = mov.posX; p.targetY = mov.posY;
                    }
                    if (id !== this.playerId) {
                        p.dx = mov.velX; p.dy = mov.velY;
                        p._lastVelUpdate = performance.now();
                        // Apply attack animation state from server
                        if (mov.attacking) {
                            p.attacking = true;
                            p.attackUntil = performance.now() + 350;
                        }
                    }
                }
            } else if (t === 1) {
                const e = this.enemies.get(id);
                if (e) {
                    e.targetX = mov.posX; e.targetY = mov.posY;
                    e.dx = mov.velX; e.dy = mov.velY;
                    // Refresh extrapolation timestamp + last known server
                    // position — see LoadPacket handler.
                    e._lastVelUpdate = performance.now();
                    e._serverPosX = mov.posX;
                    e._serverPosY = mov.posY;
                }
            } else if (t === 2) {
                const b = this.bullets.get(id);
                if (b) { b.targetX = mov.posX; b.targetY = mov.posY; b.dx = mov.velX; b.dy = mov.velY; }
            }
        }
    }

    handleUpdate(packet) {
        const isLocal = packet.playerId === this.playerId;
        if (isLocal) {
            this.stats = packet.stats;
            this.health = packet.health;
            this.maxHealth = packet.stats.hp;
            this.mana = packet.mana;
            this.maxMana = packet.stats.mp;
            this.experience = packet.experience;
            if (!this._firstInvLog) {
                this._firstInvLog = true;
                const ids = packet.inventory ? packet.inventory.map(i => i ? i.itemId : 'null') : [];
                console.log(`[INV] First UpdatePacket inventory: len=${packet.inventory?.length}, ids=[${ids.join(',')}]`);
            }
            this.inventory = packet.inventory;
            if (packet.hpPotions !== undefined) this.hpPotions = packet.hpPotions;
            if (packet.mpPotions !== undefined) this.mpPotions = packet.mpPotions;
            if (packet.dyeId !== undefined) this.dyeId = packet.dyeId;
            if (packet.availableSkillPoints !== undefined) {
                this.availableSkillPoints = packet.availableSkillPoints;
            }
            if (packet.investedSlot0 !== undefined) {
                // Bump a counter so the ability tooltip knows when to redraw
                // (it watches this value on every render frame).
                this._spStateVersion = (this._spStateVersion || 0) + 1;
                this.hotbarInvested = [
                    packet.investedSlot0 || 0,
                    packet.investedSlot1 || 0,
                    packet.investedSlot2 || 0,
                    packet.investedSlot3 || 0,
                ];
            }
            this.playerName = packet.playerName;
        }
        const player = this.players.get(packet.playerId);
        if (player) {
            player.name = packet.playerName;
            player.health = packet.health;
            player.maxHealth = packet.stats.hp;
            player.mana = packet.mana;
            player.maxMana = packet.stats.mp;
            player.stats = packet.stats;
            // Mirror experience onto the players-map entry so the
            // nearby-list hover tooltip can derive level via
            // game.getPlayerLevel(player.experience). Without this,
            // remote players showed 'Lv ?' even though the server
            // ships experience in every UpdatePacket.
            player.experience = packet.experience;
            // One-time diagnostic log per remote player so when a user
            // reports 'tooltip is all ? for that player', we can see
            // EXACTLY which fields the server is shipping. Cleared on
            // realm change. Comment out once cross-client sync is
            // verified stable.
            if (!player._loggedFirstUpdate) {
                player._loggedFirstUpdate = true;
                try {
                    const invIds = (packet.inventory || []).map(i => i ? i.itemId : null);
                    console.log('[UPDATE first-update]',
                        'id=', packet.playerId,
                        'name=', packet.playerName,
                        'classId=', player.classId,
                        'role=', player.chatRole,
                        'hp=', packet.health, '/', packet.stats?.hp,
                        'mp=', packet.mana,  '/', packet.stats?.mp,
                        'exp=', String(packet.experience),
                        'dye=', packet.dyeId,
                        'inv[0..3]=', invIds);
                } catch (e) { /* never block packet handling */ }
            }
            // Cosmetic dye: UpdatePacket carries dyeId so it propagates the
            // moment a dye is consumed (LoadPacket diff only re-sends new
            // players, so dye changes wouldn't otherwise reach the renderer
            // until the player un/re-loaded).
            if (packet.dyeId !== undefined) player.dyeId = packet.dyeId;
            // Equipment for remote players: server's stripped UpdatePacket
            // (UpdatePacket.fromPlayerWithoutInventory) now ships the 4
            // equipment slots so the hover tooltip / inspect panel can
            // render their gear. Backpack is still stripped to save
            // bandwidth — only slots 0..3 are populated here.
            if (packet.inventory && packet.inventory.length > 0) {
                player.inventory = packet.inventory;
            }
        }
        const enemy = this.enemies.get(packet.playerId);
        if (enemy) {
            enemy.health = packet.health;
        }
    }

    handlePlayerState(packet) {
        const isLocal = packet.playerId === this.playerId;
        if (isLocal) {
            this.health = packet.health;
            this.mana = packet.mana;
            this.effectIds = packet.effectIds;
            this.effectTimes = packet.effectTimes;
            // DEBUG: log when effects change
            const activeEffects = packet.effectIds.filter(id => id >= 0);
            if (activeEffects.length > 0) {
                console.log(`[EFFECT] Self effects received:`, activeEffects, `at`, performance.now().toFixed(0));
            }
        }
        const player = this.players.get(packet.playerId);
        if (player) {
            player.health = packet.health;
            player.mana = packet.mana;
            player.effectIds = packet.effectIds;
        }
        const enemy = this.enemies.get(packet.playerId);
        if (enemy) {
            enemy.health = packet.health;
            enemy.effectIds = packet.effectIds;
        }
    }

    handleText(packet) {
        this.chatMessages.push({ from: packet.from, to: packet.to, message: packet.message, time: Date.now() });
        if (this.chatMessages.length > 50) this.chatMessages.shift();
    }

    handleTextEffect(packet) {
        // Prefer the server-supplied impact point. For bullet-vs-enemy damage,
        // this is the bullet's center at the moment of collision — so the
        // number renders where the shot actually struck, even if the enemy
        // has moved by the time the packet arrives. Falls back to the
        // target entity's current position for legacy callers that send 0,0
        // (status feedback, heals, AoE pulses where target-tracking is fine).
        let x = packet.posX || 0;
        let y = packet.posY || 0;
        const hasImpactPos = (x !== 0 || y !== 0);
        const entityType = packet.entityType;
        const targetId = packet.targetEntityId;
        if (!hasImpactPos) {
            if (entityType === 0) {
                const p = this.players.get(targetId);
                if (p) { x = p.pos.x; y = p.pos.y; }
            } else if (entityType === 1) {
                const e = this.enemies.get(targetId);
                if (e) { x = e.pos.x; y = e.pos.y; }
            } else if (entityType === 2) {
                const b = this.bullets.get(targetId);
                if (b) { x = b.pos.x; y = b.pos.y; }
            }
        }
        // Color by text effect type: 0=damage(red), 1=heal(green), 2=armor_pierce(blue), 3=env(blue), 4=info(orange)
        const colors = [0xff4040, 0x40ff40, 0x4d8cff, 0x4080ff, 0xff8040];
        const color = colors[packet.textEffectId] || 0xffffff;

        const TEXT_LIFE = 58; // ~0.95s at 60fps — slowed ~15% from 50 for readability
        const STACK_OFFSET = 8.0; // world units per stacked text — tight but readable

        // Merge: if same damage text exists near this position and is very fresh,
        // combine into a single text showing total (e.g., 8 wizard shots → one big number)
        for (let i = this.damageTexts.length - 1; i >= 0; i--) {
            const dt = this.damageTexts[i];
            const dx = dt.x - x;
            const dy = dt.y - y;
            const near = Math.abs(dx) < 24 && Math.abs(dy) < 24;
            // Merge same-value damage texts that arrived within ~100ms (6 frames)
            if (near && dt.text === packet.text && dt.color === color && dt.life > TEXT_LIFE - 6) {
                // Bump the count and refresh lifetime
                dt._count = (dt._count || 1) + 1;
                dt.text = packet.text + ' x' + dt._count;
                dt.life = TEXT_LIFE;
                return; // don't add a new entry
            }
        }

        // Offset stacking: count active texts near this position to avoid overlap
        let stackCount = 0;
        for (const dt of this.damageTexts) {
            const dx = dt.x - x;
            if (Math.abs(dx) < 20 && dt.life > TEXT_LIFE * 0.4) stackCount++;
        }
        // Cap stack height to prevent huge towers
        const maxStack = 4;
        const offset = Math.min(stackCount, maxStack) * STACK_OFFSET;
        this.damageTexts.push({ text: packet.text, x, y: y - offset, color, life: TEXT_LIFE, _count: 1 });
    }

    addVisualEffect(effect) {
        this.visualEffects.push(effect);
    }

    // Client-side collision check — must match server's TileManager.collisionTile exactly.
    // Server checks: collision layer tiles in ±5 range, void tiles on base layer,
    // and map boundary limits.
    _checkCollision(entity, dx, dy) {
        if (!this.mapTiles || !this.tileData) return false;
        const ts = this.tileSize || 32;
        const size = entity.size || 28; // matches server PLAYER_SIZE = 28
        const futureX = entity.pos.x + dx;
        const futureY = entity.pos.y + dy;

        // Map boundary (matches server collidesXLimit / collidesYLimit)
        const mapW = this.mapWidth * ts, mapH = this.mapHeight * ts;
        if (futureX <= 0 || futureX + size >= mapW) return true;
        if (futureY <= 0 || futureY + size >= mapH) return true;

        // Collision tile check — 85% hitbox, ±5 tile radius.
        // MUST match server TileManager.collisionTile exactly (also 0.85f).
        const hitSize = Math.floor(size * 0.85);
        const cx = Math.floor(entity.pos.x / ts);
        const cy = Math.floor(entity.pos.y / ts);
        for (let ty = cy - 5; ty <= cy + 5; ty++) {
            for (let tx = cx - 5; tx <= cx + 5; tx++) {
                if (ty < 0 || ty >= this.mapHeight || tx < 0 || tx >= this.mapWidth) continue;
                const tile = this.mapTiles[ty]?.[tx];
                if (!tile || tile.collision <= 0) continue;
                const tileDef = this.tileData[tile.collision];
                if (!tileDef?.data?.hasCollision) continue;
                const tl = tx * ts, tt = ty * ts;
                // AABB: strict >= means touching edges don't collide (matches server Rectangle.intersect)
                if (futureX < tl + ts && futureX + hitSize > tl &&
                    futureY < tt + ts && futureY + hitSize > tt) return true;
            }
        }

        // Void tile check — base layer at center+offset
        // Matches server TileManager.isVoidTile: null tile = safe, tileId==0 = void
        const voidCheckX = Math.floor((entity.pos.x + size / 2 + dx) / ts);
        const voidCheckY = Math.floor((entity.pos.y + size / 2 + dy) / ts);
        if (voidCheckX >= 0 && voidCheckX < this.mapWidth && voidCheckY >= 0 && voidCheckY < this.mapHeight) {
            const baseTile = this.mapTiles[voidCheckY]?.[voidCheckX];
            if (baseTile && baseTile.base === 0) return true; // only void (0) blocks, null = safe
        }
        return false;
    }

    // Check if player is on a slow tile (matches server collidesSlowTile).
    // Simple center-cell lookup — must match the server exactly. Previously used
    // an AABB check with a 14x14 hitbox while the server used 28x28, which caused
    // disagreement near tile boundaries and player position snap/desync.
    _isOnSlowTile(entity) {
        if (!this.mapTiles || !this.tileData) return false;
        const ts = this.tileSize || 32;
        const size = entity.size || 28;
        const cx = Math.floor((entity.pos.x + size / 2) / ts);
        const cy = Math.floor((entity.pos.y + size / 2) / ts);
        if (cx < 0 || cx >= this.mapWidth || cy < 0 || cy >= this.mapHeight) return false;
        const tile = this.mapTiles[cy]?.[cx];
        if (!tile || tile.base <= 0) return false;
        const tileDef = this.tileData[tile.base];
        return !!(tileDef?.data?.slows);
    }

    updateVisualEffects() {
        const now = Date.now();
        for (let i = this.visualEffects.length - 1; i >= 0; i--) {
            if (now - this.visualEffects[i].startTime > this.visualEffects[i].duration) {
                this.visualEffects.splice(i, 1);
            }
        }
    }

    // Trading
    handleRequestTrade(packet) {
        this.chatMessages.push({
            from: 'SYSTEM', to: '', time: Date.now(),
            message: `${packet.requestingPlayerName} has proposed a trade. Type /accept to initiate.`
        });
    }

    handleAcceptTrade(packet) {
        if (packet.accepted) {
            this.isTrading = true;
            const p0 = packet.player0;
            const p1 = packet.player1;
            if (p0 && p1) {
                const iAmPlayer0 = (p0.id === this.playerId);
                this.tradePartnerName = iAmPlayer0 ? p1.name : p0.name;
                // Store partner's full inventory for display
                this.tradePartnerInv = iAmPlayer0 ? packet.player1Inv : packet.player0Inv;
            }
            // Initialize our selection as all false (nothing selected)
            this.myTradeSelected = new Array(8).fill(false); // slots 4-11
            this.tradeConfirmed = false;
        } else {
            this.isTrading = false;
            this.tradePartnerName = '';
            this.tradePartnerInv = null;
            this.tradeSelection = null;
            this.tradeConfirmed = false;
            this.myTradeSelected = null;
        }
    }

    handleUpdateTrade(packet) {
        this.tradeSelection = packet.selections;
    }

    handleGlobalPlayerPosition(packet) {
        this.minimapPlayers = packet.players || [];
    }

    handleUpdateTradeSelection(packet) {
        if (!this.tradeSelection) return;
        const sel = packet.selection;
        // Update the matching player's selection
        if (this.tradeSelection.player0Selection &&
            sel.playerId === this.tradeSelection.player0Selection.playerId) {
            this.tradeSelection.player0Selection = sel;
        } else if (this.tradeSelection.player1Selection) {
            this.tradeSelection.player1Selection = sel;
        }
    }

    getMyTradeSelection() {
        if (!this.tradeSelection) return null;
        if (this.tradeSelection.player0Selection?.playerId === this.playerId)
            return this.tradeSelection.player0Selection;
        return this.tradeSelection.player1Selection;
    }

    getPartnerTradeSelection() {
        if (!this.tradeSelection) return null;
        if (this.tradeSelection.player0Selection?.playerId === this.playerId)
            return this.tradeSelection.player1Selection;
        return this.tradeSelection.player0Selection;
    }

    updateInterpolation(dt) {
        const SNAP_DISTANCE = 96;
        const ENEMY_INTERP_DURATION = 62; // ms — snapshot interpolation window

        for (const [id, p] of this.players) {
            if (id === this.playerId) {
                // LOCAL PLAYER: movement is now handled by the fixed 64Hz simulation
                // in processInput() via simulateTick(). Nothing to do here except
                // decay the visual smoothing offset.
                const dtMs = dt * 1000;
                if (p._smoothX || p._smoothY) {
                    // 50ms half-life: corrections are 87.5% gone within 150ms.
                    // Fast enough for bullet hell, smooth enough to not jerk.
                    const decay = Math.pow(0.5, dtMs / 50.0);
                    p._smoothX = (p._smoothX || 0) * decay;
                    p._smoothY = (p._smoothY || 0) * decay;
                    if (Math.abs(p._smoothX) < 0.1) p._smoothX = 0;
                    if (Math.abs(p._smoothY) < 0.1) p._smoothY = 0;
                }
            } else {
                // OTHER PLAYERS: extrapolate forward using last-known velocity,
                // then lerp toward the latest server target as a correction.
                //
                // The server's dead-reckoning skips ObjectMovePackets for any
                // entity whose actual position+velocity matches what the
                // client would predict. Without client-side velocity
                // extrapolation, the client lerps to the last received
                // target and then FREEZES until the staleness cap (~750ms)
                // forces a server resend — visible as 50ms move / 700ms
                // pause stutter on every walking bot.
                //
                // dx/dy is in px/tick at 64Hz, so per-second = dx * 64.
                // Same extrapolation cap as the enemy block below — stop
                // sliding peers along their last velocity once the server
                // has gone silent for >1200ms.
                if (p.dx !== 0 || p.dy !== 0) {
                    if (p._lastVelUpdate != null && (performance.now() - p._lastVelUpdate) > 1200) {
                        p.dx = 0; p.dy = 0;
                    } else {
                        const tickStep = dt * 64;
                        p.pos.x += p.dx * tickStep;
                        p.pos.y += p.dy * tickStep;
                        p.targetX += p.dx * tickStep;
                        p.targetY += p.dy * tickStep;
                    }
                }
                const odx = p.targetX - p.pos.x, ody = p.targetY - p.pos.y;
                const odist = Math.sqrt(odx * odx + ody * ody);
                if (odist > SNAP_DISTANCE) {
                    p.pos.x = p.targetX; p.pos.y = p.targetY;
                } else if (odist > 0.3) {
                    const speed = odist / 0.05;
                    const step = speed * dt;
                    if (step >= odist) {
                        p.pos.x = p.targetX; p.pos.y = p.targetY;
                    } else {
                        const ratio = step / odist;
                        p.pos.x += odx * ratio;
                        p.pos.y += ody * ratio;
                    }
                }
            }

            if (Math.abs(p.dx) > 0.1) p.facing = p.dx > 0 ? 'right' : 'left';
            // Walk cycle is driven by pixels traveled, NOT elapsed time.
            // Each tile is 32px (server BASE_TILE_SIZE), so we swap legs
            // every PX_PER_FRAME pixels of motion. At 48 px (1.5 tiles) a
            // full 2-frame cycle covers 3 tiles per stride — the previous
            // 24 px setting played the gait roughly 2x faster than the
            // character's actual locomotion at all speeds.
            // p.dx / p.dy are px-per-tick (64Hz), so per-second px = dx*64.
            const PX_PER_FRAME = 48;
            const pace = Math.sqrt(p.dx * p.dx + p.dy * p.dy);
            if (pace > 0.1) {
                p.animDistance = (p.animDistance || 0) + pace * 64 * dt;
                if (p.animDistance > PX_PER_FRAME) {
                    p.animDistance -= PX_PER_FRAME;
                    p.animFrame = ((p.animFrame || 0) + 1) % 2;
                }
            } else {
                // Reset accumulator when stationary so the first step after
                // standing still doesn't fire instantly from leftover travel.
                p.animDistance = 0;
            }
        }

        // Enemies: extrapolate by velocity, then lerp to correct.
        // Same rationale as the other-players block above: server-side
        // dead-reckoning sends ObjectMovePackets only when an entity's
        // actual position diverges from the velocity-based prediction.
        // The client must continue advancing the entity along its last-
        // known velocity, otherwise enemies stutter between sparse
        // server updates.
        //
        // VIEWPORT GATE: the server only sends ObjectMovePackets for
        // entities within ~10 tiles of any player. The instant an enemy
        // crosses outside the local player's viewport, server updates
        // dry up and any further extrapolation is pure client fiction —
        // the player would see the enemy drift off-screen for up to
        // 1.2s before the staleness cap kicked in. Freeze velocity the
        // moment the enemy leaves the visible area.
        //
        // STALENESS CAP (1200ms): backstop for the rare case where the
        // server stops sending updates while the enemy is still inside
        // viewport (e.g. realm transition, packet loss). Snap back to
        // last server position so the entity doesn't drift into the void.
        const EXTRAP_CAP_MS = 1200;
        // Match server's viewport radius (10 tiles * 32px). Add a small
        // margin so an enemy hugging the edge doesn't snap-stop on every
        // jitter — only freeze once it's clearly outside.
        const VIEWPORT_PX = 10 * 32;
        const VIEWPORT_FREEZE_PX = VIEWPORT_PX + 16; // 1/2 tile margin
        const localPlayer = this.getLocalPlayer();
        const nowMs = performance.now();
        for (const [id, e] of this.enemies) {
            if (e.dx !== 0 || e.dy !== 0) {
                let outsideViewport = false;
                if (localPlayer) {
                    const ex = e.pos.x + (e.size || 32) * 0.5;
                    const ey = e.pos.y + (e.size || 32) * 0.5;
                    const px = localPlayer.pos.x + (localPlayer.size || 32) * 0.5;
                    const py = localPlayer.pos.y + (localPlayer.size || 32) * 0.5;
                    const ddx = ex - px, ddy = ey - py;
                    if (ddx * ddx + ddy * ddy > VIEWPORT_FREEZE_PX * VIEWPORT_FREEZE_PX) {
                        outsideViewport = true;
                    }
                }
                if (outsideViewport) {
                    // Server has stopped updating this enemy because it
                    // left the viewport. Stop pretending we know where
                    // it's going — park it at its last reported position.
                    e.dx = 0; e.dy = 0;
                    if (e._serverPosX != null) {
                        e.pos.x = e._serverPosX;
                        e.pos.y = e._serverPosY;
                        e.targetX = e._serverPosX;
                        e.targetY = e._serverPosY;
                    }
                } else if (e._lastVelUpdate != null && (nowMs - e._lastVelUpdate) > EXTRAP_CAP_MS) {
                    // Cap fired — snap back to the last server-known position
                    // so an enemy that drifted off-map during the silent
                    // window doesn't get permanently stranded in the void.
                    e.dx = 0; e.dy = 0;
                    if (e._serverPosX != null) {
                        e.pos.x = e._serverPosX;
                        e.pos.y = e._serverPosY;
                        e.targetX = e._serverPosX;
                        e.targetY = e._serverPosY;
                    }
                } else {
                    const tickStep = dt * 64;
                    e.pos.x += e.dx * tickStep;
                    e.pos.y += e.dy * tickStep;
                    e.targetX += e.dx * tickStep;
                    e.targetY += e.dy * tickStep;
                }
            }
            const dx = e.targetX - e.pos.x, dy = e.targetY - e.pos.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > SNAP_DISTANCE) {
                e.pos.x = e.targetX; e.pos.y = e.targetY;
            } else if (dist > 0.3) {
                // Constant-speed correction: cover residual drift in ~50ms.
                const speed = dist / 0.05;
                const step = speed * dt;
                if (step >= dist) {
                    e.pos.x = e.targetX; e.pos.y = e.targetY;
                } else {
                    const ratio = step / dist;
                    e.pos.x += dx * ratio;
                    e.pos.y += dy * ratio;
                }
            }
        }

        // Bullets: fully client-predicted (server doesn't send ObjectMovePacket for bullets).
        // Server applies velocity once per tick at 64 ticks/sec.
        // Scale by dt * 64 to be frame-rate independent.
        const now = Date.now();
        const bulletScale = dt * 64; // 1.0 at 64fps, 1.067 at 60fps, 0.444 at 144fps
        // Viewport threshold: only run local terrain/range/lifetime deletion on
        // bullets within this distance from the player. Off-screen bullets are left
        // to the server (UnloadPacket) to avoid desync — if the client independently
        // deletes a bullet the server still has, the delta LoadPacket won't re-send
        // it, making the bullet permanently invisible.
        const localP = this.getLocalPlayer();
        const vpThresholdSq = 350 * 350; // ~11 tiles — covers all visible screen area
        for (const [id, b] of this.bullets) {
            // Consumed (non-pierce hit) bullets must NOT keep flying — without
            // this, the bullet's motion update below carries it through the
            // enemy each frame and the renderer happily draws the trajectory,
            // so it looks like the projectile pierced. Damage was already
            // gated by _consumed (line ~1560) — this is the matching visual
            // gate. Bullet stays frozen at the snapped impact point until the
            // server's UnloadPacket arrives, with a 50ms local fallback so it
            // doesn't linger if the server is slow.
            if (b._consumed) {
                if (!b._consumedAt) b._consumedAt = now;
                if (now - b._consumedAt > 50) this.bullets.delete(id);
                continue;
            }

            const amp = b.amplitude || 0;
            const freq = b.frequency || 0;

            const isOrbital = b.flags && b.flags.includes(ProjectileFlag.ORBITAL);

            if (isOrbital) {
                // Orbital projectile — use server-serialized center/radius/phase
                if (b._orbitPhase === undefined) {
                    b._orbitPhase = b.orbitPhase || b.angle;
                    b._orbitRadius = b.orbitRadius || amp || 64;
                    b._orbitCenterX = b.orbitCenterX || (b.pos.x - b._orbitRadius * Math.cos(b._orbitPhase));
                    b._orbitCenterY = b.orbitCenterY || (b.pos.y - b._orbitRadius * Math.sin(b._orbitPhase));
                }
                b._orbitPhase += (freq * bulletScale) * Math.PI / 180;
                b.pos.x = b._orbitCenterX + b._orbitRadius * Math.cos(b._orbitPhase);
                b.pos.y = b._orbitCenterY + b._orbitRadius * Math.sin(b._orbitPhase);
                b._traveled = (b._traveled || 0) + b._orbitRadius * Math.abs((freq * bulletScale) * Math.PI / 180);
            } else if (amp !== 0 && freq !== 0) {
                // Parametric (wavy) projectile
                if (b._timeStep === undefined) b._timeStep = Number(b.timeStep) || 0;
                const prevOffset = amp * Math.sin(b._timeStep * Math.PI / 180);
                b._timeStep = (b._timeStep + freq * bulletScale) % 360;
                const currOffset = amp * Math.sin(b._timeStep * Math.PI / 180);
                const perpDelta = currOffset - prevOffset;

                const forwardX = Math.sin(b.angle) * b.magnitude * bulletScale;
                const forwardY = Math.cos(b.angle) * b.magnitude * bulletScale;
                const perpX = Math.cos(b.angle);
                const perpY = -Math.sin(b.angle);

                const inv = b.invert ? -1 : 1;
                b.pos.x += forwardX + perpX * perpDelta * inv;
                b.pos.y += forwardY + perpY * perpDelta * inv;
                b._traveled = (b._traveled || 0) + b.magnitude * bulletScale;
            } else {
                // Straight-line projectile
                const vx = Math.sin(b.angle) * b.magnitude * bulletScale;
                const vy = Math.cos(b.angle) * b.magnitude * bulletScale;
                b.pos.x += vx;
                b.pos.y += vy;
                b._traveled = (b._traveled || 0) + Math.sqrt(vx * vx + vy * vy);
            }

            // Range and lifetime expiry MUST run regardless of viewport
            // distance — otherwise a bullet whose range exceeds the local
            // viewport-cull threshold (350px / ~11 tiles) never gets the
            // chance to expire client-side once it drifts past that boundary,
            // since the gate below short-circuits the check. Range/lifetime
            // are server-authored and baked into the bullet at spawn, so
            // client expiry fires on exactly the same tick the server
            // expires it — no risk of leaving an invisible server-tracked
            // ghost. Most visible symptom of the old gate was staff/staff-
            // adjacent shots flying past the screen edge on horizontal aims
            // (16:9 screens are wider than the 11-tile cull circle, so a
            // bullet exiting that circle is still inside the visible rect
            // and renders as a drifting "off-screen" projectile).
            const bCenterX = b.pos.x + (b.size || 4) / 2;
            const bCenterY = b.pos.y + (b.size || 4) / 2;
            const lifetime = now - (b._clientCreatedTime || Number(b.createdTime));
            if (b._traveled > b.range || lifetime > 10000) {
                this.bullets.delete(id);
                continue;
            }

            // Terrain-collision deletion stays gated to nearPlayer — the
            // client only has tile data inside the loaded viewport, so a
            // collision check on a far bullet would always pass through
            // (falsely keeping it alive). Server still resolves terrain
            // hits authoritatively for distant bullets and Unloads them.
            let nearPlayer = true;
            if (localP && localP.pos) {
                const pdx = bCenterX - localP.pos.x;
                const pdy = bCenterY - localP.pos.y;
                nearPlayer = (pdx * pdx + pdy * pdy) <= vpThresholdSq;
            }
            if (nearPlayer) {
                // Collision tile check — destroy bullet if center enters a collision tile
                // (matches server proccessTerrainHit: tileBounds.inside(bulletCenter))
                const passThrough = b.flags && b.flags.includes(ProjectileFlag.PASS_THROUGH_TERRAIN);
                if (!passThrough) {
                    const bts = this.tileSize || 32;
                    const btx = Math.floor(bCenterX / bts);
                    const bty = Math.floor(bCenterY / bts);
                    if (this.mapTiles && btx >= 0 && btx < this.mapWidth && bty >= 0 && bty < this.mapHeight) {
                        const bTile = this.mapTiles[bty]?.[btx];
                        if (bTile && bTile.collision > 0) {
                            const bTileDef = this.tileData[bTile.collision];
                            if (bTileDef?.data?.hasCollision) {
                                this.bullets.delete(id);
                                continue;
                            }
                        }
                    }
                }
            }

            // Client-side predicted bullet-enemy hit detection (player bullets only).
            // Predicts ONLY: bullet despawn at impact and a local HP-bar tick so
            // the bar reacts on the same frame the visual hits. Damage NUMBERS
            // come from the server's TextEffectPacket exclusively — predicting
            // them client-side produced wrong values (CURSED/VULNERABLE/
            // DAMAGING/WEAKEN/ARMOR_BREAK/DEF mitigation are all server-only)
            // and a stale-then-replace double-text on every shot. The native
            // client doesn't predict damage and feels fine; we follow suit.
            //
            // Circle-vs-circle hit test. radius = size * BULLET_HIT_RADIUS_FACTOR.
            // Centers come from (pos + size/2). MUST match the server's circleHit()
            // in RealmManagerServer.java exactly.
            const isPlayerBullet = b._predicted || (b.flags && b.flags.includes(ProjectileFlag.PLAYER_PROJECTILE));
            if (!isPlayerBullet) continue;
            // Once a non-pierce bullet has predicted a hit, stop running new
            // hit checks against it — but DON'T remove it from the bullets
            // map. The renderer needs to keep drawing it until the natural
            // range/lifetime expiration so the player sees their projectile
            // even when enemies are crowded right on top of them. (Previous
            // code deleted on first hit, which at high enemy density meant
            // the bullet hit + got removed in the same frame it was spawned,
            // before the renderer ran — invisible shots.)
            if (b._consumed) continue;
            // Pierce flag: bullet hits every enemy on its path. Mirrors the
            // server's PASS_THROUGH_ENEMIES handling — _hitEnemyIds tracks
            // which enemies this bullet has already damaged so a single bullet
            // never double-hits a target while passing through.
            const piercesEnemies = b.flags && b.flags.includes(ProjectileFlag.PASS_THROUGH_ENEMIES);
            const bSize = b.size || 4;
            const br = bSize * BULLET_HIT_RADIUS_FACTOR;
            const bcx = b.pos.x + bSize * 0.5;
            const bcy = b.pos.y + bSize * 0.5;
            for (const [eid, enemy] of this.enemies) {
                if (!enemy.pos) continue;
                if (piercesEnemies && b._hitEnemyIds && b._hitEnemyIds.has(eid)) continue;
                const eSize = enemy.size || 32;
                const er = eSize * BULLET_HIT_RADIUS_FACTOR;
                const ecx = enemy.pos.x + eSize * 0.5;
                const ecy = enemy.pos.y + eSize * 0.5;
                const edx = bcx - ecx;
                const edy = bcy - ecy;
                const rsum = br + er;
                // Quick AABB cull on bounding square (cheaper than the squared compare)
                if (edx > rsum || edx < -rsum || edy > rsum || edy < -rsum) continue;
                if ((edx * edx + edy * edy) < (rsum * rsum)) {
                    // Predict HP-bar tick only — the bar visibly reacts on the
                    // same frame the bullet impacts. The number itself is
                    // server-authoritative (TextEffectPacket). Using b.damage
                    // directly as the bar nudge is approximate but invisible
                    // beyond the bar; the server's enemy.health in the next
                    // LoadPacket overwrites this within ~125ms.
                    if (b.damage > 0 && enemy.maxHealth > 0) {
                        enemy.health = Math.max(0, enemy.health - b.damage);
                    }
                    if (piercesEnemies) {
                        if (!b._hitEnemyIds) b._hitEnemyIds = new Set();
                        b._hitEnemyIds.add(eid);
                        // keep flying — don't break, the bullet may overlap
                        // multiple enemies in this same tick
                    } else {
                        // Mark consumed at the bullet's CURRENT position — don't
                        // snap to enemy center (the snap produced a 1-frame
                        // "projectile teleports onto enemy" visual). The render
                        // loop skips _consumed bullets, so the sprite vanishes
                        // at the impact point on the next frame.
                        b._consumed = true;
                        break;
                    }
                }
            }
        }

        // Update damage texts — float upward in screen space and fade out
        for (let i = this.damageTexts.length - 1; i >= 0; i--) {
            if (this.damageTexts[i].screenOffY === undefined) this.damageTexts[i].screenOffY = 0;
            this.damageTexts[i].screenOffY -= 0.87; // float up in screen space — slowed ~15% from 1.0 for readability
            this.damageTexts[i].life--;
            if (this.damageTexts[i].life <= 0) this.damageTexts.splice(i, 1);
        }

        // Expire finished visual effects
        this.updateVisualEffects();

        const local = this.getLocalPlayer();
        if (local) {
            const visualX = (local._renderX !== undefined ? local._renderX : local.pos.x) + (local._smoothX || 0);
            const visualY = (local._renderY !== undefined ? local._renderY : local.pos.y) + (local._smoothY || 0);
            // Frame-rate independent exponential smoothing:
            // factor = 1 - e^(-dt / halflife). With halflife ~0.03s the camera
            // covers ~97% of the gap within 150ms regardless of frame rate.
            const camSmooth = 1 - Math.exp(-dt / 0.03);
            this.cameraX += (visualX - this.cameraX) * camSmooth;
            this.cameraY += (visualY - this.cameraY) * camSmooth;
        }
    }

    // Loot container interaction range: player.getSize() * 0.75 (50% larger than original size/2)
    getNearbyLootContainer() {
        const local = this.getLocalPlayer();
        if (!local) return null;
        const maxDist = (local.size || 32) * 0.75;
        let closest = null, closestDist = Infinity;
        for (const [id, loot] of this.lootContainers) {
            const dx = loot.pos.x - local.pos.x, dy = loot.pos.y - local.pos.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < closestDist && dist < maxDist) { closestDist = dist; closest = loot; }
        }
        return closest;
    }

    // Look up a player's chatRole by their display name
    getPlayerRoleByName(name) {
        if (!name) return null;
        for (const [id, p] of this.players) {
            if (p.name === name) return p.chatRole || null;
        }
        return null;
    }

    // Get nearby players (excluding self) for the players list
    getNearbyPlayers(max = 16) {
        const result = [];
        for (const [id, p] of this.players) {
            if (id === this.playerId) continue;
            result.push(p);
            if (result.length >= max) break;
        }
        return result;
    }

    // Parse exp level ranges into {level: {min, max}} on first call
    _getParsedExpMap() {
        if (this._parsedExpMap) return this._parsedExpMap;
        if (!this.expLevels || !this.expLevels.levelExperienceMap) return null;
        this._parsedExpMap = {};
        this._maxExpLevel = 1;
        this._maxExperience = 0;
        for (const [lvl, range] of Object.entries(this.expLevels.levelExperienceMap)) {
            const [min, max] = range.split('-').map(Number);
            const l = parseInt(lvl);
            this._parsedExpMap[l] = { min, max };
            if (l > this._maxExpLevel) this._maxExpLevel = l;
            if (max > this._maxExperience) this._maxExperience = max;
        }
        return this._parsedExpMap;
    }

    // Matches Java ExperienceModel.getLevel(). Defaults to local player's
    // experience but can resolve any player by passing their exp value
    // (used by the nearby-players hover tooltip).
    getPlayerLevel(expOverride) {
        const map = this._getParsedExpMap();
        if (!map) return 1;
        const exp = Number(expOverride != null ? expOverride : this.experience);
        if (exp > this._maxExperience) return this._maxExpLevel + 1; // Level 20 (fame mode)
        let level = 1;
        for (const [lvl, range] of Object.entries(map)) {
            if (range.min <= exp && range.max >= exp) {
                level = parseInt(lvl);
            }
        }
        return level;
    }

    // Matches Java ExperienceModel.getBaseFame()
    getBaseFame() {
        const exp = Number(this.experience);
        if (exp > this._maxExperience) {
            return Math.floor((exp - this._maxExperience) / 2500);
        }
        return 0;
    }

    // Get XP bar display info matching Java FillBars
    getExpDisplayInfo() {
        const map = this._getParsedExpMap();
        if (!map) return { text: 'Lv 1', pct: 0, isFame: false };
        const exp = Number(this.experience);
        const level = this.getPlayerLevel();
        const fame = this.getBaseFame();

        if (fame > 0) {
            // Max level reached (Lv 20) — show fame with gold bar
            return { text: `Lv 20  Fame: ${fame}`, pct: 100, isFame: true };
        }

        // Show XP progress within current level as difference from level floor
        const range = map[level];
        if (!range) return { text: `Lv ${level}`, pct: 0, isFame: false };
        const xpIntoLevel = exp - range.min;
        const xpForLevel = range.max - range.min;
        const pct = Math.min(100, (xpIntoLevel / xpForLevel) * 100);
        return { text: `Lv ${level}  ${xpIntoLevel} / ${xpForLevel}`, pct, isFame: false };
    }

    // Get max stats for the current class
    getMaxStats() {
        const classDef = this.characterClasses[this.classId];
        return classDef ? classDef.maxStats : null;
    }
}
