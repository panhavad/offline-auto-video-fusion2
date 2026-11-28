import { api, ApiError, errorMessage, type PublicConfig, type SessionUser, siteUrl } from '../shared/api';
import { hydrateIcons, icon } from '../shared/icons';
import { bindThemeToggle } from '../shared/theme';
import { versionLabel, versionTitle } from '../shared/version';

hydrateIcons(document);
bindThemeToggle(document.getElementById('theme-toggle') as HTMLButtonElement);

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const versionText = byId<HTMLSpanElement>('login-version');
versionText.textContent = versionLabel();
versionText.parentElement!.title = versionTitle();

const loginForm = byId<HTMLFormElement>('login-form');
const setupForm = byId<HTMLFormElement>('setup-form');
const loginMessage = byId<HTMLParagraphElement>('login-message');
const setupMessage = byId<HTMLParagraphElement>('setup-message');
const offlineNote = byId<HTMLParagraphElement>('offline-note');

const openApp = () => location.replace(siteUrl('app/'));

const show = (element: HTMLElement, text: string) => {
	element.textContent = text;
	element.dataset.kind = 'error';
	element.classList.toggle('hidden', text === '');
};

const setBusy = (form: HTMLFormElement, busy: boolean) => {
	for (const control of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) control.disabled = busy;
	form.setAttribute('aria-busy', String(busy));
};

for (const toggle of document.querySelectorAll<HTMLButtonElement>('[data-toggle-password]')) {
	const input = byId<HTMLInputElement>(toggle.dataset.togglePassword ?? '');
	toggle.addEventListener('click', () => {
		const reveal = input.type === 'password';
		input.type = reveal ? 'text' : 'password';
		toggle.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
		toggle.replaceChildren(icon(reveal ? 'eye-off' : 'eye'));
	});
}

const showSetup = () => {
	loginForm.classList.add('hidden');
	setupForm.classList.remove('hidden');
	byId<HTMLHeadingElement>('auth-title').textContent = 'Create the administrator';
	byId<HTMLParagraphElement>('auth-subtitle').textContent = 'First start: set up the account that manages this installation.';
	byId<HTMLInputElement>('setup-code').focus();
};

void (async () => {
	try {
		await api<{ user: SessionUser }>('auth/session');
		openApp();
		return;
	} catch (error) {
		if (!(error instanceof ApiError)) offlineNote.classList.remove('hidden');
	}
	try {
		const config = await api<PublicConfig>('config');
		offlineNote.classList.add('hidden');
		if (!config.landingPageEnabled) byId<HTMLAnchorElement>('home-link').removeAttribute('href');
		if (!config.signInRequired && !config.setupRequired) {
			byId<HTMLParagraphElement>('optional-note').classList.remove('hidden');
			byId<HTMLAnchorElement>('guest-link').href = siteUrl('app/');
			byId<HTMLParagraphElement>('auth-subtitle').textContent = 'For administrators and members with an account.';
		}
		if (config.setupRequired) showSetup();
		else byId<HTMLInputElement>('login-username').focus();
	} catch {
		offlineNote.classList.remove('hidden');
	}
})();

loginForm.addEventListener('submit', async (event) => {
	event.preventDefault();
	const data = new FormData(loginForm);
	const username = String(data.get('username') ?? '').trim();
	const password = String(data.get('password') ?? '');
	if (!username || !password) {
		show(loginMessage, 'Enter your username and password.');
		return;
	}
	show(loginMessage, '');
	setBusy(loginForm, true);
	try {
		await api<{ user: SessionUser }>('auth/login', 'POST', { username, password });
		openApp();
	} catch (error) {
		setBusy(loginForm, false);
		show(loginMessage, errorMessage(error));
		byId<HTMLInputElement>('login-password').select();
	}
});

setupForm.addEventListener('submit', async (event) => {
	event.preventDefault();
	const data = new FormData(setupForm);
	const password = String(data.get('password') ?? '');
	if (password !== String(data.get('confirm') ?? '')) {
		show(setupMessage, 'The passwords do not match.');
		return;
	}
	show(setupMessage, '');
	setBusy(setupForm, true);
	try {
		await api<{ user: SessionUser }>('setup', 'POST', {
			setupCode: String(data.get('setupCode') ?? ''),
			username: String(data.get('username') ?? '').trim(),
			password,
		});
		openApp();
	} catch (error) {
		setBusy(setupForm, false);
		if (error instanceof ApiError && error.status === 409) {
			location.reload();
			return;
		}
		show(setupMessage, errorMessage(error));
	}
});
