package com.openrealm.data.dto;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonInclude.Include;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
@JsonInclude(Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
@EqualsAndHashCode(callSuper=false)
public class GameItemRefDto extends TemporalDto {
	private static final long serialVersionUID = -5119762736198793613L;

	private String gameItemRefId;
	private Integer itemId;
	private Integer slotIdx;
	private String itemUuid;
	private Integer stackCount;
	private List<EnchantmentDto> enchantments;
	// Per-instance rarity (0..5). Null on legacy records. 2026-05-18 reshape
	// pinned ordinals to MUNDANE(0)..LEGENDARY(5); the game server bumps any
	// legacy record whose crystal-enchantment count exceeds the new cap.
	private Byte rarity;
	private List<AttributeModifierDto> attributeModifiers;
	// 2026-05-18 gem socket — distinct high-impact effect on EPIC/LEGENDARY
	// items only. -1 effectType means empty socket. Stored alongside the
	// crystal enchantment list rather than inside it.
	private Byte gemSocketEffectType;
	private Byte gemSocketParam1;
	private Short gemSocketMagnitude;
	private Integer gemSocketDurationMs;
}
