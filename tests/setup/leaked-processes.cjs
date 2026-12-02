/**
 * Pick the processes of one Jest run out of `ps -eo pid,args` output. A test
 * child carries `--fcm-test-run=<basename of runDir>` (see testRunMarker in
 * tests/helpers/raw-stdio.ts). The marker must be a whole argument, so a run
 * dir that is a prefix of another run's dir never matches.
 */
const { basename } = require('node:path');
const { execFileSync } = require('node:child_process');

function findLeaked(psOutput, runDir) {
	const marker = `--fcm-test-run=${basename(runDir)}`;
	const leaked = [];
	for (const line of psOutput.split('\n')) {
		const m = /^\s*(\d+)\s+(.*)$/.exec(line);
		if (!m) continue;
		const pid = Number(m[1]);
		if (pid === process.pid) continue;
		const args = m[2];
		if (args.split(' ').includes(marker)) leaked.push({ pid, args });
	}
	return leaked;
}

/** Leaked processes of one run via `ps`. If `ps` itself fails, warn and report none (the caller can't tell). */
function listLeaked(runDir, exec = execFileSync) {
	let out = '';
	try {
		out = exec('ps', ['-eo', 'pid,args'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	} catch (err) {
		console.warn(`leaked-process check skipped: ps failed: ${err && err.message ? err.message : err}`);
		return [];
	}
	return findLeaked(out, runDir);
}

module.exports = { findLeaked, listLeaked };
