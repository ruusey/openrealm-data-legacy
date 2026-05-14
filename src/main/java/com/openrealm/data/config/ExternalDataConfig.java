package com.openrealm.data.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

import javax.annotation.PostConstruct;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.CacheControl;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import lombok.extern.slf4j.Slf4j;

/**
 * Wires the externalized data directories into Spring's static resource
 * handler. The editor reads game data via {@code /game-data/*.json} and
 * sprite sheets via {@code /entity/*.png}; both are served file-system
 * first (writable) with the bundled classpath copies as fallback.
 *
 * The classpath fallback exists for two reasons:
 *   1. Local dev (running from IDE) where the external dirs may be empty.
 *   2. Brand-new deploys before the deploy script has copied the repo
 *      contents into the runtime dirs.
 */
@Slf4j
@Configuration
public class ExternalDataConfig implements WebMvcConfigurer {

	@Value("${openrealm.data-dir}")
	private String dataDir;

	@Value("${openrealm.sprites-dir}")
	private String spritesDir;

	@PostConstruct
	public void ensureDirsExist() throws IOException {
		Files.createDirectories(Paths.get(dataDir));
		Files.createDirectories(Paths.get(spritesDir));
		log.info("External data dir:    {}", Paths.get(dataDir).toAbsolutePath());
		log.info("External sprites dir: {}", Paths.get(spritesDir).toAbsolutePath());
	}

	@Override
	public void addResourceHandlers(ResourceHandlerRegistry registry) {
		final CacheControl noStore = CacheControl.noStore();
		final String dataLoc = "file:" + ensureSlash(Paths.get(dataDir).toAbsolutePath().toString());
		final String spritesLoc = "file:" + ensureSlash(Paths.get(spritesDir).toAbsolutePath().toString());

		// /game-data/*.json — editable JSON game data. File-system first so the
		// editor's saves hot-reload without a redeploy; classpath copy is the
		// first-boot fallback before the disk dir has been seeded. NOTE: matcher
		// is one-level (`*.json`, not `**/*.json`) so nested paths fall through
		// to the classpath-only catch-all below.
		registry.addResourceHandler("/game-data/*.json")
			.addResourceLocations(dataLoc, "classpath:/data/")
			.setCacheControl(noStore);

		// /game-data/*.png — sprite sheets AND root-level PNGs (icon.png,
		// icon_min.png, favicon.png). File-first so editor sprite re-uploads
		// land without a rebuild; classpath fallbacks cover bundled sprites
		// (entity), HUD chrome (ui), and home-screen branding (static).
		// All four locations are tried in order — Spring returns the first
		// match. If you add a new PNG location, append it here.
		registry.addResourceHandler("/game-data/*.png")
			.addResourceLocations(spritesLoc,
				"classpath:/entity/",
				"classpath:/ui/",
				"classpath:/static/")
			.setCacheControl(noStore);

		// /game-data/** — everything else under the static-path-pattern (the
		// webclient app, editor app, admin dashboard, favicon, root index, …).
		// CLASSPATH ONLY. The externalized data dir is for live-editable *game
		// data* only; app code ships in the jar and is never overlaid by files
		// on disk. This split is what prevents a stray /opt/openrealm-data/
		// data/webclient/ from shadowing the bundled webclient — see the
		// 2026-05-14 prod incident notes.
		registry.addResourceHandler("/game-data/**")
			.addResourceLocations("classpath:/static/")
			.setCacheControl(noStore);

		// Direct sprite path used by the editor and any tooling that loads
		// sheets at /entity/<name>.png. File-first like the /game-data/*.png
		// handler so it picks up live-uploaded replacements.
		registry.addResourceHandler("/entity/**")
			.addResourceLocations(spritesLoc, "classpath:/entity/")
			.setCacheControl(noStore);
	}

	private static String ensureSlash(String s) {
		return s.endsWith("/") || s.endsWith("\\") ? s : s + "/";
	}
}
