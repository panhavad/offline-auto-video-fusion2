/**
 * Mounts the real server request handler (server/app.mjs) into `vite` and `vite preview`, so the
 * auth API, the landing-page switch and the page gate behave in development exactly as they do in
 * production. Data lives in DATA_DIR (default ./data, git-ignored).
 */
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { Store } from '../server/store.mjs';
import { appVersion } from './version-tracker.mjs';

const mount = async (server, env) => {
	const config = loadConfig({ ...process.env, ...env });
	const store = await Store.open(config.dataDir);
	const logger = {
		info: (message) => server.config.logger.info(message),
		warn: (message) => server.config.logger.warn(message),
		error: (message, error) => server.config.logger.error(`${message} ${error?.stack ?? error ?? ''}`),
	};
	const app = await createApp({ store, config, getVersion: appVersion, logger });
	server.middlewares.use((req, res, next) => {
		app.handle(req, res, next).catch(next);
	});
};

export const createDevApiPlugin = (env = {}) => ({
	name: 'app-dev-api',
	async configureServer(server) {
		await mount(server, env);
	},
	async configurePreviewServer(server) {
		await mount(server, env);
	},
});
