/** Typed client for the server API, resolved against the site root so it works from any page. */

export interface SessionUser {
	username: string;
	role: 'admin' | 'user';
	createdAt: string;
	lastLoginAt: string | null;
	tourCompleted: boolean;
}

export interface PublicConfig {
	version: string;
	landingPageEnabled: boolean;
	/** false: the app is free to use without an account. */
	signInRequired: boolean;
	setupRequired: boolean;
}

export interface AdminSettings {
	landingPageEnabled: boolean;
	signInRequired: boolean;
}

export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** Root of the site as seen by this page (each page declares its depth in <meta name="app-root">). */
export const siteRoot = (): URL =>
	new URL(document.querySelector<HTMLMetaElement>('meta[name="app-root"]')?.content ?? './', location.href);

export const siteUrl = (path: string): string => new URL(path, siteRoot()).toString();

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export const api = async <T>(path: string, method: Method = 'GET', body?: unknown): Promise<T> => {
	const init: RequestInit = { method, credentials: 'same-origin', cache: 'no-store', headers: {} };
	if (method !== 'GET') {
		init.headers = { 'Content-Type': 'application/json' };
		init.body = JSON.stringify(body ?? {});
	}
	const response = await fetch(siteUrl(`api/${path}`), init);
	let data: unknown = null;
	try {
		data = await response.json();
	} catch {
		data = null;
	}
	if (!response.ok) {
		const message =
			data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
				? (data as { error: string }).error
				: `Request failed (${response.status}).`;
		throw new ApiError(response.status, message);
	}
	return data as T;
};

export const errorMessage = (error: unknown): string => {
	if (error instanceof ApiError) return error.message;
	if (error instanceof TypeError) return 'The server cannot be reached. Check your connection and try again.';
	return error instanceof Error ? error.message : String(error);
};
