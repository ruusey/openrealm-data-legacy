package com.openrealm.data.dto;

import java.util.Map;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Data-service mirror of the game server's {@code MetricsDeltaDto}.
 * Same field names, same shape — Jackson reflection deserializes the
 * inbound JSON into this class directly. Map values are String-keyed
 * to match the BSON representation we store on the Mongo document.
 *
 * See openrealm/docs/player-metrics-design.md.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
public class MetricsDeltaDto {
    // Combat
    public long projectilesFired;
    public long projectilesHit;
    public long damageDealtTotal;
    public long damageTakenTotal;
    public long deaths;
    public long killsTotal;
    public long bossKills;
    public Map<String, Long> killsByEnemyId;

    // Items
    public long hpPotionsDrank;
    public long mpPotionsDrank;
    public long itemsPickedUp;
    public Map<String, Long> itemsConsumedByItemId;

    // Progression
    public long xpEarned;
    public long xpFromKills;
    public long skillPointsSpent;

    // Abilities
    public Map<String, Long> castsStartedByAbility;
    public Map<String, Long> castsCompletedByAbility;

    // Social
    public long tradesCompleted;
    public Map<String, Long> tradePartners;
    public long chatMessagesSent;
}
