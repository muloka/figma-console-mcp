# Friendly terminal startup (0.6.8)

**Size:** a small change. Approved in conversation on 2026-12-05.

## Why

People who aren't developers start `npx @muloka/figma-console-mcp` in a terminal, usually to share one server between apps (`MCP_HTTP_PORT`). What they see today is the server's log: a startup line with the whole config object, then lines about the plugin folder and the WebSocket bridge. The one thing they need, the path of Toko Relay's `manifest.json` and what to do with it, is buried in a log field (`stableDir`), and it's a folder, not the file. `--print-path` prints it, but only for someone who knows the flag.

## Goals

- In a terminal, the first thing shown is a short banner: the version, the `manifest.json` path, how to import it, how to run Toko Relay, and, when HTTP is on, where AI apps connect.
- On macOS, the banner says the folder is hidden and to press **Command+Shift+G** in the file dialog and paste the path (the user's addition; the README and `docs/setup.md` already say this).
- While it runs, the terminal shows one line when Toko Relay connects in a file and one when it disconnects, with the file's name, so a person can see the setup worked.
- Routine log lines are hidden in a terminal. Warnings and errors still show. `LOG_LEVEL` set explicitly (e.g. `LOG_LEVEL=info`) brings everything back.

## Non-goals

- No change when an AI app starts the server (stdout is not a terminal). Its log lines stay JSON on stderr at the same level, since they're what we debug from.
- No change to `--print-path`, the plugin, or any tool.

## Anti-goals

- Nothing written to stdout: it carries the MCP protocol.
- Hiding a warning or an error. One exception, found when the banner was first run in a real terminal: the startup warning "WebSocket transport not available yet. Open the Toko Relay plugin…" is skipped in a terminal. It fires at every start, before the plugin can have connected, and the banner gives the same instruction. AI apps' logs keep it.

## Approaches

1. **Terminal only: banner plus quieter logs** (picked). A person in a terminal gets the banner and the connection lines; apps' logs don't change.
2. **Banner everywhere.** It would also land in AI apps' log files, where nobody reads it at startup, and it adds noise to the logs we debug from.
3. **Keep the logs as they are and add the banner.** The banner would be followed by the same wall of log lines, which is what we're removing.

## Design

**When it applies:** `process.stdout.isTTY` is true, which is the test `createLogger` already uses to choose pretty printing.

**Log level in a terminal:** `warn` unless `LOG_LEVEL` is set. Apps (no TTY) keep `info`.

**The banner** goes to stderr once startup has finished binding (after the WebSocket bridge and the optional HTTP server have started, before stdio is served):

```
Figma Console MCP 0.6.8 is running.

First time? In Figma Desktop, choose Plugins → Development → Import plugin from manifest…
and pick this file:
  /Users/you/.figma-console-mcp/toko-relay/manifest.json
The folder is hidden on a Mac: in the file dialog, press Command+Shift+G and paste the path.

Then run Toko Relay in each file you want to work on: Plugins → Development → Toko Relay.
AI apps can connect at http://localhost:3333/mcp. Leave this window open.
```

- The Command+Shift+G line appears only on macOS (`process.platform === "darwin"`).
- The "AI apps can connect" line appears only when the HTTP server is listening, with its real port.
- The manifest path is the import folder's `manifest.json` (`setupStablePluginDir`'s result). If that setup failed, it's the bundled `figma-desktop-bridge/manifest.json` in the package, as `--print-path` falls back to.

**Connection lines**, on stderr, in a terminal only:

```
✓ Toko Relay connected: Brand Library
✗ Toko Relay disconnected: Brand Library
```

They come from the WebSocket server's existing `fileConnected` and `fileDisconnected` events. The existing info-level log lines stay as they are, so apps' logs don't change.

## Calls I made (correct any)

- The plugin and menu names come from `src/core/plugin-name.ts` (`PLUGIN_NAME`), not literal text.
- If the WebSocket bridge couldn't start, the banner still prints: the manifest path is still what the person needs, and the existing warning says what failed.
- Without `MCP_HTTP_PORT`, the banner has no "AI apps can connect" line and no "Leave this window open".
- The connection lines use the file name only, not its key: the key means nothing to the person reading.
- A short note in the README's "Sharing one server between clients" section and in `docs/troubleshooting.md` says the terminal shows a summary and `LOG_LEVEL=info` shows the full log. A bullet goes in the 0.6.8 release notes.

## Left to the builder

- Where the banner text is built. A pure function in its own module (inputs: version, manifest path, platform, HTTP port or none) keeps it testable without a TTY.
- How the terminal default level is applied in `createLogger`, keeping `LOG_LEVEL` the override.
