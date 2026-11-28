/**
 * Everything around the merge tool itself: the sign-in check, the account menu, the password and
 * administration dialogs, the onboarding tour and the "new version" banner.
 */
import { api, ApiError, errorMessage, siteUrl, type AdminSettings, type PublicConfig, type SessionUser } from '../shared/api';
import { icon } from '../shared/icons';
import { Tour, type TourStep } from '../shared/tour';
import { reloadToLatest, startUpdateWatcher } from '../shared/update-watcher';
import { versionLabel } from '../shared/version';

const LAST_USER_KEY = 'auto-video-fusion:last-user';
const OPEN_ACCESS_KEY = 'auto-video-fusion:open-access';
const TOUR_SEEN_PREFIX = 'auto-video-fusion:tour-seen:';

interface ShellOptions {
	/** True while a merge runs: reloads and sign-out must not throw that work away. */
	isBusy: () => boolean;
	/** True while the page holds work a reload would lose (picked folder, clip list, GPS track). */
	hasWork: () => boolean;
	log: (message: string, level?: 'info' | 'ok' | 'warn' | 'error') => void;
}

const byId = <T extends HTMLElement>(id: string): T => {
	const node = document.getElementById(id);
	if (!node) throw new Error(`Missing element #${id}`);
	return node as T;
};

const storage = {
	get(key: string): string | null {
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	},
	set(key: string, value: string | null): void {
		try {
			if (value === null) localStorage.removeItem(key);
			else localStorage.setItem(key, value);
		} catch {
			// Storage unavailable: offline sign-in and the local tour flag are simply not kept.
		}
	},
};

const readLastUser = (): SessionUser | null => {
	try {
		const parsed = JSON.parse(storage.get(LAST_USER_KEY) ?? 'null') as SessionUser | null;
		return parsed && typeof parsed.username === 'string' ? parsed : null;
	} catch {
		return null;
	}
};

const goToSignIn = () => location.replace(siteUrl('login/'));

/**
 * Confirms the session with the server. Without a session the app opens for guests when the
 * administrator made it free to use; otherwise it sends the visitor to sign-in. When the server
 * cannot be reached at all the app keeps working offline for the account that last signed in on
 * this browser (or as a guest when the app was free to use), as it always has.
 * `user` is null for a guest.
 */
const authenticate = async (): Promise<{ user: SessionUser | null; offline: boolean } | null> => {
	try {
		const { user } = await api<{ user: SessionUser }>('auth/session');
		storage.set(LAST_USER_KEY, JSON.stringify(user));
		return { user, offline: false };
	} catch (error) {
		if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
			storage.set(LAST_USER_KEY, null);
			try {
				const config = await api<PublicConfig>('config');
				storage.set(OPEN_ACCESS_KEY, config.signInRequired ? null : '1');
				if (!config.signInRequired) return { user: null, offline: false };
			} catch {
				// Fall through to sign-in.
			}
			goToSignIn();
			return null;
		}
		const cached = readLastUser();
		if (cached) return { user: cached, offline: true };
		if (storage.get(OPEN_ACCESS_KEY) === '1') return { user: null, offline: true };
		goToSignIn();
		return null;
	}
};

const tourSteps = (user: SessionUser | null): TourStep[] => [
	{
		icon: 'sparkles',
		title: user ? `Welcome, ${user.username}` : 'Welcome',
		body: 'This short tour shows how to turn a folder of clips into one video. Everything is processed on this device; your videos are never uploaded.',
	},
	{
		target: '#panel-source',
		icon: 'folder-open',
		title: 'Pick the source folder',
		body: 'Choose the folder that holds your clips. Tick "Include subfolders" to scan it recursively. Files are read straight from disk.',
	},
	{
		target: '#panel-settings',
		icon: 'monitor',
		title: 'Choose how clips are merged',
		body: 'Filter by orientation, trim long clips, and set resolution, aspect ratio and frame rate. Stabilization, face privacy and voice privacy are optional.',
	},
	{
		target: '#panel-overlay',
		icon: 'type',
		title: 'Add a title, stamp and GPS map',
		body: 'Burn a title into every frame, add the recording time, place and weather, or load a GPS track to show a mini map. The preview on the right updates live.',
	},
	{
		target: '#panel-clips',
		icon: 'list-ordered',
		title: 'Review and order the clips',
		body: 'Every clip is listed with a thumbnail and its metadata. Sort them, or switch to manual order and drag rows; untick anything you want to leave out.',
	},
	{
		target: '#panel-output',
		icon: 'clapperboard',
		title: 'Full merge or highlight reel',
		body: 'Merge every clip back to back, or create a short vertical or landscape highlight with transitions. The player shows the result before anything is encoded.',
	},
	{
		target: '#panel-merge',
		icon: 'play',
		title: 'Render the video',
		body: 'Start the merge to write the finished file into the source folder. Progress, remaining time and a log appear here.',
	},
	{
		target: '#theme-toggle',
		icon: 'sun',
		title: 'Light or dark',
		body: 'Switch between the light and the dark theme at any time. Your choice is remembered on this device.',
	},
	{
		target: '#account-button',
		icon: 'circle-user',
		title: user ? 'Your account' : 'No account needed',
		body: !user
			? 'This tool is free to use without signing in. Administrators sign in from this menu to manage the site.'
			: user.role === 'admin'
				? 'Change your password, manage users, decide whether sign-in is required and switch the landing page on or off under Administration, or sign out.'
				: 'Change your password or sign out here.',
	},
	{
		target: '#tour-button',
		icon: 'compass',
		title: 'Come back to this tour',
		body: 'You can replay this tour whenever you like with the Tour button, or from the account menu.',
	},
];

const formatWhen = (value: string | null): string => {
	if (!value) return 'Never';
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const showMessage = (element: HTMLElement, text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
	element.textContent = text;
	element.dataset.kind = kind;
	element.classList.toggle('hidden', text === '');
};

const bindDialogClose = (dialog: HTMLDialogElement) => {
	for (const button of dialog.querySelectorAll<HTMLButtonElement>('[data-close]')) {
		button.addEventListener('click', () => dialog.close());
	}
};

export const initShell = async ({ isBusy, hasWork, log }: ShellOptions): Promise<void> => {
	byId<HTMLSpanElement>('footer-version').textContent = versionLabel();

	const session = await authenticate();
	if (!session) return;
	let user = session.user;
	document.body.classList.remove('auth-pending');
	byId<HTMLDivElement>('auth-splash').remove();
	if (session.offline) {
		log(
			user
				? `The server cannot be reached, so the app runs offline as "${user.username}" (last signed in on this browser).`
				: 'The server cannot be reached, so the app runs offline.',
			'warn',
		);
	}

	// -- Account menu ---------------------------------------------------------
	const accountButton = byId<HTMLButtonElement>('account-button');
	const dropdown = byId<HTMLDivElement>('account-dropdown');
	const menuAdmin = byId<HTMLButtonElement>('menu-admin');
	const menuHome = byId<HTMLAnchorElement>('menu-home');
	const menuSignIn = byId<HTMLAnchorElement>('menu-signin');
	menuSignIn.href = siteUrl('login/');

	const renderAccount = () => {
		const name = user?.username ?? 'Guest';
		byId<HTMLSpanElement>('account-name').textContent = name;
		byId<HTMLElement>('account-menu-name').textContent = name;
		byId<HTMLElement>('account-menu-caption').textContent = user ? 'Signed in as' : 'Using the app without an account';
		const role = byId<HTMLSpanElement>('account-role');
		role.textContent = !user ? 'Guest' : user.role === 'admin' ? 'Administrator' : 'User';
		role.className = `pill ${user?.role === 'admin' ? 'pill-ok' : 'pill-muted'}`;
		role.classList.toggle('hidden', !user);
		menuAdmin.classList.toggle('hidden', user?.role !== 'admin' || session.offline);
		byId<HTMLButtonElement>('menu-password').classList.toggle('hidden', !user);
		byId<HTMLButtonElement>('menu-password').disabled = session.offline;
		byId<HTMLButtonElement>('menu-logout').classList.toggle('hidden', !user);
		menuSignIn.classList.toggle('hidden', Boolean(user) || session.offline);
	};
	renderAccount();

	const setMenuOpen = (open: boolean) => {
		dropdown.classList.toggle('hidden', !open);
		accountButton.setAttribute('aria-expanded', String(open));
		if (open) dropdown.querySelector<HTMLElement>('.menu-item:not(.hidden):not(:disabled)')?.focus();
	};
	accountButton.addEventListener('click', (event) => {
		event.stopPropagation();
		setMenuOpen(dropdown.classList.contains('hidden'));
	});
	document.addEventListener('click', (event) => {
		if (!dropdown.contains(event.target as Node)) setMenuOpen(false);
	});
	dropdown.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			setMenuOpen(false);
			accountButton.focus();
		}
	});
	dropdown.addEventListener('click', (event) => {
		if ((event.target as Element).closest('.menu-item')) setMenuOpen(false);
	});

	if (!session.offline) {
		void api<PublicConfig>('config')
			.then((config) => {
				menuHome.classList.toggle('hidden', !config.landingPageEnabled);
				storage.set(OPEN_ACCESS_KEY, config.signInRequired ? null : '1');
			})
			.catch(() => undefined);
	}

	byId<HTMLButtonElement>('menu-logout').addEventListener('click', async () => {
		if (isBusy() && !confirm('A merge is still running. Signing out stops it. Sign out anyway?')) return;
		try {
			await api('auth/logout', 'POST');
		} catch {
			// Signing out locally still matters when the server is unreachable.
		}
		storage.set(LAST_USER_KEY, null);
		// When the app is free to use, signing out simply continues as a guest.
		location.replace(siteUrl(storage.get(OPEN_ACCESS_KEY) === '1' ? 'app/' : 'login/'));
	});

	// -- Tour -----------------------------------------------------------------
	// Guests have no server-side record, so their "seen" flag lives on this device only.
	const tourKey = `${TOUR_SEEN_PREFIX}${user?.username ?? '(guest)'}`;
	const tour = new Tour(tourSteps(user), {
		onClose: () => {
			storage.set(tourKey, '1');
			if (user && !user.tourCompleted && !session.offline) {
				void api<{ user: SessionUser }>('account/tour', 'POST', { completed: true })
					.then((result) => {
						user = result.user;
						storage.set(LAST_USER_KEY, JSON.stringify(user));
					})
					.catch(() => undefined);
			}
		},
	});
	byId<HTMLButtonElement>('tour-button').addEventListener('click', () => tour.start());
	byId<HTMLButtonElement>('menu-tour').addEventListener('click', () => tour.start());
	if (!user?.tourCompleted && storage.get(tourKey) !== '1') {
		window.setTimeout(() => tour.start(), 350);
	}

	// -- Change password ------------------------------------------------------
	const passwordDialog = byId<HTMLDialogElement>('password-dialog');
	const passwordForm = byId<HTMLFormElement>('password-form');
	const passwordMessage = passwordForm.querySelector<HTMLParagraphElement>('.form-message')!;
	bindDialogClose(passwordDialog);
	byId<HTMLButtonElement>('menu-password').addEventListener('click', () => {
		passwordForm.reset();
		showMessage(passwordMessage, '');
		passwordDialog.showModal();
	});
	passwordForm.addEventListener('submit', async (event) => {
		event.preventDefault();
		const data = new FormData(passwordForm);
		const currentPassword = String(data.get('currentPassword') ?? '');
		const newPassword = String(data.get('newPassword') ?? '');
		if (newPassword !== String(data.get('confirmPassword') ?? '')) {
			showMessage(passwordMessage, 'The new passwords do not match.', 'error');
			return;
		}
		if (newPassword.length < 8) {
			showMessage(passwordMessage, 'Passwords need at least 8 characters.', 'error');
			return;
		}
		try {
			await api('account/password', 'POST', { currentPassword, newPassword });
			showMessage(passwordMessage, 'Password updated. Other sessions were signed out.', 'ok');
			window.setTimeout(() => passwordDialog.close(), 1200);
		} catch (error) {
			showMessage(passwordMessage, errorMessage(error), 'error');
		}
	});

	// -- Administration -------------------------------------------------------
	const adminDialog = byId<HTMLDialogElement>('admin-dialog');
	const landingSwitch = byId<HTMLInputElement>('admin-landing');
	const signInSwitch = byId<HTMLInputElement>('admin-signin-required');
	const accessMessage = byId<HTMLParagraphElement>('admin-access-message');
	const settingsMessage = byId<HTMLParagraphElement>('admin-settings-message');
	const usersMessage = byId<HTMLParagraphElement>('admin-users-message');
	const userRows = byId<HTMLTableSectionElement>('admin-user-rows');
	const addForm = byId<HTMLFormElement>('admin-add-user');
	const resetDialog = byId<HTMLDialogElement>('reset-dialog');
	const resetForm = byId<HTMLFormElement>('reset-form');
	const resetMessage = resetForm.querySelector<HTMLParagraphElement>('.form-message')!;
	let resetTarget = '';
	bindDialogClose(adminDialog);
	bindDialogClose(resetDialog);

	const renderUsers = (users: SessionUser[]) => {
		const fragment = document.createDocumentFragment();
		for (const entry of users) {
			const row = document.createElement('tr');
			const self = entry.username === user?.username;

			const nameCell = document.createElement('td');
			const nameWrap = document.createElement('span');
			nameWrap.className = 'admin-user-name';
			nameWrap.append(icon(entry.role === 'admin' ? 'shield-check' : 'user'), document.createTextNode(entry.username));
			if (self) {
				const you = document.createElement('span');
				you.className = 'pill pill-muted';
				you.textContent = 'You';
				nameWrap.append(you);
			}
			nameCell.append(nameWrap);

			const roleCell = document.createElement('td');
			const roleSelect = document.createElement('select');
			roleSelect.setAttribute('aria-label', `Role of ${entry.username}`);
			for (const [value, label] of [
				['user', 'User'],
				['admin', 'Administrator'],
			]) {
				const option = document.createElement('option');
				option.value = value;
				option.textContent = label;
				roleSelect.append(option);
			}
			roleSelect.value = entry.role;
			roleSelect.addEventListener('change', async () => {
				try {
					await api(`admin/users/${encodeURIComponent(entry.username)}`, 'PATCH', { role: roleSelect.value });
					showMessage(usersMessage, `${entry.username} is now ${roleSelect.value === 'admin' ? 'an administrator' : 'a user'}.`, 'ok');
					if (self && user && roleSelect.value !== 'admin') {
						user = { ...user, role: 'user' };
						renderAccount();
						adminDialog.close();
						return;
					}
				} catch (error) {
					showMessage(usersMessage, errorMessage(error), 'error');
				}
				await loadUsers();
			});
			const roleWrap = document.createElement('span');
			roleWrap.className = 'input-with-icon input-compact';
			roleWrap.append(icon('shield'), roleSelect);
			roleCell.append(roleWrap);

			const createdCell = document.createElement('td');
			createdCell.textContent = formatWhen(entry.createdAt);
			const lastCell = document.createElement('td');
			lastCell.textContent = formatWhen(entry.lastLoginAt);

			const actionCell = document.createElement('td');
			actionCell.className = 'admin-actions';
			const reset = document.createElement('button');
			reset.type = 'button';
			reset.className = 'btn btn-white';
			reset.append(icon('rotate-ccw'), document.createTextNode('Reset password'));
			reset.addEventListener('click', () => {
				resetTarget = entry.username;
				byId<HTMLElement>('reset-user').textContent = entry.username;
				resetForm.reset();
				showMessage(resetMessage, '');
				resetDialog.showModal();
			});
			const remove = document.createElement('button');
			remove.type = 'button';
			remove.className = 'btn btn-red';
			remove.disabled = self;
			remove.title = self ? 'You cannot delete your own account' : `Delete ${entry.username}`;
			remove.append(icon('trash-2'), document.createTextNode('Delete'));
			remove.addEventListener('click', async () => {
				if (!confirm(`Delete the account "${entry.username}"? This cannot be undone.`)) return;
				try {
					await api(`admin/users/${encodeURIComponent(entry.username)}`, 'DELETE');
					showMessage(usersMessage, `${entry.username} was deleted.`, 'ok');
				} catch (error) {
					showMessage(usersMessage, errorMessage(error), 'error');
				}
				await loadUsers();
			});
			actionCell.append(reset, remove);

			row.append(nameCell, roleCell, createdCell, lastCell, actionCell);
			fragment.append(row);
		}
		userRows.replaceChildren(fragment);
	};

	const loadUsers = async () => {
		try {
			const { users } = await api<{ users: SessionUser[] }>('admin/users');
			renderUsers(users);
		} catch (error) {
			showMessage(usersMessage, errorMessage(error), 'error');
		}
	};

	menuAdmin.addEventListener('click', async () => {
		showMessage(settingsMessage, '');
		showMessage(accessMessage, '');
		showMessage(usersMessage, '');
		addForm.reset();
		adminDialog.showModal();
		try {
			const { settings } = await api<{ settings: AdminSettings }>('admin/settings');
			landingSwitch.checked = settings.landingPageEnabled;
			signInSwitch.checked = settings.signInRequired;
		} catch (error) {
			showMessage(settingsMessage, errorMessage(error), 'error');
		}
		await loadUsers();
	});

	signInSwitch.addEventListener('change', async () => {
		const required = signInSwitch.checked;
		try {
			const { settings } = await api<{ settings: AdminSettings }>('admin/settings', 'PUT', { signInRequired: required });
			signInSwitch.checked = settings.signInRequired;
			storage.set(OPEN_ACCESS_KEY, settings.signInRequired ? null : '1');
			showMessage(
				accessMessage,
				settings.signInRequired
					? 'Sign-in is required: only people with an account can use the app.'
					: 'The app is free to use: anyone can open it without an account. Administration still needs a sign-in.',
				'ok',
			);
		} catch (error) {
			signInSwitch.checked = !required;
			showMessage(accessMessage, errorMessage(error), 'error');
		}
	});

	landingSwitch.addEventListener('change', async () => {
		const enabled = landingSwitch.checked;
		try {
			const { settings } = await api<{ settings: AdminSettings }>('admin/settings', 'PUT', { landingPageEnabled: enabled });
			landingSwitch.checked = settings.landingPageEnabled;
			menuHome.classList.toggle('hidden', !settings.landingPageEnabled);
			showMessage(
				settingsMessage,
				settings.landingPageEnabled
					? 'The landing page is on: the site root shows it to every visitor.'
					: 'The landing page is off: the site root opens the app directly (or sign-in, when it is required).',
				'ok',
			);
		} catch (error) {
			landingSwitch.checked = !enabled;
			showMessage(settingsMessage, errorMessage(error), 'error');
		}
	});

	addForm.addEventListener('submit', async (event) => {
		event.preventDefault();
		const submit = addForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
		if (submit.disabled) return;
		submit.disabled = true;
		const data = new FormData(addForm);
		const username = String(data.get('username') ?? '').trim();
		try {
			await api('admin/users', 'POST', {
				username,
				password: String(data.get('password') ?? ''),
				role: String(data.get('role') ?? 'user'),
			});
			addForm.reset();
			showMessage(usersMessage, `Account "${username.toLowerCase()}" created. Share the initial password with them securely.`, 'ok');
		} catch (error) {
			showMessage(usersMessage, errorMessage(error), 'error');
		} finally {
			submit.disabled = false;
		}
		await loadUsers();
	});

	resetForm.addEventListener('submit', async (event) => {
		event.preventDefault();
		const password = String(new FormData(resetForm).get('password') ?? '');
		try {
			await api(`admin/users/${encodeURIComponent(resetTarget)}`, 'PATCH', { password });
			showMessage(usersMessage, `The password of ${resetTarget} was reset.`, 'ok');
			resetDialog.close();
			await loadUsers();
		} catch (error) {
			showMessage(resetMessage, errorMessage(error), 'error');
		}
	});

	// -- New deployments ----------------------------------------------------------
	const banner = byId<HTMLDivElement>('update-banner');
	byId<HTMLButtonElement>('update-reload').addEventListener('click', () => {
		if (isBusy() && !confirm('A merge is still running. Reloading stops it. Reload anyway?')) return;
		void reloadToLatest();
	});
	// Reload on its own only when the page holds nothing a reload would lose; otherwise offer it.
	startUpdateWatcher({
		isBusy: () => isBusy() || hasWork(),
		onDeferred: (version) => {
			byId<HTMLSpanElement>('update-banner-text').textContent = isBusy()
				? `Version ${version} is available. Reload once the current merge has finished.`
				: hasWork()
					? `Version ${version} is available. Reload when you are ready (the clip list is read again from the folder).`
					: `Version ${version} is available.`;
			banner.classList.remove('hidden');
		},
	});
};
