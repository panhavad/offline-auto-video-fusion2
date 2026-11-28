/**
 * Production entry point: serves dist/ and the auth API on one port (80 by default).
 *
 *   npm run build && npm start
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { loadConfig } from './config.mjs';
import { createStaticHandler } from './static.mjs';
import { Store } from './store.mjs';

const config = loadConfig();

const readVersion = () => {
	try {
		const parsed = JSON.parse(readFileSync(join(config.distDir, 'version.json'), 'utf8'));
		return typeof parsed.version === 'string' ? parsed.version : 'unknown';
	} catch {
		return 'unknown';
	}
};

const store = await Store.open(config.dataDir);
// Read once per process: a new deployment always comes with a restart.
const version = readVersion();
const app = await createApp({ store, config, getVersion: () => version });
const serveStatic = createStaticHandler({ distDir: config.distDir, trustProxy: config.trustProxy });

const server = createServer((req, res) => {
	void app.handle(req, res, () => {
		serveStatic(req, res).catch((error) => {
			console.error('[server] Static file error:', error);
			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});
});
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;

server.listen(config.port, config.host, () => {
	console.info(`[server] Auto Video Fusion ${version} listening on http://${config.host}:${config.port} (data: ${config.dataDir})`);
});

const shutdown = (signal) => {
	console.info(`[server] ${signal} received, shutting down.`);
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0), 5_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
