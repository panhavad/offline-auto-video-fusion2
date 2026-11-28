/**
 * Static file server for dist/. Cache rules:
 *  - /assets/* is content-hashed by Vite, so it is cached for a year as immutable;
 *  - sw.js is never cached, so a new deployment's worker is always seen;
 *  - everything else (HTML, manifest, icons, version.json) must be revalidated on every use via
 *    ETag, so a server update is picked up on the very next request.
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { baseSecurityHeaders, CONTENT_SECURITY_POLICY, isSecureRequest } from './http-utils.mjs';

const MIME_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.wasm': 'application/wasm',
	'.xml': 'application/xml; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.woff2': 'font/woff2',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.xml', '.txt', '.wasm']);
const MIN_COMPRESS_BYTES = 1024;
const MAX_COMPRESS_BYTES = 32 * 1024 * 1024;

const NOT_FOUND_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not found</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><h1>Page not found</h1><p><a href="/">Go to the start page</a></p></body></html>`;

export const cacheControlFor = (pathname) => {
	if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
	if (pathname === '/sw.js') return 'no-cache, no-store, must-revalidate';
	return 'no-cache';
};

export const createStaticHandler = ({ distDir, trustProxy = false }) => {
	const root = resolve(distDir);
	/** Gzipped bodies keyed by path + mtime, so each file is compressed once per deployment. */
	const gzipCache = new Map();

	const send = (req, res, status, headers, body) => {
		res.writeHead(status, headers);
		if (req.method === 'HEAD') res.end();
		else res.end(body);
	};

	return async (req, res) => {
		const secure = isSecureRequest(req, trustProxy);
		const security = baseSecurityHeaders(secure);
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			send(req, res, 405, { ...security, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed');
			return;
		}

		let pathname;
		try {
			pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
		} catch {
			send(req, res, 400, { ...security, 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad request');
			return;
		}

		const notFound = () =>
			send(
				req,
				res,
				404,
				{
					...security,
					'Content-Type': 'text/html; charset=utf-8',
					'Content-Security-Policy': CONTENT_SECURITY_POLICY,
					'Cache-Control': 'no-store',
				},
				NOT_FOUND_PAGE,
			);

		// Hidden files and traversal attempts never reach the file system.
		if (pathname.includes('\0') || pathname.split('/').some((segment) => segment.startsWith('.'))) {
			notFound();
			return;
		}

		let file = resolve(root, `.${pathname}`);
		if (file !== root && !file.startsWith(root + sep)) {
			notFound();
			return;
		}

		let info;
		try {
			info = await stat(file);
			if (info.isDirectory()) {
				if (!pathname.endsWith('/')) {
					const name = pathname.split('/').pop();
					res.writeHead(301, { ...security, Location: `${encodeURIComponent(name)}/`, 'Cache-Control': 'no-store' });
					res.end();
					return;
				}
				file = join(file, 'index.html');
				info = await stat(file);
			}
		} catch {
			notFound();
			return;
		}
		if (!info.isFile()) {
			notFound();
			return;
		}

		const extension = extname(file).toLowerCase();
		const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
		const headers = {
			...security,
			'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
			'Cache-Control': cacheControlFor(pathname),
			ETag: etag,
			'Last-Modified': info.mtime.toUTCString(),
			Vary: 'Accept-Encoding',
		};
		if (extension === '.html') headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
		if (pathname === '/sw.js') headers['Service-Worker-Allowed'] = '/';

		if (req.headers['if-none-match'] === etag) {
			res.writeHead(304, headers);
			res.end();
			return;
		}

		const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
		if (acceptsGzip && COMPRESSIBLE.has(extension) && info.size >= MIN_COMPRESS_BYTES && info.size <= MAX_COMPRESS_BYTES) {
			const key = `${file}:${info.mtimeMs}`;
			let body = gzipCache.get(key);
			if (!body) {
				body = gzipSync(await readFile(file), { level: 6 });
				gzipCache.set(key, body);
			}
			send(req, res, 200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': body.length }, body);
			return;
		}

		res.writeHead(200, { ...headers, 'Content-Length': info.size });
		if (req.method === 'HEAD') {
			res.end();
			return;
		}
		createReadStream(file)
			.on('error', () => res.destroy())
			.pipe(res);
	};
};
