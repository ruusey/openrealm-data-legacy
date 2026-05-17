// PixiJS-based game renderer

import { CLASS_NAMES, StatusEffect, ProjectileFlag } from './game.js';

const BASE_SPRITE_SIZE = 8;  // Sprite sheet cell size (pixels in sheet)
const PLAYER_SIZE = 28;      // World collision size for players
const PLAYER_RENDER_SIZE = 32; // Visual render size for players
// Detect mobile mode: true phones/tablets, not 2-in-1 laptops with touchscreens.
// A manual override is stored in localStorage ('forceDesktop' / 'forceMobile').
function detectMobile() {
    const override = localStorage.getItem('openrealm_viewmode');
    if (override === 'mobile') return true;
    if (override === 'desktop') return false;
    // Only treat as mobile if the screen is actually small AND touch-capable.
    // 2-in-1 laptops have touch but large viewports (1920px+), so screen size is the key signal.
    const smallScreen = window.innerWidth < 900 && window.innerHeight < 600;
    const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    return smallScreen || mobileUA;
}
const IS_MOBILE = detectMobile();
const SCALE = IS_MOBILE ? 0.75 : 2;
const VIEWPORT_TILES = IS_MOBILE ? 16 : 24;
const OUTLINE_OFFSETS = [[1,0],[-1,0],[0,1],[0,-1]];
const OUTLINE_TINT = 0x000000;
const OUTLINE_ALPHA = 0.85;

/**
 * Add a black pixel outline around a sprite by rendering 4 tinted copies
 * at 1px cardinal offsets behind it. All copies share the same texture
 * (no GPU upload), and PixiJS batches them in the same draw call.
 */
function addSpriteWithOutline(container, tex, x, y, w, h, opts) {
    for (const [ox, oy] of OUTLINE_OFFSETS) {
        const ol = new PIXI.Sprite(tex);
        ol.x = x + ox; ol.y = y + oy;
        ol.width = w; ol.height = h;
        ol.tint = OUTLINE_TINT;
        ol.alpha = OUTLINE_ALPHA;
        if (opts?.anchor) ol.anchor.copyFrom(opts.anchor);
        if (opts?.flipX) { ol.anchor.set(1, ol.anchor.y); ol.scale.x = -Math.abs(ol.scale.x); }
        if (opts?.rotation != null) ol.rotation = opts.rotation;
        if (opts?.mask) ol.mask = opts.mask; // Share mask for wading clip
        container.addChild(ol);
    }
}

// Parse template angle expressions like "{{PI/4}}", "{{1.5PI/6}}"
function parseAngleTemplate(str) {
    if (str == null || str === '') return 0;
    if (typeof str === 'number') return str;
    const match = String(str).match(/\{\{(.+?)\}\}/);
    if (!match) return parseFloat(str) || 0;
    let expr = match[1].trim();
    // Replace PI with Math.PI value, handle forms like "1.5PI/6"
    expr = expr.replace(/(\d*\.?\d*)PI/g, (_, coeff) => {
        const c = coeff === '' ? 1 : parseFloat(coeff);
        return (c * Math.PI).toString();
    });
    try { return Function('"use strict"; return (' + expr + ')')(); }
    catch(e) { return 0; }
}

export class GameRenderer {
    constructor(container) {
        this.container = container;
        this.app = null;
        this.textures = {};
        this.tileTextures = {};
        this.tileSize = 32; // Updated from map data
        this.mapData = {};  // mapId -> map definition

        // PixiJS layers
        this.worldLayer = null; // Rotatable wrapper for tile + entity layers
        this.tileLayer = null;
        this.entityLayer = null;
        this.uiLayer = null;

        // Graphics for health bars and shapes
        this.healthBarGraphics = null;
        this.tileGraphics = null;

        // Tile layer cache key — invalidated when visible tile range changes
        this._tileCacheKey = null;
        // Last position where tile layer was built; rebuild only when player
        // has moved past REBUILD_THRESHOLD tiles from this center.
        this._tileBuildCenter = null;

        // Billboard sprite references — updated each frame with counter-rotation
        this._billboardSprites = [];

        // ---- PIXI.Text pool ----
        // Every `new PIXI.Text(...)` calls Texture.from(canvas, ...) internally,
        // which auto-registers the BaseTexture in PIXI.utils.BaseTextureCache.
        // Default destroy() does NOT remove from that cache, so creating fresh
        // Text instances per frame leaks <canvas>+context+WebGLTexture forever
        // (heap snapshot showed 8,879 detached canvases retained via
        //   pixiid_NNN ─ BaseTextureCache → BaseTexture → CanvasResource → canvas).
        // The pool keeps Text instances alive frame-to-frame in a persistent
        // _textContainer so .text and position are mutated rather than allocated.
        this._textContainer = null;        // PIXI.Container, never destroyed/cleared
        this._namePool = new Map();        // entityId -> { text, content, color, lastSeenFrame }
        this._damageTextSlots = [];        // PIXI.Text[]; reused per frame by index
        this._statusLabelSlots = [];       // PIXI.Text[]; reused per frame by index
        this._statusBgSlots = [];          // PIXI.Graphics[]; reused per frame by index
        this._damageSlotIdx = 0;
        this._statusSlotIdx = 0;
        this._frameId = 0;                 // increments per render(); used for name-pool TTL

        // ---- Entity pool ----
        // Per-entity persistent containers + pre-allocated children (shadow,
        // body sprite, outline sprites, HP/MP bars, optional wading mask).
        // Replaces the old destroy-and-recreate-every-frame model that caused
        // GC hitches in dense combat. Keys: 'p:'+id (player), 'e:'+id (enemy),
        // 'l:'+id (loot), 'po:'+id (portal).
        this._entityPool = new Map();
        this._entityFrameId = 0;

        // ---- Y-sort buffer ----
        // Reused per frame; entries are pulled from a record pool to avoid
        // per-frame {type,data,y} object allocation.
        this._sortBuf = [];
        this._sortRecPool = [];
        this._sortRecIdx = 0;

        // ---- Bullet pool ----
        // Fixed-size pool of PIXI.Sprite — bullets toggle .visible instead of
        // being destroyed/recreated. Created lazily in init() so we know
        // MAX_RENDERED_BULLETS before allocation.
        this._bulletPool = [];
        this._bulletFallbackGfx = null;

        // ---- Persistent VFX graphics ----
        // One PIXI.Graphics that stays in uiLayer; cleared at start of
        // renderVisualEffects and redrawn in place. Replaces per-frame
        // `new PIXI.Graphics()` in the visual-effects block.
        this._fxGraphics = null;
    }

    /** Force tile layer rebuild on next frame. Safe to call frequently —
     *  it does NOT touch the entity pool. The server streams LoadMapPacket
     *  at ~4 Hz to deliver incremental tile data on the same map; before
     *  this was decoupled, every one of those packets nuked every pooled
     *  entity (the cause of the per-second blinking the user reported). */
    invalidateTileCache() {
        this._tileCacheKey = null;
        this._tileBuildCenter = null;
        this._billboardSprites = [];
    }

    /** Reset for an actual realm/map change: drop all pooled entities AND
     *  invalidate the tile cache. Different entities exist in the new realm
     *  and stale containers would linger as invisible (until the periodic
     *  prune) which is wasteful for a large transition. */
    prepareForNewRealm() {
        this._reapEntityPool(true);
        this.invalidateTileCache();
    }

    /** Static y-sort comparator — hoisted to avoid per-frame closure alloc. */
    static SORT_BY_Y(a, b) { return a.y - b.y; }

    /** Acquire a sort-record from the pool (or create one). Reset by
     *  resetting _sortRecIdx to 0 each frame. */
    _acquireSortRec() {
        let r = this._sortRecPool[this._sortRecIdx];
        if (!r) {
            r = { type: 0, data: null, id: 0, y: 0 };
            this._sortRecPool[this._sortRecIdx] = r;
        }
        this._sortRecIdx++;
        return r;
    }

    /** Acquire (or create) a pooled entity entry by key. The entry is a
     *  persistent PIXI.Container plus pre-allocated children. Children are
     *  built the first time the entity is seen (with `hasOutlines` controlling
     *  whether 4 outline sprites are pre-allocated for player/enemy entities).
     *  On subsequent frames, callers mutate position/texture/tint in place
     *  rather than allocating new PIXI objects. */
    _acquireEntity(key, hasOutlines) {
        let e = this._entityPool.get(key);
        if (e) {
            e.lastSeenFrame = this._entityFrameId;
            e.bb.visible = true;
            return e;
        }
        const bb = new PIXI.Container();
        const shadow = new PIXI.Graphics();
        const body = new PIXI.Sprite();
        bb.addChild(shadow);
        const outlines = [];
        if (hasOutlines) {
            for (let i = 0; i < 4; i++) {
                const ol = new PIXI.Sprite();
                ol.tint = OUTLINE_TINT;
                ol.alpha = OUTLINE_ALPHA;
                bb.addChild(ol);
                outlines.push(ol);
            }
        }
        bb.addChild(body);
        // Bars + mask created lazily — only player needs bars, only wading
        // entities need a mask. Saves ~3 PIXI objects per entity until used.
        e = {
            bb, shadow, body, outlines,
            bars: null, mask: null,
            cachedTex: null, cachedTint: -1,
            cachedFlipX: null, cachedWading: null,
            cachedShadowSize: -1,
            shadowKind: null, // 'pe' (player/enemy ellipse) | 'l' (loot) | 'po' (portal)
            hasOutlines,
            lastSeenFrame: this._entityFrameId,
        };
        this._entityPool.set(key, e);
        this.entityLayer.addChild(bb);
        return e;
    }

    /** Hide entity-pool entries not seen this frame, and periodically reap
     *  long-stale entries (e.g. enemies that have left the realm). */
    _reapEntityPool(forceAll) {
        if (forceAll) {
            for (const [, e] of this._entityPool) this._destroyEntity(e);
            this._entityPool.clear();
            return;
        }
        // Hide-on-miss every frame so stale containers don't show last-frame
        // position when an entity briefly drops out of the visible set.
        for (const e of this._entityPool.values()) {
            if (e.lastSeenFrame !== this._entityFrameId) {
                e.bb.visible = false;
            }
        }
        // Periodic prune to bound memory across long sessions.
        if ((this._entityFrameId & 255) === 0) {
            const cutoff = this._entityFrameId - 600; // ~10 seconds at 60fps
            for (const [k, e] of this._entityPool) {
                if (e.lastSeenFrame < cutoff) {
                    this._destroyEntity(e);
                    this._entityPool.delete(k);
                }
            }
        }
    }

    _destroyEntity(e) {
        if (!e || !e.bb) return;
        if (e.bb.parent) e.bb.parent.removeChild(e.bb);
        try { e.bb.destroy({ children: true }); } catch (_) {}
    }

    /** Acquire (or create) the long-lived Text for an entity's name label.
     *  The text+style only re-rasterize when content or color actually change. */
    _acquireNameText(entityId, content, color) {
        let entry = this._namePool.get(entityId);
        if (!entry) {
            const t = new PIXI.Text(content, {
                fontSize: 16, fill: color,
                fontFamily: 'OryxSimplex, monospace', fontWeight: 'bold',
                stroke: 0x000000, strokeThickness: 3
            });
            t.anchor.set(0.5, 1);
            this._textContainer.addChild(t);
            entry = { text: t, content, color, lastSeenFrame: this._frameId };
            this._namePool.set(entityId, entry);
        } else {
            entry.lastSeenFrame = this._frameId;
            if (entry.content !== content) { entry.text.text = content; entry.content = content; }
            if (entry.color !== color)   { entry.text.style.fill = color; entry.color = color; }
            entry.text.visible = true;
        }
        return entry.text;
    }

    /** Acquire next slot from the damage-text pool (all damage texts share
     *  a single style; only content + color/scale/alpha change per frame). */
    _acquireDamageText(content, colorStr) {
        const idx = this._damageSlotIdx++;
        let t = this._damageTextSlots[idx];
        if (!t) {
            t = new PIXI.Text(content, {
                fontSize: 24, fill: colorStr,
                fontFamily: 'OryxSimplex, monospace', fontWeight: 'bold',
                stroke: '#000000', strokeThickness: 4
            });
            t.anchor.set(0.5, 0.5);
            this._textContainer.addChild(t);
            t._cachedContent = content;
            t._cachedColor = colorStr;
            this._damageTextSlots[idx] = t;
        } else {
            if (t._cachedContent !== content) { t.text = content; t._cachedContent = content; }
            if (t._cachedColor !== colorStr) { t.style.fill = colorStr; t._cachedColor = colorStr; }
            t.visible = true;
        }
        return t;
    }

    /** Acquire next status-icon slot (background Graphics + label Text). */
    _acquireStatusIcon(sym) {
        const idx = this._statusSlotIdx++;
        let bg = this._statusBgSlots[idx];
        let label = this._statusLabelSlots[idx];
        if (!bg) {
            bg = new PIXI.Graphics();
            this._textContainer.addChild(bg);
            this._statusBgSlots[idx] = bg;
        } else {
            bg.clear();
            bg.visible = true;
        }
        if (!label) {
            label = new PIXI.Text(sym, {
                fontSize: 11, fill: 0xFFFFFF,
                fontFamily: 'OryxSimplex, monospace', fontWeight: 'bold',
                stroke: 0x000000, strokeThickness: 2
            });
            label.anchor.set(0.5, 0.5);
            this._textContainer.addChild(label);
            label._cachedSym = sym;
            this._statusLabelSlots[idx] = label;
        } else {
            if (label._cachedSym !== sym) { label.text = sym; label._cachedSym = sym; }
            label.visible = true;
        }
        return { bg, label };
    }

    /** Hide pool slots not used this frame, and evict name-pool entries for
     *  entities not seen for a couple of seconds. Properly removes texture
     *  cache entries before destroying — otherwise the canvas leaks via
     *  PIXI.utils.BaseTextureCache (the very leak this pool exists to prevent). */
    _endTextFrame() {
        for (let i = this._damageSlotIdx; i < this._damageTextSlots.length; i++) {
            this._damageTextSlots[i].visible = false;
        }
        for (let i = this._statusSlotIdx; i < this._statusLabelSlots.length; i++) {
            if (this._statusLabelSlots[i]) this._statusLabelSlots[i].visible = false;
            if (this._statusBgSlots[i]) this._statusBgSlots[i].visible = false;
        }
        // Hide name-pool entries that weren't acquired this frame (entity died,
        // walked off-screen, or unloaded). Without this the previous render's
        // text lingers at the dead entity's last position until the slow prune
        // cycle below runs. Done every frame; cost is one Map iteration.
        for (const entry of this._namePool.values()) {
            if (entry.lastSeenFrame !== this._frameId) {
                entry.text.visible = false;
            }
        }
        // Periodically destroy long-stale entries so the pool doesn't grow
        // unboundedly across realm transitions. _destroyPooledText removes
        // the Texture from PIXI's BaseTextureCache before destroying — without
        // that step the underlying <canvas> leaks (this is the same caching
        // pitfall the pool exists to fix in the first place).
        if ((this._frameId & 127) === 0) {
            const cutoff = this._frameId - 180; // ~3 seconds at 60fps
            for (const [id, entry] of this._namePool) {
                if (entry.lastSeenFrame < cutoff) {
                    this._destroyPooledText(entry.text);
                    this._namePool.delete(id);
                }
            }
        }
    }

    /** Properly destroy a pooled Text — removes from BaseTextureCache/TextureCache
     *  before destroying, so the underlying <canvas>+context+WebGLTexture become
     *  GC-able rather than retained by the global cache forever. */
    _destroyPooledText(t) {
        if (!t || t.destroyed) return;
        if (t.parent) t.parent.removeChild(t);
        const tex = t.texture;
        if (tex) {
            try { if (PIXI.Texture.removeFromCache) PIXI.Texture.removeFromCache(tex); } catch(_) {}
            const bt = tex.baseTexture;
            if (bt) {
                try { if (PIXI.BaseTexture.removeFromCache) PIXI.BaseTexture.removeFromCache(bt); } catch(_) {}
            }
        }
        try { t.destroy({ children: false, texture: true, baseTexture: true }); } catch(_) {}
    }

    async init() {
        this.app = new PIXI.Application({
            resizeTo: this.container,
            backgroundColor: 0x211e27,
            // WebGL MSAA on the back buffer — only helps geometric edges
            // (PIXI.Graphics for wall bands / healthbars). Per-pixel
            // sprite-edge AA when rotated is handled by the FXAA filter
            // attached conditionally to worldLayer below.
            antialias: true,
            resolution: 1,
        });
        // PixiJS v7 uses view property
        this.container.appendChild(this.app.view);

        // Set nearest neighbor scaling for pixel art
        PIXI.settings.SCALE_MODE = PIXI.SCALE_MODES.NEAREST;

        // Create layers — worldLayer wraps tile+entity for camera rotation
        this.worldLayer = new PIXI.Container();
        this.tileLayer = new PIXI.Container();
        this.entityLayer = new PIXI.Container();
        this.uiLayer = new PIXI.Container();

        this.worldLayer.addChild(this.tileLayer);
        this.worldLayer.addChild(this.entityLayer);
        // bulletLayer is a SIBLING of worldLayer (not a child). PixiJS
        // applies a filter to a whole Container — so anything inside
        // worldLayer gets FXAA whether we want it or not. Bullets have
        // alpha-faded edges that FXAA halos and looks wrong, so they
        // live here unfiltered. We mirror worldLayer's pivot/position/
        // rotation onto bulletLayer each frame in renderTiles() so the
        // two stay locked together.
        this.bulletLayer = new PIXI.Container();
        this.app.stage.addChild(this.worldLayer);
        // bulletLayer drawn AFTER worldLayer so projectiles appear on top
        // of tiles + entities (matches the old in-entityLayer z-order
        // where bullets were drawn after entity bodies via PASS 3).
        this.app.stage.addChild(this.bulletLayer);
        this.app.stage.addChild(this.uiLayer); // UI stays unrotated

        // FXAA on worldLayer (tiles + non-bullet entities). Bullets live
        // on a separate bulletLayer (sibling, mirrored transform) so the
        // filter does NOT touch them — sprites with alpha-faded edges
        // get halo'd by FXAA, which looked wrong on projectiles. Filter
        // is attached/detached conditionally each frame based on the
        // camera angle (no overhead when axis-aligned).
        this._fxaaFilter = (typeof PIXI.FXAAFilter === 'function')
            ? new PIXI.FXAAFilter()
            : null;

        this.healthBarGraphics = new PIXI.Graphics();
        this.uiLayer.addChild(this.healthBarGraphics);

        // Persistent container for pooled PIXI.Text instances. Lives in uiLayer
        // (screen-space) above healthbars. Never destroyed/cleared per frame.
        this._textContainer = new PIXI.Container();
        this.uiLayer.addChild(this._textContainer);

        // Persistent VFX graphics — cleared and redrawn each frame in place.
        this._fxGraphics = new PIXI.Graphics();
        this.uiLayer.addChild(this._fxGraphics);
        // Keep healthbars and text container above VFX
        this.uiLayer.addChild(this.healthBarGraphics);
        this.uiLayer.addChild(this._textContainer);

        // Pre-allocate bullet sprite pool. Sized to match the cap in
        // renderEntities (MAX_RENDERED_BULLETS). Sprites stay parented to
        // entityLayer; we toggle .visible per frame and reuse texture/position.
        const BULLET_POOL_SIZE = 256;
        for (let i = 0; i < BULLET_POOL_SIZE; i++) {
            const s = new PIXI.Sprite();
            s.anchor.set(0.5, 0.5);
            s.visible = false;
            this._bulletPool.push(s);
        }
        // Persistent fallback graphics for bullets that have no sprite texture.
        this._bulletFallbackGfx = new PIXI.Graphics();

        // FX sprite pool — used by visual-effect handlers that need real
        // sprite textures (currently the ninja blade-orbit + blade-blender
        // effects paint actual shuriken icons rather than procedural stars).
        // Parented to uiLayer at construction so coords match the screen-
        // space sx/sy the visual-effect switch produces (uiLayer doesn't get
        // the camera transform reapplied). Per-frame parent swaps were
        // crashing PIXI internals — keep it stable.
        this._fxSpritePool = [];
        const FX_SPRITE_POOL_SIZE = 64;
        for (let i = 0; i < FX_SPRITE_POOL_SIZE; i++) {
            const s = new PIXI.Sprite();
            s.anchor.set(0.5, 0.5);
            s.visible = false;
            this.uiLayer.addChild(s);
            this._fxSpritePool.push(s);
        }
    }

    async loadTexture(key, url) {
        try {
            const tex = await PIXI.Assets.load(url);
            tex.baseTexture.scaleMode = PIXI.SCALE_MODES.NEAREST;
            this.textures[key] = tex;
            return tex;
        } catch (e) {
            console.warn(`Failed to load texture ${key}: ${e.message}`);
            return null;
        }
    }

    // Extract a sprite region from a sprite sheet.
    // (col, row) is the top-left CELL on the sheet's grid; (w, h) is the
    // actual slice size. cellW/cellH default to w/h so existing call sites
    // (where frame size = cell size) are unchanged. They differ for
    // animation frames whose width/height override the sheet default —
    // e.g., an attack frame whose weapon overhangs the body cell. In that
    // case caller passes the per-frame (w, h) but the sheet's (cellW, cellH)
    // for the col/row → pixel math.
    getRegion(textureKey, col, row, w = BASE_SPRITE_SIZE, h = BASE_SPRITE_SIZE,
              cellW = w, cellH = h) {
        const key = textureKey.replace('.png', '');
        const tex = this.textures[key];
        if (!tex) return null;
        const rect = new PIXI.Rectangle(col * cellW, row * cellH, w, h);
        return new PIXI.Texture(tex.baseTexture, rect);
    }

    /**
     * Returns a dye-recolored texture for a class sprite cell. Falls back to
     * the unmodified getRegion if no mask or no dye is set. Caches the
     * dyed canvas/texture per (classId, row, col, dyeId) so we only recolor
     * each unique sprite once.
     *
     * The dye is resolved through gameState.dyeAssets (keyed by dyeId) so a
     * "dye" can be any recolor strategy — solid color today, patterned cloths
     * later. For solid-color dyes we hue-shift each masked pixel toward the
     * dye color while preserving the original luminance, so shading stays.
     */
    getDyedRegion(textureKey, classId, col, row, w, h, dyeId, gameState,
                  cellW = w, cellH = h) {
        if (!dyeId || dyeId === 0) return this.getRegion(textureKey, col, row, w, h, cellW, cellH);
        const dye = gameState && gameState.dyeAssets && gameState.dyeAssets[dyeId];
        if (!dye) return this.getRegion(textureKey, col, row, w, h, cellW, cellH);
        // Mask is keyed by CELL (row, col). For wider/taller frames the mask
        // only covers the body portion; the iteration below naturally skips
        // extension pixels because frame.mask[y] is undefined past cellH and
        // maskRow[x] undefined past cellW — extension stays unmodified.
        const frameKey = `${classId}:${row}:${col}`;
        const frame = gameState && gameState.classMaskFrameIndex && gameState.classMaskFrameIndex[frameKey];
        if (!frame || !frame.mask) return this.getRegion(textureKey, col, row, w, h, cellW, cellH);

        if (!this._dyeTexCache) this._dyeTexCache = {};
        // Cache key includes dimensions so different-sized frames at the same
        // (row, col) don't collide.
        const cacheKey = `${classId}:${row}:${col}:${w}:${h}:${dyeId}`;
        if (this._dyeTexCache[cacheKey]) return this._dyeTexCache[cacheKey];

        const key = textureKey.replace('.png', '');
        const tex = this.textures[key];
        if (!tex) return null;
        const src = tex.baseTexture.resource && tex.baseTexture.resource.source;
        if (!src) return this.getRegion(textureKey, col, row, w, h, cellW, cellH);

        // Render the actual frame slice (w × h) into an offscreen canvas at
        // 1:1 so we can sample/edit pixels.
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        try {
            ctx.drawImage(src, col * cellW, row * cellH, w, h, 0, 0, w, h);
        } catch (e) {
            return this.getRegion(textureKey, col, row, w, h, cellW, cellH);
        }
        let imgData;
        try { imgData = ctx.getImageData(0, 0, w, h); }
        catch (e) { return this.getRegion(textureKey, col, row, w, h, cellW, cellH); }
        const pixels = imgData.data;
        // Solid-color path: HSL hue/sat shift on every masked pixel that
        // isn't transparent. Future dye types ("pattern", "gradient") branch
        // off the dye.type field.
        if (dye.type === 'solid') {
            const dr = (dye.color >> 16) & 0xff;
            const dg = (dye.color >> 8) & 0xff;
            const db = dye.color & 0xff;
            for (let y = 0; y < h; y++) {
                const maskRow = frame.mask[y];
                if (!maskRow) continue;
                for (let x = 0; x < w; x++) {
                    const v = maskRow[x];
                    if (!v) continue; // 0 = no recolor
                    const i = (y * w + x) * 4;
                    if (pixels[i + 3] === 0) continue;
                    // Preserve luminance: scale dye color so that the painted
                    // pixel keeps the original brightness. This matches what
                    // the editor's preview does.
                    const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
                    // Average dye luminance is just for normalization — clamp
                    // each channel scaled by (lum / 128) so darker source
                    // pixels stay dark and lighter ones stay light.
                    const scale = lum / 128;
                    pixels[i] = Math.min(255, Math.max(0, dr * scale));
                    pixels[i + 1] = Math.min(255, Math.max(0, dg * scale));
                    pixels[i + 2] = Math.min(255, Math.max(0, db * scale));
                }
            }
        }
        // Sprite-overlay path: dye is an 8×8 sprite cell that gets composited
        // through the same mask. Useful for patterned cloths (plaid, stripes,
        // gradients) — drop the sprite into the mask region and the per-class
        // mask still controls which pixels get painted.
        if (dye.type === 'sprite' && dye.spriteKey) {
            const dyeKey = dye.spriteKey.replace('.png', '');
            const dyeTex = this.textures[dyeKey];
            const dyeSrc = dyeTex && dyeTex.baseTexture.resource && dyeTex.baseTexture.resource.source;
            if (dyeSrc) {
                const dRow = dye.row || 0, dCol = dye.col || 0;
                const dW = dye.spriteSize || w, dH = dye.spriteHeight || dye.spriteSize || h;
                const overlay = document.createElement('canvas');
                overlay.width = w; overlay.height = h;
                const oCtx = overlay.getContext('2d');
                oCtx.imageSmoothingEnabled = false;
                try {
                    // Stretch / center the dye cell over the mask region. For
                    // 8x8 dye + 8x8 mask this is a 1:1 copy; non-matching
                    // sizes get nearest-neighbor scaled.
                    oCtx.drawImage(dyeSrc, dCol * dW, dRow * dH, dW, dH, 0, 0, w, h);
                    const overlayData = oCtx.getImageData(0, 0, w, h).data;
                    for (let y = 0; y < h; y++) {
                        const maskRow = frame.mask[y];
                        if (!maskRow) continue;
                        for (let x = 0; x < w; x++) {
                            const v = maskRow[x];
                            if (!v) continue;
                            const i = (y * w + x) * 4;
                            if (pixels[i + 3] === 0) continue;
                            const oa = overlayData[i + 3];
                            if (oa === 0) continue;
                            // Multiply original luminance by the overlay
                            // color, same brightness preservation as the
                            // solid path so shading carries through.
                            const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
                            const scale = lum / 128;
                            pixels[i] = Math.min(255, overlayData[i] * scale);
                            pixels[i + 1] = Math.min(255, overlayData[i + 1] * scale);
                            pixels[i + 2] = Math.min(255, overlayData[i + 2] * scale);
                        }
                    }
                } catch (e) {
                    // Fallthrough — keep original sprite if the overlay sheet
                    // is cross-origin tainted or missing.
                }
            }
        }
        ctx.putImageData(imgData, 0, 0);
        const dyedTex = PIXI.Texture.from(canvas);
        dyedTex.baseTexture.scaleMode = PIXI.SCALE_MODES.NEAREST;
        this._dyeTexCache[cacheKey] = dyedTex;
        return dyedTex;
    }

    // Build tile texture lookup from tile definitions
    buildTileTextures(tileData) {
        this.tileTextures = {};
        let loaded = 0;
        for (const [tileId, tileDef] of Object.entries(tileData)) {
            if (!tileDef || !tileDef.spriteKey) continue;
            // spriteSize defaults to BASE_SPRITE_SIZE if 0 or missing (matches Java GameSpriteManager)
            const sw = tileDef.spriteSize || BASE_SPRITE_SIZE;
            const sh = tileDef.spriteHeight || sw;
            const tex = this.getRegion(
                tileDef.spriteKey,
                tileDef.col || 0,
                tileDef.row || 0,
                sw,
                sh
            );
            if (tex) {
                this.tileTextures[tileId] = tex;
                loaded++;
            }
        }
        if (loaded > 0) console.log(`[RENDER] Built ${loaded} tile textures`);
        // One-time pre-bake of seam-blend feather textures (per base tile,
        // per cardinal direction). Eliminates the per-frame Sprite spam the
        // first blending attempt produced (96 sprites per seam tile) — at
        // runtime each seam now draws ONE Sprite using the pre-baked
        // gradient texture instead of 12-96 thin-stripe Sprites.
        this._bakeTileFeathers();
    }

    /**
     * Pre-bake 4 fringe textures per base tile — one for each cardinal
     * direction the neighbor could be on. Each fringe is a section of the
     * source tile sprite masked by a CSS linear-gradient alpha falloff
     * (opaque at the seam edge, transparent at the inner edge), so when
     * blitted as the neighbor's "bleed-in" at a type boundary it produces
     * a smooth alpha gradient with zero banding — true linear interpolation
     * across pixels via the canvas compositor rather than a multi-stripe
     * approximation. Cost is paid ONCE at startup; runtime cost per seam
     * is a single batched PIXI.Sprite. Tainted canvases (cross-origin
     * source) silently fall back to no feather for that variant.
     */
    _bakeTileFeathers() {
        this._tileFeathers = {};
        // Depth = 15% of tile dimension (was 30% originally, then 20%).
        // Narrower fringe so standalone single tiles aren't visually
        // swallowed by the blend on every side. The tile interior is
        // close to fully its own color and only the very edge picks up
        // the neighbor's hue.
        const FEATHER_FRAC = 0.15;
        // Upsample factor for the bake canvas. Source tiles are tiny
        // (e.g. 8 px) so a 30% fringe is only 3 px tall — at that resolution
        // a CSS gradient produces just ~3 distinct alpha values across the
        // depth, which reads identically to the old multi-stripe approach.
        // Upsampling 4× gives 12+ alpha levels for a visibly smooth gradient
        // without meaningfully growing the GPU memory budget (each feather
        // is still <1 KB).
        const UPSAMPLE = 4;
        let baked = 0, skipped = 0, sourceMissing = 0;
        for (const [tileId, tex] of Object.entries(this.tileTextures)) {
            if (!tex || !tex.baseTexture || !tex.frame) { skipped++; continue; }
            const res = tex.baseTexture.resource;
            const src = res && (res.source || res.bitmap || res.image);
            // HTMLImageElement has naturalWidth, HTMLCanvasElement has width
            const srcW = src ? (src.naturalWidth || src.width) : 0;
            const srcH = src ? (src.naturalHeight || src.height) : 0;
            if (!src || !srcW || !srcH) { sourceMissing++; continue; }
            const frame = tex.frame;
            const fw = Math.max(1, Math.round(frame.width));
            const fh = Math.max(1, Math.round(frame.height));
            const depthH = Math.max(2, Math.round(fh * FEATHER_FRAC));
            const depthW = Math.max(2, Math.round(fw * FEATHER_FRAC));
            const variants = new Array(4); // [N, S, W, E]
            for (let dir = 0; dir < 4; dir++) {
                const isVert = (dir < 2);
                // Source-resolution rect within the spritesheet.
                let sx, sy, sw, sh;
                if (dir === 0)      { sx = frame.x;                          sy = frame.y + frame.height - depthH; sw = fw;     sh = depthH; }
                else if (dir === 1) { sx = frame.x;                          sy = frame.y;                          sw = fw;     sh = depthH; }
                else if (dir === 2) { sx = frame.x + frame.width - depthW;   sy = frame.y;                          sw = depthW; sh = fh;     }
                else                { sx = frame.x;                          sy = frame.y;                          sw = depthW; sh = fh;     }
                // Canvas dimensions = source × UPSAMPLE so the alpha gradient
                // has enough rows/cols to read smoothly. Tile color stays
                // pixel-perfect because drawImage uses NEAREST (imageSmoothing
                // disabled).
                const cvW = sw * UPSAMPLE;
                const cvH = sh * UPSAMPLE;
                const cv = document.createElement('canvas');
                cv.width = cvW; cv.height = cvH;
                const ctx = cv.getContext('2d');
                ctx.imageSmoothingEnabled = false;
                try {
                    // Flip the sample in the direction perpendicular to the
                    // seam so the SEAM-ADJACENT pixel of the neighbor ends up
                    // at the visible edge of the fringe (continuous with the
                    // neighbor tile drawn right next to it).
                    //   N: canvas top row should be neighbor's BOTTOM-most
                    //   S: canvas bottom row should be neighbor's TOP-most
                    //   W: canvas left col should be neighbor's RIGHT-most
                    //   E: canvas right col should be neighbor's LEFT-most
                    // Without these flips, canvas row 0 = source row 0 of the
                    // sub-strip, which is depthH-1 rows AWAY from the seam —
                    // the fringe shows the wrong part of the neighbor at the
                    // seam, breaking visual continuity (looks inverted).
                    ctx.save();
                    if (isVert) {
                        ctx.translate(0, cvH);
                        ctx.scale(1, -1);
                    } else {
                        ctx.translate(cvW, 0);
                        ctx.scale(-1, 1);
                    }
                    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, cvW, cvH);
                    ctx.restore();
                } catch (e) {
                    variants[dir] = null;
                    continue;
                }
                // Per-pixel manual alpha modulation. CSS linear-gradient at
                // small canvas dimensions gets quantized to source-pixel
                // alpha levels by the canvas compositor — manually computing
                // per output pixel guarantees the full alpha range is used.
                //
                // Peak alpha is PEAK_ALPHA (not 1.0) at the seam. With 1.0,
                // the seam pixel was fully replaced by the neighbor's color
                // and the base tile vanished AT the seam — produced the
                // "inverted gradient" look (blue strip on grey side at the
                // seam, grey strip on water side at the seam). Capping at
                // 0.5 keeps the base color visible everywhere and the
                // neighbor just tints it; both sides at the seam show a
                // 50/50 mix instead of a hard color replace.
                const PEAK_ALPHA = 0.5;
                const img = ctx.getImageData(0, 0, cvW, cvH);
                const data = img.data;
                for (let py = 0; py < cvH; py++) {
                    for (let px = 0; px < cvW; px++) {
                        let t;
                        if (dir === 0)      t = py / cvH;            // top opaque -> bottom transparent
                        else if (dir === 1) t = (cvH - 1 - py) / cvH; // bottom opaque -> top transparent
                        else if (dir === 2) t = px / cvW;            // left opaque -> right transparent
                        else                t = (cvW - 1 - px) / cvW; // right opaque -> left transparent
                        const i = (py * cvW + px) * 4 + 3;
                        data[i] = Math.round(data[i] * PEAK_ALPHA * (1 - t));
                    }
                }
                ctx.putImageData(img, 0, 0);
                const featherTex = PIXI.Texture.from(cv);
                if (featherTex.baseTexture) {
                    // LINEAR sampling on feathers blends the alpha smoothly
                    // when stretched by the renderer (32 px fringe drawn
                    // from a 12-row canvas). The COLOR component is mostly
                    // a single neighbor tile pre-scaled to UPSAMPLE so
                    // linear blur is unnoticeable, and the smooth alpha is
                    // exactly the visual we want.
                    featherTex.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
                }
                variants[dir] = featherTex;
            }
            this._tileFeathers[tileId] = variants;
            baked++;
        }
        console.log(`[RENDER] Baked ${baked} tile feather sets (${baked * 4} textures, ${skipped} skipped, ${sourceMissing} missing source)`);
    }

    // Set tile size from map data
    setMapData(mapDataArray) {
        if (Array.isArray(mapDataArray)) {
            for (const m of mapDataArray) {
                this.mapData[m.mapId] = m;
            }
        }
    }

    updateTileSize(mapId) {
        const mapDef = this.mapData[mapId];
        if (mapDef && mapDef.tileSize) {
            this.tileSize = mapDef.tileSize;
        }
    }

    render(gameState) {
        if (!this.app) return;

        const screenW = this.app.screen.width;
        const screenH = this.app.screen.height;

        // Debug: log once on first render with valid data
        if (!this._debugLogged && gameState.getLocalPlayer()) {
            this._debugLogged = true;
            const lp = gameState.getLocalPlayer();
            // One-time screen info log
            console.log(`[RENDER] Screen: ${screenW}x${screenH}, ` +
                `Player pos: (${lp.pos.x}, ${lp.pos.y}), ` +
                `Camera: (${gameState.cameraX}, ${gameState.cameraY}), ` +
                `MapTiles: ${gameState.mapTiles ? 'loaded' : 'null'}, ` +
                `Map: ${gameState.mapWidth}x${gameState.mapHeight}, ` +
                `TileTextures: ${Object.keys(this.tileTextures).length}, ` +
                `LoadedTextures: ${Object.keys(this.textures).length}, ` +
                `Players: ${gameState.players.size}, Enemies: ${gameState.enemies.size}`);
        }

        const camX = gameState.cameraX;
        const camY = gameState.cameraY;
        const angle = gameState.cameraAngle || 0;

        // World layer: pivot at player center, centered on the actual
        // playable area (everything NOT covered by the HUD sidebar). The
        // HUD width is read live from the DOM so the math works for both
        // desktop (300 px panel) and mobile (clamp(100 px, 16vw, 140 px)
        // per the @media (max-width:900px) block in style.css). Chat is
        // pinned to the bottom-left and only blocks the lower-left
        // corner — it doesn't symmetrically shrink the playable area, so
        // we leave Y centered.
        const playable = this._computePlayableCenter(screenW, screenH);
        const localPlayer = gameState.getLocalPlayer();
        const playerHalf = ((localPlayer?.size || PLAYER_SIZE) / 2) * SCALE;
        this.worldLayer.pivot.set(Math.round(camX * SCALE + playerHalf), Math.round(camY * SCALE + playerHalf));
        this.worldLayer.position.set(Math.round(playable.cx), Math.round(playable.cy));
        this.worldLayer.rotation = angle;

        // Mirror worldLayer's transform onto bulletLayer so projectiles
        // stay locked in world space even though they're a sibling
        // Container (sibling so FXAA doesn't touch them — see init()).
        if (this.bulletLayer) {
            this.bulletLayer.pivot.copyFrom(this.worldLayer.pivot);
            this.bulletLayer.position.copyFrom(this.worldLayer.position);
            this.bulletLayer.rotation = angle;
        }

        // Conditional FXAA. Filter forces an offscreen pass; cheap to
        // skip when the camera is axis-aligned (no rotation jaggies).
        // Bullets are on bulletLayer (sibling) so they're never touched
        // by the filter — keeps projectile alpha edges crisp.
        if (this._fxaaFilter) {
            const wantFilter = (angle !== 0);
            const has = !!(this.worldLayer.filters && this.worldLayer.filters.length);
            if (wantFilter && !has) {
                this.worldLayer.filters = [this._fxaaFilter];
            } else if (!wantFilter && has) {
                this.worldLayer.filters = null;
            }
        }

        // Clear UI layer (damage text, etc.) - keep healthbar graphics, the
        // persistent VFX graphics, the pooled-text container, AND the FX
        // sprite pool (shuriken visuals for ninja blade-orbit/blender).
        // Without the pool in `keepers`, this sweep destroyed every FX
        // sprite on the very next frame after they were parented in the
        // constructor — the subsequent renderVisualEffects then tried to
        // set .visible/.texture on a destroyed Sprite and PIXI internals
        // threw "Cannot set properties of null (setting '_parentID')".
        const keepers = new Set([this.healthBarGraphics, this._fxGraphics, this._textContainer]);
        if (this._fxSpritePool) for (const s of this._fxSpritePool) keepers.add(s);
        for (let i = this.uiLayer.children.length - 1; i >= 0; i--) {
            const child = this.uiLayer.children[i];
            if (keepers.has(child)) continue;
            this.uiLayer.removeChildAt(i);
            child.destroy();
        }
        // Ensure all keepers are present and z-ordered: VFX under healthbars under text.
        if (this._fxGraphics.parent !== this.uiLayer) this.uiLayer.addChild(this._fxGraphics);
        if (this.healthBarGraphics.parent !== this.uiLayer) this.uiLayer.addChild(this.healthBarGraphics);
        if (this._textContainer.parent !== this.uiLayer) this.uiLayer.addChild(this._textContainer);

        // Reset per-frame pool counters BEFORE renderEntities/renderDamageTexts run
        this._frameId++;
        this._damageSlotIdx = 0;
        this._statusSlotIdx = 0;

        this.renderTiles(gameState, screenW, screenH, angle);
        this.renderEntities(gameState, angle);
        this.renderVisualEffects(gameState, angle);
        this.renderHealthBars(gameState, angle);
        this.renderDamageTexts(gameState, angle);

        // Hide unused pool slots and prune stale name-pool entries
        this._endTextFrame();
    }

    renderTiles(gameState, screenW, screenH, angle) {
        if (!gameState.mapTiles) return;
        const localPlayer = gameState.getLocalPlayer();
        if (!localPlayer) return;

        const ts = this.tileSize;
        const playerTileX = Math.floor(localPlayer.pos.x / ts);
        const playerTileY = Math.floor(localPlayer.pos.y / ts);

        // When rotated, the viewport diamond covers more tiles — expand range
        const rotExpand = angle !== 0 ? Math.ceil(VIEWPORT_TILES * 0.42) : 0;
        const range = VIEWPORT_TILES + rotExpand;

        // Build a region LARGER than the visible viewport, then only rebuild
        // when the player has moved past the rebuild threshold from the last
        // build center. Without this padding, every tile-boundary crossing
        // (~1/sec at running speed) destroyed and re-allocated ~2000 PIXI
        // objects, causing visible stalls and entity-render choppiness.
        const REBUILD_THRESHOLD = 8; // tiles of movement before rebuild
        const BUILD_PADDING = REBUILD_THRESHOLD + 2; // extra cached tiles
        const center = this._tileBuildCenter;
        const needsRebuild = !center
            || Math.abs(playerTileX - center.x) > REBUILD_THRESHOLD
            || Math.abs(playerTileY - center.y) > REBUILD_THRESHOLD
            || center.range !== range;

        if (needsRebuild) {
            this._tileBuildCenter = { x: playerTileX, y: playerTileY, range };
            const buildRange = range + BUILD_PADDING;
            const minR = Math.max(0, playerTileY - buildRange);
            const maxR = Math.min(gameState.mapHeight - 1, playerTileY + buildRange);
            const minC = Math.max(0, playerTileX - buildRange);
            const maxC = Math.min(gameState.mapWidth - 1, playerTileX + buildRange);
            this._tileCacheKey = `${minR},${maxR},${minC},${maxC},${gameState.mapWidth}`;
            this._rebuildTileLayer(gameState, minR, maxR, minC, maxC, ts);
        }

        // Update billboard sprites (decoration/object tiles) to face camera
        for (const item of this._billboardSprites) {
            item.rotation = -angle;
        }
    }

    /** Rebuild the tile layer from scratch (only when visible range changes). */
    _rebuildTileLayer(gameState, minR, maxR, minC, maxC, ts) {
        // CRITICAL: pass {children: true} so nested Graphics inside
        // billboard Containers are also destroyed. Without it those inner
        // objects leak GPU geometry buffers on every rebuild (~every 8
        // tiles of movement), causing progressive frame drops after a
        // minute or two of active play. Container.destroy() only frees
        // the container itself, not its children.
        for (let i = this.tileLayer.children.length - 1; i >= 0; i--) {
            this.tileLayer.children[i].destroy({ children: true });
        }
        this.tileLayer.removeChildren();
        this._billboardSprites = [];

        const drawSize = ts * SCALE;

        // === PASS 1: All base tiles ===
        for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
                const tile = gameState.mapTiles[r]?.[c];
                if (!tile || tile.base <= 0) continue;
                const sx = c * ts * SCALE;
                const sy = r * ts * SCALE;
                const tex = this.tileTextures[tile.base];
                if (tex) {
                    const spr = new PIXI.Sprite(tex);
                    spr.x = sx; spr.y = sy;
                    spr.width = drawSize; spr.height = drawSize;
                    this.tileLayer.addChild(spr);
                } else {
                    const g = new PIXI.Graphics();
                    g.beginFill(0xFF00FF);
                    g.drawRect(sx, sy, drawSize, drawSize);
                    g.endFill();
                    this.tileLayer.addChild(g);
                }
            }
        }

        // === PASS 1.5: Tile-edge texture blending ===
        // For each base tile, scan 4 cardinal neighbors; if a neighbor's
        // base type differs, draw ONE Sprite using the pre-baked feather
        // texture for that (neighborType, direction). The feather is the
        // neighbor's actual sprite pixels with a CSS linear-gradient alpha
        // mask — true smooth gradient, zero banding. Runtime cost is
        // one PIXI.Sprite per seam direction (max 4 per tile) vs the
        // 12-96 thin-stripe Sprites the first attempt produced.
        //
        // SKIP rule: no blending if THIS tile is a wall, and no blending
        // INTO this tile from a wall neighbor. Walls are architectural
        // boundaries — softening them with feathers reads as visual mush
        // and clashes with the wall extrusion bands drawn in PASS 2.
        const FEATHER_FRAC = 0.15;
        const featherPx = Math.max(2, Math.round(drawSize * FEATHER_FRAC));
        const feathers = this._tileFeathers;
        if (feathers) {
            const isWallAt = (rr, cc) => {
                const t = gameState.mapTiles[rr]?.[cc];
                if (!t || t.collision <= 0) return false;
                return !!gameState.tileData[t.collision]?.data?.isWall;
            };
            for (let r = minR; r <= maxR; r++) {
                for (let c = minC; c <= maxC; c++) {
                    const t = gameState.mapTiles[r]?.[c];
                    if (!t || t.base <= 0) continue;
                    if (isWallAt(r, c)) continue; // skip blending on wall tiles
                    const myType = t.base;
                    const baseAt = (rr, cc) => gameState.mapTiles[rr]?.[cc]?.base ?? 0;
                    const nN = baseAt(r - 1, c);
                    const nS = baseAt(r + 1, c);
                    const nW = baseAt(r, c - 1);
                    const nE = baseAt(r, c + 1);
                    const wN = isWallAt(r - 1, c);
                    const wS = isWallAt(r + 1, c);
                    const wW = isWallAt(r, c - 1);
                    const wE = isWallAt(r, c + 1);
                    // Only blend with a neighbor that (a) exists, (b) has a
                    // different base type, AND (c) is NOT a wall.
                    const diffN = nN > 0 && nN !== myType && !wN;
                    const diffS = nS > 0 && nS !== myType && !wS;
                    const diffW = nW > 0 && nW !== myType && !wW;
                    const diffE = nE > 0 && nE !== myType && !wE;
                    if (!(diffN || diffS || diffW || diffE)) continue;
                    const sx = c * ts * SCALE;
                    const sy = r * ts * SCALE;
                    const addFeather = (variants, idx, x, y, w, h) => {
                        if (!variants) return;
                        const ftex = variants[idx];
                        if (!ftex) return;
                        const spr = new PIXI.Sprite(ftex);
                        spr.x = x; spr.y = y;
                        spr.width = w; spr.height = h;
                        this.tileLayer.addChild(spr);
                    };
                    if (diffN) addFeather(feathers[nN], 0, sx, sy,                       drawSize, featherPx);
                    if (diffS) addFeather(feathers[nS], 1, sx, sy + drawSize - featherPx, drawSize, featherPx);
                    if (diffW) addFeather(feathers[nW], 2, sx, sy,                       featherPx, drawSize);
                    if (diffE) addFeather(feathers[nE], 3, sx + drawSize - featherPx, sy, featherPx, drawSize);
                }
            }
        }

        // === PASS 2: All collision/wall/decoration tiles ===
        for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
                const tile = gameState.mapTiles[r]?.[c];
                if (!tile || tile.collision <= 0) continue;
                const sx = c * ts * SCALE;
                const sy = r * ts * SCALE;
                const tex = this.tileTextures[tile.collision];
                if (!tex) continue;

                const tileDef = gameState.tileData[tile.collision];
                const hasCollision = tileDef?.data?.hasCollision;
                const isWall = !!tileDef?.data?.isWall;
                const isObject = hasCollision && !isWall;

                if (isWall) {
                    // Walls rotate with the world — no billboarding
                    const isWallAt = (rr, cc) => {
                        const t = gameState.mapTiles[rr]?.[cc];
                        if (!t || t.collision <= 0) return false;
                        return !!gameState.tileData[t.collision]?.data?.isWall;
                    };
                    const wN = isWallAt(r - 1, c);
                    const wS = isWallAt(r + 1, c);
                    const wW = isWallAt(r, c - 1);
                    const wE = isWallAt(r, c + 1);

                    if (!wS) {
                        const sideH = Math.max(Math.round(drawSize * 0.28), 4);
                        const bandH = Math.ceil(sideH / 3);
                        const xEnd = drawSize + (!wE ? Math.round(drawSize * 0.18) : 0);
                        const sg = new PIXI.Graphics();
                        sg.beginFill(0x000000, 0.55).drawRect(sx, sy + drawSize,             xEnd, bandH).endFill();
                        sg.beginFill(0x000000, 0.32).drawRect(sx, sy + drawSize + bandH,     xEnd, bandH).endFill();
                        sg.beginFill(0x000000, 0.13).drawRect(sx, sy + drawSize + 2 * bandH, xEnd, bandH).endFill();
                        this.tileLayer.addChild(sg);
                    }
                    if (!wE) {
                        const sideW = Math.max(Math.round(drawSize * 0.18), 3);
                        const bandW = Math.ceil(sideW / 3);
                        const startY = sy + (wN ? 0 : 2);
                        const h = (sy + drawSize) - startY;
                        const eg = new PIXI.Graphics();
                        eg.beginFill(0x000000, 0.42).drawRect(sx + drawSize,             startY, bandW, h).endFill();
                        eg.beginFill(0x000000, 0.24).drawRect(sx + drawSize + bandW,     startY, bandW, h).endFill();
                        eg.beginFill(0x000000, 0.10).drawRect(sx + drawSize + 2 * bandW, startY, bandW, h).endFill();
                        this.tileLayer.addChild(eg);
                    }
                    if (!wW) {
                        const sideW = Math.max(Math.round(drawSize * 0.13), 3);
                        const bandW = Math.ceil(sideW / 3);
                        const wg = new PIXI.Graphics();
                        wg.beginFill(0x000000, 0.32).drawRect(sx - bandW,         sy, bandW, drawSize).endFill();
                        wg.beginFill(0x000000, 0.18).drawRect(sx - 2 * bandW,     sy, bandW, drawSize).endFill();
                        wg.beginFill(0x000000, 0.08).drawRect(sx - 3 * bandW,     sy, bandW, drawSize).endFill();
                        this.tileLayer.addChild(wg);
                    }
                    if (!wN) {
                        const sideH = Math.max(Math.round(drawSize * 0.12), 3);
                        const bandH = Math.ceil(sideH / 3);
                        const xStart = sx + (wW ? 0 : 2);
                        const xEnd   = sx + drawSize - (wE ? 0 : 2);
                        const w = xEnd - xStart;
                        const ng = new PIXI.Graphics();
                        ng.beginFill(0x000000, 0.28).drawRect(xStart, sy - bandH,         w, bandH).endFill();
                        ng.beginFill(0x000000, 0.15).drawRect(xStart, sy - 2 * bandH,     w, bandH).endFill();
                        ng.beginFill(0x000000, 0.06).drawRect(xStart, sy - 3 * bandH,     w, bandH).endFill();
                        this.tileLayer.addChild(ng);
                    }

                    const outlines = [[ 1,0,wE],[-1,0,wW],[0,1,wS],[0,-1,wN]];
                    for (const [ox, oy, skip] of outlines) {
                        if (skip) continue;
                        const ol = new PIXI.Sprite(tex);
                        ol.x = sx + ox; ol.y = sy + oy;
                        ol.width = drawSize; ol.height = drawSize;
                        ol.tint = 0x111118; ol.alpha = 0.55;
                        this.tileLayer.addChild(ol);
                    }

                    const spr = new PIXI.Sprite(tex);
                    spr.x = sx; spr.y = sy;
                    spr.width = drawSize; spr.height = drawSize;
                    this.tileLayer.addChild(spr);

                    if (!wN) {
                        const hl = new PIXI.Graphics();
                        hl.beginFill(0xFFFFFF, 0.26).drawRect(sx, sy,     drawSize, 2).endFill();
                        hl.beginFill(0xFFFFFF, 0.11).drawRect(sx, sy + 2, drawSize, 2).endFill();
                        this.tileLayer.addChild(hl);
                    }
                    if (!wW) {
                        const hl = new PIXI.Graphics();
                        hl.beginFill(0xFFFFFF, 0.14).drawRect(sx,     sy, 1, drawSize).endFill();
                        hl.beginFill(0xFFFFFF, 0.06).drawRect(sx + 1, sy, 1, drawSize).endFill();
                        this.tileLayer.addChild(hl);
                    }
                } else if (isObject) {
                    // Collision objects (trees, rocks) — billboard to face camera
                    const bbContainer = new PIXI.Container();
                    bbContainer.position.set(sx + drawSize / 2, sy + drawSize / 2);

                    // Shadow (drawn at bottom of sprite). Skip when the base
                    // tile underneath is a slowing liquid (water, lava) —
                    // visually no shadow should sit on the surface of a
                    // fluid. Matches native client overWaterTiles handling.
                    const baseId = tile.base;
                    const baseSlows = baseId > 0
                        && !!gameState.tileData[baseId]?.data?.slows
                        && !gameState.tileData[baseId]?.data?.hasCollision;
                    if (!baseSlows) {
                        const shadowG = new PIXI.Graphics();
                        shadowG.beginFill(0x000000, 0.35);
                        shadowG.drawEllipse(0, drawSize * 0.4, drawSize * 0.4, drawSize * 0.12);
                        shadowG.endFill();
                        bbContainer.addChild(shadowG);
                    }

                    addSpriteWithOutline(bbContainer, tex,
                        -drawSize / 2, -drawSize / 2, drawSize, drawSize);
                    const spr = new PIXI.Sprite(tex);
                    spr.x = -drawSize / 2; spr.y = -drawSize / 2;
                    spr.width = drawSize; spr.height = drawSize;
                    bbContainer.addChild(spr);

                    this.tileLayer.addChild(bbContainer);
                    this._billboardSprites.push(bbContainer);
                } else {
                    // Decoration tiles (bushes, flowers) — billboard to face camera
                    const bbContainer = new PIXI.Container();
                    bbContainer.position.set(sx + drawSize / 2, sy + drawSize / 2);

                    // Skip shadow on slowing liquid bases — same rule as
                    // the isObject branch above.
                    const baseId = tile.base;
                    const baseSlows = baseId > 0
                        && !!gameState.tileData[baseId]?.data?.slows
                        && !gameState.tileData[baseId]?.data?.hasCollision;
                    if (!baseSlows) {
                        const decShadow = new PIXI.Graphics();
                        decShadow.beginFill(0x000000, 0.25);
                        decShadow.drawEllipse(0, drawSize * 0.58, drawSize * 0.3, drawSize * 0.07);
                        decShadow.endFill();
                        bbContainer.addChild(decShadow);
                    }

                    const spr = new PIXI.Sprite(tex);
                    spr.x = -drawSize / 2; spr.y = -drawSize / 2;
                    spr.width = drawSize; spr.height = drawSize;
                    bbContainer.addChild(spr);

                    this.tileLayer.addChild(bbContainer);
                    this._billboardSprites.push(bbContainer);
                }
            }
        }
    }

    renderEntities(gameState, angle) {
        // Pool-based rendering: containers are persistent across frames,
        // children are mutated in place, and we y-sort by reordering existing
        // children rather than destroying and recreating everything.
        this._entityFrameId++;

        // Reuse y-sort buffer + record pool; static comparator avoids closure alloc.
        const buf = this._sortBuf;
        buf.length = 0;
        this._sortRecIdx = 0;

        for (const [id, loot] of gameState.lootContainers) {
            const r = this._acquireSortRec();
            r.type = 0; r.data = loot; r.id = id;
            r.y = loot.pos.y + (loot.size || 32);
            buf.push(r);
        }
        for (const [id, portal] of gameState.portals) {
            const r = this._acquireSortRec();
            r.type = 1; r.data = portal; r.id = id;
            r.y = portal.pos.y + (portal.size || 32);
            buf.push(r);
        }
        // BLIND status — clamp visible radius around the local player.
        // Tunnel-vision feel: enemies, bullets, loot, and other players
        // beyond ~3 tiles get culled in the entity-collect loops below.
        // Server keeps authoritative positions; this only hides them on the
        // client so projectiles seem to "come out of nowhere" until close.
        const localPlayerForBlind = gameState.getLocalPlayer();
        const isBlind = !!(localPlayerForBlind && localPlayerForBlind.effectIds
                && Array.isArray(localPlayerForBlind.effectIds)
                && localPlayerForBlind.effectIds.indexOf(28) !== -1);
        const BLIND_RADIUS = 32 * 3; // ~3 tiles in world units
        const BLIND_RADIUS_SQ = BLIND_RADIUS * BLIND_RADIUS;
        const blindPx = localPlayerForBlind ? localPlayerForBlind.pos.x : 0;
        const blindPy = localPlayerForBlind ? localPlayerForBlind.pos.y : 0;
        const blindCull = (px, py) => {
            if (!isBlind) return false;
            const dx = px - blindPx, dy = py - blindPy;
            return dx * dx + dy * dy > BLIND_RADIUS_SQ;
        };

        for (const [id, enemy] of gameState.enemies) {
            // Invariant: derendered ↔ not in state. If an enemy's HP reached
            // zero (server-confirmed or client-predicted), evict it from the
            // map here instead of just skipping the draw — that left "dead
            // but still tracked" entries when an UnloadPacket lagged or, in
            // the trap case, never came at all. The next LoadPacket will
            // re-introduce the enemy with corrected HP if the prediction
            // was wrong.
            if (enemy.maxHealth > 0 && enemy.health <= 0) {
                gameState.enemies.delete(id);
                continue;
            }
            if (blindCull(enemy.pos.x, enemy.pos.y)) continue;
            const r = this._acquireSortRec();
            r.type = 2; r.data = enemy; r.id = id;
            r.y = enemy.pos.y + (enemy.size || 32);
            buf.push(r);
        }
        for (const [id, player] of gameState.players) {
            const r = this._acquireSortRec();
            r.type = 3; r.data = player; r.id = id;
            r.y = player.pos.y + (player.size || 32);
            buf.push(r);
        }
        buf.sort(GameRenderer.SORT_BY_Y);

        // Render each entity into its pooled container. The pool key is built
        // from the Map iteration key (ent.id), not from data.id — they only
        // sometimes match (lootContainers is keyed by lootContainerId, not
        // by an `id` property). The pool entry is acquired here so the same
        // key is guaranteed during re-add below.
        for (const ent of buf) {
            const hasOutlines = ent.type === 2 || ent.type === 3;
            const key = ent.type === 0 ? 'l:' + ent.id
                      : ent.type === 1 ? 'po:' + ent.id
                      : ent.type === 2 ? 'e:' + ent.id
                      : 'p:' + ent.id;
            const e = this._acquireEntity(key, hasOutlines);
            if (ent.type === 0) this.renderLootContainer(ent.data, angle, gameState, e);
            else if (ent.type === 1) this.renderPortal(ent.data, angle, gameState, e);
            else if (ent.type === 2) this.renderEnemy(ent.data, angle, gameState, e);
            else if (ent.type === 3) this.renderPlayer(ent.data, angle, ent.id === gameState.playerId, gameState, e);
        }

        // Re-order entityLayer children in y-sorted order. removeChildren
        // unparents but does NOT destroy — cheap. We then re-add visible
        // pooled containers in sorted order, followed by bullet pool sprites.
        this.entityLayer.removeChildren();
        for (const ent of buf) {
            const key = ent.type === 0 ? 'l:' + ent.id
                      : ent.type === 1 ? 'po:' + ent.id
                      : ent.type === 2 ? 'e:' + ent.id
                      : 'p:' + ent.id;
            const e = this._entityPool.get(key);
            if (e && e.bb.visible) this.entityLayer.addChild(e.bb);
        }

        // Render bullets via the persistent bullet sprite pool. Sprites stay
        // alive across frames; we just toggle .visible and update tex/pos/rot.
        // Replaces the old per-frame `new PIXI.Sprite()` per visible bullet.
        if (!this._bulletTexCache) this._bulletTexCache = {};
        const screenW = this.app.screen.width, screenH = this.app.screen.height;
        const cullMargin = angle !== 0 ? 256 : 64;
        const camX = gameState.cameraX * SCALE, camY = gameState.cameraY * SCALE;
        const halfW = screenW / 2 + cullMargin, halfH = screenH / 2 + cullMargin;
        const MAX_RENDERED_BULLETS = Math.min(this._bulletPool.length, 200);
        const hideOtherPlayerBullets = !!(gameState.settings
                && gameState.settings.graphics
                && gameState.settings.graphics.hideOtherPlayerBullets);
        const localPlayerId = gameState.playerId;

        // Reset fallback graphics in place — no allocation.
        const bulletGfx = this._bulletFallbackGfx;
        bulletGfx.clear();
        let bulletCount = 0;

        // drawBullet returns true if the slot was consumed (so we count it
        // toward the cap), false if the bullet was off-screen / hidden.
        const drawBullet = (id, bullet) => {
            if (bulletCount >= MAX_RENDERED_BULLETS) return false;

            if (hideOtherPlayerBullets && bullet.flags
                    && bullet.flags.includes(ProjectileFlag.PLAYER_PROJECTILE)) {
                const isMine = bullet._predicted
                        || (bullet.srcEntityId !== undefined && bullet.srcEntityId === localPlayerId);
                if (!isMine) return false;
            }

            const sx = bullet.pos.x * SCALE;
            const sy = bullet.pos.y * SCALE;
            if (Math.abs(sx - camX) > halfW || Math.abs(sy - camY) > halfH) return false;
            // BLIND cull — bullets outside the tunnel-vision radius vanish.
            // Own-player bullets are exempt so the player can still see what
            // they're firing.
            if (isBlind && (!bullet._predicted)
                    && (bullet.srcEntityId === undefined || bullet.srcEntityId !== localPlayerForBlind.id)) {
                const dx = bullet.pos.x - blindPx, dy = bullet.pos.y - blindPy;
                if (dx * dx + dy * dy > BLIND_RADIUS_SQ) return false;
            }

            const size = (bullet.size || 4) * SCALE;
            const projGroup = gameState.projectileGroups[bullet.projectileId];
            let tex = null;
            if (projGroup && projGroup.spriteKey) {
                const sw = projGroup.spriteSize || BASE_SPRITE_SIZE;
                const sh = projGroup.spriteHeight || sw;
                const cacheKey = projGroup.spriteKey + ':' + (projGroup.row||0) + ':' + (projGroup.col||0) + ':' + sw + 'x' + sh;
                if (!(cacheKey in this._bulletTexCache)) {
                    this._bulletTexCache[cacheKey] = this.getRegion(
                        projGroup.spriteKey, projGroup.col || 0, projGroup.row || 0, sw, sh);
                }
                tex = this._bulletTexCache[cacheKey];
            }

            if (tex) {
                const spr = this._bulletPool[bulletCount++];
                if (spr.texture !== tex) spr.texture = tex;
                spr.x = sx + size / 2;
                spr.y = sy + size / 2;
                spr.width = size; spr.height = size;
                const tfAngle = Math.PI / 2;
                const angleOffset = projGroup ? parseAngleTemplate(projGroup.angleOffset) : 0;
                // "spinning" projectile groups (shurikens) override the
                // flight-angle rotation with a continuous time-based spin so
                // the sprite reads as a thrown blade rather than a static
                // pointing arrow. Spin rate is ~6 rad/s (a hair under one
                // rev/sec) which feels fast enough to read as motion without
                // stuttering at 60fps.
                if (projGroup && projGroup.spinning) {
                    spr.rotation = (Date.now() * 0.006) % (Math.PI * 2);
                } else {
                    spr.rotation = -bullet.angle + tfAngle + (angleOffset > 0 ? angleOffset : 0);
                }
                spr.visible = true;
                this.bulletLayer.addChild(spr);
            } else {
                bulletGfx.beginFill(0xffff80);
                bulletGfx.drawCircle(sx + size / 2, sy + size / 2, size / 3);
                bulletGfx.endFill();
            }
            return true;
        };

        // Two-pass render so the player's own bullets are NEVER crowded out
        // of the 200-slot render cap by hundreds of enemy bullets — without
        // this, when 200+ enemy bullets land in the bullets Map before the
        // player shoots, predicted player bullets sit at index 201+ and
        // never render. Pass 1: player projectiles (predicted + own). Pass 2:
        // everything else, fills remaining slots.
        for (const [id, bullet] of gameState.bullets) {
            if (bulletCount >= MAX_RENDERED_BULLETS) break;
            const isPlayerBullet = bullet._predicted
                    || (bullet.flags && bullet.flags.includes(ProjectileFlag.PLAYER_PROJECTILE));
            if (!isPlayerBullet) continue;
            drawBullet(id, bullet);
        }
        for (const [id, bullet] of gameState.bullets) {
            if (bulletCount >= MAX_RENDERED_BULLETS) break;
            const isPlayerBullet = bullet._predicted
                    || (bullet.flags && bullet.flags.includes(ProjectileFlag.PLAYER_PROJECTILE));
            if (isPlayerBullet) continue;
            drawBullet(id, bullet);
        }
        // Hide the unused tail of the bullet pool.
        for (let i = bulletCount; i < this._bulletPool.length; i++) {
            const s = this._bulletPool[i];
            if (s.visible) s.visible = false;
        }
        // Add the fallback graphics if it has anything to draw this frame.
        // Same unfiltered bulletLayer as the sprite bullets — FXAA would
        // halo the simple yellow circles drawn here too.
        if (bulletGfx.geometry.graphicsData.length > 0) {
            this.bulletLayer.addChild(bulletGfx);
        }

        // Reap entity pool: hide entries not seen this frame, periodic prune.
        this._reapEntityPool(false);
    }

    renderPlayer(player, angle, isLocal, gameState, e) {
        const collisionSize = (player.size || PLAYER_SIZE) * SCALE;
        // Scale visual size proportionally with collision size so /size
        // resizes the rendered character. Default 28→32 ratio (1.143×) is
        // preserved when player.size is at its baseline.
        const sizeScale = (player.size || PLAYER_SIZE) / PLAYER_SIZE;
        const size = PLAYER_RENDER_SIZE * sizeScale * SCALE;
        const renderOffset = (size - collisionSize) / 2;
        const px = isLocal && player._renderX !== undefined ? player._renderX : player.pos.x;
        const py = isLocal && player._renderY !== undefined ? player._renderY : player.pos.y;
        const smX = isLocal ? (player._smoothX || 0) * SCALE : 0;
        const smY = isLocal ? (player._smoothY || 0) * SCALE : 0;
        // World-pixel position (worldLayer handles camera offset + rotation)
        const sx = px * SCALE - renderOffset + smX;
        const sy = py * SCALE - renderOffset + smY;

        // Animation-driven sprite selection
        const classId = player.classId || 0;
        const animDef = gameState.animations?.[`player:${classId}`];
        let sheetKey, frameCol, row;

        if (animDef) {
            sheetKey = animDef.spriteKey.replace('.png', '');
            const isMoving = Math.abs(player.dx || 0) > 0.1 || Math.abs(player.dy || 0) > 0.1;
            const isVertical = Math.abs(player.dy || 0) > Math.abs(player.dx || 0);
            const isBack = isVertical && (player.dy || 0) < 0;
            let animName;
            // Attack animation: local player uses aim direction, other players
            // use their movement direction to pick attack_side/down/up.
            const remoteAttacking = !isLocal && player.attacking && player.attackUntil > performance.now();
            if (isLocal && gameState.shootingAnim) {
                animName = gameState.shootingAnim;
            } else if (remoteAttacking) {
                // Other player is firing — pick attack anim from their velocity direction
                animName = isVertical ? (isBack ? 'attack_up' : 'attack_down') : 'attack_side';
            } else if (isMoving) {
                animName = isVertical ? (isBack ? 'walk_back' : 'walk_front') : 'walk_side';
            } else {
                animName = isVertical ? (isBack ? 'idle_back' : 'idle_front') : 'idle_side';
            }
            const isAttacking = (isLocal && gameState.shootingAnim) || remoteAttacking;
            const anim = animDef.animations[animName] || animDef.animations['idle_side'];
            const frames = anim.frames;
            let fIdx;
            if (isAttacking) {
                fIdx = (isLocal ? gameState.attackFrame : (player.animFrame || 0)) % frames.length;
            } else if (isMoving) {
                fIdx = player.animFrame % frames.length;
            } else {
                fIdx = 0;
            }
            const _f = frames[fIdx];
            row = _f.row;
            frameCol = _f.col;
            // Per-frame width/height override → set override → sheet default.
            // Lets a wide attack frame extend past the body cell without
            // re-exporting the sheet. Captured here so the draw block below
            // can scale the rendered sprite proportionally.
            var _setFrameW = anim.spriteWidth  > 0 ? anim.spriteWidth  : 0;
            var _setFrameH = anim.spriteHeight > 0 ? anim.spriteHeight : 0;
            var _frameW    = _f.spriteWidth    > 0 ? _f.spriteWidth    : 0;
            var _frameH    = _f.spriteHeight   > 0 ? _f.spriteHeight   : 0;
        } else {
            // Legacy fallback
            const sheetIdx = Math.floor(classId / 3);
            const localRow = (classId % 3) * 4;
            sheetKey = `rotmg-classes-${sheetIdx}`;
            const isMoving = Math.abs(player.dx || 0) > 0.1 || Math.abs(player.dy || 0) > 0.1;
            frameCol = isMoving ? player.animFrame : 0;
            row = localRow;
        }

        // Check if player is wading through a slowing tile (water/lava)
        const wading = this._isEntityOnSlowTile(player, gameState);
        // When wading, clip bottom 30% of sprite to simulate legs submerged
        const wadingClip = wading ? 0.30 : 0;
        const visibleHeight = size * (1 - wadingClip);

        // Pool entry passed in by renderEntities (acquired with the correct
        // Map key). Children persist across frames.
        const bb = e.bb;
        bb.position.set(Math.round(sx + size / 2), Math.round(sy + size / 2));
        bb.rotation = -angle;
        const lx = -size / 2, ly = -size / 2;

        // Circular ground shadow — only redraw when size changes.
        if (e.shadowKind !== 'pe' || e.cachedShadowSize !== size) {
            e.shadow.clear();
            e.shadow.beginFill(0x000000, 0.3);
            e.shadow.drawEllipse(0, size / 2 + size * 0.08, size * 0.4, size * 0.12);
            e.shadow.endFill();
            e.shadowKind = 'pe';
            e.cachedShadowSize = size;
        }

        const cellW = animDef?.spriteSize || BASE_SPRITE_SIZE;
        const cellH = animDef?.spriteHeight || cellW;
        // Resolve frame slice size with the documented fallback chain:
        //   frame → set → sheet-default (cellW/cellH).
        // _setFrameW/H and _frameW/H are filled in by the data-driven branch
        // above; legacy fallback path leaves them 0 so we use cellW/cellH.
        const fw = (typeof _frameW === 'number' && _frameW > 0) ? _frameW
                : ((typeof _setFrameW === 'number' && _setFrameW > 0) ? _setFrameW : cellW);
        const fh = (typeof _frameH === 'number' && _frameH > 0) ? _frameH
                : ((typeof _setFrameH === 'number' && _setFrameH > 0) ? _setFrameH : cellH);
        const drawW = size * (fw / cellW);
        const drawH = size * (fh / cellH);
        const playerDyeId = isLocal ? (gameState.dyeId || player.dyeId || 0) : (player.dyeId || 0);
        const tex = playerDyeId
            ? this.getDyedRegion(sheetKey, classId, frameCol, row, fw, fh, playerDyeId, gameState, cellW, cellH)
            : this.getRegion(sheetKey, frameCol, row, fw, fh, cellW, cellH);
        if (tex) {
            const flipX = player.facing === 'left';
            const spr = e.body;
            if (e.cachedTex !== tex) { spr.texture = tex; e.cachedTex = tex; }
            // Body anchor: bottom-left of frame stays at (lx, ly + size).
            // Wider frames extend RIGHT in unflipped facing, LEFT when flipped
            // (pure mirror — the mirrored sprite still occupies the body cell
            // bounds horizontally, with extension on the opposite side).
            // Taller frames extend UP from the body bottom.
            const _bodyBottomY = ly + size;
            const sx_unflipped = lx;
            const sx_flipped   = lx + size - drawW;     // shift left so body's mirrored RIGHT edge stays at lx + size
            spr.x = flipX ? sx_flipped : sx_unflipped;
            spr.y = _bodyBottomY - drawH;
            spr.width = drawW; spr.height = drawH;
            // PIXI's width setter PRESERVES the sign of scale.x. So once we
            // mirror the sprite (negative scale.x for flipX), `width = size`
            // does NOT restore positive scale on the next frame — we must
            // do it explicitly. Without this we get a phantom mirrored sprite
            // on the wrong side after the player turns around.
            if (e.cachedFlipX !== flipX) {
                if (flipX) spr.anchor.set(1, 0);
                else       spr.anchor.set(0, 0);
                e.cachedFlipX = flipX;
            }
            spr.scale.x = flipX ? -Math.abs(spr.scale.x) : Math.abs(spr.scale.x);

            // Status-effect tint, only assigned when changed (preserves PIXI batching).
            const effects = isLocal ? gameState.effectIds : (player.effectIds || []);
            let newTint = 0xFFFFFF;
            if (this._hasEffect(effects, StatusEffect.INVINCIBLE))      newTint = 0xFFFFCC;
            else if (this._hasEffect(effects, StatusEffect.ARMOR_BROKEN)) newTint = 0x7060CC;
            else if (this._hasEffect(effects, StatusEffect.PARALYZED))  newTint = 0x888888;
            else if (this._hasEffect(effects, StatusEffect.STUNNED))    newTint = 0x88AACC;
            else if (this._hasEffect(effects, StatusEffect.STASIS))     newTint = 0x333338;
            else if (this._hasEffect(effects, StatusEffect.INVISIBLE))  newTint = 0xCCBB88;
            else if (this._hasEffect(effects, StatusEffect.BERSERK))    newTint = 0xFF6644;
            else if (this._hasEffect(effects, StatusEffect.DAMAGING))   newTint = 0xFFAA66;
            else if (this._hasEffect(effects, StatusEffect.ARMORED))    newTint = 0x8899CC;
            else if (this._hasEffect(effects, StatusEffect.HEALING))    newTint = 0xFF8888;
            else if (this._hasEffect(effects, StatusEffect.SPEEDY))     newTint = 0xBBFF88;
            else if (this._hasEffect(effects, StatusEffect.DAZED))      newTint = 0x9988AA;
            else if (this._hasEffect(effects, StatusEffect.CURSED))     newTint = 0x992255;
            else if (this._hasEffect(effects, StatusEffect.POISONED))   newTint = 0x40CC40;
            if (e.cachedTint !== newTint) { spr.tint = newTint; e.cachedTint = newTint; }

            // Wading: lazy-allocate the mask Graphics once, reuse across frames.
            if (wading) {
                const sinkOffset = size * wadingClip;
                // Sink the body, but preserve the drawH-aware anchor so a
                // tall attack frame doesn't yank the body down too far.
                spr.y = (_bodyBottomY - drawH) + sinkOffset;
                if (!e.mask) {
                    e.mask = new PIXI.Graphics();
                    bb.addChild(e.mask);
                }
                if (e.cachedWading !== size) {
                    e.mask.clear();
                    e.mask.beginFill(0xFFFFFF);
                    e.mask.drawRect(lx - 2, ly, size + 4, size);
                    e.mask.endFill();
                    e.cachedWading = size;
                }
                e.mask.visible = true;
                spr.mask = e.mask;
            } else {
                if (e.mask) e.mask.visible = false;
                spr.mask = null;
                e.cachedWading = null;
            }

            // Update outline sprites (4 cardinal-offset tinted copies).
            // Each outline must use the SAME draw rect + anchor position as
            // the body — otherwise wide/tall attack frames render with the
            // body at its scaled/shifted position but the 4 outlines at the
            // legacy `size × size` rect, painting black silhouette artifacts
            // where the body extension lives. We just mirror spr.x/spr.y/
            // spr.width/spr.height with the +ox/+oy pixel offset added.
            for (let i = 0; i < 4; i++) {
                const ox = OUTLINE_OFFSETS[i][0], oy = OUTLINE_OFFSETS[i][1];
                const ol = e.outlines[i];
                if (ol.texture !== tex) ol.texture = tex;
                ol.width = drawW; ol.height = drawH;
                ol.x = spr.x + ox;
                ol.y = spr.y + oy;
                if (flipX) ol.anchor.set(1, 0);
                else       ol.anchor.set(0, 0);
                ol.scale.x = flipX ? -Math.abs(ol.scale.x) : Math.abs(ol.scale.x);
                ol.mask = wading ? e.mask : null;
                ol.visible = true;
            }
        } else {
            // Texture missing — hide body, hide outlines.
            e.body.visible = false;
            for (let i = 0; i < 4; i++) e.outlines[i].visible = false;
        }
        if (tex) e.body.visible = true;

        // Cast overlay — opaque grey rectangle filling the player sprite
        // bottom→top as the cast advances. Cleared (and removed from the
        // gameState.activeCasts map) when the cast duration elapses, since
        // the server doesn't emit an explicit cast-finish packet.
        const _cast = gameState.activeCasts && gameState.activeCasts[player.playerId];
        if (_cast && _cast.durationMs > 0) {
            const _ce = Date.now() - _cast.startTime;
            if (_ce >= _cast.durationMs) {
                delete gameState.activeCasts[player.playerId];
                if (e.castOverlay) e.castOverlay.visible = false;
            } else {
                const _cp = Math.max(0, Math.min(1, _ce / _cast.durationMs));
                const _ch = size * _cp;
                if (!e.castOverlay) {
                    e.castOverlay = new PIXI.Graphics();
                    bb.addChild(e.castOverlay);
                }
                e.castOverlay.clear();
                e.castOverlay.beginFill(0x000000, 0.55);
                e.castOverlay.drawRect(lx, ly + size - _ch, size, _ch);
                e.castOverlay.endFill();
                e.castOverlay.lineStyle(1.5, 0xc8a86e, 0.85);
                e.castOverlay.drawRect(lx, ly + size - _ch, size, 0);
                e.castOverlay.lineStyle(0);
                e.castOverlay.visible = true;
            }
        } else if (e.castOverlay) {
            e.castOverlay.visible = false;
        }

        // HP and MP bars — lazy-allocate one Graphics, redraw via clear() (no alloc).
        const barWidth = size;
        const barHeight = 4;
        const barGap = 2;
        const barY = ly - barHeight * 2 - barGap - 4;
        const hp = isLocal ? gameState.health : (player.health || 0);
        const maxHp = isLocal ? (gameState.getComputedStats()?.hp || gameState.maxHealth || 100) : (player.maxHealth || 100);
        const mp = isLocal ? gameState.mana : (player.mana || 0);
        const maxMp = isLocal ? (gameState.getComputedStats()?.mp || gameState.maxMana || 100) : (player.maxMana || 100);
        const hpPct = maxHp > 0 ? Math.min(1, hp / maxHp) : 1;
        const mpPct = maxMp > 0 ? Math.min(1, mp / maxMp) : 1;
        if (!e.bars) { e.bars = new PIXI.Graphics(); bb.addChild(e.bars); }
        const bars = e.bars;
        bars.clear();
        bars.beginFill(0x222222, 0.7); bars.drawRect(lx, barY, barWidth, barHeight); bars.endFill();
        bars.beginFill(0x40c040, 0.9); bars.drawRect(lx, barY, barWidth * hpPct, barHeight); bars.endFill();
        bars.beginFill(0x222222, 0.7); bars.drawRect(lx, barY + barHeight + barGap, barWidth, barHeight); bars.endFill();
        bars.beginFill(0x4080e0, 0.9); bars.drawRect(lx, barY + barHeight + barGap, barWidth * mpPct, barHeight); bars.endFill();
        bars.visible = true;

        // Compute the same effective world-space center the sprite renders at,
        // so the (pooled, screen-space) name + status icons stay glued to the
        // sprite. Using raw player.pos.x/y here makes them follow the discrete
        // sim-tick position while the sprite uses the smooth interpolated
        // _renderX/_renderY (+ _smoothX/Y for local-player reconciliation),
        // producing visible drift / "jump back" each tick.
        const ePosX = isLocal && player._renderX !== undefined ? player._renderX : player.pos.x;
        const ePosY = isLocal && player._renderY !== undefined ? player._renderY : player.pos.y;
        const eSmoothX = isLocal ? (player._smoothX || 0) : 0;
        const eSmoothY = isLocal ? (player._smoothY || 0) : 0;
        const halfSize = (player.size || PLAYER_SIZE) / 2;
        const eCxWorld = ePosX + halfSize + eSmoothX;
        const eCyWorld = ePosY + halfSize + eSmoothY;

        // Player name above bars. Render for local player too — admins/mods
        // need to see their own role badge (otherwise they only see the
        // chat color, not their on-character tag).
        // Pooled in _textContainer (screen-space) instead of inside `bb`, so the
        // Text instance survives the per-frame entityLayer destroy and we don't
        // leak <canvas> via PIXI.utils.BaseTextureCache.
        let iconAnchorY = barY - 2;
        {
            const name = player.name || CLASS_NAMES[classId] || 'Player';
            const nameColor = GameRenderer.getNameColorHex(player.chatRole);
            // The original offset was inside the billboarded `bb` whose local Y
            // axis is screen-up, so the same offset applies in screen space.
            const screen = this.worldToScreen(eCxWorld, eCyWorld, gameState);
            const nameText = this._acquireNameText('p:' + String(player.id), name, nameColor);
            nameText.x = screen.x;
            nameText.y = screen.y + (barY - 2);
            iconAnchorY = barY - 18;
        }

        // Status effect icons above health bars / name. Pooled in screen-space.
        const playerEffects = isLocal ? gameState.effectIds : (player.effectIds || []);
        if (playerEffects && playerEffects.length) {
            const sc = this.worldToScreen(eCxWorld, eCyWorld, gameState);
            this._drawStatusIcons(playerEffects, sc.x, sc.y + iconAnchorY);
        }
        // bb is already parented; renderEntities re-orders the entityLayer.
    }

    renderEnemy(enemy, angle, gameState, e) {
        const sx = enemy.pos.x * SCALE;
        const sy = enemy.pos.y * SCALE;
        const size = (enemy.size || PLAYER_SIZE) * SCALE;

        const bb = e.bb;
        bb.position.set(Math.round(sx + size / 2), Math.round(sy + size / 2));
        bb.rotation = -angle;
        const lx = -size / 2, ly = -size / 2;

        const enemyDef = gameState.enemyData[enemy.enemyId];
        let tex = null;
        if (enemyDef && enemyDef.spriteKey) {
            const sw = enemyDef.spriteSize || BASE_SPRITE_SIZE;
            const sh = enemyDef.spriteHeight || sw;
            tex = this.getRegion(enemyDef.spriteKey, enemyDef.col || 0, enemyDef.row || 0, sw, sh);
        }

        // Shadow — redraw only on size change.
        if (e.shadowKind !== 'pe' || e.cachedShadowSize !== size) {
            e.shadow.clear();
            e.shadow.beginFill(0x000000, 0.3);
            e.shadow.drawEllipse(0, size / 2 + size * 0.08, size * 0.4, size * 0.12);
            e.shadow.endFill();
            e.shadowKind = 'pe';
            e.cachedShadowSize = size;
        }

        if (tex) {
            const spr = e.body;
            if (e.cachedTex !== tex) { spr.texture = tex; e.cachedTex = tex; }
            spr.x = lx; spr.y = ly;
            spr.width = size; spr.height = size;

            let newTint = 0xFFFFFF;
            if (enemy.effectIds) {
                if (this._hasEffect(enemy.effectIds, StatusEffect.STASIS))      newTint = 0x333338;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.INVINCIBLE))  newTint = 0xFFFFCC;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.ARMOR_BROKEN)) newTint = 0x7060CC;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.PARALYZED))   newTint = 0x888888;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.STUNNED))     newTint = 0x88AACC;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.DAZED))       newTint = 0x9988AA;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.CURSED))      newTint = 0x992255;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.POISONED))    newTint = 0x40CC40;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.BERSERK))     newTint = 0xFF6644;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.DAMAGING))    newTint = 0xFFAA66;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.ARMORED))     newTint = 0x8899CC;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.SPEEDY))      newTint = 0xBBFF88;
                else if (this._hasEffect(enemy.effectIds, StatusEffect.HEALING))     newTint = 0xFF8888;
            }
            if (e.cachedTint !== newTint) { spr.tint = newTint; e.cachedTint = newTint; }

            // Outline sprites (4 cardinal-offset tinted copies).
            for (let i = 0; i < 4; i++) {
                const ox = OUTLINE_OFFSETS[i][0], oy = OUTLINE_OFFSETS[i][1];
                const ol = e.outlines[i];
                if (ol.texture !== tex) ol.texture = tex;
                ol.x = lx + ox; ol.y = ly + oy;
                ol.width = size; ol.height = size;
                ol.visible = true;
            }
            spr.visible = true;
        } else {
            e.body.visible = false;
            for (let i = 0; i < 4; i++) e.outlines[i].visible = false;
        }

        // Enemy name — pooled (see player-name comment above)
        let enemyIconAnchorY = ly - 2;
        if (enemyDef) {
            const cxWorld = (enemy.pos.x || 0) + (enemy.size || PLAYER_SIZE) / 2;
            const cyWorld = (enemy.pos.y || 0) + (enemy.size || PLAYER_SIZE) / 2;
            const screen = this.worldToScreen(cxWorld, cyWorld, gameState);
            const nameText = this._acquireNameText('e:' + String(enemy.id), enemyDef.name || 'Enemy', 0xff8080);
            nameText.x = screen.x;
            nameText.y = screen.y + (ly - 2);
            enemyIconAnchorY = ly - 18;
        }

        if (enemy.effectIds && enemy.effectIds.length) {
            const cxWorld = (enemy.pos.x || 0) + (enemy.size || PLAYER_SIZE) / 2;
            const cyWorld = (enemy.pos.y || 0) + (enemy.size || PLAYER_SIZE) / 2;
            const sc = this.worldToScreen(cxWorld, cyWorld, gameState);
            this._drawStatusIcons(enemy.effectIds, sc.x, sc.y + enemyIconAnchorY);
        }
    }

    // renderBullet removed — bullets are now batched inline in renderEntities()

    renderLootContainer(loot, angle, gameState, e) {
        const sx = loot.pos.x * SCALE;
        const sy = loot.pos.y * SCALE;
        const fullSize = this.tileSize * SCALE;
        const tier = loot.tier;
        const isChest = loot.isChest || tier === -1;
        const lootDef = gameState?.lootContainerDefs?.[tier];
        const renderFull = lootDef ? lootDef.fullSize : isChest;

        const size = renderFull ? fullSize : fullSize / 2;
        const ox = renderFull ? 0 : fullSize / 4;
        const oy = renderFull ? 0 : fullSize / 4;

        const bb = e.bb;
        bb.position.set(Math.round(sx + ox + size / 2), Math.round(sy + oy + size / 2));
        bb.rotation = -angle;
        const lx = -size / 2, ly = -size / 2;

        if (e.shadowKind !== 'l' || e.cachedShadowSize !== size) {
            e.shadow.clear();
            e.shadow.beginFill(0x000000, 0.3);
            e.shadow.drawEllipse(0, size / 2 + size * 0.08, size * 0.35, size * 0.1);
            e.shadow.endFill();
            e.shadowKind = 'l';
            e.cachedShadowSize = size;
        }

        let tex = null;
        if (lootDef) {
            const lsw = lootDef.spriteSize || BASE_SPRITE_SIZE;
            const lsh = lootDef.spriteHeight || lsw;
            tex = this.getRegion(lootDef.spriteKey.replace('.png', ''), lootDef.col, lootDef.row, lsw, lsh);
        } else if (isChest) {
            tex = this.getRegion('rotmg-projectiles', 2, 0, BASE_SPRITE_SIZE, BASE_SPRITE_SIZE);
        } else {
            const col = (tier >= 0 && tier < 5) ? tier : 0;
            tex = this.getRegion('rotmg-misc', col, 9, BASE_SPRITE_SIZE, BASE_SPRITE_SIZE);
        }

        if (tex) {
            const spr = e.body;
            if (e.cachedTex !== tex) { spr.texture = tex; e.cachedTex = tex; }
            spr.x = lx; spr.y = ly;
            spr.width = size; spr.height = size;
            spr.visible = true;
        } else {
            e.body.visible = false;
        }
    }

    renderPortal(portal, angle, gameState, e) {
        const sx = portal.pos.x * SCALE;
        const sy = portal.pos.y * SCALE;
        const size = this.tileSize * SCALE;

        const bb = e.bb;
        bb.position.set(Math.round(sx + size / 2), Math.round(sy + size / 2));
        bb.rotation = -angle;
        const lx = -size / 2, ly = -size / 2;

        const portalDef = gameState ? gameState.portalData[portal.portalId] : null;
        let tex = null;
        if (portalDef && portalDef.spriteKey) {
            const sw = portalDef.spriteSize || BASE_SPRITE_SIZE;
            const sh = portalDef.spriteHeight || sw;
            tex = this.getRegion(portalDef.spriteKey, portalDef.col || 0,
                                 portalDef.row || 0, sw, sh);
        }

        if (e.shadowKind !== 'po' || e.cachedShadowSize !== size) {
            e.shadow.clear();
            e.shadow.beginFill(0x000000, 0.3);
            e.shadow.drawEllipse(0, size / 2 + size * 0.08, size * 0.4, size * 0.12);
            e.shadow.endFill();
            e.shadowKind = 'po';
            e.cachedShadowSize = size;
        }

        if (tex) {
            const spr = e.body;
            if (e.cachedTex !== tex) { spr.texture = tex; e.cachedTex = tex; }
            spr.x = lx; spr.y = ly;
            spr.width = size; spr.height = size;
            spr.visible = true;
        } else {
            e.body.visible = false;
        }
    }

    renderHealthBars(gameState, angle) {
        this.healthBarGraphics.clear();

        for (const [id, enemy] of gameState.enemies) {
            if (enemy.maxHealth <= 0) continue;
            const size = (enemy.size || PLAYER_SIZE) * SCALE;
            // Convert world position to screen position for unrotated UI layer
            const screen = this.worldToScreen(
                enemy.pos.x + (enemy.size || PLAYER_SIZE) / 2,
                enemy.pos.y + (enemy.size || PLAYER_SIZE) / 2,
                gameState
            );
            const barW = size;
            const barH = 4;
            const barX = screen.x - barW / 2;
            const barY = screen.y + size / 2 + 2;

            const pct = Math.max(0, enemy.health / enemy.maxHealth);

            this.healthBarGraphics.beginFill(0x333333);
            this.healthBarGraphics.drawRect(barX, barY, barW, barH);
            this.healthBarGraphics.endFill();

            this.healthBarGraphics.beginFill(pct > 0.5 ? 0x40c040 : pct > 0.25 ? 0xc0c040 : 0xc04040);
            this.healthBarGraphics.drawRect(barX, barY, barW * pct, barH);
            this.healthBarGraphics.endFill();
        }
    }

    /**
     * Draws an armed snare ring with inward-pointing teeth — used by both
     * trap cases (placed-after-throw and standalone). Distinct from a plain
     * heal/buff ring because the inward teeth read as "jaws ready to snap".
     */
    _drawSnareRing(g, sx, sy, r, elapsed, progress, tierColor, alpha) {
        const pulse = 0.7 + 0.3 * Math.sin(elapsed * 0.004);
        const fadeAlpha = progress > 0.85 ? (1.0 - progress) / 0.15 : 1.0;
        const a = fadeAlpha * pulse * alpha;
        const innerR = r * 0.7;

        // Filled body — darker tier wash so the jaws POP against it.
        g.beginFill(tierColor, fadeAlpha * 0.22);
        g.drawCircle(sx, sy, r);
        g.endFill();
        g.beginFill(0x000000, fadeAlpha * 0.18);
        g.drawCircle(sx, sy, innerR);
        g.endFill();

        // Bold double outer ring — chunky tier-coloured + bright white.
        g.lineStyle(6, tierColor, a * 0.95);
        g.drawCircle(sx, sy, r);
        g.lineStyle(3, 0xffffff, a * 0.9);
        g.drawCircle(sx, sy, r * 0.97);
        // Inner snare ring — warm amber so it always reads as "trap"
        // regardless of the tier-tinted outer.
        g.lineStyle(2, 0xffaa44, a * 0.85);
        g.drawCircle(sx, sy, innerR);
        g.lineStyle(0);

        // INWARD-facing snare teeth. Each tooth's two base vertices sit on
        // the outer ring at offset angles, with the tip pointing radially
        // inward toward the center — gives the unmistakable look of jaws
        // closing around the trigger area. Slow rotation animates them.
        const teethCount = 14;
        const baseHalfAng = (Math.PI / teethCount) * 0.7;
        const tipDepth = Math.max(14, r * 0.18);
        const rot = elapsed * 0.0015;
        for (let i = 0; i < teethCount; i++) {
            const ang = (i / teethCount) * Math.PI * 2 + rot;
            const baseR = r * 0.99;
            const tipR = r - tipDepth;
            // Two base points on the outer ring
            const b1x = sx + Math.cos(ang - baseHalfAng) * baseR;
            const b1y = sy + Math.sin(ang - baseHalfAng) * baseR;
            const b2x = sx + Math.cos(ang + baseHalfAng) * baseR;
            const b2y = sy + Math.sin(ang + baseHalfAng) * baseR;
            // Tip pointing INWARD
            const tx = sx + Math.cos(ang) * tipR;
            const ty = sy + Math.sin(ang) * tipR;
            // Outer tier-coloured halo for the tooth
            g.beginFill(tierColor, a * 0.55);
            g.drawPolygon([
                sx + Math.cos(ang - baseHalfAng) * (baseR + 4),
                sy + Math.sin(ang - baseHalfAng) * (baseR + 4),
                tx, ty,
                sx + Math.cos(ang + baseHalfAng) * (baseR + 4),
                sy + Math.sin(ang + baseHalfAng) * (baseR + 4)
            ]);
            g.endFill();
            // Bright white tooth body
            g.beginFill(0xffeecc, a * 0.95);
            g.drawPolygon([b1x, b1y, tx, ty, b2x, b2y]);
            g.endFill();
            // Dark tip point — sharper read
            g.beginFill(0x442200, a * 0.85);
            g.drawCircle(tx, ty, 1.6);
            g.endFill();
        }

        // Center trigger marker — pulsing tier-coloured dot + white core
        const corePulse = 0.6 + 0.4 * Math.sin(elapsed * 0.012);
        g.beginFill(tierColor, a * 0.7 * corePulse);
        g.drawCircle(sx, sy, 6);
        g.endFill();
        g.beginFill(0xffffff, a * 0.95);
        g.drawCircle(sx, sy, 3);
        g.endFill();

        // Faint danger-zone diagonal lines crossing through the center —
        // makes the trigger area pop more on busy tile backgrounds.
        g.lineStyle(2, 0xffaa44, a * 0.55);
        g.moveTo(sx - innerR * 0.55, sy - innerR * 0.55);
        g.lineTo(sx + innerR * 0.55, sy + innerR * 0.55);
        g.moveTo(sx + innerR * 0.55, sy - innerR * 0.55);
        g.lineTo(sx - innerR * 0.55, sy + innerR * 0.55);
        g.lineStyle(0);
    }

    renderVisualEffects(gameState, angle) {
        // Persistent FX graphics — clear in place each frame instead of
        // allocating a fresh Graphics object. Always clear, even when no
        // effects exist this frame, otherwise last-frame draws would linger.
        const g = this._fxGraphics;
        g.clear();
        // Hide all FX sprites at the start of the frame. Handlers below
        // claim sprites by index as needed; anything not claimed stays
        // invisible. Sprites stay parented so we don't pay the addChild
        // cost every frame.
        let fxSpriteCount = 0;
        for (let i = 0; i < this._fxSpritePool.length; i++) this._fxSpritePool[i].visible = false;
        const claimFxSprite = () => {
            if (fxSpriteCount >= this._fxSpritePool.length) return null;
            const s = this._fxSpritePool[fxSpriteCount++];
            // Sprites stay permanently parented to uiLayer (see ctor). We
            // just toggle .visible each frame to claim/release.
            s.visible = true;
            return s;
        };
        // Shuriken sprite cache — keyed by tier 0..5 = col 10..15 on row 16
        // of openrealm-items.png. Identical to the bullet renderer's cache
        // pattern; the texture is shared so we don't keep extracting it.
        const shurikenTex = (tier) => {
            const col = 10 + Math.max(0, Math.min(5, tier|0));
            const cacheKey = 'shuriken:' + col;
            if (!(cacheKey in this._bulletTexCache)) {
                this._bulletTexCache[cacheKey] = this.getRegion(
                    'openrealm-items.png', col, 16, 8, 8);
            }
            return this._bulletTexCache[cacheKey];
        };
        if (!gameState.visualEffects || gameState.visualEffects.length === 0) return;
        // For "persistent-refresh" effects (blade orbit, blade blender) the
        // server emits a fresh packet every ~250ms while the ability is
        // active. Each packet has its own duration + start time, so without
        // a dedupe the renderer paints them all on top of each other at
        // different orbit phases (flicker / jitter). We only want the
        // NEWEST of each persistent type to actually render.
        const PERSISTENT_TYPES = new Set([46, 47]);
        const newestByType = new Map();
        for (const fx of gameState.visualEffects) {
            if (!PERSISTENT_TYPES.has(fx.type)) continue;
            const cur = newestByType.get(fx.type);
            if (!cur || fx.startTime > cur.startTime) newestByType.set(fx.type, fx);
        }
        const now = Date.now();

        // Tier-color palette: T0 white → T6 purple. Used by tiered ability
        // effects (priest heal, necro skull, scepter lightning, poison,
        // trap, plus the four class-cast visuals) so a teammate's loot tier
        // is readable from across the screen.
        const TIER_COLORS = GameRenderer.TIER_COLORS;

        for (const fx of gameState.visualEffects) {
            // Skip duplicate persistent effects — only the newest of each
            // type renders, computed above. Without this guard the previous
            // packet keeps painting its blades at the wrong orbit phase
            // until its duration expires, layering on top of the current
            // packet and making the visual stutter.
            if (PERSISTENT_TYPES.has(fx.type) && newestByType.get(fx.type) !== fx) continue;
            const elapsed = now - fx.startTime;
            const progress = Math.min(elapsed / fx.duration, 1.0);
            const alpha = 1.0 - progress; // fade out over duration
            const screen = this.worldToScreen(fx.x, fx.y, gameState);
            const sx = screen.x;
            const sy = screen.y;
            const r = fx.radius * SCALE;
            // Raw tier preserved BEFORE clamping — boss scripts (e.g.
            // Enemy26 grenade) pass tier=10 as a sentinel to opt into a
            // separate red "boss" palette in case 4 / case 5. Without
            // this, the clamp stripped 10 → 6 and the boss grenade
            // rendered as the standard green poison vial.
            const rawTier = fx.tier | 0;
            const tier = Math.max(0, Math.min(6, rawTier));
            const tierColor = TIER_COLORS[tier];

            switch (fx.type) {
                case 0: { // HEAL_RADIUS — full-throated priest tome blast
                    // Expanding ring grows fast then settles, with a
                    // tier-coloured outer halo so a T6 tome looks visibly
                    // different from a T0. Multi-layer ring + filled body
                    // + cross beams + shimmer particles + bright core.
                    const ringR = r * (0.4 + progress * 0.6);
                    // Soft outer halo in tier colour — biggest visual cue
                    g.beginFill(tierColor, alpha * 0.18);
                    g.drawCircle(sx, sy, ringR * 1.15);
                    g.endFill();
                    // Inner translucent green body — preserves the "heal" feel
                    g.beginFill(0x60ff60, alpha * 0.22);
                    g.drawCircle(sx, sy, ringR);
                    g.endFill();
                    // Three concentric rings: tier-coloured outer, bright
                    // green mid, white inner. Read as a "shockwave of light".
                    g.lineStyle(5, tierColor, alpha * 0.85);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(3, 0x80ff80, alpha * 0.95);
                    g.drawCircle(sx, sy, ringR * 0.92);
                    g.lineStyle(2, 0xffffff, alpha * 0.85);
                    g.drawCircle(sx, sy, ringR * 0.82);
                    g.lineStyle(0);
                    // Cross beams — cardinal sparkle lines pulsing outward
                    const beamLen = ringR * 0.55;
                    const beamAlpha = alpha * 0.6 * (0.5 + 0.5 * Math.sin(elapsed * 0.012));
                    g.lineStyle(3, 0xffffff, beamAlpha);
                    for (let b = 0; b < 4; b++) {
                        const a = b * (Math.PI / 2) + elapsed * 0.003;
                        g.moveTo(sx + Math.cos(a) * (ringR * 0.2), sy + Math.sin(a) * (ringR * 0.2));
                        g.lineTo(sx + Math.cos(a) * (ringR * 0.2 + beamLen), sy + Math.sin(a) * (ringR * 0.2 + beamLen));
                    }
                    g.lineStyle(0);
                    // Shimmer particles — 16 of them, rotating, with tier-
                    // coloured halo + white core for that "magic sparkle"
                    const particles = 16;
                    for (let i = 0; i < particles; i++) {
                        const a = (i / particles) * Math.PI * 2 + elapsed * 0.005;
                        const pr = ringR * (0.85 + 0.1 * Math.sin(elapsed * 0.008 + i));
                        const px = sx + Math.cos(a) * pr;
                        const py = sy + Math.sin(a) * pr;
                        g.beginFill(tierColor, alpha * 0.55);
                        g.drawCircle(px, py, 6);
                        g.endFill();
                        g.beginFill(0xffffff, alpha * 0.95);
                        g.drawCircle(px, py, 2.5);
                        g.endFill();
                    }
                    // Rising sparks — 8 small dots that drift upward over
                    // the duration, giving the effect vertical motion.
                    for (let i = 0; i < 8; i++) {
                        const seed = i * 0.7;
                        const driftA = (seed * 1.3) % (Math.PI * 2);
                        const lift = 24 + 60 * progress + (i & 1) * 8;
                        const sxi = sx + Math.cos(driftA) * (ringR * 0.4);
                        const syi = sy + Math.sin(driftA) * (ringR * 0.2) - lift;
                        g.beginFill(0xc0ffc0, alpha * 0.8);
                        g.drawCircle(sxi, syi, 3);
                        g.endFill();
                    }
                    // Bright pulsing core
                    const corePulse = 0.6 + 0.4 * Math.sin(elapsed * 0.02);
                    g.beginFill(0xffffff, alpha * 0.85 * corePulse);
                    g.drawCircle(sx, sy, ringR * 0.16);
                    g.endFill();
                    g.beginFill(tierColor, alpha * 0.5 * corePulse);
                    g.drawCircle(sx, sy, ringR * 0.28);
                    g.endFill();
                    break;
                }

                case 45: { // SOUL_VORTEX — Necromancer ult: swirling drain vortex
                    // Persistent ground field. Rendered as a swirling violet
                    // disc with inward-spiraling soul-streamers and floating
                    // ember motes — reads as "souls being pulled to the
                    // center". Refreshed by the server per-tick so the
                    // animation runs smoothly for the full 10s lifetime.
                    const violet   = 0x8030c0;
                    const crimson  = 0xc01040;
                    const wisp     = 0xff80ff;
                    const dark     = 0x200818;
                    // Ground halo + outer boundary ring
                    g.beginFill(dark, alpha * 0.55);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.beginFill(violet, alpha * 0.25);
                    g.drawCircle(sx, sy, r * 0.92);
                    g.endFill();
                    g.lineStyle(3, crimson, alpha * 0.9);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(2, violet, alpha * 0.85);
                    g.drawCircle(sx, sy, r * 0.78);
                    g.lineStyle(0);
                    // Three spiraling arms drawn as chained line segments.
                    // Each arm spirals inward from the rim to the center,
                    // rotated by elapsed time so the whole vortex churns.
                    const arms = 3;
                    const segs = 28;
                    const rotSpeed = 0.006;
                    for (let arm = 0; arm < arms; arm++) {
                        const armOff = (arm / arms) * Math.PI * 2;
                        g.lineStyle(3, wisp, alpha * 0.95);
                        let prevX, prevY;
                        for (let s = 0; s <= segs; s++) {
                            const t = s / segs;                    // 0 (rim) → 1 (center)
                            const rr = r * (1 - t * 0.95) + 2;
                            const a = armOff + t * Math.PI * 2.8 + elapsed * rotSpeed;
                            const px = sx + Math.cos(a) * rr;
                            const py = sy + Math.sin(a) * rr;
                            if (s > 0) {
                                g.moveTo(prevX, prevY);
                                g.lineTo(px, py);
                            }
                            prevX = px; prevY = py;
                        }
                        // Darker trailing edge for depth
                        g.lineStyle(2, crimson, alpha * 0.7);
                        for (let s = 0; s <= segs; s++) {
                            const t = s / segs;
                            const rr = r * (1 - t * 0.95) + 2;
                            const a = armOff + t * Math.PI * 2.8 + elapsed * rotSpeed - 0.18;
                            const px = sx + Math.cos(a) * rr;
                            const py = sy + Math.sin(a) * rr;
                            if (s > 0) {
                                g.moveTo(prevX, prevY);
                                g.lineTo(px, py);
                            }
                            prevX = px; prevY = py;
                        }
                        g.lineStyle(0);
                    }
                    // Drifting soul motes — small wisps that orbit and pulse
                    const motes = 14;
                    for (let i = 0; i < motes; i++) {
                        const seed = i * 0.421 + 0.137;
                        const phase = (progress * 1.2 + seed) % 1.0;
                        const moteA = Math.sin(phase * Math.PI) * alpha;
                        if (moteA <= 0.05) continue;
                        const orbA = seed * Math.PI * 2 + elapsed * 0.004 + phase * 2;
                        const orbR = r * (0.15 + 0.7 * ((seed * 17) % 1)) * (1 - phase * 0.4);
                        const mx = sx + Math.cos(orbA) * orbR;
                        const my = sy + Math.sin(orbA) * orbR;
                        g.beginFill(violet, moteA * 0.8);
                        g.drawCircle(mx, my, 5);
                        g.endFill();
                        g.beginFill(wisp, moteA);
                        g.drawCircle(mx, my, 2.2);
                        g.endFill();
                    }
                    // Bright core — the "sink" everything spirals into
                    g.beginFill(crimson, alpha * 0.8);
                    g.drawCircle(sx, sy, 9);
                    g.endFill();
                    g.beginFill(wisp, alpha);
                    g.drawCircle(sx, sy, 4);
                    g.endFill();
                    break;
                }

                case 46: { // BLADE_ORBIT — 4 shurikens spinning around the player
                    // Four real shuriken sprites (items 298-303 keyed by
                    // tier) orbit the caster 90° apart. Rotation phase is
                    // driven by the wall-clock `now`, NOT `elapsed`, so each
                    // refresh packet picks up the SAME phase the previous
                    // one ended at — blades sweep continuously instead of
                    // resetting every 250ms. Constant alpha (1.0) keeps the
                    // visual from fading mid-orbit; the dedupe-by-newest
                    // guard above prevents stale packets from over-drawing.
                    const orbitTex = shurikenTex(fx.tier);
                    if (orbitTex) {
                        const orbitR = Math.max(36, r);
                        const SPR_SIZE = 22 * SCALE;
                        const orbitSpeed = 0.0028; // ~1 rev / 2.3s
                        const spinSpeed  = 0.012;  // ~2 rev/s self
                        for (let i = 0; i < 4; i++) {
                            const spr = claimFxSprite();
                            if (!spr) break;
                            if (spr.texture !== orbitTex) spr.texture = orbitTex;
                            const orbA = (i / 4) * Math.PI * 2 + now * orbitSpeed;
                            spr.x = sx + Math.cos(orbA) * orbitR;
                            spr.y = sy + Math.sin(orbA) * orbitR;
                            spr.width = SPR_SIZE;
                            spr.height = SPR_SIZE;
                            spr.rotation = now * spinSpeed + i * 0.7;
                            spr.alpha = 1.0;
                        }
                    }
                    break;
                }

                case 47: { // BLADE_BLENDER — spiraling shuriken field DoT
                    // Death Blossom ult: 9 real shuriken sprites following an
                    // Archimedean spiral that rotates over time. Phase driven
                    // by wall-clock so the spiral keeps sweeping uninterrupted
                    // across the server's refresh packets. Ring + halo alpha
                    // stay tied to the packet so the field visibly fades out
                    // when the ability ends.
                    g.beginFill(0x100808, alpha * 0.45);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, 0xc02030, alpha * 0.6);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    const blenderTex = shurikenTex(fx.tier);
                    if (blenderTex) {
                        const blades = 9;
                        const SPR_SIZE = 20 * SCALE;
                        const spiralTurns = 1.4;
                        const rotPhase  = now * 0.0018;
                        const spinPhase = now * 0.010;
                        for (let i = 0; i < blades; i++) {
                            const spr = claimFxSprite();
                            if (!spr) break;
                            if (spr.texture !== blenderTex) spr.texture = blenderTex;
                            const t = (i + 1) / (blades + 1);
                            const rr = r * (0.15 + 0.85 * t);
                            const a = rotPhase + t * Math.PI * 2 * spiralTurns;
                            spr.x = sx + Math.cos(a) * rr;
                            spr.y = sy + Math.sin(a) * rr;
                            spr.width = SPR_SIZE;
                            spr.height = SPR_SIZE;
                            spr.rotation = spinPhase + i * 0.9;
                            spr.alpha = 1.0;
                        }
                    }
                    break;
                }

                case 48: { // REALITY_TEAR — Sorcerer ult: a jagged void rift
                    // Three layered visuals stack:
                    //   1. Pitch-black void disc with violet inner glow
                    //   2. Cracking radial lines fanning outward, rotating
                    //   3. Orbiting void fragments — small dark shards with
                    //      violet trim that drift outward over the lifetime
                    const voidBlack = 0x0a0010;
                    const voidViolet = 0x8030ff;
                    const voidEdge  = 0xff60ff;
                    // Disc + glow
                    g.beginFill(voidBlack, alpha);
                    g.drawCircle(sx, sy, r * 0.85);
                    g.endFill();
                    g.beginFill(voidViolet, alpha * 0.35);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    // Radial cracks
                    const cracks = 6;
                    g.lineStyle(3, voidEdge, alpha * 0.95);
                    for (let i = 0; i < cracks; i++) {
                        const a = (i / cracks) * Math.PI * 2 + elapsed * 0.0012;
                        const innerR = r * 0.5;
                        const outerR = r * 1.15;
                        const jx = Math.cos(a) * innerR;
                        const jy = Math.sin(a) * innerR;
                        const ex = Math.cos(a) * outerR;
                        const ey = Math.sin(a) * outerR;
                        g.moveTo(sx + jx, sy + jy);
                        // Two-segment jagged line for "fractured" feel
                        const midA = a + 0.15;
                        g.lineTo(sx + Math.cos(midA) * r * 0.8, sy + Math.sin(midA) * r * 0.8);
                        g.lineTo(sx + ex, sy + ey);
                    }
                    g.lineStyle(1, voidViolet, alpha * 0.5);
                    g.drawCircle(sx, sy, r * 0.85);
                    g.lineStyle(0);
                    // Orbiting shards — small dark rhombi
                    const shards = 10;
                    for (let i = 0; i < shards; i++) {
                        const seed = i * 0.473;
                        const orbA = seed * Math.PI * 2 + elapsed * 0.0035;
                        const orbR = r * (0.4 + 0.55 * ((seed * 13) % 1));
                        const px = sx + Math.cos(orbA) * orbR;
                        const py = sy + Math.sin(orbA) * orbR;
                        g.beginFill(voidEdge, alpha * 0.9);
                        g.drawCircle(px, py, 4);
                        g.endFill();
                        g.beginFill(voidBlack, alpha);
                        g.drawCircle(px, py, 2.2);
                        g.endFill();
                    }
                    // Bright violet core
                    g.beginFill(0xffffff, alpha);
                    g.drawCircle(sx, sy, 4);
                    g.endFill();
                    g.beginFill(voidEdge, alpha * 0.85);
                    g.drawCircle(sx, sy, 9);
                    g.endFill();
                    break;
                }

                case 49: { // PHANTOM_STRIKE — Rogue ult afterimage + bone hands
                    // Two layered effects:
                    //   1. Shadow-flash expansion ring (fades out fast)
                    //   2. Six radial bone-rib hands reaching outward —
                    //      simple line skeleton with knuckle dots
                    const shadow = 0x1a0820;
                    const bone   = 0xf0eadc;
                    const blood  = 0xa01030;
                    // Initial shadow flash — large expanding ring on first 30%
                    if (progress < 0.30) {
                        const flashT = progress / 0.30;
                        const fr = r * (0.3 + flashT * 0.9);
                        g.lineStyle(5, shadow, (1 - flashT) * 0.95);
                        g.drawCircle(sx, sy, fr);
                        g.beginFill(blood, (1 - flashT) * 0.45);
                        g.drawCircle(sx, sy, fr * 0.5);
                        g.endFill();
                    }
                    // Bone-rib hands — 6 radial "arms" with finger joints
                    const hands = 6;
                    const handLen = r * 0.9;
                    g.lineStyle(3, bone, alpha * 0.95);
                    for (let i = 0; i < hands; i++) {
                        const a = (i / hands) * Math.PI * 2 - Math.PI / 2 + elapsed * 0.0005;
                        const cosA = Math.cos(a), sinA = Math.sin(a);
                        // Wrist → palm → fingertip
                        const wx = sx + cosA * (r * 0.15);
                        const wy = sy + sinA * (r * 0.15);
                        const fx = sx + cosA * handLen;
                        const fy = sy + sinA * handLen;
                        g.moveTo(wx, wy);
                        g.lineTo(fx, fy);
                        // Knuckle joints
                        for (let k = 1; k <= 3; k++) {
                            const kx = sx + cosA * (r * 0.15 + k * (handLen - r * 0.15) / 4);
                            const ky = sy + sinA * (r * 0.15 + k * (handLen - r * 0.15) / 4);
                            g.lineStyle(0);
                            g.beginFill(bone, alpha);
                            g.drawCircle(kx, ky, 3);
                            g.endFill();
                            g.lineStyle(3, bone, alpha * 0.95);
                        }
                        g.lineStyle(2, blood, alpha * 0.55);
                        // Two "finger" splits at the tip — fan of 3 short lines
                        for (let f = -1; f <= 1; f++) {
                            const fA = a + f * 0.18;
                            g.moveTo(fx, fy);
                            g.lineTo(sx + Math.cos(fA) * (handLen + 8), sy + Math.sin(fA) * (handLen + 8));
                        }
                        g.lineStyle(3, bone, alpha * 0.95);
                    }
                    g.lineStyle(0);
                    // Dark central skull-shadow
                    g.beginFill(shadow, alpha);
                    g.drawCircle(sx, sy, 10);
                    g.endFill();
                    // Eye-glints
                    g.beginFill(blood, alpha);
                    g.drawCircle(sx - 3, sy - 1, 1.6);
                    g.drawCircle(sx + 3, sy - 1, 1.6);
                    g.endFill();
                    break;
                }

                case 50: { // STASIS_LOCK — Sorcerer / Mystic frozen-time clock
                    // Frozen clock face with ticking minute/hour arms, ice
                    // spikes around the perimeter, blue-white halo.
                    const ice    = 0x80c0ff;
                    const frost  = 0xe0f4ff;
                    const deepBlue = 0x102040;
                    g.beginFill(deepBlue, alpha * 0.5);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.beginFill(ice, alpha * 0.25);
                    g.drawCircle(sx, sy, r * 0.85);
                    g.endFill();
                    // Outer ring + tick marks
                    g.lineStyle(3, frost, alpha * 0.95);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(2, ice, alpha * 0.85);
                    g.drawCircle(sx, sy, r * 0.85);
                    for (let i = 0; i < 12; i++) {
                        const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
                        const cosA = Math.cos(a), sinA = Math.sin(a);
                        const inner = i % 3 === 0 ? r * 0.78 : r * 0.83;
                        g.moveTo(sx + cosA * inner, sy + sinA * inner);
                        g.lineTo(sx + cosA * r * 0.95, sy + sinA * r * 0.95);
                    }
                    // Clock arms — ticking forward incredibly slowly (because
                    // time itself is mostly frozen). One full revolution
                    // takes ~16 seconds, way slower than the duration.
                    g.lineStyle(4, frost, alpha);
                    const minuteA = elapsed * 0.0004 - Math.PI / 2;
                    g.moveTo(sx, sy);
                    g.lineTo(sx + Math.cos(minuteA) * r * 0.65, sy + Math.sin(minuteA) * r * 0.65);
                    g.lineStyle(3, ice, alpha);
                    const hourA = elapsed * 0.0001 - Math.PI / 2;
                    g.moveTo(sx, sy);
                    g.lineTo(sx + Math.cos(hourA) * r * 0.4, sy + Math.sin(hourA) * r * 0.4);
                    g.lineStyle(0);
                    // Ice spikes around the perimeter — 8 outward triangles
                    const spikes = 8;
                    for (let i = 0; i < spikes; i++) {
                        const a = (i / spikes) * Math.PI * 2 + Math.PI / spikes;
                        const cosA = Math.cos(a), sinA = Math.sin(a);
                        const tip = r * 1.15;
                        const base = r * 0.95;
                        const halfWidth = 6;
                        const pA = a + Math.PI / 2;
                        const px = Math.cos(pA), py = Math.sin(pA);
                        g.beginFill(frost, alpha);
                        g.moveTo(sx + cosA * tip, sy + sinA * tip);
                        g.lineTo(sx + cosA * base + px * halfWidth, sy + sinA * base + py * halfWidth);
                        g.lineTo(sx + cosA * base - px * halfWidth, sy + sinA * base - py * halfWidth);
                        g.closePath();
                        g.endFill();
                    }
                    // Central hub
                    g.beginFill(frost, alpha);
                    g.drawCircle(sx, sy, 4);
                    g.endFill();
                    break;
                }

                case 51: { // SANCTUARY_DOME — Priest / Paladin golden dome
                    const gold    = 0xffd060;
                    const goldHi  = 0xfff0a0;
                    const goldDim = 0xc8a040;
                    // Translucent dome fill + outline
                    g.beginFill(gold, alpha * 0.18);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(4, gold, alpha * 0.95);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(2, goldHi, alpha * 0.8);
                    g.drawCircle(sx, sy, r * 0.97);
                    g.drawCircle(sx, sy, r * 1.03);
                    g.lineStyle(0);
                    // Eight rising light pillars along the rim — vertical
                    // gradients that pulse out as time progresses.
                    const pillars = 8;
                    const pillarPhase = (elapsed * 0.003) % 1;
                    for (let i = 0; i < pillars; i++) {
                        const a = (i / pillars) * Math.PI * 2 + elapsed * 0.0008;
                        const cosA = Math.cos(a), sinA = Math.sin(a);
                        const baseR = r * 0.92;
                        const px = sx + cosA * baseR;
                        const py = sy + sinA * baseR;
                        const pHeight = r * 0.42 * (0.7 + 0.3 * Math.sin(elapsed * 0.005 + i));
                        g.beginFill(goldHi, alpha * 0.55);
                        g.drawCircle(px, py - pHeight * 0.5, 5);
                        g.endFill();
                        g.lineStyle(3, gold, alpha * 0.75);
                        g.moveTo(px, py);
                        g.lineTo(px, py - pHeight);
                    }
                    g.lineStyle(0);
                    // Central holy cross — 4 radiating beams
                    const crossLen = r * 0.35;
                    g.lineStyle(5, goldHi, alpha);
                    g.moveTo(sx - crossLen, sy); g.lineTo(sx + crossLen, sy);
                    g.moveTo(sx, sy - crossLen); g.lineTo(sx, sy + crossLen);
                    g.lineStyle(2, gold, alpha * 0.85);
                    g.moveTo(sx - crossLen * 0.7, sy - crossLen * 0.7);
                    g.lineTo(sx + crossLen * 0.7, sy + crossLen * 0.7);
                    g.moveTo(sx + crossLen * 0.7, sy - crossLen * 0.7);
                    g.lineTo(sx - crossLen * 0.7, sy + crossLen * 0.7);
                    g.lineStyle(0);
                    // Bright center pulse
                    g.beginFill(0xffffff, alpha * (0.55 + 0.35 * Math.sin(elapsed * 0.008)));
                    g.drawCircle(sx, sy, 6);
                    g.endFill();
                    g.beginFill(goldHi, alpha);
                    g.drawCircle(sx, sy, 3);
                    g.endFill();
                    break;
                }

                case 52: { // VAMPIRIC_LATCH — Necromancer drain tendrils
                    // Persistent ground halo + crimson tendrils that snap
                    // outward from a central pulse. Drains read as siphoning
                    // life back to the caster (visual only — server does the
                    // actual heal).
                    const blood = 0xc02040;
                    const dark  = 0x300810;
                    const fleshy = 0xff80a0;
                    g.beginFill(dark, alpha * 0.5);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, blood, alpha * 0.9);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // Eight snaking tendrils. Each tendril is a chain of
                    // segments oscillating perpendicular to its outward axis.
                    const tendrils = 8;
                    const segs = 6;
                    for (let i = 0; i < tendrils; i++) {
                        const a = (i / tendrils) * Math.PI * 2;
                        const cosA = Math.cos(a), sinA = Math.sin(a);
                        const perpX = Math.cos(a + Math.PI / 2);
                        const perpY = Math.sin(a + Math.PI / 2);
                        const phase = elapsed * 0.004 + i;
                        let prevX = sx, prevY = sy;
                        g.lineStyle(3, blood, alpha * 0.95);
                        for (let s = 1; s <= segs; s++) {
                            const sT = s / segs;
                            const sR = r * sT;
                            const wave = Math.sin(phase + sT * Math.PI * 3) * 6 * sT;
                            const px = sx + cosA * sR + perpX * wave;
                            const py = sy + sinA * sR + perpY * wave;
                            g.moveTo(prevX, prevY);
                            g.lineTo(px, py);
                            prevX = px; prevY = py;
                        }
                        // Endpoint pulsing "mouth" — biting at the rim
                        g.lineStyle(0);
                        g.beginFill(fleshy, alpha);
                        g.drawCircle(prevX, prevY, 3.5);
                        g.endFill();
                    }
                    // Central heart-pulse
                    const pulse = 0.7 + 0.3 * Math.sin(elapsed * 0.009);
                    g.beginFill(blood, alpha * pulse);
                    g.drawCircle(sx, sy, 8);
                    g.endFill();
                    g.beginFill(fleshy, alpha);
                    g.drawCircle(sx, sy, 4);
                    g.endFill();
                    break;
                }

                case 22: { // POISON_CLOUD — sickly green bubbling cloud
                    const toxic = 0x60c020, deep = 0x305010, glow = 0xaaff80;
                    g.beginFill(deep, alpha * 0.35);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.beginFill(toxic, alpha * 0.40);
                    g.drawCircle(sx, sy, r * 0.85);
                    g.endFill();
                    g.lineStyle(2, glow, alpha * 0.85);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // Bubbles — small offset circles inside the cloud
                    const bubbles = 9;
                    for (let i = 0; i < bubbles; i++) {
                        const seed = i * 0.591;
                        const a = seed * Math.PI * 2 + elapsed * 0.001;
                        const dist = r * (0.2 + 0.55 * ((seed * 17) % 1));
                        const bx = sx + Math.cos(a) * dist;
                        const by = sy + Math.sin(a) * dist;
                        const br = 4 + 2 * Math.sin(elapsed * 0.008 + seed * 7);
                        g.beginFill(toxic, alpha * 0.75);
                        g.drawCircle(bx, by, br + 1);
                        g.endFill();
                        g.beginFill(glow, alpha * 0.9);
                        g.drawCircle(bx, by, br * 0.55);
                        g.endFill();
                    }
                    break;
                }

                case 23: { // LIFE_DRAIN — red ribbons spiral inward to the caster
                    const blood = 0xc00020, dark = 0x500010, white = 0xffffff;
                    g.beginFill(blood, alpha * 0.20);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, dark, alpha * 0.95);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // 3 spiraling streams pulling INWARD
                    const arms = 3, segs = 20;
                    for (let arm = 0; arm < arms; arm++) {
                        const armOff = (arm / arms) * Math.PI * 2;
                        g.lineStyle(3, blood, alpha);
                        for (let s = 0; s < segs - 1; s++) {
                            const t0 = s / segs, t1 = (s + 1) / segs;
                            const rr0 = r * (1 - t0) + 4;
                            const rr1 = r * (1 - t1) + 4;
                            const a0 = armOff + t0 * 4 + elapsed * 0.004;
                            const a1 = armOff + t1 * 4 + elapsed * 0.004;
                            g.moveTo(sx + Math.cos(a0) * rr0, sy + Math.sin(a0) * rr0);
                            g.lineTo(sx + Math.cos(a1) * rr1, sy + Math.sin(a1) * rr1);
                        }
                        g.lineStyle(0);
                    }
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 4);
                    g.endFill();
                    g.beginFill(blood, alpha);
                    g.drawCircle(sx, sy, 8);
                    g.endFill();
                    break;
                }

                case 24: { // BONE_SPIKES — jagged white shards erupt from the ground
                    const bone = 0xeae0c0, shadow = 0x504830;
                    g.beginFill(0x000000, alpha * 0.15);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    const spikes = 9;
                    const grow = Math.min(progress * 2.2, 1);
                    for (let i = 0; i < spikes; i++) {
                        const seed = i * 0.683;
                        const a = (i / spikes) * Math.PI * 2 + seed;
                        const dist = r * (0.20 + 0.7 * ((seed * 13) % 1));
                        const bx = sx + Math.cos(a) * dist;
                        const by = sy + Math.sin(a) * dist;
                        const h = (14 + 10 * ((seed * 7) % 1)) * grow;
                        const w = 6;
                        // Shadow base
                        g.beginFill(shadow, alpha * 0.7);
                        g.moveTo(bx - w, by);
                        g.lineTo(bx + w, by);
                        g.lineTo(bx, by - h);
                        g.endFill();
                        // Bone face
                        g.beginFill(bone, alpha);
                        g.moveTo(bx - w * 0.7, by - 1);
                        g.lineTo(bx + w * 0.7, by - 1);
                        g.lineTo(bx, by - h * 0.92);
                        g.endFill();
                    }
                    break;
                }

                case 25: { // LIGHTNING_STRIKE — vertical bolt crashing down
                    const elec = 0xfff060, white = 0xffffff, dark = 0x806010;
                    // Bolt: zigzag from above to cursor
                    const segs = 6;
                    let px = sx + Math.sin(elapsed * 0.05) * 8;
                    let py = sy - r * 2.2;
                    g.lineStyle(6, dark, alpha * 0.7);
                    for (let s = 1; s <= segs; s++) {
                        const t = s / segs;
                        const wob = (Math.sin(elapsed * 0.04 + s * 1.7) * 14) * (1 - t);
                        const nx = sx + wob;
                        const ny = sy - r * 2.2 * (1 - t);
                        g.moveTo(px, py); g.lineTo(nx, ny);
                        px = nx; py = ny;
                    }
                    g.lineStyle(3, elec, alpha);
                    px = sx + Math.sin(elapsed * 0.05) * 8;
                    py = sy - r * 2.2;
                    for (let s = 1; s <= segs; s++) {
                        const t = s / segs;
                        const wob = (Math.sin(elapsed * 0.04 + s * 1.7) * 14) * (1 - t);
                        const nx = sx + wob;
                        const ny = sy - r * 2.2 * (1 - t);
                        g.moveTo(px, py); g.lineTo(nx, ny);
                        px = nx; py = ny;
                    }
                    g.lineStyle(1, white, alpha);
                    px = sx; py = sy - r * 2.2;
                    g.moveTo(px, py); g.lineTo(sx, sy);
                    g.lineStyle(0);
                    // Ground impact ring
                    const ringR = r * (0.4 + progress * 0.8);
                    g.lineStyle(3, elec, (1 - progress) * alpha);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(0);
                    // Burst at impact
                    g.beginFill(elec, alpha * 0.6);
                    g.drawCircle(sx, sy, 14);
                    g.endFill();
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 6);
                    g.endFill();
                    break;
                }

                case 26: { // MANA_BOLT — arcane purple-blue starburst
                    const arc = 0x9040ff, hot = 0xc080ff, white = 0xffffff;
                    g.beginFill(arc, alpha * 0.25);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    // 6 star arms
                    const arms = 6;
                    g.lineStyle(4, hot, alpha);
                    for (let i = 0; i < arms; i++) {
                        const a = (i / arms) * Math.PI * 2 + elapsed * 0.003;
                        g.moveTo(sx, sy);
                        g.lineTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r);
                    }
                    g.lineStyle(2, white, alpha);
                    for (let i = 0; i < arms; i++) {
                        const a = (i / arms) * Math.PI * 2 + elapsed * 0.003;
                        g.moveTo(sx, sy);
                        g.lineTo(sx + Math.cos(a) * (r * 0.95), sy + Math.sin(a) * (r * 0.95));
                    }
                    g.lineStyle(0);
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 8);
                    g.endFill();
                    g.beginFill(hot, alpha * 0.7);
                    g.drawCircle(sx, sy, 14);
                    g.endFill();
                    break;
                }

                case 27: { // TIME_STOP — chronometer ring + frozen sparkles
                    const silver = 0xc0d0e0, deep = 0x404858, white = 0xffffff;
                    g.beginFill(deep, alpha * 0.20);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(5, silver, alpha * 0.95);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(2, white, alpha);
                    g.drawCircle(sx, sy, r - 3);
                    g.lineStyle(0);
                    // 12 clock-tick marks
                    g.lineStyle(3, silver, alpha);
                    for (let i = 0; i < 12; i++) {
                        const a = (i / 12) * Math.PI * 2;
                        const tx0 = sx + Math.cos(a) * (r - 6);
                        const ty0 = sy + Math.sin(a) * (r - 6);
                        const tx1 = sx + Math.cos(a) * (r - 14);
                        const ty1 = sy + Math.sin(a) * (r - 14);
                        g.moveTo(tx0, ty0); g.lineTo(tx1, ty1);
                    }
                    g.lineStyle(0);
                    // Frozen clock hands (no rotation — time is stopped)
                    g.lineStyle(4, white, alpha);
                    g.moveTo(sx, sy); g.lineTo(sx, sy - r * 0.55);          // hour hand
                    g.lineStyle(3, silver, alpha);
                    g.moveTo(sx, sy); g.lineTo(sx + r * 0.7, sy + r * 0.1); // minute hand
                    g.lineStyle(0);
                    // Center pivot
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 5);
                    g.endFill();
                    break;
                }

                case 28: { // BEAST_CLAWS — 3 angled claw slashes at the caster
                    const claw = 0xd0a060, dark = 0x402010, white = 0xffffff;
                    const reach = r * 1.4;
                    const sweep = 0.55; // arc of each slash in radians
                    const slashes = 3;
                    for (let i = 0; i < slashes; i++) {
                        const baseA = (i / slashes) * Math.PI * 2 + elapsed * 0.001;
                        const segs = 8;
                        // Dark shadow
                        g.lineStyle(7, dark, alpha * 0.85);
                        for (let s = 0; s < segs; s++) {
                            const a0 = baseA - sweep / 2 + (s / segs) * sweep;
                            const a1 = baseA - sweep / 2 + ((s + 1) / segs) * sweep;
                            g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                            g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                        }
                        // Sharp claw
                        g.lineStyle(4, claw, alpha);
                        for (let s = 0; s < segs; s++) {
                            const a0 = baseA - sweep / 2 + (s / segs) * sweep;
                            const a1 = baseA - sweep / 2 + ((s + 1) / segs) * sweep;
                            g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                            g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                        }
                        // Bright highlight
                        g.lineStyle(2, white, alpha * 0.9);
                        for (let s = 0; s < segs; s++) {
                            const a0 = baseA - sweep / 2 + (s / segs) * sweep;
                            const a1 = baseA - sweep / 2 + ((s + 1) / segs) * sweep;
                            g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                            g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                        }
                        g.lineStyle(0);
                    }
                    break;
                }

                case 29: { // SMITE_FLASH — small holy flash + ground crack
                    const gold = 0xffd060, white = 0xffffff, crack = 0x806020;
                    // Cross of light
                    g.lineStyle(8, gold, alpha);
                    g.moveTo(sx, sy - r * 0.6); g.lineTo(sx, sy + r * 0.6);
                    g.moveTo(sx - r * 0.45, sy - r * 0.1); g.lineTo(sx + r * 0.45, sy - r * 0.1);
                    g.lineStyle(3, white, alpha);
                    g.moveTo(sx, sy - r * 0.6); g.lineTo(sx, sy + r * 0.6);
                    g.moveTo(sx - r * 0.45, sy - r * 0.1); g.lineTo(sx + r * 0.45, sy - r * 0.1);
                    g.lineStyle(0);
                    // Burst at center
                    g.beginFill(white, alpha * 0.75);
                    g.drawCircle(sx, sy, r * 0.35);
                    g.endFill();
                    g.beginFill(gold, alpha * 0.55);
                    g.drawCircle(sx, sy, r * 0.55);
                    g.endFill();
                    // 4 ground cracks radiating outward
                    g.lineStyle(3, crack, alpha * 0.85);
                    for (let i = 0; i < 4; i++) {
                        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
                        g.moveTo(sx + Math.cos(a) * r * 0.6, sy + Math.sin(a) * r * 0.6);
                        g.lineTo(sx + Math.cos(a) * r * 1.1, sy + Math.sin(a) * r * 1.1);
                    }
                    g.lineStyle(0);
                    break;
                }

                case 30: { // DEATH_BLOSSOM — 8 radial slash arcs (ninja ult)
                    const blade = 0xe0e0f0, dark = 0x2a2030, red = 0xff4060;
                    const slashes = 8;
                    const reach = r * 1.1;
                    const sweep = 0.42;
                    for (let i = 0; i < slashes; i++) {
                        const baseA = (i / slashes) * Math.PI * 2 + progress * Math.PI * 0.5;
                        const segs = 6;
                        // Outer dark
                        g.lineStyle(6, dark, alpha * 0.85);
                        for (let s = 0; s < segs; s++) {
                            const a0 = baseA - sweep / 2 + (s / segs) * sweep;
                            const a1 = baseA - sweep / 2 + ((s + 1) / segs) * sweep;
                            g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                            g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                        }
                        // Bright blade
                        g.lineStyle(3, blade, alpha);
                        for (let s = 0; s < segs; s++) {
                            const a0 = baseA - sweep / 2 + (s / segs) * sweep;
                            const a1 = baseA - sweep / 2 + ((s + 1) / segs) * sweep;
                            g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                            g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                        }
                        g.lineStyle(0);
                    }
                    // Red dot at center
                    g.beginFill(red, alpha);
                    g.drawCircle(sx, sy, 6);
                    g.endFill();
                    break;
                }

                case 31: { // INSPIRE_BLOOM — golden flower petals expanding
                    const gold = 0xffd060, deep = 0xa07020, white = 0xffffff;
                    const petals = 6;
                    const reach = r * (0.55 + 0.55 * progress);
                    for (let i = 0; i < petals; i++) {
                        const a = (i / petals) * Math.PI * 2 + progress * Math.PI * 0.25;
                        const cx = sx + Math.cos(a) * reach * 0.5;
                        const cy = sy + Math.sin(a) * reach * 0.5;
                        // Petal as ellipse (drawCircle with offset)
                        g.beginFill(deep, alpha * 0.75);
                        g.drawCircle(cx, cy, reach * 0.32);
                        g.endFill();
                        g.beginFill(gold, alpha * 0.95);
                        g.drawCircle(cx, cy, reach * 0.26);
                        g.endFill();
                        g.beginFill(white, alpha * 0.6);
                        g.drawCircle(cx, cy, reach * 0.12);
                        g.endFill();
                    }
                    // Center
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 6);
                    g.endFill();
                    g.beginFill(gold, alpha);
                    g.drawCircle(sx, sy, 11);
                    g.endFill();
                    break;
                }

                case 32: { // RECKLESS_SLASH — sweeping red arc forward
                    const red = 0xff2030, dark = 0x600010, white = 0xffffff;
                    const reach = r * 1.05;
                    // Wide sweeping arc — like a sword swing
                    const sweep = 1.4;
                    const segs = 14;
                    g.lineStyle(10, dark, alpha * 0.85);
                    for (let s = 0; s < segs; s++) {
                        const a0 = -sweep / 2 + (s / segs) * sweep;
                        const a1 = -sweep / 2 + ((s + 1) / segs) * sweep;
                        g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                        g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                    }
                    g.lineStyle(6, red, alpha);
                    for (let s = 0; s < segs; s++) {
                        const a0 = -sweep / 2 + (s / segs) * sweep;
                        const a1 = -sweep / 2 + ((s + 1) / segs) * sweep;
                        g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                        g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                    }
                    g.lineStyle(3, white, alpha * 0.9);
                    for (let s = 0; s < segs; s++) {
                        const a0 = -sweep / 2 + (s / segs) * sweep;
                        const a1 = -sweep / 2 + ((s + 1) / segs) * sweep;
                        g.moveTo(sx + Math.cos(a0) * reach, sy + Math.sin(a0) * reach);
                        g.lineTo(sx + Math.cos(a1) * reach, sy + Math.sin(a1) * reach);
                    }
                    g.lineStyle(0);
                    break;
                }

                case 33: { // STAR_SHURIKEN — rotating 4-point shuriken
                    const steel = 0xc0c8d0, dark = 0x404850, white = 0xffffff;
                    const rot = elapsed * 0.018;
                    const armR = r * (0.6 + 0.4 * progress);
                    // Draw 4-point throwing star as overlapping diamonds
                    const points = [];
                    for (let i = 0; i < 4; i++) {
                        const a = rot + (i / 4) * Math.PI * 2;
                        points.push({ x: sx + Math.cos(a) * armR, y: sy + Math.sin(a) * armR });
                    }
                    // Outer dark frame
                    g.lineStyle(4, dark, alpha);
                    g.beginFill(steel, alpha * 0.85);
                    g.moveTo(points[0].x, points[0].y);
                    g.lineTo(points[1].x, points[1].y);
                    g.lineTo(points[2].x, points[2].y);
                    g.lineTo(points[3].x, points[3].y);
                    g.lineTo(points[0].x, points[0].y);
                    g.endFill();
                    g.lineStyle(0);
                    // Bright cross highlight
                    g.lineStyle(3, white, alpha);
                    g.moveTo(points[0].x, points[0].y); g.lineTo(points[2].x, points[2].y);
                    g.moveTo(points[1].x, points[1].y); g.lineTo(points[3].x, points[3].y);
                    g.lineStyle(0);
                    g.beginFill(dark, alpha);
                    g.drawCircle(sx, sy, 5);
                    g.endFill();
                    break;
                }

                case 34: { // SNARE_GEAR — tightening iron gear ring
                    const iron = 0x808890, dark = 0x303840, white = 0xffffff;
                    const gearR = r * (1.0 - progress * 0.30); // tightens inward
                    // Outer rim
                    g.lineStyle(5, dark, alpha * 0.95);
                    g.drawCircle(sx, sy, gearR);
                    g.lineStyle(3, iron, alpha);
                    g.drawCircle(sx, sy, gearR - 3);
                    g.lineStyle(0);
                    // 12 gear teeth as rectangles around the rim
                    const teeth = 12;
                    for (let i = 0; i < teeth; i++) {
                        const a = (i / teeth) * Math.PI * 2 + elapsed * 0.001;
                        const x0 = sx + Math.cos(a) * gearR;
                        const y0 = sy + Math.sin(a) * gearR;
                        const x1 = sx + Math.cos(a) * (gearR + 8);
                        const y1 = sy + Math.sin(a) * (gearR + 8);
                        g.lineStyle(5, iron, alpha);
                        g.moveTo(x0, y0); g.lineTo(x1, y1);
                        g.lineStyle(2, white, alpha);
                        g.moveTo(x0, y0); g.lineTo(x1, y1);
                        g.lineStyle(0);
                    }
                    break;
                }

                case 35: { // COMBUSTION_TRAP — orange explosion ring
                    const fire = 0xff6020, hot = 0xffe040, dark = 0x804020;
                    const ringR = r * (0.4 + 0.7 * progress);
                    g.beginFill(fire, alpha * 0.45);
                    g.drawCircle(sx, sy, ringR);
                    g.endFill();
                    g.lineStyle(8, dark, alpha * 0.9);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(5, fire, alpha);
                    g.drawCircle(sx, sy, ringR - 4);
                    g.lineStyle(2, hot, alpha);
                    g.drawCircle(sx, sy, ringR - 9);
                    g.lineStyle(0);
                    // Embers — random hot dots inside the explosion
                    const embers = 12;
                    for (let i = 0; i < embers; i++) {
                        const seed = i * 0.491;
                        const a = seed * Math.PI * 2 + elapsed * 0.002;
                        const d  = ringR * ((seed * 13) % 1);
                        const ex = sx + Math.cos(a) * d;
                        const ey = sy + Math.sin(a) * d;
                        g.beginFill(hot, alpha);
                        g.drawCircle(ex, ey, 3);
                        g.endFill();
                    }
                    // Bright central flash
                    g.beginFill(hot, alpha * 0.85);
                    g.drawCircle(sx, sy, ringR * 0.2);
                    g.endFill();
                    break;
                }

                case 36: { // WAR_CRY_WAVE — concentric red waveform
                    const red = 0xff3050, deep = 0x800020, white = 0xffffff;
                    // 4 wave-rings at different progress offsets — like a roar
                    for (let i = 0; i < 4; i++) {
                        const phase = (progress * 1.5 + i * 0.18) % 1.0;
                        const ringR = r * (0.2 + phase * 1.0);
                        const ringA = (1 - phase) * alpha;
                        if (ringA <= 0.02) continue;
                        g.lineStyle(4, deep, ringA * 0.85);
                        g.drawCircle(sx, sy, ringR);
                        g.lineStyle(2, red, ringA);
                        g.drawCircle(sx, sy, ringR - 3);
                        g.lineStyle(0);
                    }
                    g.beginFill(red, alpha * 0.45);
                    g.drawCircle(sx, sy, r * 0.18);
                    g.endFill();
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, r * 0.08);
                    g.endFill();
                    break;
                }

                case 37: { // CALTROPS — scattered metal spikes inside radius
                    const steel = 0xb0b8c0, dark = 0x404850, white = 0xffffff;
                    g.beginFill(dark, alpha * 0.18);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, steel, alpha * 0.5);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // 10 caltrops — each a tiny 4-point star
                    const caltrops = 10;
                    for (let i = 0; i < caltrops; i++) {
                        const seed = i * 0.421;
                        const a = seed * Math.PI * 2;
                        const d = r * ((seed * 11) % 0.85);
                        const cx = sx + Math.cos(a) * d;
                        const cy = sy + Math.sin(a) * d;
                        const arm = 6;
                        g.lineStyle(3, dark, alpha);
                        g.moveTo(cx - arm, cy); g.lineTo(cx + arm, cy);
                        g.moveTo(cx, cy - arm); g.lineTo(cx, cy + arm);
                        g.moveTo(cx - arm * 0.7, cy - arm * 0.7); g.lineTo(cx + arm * 0.7, cy + arm * 0.7);
                        g.moveTo(cx - arm * 0.7, cy + arm * 0.7); g.lineTo(cx + arm * 0.7, cy - arm * 0.7);
                        g.lineStyle(1, white, alpha);
                        g.moveTo(cx - arm, cy); g.lineTo(cx + arm, cy);
                        g.moveTo(cx, cy - arm); g.lineTo(cx, cy + arm);
                        g.lineStyle(0);
                        g.beginFill(steel, alpha);
                        g.drawCircle(cx, cy, 2);
                        g.endFill();
                    }
                    break;
                }

                case 38: { // ARCANE_AURA — purple swirling self-aura
                    const arc = 0x9040ff, hot = 0xc080ff, white = 0xffffff;
                    g.beginFill(arc, alpha * 0.20);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(3, hot, alpha * 0.9);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // Orbiting arcane sparks
                    const sparks = 8;
                    for (let i = 0; i < sparks; i++) {
                        const a = (i / sparks) * Math.PI * 2 + elapsed * 0.005;
                        const wob = Math.sin(elapsed * 0.01 + i) * 0.15;
                        const orbR = r * (0.85 + wob);
                        const ex = sx + Math.cos(a) * orbR;
                        const ey = sy + Math.sin(a) * orbR;
                        g.beginFill(hot, alpha);
                        g.drawCircle(ex, ey, 4);
                        g.endFill();
                        g.beginFill(white, alpha);
                        g.drawCircle(ex, ey, 1.8);
                        g.endFill();
                    }
                    break;
                }

                case 39: { // HASTE_WIND — cyan wind streamers at feet
                    const cyan = 0x40dfff, white = 0xffffff;
                    const streamers = 5;
                    for (let i = 0; i < streamers; i++) {
                        const seed = i * 0.523;
                        const phase = (progress + seed) % 1.0;
                        const xOff = (seed * 2 - 1) * r * 0.6;
                        const yStart = sy + r * 0.4 - phase * r * 1.2;
                        const yEnd   = yStart + 18;
                        g.lineStyle(4, cyan, (1 - phase) * alpha);
                        g.moveTo(sx + xOff, yStart); g.lineTo(sx + xOff, yEnd);
                        g.lineStyle(2, white, (1 - phase) * alpha);
                        g.moveTo(sx + xOff, yStart); g.lineTo(sx + xOff, yEnd);
                        g.lineStyle(0);
                    }
                    break;
                }

                case 40: { // BANNER_RAISE — vertical red banner above caster
                    const red = 0xc01030, gold = 0xffd060, dark = 0x500010, white = 0xffffff;
                    const h = r * 1.6 * Math.min(progress * 1.6, 1);
                    // Pole
                    g.beginFill(gold, alpha);
                    g.drawRect(sx - 2, sy - r * 1.5, 4, r * 1.5);
                    g.endFill();
                    // Banner cloth
                    g.beginFill(dark, alpha * 0.95);
                    g.drawRect(sx + 2, sy - r * 1.4, 30, h);
                    g.endFill();
                    g.beginFill(red, alpha);
                    g.drawRect(sx + 4, sy - r * 1.38, 26, h - 4);
                    g.endFill();
                    // Banner emblem (X)
                    g.lineStyle(2, white, alpha);
                    g.moveTo(sx + 8,  sy - r * 1.3);
                    g.lineTo(sx + 26, sy - r * 1.3 + 14);
                    g.moveTo(sx + 26, sy - r * 1.3);
                    g.lineTo(sx + 8,  sy - r * 1.3 + 14);
                    g.lineStyle(0);
                    // Stomp shockwave at feet
                    const ringR = r * (0.3 + progress * 0.8);
                    g.lineStyle(3, red, (1 - progress) * alpha);
                    g.drawCircle(sx, sy + 8, ringR);
                    g.lineStyle(0);
                    break;
                }

                case 41: { // RAMPAGE_AURA — flaming red aura around the player
                    const flame = 0xff4020, hot = 0xffd040, dark = 0x600010;
                    g.beginFill(dark, alpha * 0.35);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.beginFill(flame, alpha * 0.45);
                    g.drawCircle(sx, sy, r * 0.85);
                    g.endFill();
                    // Outer flame tongues — small triangular flames around the rim
                    const tongues = 10;
                    for (let i = 0; i < tongues; i++) {
                        const a = (i / tongues) * Math.PI * 2 + elapsed * 0.0035;
                        const wob = 0.85 + 0.15 * Math.sin(elapsed * 0.015 + i);
                        const baseX = sx + Math.cos(a) * r * 0.85;
                        const baseY = sy + Math.sin(a) * r * 0.85;
                        const tipX = sx + Math.cos(a) * r * 1.15 * wob;
                        const tipY = sy + Math.sin(a) * r * 1.15 * wob;
                        const perpX = -Math.sin(a) * 6;
                        const perpY = Math.cos(a) * 6;
                        g.beginFill(flame, alpha * 0.95);
                        g.moveTo(baseX + perpX, baseY + perpY);
                        g.lineTo(tipX, tipY);
                        g.lineTo(baseX - perpX, baseY - perpY);
                        g.endFill();
                        g.beginFill(hot, alpha);
                        g.moveTo(baseX + perpX * 0.6, baseY + perpY * 0.6);
                        g.lineTo(tipX, tipY);
                        g.lineTo(baseX - perpX * 0.6, baseY - perpY * 0.6);
                        g.endFill();
                    }
                    break;
                }

                case 42: { // STORM_AURA — crackling electrical self-aura
                    const elec = 0xfff060, white = 0xffffff;
                    g.beginFill(0x202848, alpha * 0.25);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, elec, alpha * 0.75);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // 5 zigzag bolts emanating outward
                    const bolts = 5;
                    for (let i = 0; i < bolts; i++) {
                        const baseA = (i / bolts) * Math.PI * 2 + elapsed * 0.003 + Math.sin(elapsed * 0.01 + i);
                        const segs = 5;
                        let px = sx, py = sy;
                        g.lineStyle(3, elec, alpha);
                        for (let s = 1; s <= segs; s++) {
                            const t = s / segs;
                            const wob = Math.sin(elapsed * 0.03 + s + i) * 8;
                            const tA = baseA + wob * 0.02;
                            const nx = sx + Math.cos(tA) * r * t;
                            const ny = sy + Math.sin(tA) * r * t;
                            g.moveTo(px, py); g.lineTo(nx, ny);
                            px = nx; py = ny;
                        }
                        g.lineStyle(0);
                    }
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 5);
                    g.endFill();
                    break;
                }

                case 43: { // DEATH_PACT_AURA — dark red wisps spiraling around
                    const dark = 0x300010, blood = 0xa00020, mist = 0x602030;
                    g.beginFill(dark, alpha * 0.40);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, blood, alpha * 0.85);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // Spiral wisps
                    const wisps = 10;
                    for (let i = 0; i < wisps; i++) {
                        const seed = i * 0.671;
                        const a = seed * Math.PI * 2 + elapsed * 0.004;
                        const orbR = r * (0.4 + ((seed * 7) % 0.6));
                        const cx = sx + Math.cos(a) * orbR;
                        const cy = sy + Math.sin(a) * orbR;
                        g.beginFill(mist, alpha * 0.85);
                        g.drawCircle(cx, cy, 5);
                        g.endFill();
                        g.beginFill(blood, alpha);
                        g.drawCircle(cx, cy, 2.5);
                        g.endFill();
                    }
                    break;
                }

                case 44: { // BLADE_STORM — rotating dual blades around the player
                    const blade = 0xe0e0f0, dark = 0x202028, white = 0xffffff;
                    const rot = elapsed * 0.025;
                    const orbR = r * 0.85;
                    // Two blades rotating opposite — drawn as long rotated rectangles
                    for (let i = 0; i < 2; i++) {
                        const a = rot + i * Math.PI;
                        const x0 = sx + Math.cos(a) * orbR;
                        const y0 = sy + Math.sin(a) * orbR;
                        const x1 = sx + Math.cos(a + Math.PI) * orbR;
                        const y1 = sy + Math.sin(a + Math.PI) * orbR;
                        // Wide outer trace
                        g.lineStyle(7, dark, alpha * 0.85);
                        g.moveTo(x0, y0); g.lineTo(x1, y1);
                        g.lineStyle(4, blade, alpha);
                        g.moveTo(x0, y0); g.lineTo(x1, y1);
                        g.lineStyle(2, white, alpha);
                        g.moveTo(x0, y0); g.lineTo(x1, y1);
                        g.lineStyle(0);
                    }
                    // Center pivot
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 5);
                    g.endFill();
                    break;
                }

                case 19: { // FROST_NOVA — crystalline white-blue spikes radiating outward
                    const iceBlue   = 0x80d0ff;
                    const iceDeep   = 0x3070d0;
                    const white     = 0xffffff;
                    // Cold floor halo
                    g.beginFill(iceBlue, alpha * 0.18);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(2, iceBlue, alpha * 0.85);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // Radial crystal spikes — diamond shards pointing outward
                    const spikes = 12;
                    const spikeReach = r * (0.55 + 0.55 * progress);
                    for (let i = 0; i < spikes; i++) {
                        const a = (i / spikes) * Math.PI * 2;
                        const ca = Math.cos(a), sa = Math.sin(a);
                        const tipX = sx + ca * spikeReach;
                        const tipY = sy + sa * spikeReach;
                        const baseW = 9;
                        const perpX = -sa * baseW, perpY = ca * baseW;
                        const innerX = sx + ca * (spikeReach * 0.35);
                        const innerY = sy + sa * (spikeReach * 0.35);
                        // Diamond outline
                        g.lineStyle(2, iceDeep, alpha * 0.95);
                        g.beginFill(iceBlue, alpha * 0.6);
                        g.moveTo(tipX, tipY);
                        g.lineTo(innerX + perpX, innerY + perpY);
                        g.lineTo(sx + ca * (spikeReach * 0.05), sy + sa * (spikeReach * 0.05));
                        g.lineTo(innerX - perpX, innerY - perpY);
                        g.lineTo(tipX, tipY);
                        g.endFill();
                        g.lineStyle(0);
                        // Bright inner core line
                        g.lineStyle(2, white, alpha);
                        g.moveTo(sx + ca * (spikeReach * 0.08), sy + sa * (spikeReach * 0.08));
                        g.lineTo(tipX, tipY);
                        g.lineStyle(0);
                    }
                    // Central frost burst
                    g.beginFill(white, alpha * 0.55);
                    g.drawCircle(sx, sy, r * 0.12);
                    g.endFill();
                    break;
                }

                case 20: { // BLINK_GLYPH — violet runic ring at origin/destination
                    const violet     = 0x9040ff;
                    const violetBright = 0xc880ff;
                    const white = 0xffffff;
                    const phase = Math.min(progress * 2, 1);   // ring expands in first half
                    const ringR = r * (0.4 + phase * 0.7);
                    // Translucent inner void (portal)
                    g.beginFill(0x1a0a30, alpha * 0.55);
                    g.drawCircle(sx, sy, ringR);
                    g.endFill();
                    // Outer rune ring
                    g.lineStyle(4, violetBright, alpha);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(2, violet, alpha * 0.85);
                    g.drawCircle(sx, sy, ringR - 4);
                    g.lineStyle(0);
                    // Rune marks — 6 small tick-runes around the rim
                    const runes = 6;
                    for (let i = 0; i < runes; i++) {
                        const a = (i / runes) * Math.PI * 2 + elapsed * 0.004;
                        const rx = sx + Math.cos(a) * ringR;
                        const ry = sy + Math.sin(a) * ringR;
                        g.beginFill(violetBright, alpha);
                        g.drawCircle(rx, ry, 4);
                        g.endFill();
                        g.beginFill(white, alpha * 0.8);
                        g.drawCircle(rx, ry, 1.6);
                        g.endFill();
                    }
                    // Vertical "rift" line through the center for the portal feel
                    g.lineStyle(3, violetBright, alpha * 0.95);
                    g.moveTo(sx, sy - ringR * 0.9);
                    g.lineTo(sx, sy + ringR * 0.9);
                    g.lineStyle(2, white, alpha * 0.8);
                    g.moveTo(sx, sy - ringR * 0.85);
                    g.lineTo(sx, sy + ringR * 0.85);
                    g.lineStyle(0);
                    break;
                }

                case 21: { // HUNTERS_RETICLE — red 4-corner crosshair sweeping inward
                    const red     = 0xff2030;
                    const brightR = 0xff7080;
                    const white   = 0xffffff;
                    // Outer faint marker fill so the zone is visible
                    g.beginFill(red, alpha * 0.10);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    // Animated reach — corners start far out and converge
                    const reach = r * (1.0 - 0.35 * progress);
                    const len   = r * 0.28;       // arm length of each corner bracket
                    const thick = 4;
                    // Four corner brackets (top-left, top-right, bot-left, bot-right)
                    const corners = [
                        { dx: -1, dy: -1 },  // top-left
                        { dx:  1, dy: -1 },  // top-right
                        { dx: -1, dy:  1 },  // bottom-left
                        { dx:  1, dy:  1 },  // bottom-right
                    ];
                    for (const c of corners) {
                        const cx = sx + c.dx * reach;
                        const cy = sy + c.dy * reach;
                        // Outer dark trace
                        g.lineStyle(thick + 2, 0x800010, alpha * 0.85);
                        g.moveTo(cx - c.dx * len, cy);
                        g.lineTo(cx, cy);
                        g.lineTo(cx, cy - c.dy * len);
                        // Bright red
                        g.lineStyle(thick, red, alpha);
                        g.moveTo(cx - c.dx * len, cy);
                        g.lineTo(cx, cy);
                        g.lineTo(cx, cy - c.dy * len);
                        // White highlight
                        g.lineStyle(2, white, alpha * 0.85);
                        g.moveTo(cx - c.dx * len, cy);
                        g.lineTo(cx, cy);
                        g.lineTo(cx, cy - c.dy * len);
                        g.lineStyle(0);
                    }
                    // Central cross + dot — the "target locked" mark
                    g.lineStyle(3, brightR, alpha);
                    g.moveTo(sx - 14, sy); g.lineTo(sx - 4, sy);
                    g.moveTo(sx + 4, sy);  g.lineTo(sx + 14, sy);
                    g.moveTo(sx, sy - 14); g.lineTo(sx, sy - 4);
                    g.moveTo(sx, sy + 4);  g.lineTo(sx, sy + 14);
                    g.lineStyle(0);
                    g.beginFill(red, alpha);
                    g.drawCircle(sx, sy, 3.5);
                    g.endFill();
                    g.beginFill(white, alpha);
                    g.drawCircle(sx, sy, 1.5);
                    g.endFill();
                    break;
                }

                case 17: { // TAUNT_ROAR — small red circle blink around the player
                    // Single small red circle, brief pulse. Distinct shape:
                    // filled translucent red disc + bright red ring. NO rings,
                    // NO exclamation, NO concentric expansion.
                    const red       = 0xff2030;
                    const brightRed = 0xff5060;
                    const radius    = r * (1.0 - 0.25 * progress); // tighten slightly as it fades
                    // Translucent red interior
                    g.beginFill(red, alpha * 0.55);
                    g.drawCircle(sx, sy, radius);
                    g.endFill();
                    // Bright red outline ring
                    g.lineStyle(4, brightRed, alpha);
                    g.drawCircle(sx, sy, radius);
                    g.lineStyle(2, 0xffffff, alpha * 0.7);
                    g.drawCircle(sx, sy, radius - 3);
                    g.lineStyle(0);
                    // Inner highlight at center (small bright dot)
                    g.beginFill(0xffffff, alpha * 0.6);
                    g.drawCircle(sx, sy, radius * 0.18);
                    g.endFill();
                    break;
                }

                case 18: { // BRACE_STANCE — black circle with decoration expanding outward
                    // Per spec: small BLACK circle with decoration expanding
                    // outward from the player. Distinct from any other ability.
                    const black = 0x101012;
                    const accent = 0xc8c8d4;
                    const white = 0xffffff;
                    const ringR = r * (0.35 + 0.95 * progress); // expands outward
                    // Translucent black core, gets bigger over duration
                    g.beginFill(black, alpha * 0.70);
                    g.drawCircle(sx, sy, ringR);
                    g.endFill();
                    // Two thick rim lines (the "decoration")
                    g.lineStyle(5, accent, alpha);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(2, white, alpha * 0.8);
                    g.drawCircle(sx, sy, ringR - 4);
                    g.lineStyle(0);
                    // 8 small spoke decorations around the circle
                    const spokes = 8;
                    g.lineStyle(3, accent, alpha * 0.95);
                    for (let i = 0; i < spokes; i++) {
                        const a = (i / spokes) * Math.PI * 2 + progress * Math.PI * 0.5;
                        const innerR = ringR - 8;
                        const outerR = ringR + 6;
                        g.moveTo(sx + Math.cos(a) * innerR, sy + Math.sin(a) * innerR);
                        g.lineTo(sx + Math.cos(a) * outerR, sy + Math.sin(a) * outerR);
                    }
                    g.lineStyle(0);
                    // 4 small bright dots at cardinal points on the rim
                    for (let i = 0; i < 4; i++) {
                        const a = (i / 4) * Math.PI * 2 + progress * Math.PI * 0.5;
                        const dx = Math.cos(a) * ringR;
                        const dy = Math.sin(a) * ringR;
                        g.beginFill(white, alpha);
                        g.drawCircle(sx + dx, sy + dy, 3);
                        g.endFill();
                    }
                    break;
                }

                case 16: { // SHIELD_DOME — knight Phalanx: BLUE spherical shield, very visible
                    // Hardcoded BLUE palette regardless of tier so the dome
                    // always reads as a protective bubble (per design spec:
                    // "blue spherical around the player, extremely visible,
                    // blocks all bullets").
                    const radius = r;
                    const blueDeep   = 0x1080ff;   // mid sapphire
                    const blueOuter  = 0x3aa8ff;   // bright cyan-blue rim
                    const blueInner  = 0xa0dcff;   // pale glass core
                    const white      = 0xffffff;
                    // 1. Dense translucent BLUE interior — reads as a glass sphere
                    g.beginFill(blueDeep, alpha * 0.42);
                    g.drawCircle(sx, sy, radius);
                    g.endFill();
                    g.beginFill(blueInner, alpha * 0.22);
                    g.drawCircle(sx, sy, radius * 0.85);
                    g.endFill();
                    g.beginFill(white, alpha * 0.10);
                    g.drawCircle(sx, sy, radius * 0.55);
                    g.endFill();
                    // 2. Heavy multi-layer rim — boundary is the strongest cue
                    g.lineStyle(10, blueOuter, alpha);
                    g.drawCircle(sx, sy, radius);
                    g.lineStyle(5,  blueInner, alpha);
                    g.drawCircle(sx, sy, radius - 7);
                    g.lineStyle(2,  white, alpha * 0.85);
                    g.drawCircle(sx, sy, radius - 12);
                    g.lineStyle(0);
                    // 3. Rotating energy ripples — 4 short arcs that move around
                    //    the rim, suggesting the dome is held by active power.
                    const ripples = 4;
                    const ripPhase = elapsed * 0.003;
                    for (let i = 0; i < ripples; i++) {
                        const a0 = ripPhase + (i / ripples) * Math.PI * 2;
                        const a1 = a0 + 0.32;
                        const seg = 8;
                        g.lineStyle(3, 0xffffff, alpha * 0.85);
                        for (let s = 0; s < seg; s++) {
                            const aa = a0 + (a1 - a0) * (s / seg);
                            const ab2 = a0 + (a1 - a0) * ((s + 1) / seg);
                            g.moveTo(sx + Math.cos(aa) * radius, sy + Math.sin(aa) * radius);
                            g.lineTo(sx + Math.cos(ab2) * radius, sy + Math.sin(ab2) * radius);
                        }
                        g.lineStyle(0);
                    }
                    // 4. Edge sparks — fixed seeded positions around the rim that
                    //    flicker independently of incoming bullets so the dome
                    //    feels alive even at rest.
                    const sparks = 10;
                    for (let i = 0; i < sparks; i++) {
                        const seed = i * 0.371;
                        const angle = seed * Math.PI * 2 + elapsed * 0.0008;
                        const flicker = 0.5 + 0.5 * Math.sin(elapsed * 0.012 + seed * 11);
                        if (flicker < 0.55) continue;
                        const ex = sx + Math.cos(angle) * radius;
                        const ey = sy + Math.sin(angle) * radius;
                        g.beginFill(blueOuter, alpha * 0.85 * flicker);
                        g.drawCircle(ex, ey, 5);
                        g.endFill();
                        g.beginFill(white, alpha * flicker);
                        g.drawCircle(ex, ey, 2);
                        g.endFill();
                    }
                    // 5. Cast-moment punch — bright white flash on first frame
                    if (progress < 0.15) {
                        const flashA = 1.0 - progress / 0.15;
                        g.lineStyle(8, 0xffffff, flashA * 0.9);
                        g.drawCircle(sx, sy, radius);
                        g.lineStyle(0);
                    }
                    break;
                }

                case 15: { // WATER_FOUNTAIN — priest cleanse: blue purifying splash
                    const baseR = r * (0.5 + 0.5 * progress);
                    const aqua = 0x40bfff;
                    const cyan = 0xaaeeff;
                    const deep = 0x1080d0;

                    // SPLASH RIPPLES — three concentric rings expanding
                    // outward, staggered, fading. Reads as water radiating
                    // from the cleanse epicenter.
                    for (let w = 0; w < 3; w++) {
                        const waveDelay = w * 0.18;
                        const wt = Math.max(0, progress - waveDelay) / Math.max(0.001, 1 - waveDelay);
                        if (wt <= 0 || wt >= 1) continue;
                        const wR = baseR * (1.0 + wt * 0.6);
                        const wA = alpha * (1 - wt) * 0.55;
                        g.lineStyle(2, aqua, wA);
                        g.drawCircle(sx, sy, wR);
                        g.lineStyle(1, cyan, wA * 0.85);
                        g.drawCircle(sx, sy, wR * 0.96);
                        g.lineStyle(0);
                    }

                    // Boundary ring + faint fill.
                    g.lineStyle(3, aqua, alpha * 0.95);
                    g.drawCircle(sx, sy, baseR);
                    g.beginFill(aqua, alpha * 0.10);
                    g.drawCircle(sx, sy, baseR);
                    g.endFill();
                    g.lineStyle(0);
                    g.lineStyle(2, cyan, alpha * 0.85);
                    g.drawCircle(sx, sy, baseR * 0.62);
                    g.lineStyle(0);

                    // ARCING WATER STREAMS — 6 droplet streams arcing
                    // upward and outward from center like a fountain.
                    // Each is a parabolic trajectory drawn as a faded
                    // chain of dots. Time-staggered per stream so they
                    // pulse asynchronously.
                    const streams = 6;
                    for (let s = 0; s < streams; s++) {
                        const baseA = (s / streams) * Math.PI * 2 + elapsed * 0.0008;
                        const streamPhase = (progress * 1.3 + s * 0.166) % 1.0;
                        const reach = baseR * 0.95;
                        const dotsPerStream = 5;
                        for (let d = 0; d < dotsPerStream; d++) {
                            const dt = (d / dotsPerStream + streamPhase) % 1.0;
                            const out = dt * reach;
                            const arc = -(4 * dt * (1 - dt)) * baseR * 0.55;
                            const dx = Math.cos(baseA) * out;
                            const dy = Math.sin(baseA) * out + arc;
                            const dA = alpha * (1 - dt) * 0.85;
                            if (dA <= 0.05) continue;
                            // Outer aqua halo
                            g.beginFill(aqua, dA * 0.7);
                            g.drawCircle(sx + dx, sy + dy, 3.5);
                            g.endFill();
                            // Bright cyan core
                            g.beginFill(cyan, dA * 0.95);
                            g.drawCircle(sx + dx, sy + dy, 1.8);
                            g.endFill();
                        }
                    }

                    // Rising droplets inside the radius.
                    const drops = 24;
                    for (let i = 0; i < drops; i++) {
                        const seed = i * 0.5371 + 0.137;
                        const phase = (progress * 1.4 + seed) % 1.0;
                        const moteA = Math.sin(phase * Math.PI) * alpha;
                        if (moteA <= 0.04) continue;
                        const cx = (seed * 2.0 - 1.0) % 1.0;
                        const dx = cx * baseR * 0.85;
                        const dy = -phase * baseR * 1.6;
                        const dropR = 2.5 + 1.5 * Math.sin(seed * 9 + phase * 6);
                        g.beginFill(aqua, moteA * 0.6);
                        g.drawCircle(sx + dx, sy + dy, dropR + 1.5);
                        g.endFill();
                        g.beginFill(cyan, Math.min(1, moteA * 0.95));
                        g.drawCircle(sx + dx, sy + dy, dropR * 0.65);
                        g.endFill();
                    }

                    // Cleansing flash at the cast moment — now layered with
                    // an outer deep-blue rim for a "shock wave of water"
                    // feel that wasn't there before.
                    if (progress < 0.25) {
                        const flashA = 1.0 - progress / 0.25;
                        g.lineStyle(4, deep, flashA * 0.8);
                        g.drawCircle(sx, sy, baseR * 0.75 * (1 + progress));
                        g.lineStyle(0);
                        g.beginFill(cyan, flashA * 0.9);
                        g.drawCircle(sx, sy, baseR * 0.50);
                        g.endFill();
                        g.beginFill(0xffffff, flashA * 0.7);
                        g.drawCircle(sx, sy, baseR * 0.25);
                        g.endFill();
                    }

                    // 8-point star burst at center (was 6).
                    const burstA = Math.sin(progress * Math.PI) * alpha;
                    if (burstA > 0.05) {
                        g.lineStyle(2, 0xffffff, burstA * 0.9);
                        const rays = 8;
                        const rO = baseR * 0.34;
                        const rI = baseR * 0.10;
                        for (let i = 0; i < rays; i++) {
                            const a = (i / rays) * Math.PI * 2 + progress * Math.PI;
                            g.moveTo(sx + Math.cos(a) * rI, sy + Math.sin(a) * rI);
                            g.lineTo(sx + Math.cos(a) * rO, sy + Math.sin(a) * rO);
                        }
                        g.lineStyle(0);
                    }
                    break;
                }

                case 1: { // VAMPIRISM — necromancer life-drain spiral
                    // Boundary ring + dark-purple drain pool fill.
                    g.lineStyle(3, tierColor, alpha * 0.9);
                    g.drawCircle(sx, sy, r);
                    g.beginFill(0x4a0a4a, alpha * 0.18);
                    g.drawCircle(sx, sy, r);
                    g.endFill();
                    g.lineStyle(0);

                    // Secondary inner ring (tier-tinted) and a pulsing dark
                    // necrotic core fill — adds layered depth so the field
                    // doesn't feel like one flat circle.
                    const innerPulse = 0.55 + 0.45 * Math.sin(elapsed * 0.014);
                    g.lineStyle(2, 0xff60ff, alpha * 0.5 * innerPulse);
                    g.drawCircle(sx, sy, r * 0.65);
                    g.lineStyle(0);
                    g.beginFill(0x1a0008, alpha * 0.25 * innerPulse);
                    g.drawCircle(sx, sy, r * 0.55);
                    g.endFill();

                    // Twin-spiral inward streams — magenta motes pulling toward
                    // the caster. Two phase-offset rings of particles.
                    const vampParticles = 32;
                    for (let i = 0; i < vampParticles; i++) {
                        const a = (i / vampParticles) * Math.PI * 2 + elapsed * 0.005;
                        const dist = r * (1.0 - progress) * (0.4 + 0.6 * ((i % 2) === 0 ? 1 : 0.65));
                        const px = sx + Math.cos(a) * dist;
                        const py = sy + Math.sin(a) * dist;
                        g.beginFill(0xff60ff, alpha * 0.85);
                        g.drawCircle(px, py, 4 + (1 - progress) * 3);
                        g.endFill();
                        g.beginFill(0xcc20cc, alpha * 0.35);
                        g.drawCircle(px, py, 7 + (1 - progress) * 4);
                        g.endFill();
                    }

                    // SOUL TENDRILS — 6 sinuous arcs from random rim points
                    // curving toward the center. Drawn as bezier-ish polyline
                    // (3 segments each) with a slight perpendicular wobble.
                    const tendrils = 6;
                    for (let t = 0; t < tendrils; t++) {
                        const startA = (t / tendrils) * Math.PI * 2 + elapsed * 0.002;
                        const startR = r * 0.95;
                        const sxT = sx + Math.cos(startA) * startR;
                        const syT = sy + Math.sin(startA) * startR;
                        const segs = 6;
                        const tendrilA = alpha * (0.55 + 0.35 * Math.sin(elapsed * 0.01 + t)) * (1 - progress * 0.3);
                        g.lineStyle(3, 0xff80ff, tendrilA);
                        let prevX = sxT, prevY = syT;
                        for (let s = 1; s <= segs; s++) {
                            const tt = s / segs;
                            // Drift inward, with a perpendicular sinusoidal wobble
                            const wobble = Math.sin(tt * Math.PI * 2 + elapsed * 0.012 + t * 1.3) * 6 * (1 - tt);
                            const cx = sx + (sxT - sx) * (1 - tt) + Math.cos(startA + Math.PI / 2) * wobble;
                            const cy = sy + (syT - sy) * (1 - tt) + Math.sin(startA + Math.PI / 2) * wobble;
                            g.moveTo(prevX, prevY);
                            g.lineTo(cx, cy);
                            prevX = cx; prevY = cy;
                        }
                        g.lineStyle(0);
                    }

                    // SKULL GLYPH at center — a small skull shape (two eye
                    // sockets + jaw line) overlaid on the pulse for the
                    // necromancer signature read. Tier-tinted, fades with
                    // pulse.
                    const skullSize = r * 0.16 * (0.9 + 0.15 * Math.sin(elapsed * 0.018));
                    if (skullSize > 4) {
                        g.beginFill(0xe0c0e8, alpha * 0.85);
                        g.drawCircle(sx, sy - skullSize * 0.25, skullSize); // cranium
                        g.drawRect(sx - skullSize * 0.7, sy + skullSize * 0.35, skullSize * 1.4, skullSize * 0.55); // jaw
                        g.endFill();
                        // Eye sockets (dark)
                        g.beginFill(0x100008, alpha * 0.95);
                        g.drawCircle(sx - skullSize * 0.4, sy - skullSize * 0.2, skullSize * 0.22);
                        g.drawCircle(sx + skullSize * 0.4, sy - skullSize * 0.2, skullSize * 0.22);
                        g.endFill();
                    }

                    // Throbbing blood-red core — outer halo + inner highlight.
                    const corePulse = 0.6 + 0.4 * Math.sin(elapsed * 0.02);
                    g.beginFill(0xff2030, alpha * 0.5 * corePulse);
                    g.drawCircle(sx, sy, r * 0.35 * (1 - progress * 0.6));
                    g.endFill();
                    g.beginFill(0xffa0a0, alpha * 0.7);
                    g.drawCircle(sx, sy, r * 0.18 * (1 - progress * 0.5));
                    g.endFill();
                    break;
                }

                case 2: { // STASIS_FIELD — mystic AoE freeze
                    // Initial freeze-flash — bright white pop that fades in
                    // the first 15% of the effect for the "moment of freeze".
                    if (progress < 0.15) {
                        const flashA = (1 - progress / 0.15) * alpha;
                        g.beginFill(0xffffff, flashA * 0.6);
                        g.drawCircle(sx, sy, r * 1.15);
                        g.endFill();
                    }

                    // Frosted area fill.
                    g.beginFill(0x6090d0, alpha * 0.22);
                    g.drawCircle(sx, sy, r);
                    g.endFill();

                    // Triple-stroke outer ring.
                    g.lineStyle(6, 0x60a0ff, alpha * 0.55);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(4, 0xb0e0ff, alpha * 0.95);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(2, 0xffffff, alpha * 0.7);
                    g.drawCircle(sx, sy, r * 0.92);
                    g.lineStyle(0);

                    // ICE FRACTURE LINES — 8 radial cracks from center to
                    // edge with perpendicular jag, suggesting the ground
                    // freezing solid under the field. Drawn semi-transparent
                    // so they read as fissures, not bolts.
                    const fractures = 8;
                    for (let i = 0; i < fractures; i++) {
                        const a = (i / fractures) * Math.PI * 2 + elapsed * 0.0008;
                        const segs = 4;
                        let prevX = sx, prevY = sy;
                        g.lineStyle(2, 0xd0eaff, alpha * 0.55);
                        for (let s = 1; s <= segs; s++) {
                            const tt = s / segs;
                            const jag = Math.sin(tt * 6 + i * 1.3) * (r * 0.04);
                            const cx = sx + Math.cos(a) * r * tt + Math.cos(a + Math.PI / 2) * jag;
                            const cy = sy + Math.sin(a) * r * tt + Math.sin(a + Math.PI / 2) * jag;
                            g.moveTo(prevX, prevY);
                            g.lineTo(cx, cy);
                            prevX = cx; prevY = cy;
                        }
                        g.lineStyle(0);
                    }

                    // HEX GRID OVERLAY — faint hexagonal pattern across the
                    // field suggesting crystal lattice formation. Drawn as
                    // 7 hex centers in a flower-of-life arrangement.
                    const hexR = r * 0.22;
                    const hexCenters = [
                        [0, 0],
                        [Math.cos(0) * hexR * 1.6, Math.sin(0) * hexR * 1.6],
                        [Math.cos(Math.PI / 3) * hexR * 1.6, Math.sin(Math.PI / 3) * hexR * 1.6],
                        [Math.cos(2 * Math.PI / 3) * hexR * 1.6, Math.sin(2 * Math.PI / 3) * hexR * 1.6],
                        [Math.cos(Math.PI) * hexR * 1.6, Math.sin(Math.PI) * hexR * 1.6],
                        [Math.cos(4 * Math.PI / 3) * hexR * 1.6, Math.sin(4 * Math.PI / 3) * hexR * 1.6],
                        [Math.cos(5 * Math.PI / 3) * hexR * 1.6, Math.sin(5 * Math.PI / 3) * hexR * 1.6],
                    ];
                    g.lineStyle(1.5, 0xe0f0ff, alpha * 0.45);
                    for (const [hcx, hcy] of hexCenters) {
                        const cx0 = sx + hcx;
                        const cy0 = sy + hcy;
                        const verts = [];
                        for (let v = 0; v < 6; v++) {
                            const va = v * Math.PI / 3 + elapsed * 0.0006;
                            verts.push(cx0 + Math.cos(va) * hexR);
                            verts.push(cy0 + Math.sin(va) * hexR);
                        }
                        g.drawPolygon(verts);
                    }
                    g.lineStyle(0);

                    // Twelve rotating ice shards on the edge (existing).
                    for (let i = 0; i < 12; i++) {
                        const a = (i / 12) * Math.PI * 2 + elapsed * 0.003;
                        const cx = sx + Math.cos(a) * r * 0.78;
                        const cy = sy + Math.sin(a) * r * 0.78;
                        g.beginFill(0xa0d0ff, alpha * 0.35);
                        g.drawCircle(cx, cy, 7);
                        g.endFill();
                        g.beginFill(0xe0f0ff, alpha * 0.95);
                        g.drawPolygon([cx, cy - 5, cx + 4, cy, cx, cy + 5, cx - 4, cy]);
                        g.endFill();
                    }

                    // FROST WISPS — 10 small white motes drifting outward
                    // from random points, rising up slightly (frozen mist).
                    for (let i = 0; i < 10; i++) {
                        const seed = i * 0.683;
                        const a = seed * Math.PI * 2;
                        const phase = (progress * 1.5 + seed) % 1.0;
                        const dist = r * (0.3 + 0.55 * phase);
                        const wx = sx + Math.cos(a) * dist;
                        const wy = sy + Math.sin(a) * dist - phase * 14;
                        const wA = alpha * (1 - phase) * 0.85;
                        if (wA <= 0.05) continue;
                        g.beginFill(0xffffff, wA * 0.8);
                        g.drawCircle(wx, wy, 2 + (1 - phase) * 1.5);
                        g.endFill();
                    }

                    // Inner snowflake twinkles (existing).
                    for (let i = 0; i < 8; i++) {
                        const a = (i / 8) * Math.PI * 2 - elapsed * 0.004;
                        const dr = r * (0.25 + 0.4 * Math.abs(Math.sin(elapsed * 0.005 + i)));
                        g.beginFill(0xffffff, alpha * 0.6);
                        g.drawCircle(sx + Math.cos(a) * dr, sy + Math.sin(a) * dr, 2);
                        g.endFill();
                    }
                    break;
                }

                case 3: { // CHAIN_LIGHTNING — high-voltage forked arc
                    const _ts = this.worldToScreen(fx.targetX, fx.targetY, gameState);
                    const tx = _ts.x, ty = _ts.y;
                    const dx = tx - sx, dy = ty - sy;
                    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                    const segments = Math.max(8, Math.floor(dist / 7));
                    const perpX = -dy / dist, perpY = dx / dist;

                    // Strike-flash envelope — sharp early flash that fades fast,
                    // then a slower decay for the trailing arc. Multiplies all
                    // layers below so the bolt POPS at impact and lingers softly.
                    const strike = progress < 0.18 ? 1.0 : Math.max(0, 1.0 - (progress - 0.18) / 0.82);
                    // Erratic flicker — high-frequency noise to fake AC sizzle.
                    const flicker = 0.7 + 0.3 * Math.sin(elapsed * 0.08 + sx * 0.13);

                    // Build a jagged spine path used by every layer (so glow,
                    // bolt, and core line up). Larger jitter near midpoint,
                    // tapering to 0 at endpoints so the bolt actually connects.
                    const path = new Array(segments + 1);
                    path[0] = [sx, sy];
                    for (let i = 1; i < segments; i++) {
                        const t = i / segments;
                        const taper = Math.sin(t * Math.PI); // 0 at ends, 1 at middle
                        const jitter = (Math.random() - 0.5) * 28 * taper;
                        path[i] = [
                            sx + dx * t + perpX * jitter,
                            sy + dy * t + perpY * jitter
                        ];
                    }
                    path[segments] = [tx, ty];

                    const drawPath = (width, color, a) => {
                        g.lineStyle(width, color, a);
                        g.moveTo(path[0][0], path[0][1]);
                        for (let i = 1; i <= segments; i++) g.lineTo(path[i][0], path[i][1]);
                    };

                    // Layer 1 — wide outer aura (tier-coloured plasma haze)
                    drawPath(14, tierColor, alpha * 0.32 * strike);
                    // Layer 2 — thick electric blue glow
                    drawPath(9, 0x2060ff, alpha * 0.45 * strike * flicker);
                    // Layer 3 — main bolt body (cyan-white)
                    drawPath(5, 0x80c0ff, alpha * 0.85 * strike);
                    // Layer 4 — hot inner core (pure white)
                    drawPath(2, 0xffffff, Math.min(1, alpha * 1.2) * strike);
                    g.lineStyle(0);

                    // Branching micro-bolts — short forks that split off at random
                    // segments, perpendicular-ish to the main spine. Adds the
                    // "crackling" feel without obscuring the main path.
                    const forkCount = 5;
                    for (let f = 0; f < forkCount; f++) {
                        const segIdx = 1 + Math.floor(Math.random() * (segments - 1));
                        const [bx, by] = path[segIdx];
                        // Direction roughly perpendicular with random sign + tilt
                        const sign = Math.random() < 0.5 ? -1 : 1;
                        const tilt = (Math.random() - 0.5) * 0.6;
                        const fdx = (perpX * sign + (dx / dist) * tilt) * (12 + Math.random() * 26);
                        const fdy = (perpY * sign + (dy / dist) * tilt) * (12 + Math.random() * 26);
                        // 3-step jagged sub-bolt
                        const fp = [
                            [bx, by],
                            [bx + fdx * 0.5 + (Math.random() - 0.5) * 6, by + fdy * 0.5 + (Math.random() - 0.5) * 6],
                            [bx + fdx, by + fdy]
                        ];
                        g.lineStyle(4, 0x2060ff, alpha * 0.4 * strike * flicker);
                        g.moveTo(fp[0][0], fp[0][1]); g.lineTo(fp[1][0], fp[1][1]); g.lineTo(fp[2][0], fp[2][1]);
                        g.lineStyle(2, 0xa0d0ff, alpha * 0.7 * strike);
                        g.moveTo(fp[0][0], fp[0][1]); g.lineTo(fp[1][0], fp[1][1]); g.lineTo(fp[2][0], fp[2][1]);
                        g.lineStyle(1, 0xffffff, alpha * 0.9 * strike);
                        g.moveTo(fp[0][0], fp[0][1]); g.lineTo(fp[1][0], fp[1][1]); g.lineTo(fp[2][0], fp[2][1]);
                        g.lineStyle(0);
                    }

                    // Impact burst at the target — radial spark + bright flash.
                    if (progress < 0.55) {
                        const burstA = (1.0 - progress / 0.55);
                        // Big soft halo
                        g.beginFill(0x80c0ff, alpha * 0.35 * burstA);
                        g.drawCircle(tx, ty, 28 * burstA + 12);
                        g.endFill();
                        // Tighter electric core
                        g.beginFill(0xe0f0ff, alpha * 0.7 * burstA);
                        g.drawCircle(tx, ty, 12 * burstA + 6);
                        g.endFill();
                        // White-hot center
                        g.beginFill(0xffffff, Math.min(1, alpha * burstA * 1.2));
                        g.drawCircle(tx, ty, 5 * burstA + 2);
                        g.endFill();
                        // Radial spark spokes
                        const spokes = 10;
                        g.lineStyle(2, 0xffffff, alpha * 0.85 * burstA);
                        for (let i = 0; i < spokes; i++) {
                            const a = (i / spokes) * Math.PI * 2 + elapsed * 0.02;
                            const len = 14 + 18 * burstA + Math.random() * 8;
                            g.moveTo(tx, ty);
                            g.lineTo(tx + Math.cos(a) * len, ty + Math.sin(a) * len);
                        }
                        g.lineStyle(0);
                    }

                    // Origin-side glow — small steady flicker so the player feels
                    // like they're actively channeling the bolt.
                    g.beginFill(0x80c0ff, alpha * 0.45 * strike * flicker);
                    g.drawCircle(sx, sy, 6 + 2 * Math.sin(elapsed * 0.05));
                    g.endFill();
                    g.beginFill(0xffffff, alpha * 0.7 * strike);
                    g.drawCircle(sx, sy, 3);
                    g.endFill();
                    break;
                }

                case 4: // CURSE_RADIUS — boss grenade (rawTier >= 10) takes
                        // a solid red "danger zone" path so the player can
                        // read the bomb landing site through bullet clutter.
                        // Plain CURSE_RADIUS (rawTier 0-6) keeps the dark-
                        // swirl visual used by other curse-like effects.
                    if (rawTier >= 10) {
                        // Near-fully-opaque red disc, snaps to full radius
                        // immediately (no expand-in), pulsing thick outline.
                        // Mirror of the native client's renderAoeEffect
                        // tier-gated path so the two clients look the same.
                        g.beginFill(0xff0d0d, alpha * 0.95);
                        g.drawCircle(sx, sy, r);
                        g.endFill();
                        const urgency = 0.85 + 0.15 * Math.sin(elapsed * 0.025);
                        g.lineStyle(8, 0xff3333, alpha * urgency);
                        g.drawCircle(sx, sy, r);
                        g.drawCircle(sx, sy, r * 0.97);
                        g.drawCircle(sx, sy, r * 1.03);
                        g.lineStyle(6, 0xff7355, alpha * 0.85);
                        g.drawCircle(sx, sy, r * 0.9);
                        g.drawCircle(sx, sy, r * 1.1);
                        g.lineStyle(0);
                    } else {
                        g.lineStyle(2, 0x8040a0, alpha * 0.5);
                        g.drawCircle(sx, sy, r);
                        g.lineStyle(0);
                        for (let i = 0; i < 10; i++) {
                            const a = (i / 10) * Math.PI * 2 + elapsed * 0.004;
                            const dr = r * (0.4 + 0.5 * Math.sin(elapsed * 0.006 + i));
                            g.beginFill(0x6020a0, alpha * 0.4);
                            g.drawCircle(sx + Math.cos(a) * dr, sy + Math.sin(a) * dr, 2);
                            g.endFill();
                        }
                    }
                    break;

                case 5: { // POISON — either throw arc (line) or splash (AoE)
                    const isThrow = fx.targetX !== undefined && fx.targetY !== undefined
                            && (fx.targetX !== 0 || fx.targetY !== 0) && r === 0;
                    if (isThrow) {
                        // Chunky parabolic vial / grenade throw arc.
                        // Default = green assassin poison vial.
                        // rawTier >= 10 sentinel = red Inferno Demon grenade
                        // (matches native client renderPoisonThrow's tier
                        // gate so both clients look identical).
                        const redGrenade = rawTier >= 10;
                        const trailColor = redGrenade ? 0xe6280f : 0x339920;
                        const dripColor  = redGrenade ? 0xc01505 : 0x2a8818;
                        const glowColor  = redGrenade ? 0xff3315 : 0x30771a;
                        const bodyColor  = redGrenade ? 0xff4d0d : 0x40cc30;
                        const coreColor  = redGrenade ? 0xffd955 : 0x90ff70;

                        const tx = this.worldToScreen(fx.targetX, fx.targetY, gameState).x;
                        const ty = this.worldToScreen(fx.targetX, fx.targetY, gameState).y;
                        const pdx = tx - sx, pdy = ty - sy;
                        const pdist = Math.sqrt(pdx * pdx + pdy * pdy);
                        const arcH = pdist * 0.5;
                        const vialFrac = Math.min(progress, 1.0);
                        const steps = 20;

                        // Thick trail behind vial
                        for (let i = 0; i < steps; i++) {
                            const f0 = i / steps, f1 = (i + 1) / steps;
                            if (f1 > vialFrac) break;
                            const x0 = sx + pdx * f0, y0 = sy + pdy * f0 - 4 * arcH * f0 * (1 - f0);
                            const x1 = sx + pdx * f1, y1 = sy + pdy * f1 - 4 * arcH * f1 * (1 - f1);
                            const thick = 2 + 6 * (f1 / Math.max(vialFrac, 0.01));
                            const ta = 0.15 + 0.4 * (f1 / Math.max(vialFrac, 0.01));
                            g.lineStyle(thick, trailColor, ta);
                            g.moveTo(x0, y0);
                            g.lineTo(x1, y1);
                        }
                        g.lineStyle(0);

                        // Dripping / sparking particles
                        for (let i = 0; i < 5; i++) {
                            const pf = vialFrac * (0.3 + 0.7 * i / 5);
                            const px2 = sx + pdx * pf;
                            const py2 = sy + pdy * pf - 4 * arcH * pf * (1 - pf);
                            const dripOff = progress * 20 * (i + 1) / 5;
                            const da = Math.max(0, 0.5 - progress * 0.6);
                            if (da > 0) {
                                g.beginFill(dripColor, da);
                                g.drawRect(px2 - 2, py2 + dripOff, 4, 3 + i);
                                g.endFill();
                            }
                        }

                        // Fat vial / grenade blob
                        if (vialFrac < 1.0) {
                            const vx = sx + pdx * vialFrac;
                            const vy = sy + pdy * vialFrac - 4 * arcH * vialFrac * (1 - vialFrac);
                            g.beginFill(glowColor, 0.4);
                            g.drawCircle(vx, vy, 10);
                            g.endFill();
                            g.beginFill(bodyColor, 0.9);
                            g.drawCircle(vx, vy, 7);
                            g.endFill();
                            g.beginFill(coreColor, 0.7);
                            g.drawCircle(vx - 2, vy - 2, 3);
                            g.endFill();
                        }
                    } else {
                        // AoE poison splash — chunky toxic cloud, expands fast then
                        // lingers. Filled translucent body + thick outline + drifting
                        // bubbles so it reads at a glance.
                        const expand = 0.4 + progress * 0.6;
                        const cloudR = r * expand;
                        // Soft outer halo — tier-coloured for instant tier read
                        g.beginFill(tierColor, alpha * 0.25);
                        g.drawCircle(sx, sy, cloudR * 1.1);
                        g.endFill();
                        // Main cloud body — saturated green fill
                        g.beginFill(0x4cc530, alpha * 0.4);
                        g.drawCircle(sx, sy, cloudR);
                        g.endFill();
                        // Thick tier-tinted border
                        g.lineStyle(4, tierColor, alpha * 0.9);
                        g.drawCircle(sx, sy, cloudR);
                        g.lineStyle(2, 0xa0ff70, alpha * 0.7);
                        g.drawCircle(sx, sy, cloudR * 0.85);
                        g.lineStyle(0);
                        // Drifting toxic bubbles — large, varied positions
                        for (let i = 0; i < 14; i++) {
                            const a = (i / 14) * Math.PI * 2 + elapsed * 0.003;
                            const wobble = Math.sin(elapsed * 0.005 + i) * 0.15;
                            const dist2 = cloudR * (0.45 + wobble);
                            const bx = sx + Math.cos(a) * dist2;
                            const by = sy + Math.sin(a) * dist2;
                            // Halo
                            g.beginFill(0x80e060, alpha * 0.4);
                            g.drawCircle(bx, by, 7);
                            g.endFill();
                            // Bubble core
                            g.beginFill(0xc0ff80, alpha * 0.85);
                            g.drawCircle(bx, by, 4);
                            g.endFill();
                        }
                        // Central skull-fume burst — bright pulse
                        const fumePulse = 0.5 + 0.5 * Math.sin(elapsed * 0.012);
                        g.beginFill(0x60ff40, alpha * 0.7 * fumePulse);
                        g.drawCircle(sx, sy, cloudR * 0.25);
                        g.endFill();
                    }
                    break;
                }

                case 6: { // TRAP — thrown arc (grenade) then persistent ground ring
                    const isThrow = fx.targetX !== undefined && fx.targetY !== undefined
                            && (fx.targetX !== 0 || fx.targetY !== 0) && r === 0;
                    if (isThrow) {
                        // Parabolic trap throw arc (800ms flight)
                        const tx = this.worldToScreen(fx.targetX, fx.targetY, gameState).x;
                        const ty = this.worldToScreen(fx.targetX, fx.targetY, gameState).y;
                        const pdx = tx - sx, pdy = ty - sy;
                        const pdist = Math.sqrt(pdx * pdx + pdy * pdy);
                        const arcH = pdist * 0.5;
                        const trapFrac = Math.min(progress, 1.0);
                        const steps = 20;

                        // Amber trail behind trap
                        for (let i = 0; i < steps; i++) {
                            const f0 = i / steps, f1 = (i + 1) / steps;
                            if (f1 > trapFrac) break;
                            const x0 = sx + pdx * f0, y0 = sy + pdy * f0 - 4 * arcH * f0 * (1 - f0);
                            const x1 = sx + pdx * f1, y1 = sy + pdy * f1 - 4 * arcH * f1 * (1 - f1);
                            const thick = 1 + 3 * (f1 / Math.max(trapFrac, 0.01));
                            const ta = 0.1 + 0.3 * (f1 / Math.max(trapFrac, 0.01));
                            g.lineStyle(thick, 0x996622, ta);
                            g.moveTo(x0, y0);
                            g.lineTo(x1, y1);
                        }
                        g.lineStyle(0);

                        // Spinning trap object
                        if (trapFrac < 1.0) {
                            const vx = sx + pdx * trapFrac;
                            const vy = sy + pdy * trapFrac - 4 * arcH * trapFrac * (1 - trapFrac);
                            g.beginFill(0x664411, 0.5);
                            g.drawCircle(vx, vy, 9);
                            g.endFill();
                            g.beginFill(0xcc8833, 0.9);
                            g.drawCircle(vx, vy, 6);
                            g.endFill();
                            // Teeth marks on the trap
                            for (let i = 0; i < 4; i++) {
                                const a = (i / 4) * Math.PI * 2 + elapsed * 0.01;
                                g.beginFill(0xffcc44, 0.8);
                                g.drawRect(vx + Math.cos(a) * 4 - 1, vy + Math.sin(a) * 4 - 1, 2, 2);
                                g.endFill();
                            }
                        }
                    } else {
                        // Persistent ground trap ring — armed snare with
                        // INWARD-facing teeth. Bright multi-layer ring +
                        // hazardous fill so the trap is unmistakable, plus
                        // 14 sharp triangles ringing the perimeter pointing
                        // toward the center to read as "snare jaws".
                        this._drawSnareRing(g, sx, sy, r, elapsed, progress, tierColor, alpha);
                    }
                    break;
                }

                case 7: { // TRAP_PLACED — persistent armed trap ring
                    this._drawSnareRing(g, sx, sy, r, elapsed, progress, tierColor, alpha);
                    break;
                }

                case 8: { // TRAP_TRIGGER — closing circle snap + flash
                    const closeR = r * (1.0 - progress);
                    const flashAlpha = progress < 0.3 ? 1.0 : Math.max(0, 1.0 - (progress - 0.3) / 0.7);

                    // SNAP FLASH — bright orange-white flash at snap moment,
                    // bigger than before so the trigger reads as VIOLENT.
                    if (progress < 0.25) {
                        const sA = (1 - progress / 0.25);
                        g.beginFill(0xffffff, sA * 0.85);
                        g.drawCircle(sx, sy, r * 0.5);
                        g.endFill();
                        g.beginFill(0xffaa00, sA * 0.7);
                        g.drawCircle(sx, sy, r * 0.85);
                        g.endFill();
                    }

                    // Closing tier-coloured outer ring + warm amber inner.
                    g.lineStyle(4, tierColor, flashAlpha * 0.95);
                    g.drawCircle(sx, sy, closeR);
                    g.lineStyle(2, 0xffcc44, flashAlpha * 0.6);
                    g.drawCircle(sx, sy, closeR * 0.7);
                    g.lineStyle(0);

                    // JAW-SHUTTING TEETH — 8 inward-pointing triangles closing
                    // toward center as the ring shrinks. Reads as a snare
                    // SNAPPING shut on a target. Bright steel-color so the
                    // bite moment is unmistakable.
                    const teeth = 8;
                    for (let i = 0; i < teeth; i++) {
                        const a = (i / teeth) * Math.PI * 2 + elapsed * 0.001;
                        const tipR = closeR + 4;
                        const baseR = closeR + 18;
                        const tipX = sx + Math.cos(a) * tipR;
                        const tipY = sy + Math.sin(a) * tipR;
                        // Two base points perpendicular to the radial direction
                        const perpA = a + Math.PI / 2;
                        const halfBase = 5;
                        const b1X = sx + Math.cos(a) * baseR + Math.cos(perpA) * halfBase;
                        const b1Y = sy + Math.sin(a) * baseR + Math.sin(perpA) * halfBase;
                        const b2X = sx + Math.cos(a) * baseR - Math.cos(perpA) * halfBase;
                        const b2Y = sy + Math.sin(a) * baseR - Math.sin(perpA) * halfBase;
                        // Steel body
                        g.beginFill(0xa0a0b0, flashAlpha * 0.92);
                        g.drawPolygon([tipX, tipY, b1X, b1Y, b2X, b2Y]);
                        g.endFill();
                        // Bright edge highlight
                        g.beginFill(0xffffff, flashAlpha * 0.75);
                        g.drawPolygon([
                            tipX, tipY,
                            (tipX + b1X) / 2, (tipY + b1Y) / 2,
                            (tipX + b2X) / 2, (tipY + b2Y) / 2,
                        ]);
                        g.endFill();
                    }

                    // BLOOD SPATTER — 8 small dark-red flecks flying OUTWARD
                    // from the snap point after the bite lands (progress >
                    // 0.3). Sells the "trap drew blood" impact.
                    if (progress >= 0.25) {
                        const sprayT = (progress - 0.25) / 0.75;
                        for (let i = 0; i < 8; i++) {
                            const seed = i * 0.737;
                            const a = (seed * Math.PI * 2) % (Math.PI * 2);
                            const dist = sprayT * (40 + seed * 22);
                            const fx_ = sx + Math.cos(a) * dist;
                            const fy_ = sy + Math.sin(a) * dist + sprayT * sprayT * 12;
                            const flA = alpha * (1 - sprayT) * 0.85;
                            if (flA <= 0.04) continue;
                            g.beginFill(0x8c1010, flA);
                            g.drawCircle(fx_, fy_, 2.5);
                            g.endFill();
                            g.beginFill(0xc8302a, flA * 0.7);
                            g.drawCircle(fx_, fy_, 1.5);
                            g.endFill();
                        }
                    }

                    // Inward-rushing amber pellets just outside the closing ring.
                    for (let i = 0; i < 8; i++) {
                        const a = (i / 8) * Math.PI * 2;
                        const pr = closeR + 8;
                        g.beginFill(0xffcc44, flashAlpha * 0.7);
                        g.drawCircle(sx + Math.cos(a) * pr, sy + Math.sin(a) * pr, 2);
                        g.endFill();
                    }
                    break;
                }

                case 9: { // SMOKE_POOF — rogue cloak vanish
                    const puffR = r * (0.6 + progress * 1.4);

                    // 12 (was 6) overlapping puff circles, rotating slowly
                    // for a billowy expand-and-drift feel.
                    for (let i = 0; i < 12; i++) {
                        const a = (i / 12) * Math.PI * 2 + elapsed * 0.002;
                        const dist = puffR * (0.30 + 0.20 * (i % 2));
                        const px = sx + Math.cos(a) * dist;
                        const py = sy + Math.sin(a) * dist;
                        const pr = puffR * (0.55 + 0.12 * Math.sin(elapsed * 0.01 + i));
                        g.beginFill(tierColor, alpha * 0.18);
                        g.drawCircle(px, py, pr);
                        g.endFill();
                        g.beginFill(0x808080, alpha * 0.32);
                        g.drawCircle(px, py, pr * 0.78);
                        g.endFill();
                        g.beginFill(0x404040, alpha * 0.4);
                        g.drawCircle(px, py, pr * 0.45);
                        g.endFill();
                    }

                    // DAGGER SILHOUETTES briefly fanning outward at the
                    // start — 4 small diamond-edged shapes pointing
                    // outward, fading by 30% of duration. Sells "blades
                    // drawn during the vanish" without committing to
                    // long-lasting daggers.
                    if (progress < 0.35) {
                        const dagA = (1 - progress / 0.35) * alpha;
                        const dCount = 4;
                        for (let i = 0; i < dCount; i++) {
                            const a = (i / dCount) * Math.PI * 2 + Math.PI / 4;
                            const reach = puffR * (0.55 + progress * 0.6);
                            const dx = sx + Math.cos(a) * reach;
                            const dy = sy + Math.sin(a) * reach;
                            const cs = Math.cos(a), sn = Math.sin(a);
                            // Steel sliver: long, narrow diamond
                            g.beginFill(0xb0b0c0, dagA * 0.85);
                            g.drawPolygon([
                                dx + cs * 8,        dy + sn * 8,
                                dx + sn * 2.5,      dy - cs * 2.5,
                                dx - cs * 4,        dy - sn * 4,
                                dx - sn * 2.5,      dy + cs * 2.5,
                            ]);
                            g.endFill();
                            // Bright edge highlight
                            g.beginFill(0xffffff, dagA * 0.9);
                            g.drawPolygon([
                                dx + cs * 7,    dy + sn * 7,
                                dx + sn * 1,    dy - cs * 1,
                                dx - cs * 2,    dy - sn * 2,
                                dx - sn * 1,    dy + cs * 1,
                            ]);
                            g.endFill();
                        }
                    }

                    // POP flash at the start — three-layer (white core,
                    // tier-tinted mid, dark-purple outer ring fading in).
                    if (progress < 0.30) {
                        const flashA = 1.0 - progress / 0.30;
                        // Outer chromatic ring
                        g.lineStyle(4, tierColor, flashA * 0.75);
                        g.drawCircle(sx, sy, puffR * 0.7 * (1 + progress * 1.2));
                        g.lineStyle(0);
                        // Mid tier halo
                        g.beginFill(tierColor, flashA * 0.55);
                        g.drawCircle(sx, sy, puffR * 0.55 * (1 + progress));
                        g.endFill();
                        // Bright white core
                        g.beginFill(0xffffff, flashA * 0.85);
                        g.drawCircle(sx, sy, puffR * 0.35 * (1 + progress));
                        g.endFill();
                    }

                    // EMBER FLECKS — 10 small bright sparks drifting outward
                    // and upward, color-shifting through warm orange (the
                    // "burnt cloth" / smoke-grenade flavor). Seeded for
                    // stable per-frame motion.
                    for (let i = 0; i < 10; i++) {
                        const seed = i * 0.439;
                        const phase = (progress * 1.6 + seed) % 1.0;
                        const a = (seed * Math.PI * 2 + elapsed * 0.001) % (Math.PI * 2);
                        const dist = puffR * 0.4 + phase * puffR * 0.7;
                        const lift = phase * 28;
                        const ex = sx + Math.cos(a) * dist;
                        const ey = sy + Math.sin(a) * dist - lift;
                        const eA = alpha * (1 - phase) * 0.95;
                        if (eA <= 0.05) continue;
                        // Outer warm orange halo
                        g.beginFill(0xff8030, eA * 0.6);
                        g.drawCircle(ex, ey, 3);
                        g.endFill();
                        // Bright yellow-white core
                        g.beginFill(0xffff80, eA * 0.95);
                        g.drawCircle(ex, ey, 1.5);
                        g.endFill();
                    }

                    // Drifting grey wisps rising upward — 12 (was 8).
                    for (let i = 0; i < 12; i++) {
                        const seed = i * 0.83;
                        const driftA = (seed * 1.7) % (Math.PI * 2);
                        const lift = 18 * progress * (1 + (i & 1));
                        const wx = sx + Math.cos(driftA) * (puffR * 0.4) + (i - 6) * 3;
                        const wy = sy + Math.sin(driftA) * (puffR * 0.2) - lift;
                        g.beginFill(0xa0a0a0, alpha * 0.55);
                        g.drawCircle(wx, wy, 4 - progress * 2);
                        g.endFill();
                    }
                    break;
                }

                case 10: { // WIZARD_BURST — arcane release at cast
                    const burstR = r * (0.5 + progress * 0.6);

                    // Filled magic-circle floor.
                    g.beginFill(tierColor, alpha * 0.18);
                    g.drawCircle(sx, sy, burstR);
                    g.endFill();

                    // EXPANDING RUNE-RING WAVES — two staggered rings sweep
                    // outward beyond the burst radius for a propagating-magic
                    // feel. Each ring is a thin tier-colored stroke that
                    // expands + fades.
                    for (let w = 0; w < 2; w++) {
                        const waveDelay = w * 0.20;
                        const wt = Math.max(0, (progress - waveDelay)) / Math.max(0.001, 1 - waveDelay);
                        if (wt <= 0 || wt >= 1) continue;
                        const wR = burstR * (1.0 + wt * 0.9);
                        const wA = alpha * (1 - wt) * 0.75;
                        g.lineStyle(2.5, tierColor, wA);
                        g.drawCircle(sx, sy, wR);
                        g.lineStyle(1.5, 0xffffff, wA * 0.6);
                        g.drawCircle(sx, sy, wR * 0.97);
                        g.lineStyle(0);
                    }

                    // Two main runic rings.
                    g.lineStyle(3, tierColor, alpha * 0.85);
                    g.drawCircle(sx, sy, burstR);
                    g.lineStyle(2, 0xffffff, alpha * 0.85);
                    g.drawCircle(sx, sy, burstR * 0.78);
                    g.lineStyle(0);

                    // GLYPH HEXAGRAM — two interlocking triangles (Star of
                    // David shape) inscribed in the inner ring, rotating
                    // slowly. Bright magical signature for the cast moment.
                    const glyphR = burstR * 0.55;
                    const rot = elapsed * 0.003;
                    g.lineStyle(2, tierColor, alpha * 0.75);
                    // Upright triangle
                    g.drawPolygon([
                        sx + Math.cos(rot - Math.PI / 2) * glyphR,             sy + Math.sin(rot - Math.PI / 2) * glyphR,
                        sx + Math.cos(rot + Math.PI / 6) * glyphR,             sy + Math.sin(rot + Math.PI / 6) * glyphR,
                        sx + Math.cos(rot + 5 * Math.PI / 6) * glyphR,         sy + Math.sin(rot + 5 * Math.PI / 6) * glyphR,
                    ]);
                    // Inverted triangle
                    g.drawPolygon([
                        sx + Math.cos(rot + Math.PI / 2) * glyphR,             sy + Math.sin(rot + Math.PI / 2) * glyphR,
                        sx + Math.cos(rot - Math.PI / 6) * glyphR,             sy + Math.sin(rot - Math.PI / 6) * glyphR,
                        sx + Math.cos(rot + 7 * Math.PI / 6) * glyphR,         sy + Math.sin(rot + 7 * Math.PI / 6) * glyphR,
                    ]);
                    g.lineStyle(0);

                    // Six rune-points orbiting on the inner ring.
                    const runes = 6;
                    for (let i = 0; i < runes; i++) {
                        const a = (i / runes) * Math.PI * 2 + elapsed * 0.006;
                        const px = sx + Math.cos(a) * burstR;
                        const py = sy + Math.sin(a) * burstR;
                        g.beginFill(tierColor, alpha * 0.55);
                        g.drawCircle(px, py, 8);
                        g.endFill();
                        g.beginFill(0xffffff, alpha * 0.95);
                        g.drawPolygon([px, py - 5, px + 4, py, px, py + 5, px - 4, py]);
                        g.endFill();
                    }

                    // Radial spokes that fade as the burst expands.
                    const spokeA = alpha * (1.0 - progress * 0.7);
                    g.lineStyle(2, 0xffffff, spokeA);
                    for (let i = 0; i < 8; i++) {
                        const a = (i / 8) * Math.PI * 2;
                        const inner = burstR * 0.2;
                        const outer = burstR * 0.95;
                        g.moveTo(sx + Math.cos(a) * inner, sy + Math.sin(a) * inner);
                        g.lineTo(sx + Math.cos(a) * outer, sy + Math.sin(a) * outer);
                    }
                    g.lineStyle(0);

                    // SPARKLE PARTICLES converging inward at cast — 8 tiny
                    // motes streaming from edge toward center during the
                    // first 30% (energy gathering moment).
                    if (progress < 0.30) {
                        const gt = progress / 0.30;
                        const eased = 1 - Math.pow(1 - gt, 2);
                        for (let i = 0; i < 8; i++) {
                            const a = (i / 8) * Math.PI * 2;
                            const dist = burstR * 1.4 * (1 - eased);
                            const px = sx + Math.cos(a) * dist;
                            const py = sy + Math.sin(a) * dist;
                            g.beginFill(0xffffff, alpha * 0.9);
                            g.drawCircle(px, py, 2 + (1 - eased) * 2);
                            g.endFill();
                            g.beginFill(tierColor, alpha * 0.55);
                            g.drawCircle(px, py, 5 + (1 - eased) * 3);
                            g.endFill();
                        }
                    }

                    // Initial flash at cast — bigger + chromatic edge.
                    if (progress < 0.25) {
                        const flashA = 1.0 - progress / 0.25;
                        g.beginFill(0xffffff, flashA * 0.85);
                        g.drawCircle(sx, sy, burstR * 0.5);
                        g.endFill();
                        g.beginFill(tierColor, flashA * 0.65);
                        g.drawCircle(sx, sy, burstR * 0.75);
                        g.endFill();
                    }

                    // Bright pulsing core.
                    g.beginFill(tierColor, alpha * 0.75);
                    g.drawCircle(sx, sy, burstR * 0.18);
                    g.endFill();
                    break;
                }

                case 11: { // KNIGHT_SHOCKWAVE — forward thrust shield bash
                    // Conveys "knight winds up briefly, then THRUSTS the
                    // shield FORWARD with the stun". Phases compressed so
                    // the slam lands roughly when the projectiles do —
                    // earlier versions had the impact arrive long after
                    // the projectiles already hit. REACH is now the
                    // ACTUAL distance to the cursor (capped) so the
                    // animation finishes where the shield projectiles
                    // land rather than at a fixed offset.

                    const _ts11 = this.worldToScreen(fx.targetX, fx.targetY, gameState);
                    const tx11 = _ts11.x, ty11 = _ts11.y;
                    let kdx = tx11 - sx, kdy = ty11 - sy;
                    const kdist = Math.sqrt(kdx * kdx + kdy * kdy);
                    const dirX = kdist > 0.5 ? kdx / kdist : 1;
                    const dirY = kdist > 0.5 ? kdy / kdist : 0;
                    const perpX = -dirY, perpY = dirX;

                    // Reach the actual cursor distance, clamped to a
                    // sane minimum + maximum so cursor-on-knight clicks
                    // and far-cursor stretches both look sensible.
                    const REACH = Math.max(60, Math.min(280, kdist));
                    // Compressed phase timings — total fx duration is
                    // 600ms (down from 900ms) and the slam lands at 50%
                    // (~300ms) so it matches the visible projectile
                    // arrival roughly.
                    const WINDUP_END = 0.12;
                    const THRUST_END = 0.50;
                    const SLAM_END = 0.70;

                    // ── Ground-shadow streak along the thrust axis ──────
                    // Faint dark band on the ground from the knight to the
                    // slam point — gives the thrust visual weight.
                    const streakStart = -40;
                    const streakEnd = REACH * Math.min(1.2, progress * 1.4);
                    const startX = sx + dirX * streakStart, startY = sy + dirY * streakStart;
                    const endX = sx + dirX * streakEnd, endY = sy + dirY * streakEnd;
                    g.lineStyle(28, tierColor, alpha * 0.10);
                    g.moveTo(startX, startY); g.lineTo(endX, endY);
                    g.lineStyle(16, tierColor, alpha * 0.22);
                    g.moveTo(startX, startY); g.lineTo(endX, endY);
                    g.lineStyle(6, 0x000000, alpha * 0.45);
                    g.moveTo(startX, startY); g.lineTo(endX, endY);
                    g.lineStyle(0);

                    // ── Force chevrons sweeping forward ─────────────────
                    // 6 chevrons stagger in along the thrust axis. Each
                    // chevron is a V-shape pointing forward, with its
                    // axial position along the dash line driven by
                    // (progress - phaseOffset). At wind-up they crouch
                    // behind the knight; during thrust they fly forward
                    // through the player and out the front.
                    const chevCount = 6;
                    for (let i = 0; i < chevCount; i++) {
                        // Per-chevron phase offset so the back chevrons
                        // emerge first, leading chevrons trail behind a
                        // fraction of a beat.
                        const phaseOff = i * 0.045;
                        // Position along thrust axis: -0.6 (behind knight)
                        // → +1.2 (past the slam point).
                        let lt;
                        if (progress < WINDUP_END) {
                            // Wind-up: gather behind. Lines drift slightly
                            // backward as the knight braces.
                            const t = progress / WINDUP_END;
                            lt = -0.55 - 0.10 * t - i * 0.08;
                        } else if (progress < THRUST_END) {
                            // Thrust: ease-in-out forward.
                            const t = Math.max(0, Math.min(1,
                                    (progress - WINDUP_END - phaseOff)
                                    / (THRUST_END - WINDUP_END - phaseOff)));
                            const eased = t * t * (3 - 2 * t);
                            const startLT = -0.55 - 0.10 - i * 0.08;
                            const endLT = 1.20 - i * 0.05;
                            lt = startLT + (endLT - startLT) * eased;
                        } else {
                            // Slam aftermath: chevrons hold at the front,
                            // fading.
                            lt = 1.20 - i * 0.05;
                        }

                        const cx = sx + dirX * REACH * lt;
                        const cy = sy + dirY * REACH * lt;
                        // Fade based on how close the chevron is to its
                        // active range (-0.6 to 1.2). Beyond that, fade.
                        const ltClamped = Math.max(-0.7, Math.min(1.3, lt));
                        const distFromCore = Math.max(0, ltClamped - 1.0);
                        const aheadFade = 1 - distFromCore * 1.8;
                        const fade = alpha * Math.max(0.2, aheadFade) * (1 - i * 0.06);

                        // Chevron geometry: V-shape, tip pointing forward.
                        // Larger trailing chevrons, smaller leading ones.
                        const arm = 22 - i * 2.2;
                        const tipFwd = arm * 0.55;
                        const tipX = cx + dirX * tipFwd;
                        const tipY = cy + dirY * tipFwd;
                        const back1X = cx + perpX * arm - dirX * arm * 0.4;
                        const back1Y = cy + perpY * arm - dirY * arm * 0.4;
                        const back2X = cx - perpX * arm - dirX * arm * 0.4;
                        const back2Y = cy - perpY * arm - dirY * arm * 0.4;

                        // Outer tier-coloured stroke
                        g.lineStyle(7, tierColor, fade * 0.85);
                        g.moveTo(back1X, back1Y);
                        g.lineTo(tipX, tipY);
                        g.lineTo(back2X, back2Y);
                        // Inner black underlay for silhouette pop on bright tiles
                        g.lineStyle(3, 0x000000, fade * 0.6);
                        g.moveTo(back1X, back1Y);
                        g.lineTo(tipX, tipY);
                        g.lineTo(back2X, back2Y);
                        // Bright white core
                        g.lineStyle(2, 0xffffff, fade * 0.95);
                        g.moveTo(back1X, back1Y);
                        g.lineTo(tipX, tipY);
                        g.lineTo(back2X, back2Y);
                        g.lineStyle(0);
                    }

                    // ── Brace flash behind knight during wind-up ────────
                    // Small tier-coloured dust burst at the knight's feet
                    // as they crouch into the thrust.
                    if (progress < WINDUP_END) {
                        const wt = progress / WINDUP_END;
                        const brakeA = alpha * (1 - wt) * 0.7;
                        const braceX = sx - dirX * 18;
                        const braceY = sy - dirY * 18;
                        g.beginFill(0x553322, brakeA * 0.5);
                        g.drawCircle(braceX, braceY, 14 + wt * 8);
                        g.endFill();
                        g.beginFill(tierColor, brakeA * 0.4);
                        g.drawCircle(braceX, braceY, 10 + wt * 6);
                        g.endFill();
                    }

                    // ── Slam impact at the front ───────────────────────
                    // Big punchy burst when the thrust reaches its peak.
                    // Anchored at the FRONT of the thrust (REACH px ahead
                    // of the knight in the dash direction).
                    if (progress >= WINDUP_END) {
                        const slamProg = Math.max(0, Math.min(1,
                                (progress - WINDUP_END) / (SLAM_END - WINDUP_END)));
                        // Slam alpha peaks near the THRUST_END moment, then fades.
                        const slamPeak = (THRUST_END - WINDUP_END) / (SLAM_END - WINDUP_END);
                        let slamA;
                        if (slamProg <= slamPeak) {
                            slamA = slamProg / slamPeak;
                        } else {
                            slamA = Math.max(0, 1 - (slamProg - slamPeak) / (1 - slamPeak));
                        }
                        slamA *= alpha;
                        if (slamA > 0.02) {
                            const slamX = sx + dirX * REACH;
                            const slamY = sy + dirY * REACH;
                            // Big tier halo
                            g.beginFill(tierColor, slamA * 0.55);
                            g.drawCircle(slamX, slamY, 38 + slamA * 18);
                            g.endFill();
                            // White-hot core
                            g.beginFill(0xffffff, slamA * 0.95);
                            g.drawCircle(slamX, slamY, 18 + slamA * 10);
                            g.endFill();
                            // Inner punch dot
                            g.beginFill(tierColor, slamA);
                            g.drawCircle(slamX, slamY, 8);
                            g.endFill();
                            // 12 radial spokes around the slam — heavy
                            // shield-bash impact lines.
                            g.lineStyle(3, 0xffffff, slamA * 0.9);
                            const spokes = 12;
                            for (let i = 0; i < spokes; i++) {
                                const a = (i / spokes) * Math.PI * 2;
                                const inner = 12;
                                const outer = 28 + slamA * 22;
                                g.moveTo(slamX + Math.cos(a) * inner, slamY + Math.sin(a) * inner);
                                g.lineTo(slamX + Math.cos(a) * outer, slamY + Math.sin(a) * outer);
                            }
                            g.lineStyle(0);
                            // Forward-only crack lines (asymmetric — the
                            // bash pushes ENERGY forward, not equally in
                            // all directions).
                            g.lineStyle(4, tierColor, slamA * 0.85);
                            for (let i = -1; i <= 1; i++) {
                                const tilt = i * 0.45;
                                const cTilt = Math.cos(tilt), sTilt = Math.sin(tilt);
                                const fX = dirX * cTilt - dirY * sTilt;
                                const fY = dirY * cTilt + dirX * sTilt;
                                g.moveTo(slamX, slamY);
                                g.lineTo(slamX + fX * (40 + slamA * 30), slamY + fY * (40 + slamA * 30));
                            }
                            g.lineStyle(0);
                        }
                    }

                    // ── Aftermath shockwaves — TWO staggered rings from slam ─
                    // First ring fires at THRUST_END, second one chases ~30%
                    // into the aftermath for a "doom-doom" double-thump that
                    // sells the bash as a heavyweight slam, not a single
                    // tap. Each ring expands further than the single-ring
                    // version (130 px outer vs 60 px).
                    if (progress >= THRUST_END) {
                        const aftT = (progress - THRUST_END) / (1.0 - THRUST_END);
                        const slamX = sx + dirX * REACH;
                        const slamY = sy + dirY * REACH;
                        // Primary ring
                        const r1 = 30 + aftT * 100;
                        const r1A = alpha * (1.0 - aftT) * 0.95;
                        g.lineStyle(7, tierColor, r1A);
                        g.drawCircle(slamX, slamY, r1);
                        g.lineStyle(3, 0xffffff, r1A);
                        g.drawCircle(slamX, slamY, r1 * 0.93);
                        // Trailing secondary ring — phase-shifted, thinner
                        if (aftT > 0.30) {
                            const aft2 = (aftT - 0.30) / 0.70;
                            const r2 = 24 + aft2 * 78;
                            const r2A = alpha * (1.0 - aft2) * 0.70;
                            g.lineStyle(4, tierColor, r2A);
                            g.drawCircle(slamX, slamY, r2);
                        }
                        g.lineStyle(0);
                    }

                    // ── Slam-moment white flash (very brief, very bright) ──
                    // Peaks right at THRUST_END for a single frame of impact
                    // pop, then fades over ~120 ms. Reads as the camera
                    // catching the highlight of the shield-bash contact.
                    {
                        const flashWindow = 0.20; // 20% of total fx duration
                        const flashCenter = THRUST_END;
                        const fdist = Math.abs(progress - flashCenter);
                        if (fdist < flashWindow) {
                            const flashA = (1 - fdist / flashWindow) * alpha * 0.75;
                            const flashX = sx + dirX * REACH;
                            const flashY = sy + dirY * REACH;
                            g.beginFill(0xffffff, flashA);
                            g.drawCircle(flashX, flashY, 56 + (1 - fdist / flashWindow) * 24);
                            g.endFill();
                            // Hot tier-colored mid-glow
                            g.beginFill(tierColor, flashA * 0.55);
                            g.drawCircle(flashX, flashY, 92);
                            g.endFill();
                        }
                    }

                    // ── Debris particles flying outward from slam ─────────
                    // 14 small chunks arc out radially from the impact point
                    // starting at THRUST_END. Mix of warm earth-tones and
                    // tier color so it reads as concrete-shield collision
                    // debris rather than another magic effect. Per-chunk
                    // size + angle is deterministic-on-i so the same effect
                    // animates consistently across frames.
                    if (progress >= THRUST_END) {
                        const debT = (progress - THRUST_END) / (1.0 - THRUST_END);
                        const slamX = sx + dirX * REACH;
                        const slamY = sy + dirY * REACH;
                        const PARTICLES = 14;
                        for (let i = 0; i < PARTICLES; i++) {
                            // Bias debris forward of the impact (3π/2 spread
                            // centered on the dash direction) so the spray
                            // reads as a directional bash, not omnidirectional.
                            const baseAng = Math.atan2(dirY, dirX);
                            const spread = (i / PARTICLES - 0.5) * Math.PI * 1.5;
                            const ang = baseAng + spread + (i * 1.3) * 0.02;
                            // Per-particle variation seeded by index.
                            const vScale = 0.7 + (i * 0.193 % 1) * 0.6;
                            const reach = 70 + vScale * 60;
                            // Eased fly-out (cubic ease-out)
                            const t = Math.min(1, debT * 1.3);
                            const eased = 1 - Math.pow(1 - t, 3);
                            const dx = Math.cos(ang) * reach * eased;
                            // Small gravity arc — pulls particle slightly
                            // toward the dash perpendicular as it flies.
                            const dy = Math.sin(ang) * reach * eased + eased * eased * 14;
                            const px = slamX + dx;
                            const py = slamY + dy;
                            const partA = alpha * (1 - eased) * 0.9;
                            const partR = 2.5 + (i % 3) * 1.5;
                            // Alternate tier color + warm earth for variety
                            const partColor = (i & 1) === 0 ? tierColor : 0x6b4423;
                            g.beginFill(partColor, partA);
                            g.drawCircle(px, py, partR);
                            g.endFill();
                            // Highlight pip on bigger chunks
                            if ((i & 1) === 0) {
                                g.beginFill(0xffffff, partA * 0.6);
                                g.drawCircle(px - partR * 0.3, py - partR * 0.3, partR * 0.4);
                                g.endFill();
                            }
                        }
                    }

                    // ── Ground crack lines radiating forward ──────────────
                    // 5 jagged crack lines fan out FORWARD from the impact
                    // point during the slam window, suggesting the ground
                    // cracking under the bash. Faded warm-brown so they
                    // read as fissures, not magic.
                    if (progress >= WINDUP_END && progress <= 0.85) {
                        const ct = (progress - WINDUP_END) / (0.85 - WINDUP_END);
                        const slamX = sx + dirX * REACH;
                        const slamY = sy + dirY * REACH;
                        const CRACKS = 5;
                        for (let i = 0; i < CRACKS; i++) {
                            const baseAng = Math.atan2(dirY, dirX);
                            const tilt = (i / (CRACKS - 1) - 0.5) * Math.PI * 0.7;
                            const ang = baseAng + tilt;
                            const len = 40 + ct * 50;
                            const cA = alpha * (1 - ct * 0.8) * 0.55;
                            // Each crack jags via 3 segments
                            const segs = 3;
                            let prevX = slamX, prevY = slamY;
                            g.lineStyle(3, 0x2a1810, cA);
                            for (let s = 1; s <= segs; s++) {
                                const segT = s / segs;
                                const jag = Math.sin(i * 4.3 + s * 1.7) * 5;
                                const cx = slamX + Math.cos(ang) * len * segT + Math.cos(ang + Math.PI / 2) * jag;
                                const cy = slamY + Math.sin(ang) * len * segT + Math.sin(ang + Math.PI / 2) * jag;
                                g.moveTo(prevX, prevY);
                                g.lineTo(cx, cy);
                                prevX = cx; prevY = cy;
                            }
                            g.lineStyle(0);
                        }
                    }
                    break;
                }

                case 14: { // PALADIN_SEAL — holy cross + divine light pillar
                    // Distinct from priest heal: a vertical beam of light
                    // with a radiant gold cross at the caster, ascending
                    // motes, and a slowly rotating halo. Reads as
                    // "consecration" rather than "AoE healing pulse".
                    const baseR = r * (0.55 + 0.45 * progress);
                    const goldA = alpha;

                    // Vertical pillar of light rising from the player —
                    // tall translucent rectangle with a soft falloff.
                    const pillarH = baseR * 2.4;
                    const pillarW = baseR * 0.55;
                    g.beginFill(tierColor, goldA * 0.18);
                    g.drawRect(sx - pillarW, sy - pillarH, pillarW * 2, pillarH);
                    g.endFill();
                    g.beginFill(0xfff0a0, goldA * 0.30);
                    g.drawRect(sx - pillarW * 0.55, sy - pillarH * 0.95, pillarW * 1.1, pillarH * 0.95);
                    g.endFill();
                    g.beginFill(0xffffff, goldA * 0.45);
                    g.drawRect(sx - pillarW * 0.20, sy - pillarH * 0.92, pillarW * 0.4, pillarH * 0.92);
                    g.endFill();

                    // Slowly rotating halo behind the cross — gives the
                    // cross something to be silhouetted against.
                    const haloR = baseR * 0.78;
                    g.beginFill(tierColor, goldA * 0.22);
                    g.drawCircle(sx, sy - baseR * 0.15, haloR);
                    g.endFill();
                    g.lineStyle(3, 0xffe070, goldA * 0.85);
                    g.drawCircle(sx, sy - baseR * 0.15, haloR);
                    g.lineStyle(2, 0xffffff, goldA * 0.6);
                    g.drawCircle(sx, sy - baseR * 0.15, haloR * 0.92);
                    g.lineStyle(0);

                    // Halo radial sun-rays — 12 spokes that pulse with elapsed.
                    const spokes = 12;
                    const spokePulse = 0.8 + 0.2 * Math.sin(elapsed * 0.012);
                    g.lineStyle(2, 0xfff0a0, goldA * 0.7 * spokePulse);
                    for (let i = 0; i < spokes; i++) {
                        const a = (i / spokes) * Math.PI * 2 + elapsed * 0.0015;
                        const inner = haloR * 0.95;
                        const outer = haloR * (1.15 + 0.08 * Math.sin(elapsed * 0.008 + i));
                        g.moveTo(sx + Math.cos(a) * inner, sy - baseR * 0.15 + Math.sin(a) * inner);
                        g.lineTo(sx + Math.cos(a) * outer, sy - baseR * 0.15 + Math.sin(a) * outer);
                    }
                    g.lineStyle(0);

                    // The cross itself — vertical beam + horizontal beam,
                    // each rendered as a stacked outer-glow + bright core.
                    const crossCx = sx;
                    const crossCy = sy - baseR * 0.15;
                    const vH = haloR * 1.55;            // vertical arm length
                    const vW = haloR * 0.18;            // beam thickness
                    const hH = haloR * 0.18;            // horizontal arm thickness
                    const hW = haloR * 1.05;            // horizontal arm length
                    const hOff = -vH * 0.12;            // horizontal sits slightly above center

                    // Outer tier-coloured glow (slightly bigger so it
                    // bleeds beyond the white core)
                    g.beginFill(tierColor, goldA * 0.55);
                    g.drawRect(crossCx - vW * 1.5, crossCy - vH * 0.55, vW * 3, vH * 1.1);
                    g.drawRect(crossCx - hW, crossCy + hOff - hH * 1.5, hW * 2, hH * 3);
                    g.endFill();
                    // Mid layer — warm gold
                    g.beginFill(0xffe070, goldA * 0.85);
                    g.drawRect(crossCx - vW, crossCy - vH * 0.5, vW * 2, vH);
                    g.drawRect(crossCx - hW * 0.95, crossCy + hOff - hH, hW * 1.9, hH * 2);
                    g.endFill();
                    // Bright white-hot core
                    g.beginFill(0xffffff, Math.min(1, goldA * 1.0));
                    g.drawRect(crossCx - vW * 0.45, crossCy - vH * 0.5, vW * 0.9, vH);
                    g.drawRect(crossCx - hW * 0.92, crossCy + hOff - hH * 0.45, hW * 1.84, hH * 0.9);
                    g.endFill();

                    // Cross-arm endpoint flares (small bright dots at the
                    // tip of each arm — "stars" on the cross)
                    const flareR = 4 + 2 * spokePulse;
                    g.beginFill(0xffffff, goldA * 0.9);
                    g.drawCircle(crossCx, crossCy - vH * 0.5, flareR);            // top
                    g.drawCircle(crossCx, crossCy + vH * 0.5, flareR);            // bottom
                    g.drawCircle(crossCx - hW * 0.95, crossCy + hOff, flareR);    // left
                    g.drawCircle(crossCx + hW * 0.95, crossCy + hOff, flareR);    // right
                    g.endFill();
                    g.beginFill(tierColor, goldA * 0.5);
                    g.drawCircle(crossCx, crossCy - vH * 0.5, flareR * 1.8);
                    g.drawCircle(crossCx, crossCy + vH * 0.5, flareR * 1.8);
                    g.drawCircle(crossCx - hW * 0.95, crossCy + hOff, flareR * 1.8);
                    g.drawCircle(crossCx + hW * 0.95, crossCy + hOff, flareR * 1.8);
                    g.endFill();

                    // Ascending divine motes — small bright dots that drift
                    // upward over the duration. Motes are seeded from the
                    // ground and rise, fading at the top, like prayer light.
                    const motes = 14;
                    for (let i = 0; i < motes; i++) {
                        const seed = i * 0.61;
                        // Each mote has its own phase offset so they don't
                        // all move in lockstep.
                        const phase = (progress + seed) % 1.0;
                        const moteA = Math.sin(phase * Math.PI) * goldA;
                        if (moteA <= 0.05) continue;
                        // Gentle horizontal drift via per-mote sine
                        const dx2 = Math.sin(seed * 7 + elapsed * 0.001) * baseR * 0.5;
                        const my = sy + baseR * 0.6 - phase * pillarH * 1.05;
                        const mx = sx + dx2;
                        // Outer warm halo
                        g.beginFill(0xffe070, moteA * 0.5);
                        g.drawCircle(mx, my, 5);
                        g.endFill();
                        // Bright core
                        g.beginFill(0xffffff, Math.min(1, moteA));
                        g.drawCircle(mx, my, 2.5);
                        g.endFill();
                    }

                    // Initial consecration flash at cast moment
                    if (progress < 0.18) {
                        const flashA = 1.0 - progress / 0.18;
                        g.beginFill(0xffffff, flashA * 0.95);
                        g.drawCircle(sx, sy, baseR * 0.55);
                        g.endFill();
                        g.beginFill(0xffe070, flashA * 0.7);
                        g.drawCircle(sx, sy, baseR * 0.85);
                        g.endFill();
                    }
                    break;
                }

                case 13: { // NINJA_DASH — vortex of slicing blades along the path
                    // Line from start (sx,sy) to end (targetX,targetY).
                    const _ts = this.worldToScreen(fx.targetX, fx.targetY, gameState);
                    const tx = _ts.x, ty = _ts.y;
                    const dx = tx - sx, dy = ty - sy;
                    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                    const dirX = dx / dist, dirY = dy / dist;
                    const perpX = -dirY, perpY = dirX;

                    // ── 1. Dash spine — soft tier aura, slim core ──────────
                    // Toned down significantly so the slashes/blades are
                    // the visual focus, not a wall of colour. Thin black
                    // outline added behind the white core for contrast on
                    // bright tile backgrounds.
                    g.lineStyle(20, tierColor, alpha * 0.10);
                    g.moveTo(sx, sy); g.lineTo(tx, ty);
                    g.lineStyle(10, tierColor, alpha * 0.25);
                    g.moveTo(sx, sy); g.lineTo(tx, ty);
                    g.lineStyle(5, 0x000000, alpha * 0.55);
                    g.moveTo(sx, sy); g.lineTo(tx, ty);
                    g.lineStyle(3, 0xffffff, alpha * 0.75);
                    g.moveTo(sx, sy); g.lineTo(tx, ty);
                    g.lineStyle(0);

                    // ── 2. Vortex of orbiting blades ─────────────────────────
                    // Blades distributed along the dash path. Each one:
                    //   • orbits perpendicular to the path (gives the
                    //     "vortex/spiral" read in 2D — alternating signs
                    //     so blades sweep across opposite sides)
                    //   • spins fast on its own axis (each blade is a
                    //     diamond/lens that rotates as it orbits)
                    //   • pops in late, peaks mid-life, shrinks at the end
                    // Count scales with dash distance so 3-tile and 5-tile
                    // dashes both feel proportionally dense.
                    const bladeCount = Math.max(14, Math.floor(dist / 14));
                    const ORBIT_AMP = 44;       // perpendicular orbit reach (px)
                    const ORBIT_SPEED = 0.011;  // radians/ms — was 0.020 (slowed)
                    const SPIN_SPEED = 0.016;   // radians/ms — was 0.030 (slowed)
                    for (let i = 0; i < bladeCount; i++) {
                        const t = (i + 0.5) / bladeCount;
                        // Stagger appearance along the path so the vortex
                        // fills in front-to-back, not all-at-once.
                        const appear = t * 0.45;
                        if (progress < appear) continue;
                        const local = (progress - appear) / Math.max(0.001, 1 - appear);
                        let bScale = 1.0;
                        if (local < 0.15) bScale = local / 0.15;
                        else if (local > 0.75) bScale = Math.max(0, (1 - local) / 0.25);
                        if (bScale <= 0) continue;

                        // Orbit center is on the dash line at fraction t
                        const cx = sx + dx * t;
                        const cy = sy + dy * t;
                        // Alternate +/- sign so half the blades sweep one
                        // side and half the other — true vortex feel rather
                        // than a single column of bobbing blades.
                        const sign = (i & 1) ? 1 : -1;
                        const orbitPhase = sign * (elapsed * ORBIT_SPEED + i * 0.55);
                        const orbit = Math.sin(orbitPhase) * ORBIT_AMP * bScale;
                        const bx = cx + perpX * orbit;
                        const by = cy + perpY * orbit;

                        // Per-blade spin (independent of orbit phase)
                        const spin = elapsed * SPIN_SPEED + i * 0.4;
                        const cs = Math.cos(spin), sn = Math.sin(spin);

                        // Outer tier-coloured glow blade — toned alpha so the
                        // sword silhouettes elsewhere read as primary.
                        const gLen = 22 * bScale, gWid = 7 * bScale;
                        g.beginFill(tierColor, alpha * 0.32 * bScale);
                        g.drawPolygon([
                            bx + gLen * cs,  by + gLen * sn,
                            bx - gWid * sn,  by + gWid * cs,
                            bx - gLen * cs,  by - gLen * sn,
                            bx + gWid * sn,  by - gWid * cs
                        ]);
                        g.endFill();

                        // Thin black outline around the blade core — gives
                        // each spinning blade a crisp silhouette against
                        // the tier-coloured aura and busy tile bg.
                        const cLen = 16 * bScale, cWid = 4 * bScale;
                        g.lineStyle(1, 0x000000, alpha * 0.7 * bScale);
                        g.drawPolygon([
                            bx + cLen * cs,  by + cLen * sn,
                            bx - cWid * sn,  by + cWid * cs,
                            bx - cLen * cs,  by - cLen * sn,
                            bx + cWid * sn,  by - cWid * cs
                        ]);
                        g.lineStyle(0);
                        // Inner white-hot blade core
                        g.beginFill(0xffffff, alpha * 0.85 * bScale);
                        g.drawPolygon([
                            bx + cLen * cs,  by + cLen * sn,
                            bx - cWid * sn,  by + cWid * cs,
                            bx - cLen * cs,  by - cLen * sn,
                            bx + cWid * sn,  by - cWid * cs
                        ]);
                        g.endFill();

                        // Motion-trail line behind the blade tip — toned
                        // down so 14 of them don't merge into a streak.
                        const trailLen = 14 * bScale;
                        g.lineStyle(2, tierColor, alpha * 0.45 * bScale);
                        g.moveTo(bx + cLen * cs, by + cLen * sn);
                        g.lineTo(bx + cLen * cs - dirX * trailLen,
                                 by + cLen * sn - dirY * trailLen);
                        g.lineStyle(0);
                    }

                    // ── 3. Katana slashes — sword silhouette + crescent arc ─
                    // For each slash position along the path, a sword
                    // visibly swings through an arc, leaving a fading
                    // crescent trail behind. Reads as a slashing cut, not
                    // a static lightning bolt. Adjacent slashes alternate
                    // swing direction so the cuts feel like a flurry, not
                    // a metronome.
                    const slashCount = Math.max(3, Math.floor(dist / 40));
                    const SLASH_DUR = 0.50;        // fraction of fx life — was 0.32 (slowed)
                    const SWEEP_SPAN = Math.PI * 0.95; // ~170° arc per swing
                    const SWORD_REACH = 56;
                    const perpAngle = Math.atan2(perpY, perpX);
                    for (let i = 0; i < slashCount; i++) {
                        const t = (i + 0.5) / slashCount;
                        const sStart = t * 0.55; // stagger by path position
                        if (progress < sStart) continue;
                        const sLifeRaw = (progress - sStart) / SLASH_DUR;
                        if (sLifeRaw > 1.4) continue; // afterglow window
                        const cx = sx + dx * t;
                        const cy = sy + dy * t;

                        // Alternate swing direction per slash.
                        const dir = (i & 1) ? 1 : -1;
                        const sweepStart = perpAngle - dir * SWEEP_SPAN / 2;
                        const sweepEnd = perpAngle + dir * SWEEP_SPAN / 2;

                        // Ease-in-out so the swing is fast through the middle
                        // (where the actual cut happens) and slow at the
                        // start/finish — feels like a real katana motion.
                        const sLife = Math.min(1, sLifeRaw);
                        const eased = sLife < 0.5
                                ? 2 * sLife * sLife
                                : 1 - Math.pow(-2 * sLife + 2, 2) / 2;
                        const currentAngle = sweepStart + (sweepEnd - sweepStart) * eased;

                        // Fade: full alpha during swing, decay through afterglow.
                        const fadeA = (sLifeRaw <= 1)
                                ? alpha
                                : alpha * Math.max(0, 1 - (sLifeRaw - 1) / 0.4);

                        // ── Crescent motion trail (multi-segment polyline)
                        // Sample 14 points along the swept arc from start
                        // to currentAngle. Older segments thinner and fainter
                        // so the leading edge POPS. Toned alpha so multiple
                        // overlapping slashes don't blur together.
                        const arcSegs = 14;
                        for (let s = 0; s < arcSegs; s++) {
                            const segT0 = s / arcSegs;
                            const segT1 = (s + 1) / arcSegs;
                            const a0 = sweepStart + (currentAngle - sweepStart) * segT0;
                            const a1 = sweepStart + (currentAngle - sweepStart) * segT1;
                            const x0 = cx + Math.cos(a0) * SWORD_REACH;
                            const y0 = cy + Math.sin(a0) * SWORD_REACH;
                            const x1 = cx + Math.cos(a1) * SWORD_REACH;
                            const y1 = cy + Math.sin(a1) * SWORD_REACH;
                            const lead = segT1;
                            const segA = fadeA * Math.pow(lead, 1.4);
                            g.lineStyle(2 + 5 * lead, tierColor, segA * 0.40);
                            g.moveTo(x0, y0); g.lineTo(x1, y1);
                            g.lineStyle(1 + 3 * lead, 0xffffff, segA * 0.75);
                            g.moveTo(x0, y0); g.lineTo(x1, y1);
                        }
                        g.lineStyle(0);

                        // ── Sword silhouette at current angle (only during
                        // active swing — no body during afterglow, just the
                        // crescent fading.)
                        if (sLifeRaw <= 1.0) {
                            const tipX = cx + Math.cos(currentAngle) * SWORD_REACH;
                            const tipY = cy + Math.sin(currentAngle) * SWORD_REACH;
                            // Hilt sits a small distance from the pivot — keeps
                            // the blade from intersecting the dash spine and
                            // gives a sense of "sword in hand".
                            const hiltDist = 4;
                            const hiltX = cx + Math.cos(currentAngle) * hiltDist;
                            const hiltY = cy + Math.sin(currentAngle) * hiltDist;
                            const midX = (tipX + hiltX) * 0.5;
                            const midY = (tipY + hiltY) * 0.5;
                            // Blade-perpendicular axis for the lens shape.
                            const bnx = -Math.sin(currentAngle);
                            const bny = Math.cos(currentAngle);
                            const bladeWid = 5;

                            // Outer tier-coloured glow blade (slightly bigger)
                            g.beginFill(tierColor, fadeA * 0.40);
                            g.drawPolygon([
                                tipX, tipY,
                                midX + bnx * (bladeWid + 2), midY + bny * (bladeWid + 2),
                                hiltX, hiltY,
                                midX - bnx * (bladeWid + 2), midY - bny * (bladeWid + 2)
                            ]);
                            g.endFill();
                            // Thin black silhouette outline so the sword
                            // shape reads cleanly against the tier glow
                            // and tile background.
                            g.lineStyle(1, 0x000000, fadeA * 0.85);
                            g.drawPolygon([
                                tipX, tipY,
                                midX + bnx * bladeWid, midY + bny * bladeWid,
                                hiltX, hiltY,
                                midX - bnx * bladeWid, midY - bny * bladeWid
                            ]);
                            g.lineStyle(0);
                            // Steel core (silver-white, gives the sword its body)
                            g.beginFill(0xe8e8f0, fadeA * 0.92);
                            g.drawPolygon([
                                tipX, tipY,
                                midX + bnx * bladeWid, midY + bny * bladeWid,
                                hiltX, hiltY,
                                midX - bnx * bladeWid, midY - bny * bladeWid
                            ]);
                            g.endFill();
                            // Bright cutting-edge dot at the tip
                            g.beginFill(0xffffff, fadeA);
                            g.drawCircle(tipX, tipY, 3);
                            g.endFill();
                            // Hilt ball — small dark circle so the sword
                            // visually has a handle, not just a floating blade.
                            g.beginFill(0x2a1810, fadeA * 0.9);
                            g.drawCircle(hiltX, hiltY, 2.5);
                            g.endFill();
                        }
                    }

                    // ── 4. Vanish puff at start ─────────────────────────────
                    const startPuffA = Math.max(0, 1.0 - progress * 1.6);
                    if (startPuffA > 0) {
                        g.beginFill(0x808080, startPuffA * 0.6);
                        g.drawCircle(sx, sy, 16);
                        g.endFill();
                        g.beginFill(tierColor, startPuffA * 0.4);
                        g.drawCircle(sx, sy, 26);
                        g.endFill();
                    }

                    // ── 5. Arrival flash + radial sparks at endpoint ────────
                    const arriveA = (progress < 0.5) ? (1.0 - progress / 0.5) : 0;
                    if (arriveA > 0) {
                        g.beginFill(0xffffff, arriveA * 0.9);
                        g.drawCircle(tx, ty, 12 + arriveA * 10);
                        g.endFill();
                        g.beginFill(tierColor, arriveA * 0.6);
                        g.drawCircle(tx, ty, 26 + arriveA * 14);
                        g.endFill();
                        g.lineStyle(2, 0xffffff, arriveA * 0.9);
                        const spokes = 10;
                        for (let i = 0; i < spokes; i++) {
                            const a = (i / spokes) * Math.PI * 2 + elapsed * 0.005;
                            const inner = 8;
                            const outer = 22 + arriveA * 18;
                            g.moveTo(tx + Math.cos(a) * inner, ty + Math.sin(a) * inner);
                            g.lineTo(tx + Math.cos(a) * outer, ty + Math.sin(a) * outer);
                        }
                        g.lineStyle(0);
                    }
                    break;
                }

                case 12: { // WARRIOR_BUFF — gritty battle rally
                    // Conveys "warrior raising sword and roaring": crossed
                    // war-blades at center pointing skyward, jagged shockwave
                    // ring, scattered ember/dust particles, and outward
                    // chevrons reading as a battle cry pushing nearby
                    // allies into combat. Distinct from the priest heal —
                    // sharp/angular shapes and warm orange-red tones layered
                    // over the tier color rather than a soft glowing ring.
                    const buffR = r * (0.5 + progress * 0.55);
                    const earlyA = (progress < 0.35) ? alpha : alpha * (1.0 - (progress - 0.35) / 0.65);

                    // 1. Smoke/dust haze fill — gritty undertone (warm grey)
                    g.beginFill(0x553322, alpha * 0.22);
                    g.drawCircle(sx, sy, buffR * 1.1);
                    g.endFill();

                    // 2. Jagged shockwave ring — instead of a smooth circle,
                    // draw 16 segments with random radial wobble for a
                    // "ground cracking under the rally" feel.
                    const jagSegs = 16;
                    g.lineStyle(5, tierColor, alpha * 0.85);
                    for (let i = 0; i < jagSegs; i++) {
                        const a0 = (i / jagSegs) * Math.PI * 2;
                        const a1 = ((i + 1) / jagSegs) * Math.PI * 2;
                        const r0 = buffR * (0.92 + 0.08 * Math.sin(i * 5.7 + elapsed * 0.005));
                        const r1 = buffR * (0.92 + 0.08 * Math.sin((i + 1) * 5.7 + elapsed * 0.005));
                        g.moveTo(sx + Math.cos(a0) * r0, sy + Math.sin(a0) * r0);
                        g.lineTo(sx + Math.cos(a1) * r1, sy + Math.sin(a1) * r1);
                    }
                    g.lineStyle(0);

                    // 3. Crossed war-blades raised high at the center —
                    // two diagonal stretched diamonds that spread apart
                    // slightly over the duration, like swords being thrown
                    // up in defiance. Tier-coloured glow + bright steel core.
                    const bladeAngle1 = -Math.PI / 4 + Math.sin(elapsed * 0.004) * 0.06;
                    const bladeAngle2 = -Math.PI * 3 / 4 - Math.sin(elapsed * 0.004) * 0.06;
                    const bladeLen = buffR * 0.55;
                    const bladeWid = 6;
                    const drawBlade = (cx, cy, ang) => {
                        const cs = Math.cos(ang), sn = Math.sin(ang);
                        // Outer warm glow (orange-red flame heat)
                        g.beginFill(0xff8030, alpha * 0.55);
                        g.drawPolygon([
                            cx + bladeLen * 1.1 * cs,            cy + bladeLen * 1.1 * sn,
                            cx - (bladeWid + 3) * sn,            cy + (bladeWid + 3) * cs,
                            cx - bladeLen * 0.55 * cs,           cy - bladeLen * 0.55 * sn,
                            cx + (bladeWid + 3) * sn,            cy - (bladeWid + 3) * cs
                        ]);
                        g.endFill();
                        // Steel-bright core
                        g.beginFill(0xffffff, alpha * 0.95);
                        g.drawPolygon([
                            cx + bladeLen * cs,             cy + bladeLen * sn,
                            cx - bladeWid * sn,             cy + bladeWid * cs,
                            cx - bladeLen * 0.5 * cs,       cy - bladeLen * 0.5 * sn,
                            cx + bladeWid * sn,             cy - bladeWid * cs
                        ]);
                        g.endFill();
                    };
                    drawBlade(sx, sy, bladeAngle1);
                    drawBlade(sx, sy, bladeAngle2);

                    // 4. Outward war-cry chevrons — rotating "V" marks
                    // pointing OUTWARD from the warrior, reading as
                    // "rally lines" pushing allies forward.
                    const chevs = 8;
                    for (let i = 0; i < chevs; i++) {
                        const a = (i / chevs) * Math.PI * 2 + elapsed * 0.005;
                        const cx = sx + Math.cos(a) * buffR * 0.78;
                        const cy = sy + Math.sin(a) * buffR * 0.78;
                        const ox = Math.cos(a), oy = Math.sin(a);
                        const tx = -oy, ty = ox; // tangent perpendicular
                        // Bigger, sharper chevrons than before — gritty look
                        g.lineStyle(4, tierColor, alpha * 0.85);
                        g.moveTo(cx - tx * 8 - ox * 4, cy - ty * 8 - oy * 4);
                        g.lineTo(cx + ox * 9, cy + oy * 9);
                        g.lineTo(cx + tx * 8 - ox * 4, cy + ty * 8 - oy * 4);
                        g.lineStyle(2, 0xffe0c0, alpha * 0.95);
                        g.moveTo(cx - tx * 8 - ox * 4, cy - ty * 8 - oy * 4);
                        g.lineTo(cx + ox * 9, cy + oy * 9);
                        g.lineTo(cx + tx * 8 - ox * 4, cy + ty * 8 - oy * 4);
                        g.lineStyle(0);
                    }

                    // 5. Embers scattering outward — orange/red dust motes
                    // riding the shockwave front. Alternate sizes for grit.
                    const embers = 18;
                    for (let i = 0; i < embers; i++) {
                        const seed = i * 0.91;
                        const a = (seed * 6.28) + elapsed * 0.004;
                        const dist = buffR * (0.85 + 0.20 * Math.sin(elapsed * 0.008 + seed));
                        const ex = sx + Math.cos(a) * dist;
                        const ey = sy + Math.sin(a) * dist;
                        const sz = (i & 1) ? 3 : 2;
                        // Hot inner ember
                        g.beginFill(0xff6020, alpha * 0.85);
                        g.drawRect(ex - sz, ey - sz, sz * 2, sz * 2);
                        g.endFill();
                        // Cooling outer
                        g.beginFill(0x884400, alpha * 0.55);
                        g.drawRect(ex - sz - 1, ey - sz - 1, sz * 2 + 2, sz * 2 + 2);
                        g.endFill();
                    }

                    // 6. Initial roar flash — short, angry pulse at cast
                    if (progress < 0.18) {
                        const flashA = 1.0 - progress / 0.18;
                        g.beginFill(0xffe0c0, flashA * 0.95);
                        g.drawCircle(sx, sy, buffR * 0.28);
                        g.endFill();
                        g.beginFill(0xff8030, flashA * 0.7);
                        g.drawCircle(sx, sy, buffR * 0.5);
                        g.endFill();
                    }

                    // 7. Throbbing core — warm tier tint pulsing as the
                    // rally aura pumps into nearby allies.
                    const corePulse = 0.6 + 0.4 * Math.sin(elapsed * 0.022);
                    g.beginFill(tierColor, earlyA * 0.65 * corePulse);
                    g.drawCircle(sx, sy, buffR * 0.22);
                    g.endFill();
                    break;
                }

                case 53: { // RAPIER_STAB — quick silver thrust + 4-axis sparkle flash
                    // Heavy Debuffer Sidearm. Short life (~350ms) for a snappy "strike landed" pop.
                    const silver = 0xe0e6ee, white = 0xffffff, steel = 0x8a98a8;
                    const corePulse = 1.0 - progress;       // shrinks
                    const armReach = r * (0.4 + 0.7 * progress);
                    // 4-axis sparkle lines (N/S/E/W) — quick outward dashes
                    g.lineStyle(4, steel, alpha * 0.85);
                    for (let i = 0; i < 4; i++) {
                        const a = (i / 4) * Math.PI * 2;
                        const fx = sx + Math.cos(a) * (armReach * 0.35);
                        const fy = sy + Math.sin(a) * (armReach * 0.35);
                        const tx = sx + Math.cos(a) * armReach;
                        const ty = sy + Math.sin(a) * armReach;
                        g.moveTo(fx, fy); g.lineTo(tx, ty);
                    }
                    g.lineStyle(2, white, alpha);
                    for (let i = 0; i < 4; i++) {
                        const a = (i / 4) * Math.PI * 2;
                        const fx = sx + Math.cos(a) * (armReach * 0.35);
                        const fy = sy + Math.sin(a) * (armReach * 0.35);
                        const tx = sx + Math.cos(a) * armReach;
                        const ty = sy + Math.sin(a) * armReach;
                        g.moveTo(fx, fy); g.lineTo(tx, ty);
                    }
                    g.lineStyle(0);
                    // Sparkle stars at the tips
                    for (let i = 0; i < 4; i++) {
                        const a = (i / 4) * Math.PI * 2;
                        const tx = sx + Math.cos(a) * armReach;
                        const ty = sy + Math.sin(a) * armReach;
                        g.beginFill(white, alpha * (1.0 - progress * 0.6));
                        g.drawCircle(tx, ty, 3 + 2 * (1 - progress));
                        g.endFill();
                    }
                    // Bright core flash
                    g.beginFill(white, alpha * corePulse);
                    g.drawCircle(sx, sy, 6 + 3 * corePulse);
                    g.endFill();
                    g.beginFill(silver, alpha * corePulse * 0.7);
                    g.drawCircle(sx, sy, 10 + 4 * corePulse);
                    g.endFill();
                    break;
                }

                case 54: { // LOW_SWING — Heavy Debuffer Ankle Strike: bottom half arc
                    // Half-sweep arc across the lower portion of the radius.
                    const red = 0xc02830, steel = 0xa0a8b0, white = 0xffffff;
                    const reach = r * 1.05;
                    const segs = 10;
                    // Sweep from -PI*0.85 to PI*0.15 (lower-left around to lower-right)
                    const a0 = Math.PI * 0.15;
                    const a1 = Math.PI * 0.85;
                    g.lineStyle(8, 0x400810, alpha * 0.8);
                    for (let s = 0; s < segs; s++) {
                        const t0 = a0 + ((a1 - a0) * s) / segs;
                        const t1 = a0 + ((a1 - a0) * (s + 1)) / segs;
                        g.moveTo(sx + Math.cos(t0) * reach, sy + Math.sin(t0) * reach);
                        g.lineTo(sx + Math.cos(t1) * reach, sy + Math.sin(t1) * reach);
                    }
                    g.lineStyle(5, red, alpha);
                    for (let s = 0; s < segs; s++) {
                        const t0 = a0 + ((a1 - a0) * s) / segs;
                        const t1 = a0 + ((a1 - a0) * (s + 1)) / segs;
                        g.moveTo(sx + Math.cos(t0) * reach, sy + Math.sin(t0) * reach);
                        g.lineTo(sx + Math.cos(t1) * reach, sy + Math.sin(t1) * reach);
                    }
                    g.lineStyle(2, white, alpha * 0.9);
                    for (let s = 0; s < segs; s++) {
                        const t0 = a0 + ((a1 - a0) * s) / segs;
                        const t1 = a0 + ((a1 - a0) * (s + 1)) / segs;
                        g.moveTo(sx + Math.cos(t0) * reach, sy + Math.sin(t0) * reach);
                        g.lineTo(sx + Math.cos(t1) * reach, sy + Math.sin(t1) * reach);
                    }
                    g.lineStyle(0);
                    // Small ankle-level glint at center
                    g.beginFill(steel, alpha * (1 - progress));
                    g.drawCircle(sx, sy + 4, 4);
                    g.endFill();
                    break;
                }

                case 55: { // DISARM_FLOURISH — Heavy Debuffer ultimate: triple-ring + 8 sparkle stars
                    const gold = 0xffd24c, white = 0xffffff, deep = 0x804808;
                    // Three pulsing rings, each offset in time so they cascade outward
                    for (let i = 0; i < 3; i++) {
                        const ringP = (progress + i * 0.18) % 1.0;
                        if (ringP > 0.85) continue;
                        const ringR = r * (0.2 + ringP * 1.0);
                        const ringA = alpha * (1.0 - ringP) * 0.9;
                        g.lineStyle(6, deep, ringA * 0.6);
                        g.drawCircle(sx, sy, ringR);
                        g.lineStyle(3, gold, ringA);
                        g.drawCircle(sx, sy, ringR);
                        g.lineStyle(0);
                    }
                    // 8 sparkle stars at cardinal+diagonal points
                    const starR = r * (0.7 + 0.25 * progress);
                    const starPulse = 0.5 + 0.5 * Math.sin(elapsed * 0.024);
                    for (let i = 0; i < 8; i++) {
                        const a = (i / 8) * Math.PI * 2 + elapsed * 0.001;
                        const tx = sx + Math.cos(a) * starR;
                        const ty = sy + Math.sin(a) * starR;
                        // 4-pointed star
                        g.beginFill(gold, alpha);
                        for (let k = 0; k < 4; k++) {
                            const ka = (k / 4) * Math.PI * 2;
                            const ox = tx + Math.cos(ka) * (5 + 2 * starPulse);
                            const oy = ty + Math.sin(ka) * (5 + 2 * starPulse);
                            if (k === 0) g.moveTo(ox, oy); else g.lineTo(ox, oy);
                        }
                        g.endFill();
                        g.beginFill(white, alpha);
                        g.drawCircle(tx, ty, 2);
                        g.endFill();
                    }
                    // Central impact burst — bright early, fades out
                    const earlyA = Math.max(0, 1 - progress * 2.5);
                    if (earlyA > 0) {
                        g.beginFill(white, alpha * earlyA);
                        g.drawCircle(sx, sy, 10 + 8 * earlyA);
                        g.endFill();
                        g.beginFill(gold, alpha * earlyA * 0.85);
                        g.drawCircle(sx, sy, 18 + 10 * earlyA);
                        g.endFill();
                    }
                    break;
                }

                case 56: { // DIVINE_BEAM — Heavy Buffer: golden vertical light column + ground halo
                    const gold = 0xffd44c, paleGold = 0xfff0a0, white = 0xffffff;
                    const beamH = r * 2.2; // taller than wide
                    const beamW = Math.max(12, r * 0.35);
                    // Vertical light column rising from the ground
                    const colA = alpha * (1.0 - progress * 0.4);
                    // Outer column glow — wider, softer
                    g.beginFill(paleGold, colA * 0.35);
                    g.drawRect(sx - beamW, sy - beamH, beamW * 2, beamH);
                    g.endFill();
                    // Inner column — bright core
                    g.beginFill(gold, colA * 0.65);
                    g.drawRect(sx - beamW * 0.5, sy - beamH, beamW, beamH);
                    g.endFill();
                    // Hot white spine — thinnest, brightest
                    g.beginFill(white, colA);
                    g.drawRect(sx - 3, sy - beamH, 6, beamH);
                    g.endFill();
                    // Ground halo — concentric rings at impact
                    g.lineStyle(5, gold, alpha * 0.9);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(3, white, alpha);
                    g.drawCircle(sx, sy, r * 0.85);
                    g.lineStyle(0);
                    g.beginFill(paleGold, alpha * 0.45);
                    g.drawCircle(sx, sy, r * 0.7);
                    g.endFill();
                    // Rising sparkle particles (heal feel)
                    const sparkles = 8;
                    for (let i = 0; i < sparkles; i++) {
                        const seed = i * 0.713;
                        const t = (progress + seed) % 1.0;
                        const angle = seed * Math.PI * 2;
                        const dist = r * (0.25 + 0.6 * ((seed * 11) % 1));
                        const px = sx + Math.cos(angle) * dist;
                        const py = sy + Math.sin(angle) * dist - t * r * 0.7;
                        g.beginFill(white, alpha * (1 - t));
                        g.drawCircle(px, py, 3);
                        g.endFill();
                        g.beginFill(gold, alpha * (1 - t) * 0.8);
                        g.drawCircle(px, py, 5);
                        g.endFill();
                    }
                    break;
                }

                case 57: { // FORTIFY_AURA — Heavy Buffer regen aura: hexagram + rising sparkles
                    // Long-lived (5s); pulses gently so the ground sigil reads as
                    // a persistent regen field, not a one-shot burst.
                    const blue = 0x40a8ff, green = 0x60ff88, white = 0xffffff, deep = 0x103848;
                    const pulse = 0.65 + 0.35 * Math.sin(elapsed * 0.005);
                    // Outer ring
                    g.lineStyle(4, deep, alpha * 0.85);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(2, blue, alpha * 0.9 * pulse);
                    g.drawCircle(sx, sy, r);
                    g.lineStyle(0);
                    // 6-pointed star (two overlapping triangles)
                    const innerR = r * 0.62;
                    const drawTri = (rot, col, lineW) => {
                        const pts = [];
                        for (let i = 0; i < 3; i++) {
                            const a = rot + (i / 3) * Math.PI * 2;
                            pts.push({ x: sx + Math.cos(a) * innerR, y: sy + Math.sin(a) * innerR });
                        }
                        g.lineStyle(lineW, col, alpha * pulse);
                        g.moveTo(pts[0].x, pts[0].y);
                        g.lineTo(pts[1].x, pts[1].y);
                        g.lineTo(pts[2].x, pts[2].y);
                        g.lineTo(pts[0].x, pts[0].y);
                        g.lineStyle(0);
                    };
                    drawTri(-Math.PI / 2, green, 3);
                    drawTri( Math.PI / 2, blue, 3);
                    // Rising sparkle particles — looping over the duration so the
                    // aura constantly emits motion. Each sparkle has its own phase.
                    const sparkles = 14;
                    for (let i = 0; i < sparkles; i++) {
                        const seed = i * 0.451;
                        const cycle = ((elapsed * 0.0006) + seed) % 1.0;
                        const angle = (i / sparkles) * Math.PI * 2 + elapsed * 0.0005;
                        const dist = r * (0.3 + 0.55 * ((seed * 23) % 1));
                        const px = sx + Math.cos(angle) * dist;
                        const py = sy + Math.sin(angle) * dist - cycle * r * 0.65;
                        const sA = (1 - cycle) * 0.9;
                        const color = (i & 1) ? green : blue;
                        g.beginFill(color, alpha * sA);
                        g.drawCircle(px, py, 2.5);
                        g.endFill();
                        g.beginFill(white, alpha * sA * 0.7);
                        g.drawCircle(px, py, 1.2);
                        g.endFill();
                    }
                    // Central glint
                    g.beginFill(white, alpha * pulse * 0.7);
                    g.drawCircle(sx, sy, 4);
                    g.endFill();
                    break;
                }

                case 58: { // GROUND_POUND — Heavy DPS: dust ring + radial cracks + lingering dust
                    const dust = 0xb89060, dark = 0x402810, lightDust = 0xe0c890, white = 0xffffff;
                    // 1. Expanding dust ring — fast outward in first 40% of life
                    const ringP = Math.min(1, progress / 0.4);
                    const ringR = r * (0.2 + 0.8 * ringP);
                    const ringA = alpha * (1 - ringP * 0.5);
                    g.lineStyle(8, dark, ringA * 0.85);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(5, dust, ringA);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(2, lightDust, ringA * 0.9);
                    g.drawCircle(sx, sy, ringR);
                    g.lineStyle(0);
                    // 2. 6 radial ground-crack lines fanning out from center
                    const crackR = r * (0.5 + 0.55 * progress);
                    g.lineStyle(4, dark, alpha * (1 - progress * 0.4));
                    for (let i = 0; i < 6; i++) {
                        const a = (i / 6) * Math.PI * 2 + 0.3;
                        // Crack with a zig-zag near the end for texture
                        const midR = crackR * 0.55;
                        const midX = sx + Math.cos(a) * midR;
                        const midY = sy + Math.sin(a) * midR;
                        const jitterA = a + (i % 2 === 0 ? 0.15 : -0.15);
                        const endX = sx + Math.cos(jitterA) * crackR;
                        const endY = sy + Math.sin(jitterA) * crackR;
                        g.moveTo(sx, sy);
                        g.lineTo(midX, midY);
                        g.lineTo(endX, endY);
                    }
                    g.lineStyle(0);
                    // 3. Lingering dust puffs — small offset circles fading in second half of life
                    const puffs = 8;
                    for (let i = 0; i < puffs; i++) {
                        const seed = i * 0.617;
                        const angle = (i / puffs) * Math.PI * 2 + seed * 0.4;
                        const dist = r * (0.3 + 0.5 * ((seed * 13) % 1));
                        const px = sx + Math.cos(angle) * dist;
                        const py = sy + Math.sin(angle) * dist - progress * 8;
                        const puffR = 4 + 4 * progress;
                        g.beginFill(dust, alpha * (1 - progress) * 0.75);
                        g.drawCircle(px, py, puffR);
                        g.endFill();
                        g.beginFill(lightDust, alpha * (1 - progress) * 0.55);
                        g.drawCircle(px, py, puffR * 0.5);
                        g.endFill();
                    }
                    // 4. Central impact flash — visible only at the very start
                    const earlyA = Math.max(0, 1 - progress * 4);
                    if (earlyA > 0) {
                        g.beginFill(white, alpha * earlyA);
                        g.drawCircle(sx, sy, 12 * earlyA + 6);
                        g.endFill();
                        g.beginFill(lightDust, alpha * earlyA * 0.8);
                        g.drawCircle(sx, sy, 18 * earlyA + 8);
                        g.endFill();
                    }
                    break;
                }
            }
        }
        // _fxGraphics is permanently parented in init() — no per-frame addChild.
    }

    renderDamageTexts(gameState, angle) {
        const TEXT_LIFE = 50; // must match game.js
        for (const dt of gameState.damageTexts) {
            const screen = this.worldToScreen(dt.x, dt.y, gameState);
            const sx = screen.x;
            const sy = screen.y + (dt.screenOffY || 0);
            const alpha = Math.max(0, dt.life / TEXT_LIFE);
            const colorStr = '#' + dt.color.toString(16).padStart(6, '0');
            // Scale text slightly larger when fresh, shrink as it fades
            const scale = 0.8 + 0.4 * (dt.life / TEXT_LIFE);
            const txt = this._acquireDamageText(dt.text, colorStr);
            txt.x = sx; txt.y = sy;
            txt.alpha = alpha;
            txt.scale.set(scale);
        }
    }

    // Tier color palette — drives the tier-aware tinting in
    // renderVisualEffects so heal/poison/trap/lightning/etc. read at a
    // glance as T0..T6. Indices map directly to item.getTier().
    static TIER_COLORS = [
        0xc0c0c0, // T0 silver
        0x60c0ff, // T1 light blue
        0x60ff80, // T2 green
        0xffd040, // T3 yellow / gold
        0xff8040, // T4 orange
        0xff4060, // T5 red
        0xc060ff  // T6 purple
    ];

    // Status effect icon definitions: [effectId, label, color]
    // Labels are short abbreviations rather than single glyphs so a
    // teammate can read at a glance whether they're slowed, paralysed,
    // damage-boosted, etc. Buffs use "+" and debuffs use "-" suffix
    // where the effect modifies a stat.
    static STATUS_ICON_DEFS = [
        [StatusEffect.HEALING,      'Heal',  0xFF4444],   // HoT
        [StatusEffect.SPEEDY,       'Spd+',  0x44FF44],   // movement speed up
        [StatusEffect.BERSERK,      'Aspd+', 0xFF6644],   // attack speed up
        [StatusEffect.DAMAGING,     'Atk+',  0xFFAA44],   // attack damage up
        [StatusEffect.ARMORED,      'Armr+', 0x6688CC],   // defense up
        [StatusEffect.INVINCIBLE,   'Invuln',0x44AAFF],   // invulnerable
        [StatusEffect.INVISIBLE,    'Hide',  0xCCBB88],   // stealth
        [StatusEffect.SLOWED,       'Slow',  0x6688FF],   // movement speed down
        [StatusEffect.PARALYZED,    'Para',  0x888888],   // can't move
        [StatusEffect.STUNNED,      'Stun',  0x88CCFF],   // can't act
        [StatusEffect.STASIS,       'Stasis',0x444448],   // frozen
        [StatusEffect.DAZED,        'Daze',  0x9988AA],   // disoriented
        [StatusEffect.POISONED,     'Pois',  0x40CC40],   // DoT
        [StatusEffect.CURSED,       'Curse', 0xAA2255],   // damage taken up
        [StatusEffect.ARMOR_BROKEN, 'Armr-', 0x7060CC],   // defense down
        // Phase 3 — combat-rework statuses
        [StatusEffect.BRACED,        'Def+',  0x88AACC],   // Knight Brace / Paladin Shield — 1.5x DEF
        [StatusEffect.TAUNT_TARGET,  'Taunt', 0xC8201F],   // Knight Taunt — aggro magnet
        [StatusEffect.PROTECTED,     'Vit+',  0xFFE070],   // Priest Aura — +5 VIT
        [StatusEffect.PHALANX_DOME,  'Dome',  0x6CCCFF],   // Knight Phalanx — bullet shield bubble
        // Phase 3 (post-rework) — expanded debuff palette.
        [StatusEffect.WEAKEN,         'Atk-',  0x8A5A30],  // outgoing damage down
        [StatusEffect.BLIND,          'Blind', 0x1A1A1A],  // local viewport clamp
        [StatusEffect.WARDED,         'Ward',  0xC8C0FF],  // future debuffs no-op
        [StatusEffect.MANA_FOUNT,     'MP+',   0x4080FF],  // MP regen over time
        [StatusEffect.VULNERABLE,     'Vuln',  0xCC4080],  // incoming debuff dur x2
        [StatusEffect.GROUNDED,       'Grnd',  0x806040],  // slow + dash veto
        [StatusEffect.MARKED_FOR_LOOT,'Mark',  0xFFD840],  // Trickster passive marker
        // Heavy Buffer Guiding Light — two icons so ATT and DEX show separately
        // above the player's head, matching how a dedicated DAMAGING buff
        // would. Same gold palette as PROTECTED to read as "aura buff".
        [StatusEffect.EMPOWERED_ATT,  'Atk+',  0xFFAA44],
        [StatusEffect.EMPOWERED_DEX,  'Dex+',  0xFFD060],
    ];

    /**
     * Draw status effect icons above an entity at the given position.
     * Icons are small colored squares with a letter symbol, arranged in a row.
     * @param {number[]} effectIds - array of active effect IDs
     * @param {number} centerX - center X position (screen coords)
     * @param {number} topY - Y position above which icons are drawn
     */
    /** Draws status icons centered on (screenCenterX, screenTopY-iconSize-2),
     *  matching the original placement which was relative to the billboarded
     *  bb container. Now pooled via _acquireStatusIcon → no per-frame Graphics
     *  or PIXI.Text allocation. */
    _drawStatusIcons(effectIds, screenCenterX, screenTopY) {
        if (!effectIds || !effectIds.length) return;
        const active = [];
        for (const [eid, label, color] of GameRenderer.STATUS_ICON_DEFS) {
            if (this._hasEffect(effectIds, eid)) active.push({ label, color });
        }
        if (active.length === 0) return;

        // Vertical stack of pill-shaped chips above the entity. Bottommost
        // chip sits just above the head (screenTopY); each additional
        // effect stacks upward. Reads in two passes — colour to identify
        // the effect, abbreviation text to confirm what it does.
        const iconW = 40;
        const iconH = 14;
        const iconGap = 2;
        const bottomY = screenTopY - 2;
        const x = screenCenterX - iconW / 2;
        for (let i = 0; i < active.length; i++) {
            const { label: text, color } = active[i];
            // i = 0 is bottommost (just above entity), grows upward.
            const y = bottomY - (i + 1) * (iconH + iconGap);
            const { bg, label } = this._acquireStatusIcon(text);
            // Black border + drop shadow for legibility on busy tiles
            bg.beginFill(0x000000, 0.85);
            bg.drawRoundedRect(x - 1, y - 1, iconW + 2, iconH + 2, 4);
            bg.endFill();
            // Coloured body (effect identity)
            bg.beginFill(color, 0.92);
            bg.drawRoundedRect(x, y, iconW, iconH, 3);
            bg.endFill();
            // Subtle highlight strip along top edge for a more polished look
            bg.beginFill(0xffffff, 0.18);
            bg.drawRoundedRect(x + 1, y + 1, iconW - 2, 3, 2);
            bg.endFill();
            label.x = screenCenterX;
            label.y = y + iconH / 2;
        }
    }

    /**
     * Check if an entity's center is on a slowing tile (water, lava, etc).
     * Used for the wading visual effect.
     */
    _isEntityOnSlowTile(entity, gameState) {
        if (!gameState.mapTiles || !gameState.tileData) return false;
        const ts = gameState.tileSize || 32;
        const entSize = entity.size || PLAYER_SIZE;
        const cx = Math.floor((entity.pos.x + entSize / 2) / ts);
        const cy = Math.floor((entity.pos.y + entSize / 2) / ts);
        if (cx < 0 || cx >= (gameState.mapWidth || 0) || cy < 0 || cy >= (gameState.mapHeight || 0)) return false;
        const tile = gameState.mapTiles[cy]?.[cx];
        if (!tile || tile.base <= 0) return false;
        const tileDef = gameState.tileData[tile.base];
        return !!(tileDef?.data?.slows);
    }

    // Check if an effect ID is present in an entity's effect array
    _hasEffect(effectIds, effectId) {
        if (!effectIds || !effectIds.length) return false;
        for (const id of effectIds) {
            if (id < 0) continue; // -1 = empty slot
            if (id === effectId) return true;
        }
        return false;
    }

    getTileFallbackColor(tileId) {
        // Simple hash for consistent colors
        const colors = [0x3a6b35, 0x4a7a45, 0x5a8a55, 0x6a5a40, 0x7a6a50,
                        0x404040, 0x505050, 0x2060a0, 0x8a7a60, 0x605030];
        return colors[Math.abs(tileId) % colors.length];
    }

    // Extract a sprite region as a data URL for use in HTML elements
    getSpriteDataUrl(spriteKey, col, row, spriteSize, spriteHeight) {
        const sw = spriteSize || BASE_SPRITE_SIZE;
        const sh = spriteHeight || sw;
        const tex = this.getRegion(spriteKey, col, row, sw, sh);
        if (!tex || !this.app) return null;
        try {
            const tempSprite = new PIXI.Sprite(tex);
            const rt = PIXI.RenderTexture.create({ width: sw, height: sh });
            this.app.renderer.render(tempSprite, { renderTexture: rt });
            const canvas = this.app.renderer.extract.canvas(rt);
            const url = canvas.toDataURL();
            rt.destroy();
            tempSprite.destroy();
            return url;
        } catch (e) { return null; }
    }

    destroy() {
        if (this.app) {
            this.app.destroy(true, { children: true, texture: false });
            this.app = null;
        }
    }

    getWorldCoords(screenX, screenY, gameState) {
        const screenW = this.app.screen.width;
        const screenH = this.app.screen.height;
        const angle = gameState.cameraAngle || 0;

        // Inverse of worldToScreen — uses the SAME playable-area center
        // so screen → world maps to the same world point that
        // worldToScreen would map back to. Keeps mouse-aim aligned with
        // the visible cursor position, regardless of HUD width.
        const playable = this._computePlayableCenter(screenW, screenH);

        const dx = screenX - playable.cx;
        const dy = screenY - playable.cy;

        // Un-rotate by camera angle to get world-space offset
        const cos = Math.cos(-angle);
        const sin = Math.sin(-angle);
        const worldDx = (dx * cos - dy * sin) / SCALE;
        const worldDy = (dx * sin + dy * cos) / SCALE;

        // Pivot is at player center (cameraX/Y + half player size)
        const localPlayer = gameState.getLocalPlayer();
        const halfSize = (localPlayer?.size || PLAYER_SIZE) / 2;

        return {
            x: gameState.cameraX + halfSize + worldDx,
            y: gameState.cameraY + halfSize + worldDy
        };
    }

    /**
     * Compute the screen-space center of the visible playable area —
     * everything NOT covered by the right-side HUD panel. Reads the
     * actual #hud DOM element width so the result is correct for the
     * desktop 300 px layout, the mobile clamp(100 px, 16vw, 140 px)
     * layout, AND any custom CSS the user might apply. The chat panel
     * is bottom-left only and doesn't symmetrically shrink the visible
     * area, so we leave Y at screenH/2.
     *
     * Returns {cx, cy, w, h} in screen pixels.
     */
    _computePlayableCenter(screenW, screenH) {
        let hudReserved = 0;
        try {
            const hud = document.getElementById('hud');
            if (hud) {
                const r = hud.getBoundingClientRect();
                if (r.width > 0) {
                    // r.right is the HUD's right edge in viewport coords.
                    // Reserve everything from r.left → r.right so the
                    // playable area is [0, r.left]. (HUD's right margin
                    // is implicitly handled because we only care about
                    // its LEFT edge.)
                    hudReserved = Math.max(0, screenW - r.left);
                }
            }
        } catch (_) { /* DOM not ready / SSR — fall back to canvas center */ }
        const playableW = Math.max(0, screenW - hudReserved);
        return {
            cx: playableW / 2,
            cy: screenH / 2,
            w: playableW,
            h: screenH
        };
    }

    /** Convert world position to screen position, accounting for camera rotation. */
    worldToScreen(worldX, worldY, gameState) {
        const screenW = this.app.screen.width;
        const screenH = this.app.screen.height;
        const angle = gameState.cameraAngle || 0;

        // Pivot is at player center (cameraX/Y + half player size)
        const localPlayer = gameState.getLocalPlayer();
        const halfSize = (localPlayer?.size || PLAYER_SIZE) / 2;
        const pivotX = gameState.cameraX + halfSize;
        const pivotY = gameState.cameraY + halfSize;

        const dx = (worldX - pivotX) * SCALE;
        const dy = (worldY - pivotY) * SCALE;

        const cos = Math.cos(angle);
        const sin = Math.sin(angle);

        // Must mirror worldLayer.position EXACTLY — name labels and
        // status icons live in _textContainer (raw screen-space), so they
        // don't get the worldLayer translation for free. Compute the same
        // playable-area center so labels track sprites.
        const playable = this._computePlayableCenter(screenW, screenH);

        return {
            x: playable.cx + dx * cos - dy * sin,
            y: playable.cy + dx * sin + dy * cos
        };
    }

    /**
     * Return a PixiJS hex color for a player name based on their chatRole.
     */
    static getNameColorHex(chatRole) {
        switch (chatRole) {
            case 'sysadmin': return 0xff4040; // red
            case 'admin':    return 0x4080e0; // blue
            case 'mod':      return 0x40c040; // green
            case 'editor':   return 0xa040c0; // purple
            case 'demo':     return 0xcccccc; // gray
            default:         return 0xeeeeee; // off-white (was blue — moved to admin)
        }
    }

    /**
     * Return a CSS color string for a player name based on their chatRole.
     */
    static getNameColorCSS(chatRole) {
        switch (chatRole) {
            case 'sysadmin': return '#ff4040';
            case 'admin':    return '#4080e0';
            case 'mod':      return '#40c040';
            case 'editor':   return '#a040c0';
            case 'demo':     return '#cccccc';
            default:         return '#eeeeee';
        }
    }
}
