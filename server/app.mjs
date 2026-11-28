/**
 * Request handler shared by the production server (server/index.mjs) and the Vite dev/preview
 * servers (scripts/dev-api-plugin.mjs): the JSON API under /api/ plus the page gate that decides
 * whether "/" shows the landing page and whether /app/ needs a sign-in first. Everything else is
 * passed on to `next`, which serves static files.
 */
import {
	getDummyHash,
	hashPassword,
	hashToken,
	newSetupCode,
	newToken,
	normalizeUsername,
	RateLimiter,
	safeEqual,
	validatePassword,
	validateUsername,
	verifyPassword,
} from './auth.mjs';
import {
	baseSecurityHeaders,
	clientIp,
	HttpError,
	isNavigation,
	isSecureRequest,
	parseCookies,
	readJson,
	redirect,
	sendJson,
	serializeCookie,
} from './http-utils.mjs';

export const SESSION_COOKIE = 'avf_session';
/** A session's expiry is pushed forward at most this often, to keep writes rare. */
const SLIDE_AFTER_MS = 60 * 60 * 1000;
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const iso = (ms) => new Date(ms).toISOString();

export const publicUser = (user) => ({
	username: user.username,
	role: user.role,
	createdAt: user.createdAt,
	lastLoginAt: user.lastLoginAt,
	tourCompleted: Boolean(user.tourCompletedAt),
});

/**
 * @param {{
 *   store: import('./store.mjs').Store,
 *   config: ReturnType<typeof import('./config.mjs').loadConfig>,
 *   getVersion: () => string,
 *   logger?: Pick<Console, 'info' | 'warn' | 'error'>,
 *   now?: () => number,
 * }} options
 */
export const createApp = async ({ store, config, getVersion, logger = console, now = () => Date.now() }) => {
	const sessionTtlMs = config.sessionTtlHours * 60 * 60 * 1000;
	const windowMs = config.loginWindowMinutes * 60 * 1000;
	const userLimiter = new RateLimiter({ max: config.loginMaxAttempts, windowMs, now });
	// Per address the budget is larger: several people may share one NAT or tunnel.
	const ipLimiter = new RateLimiter({ max: config.loginMaxAttempts * 4, windowMs, now });
	let setupCode = null;

	if (store.users.length === 0 && config.adminUsername && config.adminPassword) {
		const username = normalizeUsername(config.adminUsername);
		const problem = validateUsername(username) ?? validatePassword(config.adminPassword);
		if (problem) {
			logger.warn(`[auth] ADMIN_USERNAME / ADMIN_PASSWORD ignored: ${problem}`);
		} else {
			await store.addUser({ username, passwordHash: await hashPassword(config.adminPassword), role: 'admin' });
			logger.info(`[auth] Created administrator "${username}" from ADMIN_USERNAME / ADMIN_PASSWORD.`);
		}
	}
	if (store.users.length === 0) {
		setupCode = config.setupCode ?? newSetupCode();
		logger.info(
			[
				'',
				'================================================================',
				' No accounts exist yet. Open the app, choose "Create administrator"',
				` and enter this one-time setup code:  ${setupCode}`,
				'================================================================',
				'',
			].join('\n'),
		);
	}
	await getDummyHash();

	const secureFor = (req) => (config.cookieSecure === 'auto' ? isSecureRequest(req, config.trustProxy) : config.cookieSecure);
	const sessionCookie = (req, token) =>
		serializeCookie(SESSION_COOKIE, token, { maxAge: sessionTtlMs / 1000, secure: secureFor(req) });
	const clearedCookie = (req) => serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure: secureFor(req) });

	/** Looks the cookie up; a cookie that no longer matches a session is reported as stale so it gets cleared. */
	const resolveSession = async (req) => {
		const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
		if (!token) return { user: null, session: null, token: null, stale: false, refreshed: false };
		const id = hashToken(token);
		const session = store.findSession(id);
		const current = now();
		if (!session || Date.parse(session.expiresAt) <= current) {
			if (session) await store.removeSession(id);
			return { user: null, session: null, token: null, stale: true, refreshed: false };
		}
		const user = store.findUser(session.username);
		if (!user) {
			await store.removeSession(id);
			return { user: null, session: null, token: null, stale: true, refreshed: false };
		}
		let refreshed = false;
		if (current - Date.parse(session.lastSeenAt) > SLIDE_AFTER_MS) {
			await store.touchSession(id, { lastSeenAt: iso(current), expiresAt: iso(current + sessionTtlMs) });
			refreshed = true;
		}
		return { user, session, token, stale: false, refreshed };
	};

	const startSession = async (req, user) => {
		const token = newToken();
		const current = now();
		await store.addSession({
			id: hashToken(token),
			username: user.username,
			createdAt: iso(current),
			lastSeenAt: iso(current),
			expiresAt: iso(current + sessionTtlMs),
			userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
		});
		await store.updateUser(user.username, { lastLoginAt: iso(current) });
		return token;
	};

	const sameOrigin = (req) => {
		const origin = req.headers.origin;
		if (typeof origin === 'string') {
			if (origin === 'null') return false;
			let host;
			try {
				host = new URL(origin).host;
			} catch {
				return false;
			}
			const allowed = new Set([req.headers.host]);
			if (config.trustProxy && typeof req.headers['x-forwarded-host'] === 'string') {
				allowed.add(req.headers['x-forwarded-host'].split(',')[0].trim());
			}
			return allowed.has(host);
		}
		const site = req.headers['sec-fetch-site'];
		return site === undefined || site === 'same-origin' || site === 'none';
	};

	const throttleKeys = (req, username) => ({ ip: `ip:${clientIp(req, config.trustProxy)}`, user: `user:${username}` });

	const checkThrottle = (keys) => {
		const wait = Math.max(ipLimiter.retryAfter(keys.ip), keys.user ? userLimiter.retryAfter(keys.user) : 0);
		if (wait > 0) {
			throw new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, {
				'Retry-After': String(wait),
			});
		}
	};

	const stringField = (body, name) => (typeof body[name] === 'string' ? body[name] : '');

	// -- Route handlers ------------------------------------------------------

	const requireUser = (ctx) => {
		if (!ctx.auth.user) throw new HttpError(401, 'Not signed in.');
		return ctx.auth.user;
	};

	const requireAdmin = (ctx) => {
		const user = requireUser(ctx);
		if (user.role !== 'admin') throw new HttpError(403, 'Administrator access is required.');
		return user;
	};

	const routes = new Map([
		['GET /api/health', async (ctx) => sendJson(ctx.res, 200, { status: 'ok', version: getVersion() }, ctx.headers)],
		['GET /api/version', async (ctx) => sendJson(ctx.res, 200, { version: getVersion() }, ctx.headers)],
		[
			'GET /api/config',
			async (ctx) =>
				sendJson(
					ctx.res,
					200,
					{
						version: getVersion(),
						landingPageEnabled: store.settings.landingPageEnabled,
						signInRequired: store.settings.signInRequired,
						setupRequired: store.users.length === 0,
					},
					ctx.headers,
				),
		],
		[
			'POST /api/setup',
			async (ctx) => {
				if (store.users.length > 0) throw new HttpError(409, 'Setup is already complete. Sign in instead.');
				const body = await readJson(ctx.req);
				// Throttle check and failure count run back to back with no await in between, so
				// concurrent guesses cannot all slip past the limit.
				const keys = throttleKeys(ctx.req, null);
				checkThrottle(keys);
				if (!setupCode || !safeEqual(stringField(body, 'setupCode').trim().toUpperCase(), setupCode.toUpperCase())) {
					ipLimiter.fail(keys.ip);
					throw new HttpError(403, 'The setup code is not correct. It is printed in the server log.');
				}
				const username = normalizeUsername(body.username);
				const password = stringField(body, 'password');
				const problem = validateUsername(username) ?? validatePassword(password);
				if (problem) throw new HttpError(400, problem);
				const passwordHash = await hashPassword(password);
				// Re-checked after the last await and right before the synchronous insert: two concurrent
				// setups must not both create an administrator.
				if (store.users.length > 0) throw new HttpError(409, 'Setup is already complete. Sign in instead.');
				const user = await store.addUser({ username, passwordHash, role: 'admin' });
				setupCode = null;
				ipLimiter.reset(keys.ip);
				const token = await startSession(ctx.req, user);
				logger.info(`[auth] Administrator "${username}" created through the setup page.`);
				sendJson(ctx.res, 201, { user: publicUser(user) }, { ...ctx.headers, 'Set-Cookie': sessionCookie(ctx.req, token) });
			},
		],
		[
			'POST /api/auth/login',
			async (ctx) => {
				const body = await readJson(ctx.req);
				const username = normalizeUsername(body.username);
				const password = stringField(body, 'password');
				const keys = throttleKeys(ctx.req, username);
				checkThrottle(keys);
				// Count the attempt before the slow hash check, so parallel requests cannot all pass the
				// throttle while the first ones are still being verified; a success takes it back.
				ipLimiter.fail(keys.ip);
				if (username) userLimiter.fail(keys.user);
				const user = username ? store.findUser(username) : null;
				const valid = await verifyPassword(password, user?.passwordHash ?? (await getDummyHash()));
				if (!user || !valid) throw new HttpError(401, 'Invalid username or password.');
				ipLimiter.undo(keys.ip);
				userLimiter.reset(keys.user);
				const token = await startSession(ctx.req, user);
				sendJson(ctx.res, 200, { user: publicUser(user) }, { ...ctx.headers, 'Set-Cookie': sessionCookie(ctx.req, token) });
			},
		],
		[
			'POST /api/auth/logout',
			async (ctx) => {
				if (ctx.auth.session) await store.removeSession(ctx.auth.session.id);
				sendJson(ctx.res, 200, { ok: true }, { ...ctx.headers, 'Set-Cookie': clearedCookie(ctx.req) });
			},
		],
		[
			'GET /api/auth/session',
			async (ctx) => sendJson(ctx.res, 200, { user: publicUser(requireUser(ctx)) }, ctx.headers),
		],
		[
			'POST /api/account/password',
			async (ctx) => {
				const user = requireUser(ctx);
				const body = await readJson(ctx.req);
				const keys = throttleKeys(ctx.req, user.username);
				checkThrottle(keys);
				ipLimiter.fail(keys.ip);
				userLimiter.fail(keys.user);
				if (!(await verifyPassword(stringField(body, 'currentPassword'), user.passwordHash))) {
					throw new HttpError(403, 'The current password is not correct.');
				}
				ipLimiter.undo(keys.ip);
				userLimiter.undo(keys.user);
				const next = stringField(body, 'newPassword');
				const problem = validatePassword(next);
				if (problem) throw new HttpError(400, problem);
				await store.updateUser(user.username, { passwordHash: await hashPassword(next) });
				await store.removeSessionsOf(user.username, ctx.auth.session.id);
				sendJson(ctx.res, 200, { ok: true }, ctx.headers);
			},
		],
		[
			'POST /api/account/tour',
			async (ctx) => {
				const user = requireUser(ctx);
				const body = await readJson(ctx.req);
				const completed = body.completed !== false;
				const updated = await store.updateUser(user.username, { tourCompletedAt: completed ? iso(now()) : null });
				sendJson(ctx.res, 200, { user: publicUser(updated) }, ctx.headers);
			},
		],
		[
			'GET /api/admin/settings',
			async (ctx) => {
				requireAdmin(ctx);
				sendJson(ctx.res, 200, { settings: store.settings }, ctx.headers);
			},
		],
		[
			'PUT /api/admin/settings',
			async (ctx) => {
				const admin = requireAdmin(ctx);
				const body = await readJson(ctx.req);
				const patch = {};
				for (const key of ['landingPageEnabled', 'signInRequired']) {
					if (body[key] === undefined) continue;
					if (typeof body[key] !== 'boolean') throw new HttpError(400, `${key} must be true or false.`);
					patch[key] = body[key];
				}
				if (Object.keys(patch).length === 0) {
					throw new HttpError(400, 'Send landingPageEnabled and/or signInRequired as true or false.');
				}
				const settings = await store.updateSettings(patch);
				for (const [key, value] of Object.entries(patch)) {
					logger.info(`[admin] ${admin.username} set ${key} to ${value}.`);
				}
				sendJson(ctx.res, 200, { settings }, ctx.headers);
			},
		],
		[
			'GET /api/admin/users',
			async (ctx) => {
				requireAdmin(ctx);
				sendJson(ctx.res, 200, { users: store.users.map(publicUser) }, ctx.headers);
			},
		],
		[
			'POST /api/admin/users',
			async (ctx) => {
				const admin = requireAdmin(ctx);
				const body = await readJson(ctx.req);
				const username = normalizeUsername(body.username);
				const password = stringField(body, 'password');
				const problem = validateUsername(username) ?? validatePassword(password);
				if (problem) throw new HttpError(400, problem);
				if (store.findUser(username)) throw new HttpError(409, `The username "${username}" is already taken.`);
				const role = body.role === 'admin' ? 'admin' : 'user';
				const passwordHash = await hashPassword(password);
				// Re-checked after hashing: a double-submitted form must not create the account twice.
				if (store.findUser(username)) throw new HttpError(409, `The username "${username}" is already taken.`);
				const user = await store.addUser({ username, passwordHash, role });
				logger.info(`[admin] ${admin.username} created ${role} "${username}".`);
				sendJson(ctx.res, 201, { user: publicUser(user) }, ctx.headers);
			},
		],
		[
			'PATCH /api/admin/users/:username',
			async (ctx) => {
				const admin = requireAdmin(ctx);
				const target = store.findUser(ctx.params.username);
				if (!target) throw new HttpError(404, 'No such user.');
				const body = await readJson(ctx.req);
				const patch = {};
				if (body.role !== undefined) {
					if (body.role !== 'admin' && body.role !== 'user') throw new HttpError(400, 'role must be "admin" or "user".');
					if (target.role === 'admin' && body.role === 'user' && store.adminCount() <= 1) {
						throw new HttpError(409, 'The last administrator cannot be demoted.');
					}
					patch.role = body.role;
				}
				if (body.password !== undefined) {
					const problem = validatePassword(body.password);
					if (problem) throw new HttpError(400, problem);
					patch.passwordHash = await hashPassword(body.password);
				}
				if (Object.keys(patch).length === 0) throw new HttpError(400, 'Nothing to change.');
				const updated = await store.updateUser(target.username, patch);
				// A reset password or a lost role must take effect everywhere, not only on the next sign-in.
				if (patch.passwordHash || patch.role) {
					await store.removeSessionsOf(target.username, target.username === admin.username ? ctx.auth.session.id : null);
				}
				logger.info(`[admin] ${admin.username} updated "${target.username}" (${Object.keys(patch).map((key) => (key === 'passwordHash' ? 'password' : key)).join(', ')}).`);
				sendJson(ctx.res, 200, { user: publicUser(updated) }, ctx.headers);
			},
		],
		[
			'DELETE /api/admin/users/:username',
			async (ctx) => {
				const admin = requireAdmin(ctx);
				const target = store.findUser(ctx.params.username);
				if (!target) throw new HttpError(404, 'No such user.');
				if (target.username === admin.username) throw new HttpError(409, 'You cannot delete your own account.');
				if (target.role === 'admin' && store.adminCount() <= 1) {
					throw new HttpError(409, 'The last administrator cannot be deleted.');
				}
				await store.removeUser(target.username);
				logger.info(`[admin] ${admin.username} deleted "${target.username}".`);
				sendJson(ctx.res, 200, { ok: true }, ctx.headers);
			},
		],
	]);

	const routeFor = (method, pathname) => {
		const exact = routes.get(`${method} ${pathname}`);
		if (exact) return { handler: exact, params: {} };
		const match = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
		if (match) {
			const handler = routes.get(`${method} /api/admin/users/:username`);
			if (handler) {
				let username;
				try {
					username = normalizeUsername(decodeURIComponent(match[1]));
				} catch {
					throw new HttpError(400, 'Malformed username.');
				}
				return { handler, params: { username } };
			}
		}
		return null;
	};

	const allowedMethods = (pathname) => {
		const methods = [];
		for (const key of routes.keys()) {
			const [method, pattern] = key.split(' ');
			const regex = new RegExp(`^${pattern.replace(':username', '[^/]+')}$`);
			if (regex.test(pathname)) methods.push(method);
		}
		return methods;
	};

	const handleApi = async (req, res, url, auth, headers) => {
		const route = routeFor(req.method, url.pathname);
		if (!route) {
			const allowed = allowedMethods(url.pathname);
			if (allowed.length > 0) {
				throw new HttpError(405, 'Method not allowed.', { Allow: allowed.join(', ') });
			}
			throw new HttpError(404, 'Not found.');
		}
		if (UNSAFE_METHODS.has(req.method) && !sameOrigin(req)) {
			throw new HttpError(403, 'Cross-site request refused.');
		}
		await route.handler({ req, res, url, params: route.params, auth, headers });
	};

	/** Page gate: top-level navigations only, so fetches and the service worker precache are unaffected. */
	const gatePage = (req, res, url, auth, headers) => {
		if ((req.method !== 'GET' && req.method !== 'HEAD') || !isNavigation(req)) return false;
		const path = url.pathname;
		const query = url.search;
		if (path === '/app' || path === '/login') {
			redirect(res, 301, `${path.slice(1)}/${query}`, headers);
			return true;
		}
		const openToGuests = !store.settings.signInRequired;
		if ((path === '/' || path === '/index.html') && !store.settings.landingPageEnabled) {
			redirect(res, 302, auth.user || openToGuests ? 'app/' : 'login/', headers);
			return true;
		}
		if ((path === '/app/' || path === '/app/index.html') && !auth.user && !openToGuests) {
			redirect(res, 302, '../login/', headers);
			return true;
		}
		if ((path === '/login/' || path === '/login/index.html') && auth.user) {
			redirect(res, 302, '../app/', headers);
			return true;
		}
		return false;
	};

	/**
	 * @param {import('node:http').IncomingMessage} req
	 * @param {import('node:http').ServerResponse} res
	 * @param {() => void} next
	 */
	const handle = async (req, res, next) => {
		let url;
		try {
			url = new URL(req.url ?? '/', 'http://localhost');
		} catch {
			sendJson(res, 400, { error: 'Bad request.' });
			return;
		}
		const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
		const gated = ['/', '/index.html', '/app', '/app/', '/app/index.html', '/login', '/login/', '/login/index.html'];
		if (!isApi && !gated.includes(url.pathname)) {
			next();
			return;
		}

		const headers = baseSecurityHeaders(secureFor(req));
		try {
			const auth = await resolveSession(req);
			if (auth.stale) headers['Set-Cookie'] = clearedCookie(req);
			else if (auth.refreshed) headers['Set-Cookie'] = sessionCookie(req, auth.token);

			if (isApi) {
				await handleApi(req, res, url, auth, headers);
				return;
			}
			if (gatePage(req, res, url, auth, headers)) return;
			// A stale cookie is cleared on the page response too, so it can never pin an old session.
			if (headers['Set-Cookie']) res.setHeader('Set-Cookie', headers['Set-Cookie']);
			next();
		} catch (error) {
			if (res.headersSent) {
				res.destroy();
				return;
			}
			if (error instanceof HttpError) {
				sendJson(res, error.status, { error: error.message }, { ...headers, ...error.headers });
				return;
			}
			logger.error('[server] Unhandled error:', error);
			sendJson(res, 500, { error: 'Internal server error.' }, headers);
		}
	};

	return {
		handle,
		/** Exposed for tests and the startup banner. */
		get setupCode() {
			return setupCode;
		},
	};
};
