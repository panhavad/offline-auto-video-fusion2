/**
 * Project rules that must keep holding as the code changes: no emoji, an icon beside every input,
 * the Docker deployment constraints, and the presence of the version, theme and tour hooks.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const PAGES = ['index.html', 'login/index.html', 'app/index.html'];

const walk = (dir) =>
	readdirSync(join(root, dir)).flatMap((name) => {
		const path = join(dir, name);
		return statSync(join(root, path)).isDirectory() ? walk(path) : [path];
	});

describe('no emoji anywhere', () => {
	// Extended_Pictographic covers emoji and pictographs; (c), (r) and TM are ordinary typography.
	const EMOJI = /(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}|\uFE0F/u;
	const files = [
		...PAGES,
		'README.md',
		...walk('src').filter((file) => !/\.(onnx|bin)$/.test(file)),
		...walk('server'),
		...walk('scripts'),
		...walk('public').filter((file) => ['.svg', '.webmanifest'].includes(extname(file))),
		...walk('tests'),
	];

	for (const file of files) {
		it(relative(root, join(root, file)).replaceAll('\\', '/'), () => {
			const lines = read(file).split('\n');
			const offenders = lines
				.map((line, index) => ({ line: index + 1, match: EMOJI.exec(line) }))
				.filter((entry) => entry.match);
			assert.deepEqual(
				offenders.map((entry) => `${entry.line}: ${entry.match[0]}`),
				[],
			);
		});
	}
});

describe('every input field has an icon inside or next to it', () => {
	for (const page of PAGES) {
		it(page, () => {
			const html = read(page);
			const missing = [];
			for (const match of html.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
				const tag = match[0];
				if (/type="hidden"/.test(tag)) continue;
				const before = html.slice(0, match.index);
				const labelStart = before.lastIndexOf('<label');
				const labelEnd = before.lastIndexOf('</label>');
				let scope;
				if (labelStart > labelEnd) {
					const close = html.indexOf('</label>', match.index);
					scope = html.slice(labelStart, close);
				} else {
					// Not inside a label: the icon must sit right before the control.
					scope = before.slice(-200);
				}
				if (!/data-icon=|format-icon/.test(scope)) missing.push(tag.match(/id="([^"]+)"|name="([^"]+)"/)?.[0] ?? tag);
			}
			assert.deepEqual(missing, []);
		});
	}
});

describe('pages', () => {
	it('show the version on the sign-in page and inside the app', () => {
		assert.match(read('login/index.html'), /id="login-version"/);
		assert.match(read('app/index.html'), /id="app-version"/);
		assert.match(read('src/pages/login.ts'), /versionLabel\(\)/);
		assert.match(read('src/main.ts'), /versionLabel\(\)/);
	});

	it('offer the light / dark theme toggle on every page', () => {
		for (const page of PAGES) assert.match(read(page), /id="theme-toggle"/, page);
	});

	it('keep the tour reachable from the app at any time', () => {
		const app = read('app/index.html');
		assert.match(app, /id="tour-button"/);
		assert.match(app, /id="menu-tour"/);
		assert.match(read('src/app/shell.ts'), /tourCompleted/);
	});

	it('let administrators switch the landing page and the sign-in requirement', () => {
		assert.match(read('app/index.html'), /id="admin-landing"/);
		assert.match(read('app/index.html'), /id="admin-signin-required"/);
	});

	it('use only icons that exist in the shared icon set', () => {
		const iconSet = read('src/shared/icon-set.ts');
		const known = new Set([...iconSet.matchAll(/^\t'?([a-z0-9-]+)'?: [A-Z]/gm)].map((match) => match[1]));
		for (const page of PAGES) {
			for (const match of read(page).matchAll(/data-icon="([^"]+)"/g)) {
				assert.ok(known.has(match[1]), `${page}: unknown icon "${match[1]}"`);
			}
		}
	});
});

describe('docker deployment', () => {
	const compose = read('docker-compose.yml');
	const dockerfile = read('Dockerfile');

	it('joins the external tunnel_net network', () => {
		assert.match(compose, /^networks:\s*\n\s+tunnel_net:\s*\n\s+external: true/m);
	});

	it('publishes no host ports and listens on 80 internally', () => {
		assert.doesNotMatch(compose, /^\s+ports:/m);
		assert.match(compose, /PORT: "80"/);
		assert.match(dockerfile, /EXPOSE 80/);
		assert.match(read('server/config.mjs'), /toInt\(env\.PORT, 80,/);
	});

	it('always builds the app image locally instead of pulling it', () => {
		const services = compose.split(/\n {2}(?=[a-z]+:\n)/).filter((block) => /\n {4}build:/.test(block));
		assert.ok(services.length >= 1);
		for (const service of services) assert.match(service, /pull_policy: build/);
		assert.doesNotMatch(compose, /^\s+image: (?!auto-video-fusion)/m);
	});

	it('contains no auto-updater', () => {
		for (const text of [compose, dockerfile]) {
			assert.doesNotMatch(text, /updater|auto-update|docker\.sock|watchtower/i);
		}
		assert.equal(existsSync(join(root, 'docker', 'auto-update.sh')), false);
	});

	it('runs the test suite before producing the runtime image', () => {
		assert.match(dockerfile, /FROM build AS test\s*\nRUN npm test/);
		assert.match(dockerfile, /COPY --from=test /);
	});

	it('keeps every file the test stage reads inside the build context', () => {
		const ignored = read('.dockerignore')
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith('#') && !line.startsWith('!'));
		for (const needed of ['README.md', 'Dockerfile', 'docker-compose.yml', 'tests', 'scripts', 'server', 'src', 'app', 'login', 'index.html']) {
			assert.ok(!ignored.includes(needed), `.dockerignore excludes ${needed}, which npm test needs`);
		}
	});
});
