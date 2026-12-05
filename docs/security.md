# Security and privacy

How figma-console-mcp handles your Figma data and your token, what it connects to, and what it can change. To report a vulnerability, see the [security policy](../SECURITY.md).

figma-console-mcp (`@muloka/figma-console-mcp`) is a personal fork of [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp), maintained by the GitHub account [muloka](https://github.com/muloka). It runs only on your machine. There is no hosted service, no account to sign up for, and no company in the data path. The source is MIT licensed, so you can read all of it.

## How your data moves

```
AI app ⇄ MCP server ⇄ WebSocket, localhost:9223–9232 ⇄ Toko Relay plugin ⇄ your file in Figma Desktop
              ⇅
        api.figma.com, with your token
```

1. **Your AI app starts the MCP server** on your machine and talks to it over stdio. With `MCP_HTTP_PORT` set, the server also serves MCP over HTTP on `127.0.0.1` (see [The MCP server](#the-mcp-server)).
2. **The server talks to the plugin** over a WebSocket on `localhost`, ports 9223–9232. The plugin runs inside Figma Desktop and carries out each command with Figma's Plugin API.
3. **The server calls Figma's REST API** at `api.figma.com` with your own personal access token, for file data, version history, comments and rendered images.
4. **Results go to your AI app.** Everything a tool returns, such as variables, layer names, text, comments and screenshots, goes to your AI app. The app may send it to its model provider, under your agreement with that provider. figma-console-mcp has no say in that step.

## Network connections

The server and the plugin make these connections, and no others:

| From | To | Why |
|---|---|---|
| Server | `https://api.figma.com` | REST calls with your token |
| Server | The image address that Figma's API returns | Downloading a rendered image when `figma_take_screenshot` uses the REST API |
| Server | `localhost`, ports 9223–9232 | Its own WebSocket server, and `/health` checks of other figma-console-mcp servers |
| Plugin | `localhost`, ports 9223–9232 | Finding servers (`GET /health`) and connecting to them over WebSocket |

There is no telemetry, analytics, crash reporting or update check. The server's code makes no requests other than the ones above.

When you start the server with `npx`, npx downloads the package from the npm registry. That's npx, not figma-console-mcp.

## The MCP server

- **stdio.** By default the server serves only the app that started it, over stdio. It shuts down when that app closes stdin, unless it also serves HTTP.
- **HTTP (`MCP_HTTP_PORT`).** Off by default. When set, the server also serves MCP at `http://localhost:<port>/mcp`:
  - It binds `127.0.0.1`, so other machines can't reach it.
  - Every request must name a loopback `Host` with the right port: `localhost:<port>`, `127.0.0.1:<port>` or `[::1]:<port>`.
  - A request may carry no `Origin` (programs that aren't browsers) or an `http:` or `https:` loopback `Origin`. Anything else gets a 403. This keeps web pages from reaching it through DNS rebinding.
  - There is no authentication beyond that. Any program on your machine can use it.
- **Health endpoint.** The WebSocket port also answers `GET /health` with the server's version, how many plugins are connected, and its uptime. It allows any origin, so a web page open in your browser can read that too.

## The plugin and its WebSocket

- **Localhost only.** The plugin's manifest allows network access to `localhost` only, and the plugin itself connects only to ports 9223–9232.
- **No authentication.** The WebSocket between the server and the plugin has no password or token. The design trusts programs on your own machine:
  - The server accepts WebSocket connections with no `Origin` (programs on your machine), the `null` origin of Figma's plugin window, and `https://www.figma.com` or `https://figma.com`. It refuses other web pages.
  - The plugin connects to any server on ports 9223–9232 that answers `/health` the way figma-console-mcp does, and carries out its commands, including running code. A program on your machine could pose as a server.
- **Keep it on loopback.** The WebSocket server binds `localhost` by default. `FIGMA_WS_HOST` changes that. Set it to any other address, or publish the ports beyond loopback, and anyone who can reach them can drive Figma through the plugin. Don't forward ports 9223–9232 to other machines.
- **Per file.** Plugin commands act on the file the plugin is running in. Run the plugin only in files you want your AI app to work in.

## Your Figma token

- It lives in your MCP client's config, in `FIGMA_ACCESS_TOKEN`.
- The server sends it only to `api.figma.com`. The server doesn't write it to disk, and its logs and diagnostics don't include it: `figma_diagnose` says only whether a token is set.
- Give it only the scopes listed in the [setup guide](setup.md#step-1-get-your-figma-token). With **Comments** write access, tools can post and delete comments as you.
- The plugin doesn't need the token. It works through the Plugin API in the open file.

## Running code: `figma_execute`

`figma_execute` runs JavaScript inside the plugin, in the file where the plugin runs, with the full Plugin API.

- It can read, change and delete anything in that file: layers, components, variables and styles.
- It runs in Figma's plugin sandbox, which has no access to your file system. The plugin's manifest allows network access to `localhost` only.
- It is marked `destructiveHint: true`, as is every tool that deletes or overwrites (updates, renames, moves, resizes), so MCP clients that respect tool hints ask before running them.
- Figma's version history lets you go back to an earlier version of the file.

A file's content, such as layer names, text and comments, reaches your AI app as data. If a file comes from someone you don't trust, check what your AI app asks to run.

## Scanning HTML: `figma_scan_code_accessibility`

`figma_scan_code_accessibility` parses the HTML you give it in jsdom and checks it with axe-core inside the server. The HTML's `<script>` tags and inline event handlers never run, and nothing it links to is fetched.

## What it can reach

| Through | Can | Can't |
|---|---|---|
| The plugin | Read and change the file the plugin is running in, and read the libraries that file subscribes to | Change files where the plugin isn't running |
| The REST API | Read any file your token can read; read, post and delete comments | Anything outside your token's scopes |

On your machine, it reads and writes only the files listed in the next section.

## Files on your machine

- **Plugin folder:** `~/.figma-console-mcp/toko-relay/`. The server copies the plugin's `manifest.json`, `code.js` and `ui.html` there when they change, such as after an upgrade, with a `.version` file.
- **Port files:** each running server writes `figma-console-mcp-<port>.json` to the system temp folder. It holds the port, the process ID, the bind address, the start time, the last heartbeat and, if set, the HTTP port.
- **Token files:** `figma_export_tokens` writes token files when it's given an output path or finds a `tokens.config.json` (it looks in the server's working folder and the folders above it). `figma_import_tokens` reads token files from the folder that `tokens.config.json` names.
- **Your code:** given a `codebasePath`, `figma_get_component_for_development` lists the component folders there and reads their `index` files to find existing components.
- **Settings file:** at start, the server reads an optional settings file if one exists, such as `~/.config/figma-console-mcp/config.json`.
- **Caches:** variables and design-system data are cached in memory only. They're gone when the server exits.
- **Logs:** the server logs to stderr. Your MCP client may keep those logs in its own log files.

## Other processes

To clear stale servers, a server runs `curl` against `http://localhost:<port>/health`, and `ps` and `lsof`. It can stop another process with `SIGTERM`, then `SIGKILL`. It only does so when that process holds a port in the 9223–9232 range and its command line looks like a figma-console-mcp server. Apart from one case, the process must also have stopped answering its health check. The exception: when all ten ports are taken, a new server stops the oldest server that has run for at least 2 minutes.

## Not in this fork

Upstream's Cloud Mode was removed in 0.6.0: the Cloudflare Workers deployment, remote SSE, OAuth, the hosted relay and pairing codes. Since 0.6.6 the plugin has no cloud pairing either. Nothing in this fork runs anywhere but your machine. If you use upstream's Cloud Mode, its security model is upstream's; see [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp).

## Certifications and agreements

There are none. This is a personal project with no company and no hosted service, so there are no certifications (such as SOC 2 or ISO 27001), no data processing agreement and no sub-processors. Your data goes from your machine to Figma and to your AI app's provider, under your own agreements with them.

## Summary for evaluators

- Open source, MIT licensed.
- Runs only on your machine. No hosted service.
- No telemetry or analytics.
- Network: `api.figma.com`, Figma's rendered-image addresses, and `localhost`.
- The token stays in your MCP client's config and goes only to `api.figma.com`.
- The plugin's manifest allows `localhost` only.
- The server–plugin WebSocket has no authentication. It relies on staying on `localhost`.
- `figma_execute` runs any Plugin API code in the open file, and is marked destructive.
