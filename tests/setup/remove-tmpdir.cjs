/**
 * Jest globalTeardown: fail the run on leaked test processes, then remove the
 * per-run temp directory made by isolate-tmpdir.cjs.
 *
 * Every test-spawned child carries `--fcm-test-run=<FCM_JEST_TMPDIR>` (see
 * testRunMarker in tests/helpers/raw-stdio.ts), so only this run's children
 * are considered.
 */
const { rmSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { findLeaked } = require('./leaked-processes.cjs');

const listLeaked = (dir) => {
	let out = '';
	try {
		out = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	} catch {
		return [];
	}
	return findLeaked(out, dir);
};

module.exports = async () => {
	const dir = process.env.FCM_JEST_TMPDIR;
	if (!dir) return;
	let leaked = listLeaked(dir);
	for (const end = Date.now() + 3000; leaked.length > 0 && Date.now() < end; ) {
		await new Promise((r) => setTimeout(r, 100));
		leaked = listLeaked(dir);
	}
	for (const { pid } of leaked) {
		try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
	}
	rmSync(dir, { recursive: true, force: true });
	if (leaked.length > 0) {
		throw new Error(`leaked test processes: ${leaked.map((p) => `${p.pid} ${p.args}`).join('; ')}`);
	}
};
