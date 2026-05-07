package com.openrealm.data.config;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Iterator;
import java.util.List;

import org.springframework.stereotype.Component;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonInclude.Include;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Bounded in-memory ring of recent auth/rate-limit rejections so a sysadmin
 * can spot abuse patterns from the dashboard without grepping logs.
 */
@Component
public class AuthAuditLog {

    public static final int CAPACITY = 500;

    private final Deque<AuthAuditEntry> entries = new ArrayDeque<>(CAPACITY);

    public synchronized void record(String kind, String ip, String xff, String path, String message) {
        if (entries.size() >= CAPACITY) {
            entries.pollFirst();
        }
        entries.addLast(AuthAuditEntry.builder()
                .timestamp(Instant.now())
                .kind(kind)
                .ip(ip)
                .xff(xff)
                .path(path)
                .message(message)
                .build());
    }

    public synchronized List<AuthAuditEntry> recent(int limit) {
        int n = Math.max(1, Math.min(limit, entries.size()));
        List<AuthAuditEntry> out = new ArrayList<>(n);
        // WHY: descending iteration so newest entries arrive first for the UI.
        Iterator<AuthAuditEntry> it = entries.descendingIterator();
        while (it.hasNext() && out.size() < n) {
            out.add(it.next());
        }
        return out;
    }

    @Data
    @Builder
    @AllArgsConstructor
    @NoArgsConstructor
    @JsonInclude(Include.NON_NULL)
    public static class AuthAuditEntry {
        private Instant timestamp;
        private String kind;
        private String ip;
        private String xff;
        private String path;
        private String message;
    }
}
