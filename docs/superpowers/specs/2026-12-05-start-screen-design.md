# A friendlier start screen (0.6.8)

**Size:** a small change. It follows [Friendly terminal startup](2026-12-05-friendly-startup-design.md) and lands in 0.6.8, on top of the release commit already pushed, before 0.6.8 is published.

## Why

The main user is a Figma designer, usually on a Mac, who starts the server in a terminal and leaves it open. Today's screen still reads like a developer's:

- The import steps ("First time? …") show on every start, even with Toko Relay connected in three files. They take up most of the screen, and seeing them every time suggests re-importing every time.
- Words like "MCP" and `http://localhost:3334/mcp` mean nothing to the designer. "Leave this window open", the instruction that matters most, is tacked onto the end of the URL line.
- Nothing says when Toko Relay needs an update. Only the AI is told, through `figma_get_status`.
- Nothing says when Toko Relay isn't running, or that it may need importing again.
- Closing a file prints a red-looking ✗, and the designer's font draws ✓ as √.

## Goals

- Colors that match the terminal's theme.
- The import steps show only when they're needed: the first time, and when Toko Relay needs an update.
- An update gets its own alert, at start and when an out-of-date Toko Relay connects.
- If Toko Relay doesn't connect soon after start, a reminder says to run it and, if it isn't in the menu, to import it again.
- Keep the Command+Shift+G tip (Mac only) wherever the path appears.
- Compact, with line breaks used wisely (see Layout).

## Non-goals

- No change when an AI app starts the server. Its logs stay as they are, without colors.
- No change to the plugin, `--print-path` or any tool.

## Anti-goals

- Steps on every start that suggest re-importing every time.
- Dense lines that pack several instructions together.
- Colors that clash with the designer's theme, or escape codes in a log file.
- Nothing written to stdout. It carries the MCP protocol.

## Approaches

1. **Remember the Toko Relay version that last connected** (picked, with the user's addition that it must alert on updates). The server saves it in a small file. At start it compares that version with the one it ships.
2. **Always show the full steps**, restyled. Rejected: they'd suggest re-importing every time.
3. **Always show one line.** Rejected: too thin for the first time.

## Design

The text blocks below are the reference for wording and spacing. They match the color mockup the user reviewed, line for line.

### Layout

- **One idea per line.** A menu path gets its own line, under the sentence that leads into it.
- **The path:** the manifest path is on its own line. The hidden-folder tip goes directly under it, dimmed, in parentheses.
- **Blank lines:** one between numbered steps on the start screen, and one before and after any alert that runs over several lines. One-line messages (connected, disconnected, "needs the same update") follow one another with no blank lines between them.
- **Width:** lines stay under 80 columns, except for the path and long file names.

### Colors

- **Which colors:** only the terminal's named colors (green, yellow, cyan) plus bold and dim. The theme decides how they look.
- **When:** only when stderr shows colors (`process.stderr.hasColors()`), which follows `NO_COLOR`, `FORCE_COLOR` and `TERM=dumb`. Without colors, the text and layout stay the same.
- **Usage:**
  - green ● and bold for the title, dim for the version
  - bold for menu paths and headings
  - cyan for the path
  - dim for the tip, the AI-app address, "Waiting for Toko Relay…" and disconnects
  - yellow for ▲ and its heading
- **No new package.**

### What gets remembered

- **The file:** `~/.figma-console-mcp/toko-relay-seen.json`. It holds both numbers Toko Relay reports when it connects, under the names it sends them, for example `{ "pluginVersion": "1.36.0", "forkPluginRevision": 3 }`.
- **The comparison:** `computePluginUpdateAvailable` with both numbers, against the version and revision the server ships. That's the check `figma_get_status` already uses.
- **When it's written:** each time a file connects, in any mode, including when an AI app started the server. It's rewritten only when the numbers change.
- **Failures:** a write that fails is ignored. A record that's missing or unreadable counts as "never connected".

### The start screen

Every start begins with:

```
● Figma Console is running  0.6.8
  Keep this window open while you work.

```

Then one of three middles.

**No record (first time, or a new computer):**

```
  New to Toko Relay? Set it up once, in Figma Desktop:

  1. Plugins → Development → Import plugin from manifest…

  2. Pick this file:
     /Users/you/.figma-console-mcp/toko-relay/manifest.json
     (The folder is hidden: press Command+Shift+G and paste the path.)

  3. In each file you want to use, choose
     Plugins → Development → Toko Relay
```

**The recorded version or revision is older than the shipped one:**

```
  ▲ Toko Relay has an update. Import it again, once, in Figma Desktop:

  1. Plugins → Development → Import plugin from manifest…

  2. Pick the same file as before:
     /Users/you/.figma-console-mcp/toko-relay/manifest.json
     (The folder is hidden: press Command+Shift+G and paste the path.)

  3. Close Toko Relay wherever it's open, then run it again:
     Plugins → Development → Toko Relay
```

**Up to date (every other start):**

```
  In each file you want to use, choose
  Plugins → Development → Toko Relay
```

Every start ends with the following. The address line appears only when `MCP_HTTP_PORT` is set.

```

  AI apps connect at http://localhost:3334/mcp

  Waiting for Toko Relay…
```

The hidden-folder line appears only on macOS.

### While it runs

```
  ● Connected: Untitled
  ● Connected: thrash-1
  ○ Disconnected: thrash-1

  ▲ Toko Relay in “Untitled” needs an update. Import it again, once:

    1. Plugins → Development → Import plugin from manifest…
    2. Pick the same file as before:
       /Users/you/.figma-console-mcp/toko-relay/manifest.json
       (The folder is hidden: press Command+Shift+G and paste the path.)
    3. Close Toko Relay in “Untitled” and run it again.

  ● Connected: RequestReady: faster software access requests
  ▲ Toko Relay in “RequestReady: faster software access requests” needs the same update.
```

- An out-of-date Toko Relay is one whose connection reports `pluginUpdateAvailable`. Its alert follows its "Connected" line.
- **When the steps show:** the first update alert in a run gets the steps, with a blank line before and after. Later ones get one line.

### If Toko Relay doesn't connect

- **When:** 20 s after start with no file connected, the screen prints a reminder, once per run. The timing comes from Toko Relay itself, which checks for servers every 3 s while it has no connection and every 10 s once it has one. So a Toko Relay that's already running, even one connected to another server, connects well within 20 s.
- **Not after disconnects:** a reminder doesn't follow when the last file disconnects later in the run. Closing Figma at the end of the day shouldn't produce a nag.

**Up to date:**

```

  ▲ Toko Relay hasn't connected yet.

    In Figma Desktop, open a file and choose
    Plugins → Development → Toko Relay

    Not in the menu, or still not connecting? Import it again:
    Plugins → Development → Import plugin from manifest…, then pick
    /Users/you/.figma-console-mcp/toko-relay/manifest.json
    (The folder is hidden: press Command+Shift+G and paste the path.)

```

**No record, or an update:** the steps are already on screen, so the reminder points to them.

```

  ▲ Toko Relay hasn't connected yet. Follow the steps above.

```

- The server can't tell "Figma isn't open" from "Toko Relay isn't running", so the reminder covers both.
- No reminder when the plugin connection couldn't start at all, for example with every port taken. The warning printed at start already says what failed.

## Calls I made (correct any)

- **The title is "Figma Console"**, without "MCP".
- **No everyday path line.** First starts and updates each get their own steps. An import line on every start would suggest re-importing every time. The "hasn't connected yet" reminder carries the path for the case where Toko Relay has gone missing from the menu.
- **Existing users get the first-time steps once.** Someone upgrading to 0.6.8 has no record yet, so their first start shows the "New to Toko Relay?" steps. Its "New to" wording lets them skip them. Their first connection writes the record.
- **Wording:** "Disconnected" stays, dimmed rather than marked ✗. It's accurate whether a file was closed or the connection dropped.
- **Release notes:** the 0.6.8 bullet and the README line about the terminal summary are updated to match.

## Left to the builder

- Where the record is read and written. One small module, with the home folder passed in, like `pluginImportDir(home)`, keeps it testable.
- How `fileConnected` gets `pluginUpdateAvailable` and the version: from the event payload or from the client's `fileInfo`.
- How the styling helpers are shaped, as long as no escape codes are written without color support.
- How the 20 s reminder timer is wired. It must be unref'd so it never keeps the process alive, and cleared on shutdown.
