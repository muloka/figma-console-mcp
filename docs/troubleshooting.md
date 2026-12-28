# Troubleshooting

Fixes for common problems with figma-console-mcp and its Figma plugin, **Toko Relay**. The plugin's own [README](../figma-desktop-bridge/README.md) explains the plugin window in more detail.

## Connection problems: start here

Ask your AI app to run `figma_get_status` or `figma_diagnose`. Both say whether the plugin is connected, on which port, and which file is active.

### The connection recovers on its own

- **The plugin keeps looking for servers.** With no connection, it checks ports 9223–9232 every 3 seconds. Once connected, it keeps checking every 10 seconds, so it also finds servers that start later. You don't need to restart the plugin, even if you opened it before your AI app started.
- **Try again.** While the plugin is looking for your AI app, **Try again** starts a search straight away, between the automatic ones.
- **Servers don't hang around.** A server shuts down when its AI app closes the connection, unless it also serves `MCP_HTTP_PORT`. If a clean shutdown takes longer than 5 seconds, it forces its own exit.
- **Servers clear out stale ones.** A stale server holds a port in the range but has stopped answering. Servers stop stale ones with `SIGTERM`, then `SIGKILL` if needed. They do this when they start and every 5 minutes after. A server that answers its `/health` check is not cleared this way. Clearing a server that has no port file needs `lsof`, so that part runs on macOS and Linux only.
- **All ten ports taken.** If every port from 9223 to 9232 is in use, a new server stops the oldest server that has run for at least 2 minutes, and takes its port.

If the count after **Connected** in the plugin window is higher than the number of AI apps you run, look for a forgotten terminal or tab with an AI app still running.

### If ports stay taken

To see what holds the ports (macOS and Linux):

```bash
lsof -i :9223-9232 | grep LISTEN
```

As a last resort, stop every figma-console-mcp server on the machine:

```bash
pkill -f figma-console-mcp
```

`pkill -f` stops any process whose command line contains `figma-console-mcp`, so look at them first with `ps ax | grep figma-console-mcp`. It also stops servers your AI apps are using, so restart those apps afterwards. Each server leaves a port file, `figma-console-mcp-<port>.json`, in the system temp folder (`$TMPDIR` on macOS, usually `/tmp` on Linux). The next server to start removes the files of servers that no longer run.

---

## The plugin

### The plugin isn't in the menu

- Use Figma Desktop. The browser version can't run development plugins.
- Import the manifest: **Plugins → Development → Import plugin from manifest…**, then choose `~/.figma-console-mcp/toko-relay/manifest.json`. `npx @muloka/figma-console-mcp --print-path` prints the path. On macOS the folder is hidden: press **Cmd+Shift+G** in the file dialog and paste the path.
- It's listed as **Toko Relay**. Still have the old "Figma Desktop Bridge" entry? See [Moving from Figma Desktop Bridge](setup.md#moving-from-figma-desktop-bridge).

### "Looking for your AI app"

**Cause:** no MCP server is running yet, or the plugin can't reach one on ports 9223–9232.

**Fix:**

- Start your AI app (Claude Code, Cursor…) with figma-console-mcp enabled. The plugin connects on its own as soon as the server is up.
- If you set `FIGMA_WS_PORT`, keep it between 9223 and 9232. The plugin only looks there.
- Open Figma's console (**Plugins → Development → Open Console**) and look for messages starting with `[MCP Bridge]`.

### "Couldn't connect"

**Cause:** you pressed **Try again** or **Resume**, and no server answered within 10 seconds.

**Fix:** check that your AI app is running with figma-console-mcp configured, then press **Try again**.

### "Something went wrong"

Close the plugin window and run the plugin again.

### Port 9223 already in use

**Cause:** another server, or a stale one, holds port 9223.

**Fix:** nothing to do. The server takes the next free port up to 9232, and the plugin checks the whole range. See [The connection recovers on its own](#the-connection-recovers-on-its-own).

### Running the server in Docker

**Cause:** the WebSocket server binds `localhost` by default, which can't be reached from outside the container.

**Fix:** set `FIGMA_WS_HOST=0.0.0.0` in the container and publish the port to your machine's loopback only, for example `-p 127.0.0.1:9223:9223`. The WebSocket has no authentication, so don't publish it on other interfaces.

### Connected, but commands time out or land in the wrong file

**Cause:** the plugin is running in a different file than the one you mean.

**Fix:** the server sends commands to the active file. Run the plugin in the file you want to work in. `figma_get_status` shows the active file, and `figma_list_open_files` lists every connected file. Write tools also take a `fileKey` to target one file directly; see [`docs/tools.md`](tools.md#targeting-a-file-filekey).

### "Unable to establish connection to Figma after 10 seconds"

**Cause:** usually not the connection. Figma gives this error, after 10 seconds, when a command asks for a node id that isn't in the file the command ran in. The server adds a note that says so and names that file.

**Fix:** check the node id, and that the command went to the file the node is in (`figma_list_open_files` lists the connected files). Pass that file's `fileKey` where the tool takes one, or make it the active file with `figma_navigate`.

A command with a time limit shorter than Figma's wait times out first instead, for example `figma_execute` at its default 5 seconds. When that command looks up a node, the server adds a note that a missing node may be why. For `figma_execute`, a `timeout` of 15000 or more gets Figma's own answer.

### Re-importing the plugin

Figma caches plugin files and keeps using its cached copy until you import the manifest again, even though the server updates the files on disk when they change.

- Re-import when a release says the plugin changed, or when the plugin window shows **Plugin update available**.
- `figma_get_status` reports `pluginUpdateAvailable` when the server ships a newer plugin than yours.
- An error that says something needs a newer revision of the plugin means the same. The server refused that command before sending it, so it changed nothing in your file. Re-import, then ask again. Everything else keeps working with the plugin you have.
- To re-import: **Plugins → Development → Import plugin from manifest…**, then choose `~/.figma-console-mcp/toko-relay/manifest.json` again.

---

## Check that setup works

Ask your AI app:

```
Check Figma status
```

The answer includes something like:

```json
{
  "setup": {
    "valid": true,
    "message": "✅ Connected to Figma Desktop via WebSocket Bridge"
  }
}
```

If `valid` is `false`, the answer includes steps to fix the setup.

---

## Console logs

`figma_get_console_logs` and `figma_watch_console` return what the plugin itself writes with `console.log`, `info`, `warn`, `error` and `debug`. That includes output from code run with `figma_execute`, which runs inside the plugin.

They can't read the console of another plugin. Figma gives each plugin its own console. To debug your own plugin, use Figma's developer tools alongside these tools.

### No console logs captured

**Symptoms:** `figma_get_console_logs` returns an empty list.

**Possible causes:**

1. The plugin isn't running in the file you expect.
2. Nothing has written to the console yet.
3. The `level` filter hides the logs.

**Fixes:**

- Run `figma_get_status`. `transport.websocket.available` should be `true`, and `currentFileName` should be the file you're working in.
- Check the level filter:

```
figma_get_console_logs({ level: 'all' })     // everything
figma_get_console_logs({ level: 'error' })   // errors only
figma_get_console_logs({ level: 'log' })     // console.log only
figma_get_console_logs({ level: 'warn' })    // warnings only
```

---

## Screenshots

### Screenshot comes back blank

**Symptoms:** `figma_take_screenshot` succeeds, but the image is blank, or the base64 data doesn't render.

**Possible causes:**

1. The node ID is out of date, for example because the node was deleted and recreated.
2. The node is hidden, or inside something hidden or at 0 opacity. The reply's `warnings` name what hides it (from plugin revision 5). Show that layer, then take the screenshot again.
3. The plugin is connected to a different file.

**Fix:** without a warning in the reply, look the node up again before taking the screenshot:

```
figma_search_components({ query: 'YourComponent' })
figma_take_screenshot({ nodeId: '<fresh-id>' })
```

Check the connected file with `figma_get_status` and make sure the node belongs to it.

---

## Claude Desktop doesn't show the tools

**Symptoms:** the server is configured, but no tools appear.

### Check the configuration

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "@muloka/figma-console-mcp@latest"],
      "env": {
        "FIGMA_ACCESS_TOKEN": "figd_YOUR_TOKEN_HERE"
      }
    }
  }
}
```

The package name must be `@muloka/figma-console-mcp`. Without the `@muloka/` scope, npx installs upstream's package instead.

### Restart Claude Desktop

1. Quit Claude Desktop completely.
2. Start it again.
3. Check the tools menu.

---

## Working practices

### A typical debugging loop

```
# 1. Check that the plugin is connected
figma_get_status()

# 2. Read the plugin's latest console output
figma_get_console_logs({ level: 'error' })

# 3. Screenshot a node (look its ID up first)
figma_search_components({ query: 'YourComponent' })
figma_take_screenshot({ nodeId: '<id-from-search>' })

# 4. Reload the plugin and clear the console
figma_reload_plugin({ clearConsole: true })

# 5. Clear the server's log buffer between tests
figma_clear_console()
```

### Tips

- **Check the connection first.** `figma_get_status` shows whether the plugin is connected, and to which file. If it isn't, run the plugin in Figma Desktop.
- **Look node IDs up again.** An ID from an earlier conversation may belong to a node that has since been deleted. Run `figma_search_components` before taking screenshots or creating instances.
- **Clear the console between tests**, so old logs don't mix with new ones: `figma_clear_console()` or `figma_reload_plugin({ clearConsole: true })`.
- **Read the error message.** Errors from this server start with `[figma-console-mcp]`, so you can tell them apart from other MCP servers. Most say what to try next.

---

## Getting help

1. **Read the error message.** Most include the next step to try.
2. **Run `figma_diagnose`.** It reports the server version, the plugin connection, the active file and whether a token is set, in plain language.
3. **Report an issue** in [this fork's issue tracker](https://github.com/muloka/figma-console-mcp/issues). Include:
   - the error message
   - the output of `figma_get_status` and `figma_diagnose`
   - the plugin's Activity log: open **Activity** in the plugin window and press **Copy**

Please report problems with this fork here, not upstream.

---

## Technical details

### Console log buffer

- **Size:** the latest 1000 entries for each connected file. Each message is cut to 1000 characters.
- **Source:** the plugin's own sandbox. Entries are tagged `source: "plugin"`.

### Screenshot formats

- `figma_take_screenshot`: PNG, JPG, SVG and PDF. It uses the plugin when it's connected, and the REST API otherwise. PDF always goes through the REST API.
- `figma_capture_screenshot`: PNG, JPG and SVG, through the plugin.
- Images come back base64-encoded.

---

## Environment variables

| Variable | Default | What it does |
|---|---|---|
| `FIGMA_ACCESS_TOKEN` | — | Personal access token for Figma REST calls |
| `MCP_HTTP_PORT` | off | Also serve MCP over Streamable HTTP on `127.0.0.1:<port>` (see the [README](../README.md#sharing-one-server-between-clients-mcp_http_port)) |
| `FIGMA_WS_PORT` | `9223` | Preferred plugin WebSocket port. If it's taken, the server tries the next ports up to 9232 |
| `FIGMA_WS_HOST` | `localhost` | Interface the WebSocket server binds. Set it to `0.0.0.0` only inside a container |
| `LOG_LEVEL` | `info` (`warn` when started in a terminal) | Server log level: `trace`, `debug`, `info`, `warn`, `error` or `fatal`. Logs go to stderr |
