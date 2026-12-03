# Security policy

figma-console-mcp (`@muloka/figma-console-mcp` on npm) is a personal fork of [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp), maintained by the GitHub account [muloka](https://github.com/muloka). There is no company behind it and no hosted service.

## Reporting a vulnerability

Report it privately through GitHub: [open a security advisory](https://github.com/muloka/figma-console-mcp/security/advisories/new).

Please don't report vulnerabilities in public issues.

Include:

- the version you run (the plugin's **Activity** log shows it, for example `Server 0.6.6`)
- your operating system and MCP client
- the steps to reproduce it
- what an attacker could do with it

This is a personal project, so there is no fixed response time.

## Versions

Fixes ship in a new release of `@muloka/figma-console-mcp`. Please check that the problem still happens on the latest release.

## Scope

In scope:

- the MCP server in this repository (`src/`)
- the Toko Relay plugin (`figma-desktop-bridge/`)
- the `@muloka/figma-console-mcp` package on npm

Not in scope here:

- upstream's own package (`figma-console-mcp` on npm, without the `@muloka/` scope) and its Cloud Mode. Report those to upstream: [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp).
- Figma itself, your AI app, or your AI app's model provider.

## How it handles your data, in short

- It runs only on your machine. Nothing in this fork is hosted, and there is no telemetry or analytics.
- The server calls `api.figma.com` with your own token, and talks to the plugin over a WebSocket on `localhost`, ports 9223–9232. It connects to nothing else, apart from downloading images that Figma's API renders.
- The WebSocket has no authentication. It relies on staying on `localhost`, so don't expose ports 9223–9232 to other machines.
- What the tools return goes to your AI app, which may send it to its model provider.
- `figma_execute` runs any Plugin API code in the file where the plugin runs.

The full description, including the optional HTTP transport and the files the server writes, is in [docs/security.md](docs/security.md).
