/**
 * Notices a new deployment and moves the page onto it.
 *
 * The page knows the version it was built from; the server reports the version it is serving. When
 * they differ the page reloads (HTML is always revalidated and assets are content-hashed, so a reload
 * is guaranteed to run the new code) and asks the service worker to update. While work is running
 * the reload is deferred and `onDeferred` lets the page offer it instead.
 */
import { siteUrl } from './api';
import { APP_VERSION } from './version';

interface UpdateWatcherOptions {
	isBusy: () => boolean;
	onDeferred: (version: string) => void;
	intervalMs?: number;
}

const RELOADED_KEY = 'auto-video-fusion:reloaded-for';

export const reloadToLatest = async (): Promise<void> => {
	try {
		const registration = await navigator.serviceWorker?.getRegistration();
		await registration?.update();
	} catch {
		// A failed worker update must not block the reload itself.
	}
	location.reload();
};

export const startUpdateWatcher = ({ isBusy, onDeferred, intervalMs = 60_000 }: UpdateWatcherOptions) => {
	let pending: string | null = null;
	let reloading = false;

	const check = async () => {
		if (reloading || import.meta.env.DEV) return;
		let version: unknown;
		try {
			const response = await fetch(siteUrl('api/version'), { cache: 'no-store', credentials: 'same-origin' });
			if (!response.ok) return;
			version = ((await response.json()) as { version?: unknown }).version;
		} catch {
			return;
		}
		if (typeof version !== 'string' || version === 'unknown' || version === APP_VERSION) return;
		// One automatic reload per new version: if the page is somehow still old afterwards (an
		// intermediate cache serving stale HTML), offer the reload instead of looping.
		let alreadyTried = false;
		try {
			alreadyTried = sessionStorage.getItem(RELOADED_KEY) === version;
		} catch {
			alreadyTried = false;
		}
		if (isBusy() || alreadyTried) {
			if (pending !== version) {
				pending = version;
				onDeferred(version);
			}
			return;
		}
		reloading = true;
		try {
			sessionStorage.setItem(RELOADED_KEY, version);
		} catch {
			// Without session storage the loop guard is simply off.
		}
		await reloadToLatest();
	};

	const timer = window.setInterval(() => void check(), intervalMs);
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') void check();
	});
	window.addEventListener('online', () => void check());
	void check();

	return {
		check,
		stop: () => window.clearInterval(timer),
		get pending() {
			return pending;
		},
	};
};
