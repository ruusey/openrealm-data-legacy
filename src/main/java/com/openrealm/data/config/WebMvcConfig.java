package com.openrealm.data.config;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import com.openrealm.data.auth.PrivelegedAccessFilter;

@Configuration
public class WebMvcConfig implements WebMvcConfigurer {

	@Autowired
	private PrivelegedAccessFilter accessFilter;
	
	public WebMvcConfig(@Autowired final PrivelegedAccessFilter accessFilter) {
		this.accessFilter = accessFilter;
	}

	@Override
	public void addInterceptors(InterceptorRegistry registry) {
		// /gamedata/** is included so @AdminRestricted on save/upload/reload
		// endpoints is actually enforced — without this, those endpoints
		// only required *some* logged-in user (PlayerIdentityFilter).
		registry.addInterceptor(this.accessFilter)
			.addPathPatterns("/data/**", "/admin/**", "/gamedata/**");
	}
}