import { APP_VERSION } from 'virtual:app-version';

export { APP_VERSION };

export const APP_BUILD_DATE = new Date(__APP_BUILD_DATE__);

export const formattedBuildDate = new Intl.DateTimeFormat('en', {
	year: 'numeric',
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC',
}).format(APP_BUILD_DATE);

/** "v1.0.0+abc123 · Updated 28 Nov 2026" */
export const versionLabel = (): string => `v${APP_VERSION} · Updated ${formattedBuildDate}`;

export const versionTitle = (): string => `Version ${APP_VERSION}, deployed ${APP_BUILD_DATE.toLocaleString()}`;
