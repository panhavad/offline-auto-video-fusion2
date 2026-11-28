/**
 * Tiny JSON document store for users, sessions and application settings.
 *
 * The whole state lives in one file that is rewritten atomically (temp file + rename) through a
 * serialized write queue, so a crash mid-write never leaves a half-written file behind. Older files
 * are upgraded in `migrate`, which only ever adds missing fields: data written by an older version
 * always loads in a newer one.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS = Object.freeze({
	landingPageEnabled: true,
	/** false makes the app free to use without an account; only administration needs a sign-in. */
	signInRequired: true,
});

const emptyState = () => ({
	schemaVersion: SCHEMA_VERSION,
	settings: { ...DEFAULT_SETTINGS },
	users: [],
	sessions: [],
});

const migrate = (raw) => {
	const state = emptyState();
	if (!raw || typeof raw !== 'object') return state;
	state.settings = { ...DEFAULT_SETTINGS, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) };
	state.settings.landingPageEnabled = state.settings.landingPageEnabled !== false;
	state.settings.signInRequired = state.settings.signInRequired !== false;
	state.users = Array.isArray(raw.users)
		? raw.users
				.filter((user) => user && typeof user.username === 'string' && typeof user.passwordHash === 'string')
				.map((user) => ({
					username: user.username,
					passwordHash: user.passwordHash,
					role: user.role === 'admin' ? 'admin' : 'user',
					createdAt: user.createdAt ?? new Date().toISOString(),
					lastLoginAt: user.lastLoginAt ?? null,
					tourCompletedAt: user.tourCompletedAt ?? null,
				}))
		: [];
	state.sessions = Array.isArray(raw.sessions)
		? raw.sessions.filter((session) => session && typeof session.id === 'string' && typeof session.username === 'string')
		: [];
	return state;
};

export class Store {
	/** @param {string} dataDir */
	constructor(dataDir) {
		this.dataDir = dataDir;
		this.file = join(dataDir, 'store.json');
		this.state = emptyState();
		this.queue = Promise.resolve();
	}

	static async open(dataDir) {
		const store = new Store(dataDir);
		await store.load();
		return store;
	}

	async load() {
		await mkdir(this.dataDir, { recursive: true });
		let text;
		try {
			text = await readFile(this.file, 'utf8');
		} catch (error) {
			if (error.code !== 'ENOENT') throw error;
			await this.save();
			return;
		}
		try {
			this.state = migrate(JSON.parse(text));
		} catch {
			// Refuse to start rather than silently replacing every account with an empty store.
			throw new Error(`The data file ${this.file} is not valid JSON. Restore it from a backup or remove it to start over.`);
		}
		this.pruneSessions();
	}

	save() {
		const snapshot = JSON.stringify(this.state, null, '\t');
		const temp = `${this.file}.tmp`;
		this.queue = this.queue
			.catch(() => {})
			.then(async () => {
				await writeFile(temp, snapshot, { encoding: 'utf8', mode: 0o600 });
				await rename(temp, this.file);
			});
		return this.queue;
	}

	// Settings ------------------------------------------------------------

	get settings() {
		return { ...this.state.settings };
	}

	async updateSettings(patch) {
		this.state.settings = { ...this.state.settings, ...patch };
		await this.save();
		return this.settings;
	}

	// Users ---------------------------------------------------------------

	get users() {
		return this.state.users;
	}

	findUser(username) {
		return this.state.users.find((user) => user.username === username) ?? null;
	}

	adminCount() {
		return this.state.users.filter((user) => user.role === 'admin').length;
	}

	async addUser({ username, passwordHash, role }) {
		if (this.findUser(username)) throw new Error(`User "${username}" already exists.`);
		const user = {
			username,
			passwordHash,
			role: role === 'admin' ? 'admin' : 'user',
			createdAt: new Date().toISOString(),
			lastLoginAt: null,
			tourCompletedAt: null,
		};
		this.state.users.push(user);
		await this.save();
		return user;
	}

	async updateUser(username, patch) {
		const user = this.findUser(username);
		if (!user) return null;
		Object.assign(user, patch);
		await this.save();
		return user;
	}

	async removeUser(username) {
		this.state.users = this.state.users.filter((user) => user.username !== username);
		this.state.sessions = this.state.sessions.filter((session) => session.username !== username);
		await this.save();
	}

	// Sessions ------------------------------------------------------------

	findSession(id) {
		return this.state.sessions.find((session) => session.id === id) ?? null;
	}

	async addSession(session, maxPerUser = 20) {
		this.pruneSessions();
		this.state.sessions.push(session);
		const own = this.state.sessions.filter((entry) => entry.username === session.username);
		if (own.length > maxPerUser) {
			const drop = new Set(own.slice(0, own.length - maxPerUser).map((entry) => entry.id));
			this.state.sessions = this.state.sessions.filter((entry) => !drop.has(entry.id));
		}
		await this.save();
	}

	async touchSession(id, patch) {
		const session = this.findSession(id);
		if (!session) return;
		Object.assign(session, patch);
		await this.save();
	}

	async removeSession(id) {
		this.state.sessions = this.state.sessions.filter((session) => session.id !== id);
		await this.save();
	}

	/** Ends every session of a user, optionally keeping one (the caller's own). */
	async removeSessionsOf(username, keepId = null) {
		this.state.sessions = this.state.sessions.filter(
			(session) => session.username !== username || session.id === keepId,
		);
		await this.save();
	}

	pruneSessions(now = Date.now()) {
		this.state.sessions = this.state.sessions.filter((session) => Date.parse(session.expiresAt) > now);
	}
}
