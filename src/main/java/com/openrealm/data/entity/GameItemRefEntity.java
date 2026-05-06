package com.openrealm.data.entity;

import java.util.List;

import org.springframework.data.annotation.Id;
import org.springframework.data.annotation.TypeAlias;
import org.springframework.data.mongodb.core.mapping.Document;

import com.openrealm.data.service.PlayerDataService;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;

@Document("player_game_item")
@TypeAlias("com.jrealm.data.entity.GameItemRefEntity")
@NoArgsConstructor
@AllArgsConstructor
@Data
@Builder
@EqualsAndHashCode(callSuper=false)
public class GameItemRefEntity extends TemporalEntity {
	private static final long serialVersionUID = -6575476631353169695L;
	@Id
	private String gameItemRefId;
	private Integer itemId;
	private Integer slotIdx;
	private String itemUuid;
	private Integer stackCount;
	private List<EnchantmentEntity> enchantments;
	// Rarity (0..5; null = legacy COMMON). Server promotes legacy items with
	// >1 enchantment on load to keep their gems within the rarity slot cap.
	private Byte rarity;
	private List<AttributeModifierEntity> attributeModifiers;

	public static GameItemRefEntity from(final int targetIndex, final int itemId) {
		return GameItemRefEntity.builder().itemUuid(PlayerDataService.randomUuid()).slotIdx(targetIndex).itemId(itemId).stackCount(1).build();
	}
}
