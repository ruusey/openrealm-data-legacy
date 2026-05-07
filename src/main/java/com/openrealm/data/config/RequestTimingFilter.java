package com.openrealm.data.config;

import java.io.IOException;

import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import javax.servlet.Filter;
import javax.servlet.FilterChain;
import javax.servlet.ServletException;
import javax.servlet.ServletRequest;
import javax.servlet.ServletResponse;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;

/**
 * Logs the elapsed time spent serving each REST request, with the same
 * {@code [DATA-CALL]} prefix the game server and native client use on the
 * outbound side. That makes it possible to grep both ends of a single
 * request across services and see whether time is being spent on the wire,
 * inside the data service, or in the consumer.
 *
 * <p>Static asset and game-data file paths are excluded from the log to
 * avoid drowning real REST traffic in sprite-fetch noise — those requests
 * fire by the hundred at client startup.
 *
 * <p>Slow requests ({@code &gt; 250 ms}) escalate to WARN so they stand out
 * in long log files. Threshold matches the client-side cutoff in
 * {@code OpenRealmClientDataService} / {@code OpenRealmServerDataService}.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
@Slf4j
public class RequestTimingFilter implements Filter {

    private static final long SLOW_THRESHOLD_MS = 250L;

    @Override
    public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain)
            throws IOException, ServletException {
        final long t0 = System.nanoTime();
        try {
            chain.doFilter(req, res);
        } finally {
            if (req instanceof HttpServletRequest && res instanceof HttpServletResponse) {
                final HttpServletRequest httpReq = (HttpServletRequest) req;
                final HttpServletResponse httpRes = (HttpServletResponse) res;
                final String uri = httpReq.getRequestURI();
                if (!isNoiseRoute(uri)) {
                    final long elapsedMs = (System.nanoTime() - t0) / 1_000_000L;
                    final int status = httpRes.getStatus();
                    final String method = httpReq.getMethod();
                    final String ip = clientIp(httpReq);
                    if (status == 404) {
                        // 404 storms are vuln-scanner fingerprints — log at WARN
                        // with IP so they stand out and grep-by-IP works directly.
                        log.warn("[DATA-CALL] {} {} -> 404 ip={} xff={} ua={}",
                                method, uri, ip,
                                httpReq.getHeader("X-Forwarded-For"),
                                httpReq.getHeader("User-Agent"));
                    } else if (elapsedMs >= SLOW_THRESHOLD_MS) {
                        log.warn("[DATA-CALL] {} {} -> {} in {} ms ip={} (slow)",
                                method, uri, status, elapsedMs, ip);
                    } else {
                        log.info("[DATA-CALL] {} {} -> {} in {} ms ip={}",
                                method, uri, status, elapsedMs, ip);
                    }
                }
            }
        }
    }

    /**
     * Skip filtering for high-volume static / asset paths. The native and
     * web clients hammer {@code /game-data/*.png} at boot — logging every
     * sprite-sheet fetch buries the actually-interesting account / vault
     * traffic.
     */
    private static boolean isNoiseRoute(String uri) {
        if (uri == null) return true;
        return uri.startsWith("/game-data/")
                || uri.startsWith("/webclient/")
                || uri.startsWith("/static/")
                || uri.startsWith("/ui/")
                || uri.startsWith("/entity/")
                || uri.startsWith("/font/")
                || uri.startsWith("/actuator/")
                || uri.equals("/favicon.ico");
    }

    private static String clientIp(HttpServletRequest req) {
        final String xff = req.getHeader("X-Forwarded-For");
        if (xff != null && !xff.isEmpty()) {
            int comma = xff.indexOf(',');
            return (comma > 0 ? xff.substring(0, comma) : xff).trim();
        }
        return req.getRemoteAddr();
    }
}
