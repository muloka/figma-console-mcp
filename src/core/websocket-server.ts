/**
 * WebSocket Bridge Server (Multi-Client)
 *
 * Creates a WebSocket server that multiple Desktop Bridge plugin instances connect to.
 * Each instance represents a different Figma file and is identified by its fileKey
 * (sent via FILE_INFO on connection). Per-file state (selection, document changes,
 * console logs) is maintained independently.
 *
 * Active file tracking: The "active" file is automatically switched when the user
 * interacts with a file (selection/page changes) or can be set explicitly via
 * setActiveFile(). All backward-compatible getters return data from the active file.
 *
 * Data flow: MCP Server ←WebSocket→ ui.html ←postMessage→ code.js ←figma.*→ Figma
 */

import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import { WebSocketServer as WSServer, WebSocket } from 'ws';
import { EventEmitter } from 'events';
import { createServer as createHttpServer, IncomingMessage, ServerResponse } from 'http';
import type { Server as HttpServer } from 'http';
import { readFileSync } from 'fs';
import { connect as netConnect } from 'net';
import { join } from 'path';
import { isDeepStrictEqual } from 'node:util';
import { createChildLogger } from './logger.js';
import { currentCallApp, recordCommandTarget } from './call-context.js';
import { CancelledCommandError, type CancelReason } from './cancelled-command.js';
import { explainFigmaTimeoutError, explainShortTimeout, nodeLookupOf, type NodeLookup } from './figma-timeout-error.js';
import { pluginTooOldMessage } from './plugin-minimums.js';
import { PACKAGE_ROOT } from './resolve-package-root.js';
import type { ConsoleLogEntry } from './types/index.js';

// Read version from package.json using the resolved package root.
// PACKAGE_ROOT uses import.meta.url in ESM (production) and __dirname in CJS (Jest).
let SERVER_VERSION = '0.0.0';
try {
  SERVER_VERSION = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf-8')).version;
} catch {
  // Non-critical — version will show as 0.0.0
}

/**
 * Extract the PLUGIN_VERSION constant from figma-desktop-bridge/code.js source.
 * Returns null when the constant is absent or malformed.
 */
export function parseBundledPluginVersion(codeJsSource: string): string | null {
  const match = codeJsSource.match(/var PLUGIN_VERSION\s*=\s*'(\d+\.\d+\.\d+)'/);
  return match ? match[1] : null;
}

// The version of the plugin files THIS package ships — i.e. what a manifest
// re-import would install. This is deliberately NOT the package version:
// server-only releases (deps, docs, server code) bump package.json without
// touching figma-desktop-bridge/, and comparing the plugin against
// SERVER_VERSION would falsely nag users to re-import an already-current
// plugin (seen live: plugin 1.33.0 + server 1.33.1 → spurious update banner).
let BUNDLED_PLUGIN_VERSION = SERVER_VERSION;
try {
  const parsed = parseBundledPluginVersion(
    readFileSync(join(PACKAGE_ROOT, 'figma-desktop-bridge', 'code.js'), 'utf-8')
  );
  if (parsed) BUNDLED_PLUGIN_VERSION = parsed;
} catch {
  // Non-critical — fall back to SERVER_VERSION (pre-v1.33.2 behavior)
}

/** Version of the plugin files bundled with this server (what a re-import installs). */
export function getBundledPluginVersion(): string {
  return BUNDLED_PLUGIN_VERSION;
}

/**
 * Extract FORK_PLUGIN_REVISION from figma-desktop-bridge/code.js source.
 *
 * PLUGIN_VERSION tracks the upstream plugin lineage and never changes for this
 * fork's own plugin edits, so on its own it cannot tell a stale imported plugin
 * from a current one (#19). The fork bumps FORK_PLUGIN_REVISION whenever it
 * changes figma-desktop-bridge/. Returns 0 when the constant is absent.
 */
export function parseBundledForkPluginRevision(codeJsSource: string): number {
  const match = codeJsSource.match(/var FORK_PLUGIN_REVISION\s*=\s*(\d+)\s*;/);
  return match ? Number(match[1]) : 0;
}

let BUNDLED_FORK_PLUGIN_REVISION = 0;
try {
  BUNDLED_FORK_PLUGIN_REVISION = parseBundledForkPluginRevision(
    readFileSync(join(PACKAGE_ROOT, 'figma-desktop-bridge', 'code.js'), 'utf-8')
  );
} catch {
  // Non-critical — revision 0 flags nothing beyond the version check
}

/** Fork revision of the plugin files bundled with this server (what a re-import installs). */
export function getBundledForkPluginRevision(): number {
  return BUNDLED_FORK_PLUGIN_REVISION;
}

/**
 * The fork revision a plugin reported, or null when it sent none (every
 * pre-0.6.1 plugin) or sent something that isn't a non-negative integer.
 * Null counts as revision 0, so such a plugin is flagged rather than trusted.
 */
export function normalizeForkPluginRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Compare two `major.minor.patch` strings. Returns <0 when a precedes b, 0 when
 * equal, >0 when a follows b, and null when either side isn't parseable.
 */
export function compareSemver(a: string, b: string): number | null {
  const parse = (v: string): number[] | null => {
    const parts = v.trim().split('.');
    if (parts.length !== 3) return null;
    const nums = parts.map((p) => Number(p));
    return nums.every((n) => Number.isInteger(n) && n >= 0) ? nums : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * A plugin needs re-importing when it reports no version (predates version
 * reporting) or an OLDER version than the plugin files this server ships.
 * The server's own package version is irrelevant here.
 *
 * The direction matters. This used to be a bare `!==`, which also fired when
 * the connected plugin was NEWER than the server's bundled copy — telling the
 * user to re-import, which can only ever install the same or a newer plugin,
 * so the banner could never be cleared. That is not a rare state: the port
 * range means several server instances run at once, and during an upgrade the
 * older ones keep an outdated BUNDLED_PLUGIN_VERSION in memory (it is parsed
 * once at module load) while the freshly re-imported plugin is already current.
 * Every stale server then nags a correctly-updated plugin. Observed live on
 * v1.39.0 with four leftover v1.38.2 servers.
 *
 * An older server has nothing to offer a newer plugin, so it stays quiet.
 *
 * The fork revision (#19) is compared only when the versions are equal, in the
 * same direction: a revision older than the bundled one is flagged, a newer or
 * equal one is not. A newer plugin version is never flagged, whatever its
 * revision, so an older server still stays quiet.
 */
export function computePluginUpdateAvailable(
  pluginVersion: string | null,
  bundledPluginVersion: string,
  pluginRevision: number | null = null,
  bundledRevision = 0
): boolean {
  if (!pluginVersion) return true;
  const cmp = compareSemver(pluginVersion, bundledPluginVersion);
  if (cmp === null) {
    // Unparseable on either side — fall back to the conservative inequality so
    // a genuinely odd plugin build still prompts rather than passing silently.
    if (pluginVersion !== bundledPluginVersion) return true;
  } else if (cmp !== 0) {
    return cmp < 0;
  }
  return (pluginRevision ?? 0) < bundledRevision;
}

const logger = createChildLogger({ component: 'websocket-server' });

export interface WebSocketServerOptions {
  port: number;
  host?: string;
  /**
   * Version of the plugin files shipped with this server, used for the
   * FILE_INFO version handshake. Defaults to the PLUGIN_VERSION parsed from
   * the packaged figma-desktop-bridge/code.js. Overridable for tests.
   */
  bundledPluginVersion?: string;
  /**
   * FORK_PLUGIN_REVISION of the plugin files shipped with this server.
   * Defaults to the value parsed from the packaged code.js. Overridable for tests.
   */
  bundledForkPluginRevision?: number;
  /**
   * The manifest.json a person imports the plugin from, or null when it isn't
   * known, for the refusal of a command the running plugin is too old for.
   * Called for every command, so keep it cheap.
   */
  getManifestPath?: () => string | null;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  method: string;
  timeoutId: ReturnType<typeof setTimeout>;
  createdAt: number;
  targetFileKey: string;
  /** What the command looks up, for the note on a time-out shorter than Figma's missing-node wait. */
  lookup?: NodeLookup;
}

export interface ConnectedFileInfo {
  fileName: string;
  fileKey: string | null;
  currentPage?: string;
  currentPageId?: string;
  editorType?: 'figma' | 'figjam' | 'slides' | 'dev';
  connectedAt: number;
  /** Version reported by the imported plugin's code.js (FILE_INFO). Null when the plugin predates version reporting. */
  pluginVersion?: string | null;
  /** FORK_PLUGIN_REVISION reported by the imported plugin. Null when it predates revision reporting (pre-0.6.1) or sent a malformed value. */
  forkPluginRevision?: number | null;
  /** True when the imported plugin is older than the plugin files bundled with this server (version, then fork revision) — the user should re-import manifest.json. */
  pluginUpdateAvailable?: boolean;
}

export interface SelectionInfo {
  nodes: Array<{
    id: string;
    name: string;
    type: string;
    width?: number;
    height?: number;
  }>;
  count: number;
  page: string;
  timestamp: number;
}

/** True for a value shaped like a SelectionInfo; FILE_INFO data is untrusted. */
export function isSelectionInfo(value: unknown): value is SelectionInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    Array.isArray(v.nodes) &&
    typeof v.count === 'number' &&
    typeof v.page === 'string' &&
    typeof v.timestamp === 'number'
  );
}

export interface DocumentChangeEntry {
  hasStyleChanges: boolean;
  hasNodeChanges: boolean;
  changedNodeIds: string[];
  changeCount: number;
  timestamp: number;
}

/**
 * v1.25.0: A single metadata-only change captured by the plugin and forwarded
 * over the WebSocket. Tracks the two fields Figma REST never exposes in version
 * snapshots — `description` and `annotations` — so `figma_diff_versions` can
 * surface them by correlating buffer entries to the diff time window.
 *
 * The plugin captures these on `figma.on('documentchange')` when a PROPERTY_CHANGE
 * touches one of those fields. Only the NEW value is captured (Figma's event
 * doesn't include before/after). The diff engine treats the from-version's
 * value as "whatever it was at the start of the window" — buffer entries
 * within the window are interpreted as "during this version range, the field
 * was edited; final value at end of window is shown."
 */
export interface MetadataChangeEntry {
  node_id: string;
  node_name: string | null;
  node_type: string | null;
  field: 'description' | 'annotations';
  new_value: any;
  /** A description's Markdown, which keeps its formatting; absent for annotations */
  new_value_markdown?: string;
  timestamp: number;
}

/**
 * Per-file client connection state.
 * Each Figma file with the Desktop Bridge plugin open gets its own ClientConnection.
 */
export interface ClientConnection {
  ws: WebSocket;
  fileInfo: ConnectedFileInfo;
  selection: SelectionInfo | null;
  documentChanges: DocumentChangeEntry[];
  /** v1.25.0: per-file ring buffer of description/annotation change events */
  metadataChanges: MetadataChangeEntry[];
  consoleLogs: ConsoleLogEntry[];
  lastActivity: number;
  lastPongAt: number;
  gracePeriodTimer: ReturnType<typeof setTimeout> | null;
}

export class FigmaWebSocketServer extends EventEmitter {
  private wss: WSServer | null = null;
  private httpServer: HttpServer | null = null;
  /** Named clients indexed by fileKey — each represents a connected Figma file */
  private clients: Map<string, ClientConnection> = new Map();
  /** The most recent client close, kept so figma_diagnose can tell a Pause from a drop. */
  private _lastClose: { code: number; reason: string; fileKey: string | null; at: number } | null = null;
  /** Clients awaiting FILE_INFO identification, mapped to their pending timeout */
  private _pendingClients: Map<WebSocket, ReturnType<typeof setTimeout>> = new Map();
  /** The fileKey of the currently active (targeted) file */
  private _activeFileKey: string | null = null;
  /**
   * When true, the active file is pinned: new connections, reconnects, and
   * user interaction (selection/page changes) will NOT move the active target.
   * Lets the agent work in one file while the user works in another without
   * commands silently routing to the wrong file. If the locked file
   * disconnects, the pin is held (see _heldPin) rather than moved.
   */
  private _targetLocked = false;
  /**
   * A pin whose file isn't connected: the pinned file disconnected, or the agent
   * pinned a file that wasn't open yet. While set, commands without an explicit
   * file are refused instead of going to whichever file is connected, and no other
   * file becomes active on its own. Cleared when that file connects (it is pinned
   * again), on an explicit switch, or on unlock.
   */
  private _heldPin: { fileKey: string; fileName: string | null } | null = null;
  private pendingRequests: Map<string, PendingRequest> = new Map();
  /** Reads in flight that later reads of the same key join (see shareRead). */
  private sharedReads: Map<string, Promise<unknown>> = new Map();
  private requestIdCounter = 0;
  private options: WebSocketServerOptions;
  private _isStarted = false;
  private _startedAt = Date.now();
  /** Set when ::1 was unreachable and the server re-bound on IPv4. */
  private _loopbackFallback: string | null = null;
  /** Reachability check for the bound IPv6 loopback. Replaceable in tests. */
  static loopbackProbe: (host: string, port: number) => Promise<boolean> = (host, port) => canConnect(host, port, 1000);
  private consoleBufferSize = 1000;
  private documentChangeBufferSize = 200;
  /** Heartbeat interval for detecting dead connections via ping/pong */
  private _heartbeatInterval: ReturnType<typeof setInterval> | null = null;

  constructor(options: WebSocketServerOptions) {
    super();
    this.options = options;
    this._startedAt = Date.now();
  }

  /**
   * Handle HTTP requests on the same port as WebSocket.
   * Serves a JSON `/health` (also at `/`) endpoint with version and connected-file
   * info. No plugin-UI route exists — the plugin loads its own `ui.html` from disk
   * via the Figma plugin runtime; the legacy `/plugin/ui` bootloader endpoint was
   * removed in the Phase 3 cleanup.
   */
  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    // CORS headers for Figma plugin iframe (sandboxed, origin: null)
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url || '/';

    // Health/version endpoint
    if (url === '/health' || url === '/') {
      const now = Date.now();
      const connectedClients = Array.from(this.clients.values()).filter(
        c => c.ws.readyState === WebSocket.OPEN && (now - c.lastPongAt) < 90000
      ).length;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        version: SERVER_VERSION,
        clients: this.clients.size,
        connectedClients,
        uptime: Math.floor((now - this._startedAt) / 1000),
      }));
      return;
    }

    // 404 for anything else
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }

  /**
   * Start the HTTP + WebSocket server.
   * HTTP serves the plugin UI content; WebSocket handles plugin communication.
   */
  async start(): Promise<void> {
    if (this._isStarted) return;

    return new Promise((resolve, reject) => {
      let rejected = false;
      const rejectOnce = (error: any) => {
        if (!rejected) {
          rejected = true;
          reject(error);
        }
      };

      try {
        // Create HTTP server first — handles plugin UI requests
        this.httpServer = createHttpServer((req, res) => this.handleHttpRequest(req, res));

        // Attach WebSocket server to the HTTP server (shares the same port)
        this.wss = new WSServer({
          server: this.httpServer,
          maxPayload: 100 * 1024 * 1024, // 100MB — screenshots and large component data can be big
          verifyClient: (info, callback) => {
            // Mitigate Cross-Site WebSocket Hijacking (CSWSH):
            // Reject connections from unexpected browser origins.
            const origin = info.origin;
            // Exact match only — startsWith would let e.g.
            // https://www.figma.com.attacker.example through.
            const allowed =
              !origin ||                           // No origin — local process (e.g. Node.js client)
              origin === 'null' ||                  // Sandboxed iframe / Figma Desktop plugin UI
              origin === 'https://www.figma.com' ||
              origin === 'https://figma.com';
            if (allowed) {
              callback(true);
            } else {
              logger.warn({ origin }, 'Rejected WebSocket connection from unauthorized origin');
              callback(false, 403, 'Unauthorized Origin');
            }
          },
        });

        // Error handler for startup failures (EADDRINUSE, etc.)
        // Must be on BOTH httpServer and wss — the WSS re-emits HTTP server errors
        // and throws if no listener is attached.
        const onStartupError = (error: any) => {
          if (!this._isStarted) {
            try { if (this.wss) { this.wss.close(); this.wss = null; } } catch { /* ignore */ }
            try { if (this.httpServer) { this.httpServer.close(); this.httpServer = null; } } catch { /* ignore */ }
            rejectOnce(error);
          } else {
            logger.error({ error }, 'HTTP/WebSocket server error');
          }
        };

        this.httpServer.on('error', onStartupError);
        this.wss.on('error', onStartupError);

        const onListening = () => {
          this._isStarted = true;
          this.startHeartbeat();
          logger.info(
            { port: this.options.port, address: (this.httpServer?.address() as any)?.address, loopbackFallback: this._loopbackFallback },
            'WebSocket bridge server started (with HTTP plugin UI endpoint)'
          );
          resolve();
        };

        // Start listening on the HTTP server (which also handles WS upgrades).
        // With the default host, Node may bind `localhost` to the IPv6 loopback
        // only. If ::1 doesn't accept connections on this machine, nothing can
        // reach the server, so check once and fall back to 127.0.0.1. A
        // re-bind that fails (e.g. another server holds 127.0.0.1 on this
        // port) goes through onStartupError, so the caller tries the next port.
        this.httpServer.listen(this.options.port, this.options.host || 'localhost', () => {
          const bound = this.httpServer?.address() as import('net').AddressInfo | null;
          // Only the default (`localhost`) is checked: an explicit address is the user's choice.
          const explicitHost = this.options.host && this.options.host !== 'localhost';
          if (explicitHost || !bound || bound.address !== '::1') {
            onListening();
            return;
          }
          FigmaWebSocketServer.loopbackProbe('::1', bound.port).then((ok) => {
            if (ok || !this.httpServer) {
              onListening();
              return;
            }
            logger.warn({ port: bound.port }, 'IPv6 loopback (::1) is not accepting connections (often a Mac out of local ports after a long uptime); re-binding on 127.0.0.1');
            this.httpServer.close(() => {
              if (!this.httpServer) return;
              this._loopbackFallback = '127.0.0.1';
              this.httpServer.listen(bound.port, '127.0.0.1', onListening);
            });
          });
        });

        this.wss.on('connection', (ws: WebSocket) => {
          // Add to pending until FILE_INFO identifies the file
          const pendingTimeout = setTimeout(() => {
            if (this._pendingClients.has(ws)) {
              this._pendingClients.delete(ws);
              logger.warn('Pending WebSocket client timed out without sending FILE_INFO');
              ws.close(1000, 'File identification timeout');
            }
          }, 30000);
          this._pendingClients.set(ws, pendingTimeout);

          // Send server identity to the client for debugging and logging
          try {
            ws.send(JSON.stringify({
              type: 'SERVER_HELLO',
              data: {
                port: (this.wss!.address() as any)?.port,
                pid: process.pid,
                serverVersion: SERVER_VERSION,
                startedAt: this._startedAt,
              },
            }));
          } catch {
            // Non-critical — client will still work without SERVER_HELLO
          }

          logger.info(
            { totalClients: this.clients.size, pendingClients: this._pendingClients.size },
            'New WebSocket connection (pending file identification)'
          );

          ws.on('message', (data: import('ws').RawData) => {
            try {
              let text: string;
              if (typeof data === 'string') {
                text = data;
              } else if (Buffer.isBuffer(data)) {
                text = data.toString();
              } else if (Array.isArray(data)) {
                text = Buffer.concat(data).toString();
              } else {
                text = Buffer.from(data as ArrayBuffer).toString();
              }
              const message = JSON.parse(text);
              this.handleMessage(message, ws);
            } catch (error) {
              logger.error({ error }, 'Failed to parse WebSocket message');
            }
          });

          ws.on('close', (code: number, reason: Buffer) => {
            this.handleClientDisconnect(ws, code, reason.toString());
          });

          ws.on('error', (error: any) => {
            logger.error({ error }, 'WebSocket client error');
          });

          // Track pong responses for heartbeat-based liveness detection.
          // Browser WebSocket clients auto-respond to pings per RFC 6455 —
          // no plugin-side code changes needed.
          (ws as any).isAlive = true;
          ws.on('pong', () => {
            (ws as any).isAlive = true;
            // Update lastPongAt on the named client if identified
            const found = this.findClientByWs(ws);
            if (found) {
              found.client.lastPongAt = Date.now();
            }
          });
        });
      } catch (error) {
        rejectOnce(error);
      }
    });
  }

  /**
   * Find a named client connection by its WebSocket reference
   */
  private findClientByWs(ws: WebSocket): { fileKey: string; client: ClientConnection } | null {
    for (const [fileKey, client] of this.clients) {
      if (client.ws === ws) return { fileKey, client };
    }
    return null;
  }

  /**
   * Handle incoming message from a plugin UI WebSocket connection
   */
  private handleMessage(message: any, ws: WebSocket): void {
    // Response to a command we sent
    if (message.id && this.pendingRequests.has(message.id)) {
      const pending = this.pendingRequests.get(message.id)!;

      // Verify the response arrived on the socket belonging to the file the
      // command targeted — a matching id alone must not let a different
      // client resolve (or spoof) another file's request.
      const sender = this.findClientByWs(ws);
      const socketVerified = sender
        ? sender.fileKey === pending.targetFileKey
        // Pre-identification socket (no FILE_INFO yet): only safe when it is
        // unambiguous — exactly one socket connected to the server at all.
        : (this.wss?.clients.size ?? 0) === 1;

      if (!socketVerified) {
        logger.warn(
          {
            id: message.id,
            method: pending.method,
            senderFileKey: sender?.fileKey ?? null,
            targetFileKey: pending.targetFileKey,
          },
          'Ignoring response from unexpected socket (id matched, sender did not) — treating as unsolicited'
        );
        // Leave the pending request in place; fall through to unsolicited handling.
      } else {
        clearTimeout(pending.timeoutId);
        this.pendingRequests.delete(message.id);

        // Figma's 10 s "connection" error usually means a node id that isn't in
        // this file, and a shorter time limit can run out before it arrives;
        // say so, in both shapes a plugin error takes.
        const file = { fileName: this.clients.get(pending.targetFileKey)?.fileInfo?.fileName, fileKey: pending.targetFileKey };
        const explain = (error: string) => explainShortTimeout(explainFigmaTimeoutError(error, file), pending.lookup, file);
        if (message.error) {
          pending.reject(new Error(explain(String(message.error))));
        } else {
          const result = message.result;
          if (result && result.success === false && typeof result.error === 'string') {
            result.error = explain(result.error);
          }
          // A batch reports each item's failure under data.errors[i].error,
          // whatever result.success says.
          const itemErrors = result?.data?.errors;
          if (Array.isArray(itemErrors)) {
            for (const item of itemErrors) {
              if (item && typeof item.error === 'string') item.error = explain(item.error);
            }
          }
          pending.resolve(result);
        }
        return;
      }
    }

    // Unsolicited data from plugin (FILE_INFO, events, forwarded data)
    if (message.type) {
      // FILE_INFO promotes pending clients to named clients
      if (message.type === 'FILE_INFO' && message.data) {
        this.handleFileInfo(message.data, ws);
      }

      // Buffer document changes for the specific file
      if (message.type === 'DOCUMENT_CHANGE' && message.data) {
        const found = this.findClientByWs(ws);
        if (found) {
          const entry: DocumentChangeEntry = {
            hasStyleChanges: message.data.hasStyleChanges,
            hasNodeChanges: message.data.hasNodeChanges,
            changedNodeIds: message.data.changedNodeIds || [],
            changeCount: message.data.changeCount || 0,
            timestamp: message.data.timestamp || Date.now(),
          };
          found.client.documentChanges.push(entry);
          if (found.client.documentChanges.length > this.documentChangeBufferSize) {
            found.client.documentChanges.shift();
          }
          found.client.lastActivity = Date.now();
        }
        this.emit('documentChange', { fileKey: found?.fileKey ?? null, ...message.data });
      }

      // A write ended in the plugin, sent by this server or another one, perhaps
      // long after its time limit (#132). The file is the socket's: the message
      // carries nothing. Before FILE_INFO there's no file, and nothing cached.
      if (message.type === 'WRITE_ENDED') {
        const found = this.findClientByWs(ws);
        if (found) {
          found.client.lastActivity = Date.now();
          this.emit('writeEnded', { fileKey: found.fileKey });
        }
      }

      // v1.25.0: buffer description/annotation changes for the specific file.
      // These are the diff-engine blind spots that Figma REST doesn't expose;
      // the diff engine consults this buffer when correlating to a version
      // range, so changes made while the plugin was connected become visible.
      if (message.type === 'METADATA_CHANGE' && message.data) {
        const found = this.findClientByWs(ws);
        if (found) {
          const changes: any[] = Array.isArray(message.data.changes) ? message.data.changes : [];
          for (const c of changes) {
            if (!c || typeof c.node_id !== 'string' || !c.field) continue;
            const entry: MetadataChangeEntry = {
              node_id: c.node_id,
              node_name: c.node_name ?? null,
              node_type: c.node_type ?? null,
              field: c.field === 'annotations' ? 'annotations' : 'description',
              new_value: c.new_value,
              timestamp: typeof c.timestamp === 'number' ? c.timestamp : Date.now(),
            };
            if (typeof c.new_value_markdown === 'string') {
              entry.new_value_markdown = c.new_value_markdown;
            }
            // Drop an entry equal to the last one for the same node and field.
            const buffer = found.client.metadataChanges;
            let last: MetadataChangeEntry | undefined;
            for (let i = buffer.length - 1; i >= 0; i--) {
              if (buffer[i].node_id === entry.node_id && buffer[i].field === entry.field) {
                last = buffer[i];
                break;
              }
            }
            if (
              last &&
              isDeepStrictEqual(last.new_value, entry.new_value) &&
              last.new_value_markdown === entry.new_value_markdown
            ) {
              continue;
            }
            found.client.metadataChanges.push(entry);
            if (found.client.metadataChanges.length > this.documentChangeBufferSize) {
              found.client.metadataChanges.shift();
            }
          }
          found.client.lastActivity = Date.now();
        }
        this.emit('metadataChange', { fileKey: found?.fileKey ?? null, changes: message.data.changes });
      }

      // Track selection changes — user interaction makes this the active file
      if (message.type === 'SELECTION_CHANGE' && message.data) {
        const found = this.findClientByWs(ws);
        if (found) {
          found.client.selection = message.data as SelectionInfo;
          found.client.lastActivity = Date.now();
          if (!this._targetLocked && !this._heldPin) this._activeFileKey = found.fileKey;
        }
        this.emit('selectionChange', { fileKey: found?.fileKey ?? null, ...message.data });
      }

      // Track page changes — user interaction makes this the active file
      if (message.type === 'PAGE_CHANGE' && message.data) {
        const found = this.findClientByWs(ws);
        if (found) {
          found.client.fileInfo.currentPage = message.data.pageName;
          found.client.fileInfo.currentPageId = message.data.pageId || null;
          found.client.lastActivity = Date.now();
          if (!this._targetLocked && !this._heldPin) this._activeFileKey = found.fileKey;
        }
        this.emit('pageChange', { fileKey: found?.fileKey ?? null, ...message.data });
      }

      // Capture console logs for the specific file
      if (message.type === 'CONSOLE_CAPTURE' && message.data) {
        const found = this.findClientByWs(ws);
        const data = message.data;
        const entry: ConsoleLogEntry = {
          timestamp: data.timestamp || Date.now(),
          level: data.level || 'log',
          message: typeof data.message === 'string' ? data.message.substring(0, 1000) : String(data.message),
          args: Array.isArray(data.args) ? data.args.slice(0, 10) : [],
          source: 'plugin',
        };
        if (found) {
          found.client.consoleLogs.push(entry);
          if (found.client.consoleLogs.length > this.consoleBufferSize) {
            found.client.consoleLogs.shift();
          }
          found.client.lastActivity = Date.now();
        }
        this.emit('consoleLog', entry);
      }

      this.emit('pluginMessage', message);
      return;
    }

    logger.debug({ message }, 'Unhandled WebSocket message');
  }

  /**
   * Handle FILE_INFO message — promotes pending clients to named clients.
   * This is the critical multi-client identification step: each plugin reports
   * its fileKey on connect, allowing the server to track multiple files.
   */
  private handleFileInfo(data: any, ws: WebSocket): void {
    const fileKey = data.fileKey || null;

    if (!fileKey) {
      logger.warn('FILE_INFO received without fileKey — client remains pending');
      return;
    }

    // Remove from pending clients (cancel identification timeout)
    const pendingTimeout = this._pendingClients.get(ws);
    if (pendingTimeout) {
      clearTimeout(pendingTimeout);
      this._pendingClients.delete(ws);
    }

    // Check if this ws was already registered under a different fileKey
    // (shouldn't happen in practice — each plugin instance is per-file)
    const previousEntry = this.findClientByWs(ws);
    if (previousEntry && previousEntry.fileKey !== fileKey) {
      this.clients.delete(previousEntry.fileKey);
      if (this._activeFileKey === previousEntry.fileKey) {
        // The plugin moved to a different file. A pin on the old file is held,
        // not moved to the new one: commands meant for it must not land elsewhere.
        if (this._targetLocked) this.holdPin(previousEntry.fileKey, previousEntry.client.fileInfo.fileName);
        this._activeFileKey = null;
        this._targetLocked = false;
      }
      // In-flight commands to the old file can never receive a response now —
      // reject them immediately instead of leaving them to hang until timeout
      // (mirrors the same-file replacement path below).
      this.rejectPendingRequestsForFile(previousEntry.fileKey, 'switched');
      logger.info(
        { oldFileKey: previousEntry.fileKey, newFileKey: fileKey },
        'WebSocket client switched files'
      );
      this.emit('fileDisconnected', {
        fileKey: previousEntry.fileKey,
        fileName: previousEntry.client.fileInfo.fileName,
      });
    }

    // If same fileKey already connected with a DIFFERENT ws, clean up old connection
    const existing = this.clients.get(fileKey);
    if (existing && existing.ws !== ws) {
      logger.info({ fileKey }, 'Replacing existing connection for same file');
      if (existing.gracePeriodTimer) {
        clearTimeout(existing.gracePeriodTimer);
      }
      // Reject any in-flight commands before replacing — the old ws close event
      // won't find this fileKey in the map after overwrite, so pending requests
      // would hang until timeout otherwise.
      this.rejectPendingRequestsForFile(fileKey, 'replaced');
      if (existing.ws.readyState === WebSocket.OPEN || existing.ws.readyState === WebSocket.CONNECTING) {
        existing.ws.close(1000, 'Replaced by same file reconnection');
      }
    }

    // Version handshake: the plugin reports its code.js version in FILE_INFO.
    // Figma caches plugin files at the app level, so a version mismatch means
    // the user is running stale plugin code and must re-import manifest.json.
    // A missing version means the plugin predates version reporting — also stale.
    // Compared against the BUNDLED plugin version (what a re-import would
    // install), NOT the server's package version — server-only releases don't
    // change the plugin files, so they must not trigger the re-import banner.
    const bundledPluginVersion =
      this.options.bundledPluginVersion ?? BUNDLED_PLUGIN_VERSION;
    const pluginVersion: string | null = data.pluginVersion || null;
    const bundledForkPluginRevision =
      this.options.bundledForkPluginRevision ?? BUNDLED_FORK_PLUGIN_REVISION;
    const forkPluginRevision = normalizeForkPluginRevision(data.forkPluginRevision);
    const pluginUpdateAvailable = computePluginUpdateAvailable(
      pluginVersion,
      bundledPluginVersion,
      forkPluginRevision,
      bundledForkPluginRevision
    );
    if (pluginUpdateAvailable) {
      logger.info(
        {
          fileKey,
          pluginVersion,
          bundledPluginVersion,
          forkPluginRevision,
          bundledForkPluginRevision,
          serverVersion: SERVER_VERSION,
        },
        'Imported plugin is older than the plugin files bundled with this server (version, then fork revision) — re-import manifest.json to update'
      );
      try {
        ws.send(
          JSON.stringify({
            type: 'PLUGIN_UPDATE_AVAILABLE',
            serverVersion: SERVER_VERSION,
            bundledPluginVersion,
            pluginVersion,
            bundledForkPluginRevision,
            forkPluginRevision,
          })
        );
      } catch {
        // Non-critical notification — never let it disrupt registration
      }
    }

    // Create client connection (preserve per-file state from previous connection of same file)
    this.clients.set(fileKey, {
      ws,
      fileInfo: {
        fileName: data.fileName,
        fileKey,
        currentPage: data.currentPage,
        currentPageId: data.currentPageId || null,
        editorType: data.editorType || 'figma',
        connectedAt: Date.now(),
        pluginVersion,
        forkPluginRevision,
        pluginUpdateAvailable,
      },
      selection: isSelectionInfo(data.selection) ? data.selection : existing?.selection || null,
      documentChanges: existing?.documentChanges || [],
      metadataChanges: existing?.metadataChanges || [],
      consoleLogs: existing?.consoleLogs || [],
      lastActivity: Date.now(),
      lastPongAt: Date.now(),
      gracePeriodTimer: null,
    });

    // Most recently connected file becomes active (user just opened the plugin there).
    // On bulk reconnect the order is non-deterministic, but the first user interaction
    // (SELECTION_CHANGE or PAGE_CHANGE) will correct the active file immediately.
    // Skip when the target is pinned so a new or reconnecting plugin can't steal it.
    // Invariant: a locked target always has an active file — every path that nulls
    // _activeFileKey also releases the lock — so there is no "locked but nothing
    // active" case to re-adopt here, and a crash-reconnect within the grace window
    // keeps its active key (the grace timer is cleared before it can fire).
    // A pin whose file is gone is held in _heldPin (with nothing active), not
    // dropped, so a different file can't quietly take its place.
    // A held pin (its file disconnected or wasn't open yet) is re-applied when that
    // file connects; until then no other file is adopted.
    if (this._heldPin) {
      if (this._heldPin.fileKey === fileKey) {
        this._activeFileKey = fileKey;
        this._targetLocked = true;
        this._heldPin = null;
        logger.info({ fileKey }, 'Pinned file connected — pin restored');
      }
    } else if (!this._targetLocked) {
      this._activeFileKey = fileKey;
    }

    logger.info(
      {
        fileName: data.fileName,
        fileKey,
        totalClients: this.clients.size,
        isActive: this._activeFileKey === fileKey,
      },
      'File connected via WebSocket'
    );

    // Emit both events for backward compat and new features
    this.emit('connected');
    this.emit('fileConnected', { fileKey, fileName: data.fileName, pluginVersion, forkPluginRevision, pluginUpdateAvailable });
  }

  /** The most recent close of a named client's socket, or null when none has closed. A copy: changing it doesn't change the record. */
  getLastClose(): { code: number; reason: string; fileKey: string | null; at: number } | null {
    return this._lastClose ? { ...this._lastClose } : null;
  }

  /**
   * Handle a client WebSocket disconnecting.
   * Starts a grace period before removing the client to allow reconnection.
   */
  private handleClientDisconnect(ws: WebSocket, code: number, reason: string): void {
    // Check if it was a pending client (never identified itself)
    const pendingTimeout = this._pendingClients.get(ws);
    if (pendingTimeout) {
      clearTimeout(pendingTimeout);
      this._pendingClients.delete(ws);
      logger.info('Pending WebSocket client disconnected before file identification');
      this.emit('disconnected');
      return;
    }

    // Find which named client this belongs to
    const found = this.findClientByWs(ws);
    if (!found) {
      logger.debug('Unknown WebSocket client disconnected');
      this.emit('disconnected');
      return;
    }

    const { fileKey, client } = found;
    logger.info(
      { fileKey, fileName: client.fileInfo.fileName, code, reason },
      'File disconnected from WebSocket'
    );
    this._lastClose = { code, reason, fileKey, at: Date.now() };

    // Start grace period — keep state but clean up if not reconnected
    client.gracePeriodTimer = setTimeout(() => {
      client.gracePeriodTimer = null;
      // Only remove if the client in the map is still the disconnected one
      const current = this.clients.get(fileKey);
      if (current && current.ws === ws) {
        this.clients.delete(fileKey);
        this.rejectPendingRequestsForFile(fileKey, 'closed');

        // If the active file disconnected: hold the pin when locked so commands
        // aren't silently routed elsewhere; otherwise fall back to another open file.
        if (this._activeFileKey === fileKey) {
          this._activeFileKey = null;
          if (this._targetLocked) {
            // Hold the pin rather than moving commands to another file: the agent
            // pinned this file so its edits couldn't land anywhere else.
            this._targetLocked = false;
            this.holdPin(fileKey, client.fileInfo.fileName);
          } else {
            for (const [fk, c] of this.clients) {
              if (c.ws.readyState === WebSocket.OPEN) {
                this._activeFileKey = fk;
                break;
              }
            }
          }
        }

        this.emit('fileDisconnected', { fileKey, fileName: client.fileInfo.fileName });
      }
    }, 5000);

    this.emit('disconnected');
  }

  /**
   * Send a command to a plugin UI and wait for the response.
   * By default targets the active file. Pass targetFileKey to target a specific file;
   * if that file is not connected the command is refused, never re-routed.
   */
  sendCommand(method: string, params: Record<string, any> = {}, timeoutMs = 17000, targetFileKey?: string): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!targetFileKey && this._heldPin) {
        reject(new Error(heldPinMessage(this._heldPin)));
        return;
      }
      const fileKey = targetFileKey || this._activeFileKey;

      if (!fileKey) {
        reject(new Error('No active file connected. Make sure the ' + PLUGIN_NAME_WITH_OLD + ' plugin is open in Figma.'));
        return;
      }

      const client = this.clients.get(fileKey);
      if (!client || client.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(targetFileKey
          ? this.targetNotConnectedMessage(targetFileKey)
          : 'No WebSocket client connected. Make sure the ' + PLUGIN_NAME_WITH_OLD + ' plugin is open in Figma.'));
        return;
      }

      const tooOld = pluginTooOldMessage(method, params, client.fileInfo, this.options.getManifestPath?.() ?? null);
      if (tooOld) {
        reject(new Error(tooOld));
        return;
      }

      const id = `ws_${++this.requestIdCounter}_${Date.now()}`;
      const lookup = nodeLookupOf(method, params);

      const timeoutId = setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          const file = { fileName: this.clients.get(fileKey)?.fileInfo?.fileName, fileKey };
          reject(new Error(explainShortTimeout(`WebSocket command ${method} timed out after ${timeoutMs}ms`, lookup, file)));
        }
      }, timeoutMs);

      this.pendingRequests.set(id, {
        resolve,
        reject,
        method,
        timeoutId,
        createdAt: Date.now(),
        targetFileKey: fileKey,
        lookup,
      });

      // `app` is left out when the caller gave no name.
      const message = JSON.stringify({ id, method, params, timeoutMs, app: currentCallApp() });
      try {
        client.ws.send(message);
      } catch (sendError) {
        this.pendingRequests.delete(id);
        clearTimeout(timeoutId);
        reject(new Error(`Failed to send WebSocket command ${method}: ${sendError instanceof Error ? sendError.message : String(sendError)}`));
        return;
      }
      client.lastActivity = Date.now();
      recordCommandTarget(fileKey);

      logger.debug({ id, method, fileKey }, 'Sent WebSocket command');
    });
  }

  /**
   * Run `read`, or join the read of `key` already in flight. Every caller gets
   * the same result or the same error. A read stops being shared once it
   * settles, so the next call runs `read` again. Only for reads: a command
   * with side effects must never be shared.
   */
  shareRead<T>(key: string, read: () => Promise<T>): Promise<T> {
    const inFlight = this.sharedReads.get(key);
    if (inFlight) return inFlight as Promise<T>;

    let promise: Promise<T>;
    try {
      promise = read();
    } catch (error) {
      return Promise.reject(error);
    }
    this.sharedReads.set(key, promise);
    // Remove only our own entry: after forgetSharedReads, a newer read may hold the key.
    const settled = () => {
      if (this.sharedReads.get(key) === promise) this.sharedReads.delete(key);
    };
    promise.then(settled, settled);
    return promise;
  }

  /**
   * Later reads start fresh instead of joining one in flight. Reads already in
   * flight still settle for the callers that joined them. Called whenever
   * either cache (variables or design-system manifest) is invalidated, so a
   * read that starts after a write or an edit never receives what a read from
   * before it returns.
   *
   * With a `fileKey`, only that file's reads end: keys are `<COMMAND>:<fileKey>`
   * and the whole file key must match, so "A" never ends a read of "AB". A key
   * without a colon never matches.
   */
  forgetSharedReads(fileKey?: string): void {
    if (fileKey === undefined) {
      this.sharedReads.clear();
      return;
    }
    for (const key of [...this.sharedReads.keys()]) {
      const sep = key.indexOf(':');
      if (sep !== -1 && key.slice(sep + 1) === fileKey) this.sharedReads.delete(key);
    }
  }

  /**
   * Start the heartbeat interval that pings all connected clients every 30s.
   * Detects silently dropped connections (e.g., macOS sleep, network change)
   * that the OS TCP keepalive would take 30-120s to catch.
   * Browser WebSocket clients auto-respond to pings per RFC 6455.
   */
  private startHeartbeat(): void {
    this._heartbeatInterval = setInterval(() => {
      if (!this.wss) return;
      for (const ws of this.wss.clients) {
        if (ws.readyState !== WebSocket.OPEN) {
          continue;
        }
        if ((ws as any).isAlive === false) {
          logger.info('Terminating unresponsive WebSocket client (missed heartbeat pong)');
          ws.terminate();
          continue;
        }
        (ws as any).isAlive = false;
        try {
          ws.ping();
        } catch (error) {
          logger.debug({ error }, 'Failed to ping WebSocket client during heartbeat');
        }
      }
    }, 30000);
  }

  /**
   * Check if any named client is connected (transport availability check).
   * Checks both socket readyState and heartbeat pong freshness to avoid
   * reporting phantom-connected state on silently dropped connections.
   */
  isClientConnected(): boolean {
    const now = Date.now();
    for (const [, client] of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN && (now - client.lastPongAt) < 90000) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether the server has been started
   */
  isStarted(): boolean {
    return this._isStarted;
  }

  /**
   * Get the bound address info (port, host, family).
   * Only available after the server has started listening.
   * Returns the actual port — critical when using port 0 for OS-assigned ports.
   */
  /** The address the server fell back to when ::1 was unreachable, or null. */
  get loopbackFallback(): string | null {
    return this._loopbackFallback;
  }

  address(): import('net').AddressInfo | null {
    // Use the HTTP server's address (which is the actual listening socket)
    if (this.httpServer) {
      const addr = this.httpServer.address();
      if (typeof addr === 'string' || !addr) return null;
      return addr as import('net').AddressInfo;
    }
    // Fallback for backward compat
    if (!this.wss) return null;
    const addr = this.wss.address();
    if (typeof addr === 'string') return null;
    return addr as import('net').AddressInfo;
  }

  // ============================================================================
  // Active file getters (backward compatible — return active file's state)
  // ============================================================================

  /**
   * Get info about the currently active Figma file.
   * Returns null if no file is active or connected.
   */
  getConnectedFileInfo(): ConnectedFileInfo | null {
    if (!this._activeFileKey) return null;
    const client = this.clients.get(this._activeFileKey);
    return client?.fileInfo || null;
  }

  /**
   * Editor type ('figma', 'figjam', 'slides', 'dev', …) of a connected file, or
   * of the active file when no key is given. Undefined when that file isn't
   * connected, including in the 5 s grace period after its socket closes: the
   * entry kept then holds the mode the file had, and switching between Design
   * and Dev Mode closes the plugin, so the new connection reports the new one.
   */
  getFileEditorType(fileKey?: string): string | undefined {
    const key = fileKey ?? this._activeFileKey;
    const client = key ? this.clients.get(key) : undefined;
    return client?.ws.readyState === WebSocket.OPEN ? client.fileInfo.editorType : undefined;
  }

  /**
   * Get the stored selection of the named file, or of the active file when no
   * key is given. Null when that file has no client, or when no key is given
   * and no file is active (as under a held pin).
   */
  getCurrentSelection(fileKey?: string): SelectionInfo | null {
    const key = fileKey ?? this._activeFileKey;
    if (!key) return null;
    return this.clients.get(key)?.selection ?? null;
  }

  /**
   * Get buffered document change events from the active file
   */
  getDocumentChanges(options?: {
    count?: number;
    since?: number;
  }): DocumentChangeEntry[] {
    if (!this._activeFileKey) return [];
    const client = this.clients.get(this._activeFileKey);
    if (!client) return [];

    let filtered = [...client.documentChanges];

    if (options?.since !== undefined) {
      filtered = filtered.filter((e) => e.timestamp >= options.since!);
    }

    if (options?.count !== undefined && options.count > 0) {
      filtered = filtered.slice(-options.count);
    }

    return filtered;
  }

  /**
   * Clear document change buffer for the active file
   */
  clearDocumentChanges(): number {
    if (!this._activeFileKey) return 0;
    const client = this.clients.get(this._activeFileKey);
    if (!client) return 0;
    const count = client.documentChanges.length;
    client.documentChanges = [];
    return count;
  }

  /**
   * v1.25.0: Get buffered description/annotation change events for a file.
   *
   * Used by `figma_diff_versions` to surface changes that Figma REST doesn't
   * expose. The diff engine passes a time window (from-version → to-version
   * `last_modified` timestamps converted to Unix ms) and optional scoping by
   * node IDs.
   *
   * Defaults to the active file if `fileKey` is omitted.
   */
  getMetadataChanges(options?: {
    fileKey?: string;
    since?: number;
    until?: number;
    nodeIds?: string[];
  }): MetadataChangeEntry[] {
    const fileKey = options?.fileKey ?? this._activeFileKey;
    if (!fileKey) return [];
    const client = this.clients.get(fileKey);
    if (!client) return [];

    let filtered = [...client.metadataChanges];

    if (options?.since !== undefined) {
      filtered = filtered.filter((e) => e.timestamp >= options.since!);
    }
    if (options?.until !== undefined) {
      filtered = filtered.filter((e) => e.timestamp <= options.until!);
    }
    if (options?.nodeIds && options.nodeIds.length > 0) {
      const set = new Set(options.nodeIds);
      filtered = filtered.filter((e) => set.has(e.node_id));
    }

    return filtered;
  }

  /**
   * v1.25.0: Clear metadata-change buffer for the active file.
   */
  clearMetadataChanges(): number {
    if (!this._activeFileKey) return 0;
    const client = this.clients.get(this._activeFileKey);
    if (!client) return 0;
    const count = client.metadataChanges.length;
    client.metadataChanges = [];
    return count;
  }

  /**
   * Get console logs from the active file with optional filtering
   */
  getConsoleLogs(options?: {
    count?: number;
    level?: ConsoleLogEntry['level'] | 'all';
    since?: number;
  }): ConsoleLogEntry[] {
    if (!this._activeFileKey) return [];
    const client = this.clients.get(this._activeFileKey);
    if (!client) return [];

    let filtered = [...client.consoleLogs];

    if (options?.since !== undefined) {
      filtered = filtered.filter((log) => log.timestamp >= options.since!);
    }

    if (options?.level && options.level !== 'all') {
      filtered = filtered.filter((log) => log.level === options.level);
    }

    if (options?.count !== undefined && options.count > 0) {
      filtered = filtered.slice(-options.count);
    }

    return filtered;
  }

  /**
   * Clear console log buffer for the active file
   */
  clearConsoleLogs(): number {
    if (!this._activeFileKey) return 0;
    const client = this.clients.get(this._activeFileKey);
    if (!client) return 0;
    const count = client.consoleLogs.length;
    client.consoleLogs = [];
    return count;
  }

  /**
   * Get console monitoring status for the active file
   */
  getConsoleStatus() {
    const client = this._activeFileKey ? this.clients.get(this._activeFileKey) : null;
    const logs = client?.consoleLogs || [];

    return {
      isMonitoring: !!(client && client.ws.readyState === WebSocket.OPEN),
      anyClientConnected: this.isClientConnected(),
      logCount: logs.length,
      bufferSize: this.consoleBufferSize,
      workerCount: 0,
      oldestTimestamp: logs[0]?.timestamp,
      newestTimestamp: logs[logs.length - 1]?.timestamp,
    };
  }

  // ============================================================================
  // Multi-client methods
  // ============================================================================

  /**
   * Refusal for a command aimed at a file that is not connected. Agents read
   * this to decide what to do next, so it names the file asked for and every
   * file that could be targeted instead.
   */
  targetNotConnectedMessage(fileKey: string): string {
    const connected = this.getConnectedFiles()
      .map((f) => `"${f.fileName}" (${f.fileKey})`)
      .join(', ');
    return (
      `File ${fileKey} is not connected to the ${PLUGIN_NAME} plugin, so nothing was sent. ` +
      `Connected files: ${connected || 'none'}. ` +
      `Open the ${PLUGIN_NAME_WITH_OLD} plugin in that file, or pass the fileKey of a connected file.`
    );
  }

  /**
   * Get info about all connected Figma files.
   * Returns an array of ConnectedFileInfo for each file with an active WebSocket.
   */
  getConnectedFiles(): (ConnectedFileInfo & { isActive: boolean })[] {
    const files: (ConnectedFileInfo & { isActive: boolean })[] = [];
    for (const [fileKey, client] of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        files.push({
          ...client.fileInfo,
          isActive: fileKey === this._activeFileKey,
        });
      }
    }
    return files;
  }

  /**
   * Get the last pong timestamp for the active client.
   * Returns null if no active client or no pong received yet.
   */
  getActiveClientLastPongAt(): number | null {
    if (!this._activeFileKey) return null;
    const client = this.clients.get(this._activeFileKey);
    return client?.lastPongAt ?? null;
  }

  /**
   * Set the active file by fileKey. Returns true if the file is connected.
   *
   * Pass `lock: true` to pin the target so subsequent connections, reconnects,
   * and user interaction won't move it. Any explicit switch resets the lock to
   * the value passed here (default: unlocked), so switching without `lock`
   * releases a prior lock.
   */
  setActiveFile(fileKey: string, lock = false): boolean {
    const client = this.clients.get(fileKey);
    if (client && client.ws.readyState === WebSocket.OPEN) {
      this._activeFileKey = fileKey;
      this._targetLocked = lock;
      this._heldPin = null;
      logger.info({ fileKey, fileName: client.fileInfo.fileName, locked: lock }, 'Active file switched');
      this.emit('activeFileChanged', { fileKey, fileName: client.fileInfo.fileName, locked: lock });
      return true;
    }
    return false;
  }

  /**
   * Get the currently active file's key
   */
  getActiveFileKey(): string | null {
    return this._activeFileKey;
  }

  /**
   * Pin the current active file so connections, reconnects, and user
   * interaction won't move the target. Returns false if no file is active.
   */
  lockTarget(): boolean {
    if (!this._activeFileKey) return false;
    this._targetLocked = true;
    logger.info({ fileKey: this._activeFileKey }, 'Target locked');
    return true;
  }

  /**
   * Pin a file that isn't connected: commands are refused until it connects (then it
   * is pinned) or the agent switches files. Used when the agent asks to pin a file
   * whose plugin isn't open, so its commands can't fall through to another file.
   */
  holdPin(fileKey: string, fileName: string | null = null): void {
    const resolvedName =
      fileName ?? (this._heldPin?.fileKey === fileKey ? this._heldPin.fileName : null);
    this._heldPin = { fileKey, fileName: resolvedName };
    this._activeFileKey = null;
    this._targetLocked = false;
    logger.info({ fileKey, fileName: resolvedName }, 'Pinned file not connected — commands held until it connects or the target changes');
  }

  /** The pinned file that isn't connected, if commands are being held for it. */
  getHeldPin(): { fileKey: string; fileName: string | null } | null {
    return this._heldPin ? { ...this._heldPin } : null;
  }

  /** Release the target lock; the active file resumes following user activity. */
  unlockTarget(): void {
    if (this._heldPin) {
      this._heldPin = null;
      for (const [fk, c] of this.clients) {
        if (c.ws.readyState === WebSocket.OPEN) { this._activeFileKey = fk; break; }
      }
    }
    this._targetLocked = false;
    logger.info({ fileKey: this._activeFileKey }, 'Target unlocked');
  }

  /** Whether the active file is currently pinned. */
  isTargetLocked(): boolean {
    return this._targetLocked;
  }

  /**
   * Get the editor type of the currently active file.
   * Returns 'figma' if no file is connected or editorType wasn't reported.
   */
  getEditorType(): 'figma' | 'figjam' | 'slides' | 'dev' {
    if (!this._activeFileKey) return 'figma';
    const client = this.clients.get(this._activeFileKey);
    return client?.fileInfo?.editorType || 'figma';
  }

  // ============================================================================
  // Cleanup
  // ============================================================================

  /**
   * Reject pending requests that were sent to a specific file. They were
   * already sent, so each rejects with a CancelledCommandError saying it may
   * have run (#87).
   */
  private rejectPendingRequestsForFile(fileKey: string, reason: CancelReason): void {
    for (const [id, pending] of this.pendingRequests) {
      if (pending.targetFileKey === fileKey) {
        clearTimeout(pending.timeoutId);
        pending.reject(new CancelledCommandError(reason));
        this.pendingRequests.delete(id);
      }
    }
  }

  /**
   * Reject all pending requests (used during shutdown)
   */
  private rejectPendingRequests(reason: string): void {
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timeoutId);
      pending.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }

  /**
   * Stop the server and clean up all connections
   */
  async stop(): Promise<void> {
    // Clear heartbeat interval
    if (this._heartbeatInterval) {
      clearInterval(this._heartbeatInterval);
      this._heartbeatInterval = null;
    }

    // Clear all per-client grace period timers
    for (const [, client] of this.clients) {
      if (client.gracePeriodTimer) {
        clearTimeout(client.gracePeriodTimer);
        client.gracePeriodTimer = null;
      }
    }

    // Clear pending client identification timeouts
    for (const [, timeout] of this._pendingClients) {
      clearTimeout(timeout);
    }
    this._pendingClients.clear();

    this.rejectPendingRequests('WebSocket server shutting down');

    // Terminate all connected clients so wss.close() resolves promptly
    if (this.wss) {
      for (const ws of this.wss.clients) {
        ws.terminate();
      }
    }
    this.clients.clear();
    this._activeFileKey = null;
    this._targetLocked = false;
    this._heldPin = null;

    // Close WS server first (handles WebSocket connections)
    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
    }

    // Then close HTTP server (releases the port)
    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }

    this._isStarted = false;
    logger.info('WebSocket bridge server stopped');
  }
}

/** Why a command without an explicit file was refused while a pin is held. */
export function heldPinMessage(pin: { fileKey: string; fileName: string | null }): string {
  const name = pin.fileName ? `"${pin.fileName}" (${pin.fileKey})` : pin.fileKey;
  return (
    `The pinned file ${name} isn't connected, so this wasn't sent to another file. ` +
    `Open the ${PLUGIN_NAME_WITH_OLD} plugin in that file (it is pinned again when it connects), ` +
    `or call figma_navigate to choose a connected file (figma_list_open_files lists them).`
  );
}
/** Warning for status listings while a pin is held (no command was sent or refused). */
export function heldPinStatusWarning(pin: { fileKey: string; fileName: string | null }): string {
  const name = pin.fileName ? `"${pin.fileName}" (${pin.fileKey})` : pin.fileKey;
  return (
    `Pinned file ${name} isn't connected; commands without a fileKey are refused ` +
    `until it reconnects, you switch files with figma_navigate, or you unlock.`
  );
}

/** True if a TCP connection to host:port succeeds within timeoutMs. */
export function canConnect(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host, port });
    const done = (ok: boolean) => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}
