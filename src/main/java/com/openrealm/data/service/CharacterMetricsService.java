package com.openrealm.data.service;

import java.time.Instant;
import java.util.Map;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Service;

import com.openrealm.data.dto.MetricsDeltaDto;
import com.openrealm.data.entity.CharacterMetricsEntity;
import com.openrealm.data.repository.CharacterMetricsRepository;

import lombok.extern.slf4j.Slf4j;

/**
 * Apply incoming metric deltas to per-character lifetime totals, and
 * read the running totals back as a report. Uses {@code MongoTemplate}
 * with {@code $inc} so:
 *
 *   1. Updates are atomic per-field at the Mongo level — concurrent
 *      flushes for the same character (from a retry or a load-balanced
 *      game server farm) compose correctly instead of last-write-wins.
 *   2. We don't read-modify-write. Even when 20 characters flush at
 *      once the persistence thread does 20 atomic increments, not 40
 *      round-trips.
 *
 * The {@code upsert(true)} on every update means new characters get a
 * document materialised on first event without us having to seed one
 * at character creation.
 *
 * See openrealm/docs/player-metrics-design.md.
 */
@Service
@Slf4j
public class CharacterMetricsService {

    private final transient CharacterMetricsRepository repo;
    private final transient MongoTemplate mongo;

    @Autowired
    public CharacterMetricsService(final CharacterMetricsRepository repo, final MongoTemplate mongo) {
        this.repo = repo;
        this.mongo = mongo;
    }

    /**
     * Apply a delta to the character's lifetime document. The whole
     * delta becomes a single $inc-heavy Mongo update; on hit the
     * targeted fields tick up by the delta amount, on miss (no doc
     * exists yet) an upsert seeds the document with the delta values.
     */
    public void applyDelta(final String characterUuid, final MetricsDeltaDto d) {
        if (characterUuid == null || characterUuid.isEmpty() || d == null) return;

        final Query q = Query.query(Criteria.where("_id").is(characterUuid));
        final Update u = new Update();

        // Scalar counters — only emit an $inc when there's something to
        // add. Zero-deltas would still produce a no-op update, but they
        // bloat the Mongo log; skip them.
        if (d.projectilesFired   != 0) u.inc("projectilesFired",   d.projectilesFired);
        if (d.projectilesHit     != 0) u.inc("projectilesHit",     d.projectilesHit);
        if (d.damageDealtTotal   != 0) u.inc("damageDealtTotal",   d.damageDealtTotal);
        if (d.damageTakenTotal   != 0) u.inc("damageTakenTotal",   d.damageTakenTotal);
        if (d.deaths             != 0) u.inc("deaths",             d.deaths);
        if (d.killsTotal         != 0) u.inc("killsTotal",         d.killsTotal);
        if (d.bossKills          != 0) u.inc("bossKills",          d.bossKills);
        if (d.hpPotionsDrank     != 0) u.inc("hpPotionsDrank",     d.hpPotionsDrank);
        if (d.mpPotionsDrank     != 0) u.inc("mpPotionsDrank",     d.mpPotionsDrank);
        if (d.itemsPickedUp      != 0) u.inc("itemsPickedUp",      d.itemsPickedUp);
        if (d.xpEarned           != 0) u.inc("xpEarned",           d.xpEarned);
        if (d.xpFromKills        != 0) u.inc("xpFromKills",        d.xpFromKills);
        if (d.skillPointsSpent   != 0) u.inc("skillPointsSpent",   d.skillPointsSpent);
        if (d.tradesCompleted    != 0) u.inc("tradesCompleted",    d.tradesCompleted);
        if (d.chatMessagesSent   != 0) u.inc("chatMessagesSent",   d.chatMessagesSent);

        // Map counters — one $inc per entry under {field}.{key}. Mongo
        // creates intermediate map nodes on first touch.
        incMap(u, "killsByEnemyId",          d.killsByEnemyId);
        incMap(u, "itemsConsumedByItemId",   d.itemsConsumedByItemId);
        incMap(u, "castsStartedByAbility",   d.castsStartedByAbility);
        incMap(u, "castsCompletedByAbility", d.castsCompletedByAbility);
        incMap(u, "tradePartners",           d.tradePartners);

        // Bookkeeping fields — $set so they overwrite rather than
        // accumulate. schemaVersion only set on upsert insert so we
        // don't downgrade a doc that's been migrated forward.
        u.set("lastUpdatedAt", Instant.now().toEpochMilli());
        u.setOnInsert("schemaVersion", 1);
        u.setOnInsert("characterUuid", characterUuid);

        try {
            this.mongo.upsert(q, u, CharacterMetricsEntity.class);
        } catch (Exception e) {
            log.error("[METRICS] Failed to apply delta for {}: {}", characterUuid, e.getMessage());
            throw e;
        }
    }

    private static void incMap(final Update u, final String field, final Map<String, Long> entries) {
        if (entries == null || entries.isEmpty()) return;
        for (final Map.Entry<String, Long> e : entries.entrySet()) {
            if (e.getKey() == null) continue;
            final long v = e.getValue() == null ? 0L : e.getValue();
            if (v == 0L) continue;
            // Dotted-path $inc — Mongo creates the parent doc and the
            // child key atomically on first hit.
            u.inc(field + "." + sanitizeKey(e.getKey()), v);
        }
    }

    /** Strip out characters that can't appear in a Mongo field path —
     *  '.' and '$' would create unintended subdocuments / operators.
     *  Map keys are enemy ids / item ids / ability ids / uuids in
     *  practice so this is defensive against bad input only. */
    private static String sanitizeKey(final String k) {
        return k.replace('.', '_').replace('$', '_');
    }

    /** Read the full lifetime metrics document for a character.
     *  Returns an empty entity (all-zero counters) when the character
     *  has never recorded an event; the report UI can render that
     *  uniformly without a null branch. */
    public CharacterMetricsEntity getReport(final String characterUuid) {
        if (characterUuid == null || characterUuid.isEmpty()) return null;
        final Optional<CharacterMetricsEntity> found = this.repo.findById(characterUuid);
        return found.orElseGet(() -> CharacterMetricsEntity.builder()
                .characterUuid(characterUuid).build());
    }
}
