/**
 * Runtime configuration, read once from the environment. Every value has a safe default so the
 * server starts without any configuration; see .env.example for the documented variables.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

const toInt = (value, fallback, min, max) => {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

const toBool = (value, fallback) => {
	if (value === undefined || value === '') return fallback;
	return /^(1|true|yes|on)$/i.test(String(value).trim());
};

/**
 * false: use the socket address. 'forwarded' (TRUST_PROXY=true): one trusted proxy appends the
 * client to X-Forwarded-For, so the right-most entry is used. 'cloudflare': Cloudflare overwrites
 * CF-Connecting-IP, so that header is used.
 */
const toProxyMode = (value) => {
	const text = String(value ?? '').trim().toLowerCase();
	if (text === 'cloudflare') return 'cloudflare';
	return toBool(text, false) ? 'forwarded' : false;
};

/** @param {Record<string, string | undefined>} env */
export const loadConfig = (env = process.env) => {
	const cookieSecure = String(env.COOKIE_SECURE ?? 'auto').trim().toLowerCase();
	return {
		host: env.HOST || '0.0.0.0',
		port: toInt(env.PORT, 80, 1, 65535),
		dataDir: resolve(PROJECT_ROOT, env.DATA_DIR || 'data'),
		distDir: resolve(PROJECT_ROOT, env.DIST_DIR || 'dist'),
		/** Read client addresses and the scheme from a reverse proxy or tunnel; see toProxyMode. */
		trustProxy: toProxyMode(env.TRUST_PROXY),
		/** 'auto' marks the cookie Secure whenever the request arrived over HTTPS. */
		cookieSecure: cookieSecure === 'true' || cookieSecure === 'false' ? cookieSecure === 'true' : 'auto',
		sessionTtlHours: toInt(env.SESSION_TTL_HOURS, 168, 1, 24 * 365),
		loginMaxAttempts: toInt(env.LOGIN_MAX_ATTEMPTS, 5, 1, 1000),
		loginWindowMinutes: toInt(env.LOGIN_WINDOW_MINUTES, 15, 1, 24 * 60),
		adminUsername: env.ADMIN_USERNAME?.trim() || null,
		adminPassword: env.ADMIN_PASSWORD || null,
		/** Fixed setup code instead of a random one printed to the log (useful for automation). */
		setupCode: env.SETUP_CODE?.trim() || null,
	};
};
