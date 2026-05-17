package com.openrealm.data.controller;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Value;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import com.openrealm.game.contants.CharacterClass;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.openrealm.data.auth.PlayerIdentityFilter;
import com.openrealm.data.dto.PingResponseDto;
import com.openrealm.data.dto.auth.AccountDto;
import com.openrealm.data.dto.auth.AccountProvision;
import com.openrealm.data.dto.auth.CreateTokenRequestDto;
import com.openrealm.data.dto.auth.CreateTokenResponseDto;
import com.openrealm.data.dto.auth.LoginRequestDto;
import com.openrealm.data.dto.auth.SessionTokenDto;
import com.openrealm.data.dto.auth.UserApiTokenDto;
import com.openrealm.data.entity.auth.AccountAuthEntity;
import com.openrealm.data.entity.auth.AccountEntity;
import com.openrealm.data.service.AccountService;
import com.openrealm.data.service.PlayerDataService;
import com.openrealm.data.util.ApiUtils;
import com.openrealm.data.util.Util;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@RestController
public class AccountController {
    private transient final AccountService openRealmAccounts;
    private transient final PlayerDataService openRealmData;
    private transient final PlayerIdentityFilter authFilter;

    /** {@code "name=url,name2=url2,..."} list of game-server reload endpoints —
     *  same format PublishController reads. We strip the path and substitute
     *  /admin/playerCount when querying for per-server counts. */
    @Value("${openrealm.game-servers:}")
    private String gameServersCsv;

    private static final HttpClient PLAYER_COUNT_HTTP = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(3))
        .build();
    private static final ObjectMapper PLAYER_COUNT_JSON = new ObjectMapper();

    public AccountController(@Autowired final AccountService openRealmAccountService, @Autowired final PlayerDataService openRealmData,
            @Autowired final PlayerIdentityFilter authFilter) {
        this.openRealmAccounts = openRealmAccountService;
        this.openRealmData = openRealmData;
        this.authFilter = authFilter;
    }

    @RequestMapping(value = "/ping", method = RequestMethod.GET, produces = { "application/json" })
    public ResponseEntity<?> ping(final HttpServletRequest req) {
        ResponseEntity<?> res = null;
        try {
            PingResponseDto response = PingResponseDto.builder().time(new Date().toString()).status("UP").build();
            res = ApiUtils.buildSuccess(response);
        } catch (final Exception e) {
            final String errMsg = "Failed to get account using headers ";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    /**
     * Total online player count across every configured game server, as a
     * raw plaintext integer (e.g. {@code 12}). Fans out to each
     * {@code openrealm.game-servers} entry's {@code /admin/playerCount}
     * (host:port stripped from the reload URL) and sums the results.
     *
     * Unreachable / slow servers contribute 0 — a single bad shard does
     * not poison the aggregate. Per-request timeout is short (2s) — this
     * endpoint is intended for the landing page / status widget.
     */
    @RequestMapping(value = "/realmdex/stats", method = RequestMethod.GET, produces = { "text/plain" })
    public ResponseEntity<String> playerCount(final HttpServletRequest req) {
        int total = 0;
        for (Map.Entry<String, String> server : parseGameServers().entrySet()) {
            final int n = queryPlayerCount(server.getValue());
            if (n > 0) total += n;   // -1 (unreachable) excluded from sum
        }
        return ResponseEntity.ok()
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(String.valueOf(total));
    }

    /** Parse the same {@code "name=url"} CSV format PublishController reads. */
    private Map<String, String> parseGameServers() {
        Map<String, String> out = new LinkedHashMap<>();
        if (gameServersCsv == null || gameServersCsv.isBlank()) return Collections.emptyMap();
        for (String entry : Arrays.asList(gameServersCsv.split(","))) {
            String s = entry.trim();
            if (s.isEmpty()) continue;
            int eq = s.indexOf('=');
            if (eq <= 0) continue;
            out.put(s.substring(0, eq).trim(), s.substring(eq + 1).trim());
        }
        return out;
    }

    /** Query one game server's /admin/playerCount and parse its {@code {"count":N}}.
     *  Returns -1 on any failure (timeout, non-2xx, malformed body). */
    private int queryPlayerCount(String reloadUrl) {
        try {
            // Reload URL is the FULL endpoint e.g. http://host:8088/admin/reloadGameData.
            // Strip the path and substitute /admin/playerCount so we hit the
            // same AdminHttpServer on the same port.
            final URI base = URI.create(reloadUrl);
            final URI target = new URI(base.getScheme(), base.getAuthority(), "/admin/playerCount", null, null);
            final HttpRequest hr = HttpRequest.newBuilder()
                .uri(target)
                .timeout(Duration.ofSeconds(2))
                .GET()
                .build();
            final HttpResponse<String> resp = PLAYER_COUNT_HTTP.send(hr, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) return -1;
            final JsonNode node = PLAYER_COUNT_JSON.readTree(resp.body());
            final JsonNode count = node.get("count");
            return (count != null && count.isInt()) ? count.asInt() : -1;
        } catch (Exception e) {
            log.warn("/player-count query failed for {}: {}", reloadUrl, e.getMessage());
            return -1;
        }
    }

    @RequestMapping(value = "/admin/account", method = RequestMethod.PUT, produces = { "application/json" })
    public ResponseEntity<?> updateAccount(final HttpServletRequest req, @RequestBody final AccountDto account) {
        ResponseEntity<?> res = null;
        try {
            if (!this.authFilter.accountGuidMatch(account.getAccountGuid(), req)) {
                throw new Exception("Invalid token");
            }
            // Prevent privilege escalation: only admins can modify account
            // provisions. Trusted hosts (loopback + the game server) bypass
            // this guard — the /op command flow on the game server already
            // enforces OPENREALM_SYS_ADMIN at the AdminRestrictedCommand
            // layer BEFORE calling this endpoint, and DATA_SERVICE.executePut
            // sends no Authorization header (server-to-server is identified
            // by remote IP via Util.isTrustedHost, same path accountGuidMatch
            // above relies on). Without this bypass an admin invoking /op
            // got "Insufficient permissions to modify account provisions"
            // even though the game-server side had verified them.
            if (account.getAccountProvisions() != null && !account.getAccountProvisions().isEmpty()) {
                final boolean trusted = com.openrealm.data.util.Util.isTrustedHost(req.getRemoteAddr());
                if (!trusted) {
                    final AccountDto callerAccount = this.authFilter.getAuthedUser(req);
                    if (callerAccount == null || !callerAccount.isAdmin()) {
                        throw new Exception("Insufficient permissions to modify account provisions");
                    }
                }
            }
            final AccountEntity updatedAccount = this.openRealmAccounts.updateAccountAndAuth(account);
            res = ApiUtils.buildSuccess(updatedAccount);
        } catch (final Exception e) {
            final String errMsg = "Failed to update account";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/email/{email}", method = RequestMethod.GET, produces = { "application/json" })
    public ResponseEntity<?> getAccountByEmail(final HttpServletRequest req, @PathVariable final String email) {
        ResponseEntity<?> res = null;
        try {
            final AccountDto callerAccount = this.authFilter.getAuthedUser(req);
            if (callerAccount == null || (!callerAccount.isAdmin() && !callerAccount.getEmail().equals(email))) {
                throw new Exception("Invalid token");
            }
            final AccountDto account = this.openRealmAccounts.getAccountByEmail(email);
            res = ApiUtils.buildSuccess(account);
        } catch (final Exception e) {
            final String errMsg = "Failed to get account with email " + email;
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/{accountGuid}", method = RequestMethod.GET, produces = { "application/json" })
    public ResponseEntity<?> getAccount(final HttpServletRequest req, @PathVariable final String accountGuid) {
        ResponseEntity<?> res = null;
        try {
            if (!this.authFilter.accountGuidMatch(accountGuid, req)) {
                throw new Exception("Invalid token");
            }
            final AccountDto account = this.openRealmAccounts.getAccountByGuid(accountGuid);
            res = ApiUtils.buildSuccess(account);
        } catch (final Exception e) {
            final String errMsg = "Account with UUID " + accountGuid + " does not exist.";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/all", method = RequestMethod.GET, produces = { "application/json" })
    public ResponseEntity<?> getAllAccountsByPage(final HttpServletRequest req, @RequestParam(required = false) Integer page,
            @RequestParam(required = false) Integer size) {
        ResponseEntity<?> res = null;
        if ((page == null) || (size == null)) {
            page = size = 0;
        }
        try {
            final List<AccountDto> accounts = this.openRealmAccounts.getAllAccounts(page, size);
            res = ApiUtils.buildSuccess(accounts);
        } catch (final Exception e) {
            final String errMsg = "Failed to get all accounts using headers ";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/login", method = RequestMethod.POST, produces = { "application/json" })
    public ResponseEntity<?> login(final HttpServletRequest request, @RequestBody final LoginRequestDto login) {
        ResponseEntity<?> res = null;
        try {
            final SessionTokenDto userToken = this.openRealmAccounts.login(login);
            res = ApiUtils.buildSuccess(userToken);
        } catch (final Exception e) {
            final String errMsg = "Error trying to login account " + login.getEmail();
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/logout", method = RequestMethod.POST, produces = { "application/json" })
    public ResponseEntity<?> logout(final HttpServletRequest req) {
        ResponseEntity<?> res = null;
        try {
            final AccountAuthEntity auth = this.openRealmAccounts.extractAuth(req);
            final boolean loggedOut = this.openRealmAccounts.logout(auth);
            res = ApiUtils.buildSuccess(loggedOut);
        } catch (final Exception e) {
            final String errMsg = "Logout failed";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/register", method = RequestMethod.POST, produces = { "application/json" })
    public ResponseEntity<?> createAccount(final HttpServletRequest request, @RequestBody final AccountDto account) {
        ResponseEntity<?> res = null;
        try {
            final boolean isGuest = account.isGuest();
            if (isGuest) {
                // Guest/demo accounts get OPENREALM_DEMO provision instead of OPENREALM_PLAYER
                account.setAccountProvisions(Arrays.asList(
                    AccountProvision.OPENREALM_DEMO));
            }
            final AccountEntity created = isGuest
                ? this.openRealmAccounts.registerGuestAccount(account)
                : this.openRealmAccounts.registerStandardAccount(account);
            if (!isGuest) {
                // Only create initial character + chest for non-guest accounts
                try {
                    this.openRealmData.createInitialAccount(created.getAccountGuid(), account.getEmail(), account.getAccountName(), CharacterClass.WIZARD.classId);
                } catch (final Exception charEx) {
                    AccountController.log.error("Account created but initial character setup failed for {}", created.getAccountGuid(), charEx);
                }
            } else {
                // Guest accounts start with an empty player account (no characters, no chests)
                try {
                    this.openRealmData.createEmptyAccount(created.getAccountGuid(), account.getEmail(), account.getAccountName());
                } catch (final Exception charEx) {
                    AccountController.log.error("Guest account created but player account setup failed for {}", created.getAccountGuid(), charEx);
                }
            }
            res = ApiUtils.buildSuccess(created);
        } catch (final Exception e) {
            final String errMsg = "Failed to register account";
            final String reason = e.getMessage() != null ? e.getMessage() : e.getClass().getName();
            res = ApiUtils.buildAndLogError(errMsg, reason);
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/password", method = RequestMethod.POST, produces = { "application/json" })
    public ResponseEntity<?> changePassword(final HttpServletRequest request, @RequestBody final Map<String, String> body) {
        ResponseEntity<?> res = null;
        try {
            final AccountDto caller = this.authFilter.getAuthedUser(request);
            if (caller == null) throw new Exception("Not authenticated");
            this.openRealmAccounts.changePassword(caller.getAccountGuid(), body.get("currentPassword"), body.get("newPassword"));
            res = ApiUtils.buildSuccess("Password changed successfully");
        } catch (final Exception e) {
            res = ApiUtils.buildAndLogError("Failed to change password", e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/token/resolve", method = RequestMethod.GET, produces = { "application/json" })
    public ResponseEntity<?> resolveToken(final HttpServletRequest req) {
        ResponseEntity<?> res = null;
        try {
            final AccountDto account = this.authFilter.getAuthedUser(req);
            if (account == null) throw new Exception("Invalid token");
            res = ApiUtils.buildSuccess(account);
        } catch (final Exception e) {
            final String errMsg = "Failed to resolve account from token";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/token", method = RequestMethod.POST, produces = { "application/json" })
    public ResponseEntity<?> createAccountToken(final HttpServletRequest req, @RequestBody final CreateTokenRequestDto token) {
        ResponseEntity<?> res = null;
        try {
            if (!this.authFilter.accountGuidMatch(token.getAccountGuid(), req)) {
                throw new Exception("Invalid token");
            }
            final AccountAuthEntity auth = this.openRealmAccounts.extractAuth(req);
            token.setAccountGuid(auth.getAccountGuid());
            final CreateTokenResponseDto created = this.openRealmAccounts.createApiToken(token);
            res = ApiUtils.buildSuccess(created);
        } catch (final Exception e) {
            final String errMsg = "Failed to create Account API Token";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }

    @RequestMapping(value = "/admin/account/token", method = RequestMethod.GET, produces = { "application/json" })
    public ResponseEntity<?> getAccountTokens(final HttpServletRequest req) {
        ResponseEntity<?> res = null;
        try {
            final AccountAuthEntity auth = this.openRealmAccounts.extractAuth(req);
            final List<UserApiTokenDto> tokens = this.openRealmAccounts.getUserApiTokens(auth.getAccountGuid());
            res = ApiUtils.buildSuccess(tokens);
        } catch (final Exception e) {
            final String errMsg = "Failed get Account API Token(s)";
            res = ApiUtils.buildAndLogError(errMsg, e.getMessage());
        }
        return res;
    }
}
