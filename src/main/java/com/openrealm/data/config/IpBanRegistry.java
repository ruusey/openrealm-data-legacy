package com.openrealm.data.config;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * In-memory ban list with two-tier escalation (temp -> long) plus a
 * sysadmin-controlled MANUAL tier. Keyed by client IP.
 *
 * <p>Single node only. If we ever scale out the data service, replace the
 * backing maps with a Redis-backed implementation (or front everything
 * with Cloudflare and let it own the L7 abuse layer).
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class IpBanRegistry {

    public static final String LEVEL_TEMP = "TEMP";
    public static final String LEVEL_LONG = "LONG";
    public static final String LEVEL_MANUAL = "MANUAL";

    private final RateLimitProperties props;

    private final Map<String, Deque<Long>> violations = new ConcurrentHashMap<>();

    private final Map<String, Deque<Long>> tempBanHistory = new ConcurrentHashMap<>();

    /** Active bans: IP -> record (expiry + reason + level). */
    private final Map<String, BanRecord> bans = new ConcurrentHashMap<>();

    public long remainingBanSeconds(String ip) {
        BanRecord rec = bans.get(ip);
        if (rec == null) return 0L;
        long remaining = Duration.between(Instant.now(), rec.getExpiresAt()).getSeconds();
        if (remaining <= 0L) {
            bans.remove(ip);
            return 0L;
        }
        return remaining;
    }

    public boolean isBanned(String ip) {
        return remainingBanSeconds(ip) > 0L;
    }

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
                level = LEVEL_LONG;
                bansWindow.clear();
            } else {
                banSeconds = props.getTempBanSeconds();
                level = LEVEL_TEMP;
            }
        }
        Instant until = Instant.ofEpochMilli(nowMillis).plusSeconds(banSeconds);
        bans.put(ip, new BanRecord(until, "rate-limit escalation", level));
        log.warn("[RATE-LIMIT] {} ban applied to {} for {}s (until {})", level, ip, banSeconds, until);
    }

    /**
     * Add (or refresh) a manual ban. Manual bans persist until either their
     * TTL elapses or {@link #unban(String)} is called.
     */
    public void manualBan(String ip, long durationSeconds, String reason) {
        if (ip == null || ip.isEmpty()) return;
        long secs = durationSeconds <= 0 ? props.getLongBanSeconds() : durationSeconds;
        Instant until = Instant.now().plusSeconds(secs);
        bans.put(ip, new BanRecord(until, reason == null ? "manual" : reason, LEVEL_MANUAL));
        log.warn("[MANUAL-BAN] applied to {} for {}s (until {}) reason={}", ip, secs, until, reason);
    }

    /** Remove an active ban and clear escalation counters for the IP. */
    public boolean unban(String ip) {
        boolean removed = bans.remove(ip) != null;
        violations.remove(ip);
        tempBanHistory.remove(ip);
        if (removed) {
            log.warn("[UNBAN] cleared ban for {}", ip);
        }
        return removed;
    }

    public List<IpBanInfo> listBans() {
        Instant now = Instant.now();
        List<IpBanInfo> out = new ArrayList<>(bans.size());
        for (Map.Entry<String, BanRecord> e : bans.entrySet()) {
            BanRecord r = e.getValue();
            long remaining = Duration.between(now, r.getExpiresAt()).getSeconds();
            if (remaining <= 0) continue;
            out.add(IpBanInfo.builder()
                    .ip(e.getKey())
                    .expiresAt(r.getExpiresAt())
                    .remainingSeconds(remaining)
                    .reason(r.getReason())
                    .level(r.getLevel())
                    .build());
        }
        return out;
    }

    @Scheduled(fixedDelay = 5 * 60_000L)
    public void cleanup() {
        Instant now = Instant.now();
        bans.entrySet().removeIf(e -> e.getValue().getExpiresAt().isBefore(now));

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

    @Data
    @AllArgsConstructor
    @NoArgsConstructor
    public static class BanRecord {
        private Instant expiresAt;
        private String reason;
        private String level;
    }
}
