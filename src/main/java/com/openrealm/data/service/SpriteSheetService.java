package com.openrealm.data.service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import javax.annotation.PostConstruct;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import lombok.extern.slf4j.Slf4j;

/**
 * Manages the externalized sprite-sheet directory: lists, validates, writes,
 * and archives PNG sheets uploaded from the editor.
 *
 * Hard rules:
 *  - PNG only (validated via 8-byte magic header).
 *  - Filenames must match {@link #FILENAME_RE} — no slashes, no leading dot,
 *    no path traversal.
 *  - Existing files are archived, not deleted, when DELETE is invoked.
 */
@Slf4j
@Service
public class SpriteSheetService {
	/** PNG magic header: 89 50 4E 47 0D 0A 1A 0A */
	private static final byte[] PNG_MAGIC = new byte[] {
		(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A
	};
	private static final Pattern FILENAME_RE =
		Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\.png$");
	private static final DateTimeFormatter STAMP =
		DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(ZoneOffset.UTC);

	@Value("${openrealm.sprites-dir}")
	private String spritesDir;

	private Path root;
	private Path archive;

	@PostConstruct
	public void init() throws IOException {
		root = Paths.get(spritesDir).toAbsolutePath().normalize();
		Files.createDirectories(root);
		archive = root.resolve(".archive");
		Files.createDirectories(archive);
		log.info("Sprite sheets dir: {}", root);
	}

	public Path root() { return root; }

	public Path resolveSafe(String filename) {
		if (filename == null || !FILENAME_RE.matcher(filename).matches()) {
			throw new IllegalArgumentException("invalid sprite filename: " + filename);
		}
		Path target = root.resolve(filename).normalize();
		if (!target.startsWith(root)) {
			throw new IllegalArgumentException("path traversal");
		}
		return target;
	}

	/**
	 * @return list of {@code {name, width, height, sizeBytes, modifiedAt}}
	 *         maps for every PNG in the dir (archive excluded).
	 */
	public List<Map<String, Object>> listSheets() throws IOException {
		List<Map<String, Object>> out = new ArrayList<>();
		try (Stream<Path> stream = Files.list(root)) {
			stream
				.filter(Files::isRegularFile)
				.filter(p -> p.getFileName().toString().toLowerCase().endsWith(".png"))
				.sorted()
				.forEach(p -> {
					Map<String, Object> entry = new LinkedHashMap<>();
					entry.put("name", p.getFileName().toString());
					int[] dims = readPngDims(p);
					entry.put("width", dims[0]);
					entry.put("height", dims[1]);
					try {
						entry.put("sizeBytes", Files.size(p));
						entry.put("modifiedAt", Files.getLastModifiedTime(p).toMillis());
					} catch (IOException e) {
						entry.put("sizeBytes", -1L);
						entry.put("modifiedAt", -1L);
					}
					out.add(entry);
				});
		}
		return out;
	}

	/**
	 * Save a sprite. Validates PNG magic header, filename pattern, and the
	 * overwrite rule. Atomic write via temp + ATOMIC_MOVE.
	 *
	 * @return mtime millis of the new file
	 */
	public long save(String filename, byte[] bytes, boolean overwrite, String actor) throws IOException {
		Path target = resolveSafe(filename);
		if (bytes == null || bytes.length < PNG_MAGIC.length) {
			throw new IllegalArgumentException("file too small to be a PNG");
		}
		for (int i = 0; i < PNG_MAGIC.length; i++) {
			if (bytes[i] != PNG_MAGIC[i]) {
				throw new IllegalArgumentException("file is not a PNG (bad magic header)");
			}
		}
		boolean exists = Files.exists(target);
		if (exists && !overwrite) {
			throw new IllegalArgumentException("sprite already exists: " + filename
				+ " (pass ?overwrite=true to replace)");
		}
		// Archive the previous version before overwriting so a rogue upload
		// can be rolled back.
		if (exists) {
			archiveCurrent(target, filename);
		}

		Path tmp = target.resolveSibling(filename + ".tmp");
		Files.write(tmp, bytes,
			StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
		try {
			Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
		} catch (AtomicMoveNotSupportedException e) {
			Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
		}

		long mtime = Files.getLastModifiedTime(target).toMillis();
		log.info("saved sprite {} ({} bytes, mtime={}) by {}", filename, bytes.length, mtime, actor);
		return mtime;
	}

	/** Soft-delete: move the sheet to {@code .archive/<name>.<timestamp>.png}. */
	public void delete(String filename, String actor) throws IOException {
		Path target = resolveSafe(filename);
		if (!Files.exists(target)) {
			throw new IllegalArgumentException("sprite not found: " + filename);
		}
		archiveCurrent(target, filename);
		Files.deleteIfExists(target);
		log.info("archived sprite {} by {}", filename, actor);
	}

	private void archiveCurrent(Path target, String filename) throws IOException {
		Path bak = archive.resolve(filename + "." + STAMP.format(Instant.now()) + ".png");
		Files.copy(target, bak, StandardCopyOption.REPLACE_EXISTING);
	}

	/**
	 * Read PNG width/height from the IHDR chunk without loading the full
	 * image. PNG IHDR is at bytes 16..23 (big-endian width then height).
	 */
	private static int[] readPngDims(Path p) {
		try (InputStream in = Files.newInputStream(p)) {
			byte[] head = new byte[24];
			int read = 0;
			while (read < head.length) {
				int n = in.read(head, read, head.length - read);
				if (n < 0) break;
				read += n;
			}
			if (read < 24) return new int[] {-1, -1};
			int w = ((head[16] & 0xFF) << 24) | ((head[17] & 0xFF) << 16)
			      | ((head[18] & 0xFF) << 8)  |  (head[19] & 0xFF);
			int h = ((head[20] & 0xFF) << 24) | ((head[21] & 0xFF) << 16)
			      | ((head[22] & 0xFF) << 8)  |  (head[23] & 0xFF);
			return new int[] {w, h};
		} catch (IOException e) {
			return new int[] {-1, -1};
		}
	}

}
