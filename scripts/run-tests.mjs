/**
 * Runs every check and writes the results to test-reports/:
 *   1. TypeScript type check of the whole front end,
 *   2. the node:test suites in tests/ (API, security, static serving, project rules),
 *   3. npm audit of the production dependencies.
 *
 * test-report.md / test-report.json describe the latest run; history.md keeps one line per run.
 * Exits non-zero when anything fails, which is what stops a Docker build before deployment.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { run } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const reportDir = join(root, 'test-reports');
const isWindows = process.platform === 'win32';

const exec = (command, args) => {
	const started = performance.now();
	const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', shell: isWindows, maxBuffer: 64 * 1024 * 1024 });
	return { ...result, ms: Math.round(performance.now() - started) };
};

const typecheck = () => {
	console.log('> tsc --noEmit');
	const result = exec('npx', ['tsc', '--noEmit']);
	const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
	if (output) console.log(output);
	return { ok: result.status === 0, ms: result.ms, output };
};

const CATEGORY = {
	'security.test.mjs': 'Security',
	'server-api.test.mjs': 'API and features',
	'static.test.mjs': 'Static serving and caching',
	'requirements.test.mjs': 'Project requirements',
	'clock.test.mjs': 'Clock',
	'face-track.test.mjs': 'Face privacy',
	'service-worker.test.mjs': 'Offline use and updates',
};

const unitTests = async () => {
	const files = (await readdir(join(root, 'tests')))
		.filter((name) => name.endsWith('.test.mjs'))
		.sort()
		.map((name) => join(root, 'tests', name));
	const results = [];
	const stack = [];
	const started = performance.now();
	for await (const event of run({ files, concurrency: 1 })) {
		const data = event.data ?? {};
		if (event.type === 'test:start') {
			stack[data.nesting] = data.name;
			stack.length = data.nesting + 1;
			continue;
		}
		if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
		// A suite only counts on its own when it failed outside its tests (e.g. its body threw while
		// being defined); otherwise such a failure would silently hide every test inside it.
		if (data.details?.type === 'suite' && !(event.type === 'test:fail' && data.details?.error?.failureType !== 'subtestsFailed')) {
			continue;
		}
		const file = data.file ? relative(join(root, 'tests'), data.file).replaceAll('\\', '/') : 'unknown';
		const status = data.skip !== undefined && data.skip !== false ? 'skipped' : event.type === 'test:pass' ? 'passed' : 'failed';
		const error = data.details?.error;
		results.push({
			file,
			category: CATEGORY[file] ?? file,
			suite: stack.slice(0, data.nesting).join(' > '),
			name: data.name,
			status,
			ms: Math.round(data.details?.duration_ms ?? 0),
			error: status === 'failed' ? String(error?.cause?.message ?? error?.message ?? error ?? 'failed') : null,
		});
		const mark = status === 'passed' ? 'ok  ' : status === 'skipped' ? 'skip' : 'FAIL';
		console.log(`${mark} ${file} :: ${results.at(-1).suite ? `${results.at(-1).suite} > ` : ''}${data.name}`);
		if (status === 'failed') console.log(`     ${results.at(-1).error}`);
	}
	return { results, ms: Math.round(performance.now() - started) };
};

const audit = () => {
	console.log('> npm audit --omit=dev');
	const result = exec('npm', ['audit', '--omit=dev', '--json']);
	try {
		const parsed = JSON.parse(result.stdout);
		const counts = parsed.metadata?.vulnerabilities ?? {};
		const blocking = (counts.high ?? 0) + (counts.critical ?? 0);
		return { available: true, ok: blocking === 0, counts };
	} catch {
		// No network (or registry down): report it, but an audit that could not run is not a failure.
		return { available: false, ok: true, counts: {} };
	}
};

const pad = (value) => String(value);

const main = async () => {
	const startedAt = new Date();
	const types = typecheck();
	const tests = await unitTests();
	const dependencies = audit();

	const count = (status, list = tests.results) => list.filter((entry) => entry.status === status).length;
	const categories = [...new Set(tests.results.map((entry) => entry.category))];
	const failedTests = tests.results.filter((entry) => entry.status === 'failed');
	const ok = types.ok && failedTests.length === 0 && dependencies.ok;

	const report = {
		startedAt: startedAt.toISOString(),
		node: process.version,
		platform: `${process.platform}-${process.arch}`,
		ok,
		typecheck: { ok: types.ok, ms: types.ms },
		tests: {
			total: tests.results.length,
			passed: count('passed'),
			failed: count('failed'),
			skipped: count('skipped'),
			ms: tests.ms,
			results: tests.results,
		},
		audit: dependencies,
	};

	const lines = [
		'# Test report',
		'',
		`- **Result:** ${ok ? 'PASS' : 'FAIL'}`,
		`- **Run at:** ${report.startedAt}`,
		`- **Node.js:** ${report.node} (${report.platform})`,
		'',
		'## Summary',
		'',
		'| Check | Passed | Failed | Skipped | Time |',
		'| --- | ---: | ---: | ---: | ---: |',
		`| TypeScript type check | ${types.ok ? 1 : 0} | ${types.ok ? 0 : 1} | 0 | ${(types.ms / 1000).toFixed(1)} s |`,
		...categories.map((category) => {
			const list = tests.results.filter((entry) => entry.category === category);
			const ms = list.reduce((sum, entry) => sum + entry.ms, 0);
			return `| ${category} | ${count('passed', list)} | ${count('failed', list)} | ${count('skipped', list)} | ${(ms / 1000).toFixed(1)} s |`;
		}),
		`| **All automated tests** | **${count('passed')}** | **${count('failed')}** | **${count('skipped')}** | **${(tests.ms / 1000).toFixed(1)} s** |`,
		'',
		'## Dependency audit (production dependencies)',
		'',
		dependencies.available
			? `| Critical | High | Moderate | Low |\n| ---: | ---: | ---: | ---: |\n| ${pad(dependencies.counts.critical ?? 0)} | ${pad(dependencies.counts.high ?? 0)} | ${pad(dependencies.counts.moderate ?? 0)} | ${pad(dependencies.counts.low ?? 0)} |\n\nHigh or critical findings fail the run.`
			: 'The registry could not be reached, so the audit was skipped for this run.',
		'',
	];
	if (failedTests.length > 0) {
		lines.push('## Failures', '');
		for (const entry of failedTests) lines.push(`- \`${entry.file}\` ${entry.suite} > ${entry.name}: ${entry.error}`);
		lines.push('');
	}
	if (!types.ok) lines.push('## Type check output', '', '```', types.output, '```', '');
	lines.push('## All tests', '');
	for (const category of categories) {
		lines.push(`### ${category}`, '', '| Status | Test | Time |', '| --- | --- | ---: |');
		for (const entry of tests.results.filter((item) => item.category === category)) {
			const name = `${entry.suite ? `${entry.suite} > ` : ''}${entry.name}`.replaceAll('|', '\\|');
			lines.push(`| ${entry.status} | ${name} | ${entry.ms} ms |`);
		}
		lines.push('');
	}

	await mkdir(reportDir, { recursive: true });
	await writeFile(join(reportDir, 'test-report.md'), lines.join('\n'));
	await writeFile(join(reportDir, 'test-report.json'), `${JSON.stringify(report, null, '\t')}\n`);
	const historyLine = `| ${report.startedAt} | ${ok ? 'PASS' : 'FAIL'} | ${count('passed')} | ${count('failed')} | ${count('skipped')} | ${types.ok ? 'ok' : 'failed'} | ${dependencies.available ? `${(dependencies.counts.high ?? 0) + (dependencies.counts.critical ?? 0)} high/critical` : 'skipped'} | ${report.node} |\n`;
	const historyFile = join(reportDir, 'history.md');
	if (!existsSync(historyFile)) {
		await writeFile(
			historyFile,
			'# Test history\n\nOne line per `npm test` run.\n\n| Run at | Result | Passed | Failed | Skipped | Type check | Audit | Node.js |\n| --- | --- | ---: | ---: | ---: | --- | --- | --- |\n',
		);
	}
	await appendFile(historyFile, historyLine);

	console.log('');
	console.log(
		`${ok ? 'PASS' : 'FAIL'}: ${count('passed')} passed, ${count('failed')} failed, ${count('skipped')} skipped; ` +
			`type check ${types.ok ? 'ok' : 'failed'}; audit ${dependencies.available ? (dependencies.ok ? 'ok' : 'high/critical findings') : 'skipped'}.`,
	);
	console.log(`Report written to ${relative(root, join(reportDir, 'test-report.md'))}`);
	process.exitCode = ok ? 0 : 1;
};

await main();
