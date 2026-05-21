package com.openrealm.data.controller;

import java.util.ArrayList;
import java.util.List;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.openrealm.data.auth.PlayerIdentityFilter;
import com.openrealm.data.config.AuthAuditLog;
import com.openrealm.data.config.IpBanInfo;
import com.openrealm.data.config.IpBanRegistry;
import com.openrealm.data.dto.ChestDto;
import com.openrealm.data.dto.GameItemRefDto;
import com.openrealm.data.dto.PlayerAccountDto;
import com.openrealm.data.dto.SysAdminDtos.GiveCharacterRequest;
import com.openrealm.data.dto.SysAdminDtos.GiveChestRequest;
import com.openrealm.data.dto.SysAdminDtos.ManualBanRequest;
import com.openrealm.data.dto.SysAdminDtos.PasswordResetRequest;
import com.openrealm.data.dto.auth.AccountDto;
import com.openrealm.data.dto.auth.AccountProvision;
import com.openrealm.data.entity.ChestEntity;
import com.openrealm.data.entity.PlayerAccountEntity;
import com.openrealm.data.entity.auth.AccountAuthEntity;
import com.openrealm.data.entity.auth.AccountEntity;
import com.openrealm.data.entity.auth.AccountTokenEntity;
import com.openrealm.data.repository.ChestRepository;
import com.openrealm.data.repository.PlayerAccountRepository;
import com.openrealm.data.repository.auth.AccountAuthRepository;
import com.openrealm.data.repository.auth.AccountRepository;
import com.openrealm.data.repository.auth.AccountTokenRepository;
import com.openrealm.data.service.AccountService;
import com.openrealm.data.service.PlayerDataService;
import com.openrealm.data.util.AdminRestricted;
import com.openrealm.data.util.ApiUtils;
import com.openrealm.data.util.SHAHash;
import com.openrealm.data.util.Util;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@RestController
@RequestMapping("/admin/sys")
public class SysAdminController {

    private final transient AccountService accountService;
    private final transient PlayerDataService playerDataService;
    private final transient AccountRepository accountRepo;
    private final transient AccountAuthRepository authRepo;
    private final transient AccountTokenRepository tokenRepo;
    private final transient PlayerAccountRepository playerAccountRepo;
    private final transient ChestRepository chestRepo;
    private final transient IpBanRegistry banRegistry;
    private final transient AuthAuditLog auditLog;
    private final transient PlayerIdentityFilter identityFilter;

    public SysAdminController(@Autowired final AccountService accountService,
            @Autowired final PlayerDataService playerDataService,
            @Autowired final AccountRepository accountRepo,
            @Autowired final AccountAuthRepository authRepo,
            @Autowired final AccountTokenRepository tokenRepo,
            @Autowired final PlayerAccountRepository playerAccountRepo,
            @Autowired final ChestRepository chestRepo,
            @Autowired final IpBanRegistry banRegistry,
            @Autowired final AuthAuditLog auditLog,
            @Autowired final PlayerIdentityFilter identityFilter) {
        this.accountService = accountService;
        this.playerDataService = playerDataService;
        this.accountRepo = accountRepo;
        this.authRepo = authRepo;
        this.tokenRepo = tokenRepo;
        this.playerAccountRepo = playerAccountRepo;
        this.chestRepo = chestRepo;
        this.banRegistry = banRegistry;
        this.auditLog = auditLog;
        this.identityFilter = identityFilter;
    }

    @GetMapping(value = "/whoami", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> whoami(final HttpServletRequest req) {
        try {
            final AccountDto caller = this.identityFilter.getAuthedUser(req);
            return ApiUtils.buildSuccess(caller);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to resolve sysadmin", e.getMessage());
        }
    }

    @GetMapping(value = "/accounts/search", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> searchAccounts(@RequestParam(required = false, defaultValue = "") final String q,
            @RequestParam(required = false, defaultValue = "50") final int limit) {
        try {
            final String needle = q == null ? "" : q.trim().toLowerCase();
            final List<AccountDto> matches = new ArrayList<>();
            // WHY: Mongo repo lacks an OR/regex finder; pulling the full list once
            // is fine here — the admin tier is small and this is an interactive
            // search invoked by a single sysadmin, not a hot path.
            final List<AccountDto> all = this.accountService.getAllAccounts();
            for (AccountDto a : all) {
                if (matches.size() >= limit) break;
                if (needle.isEmpty() || matchesNeedle(a, needle)) {
                    matches.add(a);
                }
            }
            return ApiUtils.buildSuccess(matches);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to search accounts", e.getMessage());
        }
    }

    private static boolean matchesNeedle(final AccountDto a, final String needle) {
        if (a == null) return false;
        if (a.getEmail() != null && a.getEmail().toLowerCase().contains(needle)) return true;
        if (a.getAccountName() != null && a.getAccountName().toLowerCase().contains(needle)) return true;
        if (a.getAccountGuid() != null && a.getAccountGuid().toLowerCase().contains(needle)) return true;
        return false;
    }

    @GetMapping(value = "/accounts/{guid}", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> getAccount(@PathVariable final String guid) {
        try {
            final AccountDto account = this.accountService.getAccountByGuid(guid);
            if (account == null) throw new Exception("Account not found");
            return ApiUtils.buildSuccess(account);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to load account", e.getMessage());
        }
    }

    @PutMapping(value = "/accounts/{guid}", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> updateAccount(@PathVariable final String guid, @RequestBody final AccountDto account) {
        try {
            account.setAccountGuid(guid);
            // WHY: never let the dashboard rotate the password through this path —
            // password changes have a dedicated endpoint that hashes the value.
            account.setPassword(null);
            final AccountEntity saved = this.accountService.saveAccountDetails(account);
            return ApiUtils.buildSuccess(this.accountService.getAccountByGuid(saved.getAccountGuid()));
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to update account", e.getMessage());
        }
    }

    @PostMapping(value = "/accounts/{guid}/password", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> resetPassword(@PathVariable final String guid, @RequestBody final PasswordResetRequest body) {
        try {
            if (body == null || body.getNewPassword() == null || body.getNewPassword().isEmpty()) {
                throw new Exception("newPassword is required");
            }
            final AccountAuthEntity auth = this.authRepo.findByAccountGuid(guid);
            if (auth == null) throw new Exception("Account auth not found");
            auth.setPassword(SHAHash.generateStrongPasswordHash(body.getNewPassword()));
            // WHY: invalidate the existing session so a stolen-creds takeover
            // forces a re-login with the new password before regaining access.
            auth.setSessionToken(null);
            auth.setTokenExpires(null);
            this.authRepo.save(auth);
            log.warn("[SYSADMIN] password reset for accountGuid={}", guid);
            return ApiUtils.buildSuccess("password reset");
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to reset password", e.getMessage());
        }
    }

    @PostMapping(value = "/accounts/{guid}/fame", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> setFame(@PathVariable final String guid, @RequestParam("amount") final long amount) {
        try {
            final PlayerAccountEntity pa = this.playerAccountRepo.findByAccountUuid(guid);
            if (pa == null) throw new Exception("Player account not found for guid " + guid);
            pa.setAccountFame(amount);
            this.playerAccountRepo.save(pa);
            return ApiUtils.buildSuccess(amount);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to set fame", e.getMessage());
        }
    }

    @DeleteMapping(value = "/accounts/{guid}", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> deleteAccount(@PathVariable final String guid) {
        try {
            final PlayerAccountEntity playerAccount = this.playerAccountRepo.findByAccountUuid(guid);
            if (playerAccount != null) {
                if (playerAccount.getPlayerVault() != null) {
                    for (ChestEntity chest : playerAccount.getPlayerVault()) {
                        if (chest != null) this.chestRepo.delete(chest);
                    }
                }
                this.playerAccountRepo.delete(playerAccount);
            }
            final List<AccountTokenEntity> tokens = this.tokenRepo.findAllByAccountGuid(guid);
            if (tokens != null) {
                for (AccountTokenEntity t : tokens) this.tokenRepo.delete(t);
            }
            this.accountService.deleteAccount(guid);
            log.warn("[SYSADMIN] account deleted guid={}", guid);
            return ApiUtils.buildSuccess("deleted");
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to delete account", e.getMessage());
        }
    }

    @PostMapping(value = "/accounts/{guid}/characters", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> giveCharacter(@PathVariable final String guid, @RequestBody final GiveCharacterRequest body) {
        try {
            if (body == null || body.getCharacterClass() == null) {
                throw new Exception("characterClass is required");
            }
            final PlayerAccountDto updated = this.playerDataService.createCharacter(guid, body.getCharacterClass());
            // Optionally bump xp on the most-recently-added character.
            if (body.getXp() != null && body.getXp() > 0L && updated.getCharacters() != null
                    && !updated.getCharacters().isEmpty()) {
                final PlayerAccountEntity entity = this.playerAccountRepo.findByAccountUuid(guid);
                if (entity != null && entity.getCharacters() != null && !entity.getCharacters().isEmpty()) {
                    entity.getCharacters().get(entity.getCharacters().size() - 1).getStats().setXp(body.getXp());
                    this.playerAccountRepo.save(entity);
                }
            }
            return ApiUtils.buildSuccess(this.playerDataService.getAccountByUuid(guid));
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to give character", e.getMessage());
        }
    }

    @PostMapping(value = "/accounts/{guid}/chests", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> giveChest(@PathVariable final String guid, @RequestBody final GiveChestRequest body) {
        try {
            final PlayerAccountDto account = this.playerDataService.getAccountByUuid(guid);
            if (account == null) throw new Exception("Player account not found");
            final ChestDto chest = ChestDto.builder()
                    .chestUuid(java.util.UUID.randomUUID().toString())
                    .ordinal(account.getPlayerVault() != null ? account.getPlayerVault().size() : 0)
                    .items(new java.util.HashSet<>())
                    .build();
            if (body != null && body.getItems() != null) {
                int slot = 0;
                for (GameItemRefDto item : body.getItems()) {
                    if (item == null || item.getItemId() == null) continue;
                    if (item.getItemUuid() == null) item.setItemUuid(java.util.UUID.randomUUID().toString());
                    if (item.getSlotIdx() == null) item.setSlotIdx(slot++);
                    if (item.getStackCount() == null) item.setStackCount(1);
                    chest.getItems().add(item);
                }
            }
            if (account.getPlayerVault() == null) {
                account.setPlayerVault(new ArrayList<>());
            }
            account.getPlayerVault().add(chest);
            return ApiUtils.buildSuccess(this.playerDataService.saveAccount(account));
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to give chest", e.getMessage());
        }
    }

    @GetMapping(value = "/bans", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> listBans() {
        try {
            final List<IpBanInfo> bans = this.banRegistry.listBans();
            return ApiUtils.buildSuccess(bans);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to list bans", e.getMessage());
        }
    }

    @PostMapping(value = "/bans", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> addBan(@RequestBody final ManualBanRequest body) {
        try {
            if (body == null || body.getIp() == null || body.getIp().isEmpty()) {
                throw new Exception("ip is required");
            }
            // WHY: refuse to ban a trusted host — the operator might lock themselves
            // and the game server out otherwise.
            if (Util.isTrustedHost(body.getIp())) {
                throw new Exception("Refusing to ban a trusted host");
            }
            this.banRegistry.manualBan(body.getIp(), body.getDurationSeconds(), body.getReason());
            return ApiUtils.buildSuccess("banned");
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to add ban", e.getMessage());
        }
    }

    @DeleteMapping(value = "/bans/{ip}", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> removeBan(@PathVariable final String ip) {
        try {
            final boolean removed = this.banRegistry.unban(ip);
            return ApiUtils.buildSuccess(removed);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to remove ban", e.getMessage());
        }
    }

    @GetMapping(value = "/audit", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> recentAudit(@RequestParam(required = false, defaultValue = "200") final int limit) {
        try {
            return ApiUtils.buildSuccess(this.auditLog.recent(limit));
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to load audit log", e.getMessage());
        }
    }

    /**
     * Wipe every character across every account. Added 2026-05-18 for the
     * class-system rewrite — pre-migration characters reference classIds
     * (and starting equipment) that no longer exist. Requires the sysadmin
     * to call with {@code confirm=WIPE_ALL_CHARACTERS} so it can't be hit
     * accidentally from a stale browser tab.
     */
    @DeleteMapping(value = "/characters/wipe-all", produces = { "application/json" })
    @AdminRestricted(provisions = { AccountProvision.OPENREALM_SYS_ADMIN })
    public ResponseEntity<?> wipeAllCharacters(@RequestParam(name = "confirm", required = false) final String confirm) {
        try {
            if (!"WIPE_ALL_CHARACTERS".equals(confirm)) {
                return ApiUtils.buildAndLogError("Refused", "missing confirm=WIPE_ALL_CHARACTERS");
            }
            final int wiped = this.playerDataService.wipeAllCharacters();
            log.warn("[Admin] Wiped {} characters via /characters/wipe-all", wiped);
            return ApiUtils.buildSuccess(wiped);
        } catch (Exception e) {
            return ApiUtils.buildAndLogError("Failed to wipe characters", e.getMessage());
        }
    }
}
