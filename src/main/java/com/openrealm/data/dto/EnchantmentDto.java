package com.openrealm.data.dto;

import java.io.Serializable;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonInclude.Include;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
@JsonInclude(Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
public class EnchantmentDto implements Serializable {
    private static final long serialVersionUID = 1L;

    private Byte statId;
    private Byte deltaValue;
    private Byte pixelX;
    private Byte pixelY;
    private Integer pixelColor;
    // Generalized typed-effect fields (match server EnchantmentDto). Null on
    // legacy persisted records — the server defaults effectType=STAT_DELTA and
    // copies statId/deltaValue into param1/magnitude when reconstructing the
    // GameItem so legacy enchantments behave identically under the new pipeline.
    private Byte effectType;
    private Byte param1;
    private Short magnitude;
    private Integer durationMs;
}
