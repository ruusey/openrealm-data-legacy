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
	// Per-instance rarity (0..5). Null on legacy records — server defaults to
	// COMMON, with a one-time bump to fit existing enchantment count.
	private Byte rarity;
	private List<AttributeModifierDto> attributeModifiers;
}
