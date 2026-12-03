# Setup guide

How to connect figma-console-mcp to your AI app: Claude Code, Claude Desktop, Cursor, Windsurf, GitHub Copilot in VS Code, OpenAI Codex and other MCP clients.

This fork is published on npm as **`@muloka/figma-console-mcp`**. The unscoped `figma-console-mcp` package is upstream's, so `npx figma-console-mcp` installs upstream instead of this fork. Copy the snippets below as they are.

---

## Choose your setup

| I want to… | Setup | Time |
|---|---|---|
| Use it with my AI app, and get updates automatically | [NPX setup](#npx-setup-recommended) (recommended) | ~10 min |
| Run my own build, and update when I choose | [Local Git setup](#local-git-setup) | ~15 min |
| Set it up in OpenAI Codex (settings screen, no JSON) | [OpenAI Codex](#openai-codex) | ~5 min |

---

## NPX setup (recommended)

**Best for:** anyone who wants the full set of tools with automatic updates.

**What you get:** all 112 tools, including design creation, variable management, component instantiation and design-to-code workflows, plus the Toko Relay plugin.

### Before you start

You need:

- **Node.js 22 or later.** Check with `node --version`. ([Download](https://nodejs.org))
- **Figma Desktop**, not just the web app.
- **An MCP client**, such as Claude Code, Claude Desktop, Cursor or Windsurf.

### Step 1: Get your Figma token

The token is optional. Without it, everything that works through the plugin still works: variable reads, component search and details, writes, screenshots, FigJam, Slides and `figma_execute`, on any Figma plan. The tools that read through Figma's REST API need it: version history, comments, styles, full file data, component images and development specs, the design-system kit, design parity, component docs, library components and PDF screenshots. To go without one, skip this step and leave `FIGMA_ACCESS_TOKEN` out of the configuration in step 2.

1. Open [Manage personal access tokens](https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens) in Figma's help.
2. Follow the steps to **create a new personal access token**.
3. Give it a description, such as `figma-console-mcp`.
4. Set these scopes:

| Scope | Access | Why |
|---|---|---|
| **File content** | Read | Read design data, components and styles, and render images |
| **File versions** | Read | Version history tools |
| **Variables** | Read | Read variables through the REST API. Enterprise plans only, so skip it on other plans: the server reads variables through the plugin on every plan |
| **Comments** | Read and write | Read and post comments on files |

No other scopes are needed. Leave the rest at "No access".

5. Click **Generate token**.
6. Copy the token straight away. Figma won't show it again. It starts with `figd_`.

### Step 2: Configure your MCP client

Using OpenAI Codex? Go to the [Codex section](#openai-codex) instead. Codex uses a settings screen rather than a JSON file.

#### Claude Code (CLI)

**Option A: one command**

```bash
claude mcp add figma-console -s user -e FIGMA_ACCESS_TOKEN=figd_YOUR_TOKEN_HERE -- npx -y @muloka/figma-console-mcp@latest
```

**Option B: edit the config file**

- **macOS / Linux:** `~/.claude.json`
- **Windows:** `%USERPROFILE%\.claude.json`

Add this to the file, or create the file if it doesn't exist:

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

If the file already has other MCP servers, add the `"figma-console"` entry inside the existing `"mcpServers"` object.

#### Cursor, Windsurf and other MCP clients

Find your client's MCP config file and add:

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

| App | macOS | Windows |
|---|---|---|
| Cursor | `~/.cursor/mcp.json` | `%USERPROFILE%\.cursor\mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `%USERPROFILE%\.codeium\windsurf\mcp_config.json` |

#### Claude Desktop

1. Open Claude Desktop.
2. Go to **Settings → Developer → Edit Config**, or edit the config file directly:
   - **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
   - **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
3. Add the same JSON as above.
4. Save the file.

### Step 3: Connect to Figma Desktop

#### Install the plugin

The plugin, the Desktop Bridge in these docs, is called **Toko Relay** in Figma's menus. It connects over a local WebSocket, so Figma needs no special launch flags, and the plugin stays installed across Figma restarts.

**Import folder:** the MCP server copies the plugin files to `~/.figma-console-mcp/toko-relay/` every time it starts. Import from this folder. Its path doesn't change between updates.

1. **Open Figma Desktop** the normal way.
2. Go to **Plugins → Development → Import plugin from manifest…**
3. Choose `~/.figma-console-mcp/toko-relay/manifest.json`. On macOS the folder is hidden: press **Cmd+Shift+G** in the file dialog and paste the path.
4. Click **Open**. The plugin appears in your development plugins as Toko Relay.
5. **Run the plugin** in your Figma file: **Plugins → Development → Toko Relay**.
6. The plugin looks for your MCP server on ports 9223–9232 and connects on its own. Its window shows **Connected** and **Ready**.

If `~/.figma-console-mcp/toko-relay/` doesn't exist yet, run `npx @muloka/figma-console-mcp --print-path`. It creates the folder and prints the path of its `manifest.json`. Once the server is running, `figma_get_status` reports the same path as `pluginPath`.

**About plugin updates:** Figma caches plugin files (`code.js` and `ui.html`) and keeps using its cached copy until you import the manifest again, even though the server refreshes the files on disk at every start.

- Re-import when a release says the plugin changed. Otherwise the new server keeps working with the plugin you have.
- When the server ships a newer plugin than yours, `figma_get_status` reports `pluginUpdateAvailable` and the plugin window shows **Plugin update available**.
- To re-import: **Plugins → Development → Import plugin from manifest…**, then choose `~/.figma-console-mcp/toko-relay/manifest.json` again.

More about the plugin's window, updates and troubleshooting: [the plugin's README](../figma-desktop-bridge/README.md).

#### Moving from Figma Desktop Bridge

From 0.6.6 the plugin has its own name, **Toko Relay**, and its own plugin ID, so Figma treats it as a new plugin rather than an update of the one you have. The server copies it to `~/.figma-console-mcp/toko-relay/` and leaves the old `~/.figma-console-mcp/plugin/` folder alone.

1. **Import the new folder, not the old one:** Plugins → Development → Import plugin from manifest…, then choose `~/.figma-console-mcp/toko-relay/manifest.json`. Re-importing `~/.figma-console-mcp/plugin/manifest.json` keeps you on the old plugin.
2. **Run Toko Relay** in your files: Plugins → Development → Toko Relay.
3. **Remove the old entry:** Plugins → Development → Manage plugins in development, then remove Figma Desktop Bridge.

Until you switch, the old plugin keeps working with the new server. Its window shows an update notice, and `figma_get_status` reports `pluginUpdateAvailable` with these steps.

#### Several AI apps at once

You can run several MCP clients at once, such as Claude Desktop and Cursor, or several Claude Code terminals. Each one starts its own server.

- Each server takes the next free port from 9223 to 9232.
- The plugin connects to every running server at once.
- Servers clear out stale servers when they start and every 5 minutes after. A server that still answers isn't treated as stale. The one exception: when all ten ports are taken, a new server stops the oldest one that has run for at least 2 minutes, to make room.
- You don't need to manage ports by hand.

### Step 4: Restart your MCP client

1. **Quit and reopen your MCP client** (Claude Code, Cursor, Windsurf, Claude Desktop…).
2. Check that it lists the `figma-console` server and its tools.

### Step 5: Test it

Try these prompts:

```
Check Figma status
```

This should show that the server is connected to Figma Desktop through the WebSocket bridge.

```
Search for button components
```

This should list components from your open Figma file.

```
Create a simple frame with a blue background
```

This should create a frame in your Figma file, which confirms that writes work.

You're all set.

---

## Local Git setup

**Best for:** people who want to choose when to update, or who want to work on the code.

**What you get:** the same 112 tools as the NPX setup. You update by pulling and rebuilding.

### Before you start

You need:

- Node.js 22 or later
- Git
- Figma Desktop
- An MCP client, such as Claude Code, Claude Desktop, Cursor or Windsurf

### Step 1: Clone and build

```bash
git clone https://github.com/muloka/figma-console-mcp.git
cd figma-console-mcp
npm ci
npm run build:local
```

### Step 2: Get a Figma token

Optional. Same as [Step 1 of the NPX setup](#step-1-get-your-figma-token).

### Step 3: Configure your MCP client

#### Claude Code (CLI)

**Option A: one command**

```bash
claude mcp add figma-console -s user -e FIGMA_ACCESS_TOKEN=figd_YOUR_TOKEN_HERE -- node /absolute/path/to/figma-console-mcp/dist/local.js
```

**Option B: edit the config file**

- **macOS / Linux:** `~/.claude.json`
- **Windows:** `%USERPROFILE%\.claude.json`

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "node",
      "args": ["/absolute/path/to/figma-console-mcp/dist/local.js"],
      "env": {
        "FIGMA_ACCESS_TOKEN": "figd_YOUR_TOKEN_HERE"
      }
    }
  }
}
```

#### Other MCP clients (Cursor, Windsurf, Claude Desktop…)

Edit your client's MCP config file:

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "node",
      "args": ["/absolute/path/to/figma-console-mcp/dist/local.js"],
      "env": {
        "FIGMA_ACCESS_TOKEN": "figd_YOUR_TOKEN_HERE"
      }
    }
  }
}
```

- Replace `/absolute/path/to/figma-console-mcp` with the folder you cloned into.
- Use forward slashes `/`, even on Windows.

### Step 4: Connect to Figma Desktop

Same as [Step 3 of the NPX setup](#step-3-connect-to-figma-desktop): install the plugin and run it.

### Step 5: Restart your MCP client and test

Same as [Steps 4 and 5 of the NPX setup](#step-4-restart-your-mcp-client).

### Updating

```bash
cd figma-console-mcp
git pull
npm ci
npm run build:local
```

Then restart your MCP client.

---

## GitHub Copilot (VS Code)

GitHub Copilot supports MCP servers from VS Code 1.102.

### Before you start

- VS Code 1.102 or later
- The GitHub Copilot extension, installed and active
- Node.js 22 or later
- Optionally, a Figma personal access token ([what it's for](#step-1-get-your-figma-token))

### Quick setup (CLI)

```bash
# Put your token in an env file
echo "FIGMA_ACCESS_TOKEN=figd_YOUR_TOKEN_HERE" > ~/.figma-console-mcp.env

# Add the server
code --add-mcp '{"name":"figma-console","command":"npx","args":["-y","@muloka/figma-console-mcp@latest"],"envFile":"${userHome}/.figma-console-mcp.env"}'
```

### Manual configuration

Create `.vscode/mcp.json` in your project:

```json
{
  "servers": {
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

To keep your token out of version control, use `envFile` instead of `env`.

### Start the server

1. Open the Command Palette (**Cmd+Shift+P** / **Ctrl+Shift+P**).
2. Run **MCP: List Servers**.
3. Click **figma-console** to start it.
4. If VS Code asks whether to trust the server, click **Allow**.

---

## OpenAI Codex

OpenAI Codex sets up MCP servers in a settings screen instead of a JSON file. You fill in a few fields.

### Before you start

- The [OpenAI Codex desktop app](https://openai.com/codex/get-started/)
- Node.js 22 or later
- Figma Desktop
- Optionally, a Figma personal access token ([what it's for](#step-1-get-your-figma-token))

### Step 1: Add the MCP server

1. Open Codex and go to **Settings** (the gear icon in the sidebar).
2. Click **Settings** again in the submenu.
3. Select **MCP servers** in the left sidebar.
4. Click **Add MCP Server**.
5. Fill in the fields:

| Field | Value |
|---|---|
| **Server name** | `Figma Console MCP`, or any name you like |
| **Command to launch** | `npx` |
| **Arguments** | Two arguments: `-y` and `@muloka/figma-console-mcp@latest` |
| **Environment variables** | `FIGMA_ACCESS_TOKEN` = `figd_YOUR_TOKEN_HERE` |

6. Click **Save**.

The Codex screen adds arguments one at a time. Enter `-y`, click **+ Add argument**, then enter `@muloka/figma-console-mcp@latest`.

The screenshot below shows where the fields are. It was taken with upstream's package, so it shows `figma-console-mcp@latest` and an extra `ENABLE_MCP_APPS` variable. Enter the values from the table above instead.

![OpenAI Codex MCP server settings with fields for the command to launch, arguments and environment variables](images/codex-mcp-setup.jpg)

### Step 2: Connect to Figma Desktop

Same as [Step 3 of the NPX setup](#step-3-connect-to-figma-desktop): install the plugin in Figma.

### Step 3: Test it

Start a new thread in Codex and try:

```
Use the Figma Console connector to check Figma status
```

If the plugin isn't running yet, the server answers but reports that Figma Desktop isn't connected. Run the plugin in your Figma file (**Plugins → Development → Toko Relay**) and ask Codex to check again.

### Equivalent JSON config

The Codex fields match the [JSON config](#step-2-configure-your-mcp-client) that Claude Desktop, Cursor and Windsurf use.

---

## Troubleshooting

### Quick fixes

| Symptom | Likely cause | Fix |
|---|---|---|
| "Cannot connect to Figma Desktop" | The plugin isn't running | Install the plugin and run it in your Figma file |
| "FIGMA_ACCESS_TOKEN not configured" | The tool reads through Figma's REST API, and no token is set | Add a token to your config ([Step 1](#step-1-get-your-figma-token)). It starts with `figd_` |
| "Command not found: node" | Node.js isn't installed | Install Node.js 22 or later from nodejs.org |
| Tools don't appear in the MCP client | Config not loaded | Quit and reopen your MCP client |
| Port 9223 already in use | Another server, or a stale one | Nothing to do: the server takes the next free port up to 9232 and clears stale servers on start |
| WebSocket unreachable from outside a Docker container | The server binds `localhost` inside the container | Set `FIGMA_WS_HOST=0.0.0.0` in the container and publish the port to loopback only: `-p 127.0.0.1:9223:9223` |
| Plugin shows "Looking for your AI app" | The MCP server isn't running yet | Start or restart your MCP client. The plugin keeps looking every few seconds and connects on its own |
| Plugin shows "Couldn't connect" | Nothing answered after you pressed Try again or Resume | Check that your MCP client is running. Look for stale servers: `lsof -i :9223-9232 \| grep LISTEN` |
| NPX runs an old version | Cached package | Use `@muloka/figma-console-mcp@latest` |

More fixes: [Troubleshooting](troubleshooting.md).

### Node.js version

**Symptom:** the server won't start, or exits with an error as soon as it starts.

**Fix:** you need Node.js 22 or later.

```bash
node --version
# should show v22.x.x or later
```

If you use **nvm**, your MCP client may not start the Node.js version nvm selects in your terminal, because it doesn't read your shell profile. Give the client the absolute path to Node.js 22 and run a [local build](#local-git-setup):

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "/Users/yourname/.nvm/versions/node/v22.12.0/bin/node",
      "args": ["/absolute/path/to/figma-console-mcp/dist/local.js"],
      "env": {
        "FIGMA_ACCESS_TOKEN": "figd_YOUR_TOKEN_HERE"
      }
    }
  }
}
```

Replace the version in the path with the one you have installed (`ls ~/.nvm/versions/node`).

### Config file syntax errors

If your MCP client doesn't see the server:

1. **Validate your JSON**, for example with [jsonlint.com](https://jsonlint.com).
2. **Check for common mistakes:**
   - missing commas between properties
   - trailing commas, which JSON doesn't allow
   - wrong quote characters: use `"`, not `'` or smart quotes
3. **Copy the config from this guide** rather than retyping it.

### Still stuck?

1. Look through [this fork's issues](https://github.com/muloka/figma-console-mcp/issues).
2. If nothing matches, open an issue with:
   - your setup method (NPX or Local Git)
   - the exact error message
   - the output of `node --version`
   - your MCP client (Claude Desktop, Claude Code…)
   - the output of `figma_diagnose`, if the server starts

Please report problems with this fork here, not upstream.

---

## Optional: MCP Apps

MCP Apps are two interactive views, a Token Browser and a Design System Dashboard, for clients that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps). They are off by default. To turn them on, add `"ENABLE_MCP_APPS": "true"` to the `env` of your config. See [MCP Apps](mcp-apps.md).

---

## Next steps

1. **Try example prompts:** [Use cases](use-cases.md)
2. **Explore the tools:** [Tools reference](tools.md)
3. **Learn about the plugin:** [the plugin's README](../figma-desktop-bridge/README.md)
4. **Check what data goes where:** [Security and privacy](security.md)

## Support

Report bugs and ask for features in [this fork's issue tracker](https://github.com/muloka/figma-console-mcp/issues).
