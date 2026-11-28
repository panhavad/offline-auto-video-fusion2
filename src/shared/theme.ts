/**
 * Theme shared by every page. The choice is stored inside the app's settings object, so the landing
 * page, sign-in and the app always agree, and older stored settings keep working.
 */
import { icon } from './icons';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'auto-video-fusion:settings:v1';

export const readTheme = (): Theme => {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		const theme = raw ? (JSON.parse(raw) as { theme?: unknown }).theme : undefined;
		return theme === 'light' ? 'light' : 'dark';
	} catch {
		return 'dark';
	}
};

export const writeTheme = (theme: Theme): void => {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
		localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...parsed, theme }));
	} catch {
		// Storage can be unavailable (private mode); the theme then simply is not remembered.
	}
};

/** Applies the theme to the document and renders the toggle as "icon + the mode it switches to". */
export const applyTheme = (theme: Theme, toggle?: HTMLButtonElement | null): void => {
	const dark = theme === 'dark';
	document.documentElement.dataset.theme = theme;
	document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', dark ? '#18211e' : '#eef3f1');
	if (!toggle) return;
	const label = document.createElement('span');
	label.textContent = dark ? 'Light mode' : 'Dark mode';
	toggle.replaceChildren(icon(dark ? 'sun' : 'moon'), label);
	toggle.setAttribute('aria-pressed', String(dark));
	toggle.title = dark ? 'Switch to the light theme' : 'Switch to the dark theme';
};

/** For pages without the app's settings object: wires a toggle that persists the choice. */
export const bindThemeToggle = (toggle: HTMLButtonElement): void => {
	let theme = readTheme();
	applyTheme(theme, toggle);
	toggle.addEventListener('click', () => {
		theme = theme === 'dark' ? 'light' : 'dark';
		writeTheme(theme);
		applyTheme(theme, toggle);
	});
};
