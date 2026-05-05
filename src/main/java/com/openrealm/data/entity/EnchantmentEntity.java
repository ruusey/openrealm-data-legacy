package com.openrealm.data.entity;

import java.io.Serializable;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class EnchantmentEntity implements Serializable {
    private static final long serialVersionUID = 1L;

    private Byte statId;
    private Byte deltaValue;
    private Byte pixelX;
    private Byte pixelY;
    private Integer pixelColor;
    // Typed-effect fields (mirror server EnchantmentDto). Mongo persists
    // null fields when they're absent on legacy documents — the server
    // mapping treats null effectType as STAT_DELTA.
    private Byte effectType;
    private Byte param1;
    private Short magnitude;
    private Integer durationMs;
}
