/**
 * Jest globalSetup: give the whole test run its own temp directory.
 *
 * Port discovery writes and deletes `<tmpdir>/figma-console-mcp-<port>.json`,
 * and a live sidecar on the same machine advertises itself in exactly those
 * files. Tests sharing the real tmpdir deleted the live sidecar's file (its
 * heartbeat then re-created it without `mcpHttpPort`, so clients could no longer
 * find its HTTP transport), and the stale-instance cleanup tests scanned real
 * sidecars' files too.
 *
 * os.tmpdir() reads TMPDIR on every call, and test workers are started after
 * this hook, so they inherit it.
 *
 * HOME gets the same treatment: the server writes under ~/.figma-console-mcp
 * (the plugin import folder, the toko-relay files), and a test that reached it
 * would touch the real one. os.homedir() reads HOME (USERPROFILE on Windows),
 * so both point at an empty `home` inside the run's own directory, which the
 * global teardown removes with it.
 */
const { mkdirSync, mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

module.exports = async () => {
	const dir = mkdtempSync(join(tmpdir(), 'fcm-jest-'));
	process.env.FCM_JEST_TMPDIR = dir;
	process.env.TMPDIR = dir;
	const home = join(dir, 'home');
	mkdirSync(home);
	process.env.HOME = home;
	process.env.USERPROFILE = home;
};
