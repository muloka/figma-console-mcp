# Available Tools - Detailed Documentation

This guide provides detailed documentation for each tool, including when to use them and best practices.

> **Note:** Local Mode (NPX/Git) provides **95 tools** with full read/write capabilities and real-time monitoring.

## Quick Reference

| Category | Tool | Purpose |
|----------|------|---------|
| **🧭 Navigation** | `figma_navigate` | Open a Figma URL and start monitoring |
| | `figma_get_status` | Check browser and monitoring status |
| | `figma_reconnect` | Reconnect to Figma Desktop |
| **📋 Console** | `figma_get_console_logs` | Retrieve console logs with filters |
| | `figma_watch_console` | Stream logs in real-time |
| | `figma_clear_console` | Clear log buffer |
| **🔍 Debugging** | `figma_take_screenshot` | Capture UI screenshots |
| | `figma_reload_plugin` | Reload current page |
| **🔁 Token Sync** | `figma_export_tokens` | Export Figma variables to DTCG JSON + CSS (replaces Style Dictionary) |
| | `figma_import_tokens` | Push code-side token edits back to Figma (diff-aware merge) |
| **🎨 Design System** | `figma_get_variables` | Extract design tokens/variables |
| | `figma_get_styles` | Get color, text, effect styles |
| | `figma_get_text_styles` | List a file's local text styles, with their IDs and fonts |
| | `figma_get_component` | Get component data |
| | `figma_get_component_for_development` | Component + visual reference |
| | `figma_get_component_image` | Just the component image |
| | `figma_get_file_data` | File structure with verbosity control |
| | `figma_get_file_for_plugin` | File data optimized for plugins |
| | `figma_get_design_system_kit` | **Full design system in one call** (tokens, components, styles, visual specs) |
| | `figma_get_design_system_summary` | Overview of design system |
| | `figma_get_token_values` | Get variable values by mode |
| **✏️ Design Creation** | `figma_execute` | Run Figma Plugin API code |
| | `figma_create_component_set` | **Create a component set with variants in one call** — axes matrix or existing components |
| | `figma_arrange_component_set` | Organize variants with labels |
| | `figma_set_description` | Add component descriptions |
| **🧩 Slots** | `figma_create_slot` | **Add a slot to a component**; variants share one property |
| | `figma_get_slots` | List slots on a component, set, or instance |
| | `figma_append_to_slot` | **Put content in a slot** — a copy of a node, or a new one |
| | `figma_reset_slot` | Bring an instance's slot back to the main component's content |
| | `figma_add_slot_property` | Turn a frame into a slot, on a new property or an existing one |
| **🧩 Components** | `figma_search_components` | Find components by name (local + library) |
| | `figma_get_library_components` | Discover components from published libraries |
| | `figma_get_library_component_by_key` | **Resolve any component key to full props + variants + visual specs** — no library URL needed |
| | `figma_get_component_details` | Get component details |
| | `figma_instantiate_component` | Create component instance (local + library) |
| **📚 Shared Library Variables** | `figma_get_library_variables` | List variables from subscribed libraries (no Enterprise plan needed) |
| | `figma_import_library_variable` | Import a library variable into the current file |
| | `figma_add_component_property` | Add component property |
| | `figma_edit_component_property` | Edit component property |
| | `figma_delete_component_property` | Remove component property |
| **🔧 Variables** | `figma_create_variable_collection` | Create collections with modes |
| | `figma_create_variable` | Create new variables |
| | `figma_update_variable` | Update variable values |
| | `figma_rename_variable` | Rename variables |
| | `figma_delete_variable` | Delete variables |
| | `figma_delete_variable_collection` | Delete collections |
| | `figma_add_mode` | Add modes to collections |
| | `figma_rename_mode` | Rename modes |
| | `figma_batch_create_variables` | Create up to 100 variables at once |
| | `figma_batch_update_variables` | Update up to 100 variables at once |
| | `figma_setup_design_tokens` | Create collection + modes + variables in one call |
| **🔍 Design-Code Parity** | `figma_check_design_parity` | Compare Figma specs vs code implementation |
| | `figma_generate_component_doc` | Generate component documentation from Figma + code |
| **💬 Comments** | `figma_get_comments` | Get comments on a Figma file |
| | `figma_post_comment` | Post a comment, optionally pinned to a node |
| | `figma_delete_comment` | Delete a comment by ID |
| **📝 Annotations** | `figma_get_annotations` | Read annotations from nodes (with optional child traversal) |
| | `figma_set_annotations` | Write or clear annotations (plain text, markdown, pinned properties) |
| | `figma_get_annotation_categories` | List available annotation categories |
| **🔬 Deep Analysis** | `figma_get_component_for_development_deep` | Unlimited-depth component tree with resolved token names and instance refs |
| | `figma_analyze_component_set` | Variant state machine with CSS pseudo-class mappings and cross-variant diffs |
| **📐 Node Manipulation** | `figma_resize_node` | Resize a node |
| | `figma_move_node` | Move a node |
| | `figma_clone_node` | Clone a node |
| | `figma_delete_node` | Delete a node |
| | `figma_rename_node` | Rename a node |
| | `figma_set_text` | Set text content |
| | `figma_set_fills` | Set fill colors |
| | `figma_set_strokes` | Set stroke colors |
| | `figma_create_child` | Create child node |
| **🖼️ Image** | `figma_set_image_fill` | Set image fill on nodes |
| **🔍 Accessibility** | `figma_lint_design` | 9 WCAG checks, plus 5 opt-in best-practice hints |
| | `figma_audit_component_accessibility` | Deep component scorecard: states, focus, color-blind simulation |
| **📌 FigJam** | `figjam_create_sticky` | Create a sticky note |
| | `figjam_create_stickies` | Batch create up to 200 stickies |
| | `figjam_create_connector` | Connect two nodes with optional label |
| | `figjam_create_shape_with_text` | Create a labeled shape (diamond, ellipse, etc.) |
| | `figjam_create_section` | Create a section to group related content |
| | `figjam_create_table` | Create a table with cell data |
| | `figjam_create_code_block` | Create a code block |
| | `figjam_auto_arrange` | Arrange nodes in grid/row/column layout |
| | `figjam_get_board_contents` | Read all content from a FigJam board |
| | `figjam_get_connections` | Read the connection graph |
| **🕒 Version History** | `figma_get_file_versions` | List version history with author/label/timestamp metadata |
| | `figma_get_file_at_version` | Snapshot a file (or specific nodes) at a past version |
| | `figma_diff_versions` | Structured diff between two versions: page changes, component property/binding deltas |
| | `figma_get_changes_since_version` | Convenience wrapper: diff against current HEAD |
| | `figma_generate_changelog` | Markdown changelog with author enrichment, ready for release notes |
| | `figma_blame_node` | Binary-search blame walker: find when (and by whom) a property/variant was introduced |

---

## 🧭 Navigation & Status Tools

### `figma_navigate`

Switch the active Figma file target.

**Usage:**
```javascript
figma_navigate({
  url: 'https://www.figma.com/design/abc123/My-Design?node-id=1-2',
  lock: true  // optional — pin this file as the target (Local Mode)
})
```

**Local Mode:** Switches the active file among files that already have the Toko Relay plugin running. Does NOT launch a browser or open files — open the target file in Figma Desktop and run the Toko Relay plugin in it first.

**`lock` (optional, Local Mode):** Pass `lock: true` to pin the target file. Once pinned, new plugin connections, reconnects, and your own selection/page changes in *other* files will not move the command target — so an AI agent can work in one file while you work in another without writes routing to the wrong file. The pin auto-releases when the pinned file's plugin disconnects or navigates to a different file; switching to another file (or passing `lock: false`) also releases it. Use `figma_list_open_files` to check the current `targetLocked` state before a write batch.

**Returns:**
- Navigation status
- Current URL
- Connection or monitoring status
- `locked` — whether the target is now pinned (Local Mode)

---

### `figma_get_status`

Check connection and monitoring status. **In local mode, validates WebSocket transport connectivity and shows connection state.**

**Usage:**
```javascript
figma_get_status()
```

**Returns:**
- **Setup validation**:
  - `setup.valid` - Whether the WebSocket transport is available
  - `setup.message` - Human-readable status
  - `setup.transport` - Transport status (`websocket` or `none`)
  - `setup.setupInstructions` - Step-by-step setup guide (if no transport available)
  - `setup.ai_instruction` - Guidance for AI assistants
- Browser connection status
- Console monitoring active/inactive
- Current URL (if navigated)
- Number of captured console logs

**Example Response (Local Mode - WebSocket Connected):**
```json
{
  "mode": "local",
  "setup": {
    "valid": true,
    "message": "✅ Connected to Figma Desktop via WebSocket Bridge"
  }
}
```

**Example Response (Local Mode - No Transport):**
```json
{
  "mode": "local",
  "setup": {
    "valid": false,
    "message": "❌ No connection to Figma Desktop",
    "setupInstructions": {
      "instructions": "Open the Toko Relay plugin in Figma (Plugins → Development → Toko Relay (formerly Figma Desktop Bridge)). No special launch flags needed. Plugin manifest: /Users/you/.figma-console-mcp/toko-relay/manifest.json"
    }
  }
}
```

**Best Practice:**
- Call this tool first when starting a session in local mode
- If `setup.valid` is false, guide user to install and run the Toko Relay plugin

---

## 📋 Console Tools (Plugin Debugging)

### `figma_get_console_logs`

> **💡 Plugin Developers in Local Mode**: This tool works immediately - no navigation required!
> Just check logs, run your plugin in Figma Desktop, check logs again. All `[Main]`, `[Swapper]`, etc. plugin logs appear instantly.

Retrieve console logs with filters.

**Usage:**
```javascript
figma_get_console_logs({
  count: 50,           // Number of logs to retrieve (default: 100)
  level: 'error',      // Filter by level: 'log', 'info', 'warn', 'error', 'debug', 'all'
  since: 1234567890    // Unix timestamp (ms) - only logs after this time
})
```

**Parameters:**
- `count` (optional): Number of recent logs to retrieve (default: 100)
- `level` (optional): Filter by log level (default: 'all')
- `since` (optional): Unix timestamp in milliseconds - only logs after this time

**Returns:**
- Array of console log entries with:
  - `timestamp`: Unix timestamp (ms)
  - `level`: 'log', 'info', 'warn', 'error', 'debug'
  - `message`: The log message
  - `args`: Additional arguments passed to console method
  - `stackTrace`: Stack trace (for errors)

**Example:**
```javascript
// Get last 20 error logs
figma_get_console_logs({ count: 20, level: 'error' })

// Get all logs from last 30 seconds
const thirtySecondsAgo = Date.now() - (30 * 1000);
figma_get_console_logs({ since: thirtySecondsAgo })
```

---

### `figma_watch_console`

Stream console logs in real-time for a specified duration.

**Usage:**
```javascript
figma_watch_console({
  duration: 30,        // Watch for 30 seconds (default: 30, max: 300)
  level: 'all'         // Filter by level (default: 'all')
})
```

**Parameters:**
- `duration` (optional): How long to watch in seconds (default: 30, max: 300)
- `level` (optional): Filter by log level (default: 'all')

**Returns:**
- Real-time stream of console logs captured during the watch period
- Summary of total logs captured by level

**Use case:** Perfect for monitoring console output while you test your plugin manually.

---

### `figma_clear_console`

Clear the console log buffer.

**Usage:**
```javascript
figma_clear_console()
```

**Returns:**
- Confirmation of buffer cleared
- Number of logs that were cleared

---

## 🔍 Debugging Tools

### `figma_take_screenshot`

Export an image of a layer or of the page. It uses the plugin when it's connected, and the REST API otherwise.

**Usage:**
```javascript
figma_take_screenshot({
  nodeId: '123:456',   // Optional: which layer
  scale: 2,            // 0.5 to 4 through the plugin, 0.01 to 4 through the REST API (default: 2)
  format: 'png'        // 'png', 'jpg', 'svg' or 'pdf' (default: 'png')
})
```

**Parameters:**
- `nodeId` (optional): The layer to export. Left out, it's the one the open file's URL points to, or else the page. The REST API can't export a page this way: it needs one of the first two.
- `scale` (optional): Image scale (default: 2). Through the plugin, a scale below 0.5 is raised to 0.5, and a large layer gets a smaller scale, so that a PNG or JPG is at most 1568 px on its longest side. The REST API takes 0.01 to 4.
- `format` (optional): `'png'` (default), `'jpg'`, `'svg'` or `'pdf'`. PDF always goes through the REST API.
- `fileKey` (optional): Capture from this connected file instead of the active one. A node that isn't in the file gets a clear error, not a 10 s connection error. `figma_capture_screenshot` takes `fileKey` the same way. With a `fileKey`, `figma_take_screenshot` can still render that same file through the REST API when a token is set and the plugin fails (or for PDF); it never renders the active file.

**Returns:**
- The image, with its scale, format and size
- `warnings`, when the layer isn't drawn

**A blank image:** *Fork addition, from plugin revision 5.* Figma exports a layer that's hidden, or inside something hidden or at 0 opacity, as a blank image and calls that a success. The reply then has a warning that names what hides it: `"Badge" (1:2) is inside "Card" (1:1), which is hidden, so the image is blank.` When nothing above the layer explains why Figma draws nothing for it, the warning says the image may be blank. `figma_capture_screenshot` warns in the same way.

---

### `figma_reload_plugin`

Reload the current Figma page.

**Usage:**
```javascript
figma_reload_plugin({
  clearConsole: true   // Clear console logs before reload (default: true)
})
```

**Returns:**
- Reload status
- New page URL (if changed)

---

## 🔁 Token Sync Tools

Bidirectional design token synchronization between Figma variables and your codebase — replaces Style Dictionary and Tokens Studio's export pipeline for popular styling methods.

The canonical pivot format is **DTCG JSON** (W3C Design Tokens Community Group spec), in your choice of dialect: the legacy hex-string form (default) or the DTCG 2025.10 object form. All ten output formats listed below are fully implemented. Import applies the complete diff plan back to Figma — value updates, creates, renames, alias writes, and (under `replace`) deletes.

### `figma_export_tokens`

Export Figma variables to design token files in your codebase. Pulls every variable across every collection and mode, normalizes to the internal token model, and fans out to one or more output formats.

**Which file it reads:** one file per call, `fileKey` if given, else `tokens.config.json`'s `figmaFile`, else the file active when the call starts. If that file's plugin isn't connected, the call is refused; it never reads another file. DTCG output records the file it was read from in `$extensions["figma-console-mcp"].figmaFileKey`, and the reply names it in `file`. See [Targeting a file](#targeting-a-file-filekey).

**Opacity type:** a `FLOAT` the opacity rule picks exports as a plain number, the percent Figma stores (40, not 0.4). The rule picks scopes limited to `OPACITY` or `COLOR_OPACITY`, a composed colour's opacity part, or, with no specific scopes, a name containing "opacity" or "alpha".

**Usage (zero-arg with `tokens.config.json`):**

```
figma_export_tokens()
```

**Usage (explicit format):**

```javascript
figma_export_tokens({
  format: "dtcg",
  outputPath: "src/styles/tokens",
  splitByMode: true,
  splitByCollection: true,
  prefix: "ds-"
})
```

**Output formats:**

| Format | Notes |
|---|---|
| `dtcg` | W3C Design Tokens Community Group standard JSON. Canonical pivot format. Round-trip safe via `$extensions["figma-console-mcp"]` (Figma variable IDs preserved across sync). Dialect selectable via `dtcgDialect` (see below). |
| `css-vars` | CSS custom properties. `:root { ... }` blocks with mode-aware selectors (`.dark`, `[data-theme="..."]`). Composite typography expands to primitive vars. |
| `tailwind-v4` | Tailwind v4 `@theme inline { ... }` block. Token-to-namespace mapping generates utility classes (`bg-primary`, `text-foreground`, `rounded-lg`, etc.). |
| `tailwind-v3` | `module.exports = { colors: ... }` grouped under Tailwind v3 theme keys (`colors`, `spacing`, `fontFamily`, `borderRadius`). Spread into `tailwind.config.js`'s `theme.extend`. |
| `scss` | `$var: value;` SCSS variables. Multi-mode tokens emit a primary `$var` plus a `$var--modes` SCSS map for runtime `map-get` access. |
| `ts-module` | `export const tokens = { ... } as const` with derived `type Tokens = typeof tokens`. Multi-mode tokens emit as `{ Light: ..., Dark: ... }` objects. |
| `json-flat` | Flat key-value JSON (`{"ds-color-primary": "#4085F2"}`). Non-primary modes get a `--<mode>` suffix on keys. For custom build scripts. |
| `json-nested` | Nested object JSON mirroring the token path tree. Multi-mode tokens emit as mode-keyed sub-objects. Alphabetical key ordering. |
| `style-dictionary-v3` | Style Dictionary v3 bare-key source format (`{value, type, comment}` — no `$` prefix). Back-compat for existing SD users. |
| `tokens-studio` | Tokens Studio for Figma's multi-file layout: `$themes.json` + `$metadata.json` + per-set files (e.g. `theme/light.json`, `theme/dark.json`). Preserves Figma collection/mode bindings for round-trip with the TS plugin. |

**DTCG dialect (`dtcgDialect`):**

| Value | Behavior |
|---|---|
| `"legacy"` (default) | Hex-string colors (`"#4085F2"`), bare-number dimensions. Byte-identical to prior releases — maximum compatibility with Style Dictionary v4 and Tokens Studio. |
| `"2025"` | DTCG 2025.10 object forms: colors as `{ colorSpace: "srgb", components, alpha, hex }` (built from Figma's full-precision floats, not re-derived from quantized hex) and dimensions as `{ value, unit: "px" }`. For Style Dictionary v5+ and other 2025.10-aware toolchains. |

Import accepts **both** dialects unconditionally — no flag needed on `figma_import_tokens`, and mixed-dialect token files diff correctly (object colors compare equal to their hex equivalents, `{ value: 16, unit: "px" }` equals `16`).

**Write safety:** Export *replaces* each target file's contents with what it read from Figma; it doesn't merge token by token. Every check below runs before the first write, for `strategy: "dry-run"` too, and a refusal leaves every file as it was.

- **Refused under any strategy:** a `collectionIds` entry the file doesn't have (the error lists the collections it does have); an export with no tokens, or a collection with no values in the requested `modes` (returned inline, these two are warnings instead); two outputs with the same destination, such as a config `filename` together with `splitByMode`; and a destination something is in the way of, such as a regular file where `outputPath`, `source.dir` or `generated.dir` needs a folder, or a folder where the file goes.
- **Refused unless `strategy: "replace"`,** which overrides these checks on existing files: overwriting an existing file that can't be read; an existing file at a file `outputPath` that isn't empty, a DTCG token file or one this server exported (CSS, SCSS, Tailwind and TypeScript exports start with a "Generated by figma-console-mcp" comment, but the other JSON formats carry no such mark (DTCG is recognised by its tokens), so writing one again over its own file needs `replace`); a DTCG file that isn't valid JSON, or that output in another format (CSS, JSON, any format but `dtcg`) would replace; a DTCG file exported from a different Figma file (keys compare exactly, so a branch and its main file are different files); and a DTCG file holding tokens this export doesn't manage, such as tokens added by hand or from collections it didn't export. A split-by-collection file speaks only for its own collection.

A variable deleted in Figma drops out of the file as normal. Only DTCG files record the Figma file they came from (`figmaFileKey` in the root `$extensions`), so CSS, SCSS and the other text formats aren't checked for it. Neither is a DTCG file that records none: one exported before 0.6.11 without a pinned `figmaFile`, or one made by hand. Tokens it shares with this export are overwritten with this file's values, so before exporting over one, make sure the export reads the Figma file it came from: pass `fileKey`, or pin `figmaFile` in tokens.config.json. That export records the file, and later exports are checked. A dry-run reply gives each output's `wouldWriteTo`.

**Round-trip safety:** Every exported token carries its Figma `variableId` and `collectionId` in DTCG `$extensions["figma-console-mcp"]`. A token renamed in the file is matched to its variable by that ID when it has no path match, the variable is in the collection the token set is named after, and its type still fits (see Match priority), so a rename doesn't create a duplicate; import trusts the IDs only in the Figma file the token file was exported from, or from a file that records none. Also stamps `lastSyncedValue` (per-mode snapshot) and `lastSyncedAt` so two-sided conflicts can be detected on import, plus variable `scopes` (omitted when they're the default, `["ALL_SCOPES"]`, and written as `[]` for a variable in no picker) and per-platform `codeSyntax` so metadata survives the round-trip.

**Cross-library aliases:** Variables that reference targets in a published library (not in this file's local variable set) get stamped with `{__library:VariableID:...}` references — the original Figma ID is preserved for round-trip. CSS formatters emit a comment for skipped tokens with the original library variable ID, so you can see exactly what's missing and decide how to handle it. A token that aliases a skipped token, directly or along a chain, is skipped the same way, and its comment names the library variable at the chain's root. Style Dictionary and Tokens Studio leave such a token out, with a warning.

---

### `figma_import_tokens`

Push code-side token edits back to Figma. Parses any supported source format, diffs against current Figma state, and applies only the deltas via the Plugin API.

**Which file it changes:** one file per call, `fileKey` if given, else `tokens.config.json`'s `figmaFile`, else the file active when the call starts. The read and every create, update and delete go to that file. If its plugin isn't connected, the call is refused before anything is written; it never falls back to another file. The reply names the file in `file`. See [Targeting a file](#targeting-a-file-filekey).

**Usage (zero-arg with `tokens.config.json`):**

```
figma_import_tokens()
```

**Usage (inline payload):**

```javascript
figma_import_tokens({
  format: "dtcg",
  payload: "{ \"color\": { \"primary\": { \"$type\": \"color\", \"$value\": \"#FF00AA\" } } }",
  strategy: "dry-run"   // preview first
})
```

**Strategies:**

| Strategy | Behavior |
|---|---|
| `merge` | Default. Apply only the values that changed, mode by mode, and keep the Figma edits the token files didn't make (see **Conflict handling**). Figma-only variables are preserved. |
| `replace` | The token files win. Writes their values over any Figma edits made since the last export, without comparing with it (`onConflict` is ignored, `sync` is `null`, and the reply warns). Also deletes Figma variables the token files don't contain, but only inside the collections the token files name (a set with at least one token). Variables in other collections are left alone, and the reply warns which. Destructive — requires explicit `replace`, never the default. |
| `dry-run` | Compute the diff plan, return it, do not mutate Figma. |

**Refusals:** each is an error that says nothing was imported, written or changed, before anything is written.

- `collectionMapping` or `modeMapping` is given with entries (an empty `{}` is ignored). Neither is supported yet; name the token sets and modes after Figma's.
- A `payload` that's empty or only whitespace, or `files: []`. A source that's given but empty never falls back to the config's source folder.
- The config's source folder has no file matching `source.pattern`. The error names up to five JSON files found there.
- The files produce 0 tokens.
- A token set with tokens whose name two or more live collections share, under any strategy, a dry run included. Figma lets collections share a name, and tokens are matched to a collection by name, so rename all but one.
- A token set with tokens whose recorded `figmaCollectionId` names a collection with another name than the set's, under any strategy, a dry run included. The import can't tell a set that is the collection its id names (renamed in Figma, or with an out-of-date `originalName`) from a copy of it, and importing a copy would overwrite that collection. Each refused set gets the fixes that apply to it. If it may be the same collection, change the set's `originalName` to the collection's name in the token files (a set with no `originalName` is named by its key, so add one), or rename the collection in Figma. If it's a copy, delete its `figmaCollectionId` from the token files: it then imports into the collection with its name, or a new one. Its tokens still carry the original's last-export values (`lastSyncedValue`), so in an existing collection a token you didn't change in the copy reads as a Figma edit and keeps the collection's value (listed in `sync.figmaEditsKept`), and one you did change may read as a conflict. To write the copy's values, delete those `lastSyncedValue` entries too, or import with `strategy: "replace"`, which also deletes that collection's variables the copy doesn't have. A set is certainly a copy when another set in the import is named after the recorded collection, and then only that fix is given.

`merge` is the default strategy and it writes. To preview, pass `dryRun: true` (or `strategy: "dry-run"`).

**Match priority** (how a code-side token gets paired to a Figma variable): exact token path first; a token with no path match is a rename of the variable its recorded variableId names, when the token file was exported from this Figma file or records no file, that variable is in the collection the token set is named after, and its type fits the token's; otherwise it's a new token, and the reply warns.

1. **Token path** (e.g. `color.primary`, in the collection the token set is named after).
2. **Recorded variable ID** in `$extensions["figma-console-mcp"].variableId`, for a token with no path match, when that variable is in the collection the token set is named after and its type fits the token's. It survives renames in code. A recorded ID copied from another collection's token, or kept after the token's type changed, doesn't pair: the token is created, and the reply warns.

A token file's recorded IDs and last-export values count only when its `figmaFileKey` is the file being written to, or when it records none (a hand-written file, or one exported before 0.6.11 without a pinned `figmaFile`); a branch and its main file are different files. From any other file they're ignored, and the reply lists the file in `recordsIgnored` and warns. Such a file's aliases to library variables (`{__library:…}`) aren't written either, and the reply lists them. A token set whose recorded collection id names a collection with another name is refused before anything is written, with the fix for a renamed collection and the fix for a copied set.

**Conflict handling:** a `merge` import, and its dry-run, compare each token's value in each mode three ways: the token file's, the value the file recorded at its last export (`lastSyncedValue`), and Figma's. A token renamed in the file is compared with the variable its recorded `variableId` names, so a rename lands without writing an old value over a Figma edit.

- **Changed only in Figma** (the file's value is the recorded one): kept, and listed in `sync.figmaEditsKept`.
- **Changed only in the file** (Figma's value is the recorded one): written. **Changed the same way on both sides:** nothing to write.
- **Changed differently on both sides:** a conflict, listed in `sync.conflicts` with its `file`, `lastExport` and `figma` values. `onConflict` settles it: the call's value, else `tokens.config.json`'s `conflictResolution`, else `ask`.
  - `ask` (default): nothing is written, creates included. The reply is an error (`success: false`, `mode: "conflicts"`) that lists every conflict and still carries the plan.
  - `figma-wins`: Figma's value stays in each conflicting mode, and the token's other changes are applied. `sync.resolved` says `"figma-wins"`.
  - `code-wins`: the file's value is written. `sync.resolved` says `"code-wins"`.
  - `skip`: each conflicting token is left whole (values, rename, scopes, code syntax), listed in `sync.skippedTokens`, and the rest is applied.
- **No recorded value** for a mode (a hand-written file, or one exported from another Figma file): the file wins, and `sync.withoutRecord` counts those tokens.
- **A mode the file leaves out** is left as Figma has it, and an update writes only the modes whose value differs from Figma's.

A dry-run lists the conflicts without stopping. Its plan leaves them out under `ask` and `figma-wins`, leaves each conflicting token out whole under `skip`, and has the file's values under `code-wins`. The record changes only on export, so until the next export a value an import wrote counts as a Figma change: a Figma edit to it, or a new edit to it in the file, reads as a conflict, and a file reverted to its last-export value reads as a Figma edit and is kept. To use a file's value anyway, set it with figma_update_variable. Export refreshes the records, but it replaces the token files' values with Figma's, so export first only when the files hold no edits you haven't imported. `replace` doesn't compare: it writes the files' values over any Figma edits.

**Opacity:** Figma reads a `FLOAT` bound to opacity as a percent. For a `FLOAT` the opacity rule picks (see `figma_export_tokens`), judged by the scopes the variable will have after the import:

- a number from 0 to 1 is read as a fraction and written as a percent (0.4 → 40, 1 → 100);
- `"40%"` is written as 40;
- a number above 1 is already a percent;
- a number written as a string, such as `"0.4"`, is written as it is.

A mode whose value is still the one its file recorded at its last export isn't converted. So a variable at 0.5% that is exported and imported back stays at 0.5%. The reply's `opacityConverted` lists each converted value (`path`, `mode`, `from`, `to`), and a warning counts them. It lists what was read as a fraction, not what was written: a converted value can still match Figma, or be held back by a conflict.

**What the apply phase does:**

- ✅ `toUpdate` (value changes on existing variables): applied via the plugin bridge (`figma.variables.setValueForMode`). Multi-mode supported. Renames matched by round-trip variable ID apply as name changes on the existing variable — a token-path rename never becomes a create+delete pair. `scopes` and `codeSyntax` metadata changes apply too (a code-side absent field means "no opinion" and never resets Figma metadata). `scopes: []` shows a variable in no picker and is written as `[]`; `["ALL_SCOPES"]` is the default, and the only scoping a BOOLEAN variable accepts.
- ✅ `toCreate` (new variables and collections): missing collections are created with their full mode lists; missing variables are created with inferred or round-trip-recorded types, values set across all modes in dependency order — literal values first, alias values in a second pass so their targets exist. TIMING/EASING tokens are skipped with a clear warning (the Plugin API cannot create those types).
- ✅ Alias updates (code-side `{color.primary}` references): written as real `{ type: "VARIABLE_ALIAS", id }` values. Resolver priority: just-created variable → live Figma snapshot → pending in this batch → recorded `$extensions` variable ID, only in a token file exported from this Figma file. Unresolvable references are skipped with a warning.
- ✅ `toDelete` (Figma-only variables): applied **only** under `strategy: "replace"`, and announced loudly in the response. The default `merge` strategy reports them without deleting.

Partial-success semantics throughout — per-variable errors don't fail the batch; results are returned in `applyResult.errors[]`, each with its `phase` and, where known, its token `key`, `variableId` and `modeId`. A created variable none of whose values could be set counts as failed, and its id is in `applyResult.createdButFailed`. An update that failed after some of its writes landed counts as partly applied, in `applyResult.partlyApplied` rather than `failed`, and its error's `landed` says which landed: `renamed`, the `modes` whose value was set, `scopes`, and the `codeSyntax` platforms set or removed. When nothing else was written and something failed, the reply has `success: false` and the tool result is flagged `isError: true`. `applyResult.newCollections` lists the collections the import created, with their ids. When a new collection's modes fail, the import removes the collection again. If that removal fails too, `applyResult.rollbackFailed` lists the collection with its `name`, `id` and the removal's `error`, and `applyNote` says to check that it holds no variables and delete it with `figma_delete_variable_collection` before importing again. `applyResult.timedOut` is `true` when the plugin timed out. A value that failed on a variable the import created is listed in `applyResult.errors` too: straight after that variable's own error when it counts as failed, and after the failures that are counted when it counts as created. If a plugin call times out or gets no answer (the plugin disconnected, say), the import stops there: no later phase runs, and the delete phase stops at that delete. The reply keeps what the earlier phases did, `applyNote` says what stopped it, and `applyResult.notRun` lists the `phases` that didn't run and the `deletes` that weren't attempted, none of them counted as failed. The write it was waiting on may still land, so run a dry run to see what's left. A failure the plugin answered, such as a script error or a missing variable, stops nothing, with one exception: under `replace`, the delete phase doesn't run once a create or update has failed, even in one mode, so a variable the token files moved or retyped isn't deleted before its replacement exists. Nothing is deleted, `applyResult.notRun` lists the deletes, `applyNote` says why, and running the import again once the failures are fixed finishes them. A replacement the Plugin API can't create at all, a Timing or Easing token, never lands, so `replace` keeps the variable whose id that token records, with a warning. To delete it, remove the token's recorded `variableId`, or give the token a type Figma can create.

---

## 🎨 Design System Tools

> **⚠️ Most tools in this section need `FIGMA_ACCESS_TOKEN`** in your MCP client: `figma_get_styles`, `figma_get_component_for_development`, `figma_get_component_image`, `figma_get_file_data` and `figma_get_file_for_plugin` read through Figma's REST API. `figma_get_variables` and `figma_get_component` read through the plugin first and work without one, except `figma_get_component`'s `format: "reconstruction"`, which reads the REST node tree.
>
> To create one, see [Step 1 of the Setup guide](setup.md#step-1-get-your-figma-token).

### `figma_get_variables`

Extract design tokens/variables from a Figma file. Supports both main files and branches.

**Usage:**
```javascript
figma_get_variables({
  fileUrl: 'https://figma.com/design/abc123',
  includePublished: true,                        // Include published library variables
  enrich: true,                                  // Add CSS/Tailwind exports
  export_formats: ['css', 'tailwind', 'sass'],   // Export formats
  include_usage: true,                           // Show where variables are used
  include_dependencies: true                     // Show variable dependencies
})
```

**Branch Support:**

The tool automatically detects and handles Figma branch URLs in both formats:

```javascript
// Path-based branch URL
figma_get_variables({
  fileUrl: 'https://figma.com/design/abc123/branch/xyz789/My-File'
})

// Query-based branch URL
figma_get_variables({
  fileUrl: 'https://figma.com/design/abc123/My-File?branch-id=xyz789'
})
```

**Auto-Detection:** If you've navigated to a file using `figma_navigate`, you can omit `fileUrl` entirely:

```javascript
// First navigate to the branch
figma_navigate({ url: 'https://figma.com/design/abc123/branch/xyz789/My-File' })

// Then get variables from the current file
figma_get_variables({ refreshCache: true })
```

**Parameters:**
- `fileUrl` (optional): Figma file URL - supports main files and branches (uses current if navigated)
- `includePublished` (optional): Include published variables (default: true)
- `enrich` (optional): Add exports and usage analysis (default: false)
- `export_formats` (optional): Code formats to generate
- `include_usage` (optional): Include usage in styles/components
- `include_dependencies` (optional): Include dependency graph
- `mode` (optional, with `format: 'filtered'`): Keep only the variables that have a value in this mode, looked up in each variable's own collection. A mode ID matches only the mode with that ID. A name matches a mode's exact name first, then its name ignoring case, then part of its name. Variables whose collection has no such mode, or no value in it, are left out. At `verbosity: 'standard'`, each variable returns only that mode's value, with the mode in `selectedMode`
- `resolveAliases` (optional): Resolve aliases to final values in each variable's `resolvedValuesByMode`, one entry per mode of its own collection. An alias into another collection reads the mode `resolveModes` pins, or else that collection's default mode, and the response's `aliasModes` names the mode each such multi-mode collection was read in, as `{ mode, source, collectionId }`. `aliasModes` is keyed by collection name, or by collection ID when two collections share the name
- `refreshCache` (optional): Force fresh data fetch, bypassing cache

**Returns:**
- Variable collections
- Variables with modes and values
- Summary statistics
- Export code (if `enrich: true`)
- Usage information (if `include_usage: true`)
- Branch info (when using branch URL): `fileKey`, `branchId`, `isBranch`

**Note:** Figma Variables API requires Enterprise plan. If unavailable, the tool automatically falls back to Styles API or console-based extraction.

---

### `figma_get_styles`

Get all styles (color, text, effects) from a Figma file.

**Usage:**
```javascript
figma_get_styles({
  fileUrl: 'https://figma.com/design/abc123',
  enrich: true,                                  // Add code exports
  export_formats: ['css', 'tailwind'],           // Export formats
  include_usage: true,                           // Show component usage
  include_exports: true                          // Include code examples
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL
- `enrich` (optional): Add exports and usage (default: false)
- `export_formats` (optional): Code formats to generate
- `include_usage` (optional): Show where styles are used
- `include_exports` (optional): Include code examples

**Returns:**
- All styles (color, text, effect, grid)
- Style metadata and properties
- Export code (if `enrich: true`)
- Usage information (if requested)

---

### `figma_get_text_styles`

List all local text styles in a file. It reads the file live through the plugin, so it needs no REST token.

**Usage:**
```javascript
figma_get_text_styles({
  fileKey: 'aBcD1234EfGh5678'
})
```

**Parameters:**
- `fileKey` (optional): The file to read (see [Targeting a file](#targeting-a-file-filekey)). Uses the active file if omitted

**Returns:**
- `styles`: One entry per local text style, with its `id`, `name`, `description`, font (`fontFamily`, `fontStyle`) and `fontSize`, plus `letterSpacing`, `lineHeight`, `textCase` and `textDecoration`
- `count`: Number of styles

Use a style's `id` to apply it to a text node with `figma_execute`: `await textNode.setTextStyleIdAsync(id)`.

---

### `figma_get_component`

Get component data in two export formats: metadata (default) or reconstruction specification.

**Usage:**
```javascript
// Metadata format (default) - for documentation and style guides
figma_get_component({
  fileUrl: 'https://figma.com/design/abc123',
  nodeId: '123:456',
  format: 'metadata',  // or omit for default
  enrich: true         // Add token coverage analysis
})

// Reconstruction format - for programmatic component creation
figma_get_component({
  fileUrl: 'https://figma.com/design/abc123',
  nodeId: '123:456',
  format: 'reconstruction'  // Compatible with Figma Component Reconstructor plugin
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL
- `nodeId` (required): Component node ID (e.g., '123:456')
- `format` (optional): Export format - `'metadata'` (default) or `'reconstruction'`
- `enrich` (optional): Add quality metrics (default: false, only for metadata format)

**Export Formats:**

**Metadata Format** (default):
- Component metadata and documentation
- Properties and variants
- Bounds and layout info
- Token coverage (if `enrich: true`)
- Use for: Documentation, style guides, design system references

**Reconstruction Format**:
- Needs a Figma access token (`FIGMA_ACCESS_TOKEN`): it reads the node tree from the REST API. Without one, use `figma_get_component_for_development_deep`.
- Complete node tree specification
- All visual properties (fills, strokes, effects)
- Layout properties (auto-layout, padding, spacing)
- Text properties with font information
- Color values in 0-1 normalized RGB format
- Validation of spec against plugin requirements
- Use for: Programmatic component creation, version control, component migration
- Compatible with: Figma Component Reconstructor plugin

---

### `figma_get_component_for_development`

Get component data optimized for UI implementation, with visual reference.

**Usage:**
```javascript
figma_get_component_for_development({
  fileUrl: 'https://figma.com/design/abc123',
  nodeId: '695:313',
  includeImage: true   // Include rendered image (default: true)
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL
- `nodeId` (required): Component node ID
- `includeImage` (optional): Include rendered image (default: true)

**Returns:**
- Component image (rendered at 2x scale)
- Filtered component data with:
  - Layout properties (auto-layout, padding, spacing)
  - Visual properties (fills, strokes, effects)
  - Typography
  - Component properties and variants
  - Bounds and positioning

**Excludes:** Plugin data, document metadata (optimized for UI implementation)

---

### `figma_get_component_image`

Render a component as an image only.

**Usage:**
```javascript
figma_get_component_image({
  fileUrl: 'https://figma.com/design/abc123',
  nodeId: '695:313',
  scale: 2,              // Image scale (0.01-4, default: 2)
  format: 'png'          // 'png', 'jpg', 'svg', 'pdf'
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL
- `nodeId` (required): Node ID to render
- `scale` (optional): Scale factor (default: 2)
- `format` (optional): Image format (default: 'png')

**Returns:**
- Image URL (expires after 30 days)
- Image metadata

---

### `figma_get_file_data`

Get file structure with verbosity control.

**Usage:**
```javascript
figma_get_file_data({
  fileUrl: 'https://figma.com/design/abc123',
  depth: 2,                  // Levels of children (0-3, default: 1)
  verbosity: 'standard',     // 'summary', 'standard', 'full'
  nodeIds: ['123:456'],      // Specific nodes only (optional)
  enrich: true               // Add file statistics and health metrics
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL
- `depth` (optional): Depth of children tree (max: 3)
- `verbosity` (optional): Data detail level
  - `'summary'`: IDs, names, types only (~90% smaller)
  - `'standard'`: Essential properties (~50% smaller)
  - `'full'`: Everything
- `nodeIds` (optional): Retrieve specific nodes only
- `enrich` (optional): Add statistics and metrics

**Returns:**
- File metadata
- Document tree (filtered by verbosity)
- Component/style counts
- Statistics (if `enrich: true`)

---

### `figma_get_file_for_plugin`

Get file data optimized for plugin development.

**Usage:**
```javascript
figma_get_file_for_plugin({
  fileUrl: 'https://figma.com/design/abc123',
  depth: 3,                  // Higher depth allowed (max: 5)
  nodeIds: ['123:456']       // Specific nodes (optional)
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL
- `depth` (optional): Depth of children (max: 5, default: 2)
- `nodeIds` (optional): Specific nodes only

**Returns:**
- Filtered file data with:
  - IDs, names, types
  - Plugin data (pluginData, sharedPluginData)
  - Component relationships
  - Lightweight bounds
  - Structure for navigation

**Excludes:** Visual properties (fills, strokes, effects) - optimized for plugin work

---

## Tool Comparison

### When to Use Each Tool

**For Component Development:**
- `figma_get_component_for_development` - Best for implementing UI components (includes image + layout data)
- `figma_get_component_image` - Just need a visual reference
- `figma_get_component` - Need full component metadata

**For Plugin Development:**
- `figma_get_file_for_plugin` - Optimized file structure for plugins
- `figma_get_console_logs` - Debug plugin code
- `figma_watch_console` - Monitor plugin execution

**For Design System Extraction:**
- `figma_get_variables` - Design tokens with code exports
- `figma_get_styles` - Traditional styles with code exports
- `figma_get_file_data` - Full file structure with verbosity control

**For Debugging:**
- `figma_get_console_logs` - Retrieve specific logs
- `figma_watch_console` - Live monitoring
- `figma_take_screenshot` - Visual debugging
- `figma_get_status` - Check connection health

---

---

## ✏️ Design Creation Tools

> **⚠️ Requires Toko Relay plugin**: These tools require the Toko Relay plugin running in Figma. The plugin connects via WebSocket.

### Targeting a file (`fileKey`)

*Fork addition.* When the plugin is open in several files, every tool that works on a Design file takes an optional `fileKey` or `fileUrl`, and sends its plugin calls only to that file, whichever file is active and even when the target is locked. Leave both out to use the active file, as before: the file that's active when the call starts, for every command the call sends. Clicking into another file during a call doesn't move the call there. If its file closes during the call, its later commands are refused, never sent to another file, and the commands it sent before the close stay done.

When the named file isn't connected, the tool is refused and sends nothing, unless it can read the same file over the REST API: the `fileUrl` tools, `figma_take_screenshot` and `figma_get_design_system_kit` do that instead. None of them falls back to the active file.

The exceptions:
- the FigJam tools (`figjam_*`), which work in the active board;
- the session tools, which are about the connection rather than a file: `figma_get_status`, `figma_diagnose`, `figma_list_open_files`, `figma_navigate`, `figma_reconnect`, `figma_reload_plugin`, the console tools, and `figma_get_design_changes`, which reads the active file's change buffer;
- `figma_get_library_components` and `figma_get_library_component_by_key`, which read a published library over the REST API.

- A refusal names the file and lists the connected files with their keys.
- `figma_get_design_system_kit` reads the tokens through the plugin in that file when the plugin is connected there, and over the REST API otherwise. Components and styles always come over the REST API.
- A `fileUrl` for a branch names the branch, in either of Figma's forms: `/design/<key>/branch/<branch key>/<name>` or `/design/<key>/<name>?branch-id=<branch key>`. The `/branch/` path wins when a URL has both. A `branch-id` is read by its first value, and one that is empty, or isn't letters and digits, makes the URL invalid.
- `figma_list_open_files` lists the connected files with each file's key, `editorType` (`figma`, `figjam`, `slides` or `dev`) and URL: `/board/` for a FigJam board, `/slides/` for a Slides deck, and `/design/` otherwise.
- The tools that need a file's variables (the variable write tools, the token import and `figma_get_library_variables`) refuse a FigJam board before anything is sent, since a board has no variables. `figma_get_variables` answers a board with no variables.
- The token tools also read `tokens.config.json`'s `figmaFile` (a file key, or a figma.com URL; a branch URL names the branch). `fileKey` wins over it; without either, they use the file that's active when the call starts, and keep using it for the whole call. Their replies name the file in `file: { fileKey, fileName, from }`.

```javascript
figma_rename_node({
  nodeId: "123:456",
  newName: "Header Section",
  fileKey: "aBcD1234EfGh5678"
})
```

**Cancelled commands:** a command already sent to a file is cancelled when that file's connection changes before the reply arrives: Toko Relay connects again from the same file and replaces the connection, the connection moves to another file, or Toko Relay closes and doesn't reconnect within 5 s. Each cancellation keeps its old reason as its first words (`Connection replaced by same file reconnection:`, `Plugin switched files:` or `WebSocket client disconnected:`), then says the command may have run, since only its reply was lost. Check the file before running a command that writes again. `figma_execute` also marks such a reply with `outcomeUnknown: true`. A refusal that says "so nothing was sent" is different: that command never left the server.

**A plugin that's too old:** a new server can meet an older Toko Relay that would ignore part of a command without saying so. The server refuses such a command before it's sent, in the file the command was for. The error names the revision the command needs and the one that's running, says "so nothing was sent", and gives the steps and the path to [re-import the plugin](troubleshooting.md#re-importing-the-plugin). The command never left the server, so it's safe to run again after the re-import. Today this covers:
- `figma_lint_design` with your own `tokenRoles`, which needs revision 4.
- `figma_lint_design` with `hardcoded-stroke-color` or `unbound-dimension` in `rules`, which needs revision 5. An older plugin skips a rule it doesn't know, so the lint would read as clean. With `rules: ["all"]` an older plugin runs, without these two.
- `figma_create_slot` and `figma_append_to_slot`, which need revision 5. An older plugin gives each variant's slot a property of its own, and can empty a slot before Figma refuses the new content.
- `figma_reset_slot` with `instanceId` and `slotName`, which needs revision 5. An older plugin can reset a nested instance's slot of the same name. With `slotId` it runs as before.
- `figma_create_component_set`, which needs revision 5. When it fails, an older plugin can leave components renamed and copies on the page.
- `figma_delete_node`, which needs revision 5. An older plugin deletes a frame with main components in it, and their instances become plain frames, without a word.
- `figma_clone_node` with `variantName`, which needs revision 5. An older plugin ignores the name and leaves the copy outside the set. Without `variantName` it runs as before.
- `figma_set_text` with `fontFamily`, `fontStyle` or `fontSize`, which needs revision 5. An older plugin uses Regular for a style it can't find, and drops the formatting on parts of the text, without a word. With only `text` it runs as before.
- `figma_resize_node` without `height`, which needs revision 5. An older plugin only passes on Figma's error about the missing height. With both sizes it runs as before.

Every other command runs as before.

Two copies of Toko Relay in two windows of one file cause the first of these: they take the connection from each other every few seconds, and each swap cancels the file's waiting commands. Close Toko Relay in all but one window.

### Dev Mode

*Fork addition.* A file open in Dev Mode is read-only for plugins: Figma refuses a plugin that creates a node or sets a property there. So when the file a call would change is open in Dev Mode, the tools that change a file (the create, update and delete tools) are refused before anything is sent. The file checked is the one the call would use, as in [Targeting a file](#targeting-a-file-filekey): its `fileKey`, `tokens.config.json`'s `figmaFile` for the token import, or else the active file. The reply is an error:

```
[figma-console-mcp] figma_rename_node changes the file, so nothing was sent. This file is open in Dev Mode, which is read-only for plugins. Switch it to Design mode, then run Toko Relay (formerly Figma Desktop Bridge) again, because switching modes closes it, and try again.
```

These run in Dev Mode all the same:
- `figma_set_annotations`: Dev Mode lets a plugin write annotations.
- `figma_post_comment` and `figma_delete_comment`, which go over the REST API.
- `figma_import_tokens` as a dry run (`dryRun: true` or `strategy: "dry-run"`), which writes nothing.
- `figma_execute`, which runs its script; a change the script makes fails with Figma's read-only error.

The tools that read, the session tools and the tools that write local files (`figma_export_tokens`, `figma_generate_component_doc`) run as usual.

A reply that carries Figma's read-only error (`Can't set "name" in read-only mode`, `Can't call "createRectangle" in read-only mode`), such as a failed `figma_execute` script's, says what to do instead: its `error` (or the annotation tools' `message`) is the part of the refusal above that starts "This file is open in Dev Mode", and Figma's own text is in `figmaError`. Advice written for other causes (`hint`, `hints`, `suggestions`) is left out. A plain-text error reads the explanation, then `Figma's error:` and Figma's text.

Switching a file between Design mode and Dev Mode closes Toko Relay, so run it again after switching. Until it reconnects, the file isn't connected, and a call aimed at it is refused as not connected.

### Undo

*Fork addition, from plugin revision 5.* Each command that changes a file is its own undo step, so one Ctrl+Z (Cmd+Z on a Mac) takes back one command. That includes a command that failed part-way: its undo takes back what it had already done. Commands that only read add no step.

Some calls take more than one undo:
- `figma_create_component_set` with `autoArrange`: one for the set, one for the arranging.
- `figma_update_variable` with both a value and a description: one for each.
- `figma_import_tokens`: one for everything it creates and one for everything it updates. With `strategy: "replace"`, also one for each variable it deletes.
- `figma_create_slot`: two, because Figma itself ends a step inside the call.
- `figma_add_slot_property`: two, for the same reason, or one with `propertyKey`.

Steps aren't always this tidy:
- Two writes at the same moment, from two apps or from one, can share a step or be split between two.
- A command that ends while you're typing or dragging splits what you're doing into two steps. The first one can hold the command's own change too.
- A `figma_execute` script that runs past its time limit keeps running. What it did up to then is one step, and the rest is another when it ends.
- A script has to `await` its own work. What lands after the script returns falls into a later step.
- In a script, `createSlot()`, `addComponentProperty()`, `deleteComponentProperty()` and `resetSlot()` each end a step by themselves.

Plugins make no undo steps in Dev Mode. In Slides decks, we haven't confirmed that these steps work.

On a plugin older than revision 5, one undo can take back everything Toko Relay did since it was opened. To get the newer plugin, see [Re-importing the plugin](troubleshooting.md#re-importing-the-plugin).

### `figma_execute`

**The Power Tool** - Execute any Figma Plugin API code to create designs, modify elements, or perform complex operations.

**When to Use:**
- Creating UI components (buttons, cards, modals, notifications)
- Building frames with auto-layout
- Adding text with specific fonts and styles
- Creating shapes (rectangles, ellipses, vectors)
- Applying effects, fills, and strokes
- Creating pages or organizing layers
- Any operation that requires the full Figma Plugin API

**Runtime rules:** (Toko Relay runs with `documentAccess: "dynamic-page"`)
- Look nodes up with `await figma.getNodeByIdAsync(id)`. The sync lookups throw: use `getMainComponentAsync()`, `getStyleByIdAsync()` and `setCurrentPageAsync()`, and `await page.loadAsync()` before reading another page.
- Return plain values. Nodes, pages, variables and styles come back as `{ id }` only, and a return value containing `figma.mixed` or a function fails after the script has run. Return fields, e.g. `{ id: n.id, name: n.name, type: n.type }`.
- `fills`, `strokes` and `effects` are frozen: copy, change, reassign. Bind paint variables with `figma.variables.setBoundVariableForPaint`.
- After a slot in an instance was edited and reset, `getNodeByIdAsync` can give a removed node (`node.removed`) for a layer that's still there. Find that layer with the instance's `findAllWithCriteria({ types: [...] })`. The other tools do this for you.
- Append to an auto-layout parent before setting `layoutSizingHorizontal`/`layoutSizingVertical` to `'FILL'`, and set it after any `resize()`, which resets FILL and HUG to FIXED.
- Load fonts before editing text. `fontName` can be `figma.mixed`, and style names are exact (`"Semi Bold"`).
- A reply with `scriptRan: true` means the script's changes are in the file, so don't run it again. `resultAnalysis.warning` flags values that came back as `{ id }` only. From plugin revision 5 it means nodes, pages, variables and styles, not an `{ id: n.id }` that your script returned on purpose.
- A reply with `outcomeUnknown: true` means the connection to Toko Relay was replaced or lost while the script ran, so the script may have run. Check the file before running it again. See "Cancelled commands" in [Targeting a file](#targeting-a-file-filekey).
- `await` everything the script starts, so the whole call is one undo step. See [Undo](#undo).
- `figma.skipInvisibleInstanceChildren` lasts for one script: afterwards it goes back to what it was when the plugin started (*from plugin revision 5*). So set it in each script that wants it. While two scripts run at once, one can see the other's value, or lose its own when the other ends.

**Usage:**
```javascript
figma_execute({
  code: `
    // Create a button component
    const button = figma.createFrame();
    button.name = "Button";
    button.resize(120, 40);
    button.cornerRadius = 8;
    button.fills = [{ type: 'SOLID', color: { r: 0.23, g: 0.51, b: 0.96 } }];

    // Add auto-layout
    button.layoutMode = "HORIZONTAL";
    button.primaryAxisAlignItems = "CENTER";
    button.counterAxisAlignItems = "CENTER";

    // Add text
    await figma.loadFontAsync({ family: "Inter", style: "Medium" });
    const text = figma.createText();
    text.characters = "Click me";
    text.fontName = { family: "Inter", style: "Medium" };
    text.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
    button.appendChild(text);

    // Position and select
    button.x = figma.viewport.center.x;
    button.y = figma.viewport.center.y;
    figma.currentPage.selection = [button];

    return { nodeId: button.id, name: button.name };
  `,
  timeout: 10000  // Optional: max execution time in ms (default: 5000)
})
```

**Parameters:**
- `code` (required): JavaScript code to execute. Has access to `figma` global object.
- `timeout` (optional): Execution timeout in ms (default: 5000, max: 30000)

**Returns:**
- Whatever the code returns (use `return` statement)
- Execution success/failure status

**Best Practices:**
1. **Always use `await` for async operations** (loadFontAsync, getNodeByIdAsync)
2. **Return useful data** (node IDs, names) for follow-up operations
3. **Position elements** relative to viewport center for visibility
4. **Select created elements** so users can see them immediately
5. **Use try/catch** for error handling in complex operations

**Common Patterns:**

```javascript
// Create a page
const page = figma.createPage();
page.name = "My New Page";
await figma.setCurrentPageAsync(page);

// Find and modify existing node
const node = await figma.getNodeByIdAsync("123:456");
node.name = "New Name";

// Create component from frame
const component = figma.createComponent();
// ... add children

// Apply auto-layout
frame.layoutMode = "VERTICAL";
frame.itemSpacing = 8;
frame.paddingTop = 16;
frame.paddingBottom = 16;
frame.paddingLeft = 16;
frame.paddingRight = 16;
```

---

## 🔧 Variable Management Tools

> **⚠️ Requires Toko Relay plugin**: These tools require the Toko Relay plugin running in Figma. The plugin connects via WebSocket.

### `figma_create_variable_collection`

Create a new variable collection with optional modes.

**When to Use:**
- Setting up a new design system
- Creating themed variable sets (colors, spacing, typography)
- Organizing variables into logical groups

**Usage:**
```javascript
figma_create_variable_collection({
  name: "Brand Colors",
  initialModeName: "Light",        // Optional: rename default mode
  additionalModes: ["Dark", "High Contrast"]  // Optional: add more modes
})
```

**Parameters:**
- `name` (required): Collection name
- `initialModeName` (optional): Name for the default mode (otherwise "Mode 1")
- `additionalModes` (optional): Array of additional mode names to create

**Returns:**
- Created collection with ID, name, modes, and mode IDs

---

### `figma_create_variable`

Create a new variable in a collection.

**When to Use:**
- Adding design tokens to your system
- Creating colors, spacing values, text strings, or boolean flags
- Setting up multi-mode variable values

**Usage:**
```javascript
figma_create_variable({
  name: "colors/primary/500",
  collectionId: "VariableCollectionId:123:456",
  resolvedType: "COLOR",
  valuesByMode: {
    "1:0": "#3B82F6",    // Light mode
    "1:1": "#60A5FA"     // Dark mode
  },
  description: "Primary brand color",  // Optional
  scopes: ["ALL_FILLS"]                 // Optional
})
```

**Parameters:**
- `name` (required): Variable name (use `/` for grouping)
- `collectionId` (required): Target collection ID
- `resolvedType` (required): `"COLOR"`, `"FLOAT"`, `"STRING"`, or `"BOOLEAN"`
- `valuesByMode` (optional): Object mapping mode IDs to values
- `description` (optional): Variable description
- `scopes` (optional): Where variable can be applied

**Value Formats:**
- **COLOR**: Hex string `"#FF0000"` or `"#FF0000FF"` (with alpha)
- **FLOAT**: Number `16` or `1.5`
- **STRING**: Text `"Hello World"`
- **BOOLEAN**: `true` or `false`

**Opacity:** a `FLOAT` bound to a layer's opacity is a percent: 40 is 40%, and 0.4 is 0.4%, all but invisible.

---

### `figma_update_variable`

Update a variable's value in a specific mode.

**When to Use:**
- Changing existing token values
- Updating theme-specific values
- Modifying design system tokens

**Usage:**
```javascript
figma_update_variable({
  variableId: "VariableID:123:456",
  modeId: "1:0",
  value: "#10B981"  // New color value
})
```

**Parameters:**
- `variableId` (required): Variable ID to update
- `modeId` (required): Mode ID to update value in
- `value` (required): New value (format depends on variable type)

**Opacity:** a `FLOAT` bound to a layer's opacity is a percent: 40 is 40%, and 0.4 is 0.4%, all but invisible.

---

### `figma_rename_variable`

Rename a variable while preserving all its values.

**When to Use:**
- Reorganizing variable naming conventions
- Fixing typos in variable names
- Moving variables to different groups

**Usage:**
```javascript
figma_rename_variable({
  variableId: "VariableID:123:456",
  newName: "colors/brand/primary"
})
```

**Parameters:**
- `variableId` (required): Variable ID to rename
- `newName` (required): New name (can include `/` for grouping)

---

### `figma_delete_variable`

Delete a variable.

**When to Use:**
- Removing unused tokens
- Cleaning up design system
- Removing deprecated variables

**Usage:**
```javascript
figma_delete_variable({
  variableId: "VariableID:123:456"
})
```

**⚠️ Warning:** This action cannot be undone programmatically. Use Figma's Undo if needed.

---

### `figma_delete_variable_collection`

Delete a collection and ALL its variables.

**When to Use:**
- Removing entire token sets
- Cleaning up unused collections
- Resetting design system sections

**Usage:**
```javascript
figma_delete_variable_collection({
  collectionId: "VariableCollectionId:123:456"
})
```

**⚠️ Warning:** This deletes ALL variables in the collection. Cannot be undone programmatically.

---

### `figma_add_mode`

Add a new mode to an existing collection.

**When to Use:**
- Adding theme variants (Dark mode, High Contrast)
- Adding responsive breakpoints (Mobile, Tablet, Desktop)
- Adding brand variants

**Usage:**
```javascript
figma_add_mode({
  collectionId: "VariableCollectionId:123:456",
  modeName: "Dark"
})
```

**Parameters:**
- `collectionId` (required): Collection to add mode to
- `modeName` (required): Name for the new mode

**Returns:**
- Updated collection with new mode ID

**Note:** Figma has limits on the number of modes per collection (varies by plan).

---

### `figma_rename_mode`

Rename an existing mode in a collection.

**When to Use:**
- Fixing mode names
- Updating naming conventions
- Making mode names more descriptive

**Usage:**
```javascript
figma_rename_mode({
  collectionId: "VariableCollectionId:123:456",
  modeId: "1:0",
  newName: "Light Theme"
})
```

**Parameters:**
- `collectionId` (required): Collection containing the mode
- `modeId` (required): Mode ID to rename
- `newName` (required): New name for the mode

---

### `figma_batch_create_variables`

Create multiple variables in a single operation — up to 50x faster than calling `figma_create_variable` repeatedly.

**When to Use:**
- Creating multiple design tokens at once (e.g., a full color palette)
- Importing variables from an external source
- Any time you need to create more than 2-3 variables

**Usage:**
```javascript
figma_batch_create_variables({
  collectionId: "VariableCollectionId:123:456",
  variables: [
    {
      name: "colors/primary/500",
      resolvedType: "COLOR",
      description: "Primary brand color",
      valuesByMode: { "1:0": "#3B82F6", "1:1": "#60A5FA" }
    },
    {
      name: "colors/primary/600",
      resolvedType: "COLOR",
      valuesByMode: { "1:0": "#2563EB", "1:1": "#3B82F6" }
    },
    {
      name: "spacing/md",
      resolvedType: "FLOAT",
      valuesByMode: { "1:0": 16 }
    }
  ]
})
```

**Parameters:**
- `collectionId` (required): Collection ID to create all variables in
- `variables` (required): Array of 1-100 variable definitions, each with:
  - `name` (required): Variable name (use `/` for grouping)
  - `resolvedType` (required): `"COLOR"`, `"FLOAT"`, `"STRING"`, or `"BOOLEAN"`
  - `description` (optional): Variable description
  - `valuesByMode` (optional): Object mapping mode IDs to values

**Opacity:** a `FLOAT` bound to a layer's opacity is a percent: 40 is 40%, and 0.4 is 0.4%, all but invisible.

**Returns:**
```json
{
  "success": true,
  "message": "Batch created 3 variables (0 failed)",
  "created": 3,
  "failed": 0,
  "results": [
    { "success": true, "name": "colors/primary/500", "id": "VariableID:1:1" },
    { "success": true, "name": "colors/primary/600", "id": "VariableID:1:2" },
    { "success": true, "name": "spacing/md", "id": "VariableID:1:3" }
  ]
}
```

When some variables fail, the reply still has `success: true`, and `results` gives each failure's `error`. When every one fails, it has `success: false` and the tool result is flagged `isError: true`. A variable that was created but has none of its values set is listed with `created: true`, its `id` and `valueSet: false`; when its values were rejected, `valueErrors` names each one. One with some of its values set counts as created, and `valueErrors` names each mode that wasn't set. When some variables have modes that weren't set, the message says how many.

**Performance:** Executes in a single Plugin API roundtrip. 10-50x faster than individual calls for bulk operations.

---

### `figma_batch_update_variables`

Update multiple variable values in a single operation — up to 50x faster than calling `figma_update_variable` repeatedly.

**When to Use:**
- Updating many token values at once (e.g., theme refresh)
- Syncing variable values from an external source
- Any time you need to update more than 2-3 variables

**Usage:**
```javascript
figma_batch_update_variables({
  updates: [
    { variableId: "VariableID:1:1", modeId: "1:0", value: "#2563EB" },
    { variableId: "VariableID:1:2", modeId: "1:0", value: "#1D4ED8" },
    { variableId: "VariableID:1:3", modeId: "1:0", value: 20 }
  ]
})
```

**Parameters:**
- `updates` (required): Array of 1-100 updates, each with:
  - `variableId` (required): Variable ID to update
  - `modeId` (required): Mode ID to update value in
  - `value` (required): New value (COLOR: hex `"#FF0000"`, FLOAT: number, STRING: text, BOOLEAN: true/false)

**Opacity:** a `FLOAT` bound to a layer's opacity is a percent: 40 is 40%, and 0.4 is 0.4%, all but invisible.

**Returns:**
```json
{
  "success": true,
  "message": "Batch updated 3 variables (0 failed)",
  "updated": 3,
  "failed": 0,
  "results": [
    { "success": true, "variableId": "VariableID:1:1", "name": "colors/primary/500" },
    { "success": true, "variableId": "VariableID:1:2", "name": "colors/primary/600" },
    { "success": true, "variableId": "VariableID:1:3", "name": "spacing/md" }
  ]
}
```

When some updates fail, the reply still has `success: true`, and `results` gives each failure's `error`. When every one fails, it has `success: false` and the tool result is flagged `isError: true`.

**Performance:** Executes in a single Plugin API roundtrip. 10-50x faster than individual calls for bulk updates.

---

### `figma_setup_design_tokens`

Create a complete design token structure in one operation: collection, modes, and all variables.

**When to Use:**
- Setting up a new design system from scratch
- Importing CSS custom properties or design tokens into Figma
- Creating themed token sets (Light/Dark) with all values at once
- Bootstrapping a new project with a full token foundation

**Usage:**
```javascript
figma_setup_design_tokens({
  collectionName: "Brand Tokens",
  modes: ["Light", "Dark"],
  tokens: [
    {
      name: "color/background",
      resolvedType: "COLOR",
      description: "Page background",
      values: { "Light": "#FFFFFF", "Dark": "#1A1A2E" }
    },
    {
      name: "color/text",
      resolvedType: "COLOR",
      values: { "Light": "#111827", "Dark": "#F9FAFB" }
    },
    {
      name: "spacing/page",
      resolvedType: "FLOAT",
      values: { "Light": 24, "Dark": 24 }
    },
    {
      name: "color/action/primary",
      resolvedType: "COLOR",
      // Alias values: DTCG brace references resolve to real variable aliases
      values: { "Light": "{color.background}", "Dark": "{color.background}" }
    }
  ]
})
```

**Parameters:**
- `collectionName` (required): Name for the new collection
- `modes` (required): Array of 1-40 non-empty mode names (first becomes default). The file's plan-tier mode limit applies at runtime; exceeding it returns the real ceiling as `planModeLimit` and rolls the collection back. Naming the first mode is rolled back with the modes: if the rename or any added mode fails, the collection is removed and the reply has `rolledBack: true` (`planModeLimit` is `null` when the error names no limit). If removing the collection fails too, the reply has `rolledBack: false` and its `collectionId`: the collection may still be in the file, with no variables. Delete it with `figma_delete_variable_collection` before running setup again, or the retry makes a second collection with the same name.
- `tokens` (required): Array of 1-100 token definitions, each with:
  - `name` (required): Token name (use `/` for grouping)
  - `resolvedType` (required): `"COLOR"`, `"FLOAT"`, `"STRING"`, or `"BOOLEAN"`
  - `description` (optional): Token description
  - `values` (required): Object mapping **mode names** (not IDs) to values. A value can be a literal **or a DTCG brace reference** (`"{color.blue.600}"`, set-qualified forms like `"{primitives.color.blue.600}"` too) — resolved via `createVariableAlias` against both variables created in the same call and variables that already exist in the file.

**Alias resolution:** creation runs in two passes — all variables are created first, then values are applied — so **forward references within one call resolve** (a semantic token can reference a primitive defined later in the same `tokens` array). An unresolvable reference warns per item and skips that value; a token none of whose values could be set counts as failed (see below). Semantic collections no longer require raw `figma_execute` scripting.

**Opacity:** a `FLOAT` bound to a layer's opacity is a percent: 40 is 40%, and 0.4 is 0.4%, all but invisible.

**Returns:**
```json
{
  "success": true,
  "message": "Created collection 'Brand Tokens' with 2 modes and 3 tokens (0 failed)",
  "collectionId": "VariableCollectionId:1:1",
  "collectionName": "Brand Tokens",
  "modes": { "Light": "1:0", "Dark": "1:1" },
  "created": 3,
  "failed": 0,
  "results": [
    { "success": true, "name": "color/background", "id": "VariableID:1:1" },
    { "success": true, "name": "color/text", "id": "VariableID:1:2" },
    { "success": true, "name": "spacing/page", "id": "VariableID:1:3" }
  ]
}
```

When some tokens fail, the reply still has `success: true`, and `results` gives each failure's `error`. When every one fails, it has `success: false` and the tool result is flagged `isError: true`. A token counts as failed when none of its values could be set, for example when every value is keyed by a mode name that isn't in `modes`. It's listed with `created: true`, its `id`, `valueSet: false` and `valueErrors`. A token with some of its values set counts as created, and `valueErrors` names each one that wasn't. A reference that doesn't resolve is a value that wasn't set. The collection and its modes still exist, so the reply keeps `collectionId`: add variables to the collection or delete it.

**Key Difference from Other Tools:** Values are keyed by **mode name** (e.g., `"Light"`, `"Dark"`) instead of mode ID — the tool resolves names to IDs internally.

**Performance:** Creates everything in a single Plugin API roundtrip. Ideal for bootstrapping entire token systems.

---

## 🧩 Component Tools

> **⚠️ Requires Toko Relay plugin**: These tools require the Toko Relay plugin running in Figma. The plugin connects via WebSocket.

### `figma_search_components`

Search for components by name or description. Supports both local file search and cross-file published library search.

**When to Use:**
- Finding existing components to instantiate
- Discovering available UI building blocks
- Searching a published design system library from another file
- Checking if a component already exists before creating

**Usage:**
```javascript
// Search local file (existing behavior)
figma_search_components({
  query: "Button"
})

// Search another file open in Figma, whichever file is active
figma_search_components({
  query: "Button",
  fileKey: "aBcD1234EfGh5678"
})

// Search a published library by file key
figma_search_components({
  query: "Button",
  libraryFileKey: "abc123XYZ"
})

// Search a published library by URL
figma_search_components({
  query: "Card",
  libraryFileUrl: "https://www.figma.com/design/abc123/My-Design-System"
})
```

**Parameters:**
- `query` (optional): Search term to match against component names or descriptions
- `category` (optional): Filter by category
- `libraryFileKey` (optional): File key of a published library for cross-file search
- `libraryFileUrl` (optional): URL of a published library file (alternative to libraryFileKey). A URL that doesn't name a file (not a Figma file URL, or a `?branch-id=` that is empty or isn't a key) is refused, with the same error as `figma_get_library_components`; the open file is never searched instead.
- `limit` (optional): Max results (default: 10, max: 25)
- `offset` (optional): Pagination offset
- `fileKey` (optional): A file open in Figma with the plugin running, searched through the plugin instead of the active file. A file that isn't connected is refused. `libraryFileKey` and `libraryFileUrl` take precedence: with either, the search reads the library over the REST API and `fileKey` isn't used.

**Returns:**
- Array of matching components with keys, names, variant info, and `source` ("local" or "library")

**Note:** Library search requires `FIGMA_ACCESS_TOKEN` environment variable.

---

### `figma_get_library_components`

Discover published components from a shared/team library file. This is the primary tool for cross-file design system workflows.

**When to Use:**
- Browsing all components in a published design system
- Getting component keys for instantiation from another file
- Auditing a library's component inventory with variant detail

**Usage:**
```javascript
// By file key
figma_get_library_components({
  libraryFileKey: "abc123XYZ",
  query: "Button"
})

// By URL with full variant detail
figma_get_library_components({
  libraryFileUrl: "https://www.figma.com/design/abc123/My-Design-System",
  includeVariants: true,
  limit: 50
})
```

**Parameters:**
- `libraryFileUrl` (optional): URL of the library file
- `libraryFileKey` (optional): File key of the library file
- `query` (optional): Filter by component name or description
- `limit` (optional): Max results (default: 25, max: 100)
- `offset` (optional): Pagination offset
- `includeVariants` (optional): Include individual variant components (default: false)

**Returns:**
- Component sets with variant counts and keys, standalone components, summary stats, and instantiation examples

**Workflow:**
1. Call `figma_get_library_components` with your design system file
2. Find the component you want and note its `key`
3. Call `figma_instantiate_component` with that `componentKey` — the component is imported from the published library automatically

**Note:** Requires `FIGMA_ACCESS_TOKEN` environment variable.

---

### `figma_get_library_component_by_key`

Resolve a single library component to its full property definitions, variants, and visual specs — using **only the component key**, with no need to first find the source library file's URL.

This is the missing link between "I see a component key in search results" (from `figma_search_components`, `figma_get_library_components`, or the official Figma MCP's `search_design_system`) and "I'm ready to instantiate a specific variant."

**When to Use:**
- You have a component key (40-char hex) from any search tool and want to inspect what properties / variants it exposes before instantiating
- You need each variant's published key so `figma_instantiate_component` can target a specific one
- You want per-variant visual specs (fills, strokes, padding, typography) for code-generation fidelity

**How It Works:**
1. Tries Figma REST `/v1/component_sets/{key}` first (most common case — buttons, inputs, anything with variants)
2. On 404, falls back to `/v1/components/{key}` (standalone components)
3. Extracts `file_key` + `node_id` from the response
4. Fetches the node at `depth=2` to read `componentPropertyDefinitions` and the variant subtree
5. For COMPONENT_SETs, also fetches the source file's `/components` list **in parallel** so each variant child node can be mapped to its published variant key

**Usage:**
```javascript
// Resolve a component set by key
figma_get_library_component_by_key({
  componentKey: "806826503bbd2ab15d0ff77d076a9406a5a83197"
})

// Summary mode — properties and variant names only (no visual specs)
figma_get_library_component_by_key({
  componentKey: "806826503bbd2ab15d0ff77d076a9406a5a83197",
  format: "summary"
})

// Skip visual specs entirely (faster, smaller response)
figma_get_library_component_by_key({
  componentKey: "806826503bbd2ab15d0ff77d076a9406a5a83197",
  includeVisualSpecs: false
})
```

**Parameters:**
- `componentKey` (required): The 40-char hex component key from search results. Works for both COMPONENT_SET and standalone COMPONENT keys.
- `includeVisualSpecs` (optional, default `true`): Include per-variant fills/strokes/padding/typography. Colours are `#RRGGBB`, or `#RRGGBBAA` when the colour itself is translucent; a fill's or stroke's paint `opacity` is reported next to its colour, never folded into it. A solid paint's CSS colour is its colour with its alpha multiplied by the paint's `opacity` (1 when absent). Auto-stripped if the response would exceed 500KB.
- `format` (optional, `"full"` | `"summary"`, default `"full"`): `summary` omits per-variant visual specs. Auto-downgrades on large responses.

**Returns:**
- `resolvedAs`: `"COMPONENT_SET"` or `"COMPONENT"`
- `fileKey` + `nodeId`: source file + node id
- `name`, `description`, `thumbnail_url`, `containing_frame`, `user`, `created_at`, `updated_at`
- `properties`: `componentPropertyDefinitions` (VARIANT / BOOLEAN / TEXT / INSTANCE_SWAP)
- `variants[]`: each with `name`, `nodeId`, `key` (the value to pass to `figma_instantiate_component`), and optional `visualSpec`
- `visualSpec`: root-level fills/strokes/effects/padding/typography (colours are `#RRGGBB`, or `#RRGGBBAA` below full alpha; a paint's `opacity` sits next to its colour, and a solid paint's CSS colour is its colour with its alpha multiplied by that `opacity` (1 when absent); `effects` are in Figma's order, where the last is drawn on top, so CSS `box-shadow` needs them reversed; a shadow with `spreadDrawn: false` has a `spread` Figma doesn't draw on that layer)
- `bounds`: width × height of the component set
- `compression` (only when stripped): `{ originalSizeKB, finalSizeKB, strippedVisualSpecs: true }`
- `warnings[]`: non-fatal issues (e.g. variant-key resolution skipped)

**Plan requirements:** Works on **all Figma plans**. Requires `FIGMA_ACCESS_TOKEN` with `library_assets:read` + `files:read` scopes.

---

### `figma_get_library_variables`

List every variable from team libraries the current file has subscribed. Uses the **Plugin API path** (`figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()` + `getVariablesInLibraryCollectionAsync()`), which works on every Figma plan — unlike the REST `/v1/files/{key}/variables/local` endpoint which is Enterprise-only.

**When to Use:**
- Inventory what design tokens (colors, spacing, typography sizes) are available from your subscribed libraries
- Find the `key` of a specific library variable so you can import it
- Build a design system overview that includes shared tokens (not just file-local ones)

**Usage:**
```javascript
// Everything subscribed
figma_get_library_variables()

// Filter by library name (case-insensitive substring)
figma_get_library_variables({ libraryName: "Northright" })

// Filter to only color tokens from a specific collection
figma_get_library_variables({
  libraryName: "Altitude",
  collectionName: "Colors",
  resolvedType: "COLOR"
})
```

**Parameters:**
- `libraryName` (optional): Case-insensitive substring filter on the source library's name
- `collectionName` (optional): Case-insensitive substring filter on the collection name within a library
- `resolvedType` (optional, `"COLOR" | "FLOAT" | "STRING" | "BOOLEAN"`): Filter to a single token type. Auto-prunes empty collections after filtering. A collection that wasn't read (it has an `error`) is kept, since its variables are unknown rather than absent.

**Returns:**
- `summary`: `{ totalCollections, totalVariables }`, plus `unreadCollections` when some collections weren't read
- `warnings[]` (only when some collection wasn't read): names the collections that weren't read (the first 10)
- `filters`: echoed back so you can verify
- `collections[]`: `[{ libraryName, collectionKey, collectionName, variableCount, variables: [{ key, name, resolvedType }] }]`. A collection that wasn't read has an `error` and `variables: []`, plus `timedOut: true` when Figma didn't answer in time.

**Deadline:** Figma's team library sometimes leaves a request pending forever, so the whole listing has one deadline: it ends within 22 s of starting. If Figma doesn't list the libraries within 10 s, the tool returns an error, and the file's own variables still work through `figma_get_variables`. Collections are read four at a time, each for at most 8 s. A collection Figma doesn't answer for in time, or whose turn comes after the 22 s are spent, comes back with `timedOut: true`, an `error` and no variables. A collection whose read failed has an `error` too, without `timedOut`. `summary.unreadCollections` counts these collections, `warnings` names them (the first 10), and the `resolvedType` filter keeps them. The other collections are complete. The name filters are applied before any collection is read, so `libraryName` or `collectionName` makes the call faster and is how to read just the collections that were missed.

**Plan requirements:** Works on **all Figma plans**. Requires the Toko Relay plugin to be running. Only libraries the user has explicitly enabled in the current file appear (subscribing libraries is UI-only — the Plugin API cannot subscribe libraries for you).

---

### `figma_import_library_variable`

Import a single variable from a subscribed library into the current file. After import, the variable becomes locally addressable by its returned `id` and can be passed to any tool that binds variables to nodes (`figma_set_fills`, `figma_update_variable`, etc.). Idempotent — calling twice returns the same local id.

**When to Use:**
- After `figma_get_library_variables`, you've picked a token and want to use it in the current file
- You're building a composition that mixes file-local variables with library tokens

**Usage:**
```javascript
// Step 1: find the variable
const list = await figma_get_library_variables({
  libraryName: "Northright",
  resolvedType: "COLOR"
});

// Step 2: import it (a collection that wasn't read has no variables, so pick one that has)
const collection = list.collections.find((c) => c.variables.length > 0);
const result = await figma_import_library_variable({
  variableKey: collection.variables[0].key
});

// Step 3: use the returned id to bind it to a node
await figma_set_fills({
  nodeId: "...",
  fills: [{ type: "SOLID", boundVariables: { color: { type: "VARIABLE_ALIAS", id: result.imported.id } } }]
});
```

**Parameters:**
- `variableKey` (required): The variable's library key from `figma_get_library_variables` (the `collections[].variables[].key` field — distinct from the local `id` you'll get back).

**Returns:**
- `imported`: `{ id, key, name, resolvedType, description, variableCollectionId, remote }`
- `usage.bind`: a hint string showing how to use the returned `id` with binding tools

**Errors:**
- If the source library isn't subscribed by the current file, returns a specific hint pointing to **Figma > Assets panel > Libraries**. The Plugin API rejects with a generic message; this tool detects the pattern and explains it.
- If Figma doesn't finish the import within 15 s, returns an error saying so. The import may still finish in the background. Importing is idempotent, so running the tool again is safe: it returns the variable's id once the import has finished. Figma can hold an import until its file is the one focused in Figma Desktop: if this keeps timing out, ask the user to click into the file's canvas, then run this tool again. The time-out reply also carries `fileKey` and `fileName`, the file the import went to, and its hint says to pass that `fileKey` on the retry, so the retry goes to the same file even if another file is active by then.

**Plan requirements:** Works on **all Figma plans**. Requires the Toko Relay plugin.

---

### `figma_get_component_details`

Get detailed information about a specific component.

**Usage:**
```javascript
figma_get_component_details({
  componentKey: "abc123def456"  // Component key from search results
})
```

**Parameters:**
- `componentKey` (required): The component's key identifier
- `fileKey` (optional): A file open in Figma with the plugin running, read instead of the active file. A file that isn't connected is refused.

**Returns:**
- Full component details including properties, variants, and metadata

---

### `figma_instantiate_component`

Create an instance of a component on the canvas.

**When to Use:**
- Adding existing components to your design
- Building compositions from component library
- Creating layouts using design system components

**Usage:**
```javascript
figma_instantiate_component({
  componentKey: "abc123def456",  // Both, from figma_search_components
  nodeId: "123:456",
  variant: { Size: "L" },        // Which variant of a set to place
  overrides: {                   // Property overrides
    "Button Label": "Click Me",
    "Show Icon": true
  },
  position: { x: 100, y: 200 }
})
```

**Parameters:**
- `componentKey` (optional): Key of a component or component set. It works only for one from a published library, so pass `nodeId` with it.
- `nodeId` (optional): Node ID of the component or component set in this file. It's used when there's no key, or when the key can't be imported. A call needs at least one of the two.
- `variant` (optional): Which variant of a set to place, by its property values
- `overrides` (optional): Property overrides for the instance
- `position` (optional): `{ x, y }` position
- `parentId` (optional): Node to place the instance in. When Figma refuses that, such as for another instance, the call fails and leaves no instance behind.

**Which variant is placed:** *Fork behaviour, from plugin revision 5.* Values are compared whole, so `{ Size: "S" }` never means `Size=Small`. When several variants fit, because `variant` leaves a property out, the one closest to the default variant is placed. Without `variant`, it's the default variant: the one Figma places too, which isn't always the first layer. When no variant fits, the default one is placed, and a warning says so: `No variant of "Button" has Size=XL. Its default variant, "Size=M, State=Default", was placed.`

**Returns:**
- Created instance with node ID
- `warnings`, when an override failed or no variant fitted

---

### `figma_create_component_set`

Create a component set with variants in one declarative call — replaces hand-written `figma_execute` + `figma.combineAsVariants()` scripts.

**When to Use:**
- Building a component's full variant matrix (states × sizes × …) from a single base component
- Combining existing loose components into a proper component set
- Any time you'd otherwise script `combineAsVariants` by hand

**Two modes:**

1. **Generate from a base component** — pass `baseComponentId` + `properties` (the variant axes matrix). The base is cloned for every combination of the axes, each variant named `Prop=Value` comma-joined (e.g. `State=hover, Size=sm`), then combined into a set. The base component itself becomes the **first variant** (same node ID), so existing instances of the base survive as instances of that variant.
2. **Combine existing components** — pass `componentIds`, optionally with `variantProperties` (aligned 1:1 by index) to rename each component to `Prop=Value` form before combining. Property names and values must not contain `=` or `,`.

**When it fails:** *Fork behaviour, from plugin revision 5.* Everything is checked before anything changes: the components, their names, that all variants have the same properties, and that no two have the same values. If Figma then refuses to make the set, the components get their names back and the copies are removed. If cleaning up fails too, the error says what's left, with its ID. When the set was made and a later step failed, the reply is an error with the set's ID, in `componentSet`, and the set stays: look at it before you call the tool again.

**How a name is read:** Figma splits a variant's name on each `,`, and each part needs one `=`, with a property before it and a value after it. A name without either character goes under `Property 1`. Any other name, such as `Size=S, Hover`, is refused: Figma would make a set with errors from it, and then its properties can't be read.

**Usage (axes matrix):**
```javascript
figma_create_component_set({
  baseComponentId: "123:456",
  properties: {
    State: ["default", "hover", "disabled"],
    Size: ["sm", "lg"]
  },                              // → 6 variants: State=default, Size=sm … State=disabled, Size=lg
  name: "Button",
  autoArrange: true               // labeled grid inside a white container
})
```

**Usage (combine existing components):**
```javascript
figma_create_component_set({
  componentIds: ["123:1", "123:2", "123:3"],
  variantProperties: [
    { State: "default" },
    { State: "hover" },
    { State: "disabled" }
  ],
  name: "Button"
})
```

**Parameters:**
- `baseComponentId` (optional): Node ID of an existing COMPONENT to use as the base. Mutually exclusive with `componentIds`.
- `properties` (required with `baseComponentId`): Variant property axes — `{ State: ["default", "hover"], Size: ["sm", "lg"] }`. Max 100 combinations.
- `componentIds` (optional): Node IDs of existing COMPONENT nodes to combine. Components already inside a component set are rejected.
- `variantProperties` (optional, only with `componentIds`): One property map per component, aligned by index. Without it, existing names are kept (one with neither `=` nor `,` becomes `Property 1=<name>`, and one that Figma can't read is refused).
- `name` (optional): Name for the component set (defaults to Figma's derived name)
- `parentId` (optional): Container frame/section to create the set in (defaults to current page)
- `position` (optional): `{ x, y }` position within the parent
- `autoArrange` (optional, default `false`): Lay the new set out as a labeled grid (columns = last property, rows = other properties) inside a white container — same in-place layout as `figma_arrange_component_set`
- `arrangeOptions` (optional): `gap`, `cellPadding`, `columnProperty` — used when `autoArrange` is true

**Naming convention:** Figma derives the variant property definitions from the `Prop=Value` names; they live on the **SET** (`componentPropertyDefinitions`), not on individual variants.

**Size guidance:** hard cap **100 variants**. The timeout auto-scales with variant count (~1.2s/variant, 30s floor / 2min cap) at every hop, but above **~40 variants** the single-pass clone+combine gets slow and the response carries a warning — prefer splitting large matrices into multiple sets (e.g. one set per Size).

**Returns:**
- The component set's `id`, `name`, and key
- Each variant's `name`, `nodeId`, and **`key`** — instantiate with a *variant's* key via `figma_instantiate_component`, not the set's key

---

### `figma_arrange_component_set`

Organize component variants into a professional component set with labels and proper structure.

**When to Use:**
- After creating multiple component variants
- Organizing messy component sets
- Adding row/column labels to variant grids
- Getting the purple dashed border Figma styling

**Usage:**
```javascript
figma_arrange_component_set({
  componentSetId: "123:456",     // Component set to arrange
  options: {
    gap: 24,                     // Gap between cells
    cellPadding: 20,             // Padding inside cells
    columnProperty: "State"      // Property to use for columns
  }
})
```

**Parameters:**
- `componentSetId` (optional): ID of component set to arrange (uses selection if not provided)
- `componentSetName` (optional): Find component set by name
- `options` (optional): Layout options
  - `gap`: Gap between grid cells (default: 24)
  - `cellPadding`: Padding inside each cell (default: 20)
  - `columnProperty`: Property to use for columns (default: auto-detect, usually "State"). One that the set doesn't have is refused, and nothing changes.

**Returns:**
- Arranged component set with:
  - White container frame with title
  - Row labels (vertically centered)
  - Column headers (horizontally centered)
  - Purple dashed border (Figma's native styling)
- `defaultVariant`: the set's default variant, `{ id, name }`. Figma takes the top-left one, so the default variant goes in the first row and column, and stays the default.
- `defaultVariantBefore`: only when Figma took another one all the same, the one it was before

**Example Result:**
```
┌─────────────────────────────────────────┐
│  Button                                 │
│         Default  Hover  Pressed  Disabled
│  ┌─────────────────────────────────────┐
│  │ Primary/Small  [btn] [btn] [btn] [btn]
│  │ Primary/Medium [btn] [btn] [btn] [btn]
│  │ Primary/Large  [btn] [btn] [btn] [btn]
│  │ Secondary/...  [btn] [btn] [btn] [btn]
│  └─────────────────────────────────────┘
└─────────────────────────────────────────┘
```

---

### `figma_create_slot`

Add a Figma Slot to a component with Figma's own `createSlot()`. Figma makes a `SLOT` component property with it, named after the slot. Renaming the slot later renames the property.

**Mode:** Local (requires Toko Relay)

```javascript
figma_create_slot({
  nodeId: "123:456",        // COMPONENT node (standalone OR a variant inside a set)
  name: "Content",          // optional slot layer name
  width: 320, height: 140,  // optional initial size (each independent)
  layoutMode: "VERTICAL",   // optional: NONE | HORIZONTAL | VERTICAL (GRID rejected by Figma)
  shareWith: "Content#12:34" // optional: the key of the SLOT property to share
})
// → { success, slot: { id, name, propertyKey, width, height, layoutMode, shared }, note }
```

*Fork behaviour, from plugin revision 5: slots on variants share a property.* When an instance switches to another variant, it keeps what's in its slot only if both variants' slots are on the same property. So call this on each variant that should have the slot, with the same `name`:

- **By name.** When the set already has a slot property called `name`, the new slot joins it. Without a `name`, it joins the one called `Slot`. If this variant already has a slot on that property, the new slot gets a property of its own.
- **By key.** `shareWith` names the property to join, as `figma_get_slots` or `figma_add_component_property` returns it. It works on a standalone component too. The slot takes the property's name, so leave `name` out.
- **`shared` in the reply** says whether the slot joined a property that was there already, and `note` says what that means for switching. A slot on a standalone component has neither, unless you gave `shareWith`.

These are refused, and nothing changes:
- `nodeId` is a component set. Give a variant's ID.
- The set has two or more slot properties with that name. The error lists their keys, for `shareWith`.
- `shareWith` isn't one of the component's properties, isn't a `SLOT`, or already has a slot in this component.
- `shareWith` comes with a `name` that isn't the property's.
- `width` or `height` is under 0.01, or `layoutMode` is `GRID`.

### `figma_get_slots`

List slots on a COMPONENT, COMPONENT_SET (aggregated across variants, each tagged with `variantId`/`variantName`), or INSTANCE. Returns ids, names, property keys, dimensions, layout mode, and current children. Use on an instance before `figma_append_to_slot` to discover slot names.

A slot on an instance also has `limitViolations`: which of the slot's limits its content breaks (`BELOW_MIN`, `ABOVE_MAX`, `HAS_NON_PREFERRED`), or `[]` for none. Figma reports the limits and doesn't enforce them. A main component's slot has none to report. For a layer that became a slot after Toko Relay was opened, Figma sometimes can't say yet. Then `needsReopen: true` stands in for them: close Toko Relay and run it again.

*Fork behaviour, from plugin revision 5:* a slot inside a nested instance is listed too, with that instance's ID and name in `nestedInstanceId` and `nestedInstanceName`. To use such a slot by name, give that ID as `instanceId`. A slot without the two is the node's own.

**Mode:** Local (requires Toko Relay)

### `figma_append_to_slot`

Put content in a slot, on an instance or on a main component. Slot content **cannot** be set through `figma_set_instance_properties`: Figma refuses slot values there. Use this tool instead.

**Mode:** Local (requires Toko Relay)

```javascript
// Clone an existing node into the slot
figma_append_to_slot({
  instanceId: "123:789", slotName: "Content",  // or slotId directly
  sourceNodeId: "123:111",                     // node to clone (clone: false moves it)
  clearExisting: true                           // optional: replace current content
})

// Or create new content in place
figma_append_to_slot({
  instanceId: "123:789", slotName: "Content",
  nodeType: "TEXT",                            // FRAME | RECTANGLE | ELLIPSE | TEXT | LINE | POLYGON | STAR | VECTOR
  properties: { text: "Hello", name: "Label", width: 200, height: 24 }
})
```

**Which slot.** `slotName` means one of the instance's own slots. When a nested instance has a slot with that name, or two of the instance's own slots do, the error lists the IDs to use as `slotId`.

**A refused append changes nothing** (*fork behaviour, from plugin revision 5*). The new content goes in first, and only then does `clearExisting` remove the old layers. If Figma refuses the content, the slot keeps what it had, and a copy or a new layer made for the call is removed again. If an old layer can't be removed afterwards, the new content stays in, and `slot.notRemoved` and `warning` name what's left. A layer that was in this slot already can be moved to its end with `clone: false`, and `clearExisting` keeps it.

**What a slot doesn't take:**
- a main component or a component set. Put in an instance of it.
- in a main component's own slot, an instance of that same component. An instance's slot takes it.
- with `clone: false`, a layer that's linked to a component property, or a frame with one inside, or a slot. Moving it would cut the link, and instances would lose the text or visibility they set. Leave `clone` out to put in a copy, which has no links. An instance of a component that has slots can be moved.

**An instance's slot stops following its main component** once you change what's in it. Its content stays when the main component's slot changes. The reply says so in `note`, and has the slot's `limitViolations` or `needsReopen`, as `figma_get_slots` does. `figma_reset_slot` brings the main component's content back. Filling a slot of an instance that sits in another slot counts as a change to that outer slot too.

A slot without auto layout puts the new content at its top left corner.

### `figma_reset_slot`

Reset a slot on an instance to the main component's slot content, dropping the instance's edits to it. If the main component's slot has something in it, that comes back: the slot isn't left empty. Takes `slotId`, or `instanceId` and `slotName`. The reply's `childCount` is how many layers are in the slot afterwards. When Figma resets the slot and then can't read it, the reply is still a success, without `childCount` and with the reason in `warnings`.

It works only on an instance's slot. A main component's has nothing to reset to, so that's refused. Sometimes Figma can't reset a layer that became a slot after Toko Relay was opened. Then the error says to close Toko Relay and run it again.

**Mode:** Local (requires Toko Relay)

### `figma_add_slot_property`

Turn an existing frame into a slot. Prefer `figma_create_slot` for a new one. Give one of these:

- `propertyName` adds a new `SLOT` property and puts the frame on it. `description` and `preferredValues` go with it. `preferredValues` are the components Figma suggests for the slot, not the only ones it takes.
- `propertyKey` puts the frame on a `SLOT` property that the component already has (*fork addition*). Do this for the frames in a set's other variants, so that an instance keeps its slot's content when it switches variant.

```javascript
figma_add_slot_property({ nodeId: "123:450", frameNodeId: "123:460", propertyName: "Content" })
// → { success, result: { propertyKey: "Content#12:34", frameId, frameName, shared: false } }
figma_add_slot_property({ nodeId: "123:450", frameNodeId: "123:470", propertyKey: "Content#12:34" })
// → { success, result: { propertyKey: "Content#12:34", frameId, frameName, shared: true } }
```

`nodeId` is a component, or a component set with the frame directly inside one of its variants. The frame's layer takes the property's name, and keeps its other property links. If Figma refuses the frame, the new property is removed again.

*Fork behaviour:* a frame that holds a layer linked to a component property is refused, and nothing changes. Figma would cut that link without saying so, and instances would lose the text, visibility or component they set there. Move the layer out of the frame first, or remove its link. An instance in the frame can have links of its own inside it.

When the component already has a slot property called `propertyName`, the frame still gets a new one, and `note` names the other and says how to join it.

**Mode:** Local (requires Toko Relay)

---

### `figma_set_description`

Add or update the description of a component or component set. Other layers and styles aren't supported.

**When to Use:**
- Documenting components for developers
- Adding usage guidelines
- Writing design system documentation

**Usage:**
```javascript
figma_set_description({
  nodeId: "123:456",
  description: "Primary action button. Use for main CTAs."
})

// With formatting
figma_set_description({
  nodeId: "123:456",
  description: "Primary action button",
  descriptionMarkdown: "Primary action button.\n\n**Variants:**\n- Size\n    - Small\n    - Large"
})
```

**Parameters:**
- `nodeId` (required): The component or component set
- `description` (required): Plain text
- `descriptionMarkdown` (optional): Markdown, which takes the place of `description`: Figma keeps one text and makes the plain one from it. An empty one counts as left out.

**What Figma changes:** *Fork addition, from plugin revision 5.* Figma has headings with `#` and `##` only, and makes plain text of the smaller ones. It flattens a list nested by 2 spaces, so nest by 4. It takes the first word of a code block without a language for its language. The reply has the markdown as Figma kept it, and a warning when that says something else than what was sent. Another spelling, such as `-` for a `*` bullet, gets none.

**Returns:**
- `node`: `id`, `name`, `description` and `descriptionMarkdown`, as Figma has them now
- `warnings`, when Figma changed what the markdown says

**Note:** Descriptions appear in Figma's Dev Mode for developers.

---

## 🔧 Node Manipulation Tools

### `figma_resize_node`

Resize a node.

**Usage:**
```javascript
figma_resize_node({
  nodeId: "123:456",
  width: 200,
  height: 100
})

// Only the width
figma_resize_node({
  nodeId: "123:456",
  width: 200
})
```

**Parameters:**
- `nodeId` (required): The node to resize
- `width` (required): New width in pixels
- `height` (optional): New height in pixels. Left out, the layer keeps the height it has.
- `withConstraints` (optional): Whether the layers inside follow their constraints (default: `true`)

**Text without a height:** *Fork addition, from plugin revision 5.* Text that sets its own height goes on doing so: it wraps at the new width, and its height follows. Text that also set its own width now has a fixed one. Text in a fixed box keeps its box. Wrapping needs the text's fonts, so when this computer lacks one, the resize is refused before anything changes.

**Returns:**
- `node`: `id` and `name`, and the `width` and `height` it ended up with. They can differ from what was asked for.
- `node.sizingChanged`, when the resize changed how the layer sizes itself: a list of `{ mode, from, to }`, such as `{ mode: "layoutSizingHorizontal", from: "FILL", to: "FIXED" }`. Figma does this in a drag too. It isn't put back, because the call asked for a size.

---

### `figma_move_node`

Move a node to a specific position.

**Usage:**
```javascript
figma_move_node({
  nodeId: "123:456",
  x: 100,
  y: 200
})
```

---

### `figma_clone_node`

Create a copy of a node.

**Usage:**
```javascript
figma_clone_node({
  nodeId: "123:456"
})

// Make a new variant from one that's there
figma_clone_node({
  nodeId: "123:456",
  variantName: "Size=S, State=Pressed"
})
```

**Parameters:**
- `nodeId` (required): Node to copy
- `variantName` (optional): Only for a variant: makes the copy a new variant of the same set, with this name

**Where the copy goes:** on the page that's open in Figma, with the original's `x` and `y`. So when the original is inside a frame or on another page, the copy isn't next to it.

**Copying a variant:** *Fork behaviour, from plugin revision 5.* A plain copy of a variant isn't one: it's a component of its own, outside the set, and its layers lose their links to the set's properties. The reply warns about it. With `variantName`, the copy goes into the set, below the other variants, with its links and slots. The name gives each of the set's properties a value. A new value is fine, but the set can't have that combination already. Everything is checked before the copy is made, and a copy that can't be finished is removed. To lay the set out again, use `figma_arrange_component_set`.

**Returns:**
- `clonedNode`: the copy's `id`, `name`, `x`, `y` and `parentId`
- `warnings`, for a plain copy of a variant, or when the set's default variant changed

---

### `figma_delete_node`

Delete a node from the canvas.

**Usage:**
```javascript
figma_delete_node({
  nodeId: "123:456"
})
```

**Parameters:**
- `nodeId` (required): Node to delete
- `deleteComponents` (optional): `true` also deletes the main components and component sets inside the node

**Main components inside:** *Fork behaviour, from plugin revision 5.* Deleting a frame, group, section or page that holds a main component turns that component's instances into plain frames, on every page. So the tool refuses, and names the components with their IDs. Move them out first, or pass `deleteComponents: true`: the components then go first, which keeps their instances instances, and `deleted.components` lists them. Deleting a component or a component set itself doesn't have this effect.

**Also refused:** the document, the only page in the file, and the page in view, which Figma can't delete: open another one first. If a page takes too long to load, nothing is deleted, so a time-out never hides a delete.

**Undo:** one undo in Figma brings everything back.

**Returns:**
- `deleted`: the node's `id` and `name`, and `components` (`{ id, name, type }` each) when components inside it went too

---

### `figma_rename_node`

Rename a node.

**Usage:**
```javascript
figma_rename_node({
  nodeId: "123:456",
  newName: "Header Section"
})
```

Renaming a main component's slot also renames its `SLOT` property, in every variant that shares it, and that changes the property's key. The reply's `node.propertyKey` is the key to use from then on. Renaming an instance's slot changes only that layer, and `propertyKey` is the key it's on.

---

### `figma_set_text`

Set the text of a text layer, and optionally its font and size.

**Usage:**
```javascript
figma_set_text({
  nodeId: "123:456",
  text: "Hello World"
})

// Only the font and size: pass the text it has
figma_set_text({
  nodeId: "123:456",
  text: "Hello World",
  fontStyle: "Semi Bold",
  fontSize: 24
})
```

**Parameters:**
- `nodeId` (required): The text layer
- `text` (required): Its text
- `fontSize` (optional): 1 or more
- `fontFamily` (optional): Such as `"Inter"`. Without `fontStyle`, each part of the text keeps its style. A part whose style the new family lacks gets Regular, with a warning.
- `fontStyle` (optional): Such as `"Bold"`. Without `fontFamily`, the text keeps its family.

**Finding the font:** *Fork behaviour, from plugin revision 5.* Case, spaces, hyphens and underscores don't matter, so `"Semibold"` finds Inter's `Semi Bold`. An exact name comes first. The font is found before anything changes, and the call is refused, with the text as it was, when:
- the family isn't on this computer, or doesn't have the style. The error lists the styles it has;
- the text uses several families and only `fontStyle` is given. Pass `fontFamily` too;
- the text's own font isn't on this computer. Pass a `fontFamily` and `fontStyle` that are;
- somebody edited the text while the fonts loaded. Try again.

**What it changes:** only what differs. Text, a font or a size that already matches isn't written, because writing the same value again would still take a text style off. New text drops formatting on parts of the old one, such as a bold word or a link: that's how Figma does it, and a warning says so.

**Text styles:** a new font or size takes the text style off the parts it changes. New text on its own can take off a style that only a part of the old text had. The warning names each style that's gone, with its ID.

**Variables:** a new font or size also takes off the variable that set it, such as one for the size. The warning names it.

**In an instance:** if Figma leaves a text as it was, which can happen when a component property sets it, the error says so. Use `figma_set_instance_properties` for that text.

**Returns:**
- `node`: `id`, `name`, `characters`, the `fonts` and `fontSizes` the text now has, and `changed`: which of `font`, `text` and `size` were written
- `warnings`, for a text style or a variable that's gone, or a part that got Regular

When a later step fails, the error says what had already changed. One undo takes it back.

---

### `figma_set_fills`

Set the fill colors of a node.

**Usage:**
```javascript
figma_set_fills({
  nodeId: "123:456",
  fills: [{ type: "SOLID", color: "#FF0000" }]
})
```

---

### `figma_set_strokes`

Set the stroke colors of a node.

**Usage:**
```javascript
figma_set_strokes({
  nodeId: "123:456",
  strokes: [{ type: "SOLID", color: "#000000" }],
  strokeWeight: 2
})
```

---

### `figma_create_child`

Create a child node inside a parent.

**Usage:**
```javascript
figma_create_child({
  parentId: "123:456",
  nodeType: "FRAME",
  properties: { name: "New Frame", width: 320, height: 200 }
})

// Text that wraps at 240 px
figma_create_child({
  parentId: "123:456",
  nodeType: "TEXT",
  properties: { text: "A longer paragraph…", width: 240 }
})
```

**Parameters:**
- `parentId` (required): The parent
- `nodeType` (required): `RECTANGLE`, `ELLIPSE`, `FRAME`, `TEXT`, `LINE`, `POLYGON`, `STAR` or `VECTOR`
- `properties` (optional): `name`, `x`, `y`, `width`, `height`, `fills` (solid colors as hex strings), and `text` for a `TEXT` node

**How a text is sized:** *Fork behaviour, from plugin revision 5.* With only a `width`, it wraps at that width and is as tall as its text, also when the text changes later. With a `height`, it's a fixed box, 100 px wide when it's empty and no `width` is given. With neither, it's as wide and as tall as its text.

---

## 🏷️ Component Property Tools

### `figma_add_component_property`

Add a new property to a component.

**Usage:**
```javascript
figma_add_component_property({
  nodeId: "123:456",
  propertyName: "Show Icon",
  type: "BOOLEAN",
  defaultValue: true
})
```

**Parameters:**
- `nodeId` (required): Component node ID
- `propertyName` (required): Name for the new property
- `type` (required): `"BOOLEAN"`, `"TEXT"`, `"INSTANCE_SWAP"`, `"VARIANT"` or `"SLOT"`
- `defaultValue`: Default value for the property. Required for `TEXT`, `INSTANCE_SWAP` (a component ID) and `VARIANT` (an option's name). A `BOOLEAN` is `false` without one, and a `SLOT` has none
- `description` (optional): Only for a `SLOT`
- `preferredValues` (optional): Preferred components, for an `INSTANCE_SWAP` or a `SLOT`

A new `SLOT` property has no slot on it yet. Make one with `figma_create_slot` and `shareWith`, or put a frame on it with `figma_add_slot_property` and `propertyKey`.

---

### `figma_edit_component_property`

Edit an existing component property.

**Usage:**
```javascript
figma_edit_component_property({
  nodeId: "123:456",
  propertyName: "Label",
  newValue: {
    name: "Button Text",
    defaultValue: "Click me"
  }
})
```

---

### `figma_delete_component_property`

Remove a property from a component.

**Usage:**
```javascript
figma_delete_component_property({
  nodeId: "123:456",
  propertyName: "Deprecated Prop#12:34"  // the full name, suffix included
})
```

Deleting a `SLOT` property turns its slots into plain frames, which keep their own content. The reply lists them in `noLongerSlots`, each with its `id` and `name`, and its `variantId` and `variantName` in a set (*fork addition, from plugin revision 5*: an older plugin's reply has no list). **Whatever instances had added or changed in those slots is gone**, and the component's own content shows instead. An undo in Figma brings it back. When Toko Relay couldn't check which slots used the property, the reply has a `warning` in place of the list.

---

## 📦 Design System Kit

### `figma_get_design_system_kit`

Extract your entire design system — tokens, components, and styles — in a single call. This is the **preferred tool** for design system extraction, replacing separate calls to `figma_get_variables`, `figma_get_component`, and `figma_get_styles`.

Returns component visual specs (exact colors, padding, typography, layout), rendered screenshots, token values per mode (light/dark), and resolved style values. Ideal for AI code generation — the `visualSpec` data provides pixel-accurate reproduction data.

**Usage:**
```javascript
// Full design system extraction
figma_get_design_system_kit({
  fileKey: "abc123def"
})

// Only tokens and components, with images
figma_get_design_system_kit({
  fileKey: "abc123def",
  include: ["tokens", "components"],
  includeImages: true
})

// Specific components only
figma_get_design_system_kit({
  fileKey: "abc123def",
  include: ["components"],
  componentIds: ["1:234", "5:678"]
})

// Compact format for large design systems
figma_get_design_system_kit({
  fileKey: "abc123def",
  format: "compact"
})
```

**Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `fileKey` | string | *(current file)* | Figma file key. If omitted, extracted from the current browser URL. |
| `include` | array | `["tokens", "components", "styles"]` | Which sections to include. |
| `componentIds` | array | *(all)* | Specific component node IDs to include. If omitted, all published components are returned. |
| `includeImages` | boolean | `false` | Include image URLs for components (adds latency). |
| `format` | `"full"` \| `"summary"` \| `"compact"` | `"full"` | Response detail level. |

**Format options:**
- **`full`** — Complete data with visual specs and resolved style values. Best for implementing specific components.
- **`summary`** — Strips variant-level visual specs (medium payload). Good for overview + a few deep-dives.
- **`compact`** — Only names, types, and property definitions. Best for large design systems or getting an inventory.

**Adaptive compression:** Regardless of format setting, responses are automatically compressed if they exceed safe size limits for the AI context window.

**Returns:**
- `tokens` — Variables grouped by collection, with full mode support (light/dark/etc.)
- `components` — Published components with property definitions, variant specs, and visual specs (fills, strokes, effects, corner radius, layout, typography). Colours are `#RRGGBB`, or `#RRGGBBAA` when the colour itself is translucent, and a paint's `opacity` is reported next to its colour, never folded into it. A solid paint's CSS colour is its colour with its alpha multiplied by the paint's `opacity` (1 when absent). `effects` are in Figma's order, where the last is drawn on top, so CSS `box-shadow` needs them reversed. A shadow with `spreadDrawn: false` has a `spread` Figma doesn't draw on that layer
- `styles` — Color, text, effect and grid styles with resolved values. Each style's `resolvedValue` holds only what its type has: `fills` for a colour style, `typography` for a text style and `effects` for an effect style. A grid style's `resolvedValue` is empty, because the kit doesn't read layout grids. A style's `resolvedValue` fills report a paint's `opacity` next to its colour, never folded into it. A solid paint's CSS colour is its colour with its alpha multiplied by the paint's `opacity` (1 when absent). An effect style's shadow with `spreadDependsOnLayer: true` has its spread drawn only on a rectangle, an ellipse, or a frame, component, instance or component set with Clip content on and a visible fill
- `ai_instruction` — Guidance for the AI on how to use the extracted data
- `errors` — Any sections that failed to extract (partial results are still returned)

**Example response structure:**
```json
{
  "fileKey": "abc123",
  "fileName": "My Design System",
  "generatedAt": "2025-01-15T10:30:00Z",
  "format": "full",
  "tokens": {
    "collections": [{
      "name": "Colors",
      "modes": [{ "name": "Light" }, { "name": "Dark" }],
      "variables": [{
        "name": "primary",
        "type": "COLOR",
        "valuesByMode": {
          "Light": { "r": 0.26, "g": 0.46, "b": 1 },
          "Dark": { "r": 0.37, "g": 0.64, "b": 0.98 }
        }
      }]
    }],
    "summary": { "totalCollections": 3, "totalVariables": 45 }
  },
  "components": {
    "items": [{
      "name": "Button",
      "properties": { "variant": { "type": "VARIANT", "values": ["primary", "secondary"] } },
      "variants": [{ "name": "variant=primary", "id": "1:234" }],
      "visualSpec": {
        "fills": [{ "type": "SOLID", "color": "#4375FF" }],
        "cornerRadius": 8,
        "layout": { "mode": "HORIZONTAL", "paddingTop": 12, "paddingLeft": 24 }
      }
    }],
    "summary": { "totalComponents": 12, "totalComponentSets": 5 }
  },
  "styles": {
    "items": [{ "name": "Primary/Default", "styleType": "FILL", "resolvedValue": { "fills": [{ "color": "#4375FF" }] } }],
    "summary": { "totalStyles": 28 }
  }
}
```

---

## 📊 Design System Summary Tools

`figma_get_design_system_summary`, `figma_search_components`, `figma_get_component_details` and `figma_get_token_values` read one design-system manifest: the file's components and tokens, read through the plugin. Each takes an optional `fileKey` and reads that file's manifest, whichever file is active; without it, they read the active file's. Each file keeps its own cached manifest, so a call on one file is never answered from another file's, and `forceRefresh` rebuilds only the file it's given. A `fileKey` whose file isn't connected is refused before the cache is read, so a manifest cached for a file that has since closed isn't served. See [Targeting a file](#targeting-a-file-filekey).

**When a load fails.** A manifest is built from two loads, the component scan and the variable read, and a failed load is never cached. A tool whose answer needs the load that failed answers with an error (`isError`), not with empty data, so a failed load never reads as an empty file: `figma_search_components` and `figma_get_component_details` after a failed component scan, and `figma_get_token_values` after a failed variable read. The error says what couldn't be loaded, from which file, and the load's own error, and the `hint` says to make sure the plugin is running in that file. Search's error has `searched: false`: the search didn't run, which isn't the same as a search that matched nothing (that one still succeeds with no results). `figma_get_design_system_summary` is an error (`success: false`) after a failed component scan, with `categories`, `totals.components` and `totals.componentSets` `null`, and its token counts kept unless the variable read failed too. After a failed variable read alone it still succeeds, with a warning, and `tokens` and `totals.tokens` are `null`: unknown, not 0. A load a tool doesn't need is reported in its `warnings`, and the reply otherwise succeeds.

### `figma_get_design_system_summary`

Get a high-level overview of the design system in the active file, or in the file `fileKey` names.

**Usage:**
```javascript
figma_get_design_system_summary()
```

**Returns:**
- Component count and categories
- Variable collections and counts
- Style summary (colors, text, effects)
- Page structure overview

---

### `figma_get_token_values`

Get all variable values organized by collection and mode.

**Usage:**
```javascript
figma_get_token_values({
  type: "colors",              // Optional: "colors", "spacing" or "all" (default)
  filter: "primary",           // Optional: only token names containing this
  limit: 50,                   // Optional: max tokens per type (default: 50, max: 100)
  fileKey: "aBcD1234EfGh5678"  // Optional: a connected file instead of the active file
})
```

**Returns:**
- Variables organized by collection
- Values for each mode
- Variable metadata

---

## AI Decision Guide: Which Tool to Use?

### For Design System Extraction

| Task | Tool |
|------|------|
| **Get everything at once** (tokens + components + styles) | `figma_get_design_system_kit` |
| Get only tokens/variables | `figma_get_design_system_kit` with `include: ["tokens"]` |
| Get only components with visual specs | `figma_get_design_system_kit` with `include: ["components"]` |
| Get variables with multi-format export (CSS, Tailwind, Sass) | `figma_get_variables` |
| Get a quick overview (counts, categories) | `figma_get_design_system_summary` |
| Feed a design system to an AI code generator | `figma_get_design_system_kit` |

> **Tip:** Prefer `figma_get_design_system_kit` over calling `figma_get_variables`, `figma_get_component`, and `figma_get_styles` separately. It returns all three in a single optimized call with visual specs and resolved values.

### For Design Creation

| Task | Tool | Example |
|------|------|---------|
| Create UI components | `figma_execute` | Buttons, cards, modals |
| Create frames/layouts | `figma_execute` | Auto-layout containers |
| Add text | `figma_execute` | Labels, headings, paragraphs |
| Create shapes | `figma_execute` | Icons, decorations |
| Modify existing elements | `figma_execute` | Change colors, resize |
| Create pages | `figma_execute` | Organize file structure |

### For Variable Management

| Task | Tool |
|------|------|
| Create new token collection | `figma_create_variable_collection` |
| Add a single design token | `figma_create_variable` |
| Add multiple design tokens (3+) | `figma_batch_create_variables` |
| Change a single token value | `figma_update_variable` |
| Change multiple token values (3+) | `figma_batch_update_variables` |
| Set up a full token system from scratch | `figma_setup_design_tokens` |
| Reorganize token names | `figma_rename_variable` |
| Remove tokens | `figma_delete_variable` |
| Add themes (Light/Dark) | `figma_add_mode` |
| Rename themes | `figma_rename_mode` |

### For Design-Code Parity

| Task | Tool |
|------|------|
| Compare Figma specs against code | `figma_check_design_parity` |
| Generate component documentation | `figma_generate_component_doc` |
| Audit component before sign-off | `figma_check_design_parity` |
| Create design system reference docs | `figma_generate_component_doc` |
| Notify designers of parity drift | `figma_post_comment` |
| Review existing feedback threads | `figma_get_comments` |
| Clean up resolved feedback | `figma_delete_comment` |

### Prerequisites Checklist

Before using write tools, ensure the following:

1. ✅ Running in **Local Mode** (NPX/Git)
2. ✅ **Toko Relay plugin** is running in your Figma file
3. ✅ `figma_get_status` returns `setup.valid: true`

---

## 🔍 Design-Code Parity Tools

### `figma_check_design_parity`

Compare a Figma component's design specs against your code implementation. Produces a scored parity report with actionable fix items.

**When to Use:**
- Before sign-off on a component implementation
- During design system audits to catch drift between design and code
- To verify that code accurately reflects the design spec

**Usage:**
```javascript
figma_check_design_parity({
  fileUrl: 'https://figma.com/design/abc123',
  nodeId: '695:313',
  codeSpec: {
    visual: {
      backgroundColor: '#FFFFFF',
      borderColor: '#E4E4E7',
      borderRadius: 12,
      opacity: 1
    },
    spacing: {
      paddingTop: 24,
      paddingRight: 24,
      paddingBottom: 24,
      paddingLeft: 24,
      gap: 24
    },
    componentAPI: {
      props: [
        { name: 'className', type: 'string', required: false },
        { name: 'children', type: 'ReactNode', required: false }
      ]
    },
    metadata: {
      name: 'Card',
      filePath: 'src/components/card/card.tsx'
    }
  },
  canonicalSource: 'design',
  enrich: true
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL (uses current URL if omitted)
- `nodeId` (required): Component node ID
- `codeSpec` (required): Structured code-side data with sections:
  - `visual`: backgroundColor, borderColor, borderRadius, opacity, shadow, etc.
  - `spacing`: paddingTop/Right/Bottom/Left, gap, width, height, minWidth, maxWidth
  - `typography`: fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, color
  - `tokens`: usedTokens array, hardcodedValues array, tokenCoverage percentage
  - `componentAPI`: props array (name, type, required, defaultValue, description)
  - `accessibility`: role, ariaLabel, keyboardInteraction, focusManagement, contrastRatio
  - `metadata`: name, filePath, version, status, tags, description
- `canonicalSource` (optional): Which source is truth — `"design"` (default) or `"code"`
- `enrich` (optional): Enable token/enrichment analysis (default: true)

**Returns:**
- `summary`: Total discrepancies, parity score (0-100), counts by severity (critical/major/minor/info), categories breakdown
- `discrepancies`: Array of property mismatches with category, severity, design value, code value, and suggestion
- `actionItems`: Structured fix instructions specifying which side to fix, which Figma tool or code change to apply
- `designData`: Raw Figma data extracted from the component (fills, strokes, spacing, properties)
- `codeData`: The codeSpec as provided
- `ai_instruction`: Structured presentation guide for consistent report formatting

**Parity Score:**
`score = max(0, 100 - (critical×15 + major×8 + minor×3 + info×1))`

**COMPONENT_SET Handling:**
When given a COMPONENT_SET node, the tool automatically resolves to the default variant for visual comparisons (fills, strokes, spacing, typography): the one with the properties' default values, which isn't always the first layer. Component property definitions and naming are read from the COMPONENT_SET itself.

---

### `figma_generate_component_doc`

Generate platform-agnostic markdown documentation for a component by merging Figma design data with code-side info. Output is compatible with Docusaurus, Mintlify, ZeroHeight, Knapsack, Supernova, and any markdown-based docs platform.

**When to Use:**
- Generating design system component documentation
- Creating developer handoff documentation
- Building a component reference library

**Usage:**
```javascript
figma_generate_component_doc({
  fileUrl: 'https://figma.com/design/abc123',
  nodeId: '695:313',
  codeInfo: {
    importStatement: "import { Button } from '@mylib/ui'",
    props: [
      { name: 'variant', type: "'primary' | 'secondary' | 'ghost'", required: false, defaultValue: "'primary'", description: 'Visual style variant' },
      { name: 'size', type: "'sm' | 'md' | 'lg'", required: false, defaultValue: "'md'", description: 'Button size' }
    ],
    events: [
      { name: 'onClick', payload: 'React.MouseEvent<HTMLButtonElement>', description: 'Fires when clicked' }
    ],
    usageExamples: [
      { title: 'Basic', code: '<Button>Click me</Button>' },
      { title: 'Destructive', code: '<Button variant="destructive"><Trash2 /> Delete</Button>' }
    ]
  },
  systemName: 'MyDesignSystem',
  includeFrontmatter: true,
  enrich: true
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL (uses current URL if omitted)
- `nodeId` (required): Component node ID
- `codeInfo` (optional): Code-side documentation info. Read the component source code first, then fill in relevant sections:
  - `importStatement`: Import path
  - `filePath`: Component file path
  - `packageName`: Package name
  - `props`: Array of prop definitions (name, type, required, defaultValue, description)
  - `events`: Array of event definitions (name, payload, description)
  - `slots`: Array of slot/sub-component definitions (name, description)
  - `usageExamples`: Array of code examples (title, code, language)
  - `changelog`: Version history entries (version, date, changes)
  - `variantDefinition`: CVA or variant definition code block (rendered in Implementation section)
  - `subComponents`: Array of composable sub-parts (name, description, element, dataSlot, props)
  - `sourceFiles`: Array of related files (path, role, variants, description) — used for Source Files table and Storybook link detection
  - `baseComponent`: Base component attribution (name, url, description) — e.g., "Built on shadcn/ui Alert"
- `sections` (optional): Toggle individual sections on/off (overview, statesAndVariants, visualSpecs, implementation, accessibility, changelog)
- `outputPath` (optional): Suggested file path for saving
- `systemName` (optional): Design system name for documentation headers
- `enrich` (optional): Enable enrichment analysis (default: true)
- `includeFrontmatter` (optional): Include YAML frontmatter metadata (default: true)

**Returns:**
- `componentName`: Resolved component name
- `markdown`: Complete markdown documentation with frontmatter, overview, states & variants, visual specs, implementation, accessibility sections
- `includedSections`: Which sections were generated
- `dataSourceSummary`: What data sources were available (Figma enriched, code info, variables, styles)
- `suggestedOutputPath`: Where to save the file
- `ai_instruction`: Guidance for the AI on next steps (saving file, asking user for path)

**COMPONENT_SET Handling:**
Same as parity checker — resolves to default variant for visual specs, reads property definitions from the COMPONENT_SET.

---

## 💬 Comment Tools

### `figma_get_comments`

Get comments on a Figma file. Returns comment threads with author, message, timestamps, and pinned node locations.

**When to Use:**
- Reviewing feedback threads on a design file
- Checking for open comments before a release
- Retrieving comment IDs to reply to or delete

**Usage:**
```javascript
figma_get_comments({
  fileUrl: 'https://figma.com/design/abc123',
  include_resolved: false,
  as_md: true
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL (uses current URL if omitted)
- `as_md` (optional): Return comment message bodies as markdown (default: false)
- `include_resolved` (optional): Include resolved comment threads (default: false)

**Returns:**
- `comments`: Array of comment objects with `id`, `message`, `user`, `created_at`, `resolved_at`, `client_meta` (pinned location)
- `summary`: Total, active, resolved, and returned counts

---

### `figma_post_comment`

Post a comment on a Figma file, optionally pinned to a specific design node. Supports replies to existing threads.

**When to Use:**
- After `figma_check_design_parity` to notify designers of drift
- Leaving feedback on specific components or elements
- Replying to an existing comment thread

**Usage:**
```javascript
// Pin a comment to a specific node
figma_post_comment({
  fileUrl: 'https://figma.com/design/abc123',
  message: 'Border-radius in code uses 8px but Figma shows 6px. Please update.',
  node_id: '695:313'
})

// Reply to an existing comment thread
figma_post_comment({
  fileUrl: 'https://figma.com/design/abc123',
  message: 'Fixed in the latest push.',
  reply_to_comment_id: '1627922741'
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL (uses current URL if omitted)
- `message` (required): The comment message text
- `node_id` (optional): Node ID to pin the comment to (e.g., `'695:313'`)
- `x` (optional): X offset for comment placement relative to the node
- `y` (optional): Y offset for comment placement relative to the node
- `reply_to_comment_id` (optional): ID of an existing comment to reply to

**Returns:**
- `comment`: Created comment object with `id`, `message`, `created_at`, `user`, `client_meta`

> **Warning:** **@mentions are not supported via the API.** Including `@name` in the message renders as plain text, not a clickable Figma mention tag. Clickable @mentions with notifications are a Figma UI-only feature. To notify specific people, share the comment link or use Figma's built-in notification system.

---

### `figma_delete_comment`

Delete a comment from a Figma file by its comment ID.

**When to Use:**
- Cleaning up test or outdated comments
- Removing resolved feedback after fixes are confirmed
- Managing comment threads programmatically

**Usage:**
```javascript
figma_delete_comment({
  fileUrl: 'https://figma.com/design/abc123',
  comment_id: '1627922741'
})
```

**Parameters:**
- `fileUrl` (optional): Figma file URL (uses current URL if omitted)
- `comment_id` (required): The ID of the comment to delete (get IDs from `figma_get_comments`)

**Returns:**
- `success`: Boolean indicating deletion success
- `deleted_comment_id`: The ID that was deleted

---

## 📝 Annotation Tools

Annotation tools require the Toko Relay plugin to be running in Figma. Annotations are distinct from comments: they are node-level design specs that can pin specific properties (fills, width, typography, etc.) and support markdown-formatted labels. Designers use them to communicate animation timings, accessibility requirements, interaction specs, and other implementation details.

### `figma_get_annotations`

Read annotations from a Figma node. Annotations are designer-authored specs attached to nodes — they can include notes (plain text or markdown), pinned design properties (fills, width, fontSize, etc.), and category labels.

**Mode:** Local

**When to Use:**
- Discovering designer specs on a component before implementation
- Reading animation timings, interaction behaviors, or accessibility requirements
- Getting all annotations across a component tree for documentation

**Usage:**
```javascript
// Read annotations from a component
figma_get_annotations({ nodeId: '695:313' })

// Read annotations from a component and all its children
figma_get_annotations({ nodeId: '695:313', include_children: true, depth: 3 })
```

**Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `nodeId` | string | Yes | Node ID to read annotations from (e.g., '695:313') |
| `include_children` | boolean | No | Also read annotations from child nodes (default: false) |
| `depth` | number | No | How many levels deep to traverse when include_children is true (default: 1, max recommended: 5) |

**Returns:**
- `nodeId`, `nodeName`, `nodeType`: The target node info
- `annotations`: Array of annotations with `label`, `labelMarkdown`, `properties` (pinned design properties), `categoryId`, `categoryName`
- `annotationCount`: Number of annotations on this node
- `children`: (when include_children=true) Array of child nodes with their annotations
- `childAnnotationCount`: Total annotations across children
- `availableCategories`: List of annotation categories in the file, each `{ id, label, color, isPreset }`

### `figma_set_annotations`

Write or clear annotations on a Figma node. Supports plain text labels, rich markdown labels, pinned design properties, and annotation categories. This operation is undoable in Figma (Cmd+Z).

**Mode:** Local

**When to Use:**
- Documenting animation timings and easing curves on components
- Adding accessibility requirements to design nodes
- Communicating implementation notes from design reviews
- Clearing outdated annotations after implementation is complete

**Usage:**
```javascript
// Write annotations with markdown and pinned properties
figma_set_annotations({
  nodeId: '695:313',
  annotations: [
    { label: 'Supports keyboard navigation via Tab and Enter' },
    {
      labelMarkdown: '**Animation:** Press uses `ease-out` with `150ms`',
      properties: [{ type: 'fills' }, { type: 'padding' }],
      categoryId: '1026:1'
    }
  ]
})

// Append to existing annotations
figma_set_annotations({
  nodeId: '695:313',
  annotations: [{ label: 'Min touch target: 44x44px' }],
  mode: 'append'
})

// Clear all annotations
figma_set_annotations({ nodeId: '695:313', annotations: [] })
```

**Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `nodeId` | string | Yes | Node ID to write annotations to (e.g., '695:313') |
| `annotations` | array | Yes | Array of annotation objects (see below). Pass `[]` to clear all annotations. |
| `mode` | string | No | `replace` (default) overwrites all existing annotations. `append` adds to existing. |

**Annotation object fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `label` | string | No | Plain text annotation label |
| `labelMarkdown` | string | No | Rich text with markdown (bold, italic, links, lists, code, headers) |
| `properties` | array | No | Array of `{ type: string }` for pinned properties (e.g., `fills`, `width`, `fontSize`) |
| `categoryId` | string | No | Annotation category ID (use `figma_get_annotation_categories` to list) |

**From one node to another:** what `figma_get_annotations` returns can go straight back in. A field that's `null` counts as left out. Figma reads both `label` and `labelMarkdown` from an annotation but refuses both in a write, so `labelMarkdown` wins when it isn't empty.

**Returns:**
- `success`: Boolean indicating write success
- `nodeId`: The target node ID
- `nodeName`: The node name
- `annotationCount`: Number of annotations after the operation
- `mode`: The write mode used

> **Note:** Pinned properties must be valid for the node type. For example, `cornerRadius` works on COMPONENT nodes but not on COMPONENT_SET nodes. Use `figma_get_annotation_categories` to discover valid category IDs.

### `figma_get_annotation_categories`

List available annotation categories in the current Figma file. Categories group annotations by purpose (e.g., interactions, accessibility, development notes).

**Mode:** Local

**When to Use:**
- Discovering available categories before creating annotations
- Listing category IDs for use with `figma_set_annotations`

**Usage:**
```javascript
figma_get_annotation_categories()
// Returns: { categories: [{ id: '1026:0', label: 'Development', color: 'green', isPreset: true }, { id: '1026:1', label: 'Interaction', color: 'blue', isPreset: true }, ...] }
```

**Parameters:** None

**Returns:**
- `categories`: Array of `{ id, label, color, isPreset }` category objects

### Annotations Workflow

| Use Case | Tool |
|----------|------|
| Discover designer specs on a component | `figma_get_annotations` |
| Get all annotations across a component tree | `figma_get_annotations` (with `include_children: true`) |
| Document animation timings and interaction behaviors | `figma_set_annotations` |
| Add accessibility requirements to components | `figma_set_annotations` |
| Clear outdated annotations after implementation | `figma_set_annotations` (with `annotations: []`) |
| List annotation categories for organizing notes | `figma_get_annotation_categories` |
| Generate component docs including annotations | `figma_generate_component_doc` |

---


## 🖼️ Image Tools

### `figma_set_image_fill`

Set an image fill on one or more Figma nodes, from base64-encoded image data.

**Mode:** Local

**When to Use:**
- Applying photos, illustrations, or textures to frames and shapes
- Setting hero images, avatars, or background images
- Replacing placeholder images with real assets

**Usage:**
```javascript
figma_set_image_fill({
  nodeIds: ["123:456", "789:012"],
  imageData: "iVBORw0KGgo...",  // base64-encoded PNG or JPEG
  scaleMode: "FILL"
})
```

**Parameters:**
- `nodeIds` (required): Array of node IDs to apply the image fill to
- `imageData` (required): Base64-encoded image data (JPEG/PNG), at most 4096 px wide and 4096 px tall. Figma takes no larger ones: the error says so, and nothing changes.
- `scaleMode` (optional): How the image fills the node — `"FILL"` (default), `"FIT"`, `"CROP"`, or `"TILE"`

**Returns:**
- `imageHash`: Figma's internal hash for the created image
- `message`: How many nodes have the image now
- `nodes`: Array of updated node IDs and names
- `warnings`: Nodes that were skipped, and why

---

## 🔍 Accessibility Tools

Two tools check accessibility in the design. What they can check is bounded by Figma's API. To compare the design's intent with the code, use [`figma_check_design_parity`](#figma_check_design_parity).

### `figma_lint_design`

Run comprehensive WCAG 2.2 accessibility and design quality checks on the current page or a specific node tree. Returns categorized findings with severity levels.

**Mode:** Local

**When to Use:**
- Checking designs for WCAG accessibility compliance (9 checks)
- Finding hardcoded colors that should use design tokens
- Detecting detached components, missing focus variants, color-only states
- Auditing heading hierarchy, reading order, reflow readiness
- Pre-handoff quality checks

**Usage:**
```javascript
// Lint the current page for all issues
figma_lint_design()

// Only WCAG accessibility checks (9 rules)
figma_lint_design({
  rules: ["wcag"]
})

// Only design system hygiene
figma_lint_design({
  rules: ["design-system"]
})

// Specific rules only
figma_lint_design({
  rules: ["wcag-contrast", "wcag-focus-indicator", "wcag-image-alt"],
  maxFindings: 50
})

// Lint a specific node tree
figma_lint_design({
  nodeId: "123:456",
  maxDepth: 5
})
```

**Parameters:**
- `nodeId` (optional): Node ID to lint (defaults to current page)
- `rules` (optional): Rule filter — `["wcag", "design-system", "layout"]` (default), `["wcag"]` (9 rules), `["best-practice"]`, `["all"]`, `["design-system"]`, `["layout"]`, or specific rule IDs. A name that isn't a rule or a group is refused, and the error lists the ones there are. An empty list counts as left out
- `maxDepth` (optional): Maximum tree depth to traverse (default: 10)
- `maxFindings` (optional): Maximum findings before stopping (default: 100)
- `tokenRoles` (optional): The word lists `token-misuse` reads a variable's role from, as `{ background, foreground, neither }`, each an array of single words (compared in lowercase). Defaults: background `bg`, `background`, `surface`, `container`; foreground `text`, `fg`, `foreground`, `font`; neither `stroke`, `border`, `outline`, `divider`, `ring`, `shadow`. A list you give replaces its default, and its words leave the other defaults. A word can't be in two lists.

```javascript
// Treat "canvas" as a background word too
figma_lint_design({ rules: ["token-misuse"], tokenRoles: { background: ["bg", "background", "surface", "container", "canvas"] } })
```

**Rule Groups:**

| Group | Rules | What It Checks |
|-------|-------|---------------|
| `wcag` | 9 rules (see below) | WCAG accessibility compliance |
| `best-practice` | `wcag-text-size`, `wcag-line-height`, `wcag-letter-spacing`, `wcag-paragraph-spacing`, `wcag-disabled-no-context` | Opt-in readability and documentation hints (not WCAG failures) |
| `design-system` | `hardcoded-color`, `no-text-style`, `default-name`, `detached-component`, `token-misuse` | Design system hygiene |
| `layout` | `no-autolayout`, `empty-container` | Layout quality |
| `all` | Every rule, `hardcoded-stroke-color` and `unbound-dimension` included | Everything |

Each finding includes a `wcagLevel` field (`a`, `aa`, or `best-practice`) so teams can filter by their target conformance level.

**Individual Rules:**

| Rule | Severity | Level | Description |
|------|----------|-------|-------------|
| `wcag-contrast` | critical | AA | Text contrast below 4.5:1 (3:1 for large text ≥24px or ≥18.66px bold, which is weight 700 or more) |
| `wcag-non-text-contrast` | critical | AA | UI component/graphical object below 3:1 against background. A control passes when either its fill or its border reaches 3:1 |
| `wcag-color-only` | critical | A | Information conveyed only through color (no icon/border indicator). Compares each error, warning or success variant with the set's closest neutral one, named in `comparedWith` |
| `wcag-target-size` | critical | AA | Interactive elements smaller than 24x24px. A small target passes when it is spaced at least 24px from other targets (WCAG 2.5.8's spacing exception); group containers aren't targets |
| `wcag-focus-indicator` | critical | AA | Interactive component missing a focus variant, or a focus variant with no ring, outline or shadow (on the variant or its layers) that its non-focus state doesn't already have — blocker for keyboard users. It's compared with the same variant without focus, as `State=Focus, Error=True` is with `State=Default, Error=True`, or else with the closest resting one |
| `wcag-disabled-no-context` | info | Best practice | A component set with disabled variants whose description gives no guidance on explaining a disabled state where it's used (helper text, or a tooltip on an `aria-disabled` control). Reported once per set; native `disabled` conforms to WCAG. |
| `wcag-text-size` | warning | best-practice | Text below 12px (readability best practice — WCAG 1.4.4 is about zoom support, not minimum size) |
| `wcag-letter-spacing` | warning | best-practice | Negative letter spacing harms readability |
| `wcag-image-alt` | warning | A | Image fills without description annotation |
| `wcag-heading-hierarchy` | warning | A | Heading levels skip (e.g., H1 → H3) |
| `wcag-reflow` | warning | AA | Fixed-position frames; content must support 320px min width (400% zoom on 1280px) |
| `wcag-reading-order` | warning | A | Layer order doesn't match visual reading order |
| `wcag-line-height` | info | best-practice | Line height below 1.5x (WCAG 1.4.12 requires supporting user overrides, not specific defaults) |
| `wcag-paragraph-spacing` | info | best-practice | Paragraph spacing below 2x font size (same — about user override support) |
| `token-misuse` | warning | — | A color variable whose name says one role is used for another (a bg/surface/container variable as a text fill, a text/foreground variable as a background). The role comes from words anywhere in the name; tokenRoles sets the words |
| `hardcoded-color` | warning | — | Solid fills not bound to a variable or style |
| `no-text-style` | warning | — | Text nodes without an applied text style |
| `default-name` | warning | — | Nodes with generic Figma names |
| `detached-component` | warning | — | Frames with component naming but not a component |
| `no-autolayout` | warning | — | Frames with 2+ children without auto-layout |
| `empty-container` | info | — | Frames with zero children |
| `hardcoded-stroke-color` | warning | — | A stroke that's drawn, with a color not bound to a variable or style. Runs only by name or with `all` |
| `unbound-dimension` | warning | — | Padding, item spacing, corner radius or stroke weight not bound to a variable. One finding for a layer, with each number in `values`. Runs only by name or with `all` |

**Strokes and dimensions without a variable:** *Fork behaviour, from plugin revision 5.* `hardcoded-stroke-color` and `unbound-dimension` are for files that have variables for borders, spacing and radii. In other files they'd report most layers, so no group but `all` has them.
- They run after the other rules, and count toward `maxFindings` too. When the limit is reached before one of them found anything, `skippedRules` says so. Ask for them by name, or raise `maxFindings`, to see more.
- An instance is reported only for what was changed in it. The rest comes from its main component, and is reported there. Layers that were put into an instance's slot are checked like any other, and the ones that the slot has from the main component aren't.
- `unbound-dimension` leaves out zeros, a stroke weight without a stroke, item spacing that's automatic, in a grid or in a frame with fewer than two layers in its flow, a component set's own frame, a section, and vectors, stars, polygons and boolean groups, which icons are made of. Four corners or sides with the same number are one value, as in `{ "cornerRadius": 8 }`.

**Returns:**
```json
{
  "rootNodeId": "0:1",
  "rootNodeName": "My Page",
  "nodesScanned": 142,
  "categories": [
    {
      "rule": "wcag-contrast",
      "severity": "critical",
      "count": 3,
      "description": "Text does not meet WCAG AA contrast ratio",
      "nodes": [
        { "id": "1:2", "name": "Label", "ratio": "2.3:1", "required": "4.5:1", "fg": "#AAAAAA", "bg": "#FFFFFF" }
      ]
    }
  ],
  "summary": {
    "critical": 3,
    "warning": 8,
    "info": 1,
    "total": 12
  }
}
```

`skippedRules` (present only when a rule was skipped, or couldn't check everything) lists `{ rule, reason }`:
- `token-misuse`, when no token role lists came with the call.
- `wcag-color-only`, when a set has no neutral variant to compare with. The reason names the variants that weren't checked, up to ten of them.
- `hardcoded-stroke-color` and `unbound-dimension`, when `maxFindings` was reached before the rule found anything, and on a FigJam board, which has no variables.

**What a state is compared with:** *Fork behaviour, from plugin revision 5.* A variant's state is read from its values, or from the property when the value is `True`, `Yes` or `On`, as in `Error=True`. It's compared with the neutral variant that shares most of its other values, so `Size=L, State=Error` goes with `Size=L, State=Rest`. A neutral variant is one that shows no state and has a value like `Default`, `Rest`, `Enabled`, `Idle`, `Normal` or `Base`, or a state that's off, as in `Error=False`, `State=No error` or `State=Not selected`. `Enabled=False` is a disabled variant. Without a neutral variant, it's the set's default variant, unless that shows a state too: then there's nothing to compare with, and the check says so instead of guessing. `figma_audit_component_accessibility` compares in the same way. The lint's exemption for disabled layers goes by a property for the state (`State`, `Status` or `Interaction`) or by a value of one word, as in `Kind=Disabled` and `Disabled=True`: `Icon=Disabled bell` doesn't make a control disabled.

`figma_analyze_component_set` does as well, with these differences:
- **A set with a property named `State`, `Status` or `Interaction`:** that property and true/false ones say whether a variant is at rest, and other values say what kind it is. So `Type=Danger, State=Hover` is compared with `Type=Danger, State=Default`, and not with another type.
- **A set without one:** the state is what the values show, by their own word, so `Selected=True` is `selected` and gets `[aria-selected="true"]`. A status in a property that isn't true/false, as in `Type=Danger`, gets no selector, since it can be a kind of component.
- **A layer that only one of the two variants has** is in `diffFromDefault` too. `addedLayers` has the ones that only this variant shows, by name, each with how it looks, as in `{ "Focus ring": { type: "FRAME", strokeHex: "#ffcc00", strokeWeight: 2 } }`. `removedLayers` lists the names of those that only the resting one shows. Layers directly in the variant count, and not what's further inside.
- **`diffFromDefault` is `null`** where `comparedWith` is, and also when nothing that the tool reads differs. It doesn't read which image a fill has, a blend mode, or the opacity of a color that has a variable.

**Natural language triggers:**
- "Check my design for accessibility issues"
- "Lint this page"
- "Find hardcoded colors"
- "Are there any detached components?"
- "Run a WCAG contrast check"
- "Audit the design quality"

### `figma_audit_component_accessibility`

Deep accessibility audit for a specific component or component set. Produces a scorecard covering state coverage, focus indicator quality, non-color differentiation, target size consistency, annotation completeness, and color-blind simulation.

**Mode:** Local

**When to Use:**
- Validating a component's accessibility before design handoff
- Checking if all interactive states (focus, disabled, error) are present
- Verifying color-blind safety with protanopia/deuteranopia/tritanopia simulation
- Auditing whether components have accessibility documentation

**Usage:**
```javascript
// Audit a component set
figma_audit_component_accessibility({
  nodeId: "438:1401"
})

// Audit with iOS touch target minimum (44px)
figma_audit_component_accessibility({
  nodeId: "438:1401",
  targetSize: 44
})

// Audit current selection (no nodeId needed)
figma_audit_component_accessibility()
```

**Parameters:**
- `nodeId` (optional): Node ID of a COMPONENT_SET, COMPONENT, or INSTANCE. Falls back to current selection.
- `targetSize` (optional): Minimum touch target size in px (default: 24 per WCAG 2.5.8). Use 44 for iOS, 48 for Android.

**Scoring (0-100):**

| Category (weight) | What It Checks |
|---|---|
| State Coverage (20%) | Presence of default, hover, focus, disabled, error, active, loading variants, read from the variants' values: `Error=False` isn't an error variant, and `State=Rest` is a default one |
| Focus Indicator (20%) | Focus variant exists + has a visible stroke or shadow, on itself or on a layer such as a focus ring. One on a layer counts only when the same variant without focus doesn't have it too |
| Color Differentiation (15%) | Status states use more than just color |
| Target Size (15%) | All variants meet minimum touch target |
| Annotations (10%) | Component description + accessibility notes |
| Color-Blind Safety (20%) | Contrast preserved under protanopia, deuteranopia, tritanopia, in the default variant |

**Color differentiation:** *Fork behaviour, from plugin revision 5.* In a component people interact with, every variant that shows an error, warning, success, disabled or active state is compared with [the closest neutral one](#figma_lint_design). Each issue names it in `comparedWith`. Variants with nothing to compare them with are listed in `notCompared`, and `note` says why. The status variants of a component people don't interact with, such as a badge, are only listed there: they often differ in their text, and this check doesn't see that. When a component has such variants and none could be compared, `scores.colorDifferentiation` is `null`, and its weight is shared among the other categories.

---

## 📌 FigJam Tools

FigJam tools only work when the Toko Relay plugin is running in a FigJam board (`editorType === 'figjam'`). They return clear errors when used in Figma Design files.

### `figjam_create_sticky`

Create a sticky note on a FigJam board.

**Mode:** Local

**Parameters:**
| Parameter | Type   | Required | Description |
|-----------|--------|----------|-------------|
| `text`    | string | Yes      | Text content (max 5,000 chars) |
| `color`   | string | No       | YELLOW, BLUE, GREEN, PINK, ORANGE, PURPLE, RED, LIGHT_GRAY, GRAY |
| `x`       | number | No       | X position on canvas |
| `y`       | number | No       | Y position on canvas |

### `figjam_create_stickies`

Batch create multiple sticky notes (max 200). Font is loaded once for the entire batch.

**Mode:** Local

**Parameters:**
| Parameter  | Type  | Required | Description |
|------------|-------|----------|-------------|
| `stickies` | array | Yes      | Array of `{text, color?, x?, y?}` objects (max 200) |

### `figjam_create_connector`

Connect two nodes with a connector line. Use node IDs from creation results.

**Mode:** Local

**Parameters:**
| Parameter     | Type   | Required | Description |
|---------------|--------|----------|-------------|
| `startNodeId` | string | Yes      | Node ID of the start element |
| `endNodeId`   | string | Yes      | Node ID of the end element |
| `label`       | string | No       | Text label on the connector |

### `figjam_create_shape_with_text`

Create a labeled shape for flowcharts and diagrams.

**Mode:** Local

**Parameters:**
| Parameter   | Type   | Required | Description |
|-------------|--------|----------|-------------|
| `text`      | string | No       | Text label |
| `shapeType` | string | No       | ROUNDED_RECTANGLE (default), DIAMOND, ELLIPSE, TRIANGLE_UP, TRIANGLE_DOWN, PARALLELOGRAM_RIGHT, PARALLELOGRAM_LEFT, ENG_DATABASE, ENG_QUEUE, ENG_FILE, ENG_FOLDER |
| `x`         | number | No       | X position |
| `y`         | number | No       | Y position |

### `figjam_create_section`

Create a section, a container for grouping related content. To put an element in it, place the element within the section's bounds, then call `section.appendChild(node)` with `figma_execute`.

**Mode:** Local

**Parameters:**
| Parameter   | Type   | Required | Description |
|-------------|--------|----------|-------------|
| `name`      | string | No       | Section name (max 500 chars) |
| `x`         | number | No       | X position |
| `y`         | number | No       | Y position |
| `width`     | number | No       | Width in pixels (1-20,000, default: 1000) |
| `height`    | number | No       | Height in pixels (1-20,000, default: 800) |
| `fillColor` | string | No       | Fill color as hex, such as `#FFF4D6` |

### `figjam_create_table`

Create a table with optional cell data.

**Mode:** Local

**Parameters:**
| Parameter | Type     | Required | Description |
|-----------|----------|----------|-------------|
| `rows`    | number   | Yes      | Number of rows (1-100) |
| `columns` | number   | Yes      | Number of columns (1-50) |
| `data`    | string[][] | No    | 2D array of cell text (row-major order) |
| `x`       | number   | No       | X position |
| `y`       | number   | No       | Y position |

### `figjam_create_code_block`

Create a code block for sharing snippets and technical documentation.

**Mode:** Local

**Parameters:**
| Parameter  | Type   | Required | Description |
|------------|--------|----------|-------------|
| `code`     | string | Yes      | Code content (max 50,000 chars) |
| `language` | string | No       | JAVASCRIPT, PYTHON, TYPESCRIPT, JSON, HTML, CSS, etc. |
| `x`        | number | No       | X position |
| `y`        | number | No       | Y position |

### `figjam_auto_arrange`

Arrange nodes in a grid, horizontal row, or vertical column layout.

**Mode:** Local

**Parameters:**
| Parameter | Type     | Required | Description |
|-----------|----------|----------|-------------|
| `nodeIds` | string[] | Yes      | Array of node IDs to arrange (max 500) |
| `layout`  | string   | No       | `grid` (default), `horizontal`, or `vertical` |
| `spacing` | number   | No       | Spacing between nodes in pixels (default: 40) |
| `columns` | number   | No       | Grid columns (defaults to sqrt of node count) |

### `figjam_get_board_contents`

Read all content from a FigJam board. Returns stickies, shapes, connectors, tables, code blocks, and sections with their text content, positions, and type-specific properties (colors, shape types, cell data, connector endpoints).

**Mode:** Local

**Parameters:**
| Parameter   | Type     | Required | Description |
|-------------|----------|----------|-------------|
| `nodeTypes` | string[] | No       | Filter by type: STICKY, SHAPE_WITH_TEXT, CONNECTOR, TABLE, CODE_BLOCK, SECTION, FRAME, TEXT. Omit for all. |
| `maxNodes`  | number   | No       | Maximum nodes to return (1-1000, default: 500) |

**Returns:**
- `nodes` — Array of node objects with id, type, name, position, dimensions, and type-specific data
- `totalFound` — Number of nodes returned
- `truncated` — Whether results were capped at maxNodes
- `page` — Current page name

### `figjam_get_connections`

Read the connection graph from a FigJam board. Returns all connectors as edges with their start/end node references and labels, plus a lookup of connected nodes.

**Mode:** Local

**Parameters:** None

**Returns:**
- `edges` — Array of `{connectorId, startNodeId, endNodeId, label}`
- `connectedNodes` — Map of node ID → `{id, type, name, text}`
- `totalConnectors` — Number of connectors found
- `totalConnectedNodes` — Number of unique connected nodes

---

## 🕒 Version History Tools

Six tools that turn a Figma file from a static snapshot into a queryable history. They compose: list versions → diff → generate changelog → blame specific changes back to the version that introduced them. All cache aware (past versions are immutable, so repeat queries on the same range cost zero new API calls).

**Required scope:** **Versions** (Read) on a Personal Access Token, in addition to the standard `file_content:read`.

### `figma_get_file_versions`

List a file's version history with author, label, description, and timestamp metadata. Auto-paginates up to `max_versions`. Defaults to **labeled-only** (skips auto-saves) — pass `include_autosaves: true` to see every saved state.

**Usage:**
```javascript
figma_get_file_versions({
  fileUrl: 'https://www.figma.com/design/abc123/My-File',  // optional
  include_autosaves: false,                                // default
  max_versions: 50,                                        // default 50, max 200
  cursor: 'vSomeId'                                        // optional, for pagination
})
```

Returns `{ versions: [...], pagination: { has_more, next_cursor, returned, filtered_out_autosaves } }`. Each version entry includes `id`, `label`, `description`, `created_at`, `user.handle`, and `is_labeled`.

### `figma_get_file_at_version`

Snapshot a file (or selected nodes) as it existed at a past `version_id`. Thin wrapper over `figma_get_file_data` with the version param plumbed through.

**Usage:**
```javascript
figma_get_file_at_version({
  version_id: '2332825592044334783',
  node_ids: ['4271:9562'],   // optional — scope to specific nodes
  depth: 2                    // optional — limit recursion
})
```

### `figma_diff_versions`

Structured diff between two versions. Always returns a cheap page-structure diff (~2 API calls, parallel). When `component_ids` are passed, additionally produces per-node diffs at depth=2: added/removed children (variants), name/description changes, `componentPropertyDefinitions` changes, and `boundVariables` deltas.

**Usage:**
```javascript
figma_diff_versions({
  from_version: '2285226350723738406',
  to_version: '2332825592044334783',  // or 'current' for HEAD
  component_ids: ['4271:9562'],        // optional — falls back to the selection in fileUrl's file
  mode: 'detailed'                     // 'summary' | 'standard' (default) | 'detailed'
})
```

**Selection fallback:** this tool, `figma_get_changes_since_version`, `figma_generate_changelog` and `figma_blame_node` fall back to the current Figma selection only when the active file is the file `fileUrl` names, because node IDs are only unique within a file; otherwise the reply says the selection wasn't used, in a `notes[]` entry or in `figma_blame_node`'s `no_node_id` error.

**Note:** Variable VALUE history is not retrievable from Figma REST API. Variable definition value changes between versions are not represented; only binding-reference changes on scoped nodes are detected. This limitation is surfaced in the response's `notes[]`.

### `figma_get_changes_since_version`

Convenience wrapper for `figma_diff_versions` with `to_version="current"` (HEAD). Useful for "what's changed since the last code-sync" workflows.

```javascript
figma_get_changes_since_version({
  since_version: '2332825592044334783',
  component_ids: ['4271:9562']  // optional, falls back to the selection in fileUrl's file
})
```

### `figma_generate_changelog`

Markdown changelog generator. Wraps `figma_diff_versions` with author enrichment (one extra cheap API call to look up labels and authors for the from/to versions). Returns BOTH a `markdown` string ready for release notes / PRs / Storybook MDX, and the structured diff payload.

```javascript
figma_generate_changelog({
  from_version: 'vEarlier',
  to_version: 'current',
  component_ids: ['4271:9562'],   // optional, falls back to the selection in fileUrl's file
  mode: 'standard'                // 'summary' | 'standard' (default) | 'detailed'
})
```

Mode controls verbosity: `summary` produces a one-line release note; `standard` includes sectioned page + per-component change counts; `detailed` includes per-property and per-binding bullets.

### `figma_blame_node`

Find the version that introduced a specific change to a node — answers "who/when added this." Walks history backward via **binary search** (~log₂(N) probes instead of N), so a 200-version lookback typically costs ~8 API calls instead of 200.

```javascript
figma_blame_node({
  node_id: '4271:9562',                          // optional, falls back to the selection in fileUrl's file
  target_component_property: 'Disabled#1:2',     // OR target_child_node_id
  start_version: 'current',                      // walk backward from here
  max_versions_to_walk: 200,                     // default 200, max 500
  include_autosaves: true                        // default true — better attribution
})
```

Returns `{ introduced_at: { version_id, label, created_at, user_handle, is_labeled }, attribution_certainty, summary, notes }`.

`attribution_certainty` is one of:
- `"exact"` — the introduction point is fully localized and authored by a real user
- `"system_attributed"` — the introducing version was a system-triggered autosave (`user="Figma"`); set `include_autosaves: false` and re-run to find the labeled shipping author
- `"exists_at_lookback_horizon"` — the actual introduction is older than `max_versions_to_walk`; raise the cap and retry
- `"metadata_unavailable"` — introduction was at `start_version` itself but author lookup couldn't reach it within the version-list lookback

**Honest about limits:** binary search assumes the target's existence is monotonic (added once, never removed). If the target was added, removed, then re-added, the tool may report a different introduction point than the original. This is called out in `notes[]` on every response.

---

## Error Handling

All tools return structured error responses:

```json
{
  "error": "Error message",
  "message": "Human-readable description",
  "hint": "Suggestion for resolution"
}
```

Common errors:
- `"FIGMA_ACCESS_TOKEN not configured"` - Set up your token (see installation guide)
- `"Failed to connect to browser"` - Browser initializing or connection issue
- `"Invalid Figma URL"` - Check URL format
- `"Node not found"` - Verify node ID is correct
- `"Toko Relay plugin not found"` - Ensure the plugin is running in Figma
- `"Invalid hex color"` - Check hex format (use #RGB, #RGBA, #RRGGBB, or #RRGGBBAA)

See [Troubleshooting Guide](TROUBLESHOOTING.md) for detailed solutions.
