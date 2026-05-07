package com.openrealm.data.config;

import java.io.IOException;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import com.openrealm.data.util.Util;

import io.github.bucket4j.Bandwidth;
import io.github.bucket4j.Bucket;
import io.github.bucket4j.ConsumptionProbe;
import io.github.bucket4j.Refill;
import javax.servlet.Filter;
import javax.servlet.FilterChain;
import javax.servlet.ServletException;
import javax.servlet.ServletRequest;
import javax.servlet.ServletResponse;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Per-IP token-bucket rate limit + ban check. Sits just after
 * {@link RequestTimingFilter} so its 429s are still timed, but before
 * any controller / auth handler so abusive callers never reach business
 * logic.
 *
 * <p>Two buckets per IP via Bucket4j:
 * <ul>
 *   <li><b>general</b> — wide budget for normal traffic.</li>
 *   <li><b>auth</b> — narrow budget for login/register/password/token
 *       endpoints, the credential-stuffing surface.</li>
 * </ul>
 *
 * <p>Bypass list mirrors {@link RequestTimingFilter#isNoiseRoute(String)}:
 * bundled static assets and game-data file fetches don't count. Trusted
 * hosts (loopback / {@code TRUSTED_HOSTS} env var) skip the filter
 * entirely so admin tooling and the local game server aren't throttled.
 *
 * <p>Banned IPs get HTTP 403 with a {@code Retry-After} header. Rate-
 * limited (but not banned) IPs get HTTP 429 plus {@code Retry-After}.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 5)
@RequiredArgsConstructor
@Slf4j
public class RateLimitFilter implements Filter {

    private final RateLimitProperties props;
    private final IpBanRegistry banRegistry;
    private final AuthAuditLog auditLog;

    private final Map<String, Bucket> generalBuckets = new ConcurrentHashMap<>();
    private final Map<String, Bucket> authBuckets = new ConcurrentHashMap<>();

    @Override
    public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain)
            throws IOException, ServletException {
        if (!props.isEnabled()
                || !(req instanceof HttpServletRequest)
                || !(res instanceof HttpServletResponse)) {
            chain.doFilter(req, res);
            return;
        }
        final HttpServletRequest httpReq = (HttpServletRequest) req;
        final HttpServletResponse httpRes = (HttpServletResponse) res;
        final String uri = httpReq.getRequestURI();

        if (isBypass(uri)) {
            chain.doFilter(req, res);
            return;
        }

        final String ip = clientIp(httpReq);
        if (Util.isTrustedHost(ip)) {
            chain.doFilter(req, res);
            return;
        }

        long banRemaining = banRegistry.remainingBanSeconds(ip);
        if (banRemaining > 0L) {
            log.debug("[RATE-LIMIT] blocked banned ip={} uri={} remaining={}s", ip, uri, banRemaining);
            auditLog.record("RATE-LIMIT", ip, httpReq.getHeader("X-Forwarded-For"), uri,
                    "blocked banned ip remaining=" + banRemaining + "s");
            reject(httpRes, HttpServletResponse.SC_FORBIDDEN, banRemaining,
                    "{\"error\":\"banned\",\"retryAfterSeconds\":" + banRemaining + "}");
            return;
        }

        final boolean auth = isAuthEndpoint(uri);
        final Bucket bucket = auth
                ? authBuckets.computeIfAbsent(ip, k -> newBucket(props.getAuthCapacity(), props.getAuthRefillSeconds()))
                : generalBuckets.computeIfAbsent(ip, k -> newBucket(props.getGeneralCapacity(), props.getGeneralRefillSeconds()));

        ConsumptionProbe probe = bucket.tryConsumeAndReturnRemaining(1);
        if (probe.isConsumed()) {
            chain.doFilter(req, res);
            // 404-storm detector: vuln scanners hammer for /.env, /wp-config,
            // /.git/credentials, etc. Real clients almost never 404 — every
            // 404 from a non-trusted IP is a violation, riding the existing
            // 5-in-5min escalation in IpBanRegistry to a TEMP ban.
            if (httpRes.getStatus() == 404) {
                banRegistry.recordViolation(ip);
                log.warn("[404-STORM] ip={} uri={} ua={}", ip, uri,
                        httpReq.getHeader("User-Agent"));
                auditLog.record("404-STORM", ip, httpReq.getHeader("X-Forwarded-For"), uri,
                        "ua=" + httpReq.getHeader("User-Agent"));
            }
            return;
        }

        long retryAfter = Math.max(1L, probe.getNanosToWaitForRefill() / 1_000_000_000L);
        banRegistry.recordViolation(ip);
        log.warn("[RATE-LIMIT] 429 ip={} uri={} bucket={} retryAfter={}s",
                ip, uri, auth ? "auth" : "general", retryAfter);
        auditLog.record("RATE-LIMIT", ip, httpReq.getHeader("X-Forwarded-For"), uri,
                "429 bucket=" + (auth ? "auth" : "general") + " retryAfter=" + retryAfter + "s");
        reject(httpRes, 429, retryAfter,
                "{\"error\":\"rate_limited\",\"retryAfterSeconds\":" + retryAfter + "}");
    }

    private static Bucket newBucket(int capacity, long refillSeconds) {
        Refill refill = Refill.intervally(capacity, Duration.ofSeconds(refillSeconds));
        return Bucket.builder().addLimit(Bandwidth.classic(capacity, refill)).build();
    }

    private static void reject(HttpServletResponse res, int status, long retryAfter, String body)
            throws IOException {
        res.setStatus(status);
        res.setHeader("Retry-After", String.valueOf(retryAfter));
        res.setContentType("application/json");
        res.getWriter().write(body);
    }

    private String clientIp(HttpServletRequest req) {
        if (props.isTrustForwardedFor()) {
            String xff = req.getHeader("X-Forwarded-For");
            if (xff != null && !xff.isEmpty()) {
                int comma = xff.indexOf(',');
                return (comma > 0 ? xff.substring(0, comma) : xff).trim();
            }
        }
        return req.getRemoteAddr();
    }

    private static boolean isBypass(String uri) {
        if (uri == null) return true;
        return uri.startsWith("/game-data/")
                || uri.startsWith("/webclient/")
                || uri.startsWith("/static/")
                || uri.startsWith("/ui/")
                || uri.startsWith("/entity/")
                || uri.startsWith("/font/")
                || uri.startsWith("/actuator/")
                || uri.equals("/favicon.ico")
                || uri.equals("/ping");
    }

    private static boolean isAuthEndpoint(String uri) {
        if (uri == null) return false;
        return uri.equals("/admin/account/login")
                || uri.equals("/admin/account/register")
                || uri.equals("/admin/account/password")
                || uri.startsWith("/admin/account/token");
    }
}
