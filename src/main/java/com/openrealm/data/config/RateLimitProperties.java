package com.openrealm.data.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import lombok.Getter;
import lombok.Setter;

/**
 * Tunables for {@link RateLimitFilter} and {@link IpBanRegistry}. All values
 * are externalized under {@code openrealm.rate-limit.*} in application.yaml
 * so they can be adjusted per environment without a rebuild.
 *
 * <p>Two buckets per IP: a wide "general" one and a tight "auth" one for
 * login / register / password endpoints (the prime targets for credential
 * stuffing). When either bucket is empty the request is rejected with
 * HTTP 429 and the violation is recorded against the IP.
 *
 * <p>Bans escalate: enough violations in the rolling window trigger a
 * temp ban; enough temp bans within a day trigger a long ban.
 */
@Component
@ConfigurationProperties(prefix = "openrealm.rate-limit")
@Getter
@Setter
public class RateLimitProperties {

    /** Master switch — set false to disable the filter entirely. */
    private boolean enabled = true;

    /** Trust the first {@code X-Forwarded-For} entry as the client IP. */
    private boolean trustForwardedFor = false;

    /** General bucket: tokens (= max requests per refill window). */
    private int generalCapacity = 120;

    /** General bucket refill window, in seconds. */
    private long generalRefillSeconds = 60L;

    /** Auth bucket capacity (login/register/password/token). */
    private int authCapacity = 10;

    /** Auth bucket refill window, in seconds. */
    private long authRefillSeconds = 60L;

    /** Number of 429s within {@link #violationWindowSeconds} that triggers a temp ban. */
    private int violationsForTempBan = 5;

    /** Rolling violation window, in seconds. */
    private long violationWindowSeconds = 300L;

    /** Temp ban duration, in seconds. */
    private long tempBanSeconds = 900L;

    /** Number of temp bans within {@link #escalationWindowSeconds} that escalates to a long ban. */
    private int tempBansForLongBan = 3;

    /** Escalation window for repeat offenders, in seconds. */
    private long escalationWindowSeconds = 86_400L;

    /** Long ban duration, in seconds. */
    private long longBanSeconds = 86_400L;
}
