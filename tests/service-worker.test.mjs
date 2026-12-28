/**
 * Runs the generated service worker against a fake cache and server: an update must end with a
 * complete offline copy, and a copy with gaps must repair itself without the user's help.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ORIGIN = 'https://fusion.test/';
const href = (request) => new URL(typeof request === 'string' ? request : request.url, ORIGIN).href;

const temporary = [];
const buildWorker = async (files) => {
	const dist = await mkdtemp(join(tmpdir(), 'avf-sw-'));
	temporary.push(dist);
	for (const folder of ['app', 'login', 'assets']) await mkdir(join(dist, folder));
	for (const [name, content] of Object.entries(files)) await writeFile(join(dist, name), content);
	execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/build-sw.mjs', import.meta.url)), dist]);
	return readFile(join(dist, 'sw.js'), 'utf8');
};
after(() => Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true }))));

const createBrowser = () => {
	const stores = new Map();
	const requested = [];
	const server = { answer: () => 200 };
	const caches = {
		keys: async () => [...stores.keys()],
		delete: async (name) => stores.delete(name),
		open: async (name) => {
			if (!stores.has(name)) stores.set(name, new Map());
			const entries = stores.get(name);
			return {
				keys: async () => [...entries.keys()].map((url) => ({ url })),
				match: async (request) => entries.get(href(request)),
				put: async (request, response) => void entries.set(href(request), response),
			};
		},
		match: async (request) => [...stores.values()].map((entries) => entries.get(href(request))).find(Boolean),
	};

	const start = (source) => {
		const listeners = {};
		const messages = [];
		const self = {
			location: new URL('sw.js', ORIGIN),
			registration: { scope: ORIGIN, installing: null, waiting: null },
			serviceWorker: { state: 'activated' },
			clients: { matchAll: async () => [{ postMessage: (message) => messages.push(message) }], claim: async () => {} },
			skipWaiting: async () => {},
			addEventListener: (type, listener) => (listeners[type] = listener),
		};
		vm.runInNewContext(source, {
			self,
			caches,
			URL,
			Request: class {
				constructor(url) {
					this.url = href(url);
				}
			},
			fetch: async (request) => {
				requested.push(href(request).slice(ORIGIN.length));
				const status = server.answer(href(request).slice(ORIGIN.length));
				return { ok: status === 200, status, type: 'basic' };
			},
			setTimeout: (callback) => setImmediate(callback),
		});
		const dispatch = async (type, event = {}) => {
			let work;
			listeners[type]({ ...event, waitUntil: (promise) => (work = promise) });
			await work;
		};
		return {
			self,
			messages,
			install: async () => {
				await dispatch('install');
				await dispatch('activate');
			},
			ask: async () => {
				let reply;
				await dispatch('message', { data: { type: 'precache-status' }, ports: [{ postMessage: (data) => (reply = data) }] });
				return reply;
			},
		};
	};
	return { stores, requested, server, start };
};

const PAGES = { 'index.html': 'a', 'app/index.html': 'b', 'login/index.html': 'c' };

describe('offline copy', async () => {
	const first = await buildWorker({ ...PAGES, 'assets/app-1.js': '1', 'assets/big-1.js': 'big' });
	const second = await buildWorker({ ...PAGES, 'assets/app-2.js': '2', 'assets/big-1.js': 'big' });
	let browser;
	beforeEach(() => {
		browser = createBrowser();
	});

	it('is complete after an update, without fetching unchanged build output again', async () => {
		await browser.start(first).install();
		browser.requested.length = 0;
		const worker = browser.start(second);
		await worker.install();
		assert.equal(worker.messages.at(-1).state, 'ready');
		assert.ok(browser.requested.includes('assets/app-2.js'));
		assert.ok(!browser.requested.includes('assets/big-1.js'));
		assert.equal(browser.stores.size, 1);
	});

	it('is reported as ready by a worker that was stopped and started again', async () => {
		await browser.start(first).install();
		browser.requested.length = 0;
		assert.equal((await browser.start(first).ask()).state, 'ready');
		assert.equal(browser.requested.length, 0);
	});

	it('survives a server that is briefly away while it restarts', async () => {
		let failures = 0;
		browser.server.answer = (path) => (path === 'assets/app-1.js' && failures++ < 2 ? 502 : 200);
		const worker = browser.start(first);
		await worker.install();
		assert.equal(worker.messages.at(-1).state, 'ready');
	});

	it('repairs a file that could not be fetched during the update as soon as a page asks', async () => {
		browser.server.answer = (path) => (path === 'assets/app-1.js' ? 502 : 200);
		const worker = browser.start(first);
		await worker.install();
		assert.deepEqual([...worker.messages.at(-1).failed], ['./assets/app-1.js']);

		browser.server.answer = () => 200;
		browser.requested.length = 0;
		assert.equal((await worker.ask()).state, 'caching');
		assert.equal(worker.messages.at(-1).state, 'ready');
		assert.deepEqual(browser.requested, ['assets/app-1.js']);
	});

	it('is not touched by an outgoing version, whose leftovers are removed', async () => {
		const old = browser.start(first);
		await old.install();
		const current = browser.start(second);
		await current.install();
		old.self.serviceWorker.state = 'redundant';
		browser.requested.length = 0;
		await old.ask();
		assert.equal(browser.requested.length, 0);

		browser.stores.set('auto-video-fusion-leftover', new Map());
		assert.equal((await current.ask()).state, 'ready');
		assert.equal(browser.stores.size, 1);
	});
});
