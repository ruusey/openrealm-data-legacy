package com.openrealm.data.controller;

import java.util.LinkedHashMap;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.openrealm.data.dto.auth.AccountProvision;
import com.openrealm.data.service.GameDataFileService;
import com.openrealm.data.service.GameDataFileService.StaleMtimeException;
import com.openrealm.data.util.AdminRestricted;
import com.openrealm.data.util.ApiUtils;
import com.openrealm.game.data.GameDataManager;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@RestController
@RequestMapping("/gamedata")
public class GameDataController {

	@Autowired
	private GameDataFileService fileService;

	@GetMapping(value = "/item/{itemId}", produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> getGameItemByItemId(final HttpServletRequest request, @PathVariable final Integer itemId) {
		try {
			return ApiUtils.buildSuccess(GameDataManager.GAME_ITEMS.get(itemId));
		} catch (Exception e) {
			return ApiUtils.buildAndLogError("Failed to get item", e.getMessage());
		}
	}

	@GetMapping(value = "/item", produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> getAllItems(final HttpServletRequest request) {
		try {
			return ApiUtils.buildSuccess(GameDataManager.GAME_ITEMS);
		} catch (Exception e) {
			return ApiUtils.buildAndLogError("Failed to get items", e.getMessage());
		}
	}

	/**
	 * Returns mtimes for every editable game-data file, so the editor can
	 * track per-file optimistic-concurrency tokens at load time.
	 */
	@GetMapping(value = "/mtimes", produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> getAllMtimes(final HttpServletRequest request) {
		try {
			Map<String, Long> map = new LinkedHashMap<>();
			for (String f : new String[] {
				"tiles.json", "terrains.json", "game-items.json", "projectile-groups.json",
				"enemies.json", "maps.json", "loot-groups.json", "loot-tables.json",
				"loot-containers.json", "animations.json", "portals.json", "setpieces.json",
				"realm-events.json", "character-class-masks.json", "character-classes.json",
				"dungeon-graph.json", "dye-assets.json", "exp-levels.json", "ui-components.json",
				"abilities.json", "passives.json", "weapon-archetypes.json"
			}) {
				map.put(f, fileService.getMtime(f));
			}
			return ApiUtils.buildSuccess(map);
		} catch (Exception e) {
			return ApiUtils.buildAndLogError("Failed to read mtimes", e.getMessage());
		}
	}

	// ---------------------------------------------------------------------
	// Per-file save endpoints (stable URLs; the editor keys against these).
	// ---------------------------------------------------------------------

	@PutMapping(value = "/tiles", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveTiles(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "tiles.json", json, expected);
	}

	@PutMapping(value = "/terrains", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveTerrains(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "terrains.json", json, expected);
	}

	@PutMapping(value = "/items", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveItems(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "game-items.json", json, expected);
	}

	@PutMapping(value = "/projectiles", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveProjectiles(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "projectile-groups.json", json, expected);
	}

	@PutMapping(value = "/enemies", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveEnemies(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "enemies.json", json, expected);
	}

	@PutMapping(value = "/maps", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveMaps(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "maps.json", json, expected);
	}

	@PutMapping(value = "/lootgroups", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveLootGroups(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "loot-groups.json", json, expected);
	}

	@PutMapping(value = "/loottables", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveLootTables(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "loot-tables.json", json, expected);
	}

	@PutMapping(value = "/animations", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveAnimations(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "animations.json", json, expected);
	}

	@PutMapping(value = "/portals", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> savePortals(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "portals.json", json, expected);
	}

	@PutMapping(value = "/setpieces", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveSetPieces(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "setpieces.json", json, expected);
	}

	@PutMapping(value = "/realm-events", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveRealmEvents(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "realm-events.json", json, expected);
	}

	@PutMapping(value = "/class-masks", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveClassMasks(HttpServletRequest req,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, "character-class-masks.json", json, expected);
	}

	/**
	 * Generic save for files that don't have a dedicated endpoint above.
	 * The filename must be in {@link GameDataFileService}'s allow-list.
	 */
	@PutMapping(value = "/file/{filename:.+}", consumes = { "application/json" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> saveAnyFile(HttpServletRequest req,
			@PathVariable String filename,
			@RequestHeader(value = "If-Unmodified-Since-Mtime", required = false) Long expected,
			@RequestBody String json) {
		return saveDataFile(req, filename, json, expected);
	}

	// ---------------------------------------------------------------------

	private ResponseEntity<?> saveDataFile(HttpServletRequest req, String filename, String json, Long expected) {
		try {
			String actor = req != null ? req.getHeader("Account-Uuid") : null;
			long mtime = fileService.save(filename, json, expected, actor);
			Map<String, Object> body = new LinkedHashMap<>();
			body.put("file", filename);
			body.put("mtime", mtime);
			return ApiUtils.buildSuccess(body);
		} catch (StaleMtimeException stale) {
			log.warn("stale save rejected: {}", stale.getMessage());
			return ApiUtils.buildError("Stale write rejected", stale.getMessage(), HttpStatus.CONFLICT);
		} catch (IllegalArgumentException bad) {
			return ApiUtils.buildError("Bad request", bad.getMessage(), HttpStatus.BAD_REQUEST);
		} catch (Exception e) {
			e.printStackTrace();
			return ApiUtils.buildAndLogError("Failed to save " + filename, e.getMessage());
		}
	}
}
