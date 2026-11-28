/** Functional tests of the auth API, the admin features and the page gate. */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Store } from '../server/store.mjs';
import { ADMIN, login, SETUP_CODE, startServer } from './helpers.mjs';

describe('first start and setup', () => {
	let ctx;
	before(async () => {
		ctx = await startServer();
	});
	after(() => ctx.close());

	it('reports that setup is required and the landing page is on by default', async () => {
		const response = await ctx.client().get('/api/config');
		assert.equal(response.status, 200);
		assert.deepEqual(response.json, {
			version: '9.9.9+test',
			landingPageEnabled: true,
			signInRequired: true,
			setupRequired: true,
		});
	});

	it('prints the one-time setup code to the log', () => {
		assert.ok(ctx.logs.some((line) => line.includes(SETUP_CODE)));
	});

	it('creates the administrator with the setup code and signs them in', async () => {
		const client = ctx.client();
		const response = await client.post('/api/setup', { setupCode: SETUP_CODE.toLowerCase(), ...ADMIN });
		assert.equal(response.status, 201);
		assert.equal(response.json.user.username, 'admin');
		assert.equal(response.json.user.role, 'admin');
		assert.equal(response.json.user.tourCompleted, false);
		const session = await client.get('/api/auth/session');
		assert.equal(session.status, 200);
		assert.equal(session.json.user.username, 'admin');
	});

	it('refuses a second setup once an account exists', async () => {
		const response = await ctx.client().post('/api/setup', { setupCode: SETUP_CODE, username: 'other', password: 'password123' });
		assert.equal(response.status, 409);
		assert.equal((await ctx.client().get('/api/config')).json.setupRequired, false);
	});
});

describe('bootstrap administrator from the environment', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ env: { ADMIN_USERNAME: 'Owner', ADMIN_PASSWORD: 'from-the-env-123' } });
	});
	after(() => ctx.close());

	it('creates the account at startup, so no setup is needed', async () => {
		assert.equal((await ctx.client().get('/api/config')).json.setupRequired, false);
		const client = await login(ctx, 'owner', 'from-the-env-123');
		assert.equal((await client.get('/api/auth/session')).json.user.role, 'admin');
	});
});

describe('sign-in, session and sign-out', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('signs in case-insensitively and returns the public user only', async () => {
		const client = ctx.client();
		const response = await client.post('/api/auth/login', { username: ' ADMIN ', password: ADMIN.password });
		assert.equal(response.status, 200);
		assert.deepEqual(Object.keys(response.json.user).sort(), ['createdAt', 'lastLoginAt', 'role', 'tourCompleted', 'username']);
		assert.ok(client.cookie.startsWith('avf_session='));
	});

	it('rejects a wrong password with a generic message', async () => {
		const response = await ctx.client().post('/api/auth/login', { username: 'admin', password: 'wrong-password' });
		assert.equal(response.status, 401);
		assert.equal(response.json.error, 'Invalid username or password.');
	});

	it('ends the session on sign-out', async () => {
		const client = await login(ctx, ADMIN.username, ADMIN.password);
		assert.equal((await client.get('/api/auth/session')).status, 200);
		const cookie = client.cookie;
		const response = await client.post('/api/auth/logout');
		assert.equal(response.status, 200);
		assert.match(response.headers['set-cookie'][0], /Max-Age=0/);
		client.cookie = cookie;
		assert.equal((await client.get('/api/auth/session')).status, 401);
	});

	it('reports the deployed version without caching', async () => {
		const response = await ctx.client().get('/api/version');
		assert.equal(response.json.version, '9.9.9+test');
		assert.equal(response.headers['cache-control'], 'no-store');
		assert.equal((await ctx.client().get('/api/health')).json.status, 'ok');
	});
});

describe('onboarding tour flag', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('starts unseen for a new user and is stored once completed', async () => {
		await ctx.admin.post('/api/admin/users', { username: 'newbie', password: 'password123', role: 'user' });
		const client = await login(ctx, 'newbie', 'password123');
		assert.equal((await client.get('/api/auth/session')).json.user.tourCompleted, false);
		const response = await client.post('/api/account/tour', { completed: true });
		assert.equal(response.json.user.tourCompleted, true);
		assert.equal((await client.get('/api/auth/session')).json.user.tourCompleted, true);
		assert.ok(ctx.store.findUser('newbie').tourCompletedAt);
	});

	it('can be reset so the tour shows again', async () => {
		const client = await login(ctx, 'newbie', 'password123');
		const response = await client.post('/api/account/tour', { completed: false });
		assert.equal(response.json.user.tourCompleted, false);
	});
});

describe('landing page switch and page gate', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('serves the landing page at the root while it is enabled', async () => {
		const response = await ctx.client().navigate('/');
		assert.equal(response.status, 200);
		assert.match(response.text, /landing/);
	});

	it('lets an administrator disable it, sending visitors to sign-in or the app', async () => {
		const update = await ctx.admin.put('/api/admin/settings', { landingPageEnabled: false });
		assert.equal(update.status, 200);
		assert.equal(update.json.settings.landingPageEnabled, false);
		assert.equal((await ctx.client().get('/api/config')).json.landingPageEnabled, false);

		const anonymous = await ctx.client().navigate('/');
		assert.equal(anonymous.status, 302);
		assert.equal(anonymous.headers.location, 'login/');

		const signedIn = await ctx.admin.navigate('/');
		assert.equal(signedIn.status, 302);
		assert.equal(signedIn.headers.location, 'app/');
	});

	it('can turn it back on', async () => {
		await ctx.admin.put('/api/admin/settings', { landingPageEnabled: true });
		assert.equal((await ctx.client().navigate('/')).status, 200);
	});

	it('validates the setting', async () => {
		const response = await ctx.admin.put('/api/admin/settings', { landingPageEnabled: 'yes' });
		assert.equal(response.status, 400);
	});

	it('sends signed-out visitors of the app to sign-in', async () => {
		const response = await ctx.client().navigate('/app/');
		assert.equal(response.status, 302);
		assert.equal(response.headers.location, '../login/');
		assert.equal((await ctx.client().navigate('/app/index.html')).status, 302);
	});

	it('normalizes /app and /login to their directory URLs', async () => {
		const response = await ctx.client().navigate('/app');
		assert.equal(response.status, 301);
		assert.equal(response.headers.location, 'app/');
	});

	it('opens the app for signed-in users and skips the sign-in page', async () => {
		const app = await ctx.admin.navigate('/app/');
		assert.equal(app.status, 200);
		assert.match(app.text, /app/);
		const signIn = await ctx.admin.navigate('/login/');
		assert.equal(signIn.status, 302);
		assert.equal(signIn.headers.location, '../app/');
	});

	it('does not gate non-navigation requests (service worker precache)', async () => {
		const response = await ctx.client().get('/app/index.html', { 'Sec-Fetch-Mode': 'cors' });
		assert.equal(response.status, 200);
	});
});

describe('free-to-use mode (sign-in not required)', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('requires sign-in by default', async () => {
		assert.equal((await ctx.client().get('/api/config')).json.signInRequired, true);
		assert.equal((await ctx.client().navigate('/app/')).status, 302);
	});

	it('lets an administrator open the app to everyone', async () => {
		const update = await ctx.admin.put('/api/admin/settings', { signInRequired: false });
		assert.equal(update.status, 200);
		assert.deepEqual(update.json.settings, { landingPageEnabled: true, signInRequired: false });
		assert.equal((await ctx.client().get('/api/config')).json.signInRequired, false);
		const app = await ctx.client().navigate('/app/');
		assert.equal(app.status, 200);
		assert.match(app.text, /app/);
	});

	it('sends guests from the root to the app when the landing page is off too', async () => {
		await ctx.admin.put('/api/admin/settings', { landingPageEnabled: false });
		const response = await ctx.client().navigate('/');
		assert.equal(response.status, 302);
		assert.equal(response.headers.location, 'app/');
		await ctx.admin.put('/api/admin/settings', { landingPageEnabled: true });
	});

	it('keeps accounts, sign-in and administration protected', async () => {
		const guest = ctx.client();
		assert.equal((await guest.get('/api/auth/session')).status, 401);
		assert.equal((await guest.get('/api/admin/users')).status, 401);
		assert.equal((await guest.put('/api/admin/settings', { signInRequired: true })).status, 401);
		assert.equal((await guest.navigate('/login/')).status, 200);
		await login(ctx, ADMIN.username, ADMIN.password);
	});

	it('can require sign-in again', async () => {
		await ctx.admin.put('/api/admin/settings', { signInRequired: true });
		assert.equal((await ctx.client().navigate('/app/')).status, 302);
	});

	it('validates the value', async () => {
		assert.equal((await ctx.admin.put('/api/admin/settings', { signInRequired: 'no' })).status, 400);
		assert.equal((await ctx.admin.put('/api/admin/settings', {})).status, 400);
	});
});

describe('user administration', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('creates users and lists them without secrets', async () => {
		const created = await ctx.admin.post('/api/admin/users', { username: 'Alice', password: 'alice-password', role: 'user' });
		assert.equal(created.status, 201);
		assert.equal(created.json.user.username, 'alice');
		const list = await ctx.admin.get('/api/admin/users');
		assert.deepEqual(
			list.json.users.map((user) => user.username),
			['admin', 'alice'],
		);
		assert.ok(!list.text.includes('passwordHash'));
		assert.ok(!list.text.includes('scrypt'));
	});

	it('creates an account only once when the form is submitted twice at the same time', async () => {
		const responses = await Promise.all([
			ctx.admin.post('/api/admin/users', { username: 'twice', password: 'password123' }),
			ctx.admin.post('/api/admin/users', { username: 'twice', password: 'password123' }),
		]);
		assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
		assert.equal(ctx.store.users.filter((user) => user.username === 'twice').length, 1);
		await ctx.admin.delete('/api/admin/users/twice');
	});

	it('rejects duplicates and invalid input', async () => {
		assert.equal((await ctx.admin.post('/api/admin/users', { username: 'alice', password: 'password123' })).status, 409);
		assert.equal((await ctx.admin.post('/api/admin/users', { username: 'a', password: 'password123' })).status, 400);
		assert.equal((await ctx.admin.post('/api/admin/users', { username: 'bad name', password: 'password123' })).status, 400);
		assert.equal((await ctx.admin.post('/api/admin/users', { username: 'bob', password: 'short' })).status, 400);
	});

	it('promotes and demotes users', async () => {
		const promoted = await ctx.admin.patch('/api/admin/users/alice', { role: 'admin' });
		assert.equal(promoted.json.user.role, 'admin');
		const demoted = await ctx.admin.patch('/api/admin/users/alice', { role: 'user' });
		assert.equal(demoted.json.user.role, 'user');
		assert.equal((await ctx.admin.patch('/api/admin/users/alice', { role: 'root' })).status, 400);
	});

	it('protects the last administrator', async () => {
		const demote = await ctx.admin.patch('/api/admin/users/admin', { role: 'user' });
		assert.equal(demote.status, 409);
		const remove = await ctx.admin.delete('/api/admin/users/admin');
		assert.equal(remove.status, 409);
	});

	it('resets a password and signs that user out everywhere', async () => {
		const alice = await login(ctx, 'alice', 'alice-password');
		const reset = await ctx.admin.patch('/api/admin/users/alice', { password: 'brand-new-password' });
		assert.equal(reset.status, 200);
		assert.equal((await alice.get('/api/auth/session')).status, 401);
		await login(ctx, 'alice', 'brand-new-password');
	});

	it('deletes users and their sessions', async () => {
		const alice = await login(ctx, 'alice', 'brand-new-password');
		assert.equal((await ctx.admin.delete('/api/admin/users/alice')).status, 200);
		assert.equal((await alice.get('/api/auth/session')).status, 401);
		assert.equal((await ctx.admin.delete('/api/admin/users/alice')).status, 404);
	});
});

describe('changing your own password', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('requires the current password', async () => {
		const response = await ctx.admin.post('/api/account/password', { currentPassword: 'nope', newPassword: 'another-password' });
		assert.equal(response.status, 403);
	});

	it('keeps the current session and ends the others', async () => {
		const other = await login(ctx, ADMIN.username, ADMIN.password);
		const response = await ctx.admin.post('/api/account/password', {
			currentPassword: ADMIN.password,
			newPassword: 'another-password',
		});
		assert.equal(response.status, 200);
		assert.equal((await ctx.admin.get('/api/auth/session')).status, 200);
		assert.equal((await other.get('/api/auth/session')).status, 401);
		await login(ctx, ADMIN.username, 'another-password');
	});
});

describe('data file compatibility', () => {
	let ctx;
	before(async () => {
		ctx = await startServer({ withAdmin: true });
	});
	after(() => ctx.close());

	it('keeps accounts across restarts', async () => {
		await ctx.store.queue;
		const reopened = await Store.open(ctx.config.dataDir);
		assert.ok(reopened.findUser('admin'));
		assert.equal(reopened.settings.landingPageEnabled, true);
	});

	it('loads an older data file that has no settings or tour fields', async () => {
		const file = join(ctx.config.dataDir, 'store.json');
		const current = JSON.parse(await readFile(file, 'utf8'));
		const legacy = {
			users: current.users.map(({ username, passwordHash, role }) => ({ username, passwordHash, role })),
		};
		await writeFile(file, JSON.stringify(legacy));
		const reopened = await Store.open(ctx.config.dataDir);
		assert.equal(reopened.settings.landingPageEnabled, true);
		assert.equal(reopened.settings.signInRequired, true, 'existing installations keep requiring sign-in');
		assert.equal(reopened.findUser('admin').tourCompletedAt, null);
		assert.deepEqual(reopened.state.sessions, []);
	});

	it('refuses to start over a corrupted data file instead of wiping it', async () => {
		const file = join(ctx.config.dataDir, 'store.json');
		await writeFile(file, '{ not json');
		await assert.rejects(Store.open(ctx.config.dataDir), /not valid JSON/);
	});
});

describe('session lifetime', () => {
	let ctx;
	let clock = Date.now();
	before(async () => {
		ctx = await startServer({ withAdmin: true, env: { SESSION_TTL_HOURS: '1' }, now: () => clock });
	});
	after(() => ctx.close());

	it('expires sessions and clears the stale cookie', async () => {
		const client = await login(ctx, ADMIN.username, ADMIN.password);
		clock += 2 * 60 * 60 * 1000;
		const response = await client.get('/api/auth/session');
		assert.equal(response.status, 401);
		assert.match(response.headers['set-cookie'][0], /avf_session=;.*Max-Age=0/);
	});
});
