package com.openrealm.data.controller;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.openrealm.data.dto.auth.AccountProvision;
import com.openrealm.data.util.AdminRestricted;
import com.openrealm.data.util.ApiUtils;
import com.openrealm.game.data.GameDataManager;

import lombok.extern.slf4j.Slf4j;

/**
 * Reload + publish endpoints. The editor's "Publish" button hits
 * {@link #publish(HttpServletRequest)} which:
 *   1. Reloads GameDataManager on this data service so PlayerDataService etc.
 *      see the latest saved JSONs (they read from {@code ${OPENREALM_DATA_DIR}}
 *      via the openLocalData helper in GameDataManager).
 *   2. Best-effort POSTs to each configured game server's reload endpoint
 *      so live players see the new data without a full bounce.
 *
 * Game-server URLs come from the {@code openrealm.game-servers} list in
 * application.yaml (or {@code OPENREALM_GAME_SERVERS} as a comma-separated
 * env override). Each entry is {@code name=url}.
 */
@Slf4j
@RestController
@RequestMapping("/gamedata")
public class PublishController {

	/** {@code "name=url,name2=url2,..."} list of game-server reload endpoints. */
	@Value("${openrealm.game-servers:}")
	private String gameServersCsv;

	/** Shared secret sent to game servers as {@code X-Reload-Token}. */
	@Value("${openrealm.reload-token:}")
	private String reloadToken;

	private final HttpClient http = HttpClient.newBuilder()
		.connectTimeout(Duration.ofSeconds(5))
		.build();

	@PostMapping(value = "/reload", produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> reload(HttpServletRequest req) {
		try {
			long t0 = System.currentTimeMillis();
			GameDataManager.loadGameData(false);
			long ms = System.currentTimeMillis() - t0;
			log.info("Reload completed in {} ms (actor={})", ms, req.getHeader("Account-Uuid"));
			Map<String, Object> body = new LinkedHashMap<>();
			body.put("ok", true);
			body.put("durationMs", ms);
			return ApiUtils.buildSuccess(body);
		} catch (Exception e) {
			log.error("Reload failed", e);
			return ApiUtils.buildError("Reload failed", e.getMessage(), HttpStatus.INTERNAL_SERVER_ERROR);
		}
	}

	@PostMapping(value = "/publish", produces = { "application/json" })
	@AdminRestricted(provisions = { AccountProvision.OPENREALM_EDITOR })
	public ResponseEntity<?> publish(HttpServletRequest req) {
		Map<String, Object> result = new LinkedHashMap<>();
		List<Map<String, Object>> serverResults = new ArrayList<>();

		// 1. Local reload — PlayerDataService etc. read GameDataManager
		// statics on this jvm.
		long t0 = System.currentTimeMillis();
		boolean localOk;
		try {
			GameDataManager.loadGameData(false);
			localOk = true;
		} catch (Exception e) {
			localOk = false;
			log.error("Local reload failed during publish", e);
		}
		Map<String, Object> local = new LinkedHashMap<>();
		local.put("name", "data-service-local");
		local.put("ok", localOk);
		local.put("durationMs", System.currentTimeMillis() - t0);
		serverResults.add(local);

		// 2. Game servers — best-effort, individual failures don't fail the
		// whole publish. Editor sees a per-server breakdown.
		for (Map.Entry<String, String> server : parseServers().entrySet()) {
			Map<String, Object> r = new LinkedHashMap<>();
			r.put("name", server.getKey());
			r.put("url", server.getValue());
			long ts = System.currentTimeMillis();
			try {
				HttpRequest.Builder b = HttpRequest.newBuilder()
					.uri(URI.create(server.getValue()))
					.timeout(Duration.ofSeconds(15))
					.POST(HttpRequest.BodyPublishers.noBody())
					.header("Content-Type", "application/json");
				if (reloadToken != null && !reloadToken.isBlank()) {
					b.header("X-Reload-Token", reloadToken);
				}
				HttpRequest hr = b.build();
				HttpResponse<String> resp = http.send(hr, HttpResponse.BodyHandlers.ofString());
				r.put("ok", resp.statusCode() >= 200 && resp.statusCode() < 300);
				r.put("status", resp.statusCode());
			} catch (Exception e) {
				r.put("ok", false);
				r.put("error", e.getMessage());
			}
			r.put("durationMs", System.currentTimeMillis() - ts);
			serverResults.add(r);
		}

		result.put("ok", serverResults.stream().allMatch(s -> Boolean.TRUE.equals(s.get("ok"))));
		result.put("servers", serverResults);
		log.info("Publish complete (actor={}): {}", req.getHeader("Account-Uuid"), result);
		return ApiUtils.buildSuccess(result);
	}

	/** Parse {@code "name=url,name2=url2"} into an ordered map. */
	private Map<String, String> parseServers() {
		Map<String, String> out = new LinkedHashMap<>();
		if (gameServersCsv == null || gameServersCsv.isBlank()) return Collections.emptyMap();
		for (String entry : Arrays.asList(gameServersCsv.split(","))) {
			String s = entry.trim();
			if (s.isEmpty()) continue;
			int eq = s.indexOf('=');
			if (eq <= 0) {
				log.warn("Ignoring malformed game-server entry: {}", s);
				continue;
			}
			out.put(s.substring(0, eq).trim(), s.substring(eq + 1).trim());
		}
		return out;
	}
}
