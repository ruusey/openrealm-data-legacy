package com.openrealm.data.dto;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonInclude.Include;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Container for the small request bodies used by the sysadmin dashboard.
 * Grouped here so we don't pollute the dto package with a dozen one-line files.
 */
public class SysAdminDtos {

    private SysAdminDtos() {}

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonInclude(Include.NON_NULL)
    public static class PasswordResetRequest {
        private String newPassword;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonInclude(Include.NON_NULL)
    public static class GiveCharacterRequest {
        private Integer characterClass;
        private Long xp;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonInclude(Include.NON_NULL)
    public static class GiveChestRequest {
        private List<GameItemRefDto> items;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonInclude(Include.NON_NULL)
    public static class ManualBanRequest {
        private String ip;
        private long durationSeconds;
        private String reason;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    @JsonInclude(Include.NON_NULL)
    public static class SetFameRequest {
        private long accountFame;
    }
}
