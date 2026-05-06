package com.openrealm.data.controller;

import java.util.LinkedHashMap;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import com.openrealm.data.dto.auth.AccountProvision;
import com.openrealm.data.service.SpriteSheetService;
import com.openrealm.data.util.AdminRestricted;
import com.openrealm.data.util.ApiUtils;

import lombok.extern.slf4j.Slf4j;

/**
 * Admin endpoints for managing the externalized sprite-sheet directory.
 * The actual PNG bytes are served by Spring's resource handler at
 * {@code /entity/<name>.png} (see ExternalDataConfig).
 */
@Slf4j
@RestController
@RequestMapping("/gamedata/sprites")
public class SpriteController {

	@Autowired
	private SpriteSheetService spriteService;

	/**
	 * Manifest of every sprite sheet in the externalized dir. The editor
	 * fetches this at boot to populate sheet pickers and image preloads.
	 */
	@GetMapping(produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> list() {
		try {
			return ApiUtils.buildSuccess(spriteService.listSheets());
		} catch (Exception e) {
			return ApiUtils.buildAndLogError("Failed to list sprite sheets", e.getMessage());
		}
	}

	/**
	 * Upload a new sprite sheet. PNG only — magic bytes are checked server
	 * side; the {@code overwrite} flag must be true to replace an existing
	 * sheet.
	 */
	@PostMapping(consumes = { "multipart/form-data" }, produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> upload(HttpServletRequest req,
			@RequestParam("file") MultipartFile file,
			@RequestParam(value = "name", required = false) String name,
			@RequestParam(value = "overwrite", required = false, defaultValue = "false") boolean overwrite) {
		try {
			String filename = (name != null && !name.isBlank())
				? name
				: file.getOriginalFilename();
			String actor = req.getHeader("Account-Uuid");
			byte[] bytes = file.getBytes();
			long mtime = spriteService.save(filename, bytes, overwrite, actor);
			Map<String, Object> body = new LinkedHashMap<>();
			body.put("name", filename);
			body.put("mtime", mtime);
			body.put("sizeBytes", bytes.length);
			return ApiUtils.buildSuccess(body);
		} catch (IllegalArgumentException bad) {
			return ApiUtils.buildError("Bad upload", bad.getMessage(), HttpStatus.BAD_REQUEST);
		} catch (Exception e) {
			return ApiUtils.buildAndLogError("Failed to upload sprite", e.getMessage());
		}
	}

	@DeleteMapping(value = "/{filename:.+}", produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> delete(HttpServletRequest req, @PathVariable String filename) {
		try {
			String actor = req.getHeader("Account-Uuid");
			spriteService.delete(filename, actor);
			Map<String, Object> body = new LinkedHashMap<>();
			body.put("name", filename);
			body.put("archived", true);
			return ApiUtils.buildSuccess(body);
		} catch (IllegalArgumentException bad) {
			return ApiUtils.buildError("Bad request", bad.getMessage(), HttpStatus.BAD_REQUEST);
		} catch (Exception e) {
			return ApiUtils.buildAndLogError("Failed to delete sprite", e.getMessage());
		}
	}
}
