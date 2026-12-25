# Toko Relay (the Desktop Bridge plugin)

The Figma plugin that connects figma-console-mcp to your Figma file. Your AI app talks to the MCP server, the server sends each request to this plugin, and the plugin carries it out with Figma's Plugin API. That covers reading and writing variables, components, styles and layers, and running scripts.

Before 0.6.6 the plugin was called "Figma Desktop Bridge". The code still calls the component the Desktop Bridge.

## Why a plugin

- **Variables without an Enterprise plan.** Figma's REST API for variables needs Enterprise. The Plugin API doesn't.
- **Reliable component descriptions.** The REST API often returns `description` and `descriptionMarkdown` missing or out of date. The plugin reads them straight from the file.
- **Edits.** The REST API can't create or change layers. The plugin can.

## Install

The plugin runs only in Figma Desktop, not in the browser.

1. Start your AI app with figma-console-mcp enabled. The server copies the plugin to `~/.figma-console-mcp/toko-relay/` and keeps that folder up to date. `npx @muloka/figma-console-mcp --print-path` prints the exact path.
2. In Figma Desktop, choose **Plugins → Development → Import plugin from manifest…**
3. Choose `manifest.json` in that folder. On macOS the folder is hidden, so press **Cmd+Shift+G** in the file dialog and paste the path.

The plugin appears under **Plugins → Development** as **Toko Relay**. If you still have the old "Figma Desktop Bridge" entry, see [Moving from Figma Desktop Bridge](../docs/setup.md#moving-from-figma-desktop-bridge).

**Updates:** when the server ships a newer plugin than the one you're running, the window says **Plugin update available**. Import the manifest again, the same way.

**Plugin development:** to run your own changes, import `figma-desktop-bridge/manifest.json` from a checkout instead. Keep only one of the two entries, because both manifests use the same plugin ID.

## Run it

Open a file in Figma Desktop, then choose **Plugins → Development → Toko Relay**. You can also right-click the canvas and use the same menu.

Leave the window open. Your AI app can reach a file only while the plugin runs in it, so run the plugin in each file you want the AI to work in.

## The window

The window is small and quiet by design. It shows one status line, a second line with detail, and a row of controls.

| Status | Second line | Button |
|---|---|---|
| **Connected** · *N* AI apps | **Ready**, or how long ago the last action ran and what it was | Pause |
| **Paused** | AI can't make changes | Resume |
| **Looking for your AI app** | Start it, or check it's running | Try again, between searches |
| **Couldn't connect** | Is your AI app open? | Try again |
| **Something went wrong** | Close this window and run it again | — |

- **The last action** is named from a leading `// comment` in the AI's script, or from the Figma call it recognises. A script with neither shows as "Ran a script". The line turns red when the action failed.
- **Pause** disconnects from every AI app and keeps the plugin from reconnecting until you press **Resume**. A command that was already running when you paused still finishes.
- **Looking for your AI app:** the plugin keeps searching on its own every few seconds. When your AI app starts or restarts, the plugin connects without you doing anything. Between searches, **Try again** starts one straight away.
- **Couldn't connect** only appears after you press Resume or Try again and nothing answers within 10 seconds.

### Activity

The **Activity** button opens a log of what the AI did:

- **Header:** the plugin's revision and the server's version, such as `Plugin r2 · Server 0.6.6`, and a **Copy** button.
- **Entries:** the time and a readable label, newest at the bottom. Repeats collapse into one line with `×N`, failed actions are red, and the window keeps the latest 50.
- **Copy** copies every entry from the session as plain text, including repeats and entries no longer shown. Failures are marked `[!]` and warnings `[WARN]`. It's handy for bug reports.

When more than one AI app has sent a command this session, each new entry also names the app, on a line under what it did:

- `Claude Code`: the app's name. Hover over a long one to read it in full.
- `Claude Code · 9224`: two apps have the same name, such as two Claude Code windows, so the port of the server each one uses tells them apart.
- `port 9224`: the app didn't give a name.

Entries from before the second app showed up don't change. Copies carry the name too. Two apps that give no name and use the same server look the same. An app that restarts on another port, or leaves its name out of some of its commands, counts as another app until you close and reopen Toko Relay.

Reading a single component isn't logged. The count after **Connected** is of servers, not apps: over HTTP, one server can serve several apps.

The log covers this session only.

### Minimize

**Minimize** shrinks the window to a single row: the status icon, the status word, the action button and **Expand**. Hover over the status word to see the full status.

Figma remembers the choice across files and restarts. While an update is waiting, **Expand** shows a small blue dot.

The window follows Figma's light or dark theme.

## Troubleshooting

### The plugin isn't in the menu

- Use Figma Desktop. The browser version can't run development plugins.
- Import the manifest as described in [Install](#install).

### It stays on "Looking for your AI app"

- Check that your AI app is running with figma-console-mcp enabled. The server starts and stops with the app.
- The plugin looks for servers on ports 9223 to 9232. If you set `FIGMA_WS_PORT`, keep it within that range.
- Open Figma's console (**Plugins → Development → Open Console**) and look for messages starting with `[MCP Bridge]`.
- Ask your AI app to run `figma_diagnose`. It reports what the server can see.

### "Something went wrong"

Close the plugin window and run the plugin again.

### The AI says the plugin isn't connected to a file

The plugin has to be running in that file. With several files open, `figma_list_open_files` shows which ones the server can reach.

### Variables look out of date

Variable reads go to Figma, unless the server answers from its cache, which keeps a read for up to 5 minutes. A file's cache is cleared:
- whenever a tool writes to that file;
- whenever Figma reports a change to its layers or styles. Those reports can arrive up to about a minute late.

Figma doesn't report every change to variables. After editing variables by hand in Figma, or whenever you need a read that's guaranteed fresh, pass `refreshCache: true` to `figma_get_variables`.

### Component descriptions are empty

- Check in Figma that the component actually has a description.
- Make sure the plugin is running. Without it, the server falls back to the REST API, which often misses descriptions.

## Several AI apps at once

Each AI app starts its own server, and so does each Claude Desktop tab or terminal running Claude Code. The first server takes port 9223, and the others take the next free port, up to 9232. The plugin connects to all of them and sends each one its events. The window shows how many are connected after **Connected**.

**Stale servers:**
- An AI app that quits can leave its server running, holding a port. To prevent this, servers force their own exit if a clean shutdown hangs.
- Servers also clear out stale ones that hold a port without advertising themselves, first with `SIGTERM` and then `SIGKILL`. They do this when they start and every 5 minutes after.
- A server that still answers isn't treated as stale, even if you've forgotten about it. The one exception: when all ten ports are taken, a new server stops the oldest one that has run for at least 2 minutes, to make room.
- If the count after **Connected** is higher than you expect, look for a forgotten terminal or tab with an AI app still running. Servers that have stopped answering are cleared on the next server start, or within 5 minutes.

## How it works

```
AI app ⇄ MCP server ⇄ WebSocket, localhost:9223–9232 ⇄ plugin window (ui.html) ⇄ postMessage ⇄ plugin worker (code.js) ⇄ Figma Plugin API
```

- **Commands:**
  1. The server sends each command as JSON, `{ id, method, params, timeoutMs }`.
  2. The window passes it to the worker, which runs it against the Figma API.
  3. The result comes back as `{ id, result }` or `{ id, error }`.
- **Events:** the window also sends the server events: which file and page are open, selection and document changes, and console output.

## Development

```
figma-desktop-bridge/
├── manifest.json    # plugin configuration
├── code.js          # plugin worker (Figma API)
├── ui.html          # plugin window and WebSocket client
└── README.md        # this file
```

- **Revisions:** `code.js` declares `FORK_PLUGIN_REVISION`. Any change to `code.js`, `ui.html` or `manifest.json` needs a new revision, and `tests/plugin-revision-guard.test.ts` enforces this. The new revision is what makes the update notice appear for people running an older one.
- **Figma's loader is strict.** It refuses a `code.js`, or an inline `ui.html` script, that contains the word `import` followed by `(`, `//`, `/*`, `<!--` or `-->`, even in a comment. `tests/plugin-assets-parse.test.ts` checks for this.
- **Console:** **Plugins → Development → Open Console**. The worker's messages start with `🌉 [Desktop Bridge]`, and the window's start with `[MCP Bridge]`.

## Security

- The plugin's manifest allows network access to `localhost` only, and the plugin itself connects only to ports 9223 to 9232.
- The WebSocket connection has no authentication. It relies on staying on `localhost`, so don't forward these ports to other machines.
- The plugin sends file data to the MCP server on your machine. From there it goes to your AI app, which may send it to its model provider.
- Commands act only on the file the plugin is running in.

## License

Part of the figma-console-mcp project (MIT).
