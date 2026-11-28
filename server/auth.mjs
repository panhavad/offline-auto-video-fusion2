/** Password hashing, session tokens, input validation and login throttling. */
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

const SCRYPT = { N: 16384, r: 8, p: 1, keyLength: 64 };
const MAX_MEM = 64 * 1024 * 1024;

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 256;

export const normalizeUsername = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/** Returns an error message, or null when the username is acceptable. */
export const validateUsername = (username) =>
	USERNAME_PATTERN.test(username)
		? null
		: 'Usernames are 3-32 characters: letters, digits, dot, dash or underscore, starting with a letter or digit.';

export const validatePassword = (password) => {
	if (typeof password !== 'string') return 'A password is required.';
	if (password.length < PASSWORD_MIN) return `Passwords need at least ${PASSWORD_MIN} characters.`;
	if (password.length > PASSWORD_MAX) return `Passwords can have at most ${PASSWORD_MAX} characters.`;
	return null;
};

export const hashPassword = async (password) => {
	const salt = randomBytes(16);
	const key = await scrypt(password.normalize('NFKC'), salt, SCRYPT.keyLength, {
		N: SCRYPT.N,
		r: SCRYPT.r,
		p: SCRYPT.p,
		maxmem: MAX_MEM,
	});
	return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
};

export const verifyPassword = async (password, stored) => {
	if (typeof password !== 'string' || typeof stored !== 'string') return false;
	const [scheme, n, r, p, saltText, keyText] = stored.split('$');
	if (scheme !== 'scrypt' || !saltText || !keyText) return false;
	const expected = Buffer.from(keyText, 'base64');
	try {
		const actual = await scrypt(password.normalize('NFKC'), Buffer.from(saltText, 'base64'), expected.length, {
			N: Number(n),
			r: Number(r),
			p: Number(p),
			maxmem: MAX_MEM,
		});
		return actual.length === expected.length && timingSafeEqual(actual, expected);
	} catch {
		return false;
	}
};

let dummyHash = null;
/** A real hash to verify against when the user does not exist, so timing does not reveal accounts. */
export const getDummyHash = async () => {
	dummyHash ??= await hashPassword(randomBytes(18).toString('base64'));
	return dummyHash;
};

export const newToken = () => randomBytes(32).toString('base64url');

/** Only token hashes are stored, so a leaked data file cannot be replayed as a cookie. */
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

export const safeEqual = (a, b) => {
	const left = Buffer.from(String(a));
	const right = Buffer.from(String(b));
	return left.length === right.length && timingSafeEqual(left, right);
};

/** Readable one-time code, e.g. "K7QF-2M9X-HD4P". */
export const newSetupCode = () => {
	const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
	const bytes = randomBytes(12);
	const chars = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]);
	return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8, 12)].map((group) => group.join('')).join('-');
};

/** Fixed-window failure counter: `max` failures inside `windowMs` block the key until the window ends. */
export class RateLimiter {
	constructor({ max, windowMs, now = () => Date.now() }) {
		this.max = max;
		this.windowMs = windowMs;
		this.now = now;
		this.entries = new Map();
	}

	/** Seconds until the key may try again, or 0 when it is not blocked. */
	retryAfter(key) {
		const entry = this.entries.get(key);
		if (!entry) return 0;
		const remaining = entry.start + this.windowMs - this.now();
		if (remaining <= 0) {
			this.entries.delete(key);
			return 0;
		}
		return entry.count >= this.max ? Math.ceil(remaining / 1000) : 0;
	}

	fail(key) {
		const now = this.now();
		const entry = this.entries.get(key);
		if (!entry || entry.start + this.windowMs <= now) {
			this.entries.set(key, { start: now, count: 1 });
		} else {
			entry.count += 1;
		}
		if (this.entries.size > 10000) this.prune();
	}

	reset(key) {
		this.entries.delete(key);
	}

	/** Takes back one counted attempt, for callers that count before they know the outcome. */
	undo(key) {
		const entry = this.entries.get(key);
		if (!entry) return;
		entry.count -= 1;
		if (entry.count <= 0) this.entries.delete(key);
	}

	prune() {
		const now = this.now();
		for (const [key, entry] of this.entries) {
			if (entry.start + this.windowMs <= now) this.entries.delete(key);
		}
	}
}
