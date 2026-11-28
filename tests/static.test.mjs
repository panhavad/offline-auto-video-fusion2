/** Static file serving: cache rules that make deployments show up immediately, compression, ETags. */
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { cacheControlFor } from '../server/static.mjs';
import { rawRequest, startServer } from './helpers.mjs';

describe('cache rules', () => {
	it('caches content-hashed assets forever and revalidates everything else', () => {
		assert.equal(cacheControlFor('/assets/app-abc123.js'), 'public, max-age=31536000, immutable');
		assert.equal(cacheControlFor('/sw.js'), 'no-cache, no-store, must-revalidate');
		assert.equal(cacheControlFor('/'), 'no-cache');
		assert.equal(cacheControlFor('/app/index.html'), 'no-cache');
		assert.equal(cacheControlFor('/manifest.webmanifest'), 'no-cache');
		assert.equal(cacheControlFor('/version.json'), 'no-cache');
	});
});

describe('static file server', () => {
	let ctx;
	before(async () => {
		ctx = await startServer();
	});
	after(() => ctx.close());

	it('serves pages with the right type and an ETag', async () => {
		const response = await rawRequest(ctx.base, '/login/');
		assert.equal(response.status, 200);
		assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
		assert.equal(response.headers['cache-control'], 'no-cache');
		assert.ok(response.headers.etag);
	});

	it('answers a matching If-None-Match with 304', async () => {
		const first = await rawRequest(ctx.base, '/manifest.webmanifest');
		assert.equal(first.headers['content-type'], 'application/manifest+json; charset=utf-8');
		const second = await rawRequest(ctx.base, '/manifest.webmanifest', { headers: { 'If-None-Match': first.headers.etag } });
		assert.equal(second.status, 304);
		assert.equal(second.body.length, 0);
	});

	it('serves the service worker uncached with root scope allowed', async () => {
		const response = await rawRequest(ctx.base, '/sw.js');
		assert.equal(response.headers['cache-control'], 'no-cache, no-store, must-revalidate');
		assert.equal(response.headers['service-worker-allowed'], '/');
	});

	it('gzips text assets for clients that accept it', async () => {
		const response = await rawRequest(ctx.base, '/assets/app-abc123.js', { headers: { 'Accept-Encoding': 'gzip' } });
		assert.equal(response.headers['content-encoding'], 'gzip');
		assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
		assert.match(gunzipSync(response.body).toString('utf8'), /^console\.log/);
		const plain = await rawRequest(ctx.base, '/assets/app-abc123.js');
		assert.equal(plain.headers['content-encoding'], undefined);
	});

	it('supports HEAD without a body', async () => {
		const response = await rawRequest(ctx.base, '/index.html', { method: 'HEAD' });
		assert.equal(response.status, 200);
		assert.equal(response.body.length, 0);
	});

	it('redirects directories to their trailing-slash URL', async () => {
		const response = await rawRequest(ctx.base, '/login');
		assert.equal(response.status, 301);
		assert.equal(response.headers.location, 'login/');
	});

	it('returns a 404 page for missing files', async () => {
		const response = await rawRequest(ctx.base, '/missing.js');
		assert.equal(response.status, 404);
		assert.equal(response.headers['cache-control'], 'no-store');
	});
});
