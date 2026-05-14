package com.openrealm.data.entity;

import java.util.HashMap;
import java.util.Map;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;

/**
 * Per-character lifetime metrics document. One row per character, keyed
 * by characterUuid. Counters accumulate via Mongo {@code $inc} updates
 * from the game server's flush pipeline — the server holds in-memory
 * deltas, the data service holds the absolute totals.
 *
 * Schema is intentionally append-friendly: every new counter just needs
 * a field here and a matching $inc in
 * {@code CharacterMetricsService.applyDelta}. Existing documents
 * without the new field default to 0 on read (Mongo treats missing
 * numeric fields as 0 for $inc and read-through).
 *
 * See openrealm/docs/player-metrics-design.md.
 */
@Document("player_character_metrics")
@NoArgsConstructor
@AllArgsConstructor
@Data
@Builder
@EqualsAndHashCode(callSuper = false)
public class CharacterMetricsEntity extends TemporalEntity {
    private static final long serialVersionUID = 1L;

    /** characterUuid. One document per character. */
    @Id
    private String characterUuid;

    // ── Combat ──────────────────────────────────────────────────────
    @Builder.Default private long projectilesFired   = 0L;
    @Builder.Default private long projectilesHit     = 0L;
    @Builder.Default private long damageDealtTotal   = 0L;
    @Builder.Default private long damageTakenTotal   = 0L;
    @Builder.Default private long deaths             = 0L;
    @Builder.Default private long killsTotal         = 0L;
    @Builder.Default private long bossKills          = 0L;
    /** enemyId (as String key — Mongo doesn't natively accept Short
     *  map keys) → kill count. Reader code parses these back to short
     *  on demand. */
    @Builder.Default private Map<String, Long> killsByEnemyId = new HashMap<>();

    // ── Items ───────────────────────────────────────────────────────
    @Builder.Default private long hpPotionsDrank     = 0L;
    @Builder.Default private long mpPotionsDrank     = 0L;
    @Builder.Default private long itemsPickedUp      = 0L;
    /** itemId → consume count. */
    @Builder.Default private Map<String, Long> itemsConsumedByItemId = new HashMap<>();

    // ── Progression ─────────────────────────────────────────────────
    @Builder.Default private long xpEarned           = 0L;
    @Builder.Default private long xpFromKills        = 0L;
    @Builder.Default private long skillPointsSpent   = 0L;

    // ── Abilities ───────────────────────────────────────────────────
    /** abilityId → cast-started count. */
    @Builder.Default private Map<String, Long> castsStartedByAbility   = new HashMap<>();
    /** abilityId → cast-completed count. */
    @Builder.Default private Map<String, Long> castsCompletedByAbility = new HashMap<>();

    // ── Social ──────────────────────────────────────────────────────
    @Builder.Default private long tradesCompleted    = 0L;
    /** otherCharacterUuid → trade count with that partner. */
    @Builder.Default private Map<String, Long> tradePartners = new HashMap<>();
    @Builder.Default private long chatMessagesSent   = 0L;

    // ── Meta ────────────────────────────────────────────────────────
    /** Bumped when the schema shape changes in a way that needs
     *  read-time migration. v1 is the initial release. */
    @Builder.Default private int schemaVersion       = 1;
    /** Epoch ms of the last $inc applied to this document. */
    @Builder.Default private long lastUpdatedAt      = 0L;
}
