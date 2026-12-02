/**
 * Advertises and registers cleanup for two ports in one process (PORT_A,
 * PORT_B), then stays alive so a test can SIGTERM it.
 */
import { advertisePort, registerPortCleanup } from "../../src/core/port-discovery.js";

for (const name of ["PORT_A", "PORT_B"]) {
	const port = Number(process.env[name]);
	advertisePort(port);
	registerPortCleanup(port);
}

process.stdout.write(`${JSON.stringify({ id: 0, ready: true })}\n`);
setInterval(() => {}, 1 << 30);
