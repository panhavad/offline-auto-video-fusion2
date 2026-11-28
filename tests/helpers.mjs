/** Boots the real request handler on a random port with a throw-away data directory and dist/. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { createStaticHandler } from '../server/static.mjs';
import { Store } from '../server/store.mjs';

export const SETUP_CODE = 'TEST-CODE-0001';
export const ADMIN = { username: 'admin', password: 'correct horse battery' };

const writeFixtureDist = async (root) => {
	const dist = join(root, 'dist');
	await mkdir(join(dist, 'assets'), { recursive: true });
	await mkdir(join(dist, 'app'), { recursive: true });
	await mkdir(join(dist, 'login'), { recursive: true });
	await writeFile(join(dist, 'index.html'), '<!doctype html><title>landing</title>');
	await writeFile(join(dist, 'app', 'index.html'), '<!doctype html><title>app</title>');
	await writeFile(join(dist, 'login', 'index.html'), '<!doctype html><title>login</title>');
	await writeFile(join(dist, 'assets', 'app-abc123.js'), `console.log(${JSON.stringify('x'.repeat(4096))});`);
	await writeFile(join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {});');
	await writeFile(join(dist, 'manifest.webmanifest'), '{"name":"test"}');
	await writeFile(join(dist, '.env'), 'SECRET=dist-dotfile');
	await writeFile(join(root, 'secret.txt'), 'outside the web root');
	return dist;
};

/**
 * @param {{ env?: Record<string, string>, now?: () => number, withAdmin?: boolean }} [options]
 */
export const startServer = async ({ env = {}, now, withAdmin = false } = {}) => {
	const root = await mkdtemp(join(tmpdir(), 'avf-test-'));
	const distDir = await writeFixtureDist(root);
	const config = loadConfig({
		DATA_DIR: join(root, 'data'),
		DIST_DIR: distDir,
		SETUP_CODE,
		LOGIN_MAX_ATTEMPTS: '3',
		...env,
	});
	const store = await Store.open(config.dataDir);
	const logs = [];
	const logger = {
		info: (message) => logs.push(String(message)),
		warn: (message) => logs.push(String(message)),
		error: (message) => logs.push(String(message)),
	};
	const app = await createApp({ store, config, getVersion: () => '9.9.9+test', logger, ...(now ? { now } : {}) });
	const serveStatic = createStaticHandler({ distDir, trustProxy: config.trustProxy });
	const server = http.createServer((req, res) => {
		void app.handle(req, res, () => void serveStatic(req, res));
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${server.address().port}`;

	const context = {
		base,
		root,
		store,
		app,
		logs,
		config,
		client: () => createClient(base),
		close: async () => {
			await new Promise((resolve) => server.close(resolve));
			await store.queue.catch(() => {});
			await rm(root, { recursive: true, force: true });
		},
	};

	if (withAdmin) {
		const admin = context.client();
		const response = await admin.post('/api/setup', { setupCode: SETUP_CODE, ...ADMIN });
		if (response.status !== 201) throw new Error(`setup failed: ${response.status} ${response.text}`);
		context.admin = admin;
	}
	return context;
};

/** Plain node:http request, so tests control every header (fetch() adds its own Sec-Fetch-*). */
export const rawRequest = (base, path, { method = 'GET', headers = {}, body } = {}) =>
	new Promise((resolve, reject) => {
		const url = new URL(base);
		const request = http.request({ host: url.hostname, port: url.port, path, method, headers }, (response) => {
			const chunks = [];
			response.on('data', (chunk) => chunks.push(chunk));
			response.on('end', () => {
				const buffer = Buffer.concat(chunks);
				const text = buffer.toString('utf8');
				let json = null;
				try {
					json = JSON.parse(text);
				} catch {
					json = null;
				}
				resolve({ status: response.statusCode, headers: response.headers, body: buffer, text, json });
			});
		});
		request.on('error', reject);
		if (body !== undefined) request.write(body);
		request.end();
	});

/** A browser-like client: keeps the session cookie and sends same-origin JSON requests. */
export const createClient = (base) => {
	let cookie = '';
	const send = async (method, path, body, headers = {}) => {
		const finalHeaders = { Origin: base, ...headers };
		for (const key of Object.keys(finalHeaders)) if (finalHeaders[key] === undefined) delete finalHeaders[key];
		if (cookie) finalHeaders.Cookie = cookie;
		let payload;
		if (body !== undefined) {
			payload = JSON.stringify(body);
			finalHeaders['Content-Type'] ??= 'application/json';
			finalHeaders['Content-Length'] = Buffer.byteLength(payload);
		}
		const response = await rawRequest(base, path, { method, headers: finalHeaders, body: payload });
		for (const line of response.headers['set-cookie'] ?? []) {
			const [pair] = line.split(';');
			const [name, value] = pair.split('=');
			if (name === 'avf_session') cookie = value ? `avf_session=${value}` : '';
		}
		return response;
	};
	return {
		get: (path, headers) => send('GET', path, undefined, headers),
		post: (path, body = {}, headers) => send('POST', path, body, headers),
		put: (path, body = {}, headers) => send('PUT', path, body, headers),
		patch: (path, body = {}, headers) => send('PATCH', path, body, headers),
		delete: (path, headers) => send('DELETE', path, undefined, headers),
		navigate: (path) => send('GET', path, undefined, { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }),
		get cookie() {
			return cookie;
		},
		set cookie(value) {
			cookie = value;
		},
	};
};

export const login = async (context, username, password) => {
	const client = context.client();
	const response = await client.post('/api/auth/login', { username, password });
	if (response.status !== 200) throw new Error(`login failed: ${response.status} ${response.text}`);
	return client;
};
