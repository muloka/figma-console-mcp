/**
 * WebSocket Figma Connector
 *
 * Implements IFigmaConnector using the WebSocket Desktop Bridge transport.
 * Each method sends a command to the plugin UI via WebSocket and waits
 * for the response — same window.* functions, different transport.
 *
 * Data flow: MCP Server ←WebSocket→ ui.html ←postMessage→ code.js ←figma.*→ Figma
 */

import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "./plugin-name.js";
import type { IFigmaConnector, VariablesSnapshot } from './figma-connector.js';
import type { FigmaWebSocketServer } from './websocket-server.js';
import { createChildLogger } from './logger.js';

const logger = createChildLogger({ component: 'websocket-connector' });

/**
 * Number of variants a CREATE_COMPONENT_SET request will produce:
 * Mode B = componentIds.length; Mode A = the cartesian product of the
 * property axes ({State:[a,b,c], Size:[s,l]} → 6).
 */
export function componentSetVariantCount(params: {
  properties?: Record<string, string[]>;
  componentIds?: string[];
}): number {
  if (params.componentIds?.length) return params.componentIds.length;
  if (params.properties) {
    let count = 1;
    for (const values of Object.values(params.properties)) {
      count *= Math.max(1, values?.length ?? 1);
    }
    return count;
  }
  return 1;
}

/**
 * Server-hop timeout for CREATE_COMPONENT_SET, scaled by variant count.
 * The plugin builds all variants in ONE uncancellable pass, so timing out
 * early doesn't stop the work — it just makes the report contradict the
 * file state (set gets created after the "failure") and invites duplicate
 * retries. Budget ~1.2s per variant with a 30s floor and 120s cap, plus a
 * 5s buffer over the ui.html hop (which uses the same base formula) so the
 * plugin-side result or error always wins the race.
 *
 * NOTE: ui.html's CREATE_COMPONENT_SET route mirrors the base formula — keep
 * both in sync.
 */
export function componentSetTimeoutMs(params: {
  properties?: Record<string, string[]>;
  componentIds?: string[];
}): number {
  const count = componentSetVariantCount(params);
  return Math.min(120000, Math.max(30000, count * 1200)) + 5000;
}

/**
 * The part of the server the connector uses. Kept narrow on purpose: if the
 * connector starts using another server member, this fails to compile until
 * fileBoundServer() decides how that member behaves for a bound file.
 */
type BridgeServer = Pick<
  FigmaWebSocketServer,
  'sendCommand' | 'isClientConnected' | 'getFileEditorType' | 'shareRead' | 'getActiveFileKey' | 'getConnectedFiles'
>;

/**
 * The server as seen from one file (TECH-32): every command goes to that file's
 * own plugin connection instead of the active file. sendCommand refuses if that
 * file isn't connected — it never re-routes to the active file — so the
 * active-file pointer and the target lock don't apply. Binding here rather than
 * at each call site covers every connector method, including ones added later.
 * An explicit per-call targetFileKey still wins.
 */
function fileBoundServer(server: FigmaWebSocketServer, fileKey: string): BridgeServer {
  return {
    sendCommand: (method, params, timeoutMs, targetFileKey) =>
      server.sendCommand(method, params, timeoutMs, targetFileKey ?? fileKey),
    isClientConnected: () => server.isClientConnected(),
    getFileEditorType: (targetFileKey) => server.getFileEditorType(targetFileKey ?? fileKey),
    // Reads are shared per file on the one server, so a bound connector's reads
    // join everyone else's reads of that file.
    shareRead: (key, read) => server.shareRead(key, read),
    getActiveFileKey: () => fileKey,
    getConnectedFiles: () => server.getConnectedFiles(),
  };
}

export class WebSocketConnector implements IFigmaConnector {
  private wsServer: BridgeServer;

  /** With `fileKey`, the connector works only in that file (see fileBoundServer). */
  constructor(wsServer: FigmaWebSocketServer, fileKey?: string) {
    this.wsServer = fileKey ? fileBoundServer(wsServer, fileKey) : wsServer;
  }

  async initialize(): Promise<void> {
    if (!this.wsServer.isClientConnected()) {
      throw new Error(
        'No WebSocket client connected. Make sure the ' + PLUGIN_NAME_WITH_OLD + ' plugin is open in Figma.'
      );
    }
    logger.info('WebSocket connector initialized');
  }

  /** The file this connector's commands go to: its bound file, or the active one. */
  getTargetFile(): { fileKey?: string; fileName?: string } {
    const fileKey = this.wsServer.getActiveFileKey() ?? undefined;
    const fileName = fileKey
      ? this.wsServer.getConnectedFiles().find((f) => f.fileKey === fileKey)?.fileName
      : undefined;
    return { fileKey, fileName: fileName || undefined };
  }

  getTransportType(): 'websocket' {
    return 'websocket';
  }

  // ============================================================================
  // Core execution
  // ============================================================================

  async executeInPluginContext<T = any>(code: string): Promise<T> {
    return this.wsServer.sendCommand('EXECUTE_CODE', { code, timeout: 5000 }, 7000);
  }

  async executeCodeViaUI(code: string, timeoutMs = 5000): Promise<any> {
    return this.wsServer.sendCommand('EXECUTE_CODE', { code, timeout: timeoutMs }, timeoutMs + 2000);
  }

  // ============================================================================
  // Variable operations
  // ============================================================================

  async updateVariable(variableId: string, modeId: string, value: any): Promise<any> {
    return this.wsServer.sendCommand('UPDATE_VARIABLE', { variableId, modeId, value });
  }

  async createVariable(
    name: string,
    collectionId: string,
    resolvedType: string,
    options?: any
  ): Promise<any> {
    const params: any = { name, collectionId, resolvedType };
    if (options) {
      if (options.valuesByMode) params.valuesByMode = options.valuesByMode;
      if (options.description) params.description = options.description;
      if (options.scopes) params.scopes = options.scopes;
    }
    return this.wsServer.sendCommand('CREATE_VARIABLE', params);
  }

  async deleteVariable(variableId: string): Promise<any> {
    return this.wsServer.sendCommand('DELETE_VARIABLE', { variableId });
  }

  async readVariables(fileKey: string | undefined): Promise<VariablesSnapshot> {
    // REFRESH_VARIABLES reads the Plugin API live (serializeVariable keeps
    // codeSyntax), gets the 300 s budget, and refreshes the plugin UI's own
    // copy as a side effect. ui.html resolves a failed refresh as
    // { success: false, error } rather than rejecting; the payload arrives
    // nested under `data`.
    //
    // Only FigJam lacks the variables API (its figma.variables is undefined):
    // the plugin's own copy for it is an empty list (code.js skips
    // figma.variables there), but REFRESH_VARIABLES has no such guard. Answer
    // empty without asking the plugin. Slides has the API, so a Slides deck is
    // read live like a design file. A fileKey that isn't connected falls
    // through, so sendCommand's refusal still reaches the caller.
    const editorType = this.wsServer.getFileEditorType(fileKey);
    if (editorType === 'figjam') {
      return { success: true, timestamp: Date.now(), fileKey: fileKey ?? null, variables: [], variableCollections: [] };
    }
    // Concurrent reads of one file share a single REFRESH_VARIABLES: tools that
    // run in parallel would otherwise each make the plugin read every variable.
    // An untargeted read is keyed on the file it goes to, the active file; with
    // none, it is sent unshared and sendCommand refuses it as before. Each
    // caller checks the shared reply itself below.
    const send = () => this.wsServer.sendCommand('REFRESH_VARIABLES', {}, 300000, fileKey);
    const shareKey = fileKey ?? this.wsServer.getActiveFileKey();
    const reply: any = await (shareKey
      ? this.wsServer.shareRead(`REFRESH_VARIABLES:${shareKey}`, send)
      : send());
    if (reply?.success === false) {
      throw new Error(`[figma-console-mcp] ${reply.error || 'Failed to refresh variables'}`);
    }
    const data = reply?.data;
    if (!data || !Array.isArray(data.variables)) {
      throw new Error('[figma-console-mcp] The ' + PLUGIN_NAME + ' plugin returned no variables data');
    }
    return data as VariablesSnapshot;
  }

  async renameVariable(variableId: string, newName: string): Promise<any> {
    const result = await this.wsServer.sendCommand('RENAME_VARIABLE', { variableId, newName });
    // oldName may be embedded in variable data if ui.html handleResult doesn't pass it through
    if (!result.oldName && result.variable?.oldName) result.oldName = result.variable.oldName;
    return result;
  }

  async setVariableDescription(variableId: string, description: string): Promise<any> {
    return this.wsServer.sendCommand('SET_VARIABLE_DESCRIPTION', { variableId, description });
  }

  // ============================================================================
  // Mode operations
  // ============================================================================

  async addMode(collectionId: string, modeName: string): Promise<any> {
    return this.wsServer.sendCommand('ADD_MODE', { collectionId, modeName });
  }

  async renameMode(collectionId: string, modeId: string, newName: string): Promise<any> {
    const result = await this.wsServer.sendCommand('RENAME_MODE', { collectionId, modeId, newName });
    // oldName may be embedded in collection data if ui.html handleResult doesn't pass it through
    if (!result.oldName && result.collection?.oldName) result.oldName = result.collection.oldName;
    return result;
  }

  // ============================================================================
  // Collection operations
  // ============================================================================

  async createVariableCollection(name: string, options?: any): Promise<any> {
    const params: any = { name };
    if (options) {
      if (options.initialModeName) params.initialModeName = options.initialModeName;
      if (options.additionalModes) params.additionalModes = options.additionalModes;
    }
    return this.wsServer.sendCommand('CREATE_VARIABLE_COLLECTION', params);
  }

  async deleteVariableCollection(collectionId: string): Promise<any> {
    return this.wsServer.sendCommand('DELETE_VARIABLE_COLLECTION', { collectionId });
  }

  // ============================================================================
  // Component operations
  // ============================================================================

  async getComponentFromPluginUI(nodeId: string): Promise<any> {
    return this.wsServer.sendCommand('GET_COMPONENT', { nodeId }, 10000);
  }

  async getLocalComponents(): Promise<any> {
    // Concurrent scans of one file share a single GET_LOCAL_COMPONENTS: the
    // plugin walks every page for each one. Keyed on the file the scan goes to
    // (the active file, or the bound one), computed in the same tick as the
    // send. With no active file it is sent unshared and sendCommand refuses it.
    const send = () => this.wsServer.sendCommand('GET_LOCAL_COMPONENTS', {}, 300000);
    const shareKey = this.wsServer.getActiveFileKey();
    return shareKey ? this.wsServer.shareRead(`GET_LOCAL_COMPONENTS:${shareKey}`, send) : send();
  }

  async setNodeDescription(nodeId: string, description: string, descriptionMarkdown?: string): Promise<any> {
    return this.wsServer.sendCommand('SET_NODE_DESCRIPTION', { nodeId, description, descriptionMarkdown });
  }

  // ============================================================================
  // Annotation operations
  // ============================================================================

  async getAnnotations(nodeId: string, includeChildren?: boolean, depth?: number): Promise<any> {
    return this.wsServer.sendCommand('GET_ANNOTATIONS', { nodeId, includeChildren, depth }, 10000);
  }

  async setAnnotations(nodeId: string, annotations: any[], mode?: 'replace' | 'append'): Promise<any> {
    return this.wsServer.sendCommand('SET_ANNOTATIONS', { nodeId, annotations, mode: mode || 'replace' });
  }

  async getAnnotationCategories(): Promise<any> {
    return this.wsServer.sendCommand('GET_ANNOTATION_CATEGORIES', {}, 5000);
  }

  async deepGetComponent(nodeId: string, depth?: number): Promise<any> {
    return this.wsServer.sendCommand('DEEP_GET_COMPONENT', { nodeId, depth: depth || 10 }, 30000);
  }

  async analyzeComponentSet(nodeId: string): Promise<any> {
    return this.wsServer.sendCommand('ANALYZE_COMPONENT_SET', { nodeId }, 30000);
  }

  async addComponentProperty(
    nodeId: string,
    propertyName: string,
    type: string,
    defaultValue: any,
    options?: any
  ): Promise<any> {
    const params: any = { nodeId, propertyName, propertyType: type, defaultValue };
    if (options?.preferredValues) params.preferredValues = options.preferredValues;
    if (options?.description) params.description = options.description;
    return this.wsServer.sendCommand('ADD_COMPONENT_PROPERTY', params);
  }

  async editComponentProperty(nodeId: string, propertyName: string, newValue: any): Promise<any> {
    return this.wsServer.sendCommand('EDIT_COMPONENT_PROPERTY', { nodeId, propertyName, newValue });
  }

  async deleteComponentProperty(nodeId: string, propertyName: string): Promise<any> {
    return this.wsServer.sendCommand('DELETE_COMPONENT_PROPERTY', { nodeId, propertyName });
  }

  async instantiateComponent(componentKey: string, options?: any): Promise<any> {
    const params: any = { componentKey };
    if (options) {
      if (options.nodeId) params.nodeId = options.nodeId;
      if (options.position) params.position = options.position;
      if (options.size) params.size = options.size;
      if (options.overrides) params.overrides = options.overrides;
      if (options.variant) params.variant = options.variant;
      if (options.parentId) params.parentId = options.parentId;
    }
    return this.wsServer.sendCommand('INSTANTIATE_COMPONENT', params);
  }

  async createComponentSet(params: {
    baseComponentId?: string;
    properties?: Record<string, string[]>;
    componentIds?: string[];
    variantProperties?: Array<Record<string, string>>;
    name?: string;
    parentId?: string;
    position?: { x: number; y: number };
  }): Promise<any> {
    // Cloning + combining large variant matrices is slow on heavy components
    // and the plugin-side pass is uncancellable — a fixed 30s ceiling made a
    // 48-variant set REPORT failure while the plugin kept going and created
    // the set anyway (retry → duplicates). Scale the timeout with variant
    // count instead (precedent: the token-import create phase).
    return this.wsServer.sendCommand(
      'CREATE_COMPONENT_SET',
      params,
      componentSetTimeoutMs(params),
    );
  }

  // ============================================================================
  // Slot operations
  // ============================================================================

  async createSlot(nodeId: string, options?: { name?: string; width?: number; height?: number; layoutMode?: string }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_SLOT', { nodeId, ...options });
  }

  async getSlots(nodeId: string): Promise<any> {
    return this.wsServer.sendCommand('GET_SLOTS', { nodeId });
  }

  async appendToSlot(params: {
    slotId?: string;
    instanceId?: string;
    slotName?: string;
    sourceNodeId?: string;
    nodeType?: string;
    properties?: Record<string, string | number>;
    clone?: boolean;
    clearExisting?: boolean;
  }): Promise<any> {
    return this.wsServer.sendCommand('APPEND_TO_SLOT', params);
  }

  async resetSlot(params: { slotId?: string; instanceId?: string; slotName?: string }): Promise<any> {
    return this.wsServer.sendCommand('RESET_SLOT', params);
  }

  // ============================================================================
  // Node manipulation
  // ============================================================================

  async resizeNode(nodeId: string, width: number, height: number, withConstraints = true): Promise<any> {
    return this.wsServer.sendCommand('RESIZE_NODE', { nodeId, width, height, withConstraints });
  }

  async moveNode(nodeId: string, x: number, y: number): Promise<any> {
    return this.wsServer.sendCommand('MOVE_NODE', { nodeId, x, y });
  }

  async setNodeFills(nodeId: string, fills: any[]): Promise<any> {
    return this.wsServer.sendCommand('SET_NODE_FILLS', { nodeId, fills });
  }

  async setNodeStrokes(nodeId: string, strokes: any[], strokeWeight?: number): Promise<any> {
    const params: any = { nodeId, strokes };
    if (strokeWeight !== undefined) params.strokeWeight = strokeWeight;
    return this.wsServer.sendCommand('SET_NODE_STROKES', params);
  }

  async setNodeOpacity(nodeId: string, opacity: number): Promise<any> {
    return this.wsServer.sendCommand('SET_NODE_OPACITY', { nodeId, opacity });
  }

  async setNodeCornerRadius(nodeId: string, radius: number): Promise<any> {
    return this.wsServer.sendCommand('SET_NODE_CORNER_RADIUS', { nodeId, radius });
  }

  async cloneNode(nodeId: string): Promise<any> {
    return this.wsServer.sendCommand('CLONE_NODE', { nodeId });
  }

  async deleteNode(nodeId: string): Promise<any> {
    return this.wsServer.sendCommand('DELETE_NODE', { nodeId });
  }

  async renameNode(nodeId: string, newName: string): Promise<any> {
    return this.wsServer.sendCommand('RENAME_NODE', { nodeId, newName });
  }

  async setTextContent(nodeId: string, characters: string, options?: any): Promise<any> {
    const params: any = { nodeId, text: characters };
    if (options) {
      if (options.fontSize) params.fontSize = options.fontSize;
      if (options.fontWeight) params.fontWeight = options.fontWeight;
      if (options.fontFamily) params.fontFamily = options.fontFamily;
      if (options.fontStyle) params.fontStyle = options.fontStyle;
    }
    return this.wsServer.sendCommand('SET_TEXT_CONTENT', params);
  }

  async createChildNode(parentId: string, nodeType: string, properties?: any): Promise<any> {
    return this.wsServer.sendCommand('CREATE_CHILD_NODE', { parentId, nodeType, properties: properties || {} });
  }

  // ============================================================================
  // Screenshot & instance properties
  // ============================================================================

  async captureScreenshot(nodeId: string, options?: any): Promise<any> {
    const params: any = { nodeId };
    if (options?.format) params.format = options.format;
    if (options?.scale) params.scale = options.scale;
    return this.wsServer.sendCommand('CAPTURE_SCREENSHOT', params, 30000);
  }

  async setInstanceProperties(nodeId: string, properties: any): Promise<any> {
    return this.wsServer.sendCommand('SET_INSTANCE_PROPERTIES', { nodeId, properties });
  }

  // ============================================================================
  // Image fill
  // ============================================================================

  async setImageFill(nodeIds: string[], imageData: string, scaleMode = 'FILL'): Promise<any> {
    return this.wsServer.sendCommand('SET_IMAGE_FILL', { nodeIds, imageData, scaleMode }, 60000);
  }

  // ============================================================================
  // Design lint
  // ============================================================================

  async lintDesign(nodeId?: string, rules?: string[], maxDepth?: number, maxFindings?: number): Promise<any> {
    const params: any = {};
    if (nodeId) params.nodeId = nodeId;
    if (rules) params.rules = rules;
    if (maxDepth !== undefined) params.maxDepth = maxDepth;
    if (maxFindings !== undefined) params.maxFindings = maxFindings;
    return this.wsServer.sendCommand('LINT_DESIGN', params, 120000);
  }

  // ============================================================================
  // Component accessibility audit
  // ============================================================================

  async auditComponentAccessibility(nodeId?: string, targetSize?: number): Promise<any> {
    const params: any = {};
    if (nodeId) params.nodeId = nodeId;
    if (targetSize !== undefined) params.targetSize = targetSize;
    return this.wsServer.sendCommand('AUDIT_COMPONENT_ACCESSIBILITY', params, 120000);
  }

  // ============================================================================
  // FigJam operations
  // ============================================================================

  async createSticky(params: { text: string; color?: string; x?: number; y?: number }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_STICKY', params);
  }

  async createStickies(params: { stickies: Array<{ text: string; color?: string; x?: number; y?: number }> }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_STICKIES', params, 30000);
  }

  async createConnector(params: { startNodeId: string; endNodeId: string; label?: string; startMagnet?: string; endMagnet?: string }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_CONNECTOR', params);
  }

  async createShapeWithText(params: { text?: string; shapeType?: string; x?: number; y?: number; width?: number; height?: number; fillColor?: string; strokeColor?: string; fontSize?: number; strokeDashPattern?: string }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_SHAPE_WITH_TEXT', params);
  }

  async createSection(params: { name?: string; x?: number; y?: number; width?: number; height?: number; fillColor?: string }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_SECTION', params);
  }

  async createTable(params: { rows: number; columns: number; data?: string[][]; x?: number; y?: number }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_TABLE', params, 30000);
  }

  async createCodeBlock(params: { code: string; language?: string; x?: number; y?: number }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_CODE_BLOCK', params);
  }

  async getBoardContents(params: { nodeTypes?: string[]; maxNodes?: number }): Promise<any> {
    return this.wsServer.sendCommand('GET_BOARD_CONTENTS', params, 30000);
  }

  async getConnections(): Promise<any> {
    return this.wsServer.sendCommand('GET_CONNECTIONS', {}, 15000);
  }

  // ============================================================================
  // Slides operations
  // ============================================================================

  async listSlides(): Promise<any> {
    return this.wsServer.sendCommand('LIST_SLIDES', {}, 10000);
  }

  async getSlideContent(params: { slideId: string }): Promise<any> {
    return this.wsServer.sendCommand('GET_SLIDE_CONTENT', params, 10000);
  }

  async createSlide(params: { row?: number; col?: number }): Promise<any> {
    return this.wsServer.sendCommand('CREATE_SLIDE', params, 10000);
  }

  async deleteSlide(params: { slideId: string }): Promise<any> {
    return this.wsServer.sendCommand('DELETE_SLIDE', params, 5000);
  }

  async duplicateSlide(params: { slideId: string }): Promise<any> {
    return this.wsServer.sendCommand('DUPLICATE_SLIDE', params, 5000);
  }

  async getSlideGrid(): Promise<any> {
    return this.wsServer.sendCommand('GET_SLIDE_GRID', {}, 10000);
  }

  async reorderSlides(params: { grid: string[][] }): Promise<any> {
    return this.wsServer.sendCommand('REORDER_SLIDES', params, 15000);
  }

  async setSlideTransition(params: { slideId: string; style: string; duration: number; curve: string }): Promise<any> {
    return this.wsServer.sendCommand('SET_SLIDE_TRANSITION', params, 5000);
  }

  async getSlideTransition(params: { slideId: string }): Promise<any> {
    return this.wsServer.sendCommand('GET_SLIDE_TRANSITION', params, 5000);
  }

  async setSlidesViewMode(params: { mode: string }): Promise<any> {
    return this.wsServer.sendCommand('SET_SLIDES_VIEW_MODE', params, 5000);
  }

  async getFocusedSlide(): Promise<any> {
    return this.wsServer.sendCommand('GET_FOCUSED_SLIDE', {}, 5000);
  }

  async focusSlide(params: { slideId: string }): Promise<any> {
    return this.wsServer.sendCommand('FOCUS_SLIDE', params, 5000);
  }

  async skipSlide(params: { slideId: string; skip: boolean }): Promise<any> {
    return this.wsServer.sendCommand('SKIP_SLIDE', params, 5000);
  }

  async addTextToSlide(params: { slideId: string; text: string; x?: number; y?: number; fontSize?: number; fontFamily?: string; fontStyle?: string; color?: string; textAlign?: string; width?: number; lineHeight?: number; letterSpacing?: number; textCase?: string }): Promise<any> {
    return this.wsServer.sendCommand('ADD_TEXT_TO_SLIDE', params, 10000);
  }

  async addShapeToSlide(params: { slideId: string; shapeType: string; x: number; y: number; width: number; height: number; fillColor?: string }): Promise<any> {
    return this.wsServer.sendCommand('ADD_SHAPE_TO_SLIDE', params, 5000);
  }

  async setSlideBackground(params: { slideId: string; color: string }): Promise<any> {
    return this.wsServer.sendCommand('SET_SLIDE_BACKGROUND', params, 5000);
  }

  async getTextStyles(): Promise<any> {
    return this.wsServer.sendCommand('GET_TEXT_STYLES', {}, 5000);
  }

  // ============================================================================
  // Cache management (no-op for WebSocket — no frame cache)
  // ============================================================================

  clearFrameCache(): void {
    // No frame cache in WebSocket mode
  }
}
