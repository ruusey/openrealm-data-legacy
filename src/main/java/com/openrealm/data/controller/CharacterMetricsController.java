package com.openrealm.data.controller;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.openrealm.data.dto.MetricsDeltaDto;
import com.openrealm.data.service.CharacterMetricsService;
import com.openrealm.data.util.AdminRestricted;
import com.openrealm.data.util.ApiUtils;

import lombok.extern.slf4j.Slf4j;

/**
 * Endpoints for per-character lifetime metrics.
 *
 * <ul>
 *   <li>{@code POST /data/account/character/{uuid}/metrics/delta}
 *       — admin-restricted (the game server calls this from its
 *       persistence pipeline). Applies a delta atomically via
 *       Mongo $inc.</li>
 *   <li>{@code GET /data/account/character/{uuid}/metrics}
 *       — returns the absolute lifetime report. Currently
 *       admin-restricted as well; loosen to "owner or admin" when the
 *       in-game Stats tab lands and players read their own data.</li>
 * </ul>
 *
 * See openrealm/docs/player-metrics-design.md.
 */
@RestController
@RequestMapping("/data/account/character/{characterUuid}/metrics")
@Slf4j
public class CharacterMetricsController {

    private final transient CharacterMetricsService metricsService;

    @Autowired
    public CharacterMetricsController(final CharacterMetricsService metricsService) {
        this.metricsService = metricsService;
    }

    @PostMapping(value = "/delta", produces = { "application/json" })
    @AdminRestricted
    public ResponseEntity<?> applyDelta(final HttpServletRequest request,
            @PathVariable final String characterUuid,
            @RequestBody final MetricsDeltaDto delta) {
        try {
            this.metricsService.applyDelta(characterUuid, delta);
            return ApiUtils.buildSuccess("ok");
        } catch (Exception e) {
            return ApiUtils.buildAndLogError(
                    "Failed to apply metrics delta for " + characterUuid, e.getMessage());
        }
    }

    @GetMapping(produces = { "application/json" })
    @AdminRestricted
    public ResponseEntity<?> getReport(final HttpServletRequest request,
            @PathVariable final String characterUuid) {
        try {
            return ApiUtils.buildSuccess(this.metricsService.getReport(characterUuid));
        } catch (Exception e) {
            return ApiUtils.buildAndLogError(
                    "Failed to read metrics report for " + characterUuid, e.getMessage());
        }
    }
}
