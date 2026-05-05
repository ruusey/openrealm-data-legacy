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

		// /game-data/** — JSON files (file-system first), sprite sheets (file-system),
		// then bundled classpath copies for both. Static editor / webclient assets
		// also live behind /game-data/** because of the legacy
		// spring.mvc.static-path-pattern setting.
		registry.addResourceHandler("/game-data/**")
			.addResourceLocations(
				dataLoc,
				spritesLoc,
				"classpath:/data/",
				"classpath:/entity/",
				"classpath:/ui/",
				"classpath:/static/")
			.setCacheControl(noStore);

		// Direct sprite path used by the editor and any tooling that loads
		// sheets at /entity/<name>.png. Same precedence as above.
		registry.addResourceHandler("/entity/**")
			.addResourceLocations(spritesLoc, "classpath:/entity/")
			.setCacheControl(noStore);
	}

	private static String ensureSlash(String s) {
		return s.endsWith("/") || s.endsWith("\\") ? s : s + "/";
	}
}
