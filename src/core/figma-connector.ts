/**
 * Figma Connector Interface
 *
 * Transport abstraction for the WebSocket Desktop Bridge plugin.
 * Allows getDesktopConnector() to return the active WebSocket transport.
 */

import type { TokenRoles } from "./token-roles.js";

/** A file's variables as read live from the Plugin API (see readVariables). */
export interface VariablesSnapshot {
  success: true;
  timestamp: number;
  fileKey: string | null;
  variables: any[];
  variableCollections: any[];
}

/** What figma_set_text can change besides the text. Left out: it stays as it is. */
export interface TextOptions {
  fontSize?: number;
  fontFamily?: string;
  fontStyle?: string;
}

export interface IFigmaConnector {
  // Lifecycle
  initialize(): Promise<void>;
  getTransportType(): 'websocket';
  /** The file commands go to (the bound file, or the active one), when the transport knows it. */
  getTargetFile?(): { fileKey?: string; fileName?: string };

  // Core execution
  executeInPluginContext<T = any>(code: string): Promise<T>;
  /**
   * Runs a script in the plugin. `readOnly` marks one that only looks
   * something up, so the plugin makes no undo step for it (#90). It's for the
   * server's own scripts: the plugin takes it on trust.
   */
  executeCodeViaUI(code: string, timeoutMs?: number, options?: { readOnly?: boolean }): Promise<any>;

  // Variable operations
  updateVariable(variableId: string, modeId: string | undefined, value: any, scopes?: string[]): Promise<any>;
  createVariable(
    name: string,
    collectionId: string,
    resolvedType: string,
    options?: any
  ): Promise<any>;
  deleteVariable(variableId: string): Promise<any>;
  /**
   * Read a file's variables live from the Plugin API, codeSyntax included.
   * `fileKey` is required so every caller states its target; `undefined`
   * means the active file. Throws on a plugin failure or a missing payload.
   */
  readVariables(fileKey: string | undefined): Promise<VariablesSnapshot>;
  renameVariable(variableId: string, newName: string): Promise<any>;
  setVariableDescription(variableId: string, description: string): Promise<any>;

  // Mode operations
  addMode(collectionId: string, modeName: string): Promise<any>;
  renameMode(collectionId: string, modeId: string, newName: string): Promise<any>;

  // Collection operations
  createVariableCollection(name: string, options?: any): Promise<any>;
  deleteVariableCollection(collectionId: string): Promise<any>;

  // Component operations
  getComponentFromPluginUI(nodeId: string): Promise<any>;
  getLocalComponents(): Promise<any>;
  setNodeDescription(nodeId: string, description: string, descriptionMarkdown?: string): Promise<any>;
  addComponentProperty(nodeId: string, propertyName: string, type: string, defaultValue: any, options?: any): Promise<any>;
  editComponentProperty(nodeId: string, propertyName: string, newValue: any): Promise<any>;
  deleteComponentProperty(nodeId: string, propertyName: string): Promise<any>;
  instantiateComponent(componentKey: string, options?: any): Promise<any>;
  createComponentSet(params: {
    baseComponentId?: string;
    properties?: Record<string, string[]>;
    componentIds?: string[];
    variantProperties?: Array<Record<string, string>>;
    name?: string;
    parentId?: string;
    position?: { x: number; y: number };
  }): Promise<any>;

  // Slot operations (Figma Slots open beta)
  createSlot(nodeId: string, options?: { name?: string; width?: number; height?: number; layoutMode?: string; shareWith?: string }): Promise<any>;
  getSlots(nodeId: string): Promise<any>;
  appendToSlot(params: {
    slotId?: string;
    instanceId?: string;
    slotName?: string;
    sourceNodeId?: string;
    nodeType?: string;
    properties?: Record<string, string | number>;
    clone?: boolean;
    clearExisting?: boolean;
  }): Promise<any>;
  resetSlot(params: { slotId?: string; instanceId?: string; slotName?: string }): Promise<any>;

  // Node manipulation
  resizeNode(nodeId: string, width: number, height?: number, withConstraints?: boolean): Promise<any>;
  moveNode(nodeId: string, x: number, y: number): Promise<any>;
  setNodeOpacity(nodeId: string, opacity: number): Promise<any>;
  setNodeCornerRadius(nodeId: string, radius: number): Promise<any>;
  cloneNode(nodeId: string, variantName?: string): Promise<any>;
  deleteNode(nodeId: string, deleteComponents?: boolean): Promise<any>;
  renameNode(nodeId: string, newName: string): Promise<any>;
  setTextContent(nodeId: string, characters: string, options?: TextOptions): Promise<any>;
  createChildNode(parentId: string, nodeType: string, properties?: any): Promise<any>;

  // Screenshot & instance
  captureScreenshot(nodeId: string, options?: any): Promise<any>;
  setInstanceProperties(nodeId: string, properties: any): Promise<any>;

  // Image fill
  setImageFill(nodeIds: string[], imageData: string, scaleMode?: string): Promise<any>;

  // Design lint
  /** `tokenRolesGiven`: the caller gave word lists of its own, which a plugin before revision 4 ignores. */
  lintDesign(nodeId?: string, rules?: string[], maxDepth?: number, maxFindings?: number, tokenRoles?: TokenRoles, tokenRolesGiven?: boolean): Promise<any>;

  // Component accessibility audit
  auditComponentAccessibility(nodeId?: string, targetSize?: number): Promise<any>;

  // FigJam operations
  createSticky(params: { text: string; color?: string; x?: number; y?: number }): Promise<any>;
  createStickies(params: { stickies: Array<{ text: string; color?: string; x?: number; y?: number }> }): Promise<any>;
  createConnector(params: { startNodeId: string; endNodeId: string; label?: string; startMagnet?: string; endMagnet?: string }): Promise<any>;
  createShapeWithText(params: { text?: string; shapeType?: string; x?: number; y?: number; width?: number; height?: number; fillColor?: string; strokeColor?: string; fontSize?: number; strokeDashPattern?: string }): Promise<any>;
  createSection(params: { name?: string; x?: number; y?: number; width?: number; height?: number; fillColor?: string }): Promise<any>;
  createTable(params: { rows: number; columns: number; data?: string[][]; x?: number; y?: number }): Promise<any>;
  createCodeBlock(params: { code: string; language?: string; x?: number; y?: number }): Promise<any>;
  getBoardContents(params: { nodeTypes?: string[]; maxNodes?: number }): Promise<any>;
  getConnections(): Promise<any>;

  // Text styles
  getTextStyles(): Promise<any>;

  // Annotation operations
  getAnnotations(nodeId: string, includeChildren?: boolean, depth?: number): Promise<any>;
  setAnnotations(nodeId: string, annotations: any[], mode?: 'replace' | 'append'): Promise<any>;
  getAnnotationCategories(): Promise<any>;

  // Deep component extraction (full visual tree with tokens, interactions, instance refs)
  deepGetComponent(nodeId: string, depth?: number): Promise<any>;

  // Component set analysis (variant state machine + cross-variant diff)
  analyzeComponentSet(nodeId: string): Promise<any>;

  // Cache management
  clearFrameCache(): void;
}
