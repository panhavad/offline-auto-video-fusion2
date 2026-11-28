/**
 * Security tests, run before every deployment (the Docker build runs `npm test` and fails on any
 * failure). Each test names the attack or weakness it guards against.
 */
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ADMIN, login, rawRequest, SETUP_CODE, startServer } from './helpers.mjs';

const isWindows = process.platform === 'win32';

describe('security headers', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	const expectBaseHeaders = (headers) => {
		assert.equal(headers['x-content-type-options'], 'nosniff');
		assert.equal(headers['x-frame-options'], 'DENY');
		assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin');
		assert.match(headers['permissions-policy'], /camera=\(\)/);
		assert.equal(headers['cross-origin-opener-policy'], 'same-origin');
	};

	it('are sent on API responses', async () => {
		expectBaseHeaders((await ctx.client().get('/api/config')).headers);
	});

	it('are sent on static files, with a strict CSP on HTML (clickjacking, XSS)', async () => {
		const page = await ctx.client().navigate('/');
		expectBaseHeaders(page.headers);
		const csp = page.headers['content-security-policy'];
		assert.match(csp, /default-src 'self'/);
		assert.match(csp, /script-src 'self'(;|$)/);
		assert.match(csp, /frame-ancestors 'none'/);
		assert.match(csp, /object-src 'none'/);
		assert.doesNotMatch(csp, /unsafe-eval/);
		expectBaseHeaders((await ctx.client().get('/assets/app-abc123.js')).headers);
	});

	it('only send HSTS over HTTPS', async () => {
		assert.equal((await ctx.client().get('/api/config')).headers['strict-transport-security'], undefined);
	});
});

describe('session cookie', () => {
	it('is HttpOnly, SameSite=Strict and scoped to the site', async () => {
		const ctx = await startServer();
		try {
			const response = await ctx.client().post('/api/setup', { setupCode: SETUP_CODE, ...ADMIN });
			const cookie = response.headers['set-cookie'][0];
			assert.match(cookie, /HttpOnly/);
			assert.match(cookie, /SameSite=Strict/);
			assert.match(cookie, /Path=\//);
			assert.doesNotMatch(cookie, /Secure/, 'plain HTTP must not set Secure, or the browser drops the cookie');
		} finally {
			await ctx.close();
		}
	});

	it('is Secure behind an HTTPS proxy, and HSTS is sent', async () => {
		const ctx = await startServer({ withAdmin: true, env: { TRUST_PROXY: 'true' } });
		try {
			const response = await ctx.client().post(
				'/api/auth/login',
				{ username: ADMIN.username, password: ADMIN.password },
				{ 'X-Forwarded-Proto': 'https' },
			);
			assert.match(response.headers['set-cookie'][0], /Secure/);
			assert.match(response.headers['strict-transport-security'], /max-age=/);
		} finally {
			await ctx.close();
		}
	});

	it('can be forced Secure with COOKIE_SECURE=true', async () => {
		const ctx = await startServer({ env: { COOKIE_SECURE: 'true' } });
		try {
			const response = await ctx.client().post('/api/setup', { setupCode: SETUP_CODE, ...ADMIN });
			assert.match(response.headers['set-cookie'][0], /Secure/);
		} finally {
			await ctx.close();
		}
	});
});

describe('credential storage', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('stores passwords only as salted scrypt hashes', async () => {
		await ctx.store.queue;
		const text = await readFile(join(ctx.config.dataDir, 'store.json'), 'utf8');
		assert.ok(!text.includes(ADMIN.password));
		assert.match(ctx.store.findUser('admin').passwordHash, /^scrypt\$16384\$8\$1\$/);
	});

	it('stores only a hash of the session token (a leaked file cannot be replayed)', async () => {
		await ctx.store.queue;
		const token = ctx.admin.cookie.split('=')[1];
		const text = await readFile(join(ctx.config.dataDir, 'store.json'), 'utf8');
		assert.ok(!text.includes(decodeURIComponent(token)));
	});

	it('keeps the data file private to the server user', { skip: isWindows && 'POSIX permissions only' }, async () => {
		await ctx.store.queue;
		const info = await stat(join(ctx.config.dataDir, 'store.json'));
		assert.equal(info.mode & 0o077, 0);
	});
});

describe('cross-site request forgery', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('refuses state changes from a foreign Origin', async () => {
		const response = await ctx.admin.put('/api/admin/settings', { landingPageEnabled: false }, { Origin: 'https://evil.example' });
		assert.equal(response.status, 403);
		assert.equal(ctx.store.settings.landingPageEnabled, true);
	});

	it('refuses an opaque "null" Origin', async () => {
		const response = await ctx.admin.put('/api/admin/settings', { landingPageEnabled: false }, { Origin: 'null' });
		assert.equal(response.status, 403);
	});

	it('refuses cross-site requests that omit Origin', async () => {
		const response = await ctx.admin.put(
			'/api/admin/settings',
			{ landingPageEnabled: false },
			{ Origin: undefined, 'Sec-Fetch-Site': 'cross-site' },
		);
		assert.equal(response.status, 403);
	});

	it('only accepts JSON bodies (no simple form posts)', async () => {
		const response = await ctx.admin.post('/api/auth/login', { username: 'admin', password: ADMIN.password }, { 'Content-Type': 'text/plain' });
		assert.equal(response.status, 415);
	});

	it('does not answer CORS preflights', async () => {
		const response = await rawRequest(ctx.base, '/api/auth/login', {
			method: 'OPTIONS',
			headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
		});
		assert.equal(response.status, 405);
		assert.equal(response.headers['access-control-allow-origin'], undefined);
	});
});

describe('brute-force protection', () => {
	it('locks an account after repeated failures, even for the right password', async () => {
		const ctx = await startServer({ withAdmin: true });
		try {
			for (let attempt = 0; attempt < 3; attempt++) {
				assert.equal((await ctx.client().post('/api/auth/login', { username: 'admin', password: `wrong-${attempt}` })).status, 401);
			}
			const blocked = await ctx.client().post('/api/auth/login', { username: 'admin', password: ADMIN.password });
			assert.equal(blocked.status, 429);
			assert.ok(Number(blocked.headers['retry-after']) > 0);
		} finally {
			await ctx.close();
		}
	});

	it('limits guesses per address across usernames (password spraying)', async () => {
		const ctx = await startServer({ withAdmin: true });
		try {
			for (let attempt = 0; attempt < 12; attempt++) {
				await ctx.client().post('/api/auth/login', { username: `user${attempt}`, password: 'guess-guess' });
			}
			const response = await ctx.client().post('/api/auth/login', { username: 'someone', password: 'guess-guess' });
			assert.equal(response.status, 429);
		} finally {
			await ctx.close();
		}
	});

	it('cannot be bypassed with parallel guesses', async () => {
		const ctx = await startServer({ withAdmin: true });
		try {
			const responses = await Promise.all(
				Array.from({ length: 10 }, (_, attempt) =>
					ctx.client().post('/api/auth/login', { username: 'admin', password: `parallel-${attempt}` }),
				),
			);
			const checked = responses.filter((response) => response.status === 401).length;
			assert.ok(checked <= 3, `${checked} parallel guesses reached the password check`);
			assert.ok(responses.some((response) => response.status === 429));
		} finally {
			await ctx.close();
		}
	});

	it('behind a proxy uses only the address the proxy appended, not client-sent entries', async () => {
		const ctx = await startServer({ withAdmin: true, env: { TRUST_PROXY: 'true' } });
		try {
			const spoofed = (attempt) => ({ 'X-Forwarded-For': `10.0.0.${attempt}, 203.0.113.7`, 'CF-Connecting-IP': `10.1.0.${attempt}` });
			for (let attempt = 0; attempt < 12; attempt++) {
				await ctx.client().post('/api/auth/login', { username: `user${attempt}`, password: 'guess-guess' }, spoofed(attempt));
			}
			const response = await ctx.client().post('/api/auth/login', { username: 'x-user', password: 'guess-guess' }, spoofed(99));
			assert.equal(response.status, 429);
		} finally {
			await ctx.close();
		}
	});

	it('ignores spoofed X-Forwarded-For unless TRUST_PROXY is on', async () => {
		const ctx = await startServer({ withAdmin: true });
		try {
			for (let attempt = 0; attempt < 12; attempt++) {
				await ctx.client().post(
					'/api/auth/login',
					{ username: `user${attempt}`, password: 'guess-guess' },
					{ 'X-Forwarded-For': `10.0.0.${attempt}` },
				);
			}
			const response = await ctx.client().post('/api/auth/login', { username: 'x-user', password: 'guess-guess' }, { 'X-Forwarded-For': '10.9.9.9' });
			assert.equal(response.status, 429);
		} finally {
			await ctx.close();
		}
	});

	it('throttles setup-code guessing', async () => {
		const ctx = await startServer();
		try {
			for (let attempt = 0; attempt < 12; attempt++) {
				const response = await ctx.client().post('/api/setup', { setupCode: `WRONG-${attempt}`, ...ADMIN });
				assert.equal(response.status, 403);
			}
			const response = await ctx.client().post('/api/setup', { setupCode: SETUP_CODE, ...ADMIN });
			assert.equal(response.status, 429);
		} finally {
			await ctx.close();
		}
	});
});

describe('authentication and authorization', () => {
	let ctx;
	let user;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
		await ctx.admin.post('/api/admin/users', { username: 'mallory', password: 'mallory-password', role: 'user' });
		user = await login(ctx, 'mallory', 'mallory-password');
	});
	after(() => ctx.close());

	it('requires a session for account and admin endpoints', async () => {
		for (const path of ['/api/auth/session', '/api/admin/users', '/api/admin/settings']) {
			assert.equal((await ctx.client().get(path)).status, 401, path);
		}
		assert.equal((await ctx.client().post('/api/account/tour', { completed: true })).status, 401);
	});

	it('keeps regular users out of administration (privilege escalation)', async () => {
		assert.equal((await user.get('/api/admin/users')).status, 403);
		assert.equal((await user.put('/api/admin/settings', { landingPageEnabled: false })).status, 403);
		assert.equal((await user.put('/api/admin/settings', { signInRequired: false })).status, 403);
		assert.equal(ctx.store.settings.signInRequired, true);
		assert.equal((await user.patch('/api/admin/users/mallory', { role: 'admin' })).status, 403);
		assert.equal((await user.post('/api/admin/users', { username: 'evil', password: 'password123', role: 'admin' })).status, 403);
		assert.equal(ctx.store.findUser('mallory').role, 'user');
	});

	it('rejects a forged session cookie and clears it', async () => {
		const forged = ctx.client();
		forged.cookie = 'avf_session=forged-token-value';
		const response = await forged.get('/api/auth/session');
		assert.equal(response.status, 401);
		assert.match(response.headers['set-cookie'][0], /Max-Age=0/);
	});

	it('does not reveal whether an account exists (user enumeration)', async () => {
		const known = await ctx.client().post('/api/auth/login', { username: 'mallory', password: 'not-the-password' });
		const unknown = await ctx.client().post('/api/auth/login', { username: 'nobody-here', password: 'not-the-password' });
		assert.equal(known.status, unknown.status);
		assert.equal(known.json.error, unknown.json.error);
	});

	it('rejects usernames with control characters (header and log injection)', async () => {
		const response = await ctx.admin.post('/api/admin/users', { username: 'evil\r\nSet-Cookie: x=1', password: 'password123' });
		assert.equal(response.status, 400);
	});

	it('never returns password hashes', async () => {
		const session = await user.get('/api/auth/session');
		assert.ok(!session.text.includes('passwordHash'));
	});

	it('uses fixed, relative redirects only (no open redirect)', async () => {
		const response = await ctx.client().navigate('/app/?next=https://evil.example');
		assert.equal(response.status, 302);
		assert.equal(response.headers.location, '../login/');
	});
});

describe('request hardening', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('rejects oversized bodies', async () => {
		const response = await ctx.client().post('/api/auth/login', { username: 'admin', password: 'x'.repeat(20000) });
		assert.equal(response.status, 413);
	});

	it('rejects malformed JSON', async () => {
		const response = await rawRequest(ctx.base, '/api/auth/login', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Origin: ctx.base },
			body: '{"username":',
		});
		assert.equal(response.status, 400);
	});

	it('answers unknown API routes and methods with JSON errors', async () => {
		const missing = await ctx.client().get('/api/does-not-exist');
		assert.equal(missing.status, 404);
		assert.equal(missing.json.error, 'Not found.');
		const wrongMethod = await ctx.client().delete('/api/config');
		assert.equal(wrongMethod.status, 405);
		assert.equal(wrongMethod.headers.allow, 'GET');
	});

	it('blocks path traversal out of the web root', async () => {
		for (const path of ['/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/%2e%2e%5csecret.txt']) {
			const response = await rawRequest(ctx.base, path);
			assert.equal(response.status, 404, path);
			assert.ok(!response.text.includes('outside the web root'), path);
		}
	});

	it('never serves dotfiles', async () => {
		const response = await rawRequest(ctx.base, '/.env');
		assert.equal(response.status, 404);
		assert.ok(!response.text.includes('SECRET'));
	});

	it('rejects malformed URLs without crashing', async () => {
		const response = await rawRequest(ctx.base, '/%E0%A4%A');
		assert.ok([400, 404].includes(response.status));
		assert.equal((await ctx.client().get('/api/health')).status, 200);
	});

	it('only allows GET and HEAD on static files', async () => {
		const response = await rawRequest(ctx.base, '/index.html', { method: 'POST' });
		assert.equal(response.status, 405);
	});
});
