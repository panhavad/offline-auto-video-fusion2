import { api, type PublicConfig, type SessionUser, siteUrl } from '../shared/api';
import { hydrateIcons, setIconLabel } from '../shared/icons';
import { bindThemeToggle } from '../shared/theme';
import { versionLabel, versionTitle } from '../shared/version';

hydrateIcons(document);
bindThemeToggle(document.getElementById('theme-toggle') as HTMLButtonElement);

const version = document.getElementById('landing-version') as HTMLSpanElement;
version.querySelector('span')!.textContent = versionLabel();
version.title = versionTitle();

const ctas = [
	document.getElementById('landing-cta') as HTMLAnchorElement,
	document.getElementById('landing-cta-top') as HTMLAnchorElement,
];

const point = (href: string, label: string, short: string) => {
	ctas.forEach((cta, index) => {
		cta.href = siteUrl(href);
		setIconLabel(cta, href === 'app/' ? 'arrow-right' : 'log-in', index === 0 ? label : short);
	});
};

// Signed-in visitors go straight to the app, as does everyone when the app is free to use; a fresh
// install points at the administrator setup.
void (async () => {
	try {
		await api<{ user: SessionUser }>('auth/session');
		point('app/', 'Open the app', 'Open app');
		return;
	} catch {
		// Not signed in (or offline): keep the sign-in buttons.
	}
	try {
		const config = await api<PublicConfig>('config');
		if (config.setupRequired) point('login/', 'Set up the first account', 'Set up');
		else if (!config.signInRequired) point('app/', 'Start now - no account needed', 'Open app');
	} catch {
		// Offline: the default sign-in link is still right.
	}
})();
