/** Small HTTP helpers shared by the API, the page gate and the static file server. */

export class HttpError extends Error {
	/**
	 * @param {number} status
	 * @param {string} message
	 * @param {Record<string, string>} [headers]
	 */
	constructor(status, message, headers = {}) {
		super(message);
		this.status = status;
		this.headers = headers;
	}
}

/** Headers sent with every response, documents and API alike. */
export const baseSecurityHeaders = (secure) => ({
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Resource-Policy': 'same-origin',
	...(secure ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
});

/**
 * Only HTML documents carry a CSP. Module workers take their policy from their own script response,
 * so leaving it off JavaScript keeps OpenCV (which builds functions at runtime) working inside the
 * render worker while pages themselves never allow eval.
 */
export const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"media-src 'self' blob:",
	"font-src 'self' data:",
	"connect-src 'self' https://nominatim.openstreetmap.org https://api.open-meteo.com https://archive-api.open-meteo.com",
	"worker-src 'self' blob:",
	"manifest-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'none'",
].join('; ');

export const isSecureRequest = (req, trustProxy) => {
	if (req.socket?.encrypted) return true;
	if (!trustProxy) return false;
	const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
	return proto === 'https';
};

export const clientIp = (req, trustProxy) => {
	if (trustProxy === 'cloudflare') {
		const cf = req.headers['cf-connecting-ip'];
		if (typeof cf === 'string' && cf.trim()) return cf.trim();
	} else if (trustProxy) {
		// Earlier entries are whatever the client sent; only the one the proxy appended is trustworthy.
		const forwarded = req.headers['x-forwarded-for'];
		const entries = typeof forwarded === 'string' ? forwarded.split(',').map((entry) => entry.trim()).filter(Boolean) : [];
		if (entries.length > 0) return entries[entries.length - 1];
	}
	return req.socket?.remoteAddress ?? 'unknown';
};

/** @param {string | undefined} header */
export const parseCookies = (header) => {
	const cookies = {};
	if (!header) return cookies;
	for (const part of header.split(';')) {
		const index = part.indexOf('=');
		if (index < 0) continue;
		const name = part.slice(0, index).trim();
		if (!name || name in cookies) continue;
		try {
			cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
		} catch {
			cookies[name] = part.slice(index + 1).trim();
		}
	}
	return cookies;
};

export const serializeCookie = (name, value, { maxAge, secure, httpOnly = true, sameSite = 'Strict', path = '/' } = {}) => {
	const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
	if (maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
	if (httpOnly) parts.push('HttpOnly');
	if (secure) parts.push('Secure');
	return parts.join('; ');
};

export const sendJson = (res, status, body, headers = {}) => {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(payload),
		'Cache-Control': 'no-store',
		...headers,
	});
	res.end(payload);
};

export const redirect = (res, status, location, headers = {}) => {
	res.writeHead(status, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0, ...headers });
	res.end();
};

const MAX_BODY_BYTES = 16 * 1024;

/** Reads a JSON object body. Requiring application/json also forces a CORS preflight cross-origin. */
export const readJson = (req) =>
	new Promise((resolve, reject) => {
		const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
		if (type !== 'application/json') {
			reject(new HttpError(415, 'Expected an application/json request body.'));
			req.resume();
			return;
		}
		const declared = Number(req.headers['content-length'] ?? 0);
		if (declared > MAX_BODY_BYTES) {
			reject(new HttpError(413, 'Request body too large.'));
			req.resume();
			return;
		}
		const chunks = [];
		let size = 0;
		let failed = false;
		req.on('data', (chunk) => {
			if (failed) return;
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				failed = true;
				reject(new HttpError(413, 'Request body too large.'));
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (failed) return;
			const text = Buffer.concat(chunks).toString('utf8');
			if (!text.trim()) {
				resolve({});
				return;
			}
			try {
				const value = JSON.parse(text);
				if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
				resolve(value);
			} catch {
				reject(new HttpError(400, 'Malformed JSON body.'));
			}
		});
		req.on('error', () => {
			if (!failed) reject(new HttpError(400, 'Could not read the request body.'));
		});
	});

/** True for a top-level page load, as opposed to fetch(), workers or the service worker precache. */
export const isNavigation = (req) => {
	const mode = req.headers['sec-fetch-mode'];
	if (typeof mode === 'string') return mode === 'navigate';
	return String(req.headers.accept ?? '').includes('text/html');
};
