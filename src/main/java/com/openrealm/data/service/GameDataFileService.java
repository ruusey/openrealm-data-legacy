package com.openrealm.data.service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import javax.annotation.PostConstruct;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.extern.slf4j.Slf4j;

/**
 * Reads and writes the externalized game-data JSON files at
 * {@code ${openrealm.data-dir}}. Editor saves go through here so we get
 * path-traversal guards, JSON validation, atomic writes, rolling backups,
 * mtime-based optimistic concurrency, and an audit log in one place.
 */
@Slf4j
@Service
public class GameDataFileService {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final DateTimeFormatter STAMP =
		DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(ZoneOffset.UTC);
	private static final int BACKUP_KEEP = 20;
	/** Allow the controller to add files outside the per-file endpoint set. */
	private static final Set<String> ALLOWED = new HashSet<>(List.of(
		"tiles.json", "terrains.json", "game-items.json", "projectile-groups.json",
		"enemies.json", "maps.json", "loot-groups.json", "loot-tables.json",
		"loot-containers.json", "animations.json", "portals.json", "setpieces.json",
		"realm-events.json", "character-class-masks.json", "character-classes.json",
		"dye-assets.json", "exp-levels.json", "dungeon-graph.json", "ui-components.json",
		"abilities.json", "passives.json", "weapon-archetypes.json"));

	@Value("${openrealm.data-dir}")
	private String dataDir;

	private Path root;
	private Path backupRoot;
	private Path auditLog;

	@PostConstruct
	public void init() throws IOException {
		root = Paths.get(dataDir).toAbsolutePath().normalize();
		Files.createDirectories(root);
		backupRoot = root.resolve(".backups");
		Files.createDirectories(backupRoot);
		auditLog = root.resolve(".audit.log");
		log.info("Game data dir: {}", root);
	}

	public Path root() { return root; }

	public Path resolveSafe(String filename) {
		if (filename == null || filename.isBlank()) {
			throw new IllegalArgumentException("filename required");
		}
		if (!ALLOWED.contains(filename)) {
			throw new IllegalArgumentException("filename not in allow-list: " + filename);
		}
		Path target = root.resolve(filename).normalize();
		if (!target.startsWith(root)) {
			throw new IllegalArgumentException("path traversal");
		}
		return target;
	}

	/** Returns mtime in millis, or -1 if file doesn't exist yet. */
	public long getMtime(String filename) {
		Path p = resolveSafe(filename);
		if (!Files.exists(p)) return -1L;
		try {
			return Files.getLastModifiedTime(p).toMillis();
		} catch (IOException e) {
			return -1L;
		}
	}

	/**
	 * Save with optimistic concurrency. Pass {@code expectedMtime == null} to
	 * skip the check (e.g. first-ever save of a file). On stale-mtime,
	 * {@link StaleMtimeException} is thrown so the controller can return 409.
	 *
	 * @return the new mtime in millis (for the editor to track)
	 */
	public long save(String filename, String json, Long expectedMtime, String actor)
			throws IOException, StaleMtimeException {
		Path target = resolveSafe(filename);

		// Reject malformed JSON before touching disk.
		try {
			JSON.readTree(json);
		} catch (Exception e) {
			throw new IllegalArgumentException("invalid JSON: " + e.getMessage());
		}

		// Concurrency check — allow 1s slop because some FSes truncate mtime to seconds.
		if (expectedMtime != null && Files.exists(target)) {
			long current = Files.getLastModifiedTime(target).toMillis();
			if (Math.abs(current - expectedMtime) > 1000) {
				throw new StaleMtimeException(filename, expectedMtime, current);
			}
		}

		// Backup current contents before overwriting.
		if (Files.exists(target)) {
			Path bak = backupRoot.resolve(filename + "." + STAMP.format(Instant.now()) + ".bak");
			Files.copy(target, bak, StandardCopyOption.REPLACE_EXISTING);
			pruneBackups(filename);
		}

		// Atomic write via temp + ATOMIC_MOVE.
		Path tmp = target.resolveSibling(filename + ".tmp");
		Files.write(tmp, json.getBytes(StandardCharsets.UTF_8),
			StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
		try {
			Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
		} catch (AtomicMoveNotSupportedException e) {
			Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
		}

		long mtime = Files.getLastModifiedTime(target).toMillis();

		// Best-effort audit log.
		try {
			String line = String.format("%s\t%s\t%s\t%d%n",
				Instant.now(), actor == null ? "?" : actor, filename, json.length());
			Files.write(auditLog, line.getBytes(StandardCharsets.UTF_8),
				StandardOpenOption.CREATE, StandardOpenOption.APPEND);
		} catch (IOException e) {
			log.warn("audit log write failed: {}", e.getMessage());
		}

		log.info("saved {} ({} bytes, mtime={}) by {}", filename, json.length(), mtime, actor);
		return mtime;
	}

	private void pruneBackups(String filename) {
		try (Stream<Path> stream = Files.list(backupRoot)) {
			List<Path> backups = stream
				.filter(p -> p.getFileName().toString().startsWith(filename + "."))
				.sorted(Comparator.comparing((Path p) -> {
					try { return Files.getLastModifiedTime(p).toMillis(); }
					catch (IOException e) { return 0L; }
				}).reversed())
				.collect(Collectors.toList());
			for (int i = BACKUP_KEEP; i < backups.size(); i++) {
				Files.deleteIfExists(backups.get(i));
			}
		} catch (IOException e) {
			log.warn("backup prune failed: {}", e.getMessage());
		}
	}

	/** Signals an editor's save was based on a stale read. */
	public static class StaleMtimeException extends Exception {
		private static final long serialVersionUID = 1L;
		public final String filename;
		public final long expected;
		public final long actual;
		public StaleMtimeException(String filename, long expected, long actual) {
			super("file " + filename + " changed since you loaded it (expected mtime "
				+ expected + ", actual " + actual + ")");
			this.filename = filename;
			this.expected = expected;
			this.actual = actual;
		}
	}
}
