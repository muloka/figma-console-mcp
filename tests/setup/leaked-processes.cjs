/**
 * Pick the processes of one Jest run out of `ps -eo pid,args` output. A test
 * child carries `--fcm-test-run=<runDir>` (see testRunMarker in
 * tests/helpers/raw-stdio.ts). The marker must be a whole argument, so a run
 * dir that is a prefix of another run's dir never matches.
 */
function findLeaked(psOutput, runDir) {
	const marker = `--fcm-test-run=${runDir}`;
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

module.exports = { findLeaked };
