package com.openrealm.data.config;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * In-memory ban list with two-tier escalation (temp → long). Keyed by
 * client IP. Counters and bans live only in the JVM; restart wipes them.
 *
 * <p>Single node only. If we ever scale out the data service, replace the
 * backing maps with a Redis-backed implementation (or front everything
 * with Cloudflare and let it own the L7 abuse layer).
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class IpBanRegistry {

    private final RateLimitProperties props;

    /** Per-IP rolling window of violation timestamps (epoch millis). */
    private final Map<String, Deque<Long>> violations = new ConcurrentHashMap<>();

    /** Per-IP rolling window of temp-ban timestamps, used to escalate. */
    private final Map<String, Deque<Long>> tempBanHistory = new ConcurrentHashMap<>();

    /** Active bans: IP → expiry instant. */
    private final Map<String, Instant> bans = new ConcurrentHashMap<>();

    /**
     * @return seconds remaining on the active ban, or 0 if not banned.
     */
    public long remainingBanSeconds(String ip) {
        Instant until = bans.get(ip);
        if (until == null) return 0L;
        long remaining = Duration.between(Instant.now(), until).getSeconds();
        if (remaining <= 0L) {
            bans.remove(ip);
            return 0L;
        }
        return remaining;
    }

    public boolean isBanned(String ip) {
        return remainingBanSeconds(ip) > 0L;
    }

    /**
     * Record a 429 against this IP. May promote to a temp or long ban
     * depending on rolling violation counts.
     */
    public void recordViolation(String ip) {
        long now = System.currentTimeMillis();
        long windowMs = props.getViolationWindowSeconds() * 1000L;

        Deque<Long> window = violations.computeIfAbsent(ip, k -> new ArrayDeque<>());
        synchronized (window) {
            window.addLast(now);
            while (!window.isEmpty() && (now - window.peekFirst()) > windowMs) {
                window.pollFirst();
            }
            if (window.size() >= props.getViolationsForTempBan()) {
                window.clear();
                applyTempBan(ip, now);
            }
        }
    }

    private void applyTempBan(String ip, long nowMillis) {
        Deque<Long> bansWindow = tempBanHistory.computeIfAbsent(ip, k -> new ArrayDeque<>());
        long escalationMs = props.getEscalationWindowSeconds() * 1000L;
        long banSeconds;
        String level;
        synchronized (bansWindow) {
            bansWindow.addLast(nowMillis);
            while (!bansWindow.isEmpty() && (nowMillis - bansWindow.peekFirst()) > escalationMs) {
                bansWindow.pollFirst();
            }
            if (bansWindow.size() >= props.getTempBansForLongBan()) {
                banSeconds = props.getLongBanSeconds();
                level = "LONG";
                bansWindow.clear();
            } else {
                banSeconds = props.getTempBanSeconds();
                level = "TEMP";
            }
        }
        Instant until = Instant.ofEpochMilli(nowMillis).plusSeconds(banSeconds);
        bans.put(ip, until);
        log.warn("[RATE-LIMIT] {} ban applied to {} for {}s (until {})", level, ip, banSeconds, until);
    }

    /** Periodic prune so abusive IPs that go quiet don't pile up forever. */
    @Scheduled(fixedDelay = 5 * 60_000L)
    public void cleanup() {
        Instant now = Instant.now();
        bans.entrySet().removeIf(e -> e.getValue().isBefore(now));

        long violationCutoff = System.currentTimeMillis() - props.getViolationWindowSeconds() * 1000L;
        prune(violations, violationCutoff);

        long escalationCutoff = System.currentTimeMillis() - props.getEscalationWindowSeconds() * 1000L;
        prune(tempBanHistory, escalationCutoff);
    }

    private static void prune(Map<String, Deque<Long>> map, long cutoff) {
        Iterator<Map.Entry<String, Deque<Long>>> it = map.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Deque<Long>> e = it.next();
            Deque<Long> q = e.getValue();
            synchronized (q) {
                while (!q.isEmpty() && q.peekFirst() < cutoff) {
                    q.pollFirst();
                }
                if (q.isEmpty()) it.remove();
            }
        }
    }
}
