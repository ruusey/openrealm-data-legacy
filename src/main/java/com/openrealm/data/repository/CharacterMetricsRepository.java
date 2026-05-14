package com.openrealm.data.repository;

import org.springframework.data.mongodb.repository.MongoRepository;

import com.openrealm.data.entity.CharacterMetricsEntity;

/** Repository for the per-character lifetime metrics collection. The
 *  primary key (characterUuid) is the {@code @Id} field on the entity,
 *  so {@link #findById(Object)} from Spring Data is enough for the
 *  current API surface — kept narrow on purpose to leave room for
 *  custom $inc-style updates in {@code CharacterMetricsService}. */
public interface CharacterMetricsRepository
        extends MongoRepository<CharacterMetricsEntity, String> {
}
