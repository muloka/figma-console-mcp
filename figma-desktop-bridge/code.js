// Figma Desktop Bridge - MCP Plugin
// Bridges the Figma Plugin API to MCP clients via the plugin's UI iframe.
// Supports: Variables, Components, Styles, and more.
// Uses postMessage to communicate with ui.html (bypassing worker sandbox limitations),
// which then forwards messages to the MCP server over the WebSocket bridge.

// Plugin version — sent in FILE_INFO for server-side version compatibility checks.
// The server compares this against the version of the plugin files IT ships to
// detect stale cached plugins. Bumped by scripts/release.sh ONLY when plugin files
// change (see issue #62); server-only releases leave it alone, so it may lag
// package.json — that's intentional, not drift.
var PLUGIN_VERSION = '1.35.0'; // Last release in which plugin files changed.

// Fork plugin revision — also sent in FILE_INFO. PLUGIN_VERSION tracks the
// upstream plugin lineage and never changes for this fork's own plugin edits,
// so the server compares this too (only when the versions are equal) to spot
// a stale imported plugin. Bump it on every fork change to figma-desktop-bridge/;
// tests/plugin-revision-guard.test.ts fails until you do.
var FORK_PLUGIN_REVISION = 5;

console.log('🌉 [Desktop Bridge] Plugin loaded (v' + PLUGIN_VERSION + ')');

// Show minimal UI - compact status indicator
figma.showUI(__html__, { width: 240, height: 68, visible: true, themeColors: true });

// ============================================================================
// CONSOLE CAPTURE — Intercept console.* in the QuickJS sandbox and forward
// to ui.html via postMessage so the WebSocket bridge can relay them to the MCP
// server. This is the only console-capture path in local mode (no browser
// process is involved).
// ============================================================================
(function() {
  var levels = ['log', 'info', 'warn', 'error', 'debug'];
  var originals = {};
  for (var i = 0; i < levels.length; i++) {
    originals[levels[i]] = console[levels[i]];
  }

  function safeSerialize(val) {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
    try {
      // Attempt JSON round-trip for objects/arrays (catches circular refs)
      return JSON.parse(JSON.stringify(val));
    } catch (e) {
      return String(val);
    }
  }

  for (var i = 0; i < levels.length; i++) {
    (function(level) {
      console[level] = function() {
        // Call the original so output still appears in Figma DevTools
        originals[level].apply(console, arguments);

        // Serialize arguments safely
        var args = [];
        for (var j = 0; j < arguments.length; j++) {
          args.push(safeSerialize(arguments[j]));
        }

        // Build message text from all arguments
        var messageParts = [];
        for (var j = 0; j < arguments.length; j++) {
          messageParts.push(typeof arguments[j] === 'string' ? arguments[j] : String(arguments[j]));
        }

        figma.ui.postMessage({
          type: 'CONSOLE_CAPTURE',
          level: level,
          message: messageParts.join(' '),
          args: args,
          timestamp: Date.now()
        });
      };
    })(levels[i]);
  }
})();

// Detect editor type (figma | figjam | slides | dev)
var __editorType = figma.editorType || 'figma';
console.log('🌉 [Desktop Bridge] Editor type:', __editorType);

// Shared sticky color map — used by CREATE_STICKY and CREATE_STICKIES
var __stickyColors = {
  'YELLOW': { r: 1, g: 0.85, b: 0.4 },
  'BLUE': { r: 0.53, g: 0.78, b: 1 },
  'GREEN': { r: 0.55, g: 0.87, b: 0.53 },
  'PINK': { r: 1, g: 0.6, b: 0.78 },
  'ORANGE': { r: 1, g: 0.71, b: 0.42 },
  'PURPLE': { r: 0.78, g: 0.65, b: 1 },
  'RED': { r: 1, g: 0.55, b: 0.55 },
  'LIGHT_GRAY': { r: 0.9, g: 0.9, b: 0.9 },
  'GRAY': { r: 0.7, g: 0.7, b: 0.7 }
};

// Immediately fetch and send variables data to UI (skip in FigJam — no variables API)
(async () => {
  if (__editorType === 'figjam' || __editorType === 'slides') {
    console.log('🌉 [Desktop Bridge] ' + __editorType + ' mode — skipping variables fetch');
    figma.ui.postMessage({
      type: 'VARIABLES_DATA',
      data: { success: true, timestamp: Date.now(), fileKey: figma.fileKey || null, variables: [], variableCollections: [], editorType: __editorType }
    });
    return;
  }
  try {
    console.log('🌉 [Desktop Bridge] Fetching variables...');

    // Get all local variables and collections
    const variables = await figma.variables.getLocalVariablesAsync();
    const collections = await figma.variables.getLocalVariableCollectionsAsync();

    console.log(`🌉 [Desktop Bridge] Found ${variables.length} variables in ${collections.length} collections`);

    // Format the data
    const variablesData = {
      success: true,
      timestamp: Date.now(),
      fileKey: figma.fileKey || null,
      variables: variables.map(v => ({
        id: v.id,
        name: v.name,
        key: v.key,
        resolvedType: v.resolvedType,
        valuesByMode: v.valuesByMode,
        variableCollectionId: v.variableCollectionId,
        scopes: v.scopes,
        codeSyntax: v.codeSyntax || {},
        description: v.description,
        hiddenFromPublishing: v.hiddenFromPublishing
      })),
      variableCollections: collections.map(c => ({
        id: c.id,
        name: c.name,
        key: c.key,
        modes: c.modes,
        defaultModeId: c.defaultModeId,
        variableIds: c.variableIds
      }))
    };

    // Send to UI via postMessage
    figma.ui.postMessage({
      type: 'VARIABLES_DATA',
      data: variablesData
    });

    console.log('🌉 [Desktop Bridge] Variables data sent to UI successfully');
    console.log('🌉 [Desktop Bridge] UI iframe now has variables data accessible via window.__figmaVariablesData');

  } catch (error) {
    console.error('🌉 [Desktop Bridge] Error fetching variables:', error);
    figma.ui.postMessage({
      type: 'ERROR',
      error: error.message || String(error)
    });
  }
})();

// Helper function to serialize a variable for response
function serializeVariable(v) {
  return {
    id: v.id,
    name: v.name,
    key: v.key,
    resolvedType: v.resolvedType,
    valuesByMode: v.valuesByMode,
    variableCollectionId: v.variableCollectionId,
    scopes: v.scopes,
    codeSyntax: v.codeSyntax || {},
    description: v.description,
    hiddenFromPublishing: v.hiddenFromPublishing
  };
}

// Helper function to serialize a collection for response
function serializeCollection(c) {
  return {
    id: c.id,
    name: c.name,
    key: c.key,
    modes: c.modes,
    defaultModeId: c.defaultModeId,
    variableIds: c.variableIds
  };
}

// Helper to extract a component's SLOT contract (Figma slots, GA June 2026).
// A slot is part of a component's public API: a named region that accepts freeform
// content, with preferred components and settings such as a minimum and a maximum.
// Figma doesn't enforce those, and says which ones the content breaks only on an
// instance's slot, so that's in GET_SLOTS and not here. Only a set and a component
// that isn't a variant have componentPropertyDefinitions: reading them on a variant
// throws.
function extractSlots(node) {
  function canReadDefs(n) {
    if (n.type === 'COMPONENT_SET') return true;
    if (n.type === 'COMPONENT') return !(n.parent && n.parent.type === 'COMPONENT_SET');
    return false;
  }
  if (!canReadDefs(node)) return [];
  var defs;
  try { defs = node.componentPropertyDefinitions; } catch (e) { return []; }
  var keys = Object.keys(defs || {}).filter(function(key) { return defs[key] && defs[key].type === 'SLOT'; });
  if (keys.length === 0) return [];
  // A set has one slot layer per variant on the same property only when its
  // variants share that property. Otherwise each variant's slot has its own.
  var layers = ownSlotsIn(node).map(function(slot) { return { name: slot.name, key: slotKeyOf(slot) }; });
  return keys.map(function(key) {
    var linked = layers.filter(function(layer) { return layer.key === key; });
    return {
      name: linked.length ? linked[0].name : propertyNameOf(key),
      propertyName: key,
      description: defs[key].description || null,
      preferredValues: (defs[key].preferredValues || []).slice(),
      slotSettings: defs[key].slotSettings || null,
      slotLayerCount: linked.length
    };
  });
}

// Helper to convert hex color to Figma RGB (0-1 range)
function hexToFigmaRGB(hex) {
  // Remove # if present
  hex = hex.replace(/^#/, '');

  // Validate hex characters BEFORE parsing (prevents NaN values)
  if (!/^[0-9A-Fa-f]+$/.test(hex)) {
    throw new Error('Invalid hex color: "' + hex + '" contains non-hex characters. Use only 0-9 and A-F.');
  }

  // Parse hex values
  var r, g, b, a = 1;

  if (hex.length === 3) {
    // #RGB format
    r = parseInt(hex[0] + hex[0], 16) / 255;
    g = parseInt(hex[1] + hex[1], 16) / 255;
    b = parseInt(hex[2] + hex[2], 16) / 255;
  } else if (hex.length === 4) {
    // #RGBA format (CSS4 shorthand)
    r = parseInt(hex[0] + hex[0], 16) / 255;
    g = parseInt(hex[1] + hex[1], 16) / 255;
    b = parseInt(hex[2] + hex[2], 16) / 255;
    a = parseInt(hex[3] + hex[3], 16) / 255;
  } else if (hex.length === 6) {
    // #RRGGBB format
    r = parseInt(hex.substring(0, 2), 16) / 255;
    g = parseInt(hex.substring(2, 4), 16) / 255;
    b = parseInt(hex.substring(4, 6), 16) / 255;
  } else if (hex.length === 8) {
    // #RRGGBBAA format
    r = parseInt(hex.substring(0, 2), 16) / 255;
    g = parseInt(hex.substring(2, 4), 16) / 255;
    b = parseInt(hex.substring(4, 6), 16) / 255;
    a = parseInt(hex.substring(6, 8), 16) / 255;
  } else {
    throw new Error('Invalid hex color format: "' + hex + '". Expected 3, 4, 6, or 8 hex characters (e.g., #RGB, #RGBA, #RRGGBB, #RRGGBBAA).');
  }

  return { r: r, g: g, b: b, a: a };
}

// text-format:begin
// Fonts, sizes and text styles for setting text (#81). Everything that can be
// refused is found out before the first write.

/** The parts of a text that look the same throughout, in order. An empty text has one, and Figma's own list has none. */
function textParts(node) {
  if (node.characters === '') {
    return [{ start: 0, end: 0, fontName: node.fontName, fontSize: node.fontSize, textStyleId: node.textStyleId }];
  }
  return node.getStyledTextSegments(['fontName', 'fontSize', 'textStyleId']);
}

/** What the parts of a text can differ in, apart from its styles. New text takes these from its first character. */
var PART_LOOK = ['fontName', 'fontSize', 'fills', 'textDecoration', 'textCase', 'letterSpacing', 'lineHeight', 'hyperlink', 'listOptions', 'indentation'];

/** What setting text can change or go by, to see whether an edit came in while the fonts loaded. */
function textState(node) {
  return JSON.stringify([node.characters, textParts(node), node.getStyledTextSegments(PART_LOOK), node.boundVariables]);
}

var TEXT_CHANGED = 'The text changed while this was getting ready, so nothing was changed. Try again.';

/** True for the same family and style. A variable font's axis values don't count: a caller can't ask for them. */
function sameFont(a, b) {
  return a.family === b.family && a.style === b.style;
}

/** Figma keeps a size as a 32-bit number, so 13.3 reads back as 13.300000190734863. */
function sameSize(a, b) {
  return Math.fround(a) === Math.fround(b);
}

function looseFontName(name) {
  return name.toLowerCase().replace(/[\s_-]/g, '');
}

/**
 * Loads `family` in `style` and returns its name as Figma has it. "Semibold"
 * finds "Semi Bold". `asked` says which of the two the caller gave: the other is
 * the text's own. A style the family lacks is refused, unless the caller asked
 * only for the family: then Regular does, and `fallbacks` gets
 * `{ text }`, the warning. `listFonts` gives the fonts this computer has.
 */
async function loadNamedFont(family, style, asked, fallbacks, listFonts) {
  try {
    await figma.loadFontAsync({ family: family, style: style });
    return { family: family, style: style };
  } catch (e) { /* not a name Figma has: look for it below */ }

  var all = await listFonts();
  var wanted = all.find(function(font) { return font.family === family; }) ||
    all.find(function(font) { return looseFontName(font.family) === looseFontName(family); });
  if (!wanted) {
    throw new Error('No font family is called "' + family + '" here, so nothing was changed.' +
      (asked.family ? '' : ' The text uses it, so give a fontFamily too.'));
  }
  var fonts = all.filter(function(font) { return font.family === wanted.family; });
  var styles = ' Its styles: ' + fonts.map(function(font) { return font.style; }).join(', ') + '.';
  var found = fonts.find(function(font) { return font.style === style; }) ||
    fonts.find(function(font) { return looseFontName(font.style) === looseFontName(style); });
  if (!found && !asked.style) {
    found = fonts.find(function(font) { return font.style === 'Regular'; });
    if (found) fallbacks.push({ text: '"' + wanted.family + '" has no style "' + style + '", so its Regular was used.' + styles });
  }
  if (!found) throw new Error('"' + wanted.family + '" has no style "' + style + '", so nothing was changed.' + styles);
  await loadOwnFont(found);
  return { family: found.family, style: found.style };
}

async function loadOwnFont(font) {
  try {
    await figma.loadFontAsync(font);
  } catch (e) {
    throw new Error('"' + font.family + ' ' + font.style + '" can\'t be loaded, so nothing was changed: ' +
      (e && e.message ? e.message : String(e)) + '. figma_set_text can give it another font, with fontFamily and fontStyle.');
  }
}

/**
 * Loads the fonts a text will have, and returns a function from a part to its
 * font: the one asked for, or the part's own where `family` and `style` are
 * undefined. Each fallback also gets `from`, the font of the part it's for.
 */
async function loadTextFonts(node, family, style, fallbacks) {
  var now = [];
  textParts(node).forEach(function(part) {
    if (!now.some(function(font) { return sameFont(font, part.fontName); })) now.push(part.fontName);
  });
  var families = now.map(function(font) { return font.family; }).filter(function(name, i, all) { return all.indexOf(name) === i; });
  if (style !== undefined && family === undefined && families.length > 1) {
    throw new Error('This text uses several font families (' + families.join(', ') + '), so fontStyle needs a fontFamily with it. Nothing was changed.');
  }
  var listed = null;
  var listFonts = async function() {
    if (!listed) listed = (await figma.listAvailableFontsAsync()).map(function(font) { return font.fontName; });
    return listed;
  };
  var next = [];
  for (var i = 0; i < now.length; i++) {
    if (family === undefined && style === undefined) {
      await loadOwnFont(now[i]);
      next.push(now[i]);
    } else {
      var known = fallbacks.length;
      next.push(await loadNamedFont(
        family === undefined ? now[i].family : family,
        style === undefined ? now[i].style : style,
        { family: family !== undefined, style: style !== undefined }, fallbacks, listFonts));
      if (fallbacks.length > known) fallbacks[known].from = now[i];
    }
  }
  return function(part) {
    return next[now.findIndex(function(font) { return sameFont(font, part.fontName); })];
  };
}

/**
 * Gives each part of a text its font or size, and leaves a part that has it:
 * writing the same value again still takes the text style off. Adds `name` to
 * `changed` with the first write, so that a later one that fails can say so.
 */
function formatParts(node, field, wanted, same, changed, name) {
  textParts(node).forEach(function(part) {
    var value = wanted(part);
    if (same(part[field], value)) return;
    // An empty text has no range to set.
    if (part.end === 0) node[field] = value;
    else if (field === 'fontName') node.setRangeFontName(part.start, part.end, value);
    else node.setRangeFontSize(part.start, part.end, value);
    if (changed.indexOf(name) === -1) changed.push(name);
  });
}

/** Whether a text's parts look different. A size that's given goes for all of them. */
function hasParts(node, sizeGiven) {
  return node.getStyledTextSegments(PART_LOOK.filter(function(field) { return field !== 'fontSize' || !sizeGiven; })).length > 1;
}

/** How many characters of a text use a text style. */
function styledLength(parts, styleId) {
  return parts.reduce(function(sum, part) { return part.textStyleId === styleId ? sum + part.end - part.start : sum; }, 0);
}

/**
 * The text styles a text uses: `{ id, label, whole, length, text }`, with the
 * style's name in `label` when it can be read, and the whole text in `text`.
 */
async function textStylesOn(node) {
  var parts = textParts(node);
  var text = node.characters;
  var ids = parts.map(function(part) { return part.textStyleId; }).filter(function(id, i, all) { return id && all.indexOf(id) === i; });
  var styles = [];
  for (var i = 0; i < ids.length; i++) {
    var style = null;
    try { style = await figma.getStyleByIdAsync(ids[i]); } catch (e) { /* its ID will do */ }
    styles.push({
      id: ids[i],
      label: style ? '"' + style.name + '" (' + ids[i] + ')' : ids[i],
      whole: parts.every(function(part) { return part.textStyleId === ids[i]; }),
      length: styledLength(parts, ids[i]),
      text: text
    });
  }
  return styles;
}

/**
 * One sentence for each of `stylesBefore` that the text, or a part of it, no
 * longer uses. A part can have a style and a font of its own, such as one bold
 * word, so a write can take the style off some of its parts and not others.
 */
function lostStyles(node, stylesBefore) {
  var parts = textParts(node);
  var sentences = [];
  stylesBefore.forEach(function(style) {
    var using = parts.filter(function(part) { return part.textStyleId === style.id; });
    if (!using.length) {
      sentences.push(style.whole
        ? 'This layer no longer uses the text style ' + style.label + '.'
        : 'The text style ' + style.label + ' is gone from the part of this text that used it.');
      return;
    }
    // New text has other lengths, so there only a style on all of it can be seen to go from a part.
    var less = node.characters === style.text
      ? styledLength(parts, style.id) < style.length
      : style.whole && using.length < parts.length;
    if (less) sentences.push('The text style ' + style.label + ' is gone from part of this text.');
  });
  return sentences;
}

var TEXT_VARIABLES = { fontSize: 'size', fontFamily: 'font family', fontStyle: 'font style', fontWeight: 'font weight' };

/**
 * The variables that a text's font or size follows, on all or part of it:
 * `{ field, id, label }`, with the variable's name in `label` when it can be read.
 */
async function textVariablesOn(node) {
  var bound = node.boundVariables || {};
  var variables = [];
  Object.keys(TEXT_VARIABLES).forEach(function(field) {
    (bound[field] || []).forEach(function(alias) { variables.push({ field: field, id: alias.id, label: alias.id }); });
  });
  for (var i = 0; i < variables.length; i++) {
    try {
      var variable = await figma.variables.getVariableByIdAsync(variables[i].id);
      if (variable) variables[i].label = '"' + variable.name + '" (' + variable.id + ')';
    } catch (e) { /* its ID will do */ }
  }
  return variables;
}

/** One sentence for each of `variablesBefore` that no part of the text follows any more. */
function lostVariables(node, variablesBefore) {
  var bound = node.boundVariables || {};
  return variablesBefore.filter(function(variable) {
    return !(bound[variable.field] || []).some(function(alias) { return alias.id === variable.id; });
  }).map(function(variable) {
    return "This text's " + TEXT_VARIABLES[variable.field] + ' no longer follows the variable ' + variable.label + '.';
  });
}
// text-format:end

// Pre-load every font used by a node's text descendants in ONE pass. Mutating
// a text node in dynamic-page mode throws unless its font is loaded first;
// loading per-node in a loop is also what causes timeouts at scale.
async function loadFontsForNode(node) {
  if (!node) return;
  var textNodes = [];
  if (node.type === 'TEXT') {
    textNodes = [node];
  } else if (typeof node.findAllWithCriteria === 'function') {
    try { textNodes = node.findAllWithCriteria({ types: ['TEXT'] }); }
    catch (e) { textNodes = []; }
  } else if (typeof node.findAll === 'function') {
    textNodes = node.findAll(function(n) { return n.type === 'TEXT'; });
  }
  var seen = {};
  var fonts = [];
  for (var i = 0; i < textNodes.length; i++) {
    var tn = textNodes[i];
    var names = [];
    if (tn.fontName === figma.mixed) {
      try { names = tn.getRangeAllFontNames(0, tn.characters.length); }
      catch (e) { names = []; }
    } else if (tn.fontName) {
      names = [tn.fontName];
    }
    for (var j = 0; j < names.length; j++) {
      var key = names[j].family + '||' + names[j].style;
      if (!seen[key]) { seen[key] = true; fonts.push(names[j]); }
    }
  }
  for (var k = 0; k < fonts.length; k++) {
    try { await figma.loadFontAsync(fonts[k]); } catch (e) { /* skip unavailable */ }
  }
}

// Resolve a caller-supplied component property name against the instance's
// actual property keys. TEXT/BOOLEAN/INSTANCE_SWAP property names carry a
// #nodeId suffix (e.g. "title#2605:17"), so a bare "title" from the caller
// must be mapped to the suffixed key. Resolution tiers:
//   1. Exact match (covers VARIANT props and fully-suffixed names)
//   2. Base name before '#' matches exactly
//   3. Case-insensitive base-name match
// Returns the resolved key, or null if nothing matches.
function resolvePropertyName(currentProps, name) {
  if (!currentProps || !name) return null;
  if (currentProps[name] !== undefined) return name;
  var existingProp;
  for (existingProp in currentProps) {
    if (currentProps.hasOwnProperty(existingProp) && existingProp.split('#')[0] === name) {
      return existingProp;
    }
  }
  var lowerName = String(name).toLowerCase();
  for (existingProp in currentProps) {
    if (currentProps.hasOwnProperty(existingProp) && existingProp.split('#')[0].toLowerCase() === lowerName) {
      return existingProp;
    }
  }
  return null;
}

// ============================================================================
// Slot helpers — Figma Slots open beta (SlotNode API)
// ============================================================================

function serializeSlotsFromNode(rootNode) {
  return slotsIn(rootNode).map(function(slot) {
    var slotInfo = {
      id: slot.id,
      name: slot.name,
      type: 'SLOT',
      width: slot.width,
      height: slot.height,
      layoutMode: slot.layoutMode || 'NONE',
      propertyKey: null,
      children: []
    };

    try { slotInfo.propertyKey = slotKeyOf(slot); } catch (e) { /* ignore */ }

    var children = [];
    try { children = liveChildren(slot); } catch (e) { /* ignore */ }
    children.forEach(function(child) {
      try {
        slotInfo.children.push({ id: child.id, name: child.name, type: child.type });
      } catch (e) { /* a child that can't be read doesn't hide the others */ }
    });

    // A nested instance's slot isn't the node's own, and goes by that instance's ID
    var around = instanceAround(slot);
    if (around && !isOwnSlot(slot, rootNode)) {
      slotInfo.nestedInstanceId = around.id;
      try { slotInfo.nestedInstanceName = around.name; } catch (e) { /* left out */ }
    }

    addSlotLimits(slotInfo, slot);
    return slotInfo;
  });
}

// live-node:begin
// Whether a node has left the document. Figma keeps resolving the ID of a
// deleted local component, with removed false, remote false and no parent, and
// throws on most reads of a removed node, so each step reads removed first.
// The exceptions: a library component has no parent either, so remote means
// "present"; a document ends the walk; and a walk that throws (table cells)
// behaves as before rather than refusing a node that is there.
function isDeletedNode(node) {
  try {
    var n = node;
    while (n) {
      if (n.removed) return true;
      if (n.remote === true) return false;
      if (n.type === 'DOCUMENT') return false;
      n = parentOf(n);
    }
    return true;
  } catch (e) {
    return false;
  }
}

// A reset can leave a removed node in a slot's list of children, and reading its
// name throws (#63). A node that can't even say whether it's removed counts as
// there.
function isThere(node) {
  try { return !node.removed; } catch (e) { return true; }
}

// After some resets of a slot, until the plugin is closed, Figma gives removed nodes
// for the layers that are back on the canvas: in children, in a look-up and in the
// page's selection. A layer inside one of those throws when it's asked for its parent.
// Figma's search has the live ones, so they're kept here, each with the node it's in,
// by the ID it had when it was found and by its removed node's own. A kept node stays
// live, and its ID is worth keeping: the next edit in the slot gives all its layers
// new ones, and a caller still has the first.
var cameBack = new Map();

function layersIn(node) {
  return typeof node.findAllWithCriteria === 'function' ? node.findAllWithCriteria({ types: SLOT_CONTENT_TYPES }) : [];
}

// Keeps every layer in a node, and returns the node's children. A search gives a
// layer, then all that's in it, then the next one, which says what's in which.
function keepLayersIn(node) {
  var found = layersIn(node);
  function keep(parent, from, to) {
    var children = [];
    for (var i = from; i < to;) {
      var layer = found[i];
      var end = i + 1 + layersIn(layer).length;
      cameBack.set(layer.id, { layer: layer, parent: parent });
      children.push(layer);
      keep(layer, i + 1, end);
      i = end;
    }
    // The removed ones are in the same order. If the counts differ, which is which isn't known.
    var listed = parent.children || [];
    if (listed.length === children.length) {
      children.forEach(function(child, at) {
        if (!isThere(listed[at])) cameBack.set(listed[at].id, { layer: child, parent: parent });
      });
    }
    return children;
  }
  return keep(node, 0, found.length);
}

// The node a layer is in. Code that can meet a layer in a slot asks here.
function parentOf(node) {
  try {
    return node.parent;
  } catch (e) {
    var kept = cameBack.get(node.id);
    if (!kept) throw e;
    return kept.parent;
  }
}

// Whether it, or a node around it, can't say what it's in.
function isCutOff(node) {
  try {
    for (var n = node; n && n.type !== 'DOCUMENT';) n = n.parent;
    return false;
  } catch (e) {
    return true;
  }
}

// The ID says where to search: "I12:3;45:6" is a layer in instance 12:3, and so is
// "I12:3;45:6;7:8", in an instance nested there. When the look-up gives nothing,
// that's the answer.
async function lookUpNodeAsync(id) {
  var node = await figma.getNodeByIdAsync(id);
  var inInstance = node && /^I([^;]+);/.exec(id);
  if (!inInstance || !(isDeletedNode(node) || isCutOff(node))) return node;
  try {
    keepLayersIn(await figma.getNodeByIdAsync(inInstance[1]));
  } catch (e) { /* it may have been kept before */ }
  var kept = cameBack.get(id);
  return kept && !isDeletedNode(kept.layer) ? kept.layer : node;
}

// The live layer for a removed node in the selection, or null. When the slot was reset
// in Figma itself, none is kept yet, or one that went with that reset.
function liveSelected(node) {
  function live() {
    var kept = cameBack.get(node.id);
    return kept && isThere(kept.layer) ? kept.layer : null;
  }
  var inInstance = /^I([^;]+);/.exec(node.id);
  if (inInstance && !live()) {
    var around = figma.currentPage.findAllWithCriteria({ types: ['INSTANCE'] }).find(function(instance) { return instance.id === inInstance[1]; });
    if (around) keepLayersIn(around);
  }
  return live();
}

// A null node is never reported as deleted: a FigJam table cell's text resolves
// to null too, so each handler keeps its own message.
async function getLiveNodeAsync(id) {
  var node = await lookUpNodeAsync(id);
  if (!node) return { node: null, deleted: false };
  if (isDeletedNode(node)) return { node: null, deleted: true };
  return { node: node, deleted: false };
}

function deletedNodeError(id) {
  return new Error('Node ' + id + " isn't on a page: it was deleted, or it's inside a component that was deleted.");
}

// The page a node is on, itself included, or null.
function pageOf(node) {
  for (var n = node; n; n = n.parent) {
    if (n.type === 'PAGE') return n;
  }
  return null;
}
// live-node:end

// slot-nodes:begin
// What counts as a slot. A node object keeps the type it had when the plugin
// started: a frame bound to a slot property since then still reads FRAME, and
// a slot whose property was deleted still reads SLOT. Figma's own search is
// right in both cases, so it decides, never the type.

// The slots under root, at any depth. Throws when Figma's search does: an
// empty list would read as "no slots here".
function slotsIn(root) {
  if (!root || typeof root.findAllWithCriteria !== 'function') return [];
  var slots = root.findAllWithCriteria({ types: ['SLOT'] }).filter(isThere);
  if (slots.some(isCutOff)) keepLayersIn(root);
  return slots;
}

// The slot this layer is, as the search gives it, or null. In an instance that's
// another object than a look-up by ID gives, which can still be the plain frame it
// was, without resetSlot(). A slot is always inside a component or an instance, so
// a layer on a page or at the top of the document isn't one, and those aren't
// searched.
function asSlot(node) {
  var parent = parentOf(node);
  if (!parent || parent.type === 'PAGE' || parent.type === 'DOCUMENT') return null;
  var slots = slotsIn(parent);
  var found = slots.find(function(slot) { return slot.id === node.id; });
  if (found) return found;
  // An edit around a slot in an instance gives it another ID in a search. The look-up
  // still finds it by the one it was listed with, and then it's the slot on the same
  // property in the same instance.
  var key = slotKeyOf(node);
  if (!key) return null;
  var depth = instancesAround(node);
  var same = slots.filter(function(slot) { return slotKeyOf(slot) === key && instancesAround(slot) === depth; });
  return same.length === 1 ? same[0] : null;
}

function isSlotNode(node) {
  return asSlot(node) !== null;
}

function notASlotError(node) {
  return new Error(node.type === 'SLOT'
    ? "Node is not a SLOT any more: it lost its link to a slot property, so it's a plain frame."
    : 'Node is not a SLOT. Got: ' + node.type);
}

// The key of the slot property this layer is on, or null.
function slotKeyOf(node) {
  var references = node.componentPropertyReferences;
  return (references && references.slotContentId) || null;
}

// The nearest instance this layer is in, or null.
function instanceAround(node) {
  for (var n = parentOf(node); n; n = parentOf(n)) {
    if (n.type === 'INSTANCE') return n;
  }
  return null;
}

// How many instances it's in. Between a node and what's in it, this says whether another
// instance comes in between, whatever IDs the two have by now.
function instancesAround(node) {
  var count = 0;
  for (var around = instanceAround(node); around; around = instanceAround(around)) count++;
  return count;
}

// Whether a slot found in root belongs to root itself: one inside a nested instance
// belongs to that instance.
function isOwnSlot(slot, root) {
  return instancesAround(slot) === instancesAround(root) + (root.type === 'INSTANCE' ? 1 : 0);
}

function ownSlotsIn(root) {
  return slotsIn(root).filter(function(slot) { return isOwnSlot(slot, root); });
}

// What a slot can hold. A search refuses a type it doesn't know.
var SLOT_CONTENT_TYPES = ['SLICE', 'FRAME', 'GROUP', 'INSTANCE', 'BOOLEAN_OPERATION', 'VECTOR', 'RECTANGLE', 'LINE', 'ELLIPSE', 'POLYGON', 'STAR', 'TEXT', 'SLOT'];

// The layers that are in a node. Where children has a removed one, after a reset (see
// cameBack), the live one stands in for it. IDs can't match the two up, but the order
// is the same. If the counts differ, which one belongs where isn't known, and none is
// added.
function liveChildren(node) {
  var children = node.children || [];
  var live = children.filter(isThere);
  if (live.length === children.length) return live;
  var found = keepLayersIn(node);
  if (found.length !== children.length) return live;
  return children.map(function(child, i) { return isThere(child) ? child : found[i]; });
}

// Whether liveChildren gives all of them. Removing the ones it gives would leave the others.
function knowsAllChildren(node) {
  return liveChildren(node).length === (node.children || []).length;
}

// "Content" for "Content#12:34". A variant property's key is its name.
function propertyNameOf(key) {
  var end = key.lastIndexOf('#');
  return end === -1 ? key : key.slice(0, end);
}

// Adds to a reply which limits an instance's slot breaks, [] for none. Figma
// can't say for a layer that became a slot after the plugin was opened, and a
// main component's slot has none to report.
function addSlotLimits(reply, slot) {
  try {
    if (!instanceAround(slot)) return;
    var violations = slot.limitViolations;
    if (violations === undefined) reply.needsReopen = true;
    else reply.limitViolations = violations;
  } catch (e) { /* left out */ }
}

// The slots on one property, as a reply lists them: with its variant, when the
// property is a set's. Null for a property that isn't a slot property.
function slotsOnProperty(owner, key) {
  var definition = owner.componentPropertyDefinitions[key];
  if (!definition || definition.type !== 'SLOT') return null;
  return ownSlotsIn(owner).filter(function(slot) { return slotKeyOf(slot) === key; }).map(function(slot) {
    var entry = { id: slot.id, name: slot.name };
    if (owner.type === 'COMPONENT_SET') {
      var variant = slot;
      while (variant.parent.id !== owner.id) variant = variant.parent;
      entry.variantId = variant.id;
      entry.variantName = variant.name;
    }
    return entry;
  });
}

// The first layer that a component property drives, node included, or null. A
// slot is one too. Moving such a layer into a slot cuts its link. What's inside
// an instance is linked to that instance's own component, and keeps its links.
function linkedLayer(node) {
  var references = node.componentPropertyReferences || {};
  if (Object.keys(references).some(function(field) { return references[field]; })) return node;
  if (node.type === 'INSTANCE') return null;
  var children = liveChildren(node);
  for (var i = 0; i < children.length; i++) {
    var linked = linkedLayer(children[i]);
    if (linked) return linked;
  }
  return null;
}
// slot-nodes:end

// component-sets:begin
// Reads what a variant's name says. New code uses this; some older reads still
// split names themselves. Values are compared whole: "S" is in the text of "Size=Small, State=Hover" three times,
// and isn't one of its values.

function isVariant(node) {
  return node.type === 'COMPONENT' && !!node.parent && node.parent.type === 'COMPONENT_SET';
}

// The properties a variant's name gives, as a Map from property to value in the
// name's order. Null for a name Figma can't read: it splits on every "," and each
// part needs one "=", with a property that isn't there yet before it and a value
// after it.
function variantValues(name) {
  var values = new Map();
  var parts = name.split(',');
  for (var i = 0; i < parts.length; i++) {
    var sides = parts[i].split('=').map(function(side) { return side.trim(); });
    if (sides.length !== 2 || !sides[0] || !sides[1] || values.has(sides[0])) return null;
    values.set(sides[0], sides[1]);
  }
  return values;
}

// How many of a's values b has too.
function sharedValues(a, b) {
  var count = 0;
  a.forEach(function(value, property) { if (b.get(property) === value) count++; });
  return count;
}

// Whether they're the same combination, in whatever order.
function sameValues(a, b) {
  return a.size === b.size && sharedValues(a, b) === a.size;
}

// The first of these with the highest score, or null for none.
function bestOf(items, score) {
  var best = null;
  var highest = -Infinity;
  items.forEach(function(item) {
    var its = score(item);
    if (its > highest) { highest = its; best = item; }
  });
  return best;
}

// The variant that has every value asked for, or null. When several do, because only
// some of the properties were given, it's the one closest to the default variant.
function variantWith(set, wanted) {
  var standard = variantValues(set.defaultVariant.name) || new Map();
  var matches = set.children.filter(function(variant) {
    var values = variantValues(variant.name);
    return values !== null && Object.keys(wanted).every(function(property) {
      return values.get(property.trim()) === String(wanted[property]).trim();
    });
  });
  return bestOf(matches, function(variant) { return sharedValues(standard, variantValues(variant.name)); });
}

// The states a word can stand for, by how it starts: "Errors" is an error, and
// "Inactive" is disabled, not active.
var STATE_WORDS = {
  error: /^(error|invalid|danger)/,
  warning: /^(warning|alert)/,
  success: /^success/,
  disabled: /^(disabled|inactive)/,
  active: /^(active|pressed|selected)/,
  hover: /^hover/,
  focus: /^focus/,
  loading: /^(loading|spinner)/
};
var NEUTRAL_WORD = /^(default|rest|enabled|idle|normal|base)$/;

// The words in a property or a value, in lower case and without "is": "isErrorState"
// and "iserror state" have "error" and "state".
function wordsIn(text) {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)
    .map(function(word) { return word.replace(/^is/, ''); });
}

// What these words say: the states they show, and whether they say that this is the
// plain one. A "not" turns the word after it around, and off turns all of them. So "No
// error" and Error=False are plain, and "Not enabled" and Enabled=False are disabled.
function readWords(words, off) {
  var shown = [];
  var denied = [];
  words.forEach(function(word, i) {
    var isDenied = /^(no|not|non|without)$/.test(words[i - 1]) !== off;
    (isDenied ? denied : shown).push(word);
  });
  function statesIn(list) {
    return Object.keys(STATE_WORDS).filter(function(state) {
      return list.some(function(word) { return STATE_WORDS[state].test(word); });
    });
  }
  return {
    states: statesIn(shown).concat(denied.indexOf('enabled') !== -1 ? ['disabled'] : []),
    plain: statesIn(denied).length > 0 || shown.some(function(word) { return NEUTRAL_WORD.test(word); })
  };
}

// Whether a value only turns its property on or off, as in Error=True.
function isOnOrOff(value) {
  return /^(true|yes|on|false|no|off)$/i.test(value);
}

// The same for one property. For Error=True, the property is the state.
function readState(property, value) {
  return readWords(wordsIn(isOnOrOff(value) ? property : value), /^(false|no|off)$/i.test(value));
}

// For every property, or for those that counts(property, value) is true for.
function readStates(variant, counts) {
  return Array.from(variantValues(variant.name) || [])
    .filter(function(pair) { return !counts || counts(pair[0], pair[1]); })
    .map(function(pair) { return readState(pair[0], pair[1]); });
}

// The states a variant's values show, in STATE_WORDS' order.
function statesOf(variant, counts) {
  var read = readStates(variant, counts);
  return Object.keys(STATE_WORDS).filter(function(state) {
    return read.some(function(one) { return one.states.indexOf(state) !== -1; });
  });
}

// Whether a property gives the state by its name.
function isStateProperty(property) {
  return /^(state|status|interaction)$/i.test(property);
}

// Whether a value says that a control is disabled, and not that something in it is:
// "Icon=Disabled bell" shows a control's icon. So it has to be on a property for the
// state or be a single word, as in Kind=Disabled and Disabled=True.
function saysDisabled(property, value) {
  if (!isStateProperty(property) && wordsIn(value).filter(Boolean).length > 1) return false;
  return readState(property, value).states.indexOf('disabled') !== -1;
}

function isDisabledVariant(variant) {
  return Array.from(variantValues(variant.name) || []).some(function(pair) { return saysDisabled(pair[0], pair[1]); });
}

// Whether one of a variant's values says that it's the plain one, as in State=Rest
// or Error=False.
function saysNeutral(variant, counts) {
  return readStates(variant, counts).some(function(one) { return one.plain; });
}

// Gives a function that finds what to compare a variant with when it shows a state:
// the neutral variant that's closest to it, such as the one of the same size. When
// none says it's neutral, the default variant, unless that shows a state too. Then
// there's nothing to compare with, and it gives null.
function neutralFinder(set, counts) {
  var standard = set.defaultVariant;
  var neutral = set.children
    .filter(function(variant) { return statesOf(variant, counts).length === 0 && saysNeutral(variant, counts); })
    .map(function(variant) { return { variant: variant, values: variantValues(variant.name) }; });
  var otherwise = statesOf(standard, counts).length === 0 ? standard : null;
  return function(variant) {
    var values = variantValues(variant.name) || new Map();
    // On a tie, the default one: half a value more
    var closest = bestOf(neutral, function(other) {
      return sharedValues(values, other.values) + (other.variant.id === standard.id ? 0.5 : 0);
    });
    return closest ? closest.variant : otherwise;
  };
}

// The properties that give the state by their name: State, Status and Interaction. Of
// several, those with a resting value. Beside State=Default, Status=Error or
// Status=Success says what kind it is.
function stateProperties(set) {
  var values = set.children.map(function(variant) { return variantValues(variant.name) || new Map(); });
  var named = Array.from((variantValues(set.defaultVariant.name) || new Map()).keys()).filter(isStateProperty);
  var resting = named.filter(function(property) {
    return values.some(function(its) { return its.has(property) && readState(property, its.get(property)).plain; });
  });
  return resting.length > 0 ? resting : named;
}

// Like neutralFinder, for what a variant looks like at rest, whatever kind it is. In a set
// with a property for the state, only that one and true/false ones say whether a variant
// is at rest: "Type=Danger, State=Default" is. To compare colors, use neutralFinder: a
// variant in the color of danger has to differ from one that isn't.
function restingFinder(set) {
  var properties = stateProperties(set);
  var neutralFor = neutralFinder(set);
  if (properties.length === 0) return neutralFor;
  var restingFor = neutralFinder(set, function(property, value) {
    return properties.indexOf(property) !== -1 || isOnOrOff(value);
  });
  return function(variant) {
    var resting = restingFor(variant);
    // One that's at rest itself goes with the plain one, when the set has that too
    return resting && resting.id === variant.id ? neutralFor(variant) || variant : resting;
  };
}

// What to compare a variant that shows focus with: the one that's the same in all but
// that, such as "State=Default, Error=True" for "State=Focus, Error=True". Of several,
// it's the one that has the most in common with the default variant. When there's none,
// it's the closest one at rest, or null.
function unfocused(set, variant) {
  var values = Array.from(variantValues(variant.name) || []);
  var standard = variantValues(set.defaultVariant.name) || new Map();
  var same = bestOf(set.children.filter(function(other) {
    var theirs = variantValues(other.name);
    if (!theirs || !values.every(function(pair) { return theirs.has(pair[0]); })) return false;
    var differ = values.filter(function(pair) { return theirs.get(pair[0]) !== pair[1]; });
    return differ.length > 0 && differ.every(function(pair) {
      var value = theirs.get(pair[0]);
      var read = readState(pair[0], value);
      return readState(pair[0], pair[1]).states.indexOf('focus') !== -1 && read.states.length === 0 && (read.plain || /^none$/i.test(value));
    });
  }), function(other) { return sharedValues(standard, variantValues(other.name)); });
  if (same) return same;
  var resting = restingFinder(set)(variant);
  return resting && resting.id !== variant.id ? resting : null;
}

// The name for a copy of variant in set, from the one that was asked for, in the
// original's order of properties. Throws when that isn't a new variant of the set.
function newVariantName(variant, set, asked) {
  var properties;
  try {
    var definitions = set.componentPropertyDefinitions;
    properties = Object.keys(definitions).filter(function(key) { return definitions[key].type === 'VARIANT'; });
  } catch (e) {
    throw new Error('Figma finds errors in "' + set.name + '" (' + (e && e.message ? e.message : String(e)) + '), so nothing was copied.');
  }
  var own = Array.from((variantValues(variant.name) || new Map()).keys());
  properties = own.filter(function(property) { return properties.indexOf(property) !== -1; })
    .concat(properties.filter(function(property) { return own.indexOf(property) === -1; }));
  var values = variantValues(asked);
  if (!values || values.size !== properties.length || !properties.every(function(property) { return values.has(property); })) {
    throw new Error('variantName "' + asked + '" has to give each property of "' + set.name + '" one value, as in "' +
      properties.map(function(property) { return property + '=…'; }).join(', ') + '", so nothing was copied.');
  }
  var taken = set.children.find(function(other) {
    var theirs = variantValues(other.name);
    return theirs !== null && sameValues(theirs, values);
  });
  if (taken) throw new Error('"' + set.name + '" already has the variant "' + taken.name + '" (' + taken.id + '), so nothing was copied.');
  return properties.map(function(property) { return property + '=' + values.get(property); }).join(', ');
}

// The visible strokes and shadows on a variant and on its layers, the variant's own
// first and then level by level. One that's less than 10% opaque, together with the
// layers around it, isn't visible. A focus ring is often a layer of its own. key says
// where one is and what it looks like, so that it can be looked for on another variant.
function focusMarks(variant) {
  var marks = [];
  var queue = [{ layer: variant, path: '', opacity: 1 }];
  for (var i = 0; i < queue.length; i++) {
    var layer = queue[i].layer;
    var path = queue[i].path;
    var opacity = queue[i].opacity * (layer.opacity === undefined ? 1 : layer.opacity);
    if (layer.visible === false || opacity < 0.1) continue;
    try {
      var strokes = layer.strokes || [];
      var weight = typeof layer.strokeWeight === 'number' ? layer.strokeWeight : 1;
      // The one on top first
      for (var si = strokes.length - 1; si >= 0 && weight > 0; si--) {
        var paint = strokes[si];
        var color = paint.color || {};
        var alpha = opacity * (paint.opacity === undefined ? 1 : paint.opacity) * (color.a === undefined ? 1 : color.a);
        if (paint.visible === false || alpha < 0.1) continue;
        var rgb = [color.r, color.g, color.b].map(function(x) { return Math.round((x || 0) * 255); }).join(',');
        marks.push({ kind: 'stroke', layer: layer, color: paint.type === 'SOLID' ? color : null, key: path + '|stroke|' + weight + '|' + rgb });
      }
    } catch (e) { /* mixed */ }
    try {
      (layer.effects || []).forEach(function(effect) {
        if (effect.visible === false || (effect.color && opacity * effect.color.a < 0.1) || (effect.type !== 'DROP_SHADOW' && effect.type !== 'INNER_SHADOW')) return;
        marks.push({ kind: effect.type.toLowerCase().replace('_', ' '), layer: layer, color: null, key: path + '|effect|' + effect.type + '|' + (effect.spread || 0) });
      });
    } catch (e) { /* skip */ }
    liveChildren(layer).forEach(function(child) { queue.push({ layer: child, path: path + '/' + child.name, opacity: opacity }); });
  }
  return marks;
}

// Links the layers in to, a copy of from, to the component properties that the
// original's are linked to. Layers are matched by their place, since names can
// repeat. A slot's own link makes the copy's frame a slot again. Figma refuses links
// on what's inside a slot, and what's inside an instance is linked to that
// instance's own component, so neither is gone into.
function copyPropertyLinks(from, to, slotIds) {
  var originals = from.children || [];
  var copies = to.children || [];
  if (originals.length !== copies.length) {
    throw new Error('"' + from.name + '" has ' + originals.length + ' layers, and its copy ' + copies.length);
  }
  originals.forEach(function(original, i) {
    var references = original.componentPropertyReferences || {};
    if (Object.keys(references).some(function(field) { return references[field]; })) {
      copies[i].componentPropertyReferences = references;
    }
    if (original.type !== 'INSTANCE' && slotIds.indexOf(original.id) === -1) copyPropertyLinks(original, copies[i], slotIds);
  });
}
// component-sets:end

// resolve-slot-node:begin
async function resolveSlotNode(params) {
  if (params.slotId) {
    var slotLookup = await getLiveNodeAsync(params.slotId);
    if (slotLookup.deleted) throw deletedNodeError(params.slotId);
    var slotById = slotLookup.node;
    if (!slotById) {
      throw new Error('Slot node not found: ' + params.slotId);
    }
    var foundSlot = asSlot(slotById);
    if (!foundSlot) throw notASlotError(slotById);
    return foundSlot;
  }

  if (params.instanceId && params.slotName) {
    var instanceLookup = await getLiveNodeAsync(params.instanceId);
    if (instanceLookup.deleted) throw deletedNodeError(params.instanceId);
    var instance = instanceLookup.node;
    if (!instance) {
      throw new Error('Instance node not found: ' + params.instanceId);
    }
    if (instance.type !== 'INSTANCE') {
      throw new Error('Node must be an INSTANCE when using instanceId + slotName. Got: ' + instance.type);
    }
    if (typeof instance.findAllWithCriteria !== 'function') {
      throw new Error('Instance does not support slot lookup');
    }
    var hasName = function(slot) { return slot.name === params.slotName; };
    var idsOf = function(slots) { return slots.map(function(slot) { return slot.id; }).join(', '); };
    // A name means one of the instance's own slots. A nested instance's slot can
    // have the same name, and clearing that one instead would empty the wrong layer.
    var ownSlots = ownSlotsIn(instance);
    var matches = ownSlots.filter(hasName);
    if (matches.length === 0) {
      var available = ownSlots.map(function(slot) { return slot.name; });
      var nested = slotsIn(instance).filter(hasName);
      throw new Error('Slot "' + params.slotName + '" not found on instance. Available slots: ' + (available.length ? available.join(', ') : '(none)') +
        (nested.length ? '. An instance inside it has a slot with that name: ' + idsOf(nested) + '. Give its ID as slotId to use it.' : ''));
    }
    if (matches.length > 1) {
      throw new Error(matches.length + ' slots on this instance are named "' + params.slotName + '": ' + idsOf(matches) + '. Give the one you mean as slotId.');
    }
    return matches[0];
  }

  throw new Error('Provide slotId OR (instanceId + slotName)');
}
// resolve-slot-node:end

// token-roles:begin
// The server owns the word lists and sends them with each lint call; the
// plugin owns only the matching. A word that misfires is then fixed in a
// server-only release, with no plugin update.

// A name as segments (split on "/" and "."), each an array of lowercase words
// (split on "-", "_", whitespace and camelCase boundaries).
function tokenNameSegments(name) {
  var segments = [];
  String(name).split(/[\/.]/).forEach(function(raw) {
    var segment = raw.trim();
    if (!segment) return;
    var words = segment
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[-_\s]+/)
      .map(function(w) { return w.toLowerCase(); })
      .filter(function(w) { return w.length > 0; });
    if (words.length) segments.push(words);
  });
  return segments;
}

// 'background', 'foreground' or null. roles is { background, foreground,
// neither }, lists of lowercase words.
function tokenRoleOf(name, roles) {
  if (typeof name !== 'string') return null;
  var segments = tokenNameSegments(name);
  var roleOfWord = function(w) {
    if (roles.background.indexOf(w) !== -1) return 'background';
    if (roles.foreground.indexOf(w) !== -1) return 'foreground';
    return null;
  };
  var i, j;
  // 1. A word that names neither role rules the name out.
  for (i = 0; i < segments.length; i++) {
    for (j = 0; j < segments[i].length; j++) {
      if (roles.neither.indexOf(segments[i][j]) !== -1) return null;
    }
  }
  // 2. Whole segments: the last one that counts decides.
  var whole = null;
  for (i = 0; i < segments.length; i++) {
    var seg = segments[i];
    if (seg.length === 1) {
      whole = roleOfWord(seg[0]) || whole;
    } else if (seg[0] === 'on') {
      whole = 'foreground';
    }
  }
  if (whole) return whole;
  // 3. Words inside segments: the last role word decides.
  var inside = null;
  for (i = 0; i < segments.length; i++) {
    for (j = 0; j < segments[i].length; j++) {
      inside = roleOfWord(segments[i][j]) || inside;
    }
  }
  // 4. Otherwise the name has no role.
  return inside;
}
// token-roles:end

// One function per command. Each takes the message and posts its own reply.
// The indentation is upstream's, so upstream's edits inside a command still apply.
  // message-handlers:begin

  // ============================================================================
  // EXECUTE_CODE - Arbitrary code execution (Power Tool)
  // ============================================================================
  async function handleExecuteCode(msg) {
    var timer;
    try {
      console.log('🌉 [Desktop Bridge] Executing code, length:', msg.code.length);

      // Use eval with async IIFE wrapper instead of AsyncFunction constructor
      // AsyncFunction is restricted in Figma's plugin sandbox, but eval works
      // See: https://developers.figma.com/docs/plugins/resource-links

      // Wrap user code in an async IIFE that returns a Promise
      // This allows async/await in user code while using eval
      var wrappedCode = "(async function() {\n" + msg.code + "\n})()";

      console.log('🌉 [Desktop Bridge] Wrapped code for eval');

      // Execute with timeout
      var timeoutMs = msg.timeout || 5000;
      var codePromise;
      var timeoutPromise = new Promise(function(_, reject) {
        timer = setTimeout(function() {
          // The script is still running. Its undo step closes with the reply
          // below, so what it does from now on needs a commit of its own when
          // it ends. The watch starts here because this only runs when the
          // time limit won, and nothing that fails later can skip it.
          if (commandWrites(msg)) codePromise.then(writeEnded, writeEnded);
          reject(new Error('Execution timed out after ' + timeoutMs + 'ms'));
        }, timeoutMs);
      });

      try {
        // eval returns the Promise from the async IIFE
        codePromise = evalScript(wrappedCode);
        // Whenever the script ends, which can be long after the time limit
        codePromise.then(resetSkipHidden, resetSkipHidden);
      } catch (syntaxError) {
        // Log the actual syntax error message
        var syntaxErrorMsg = syntaxError && syntaxError.message ? syntaxError.message : String(syntaxError);
        console.error('🌉 [Desktop Bridge] Syntax error in code:', syntaxErrorMsg);
        figma.ui.postMessage({
          type: 'EXECUTE_CODE_RESULT',
          requestId: msg.requestId,
          success: false,
          error: 'Syntax error: ' + syntaxErrorMsg,
          fileContext: {
            fileName: figma.root.name,
            fileKey: figma.fileKey || null
          }
        });
        return;
      }

      var result = await Promise.race([
        codePromise,
        timeoutPromise
      ]);

      console.log('🌉 [Desktop Bridge] Code executed successfully, result type:', typeof result);

      // Analyze result for potential silent failures
      var resultAnalysis = {
        type: typeof result,
        isNull: result === null,
        isUndefined: result === undefined,
        isEmpty: false,
        warning: null
      };

      // Check for empty results that might indicate a failed search/operation
      if (Array.isArray(result)) {
        resultAnalysis.isEmpty = result.length === 0;
        if (resultAnalysis.isEmpty) {
          resultAnalysis.warning = 'Code returned an empty array. If you were searching for nodes, none were found.';
        }
      } else if (result !== null && typeof result === 'object') {
        var keys = Object.keys(result);
        resultAnalysis.isEmpty = keys.length === 0;
        if (resultAnalysis.isEmpty) {
          resultAnalysis.warning = 'Code returned an empty object. The operation may not have found what it was looking for.';
        }
        // Check for common "found nothing" patterns
        if (result.length === 0 || result.count === 0 || result.foundCount === 0 || (result.nodes && result.nodes.length === 0)) {
          resultAnalysis.warning = 'Code returned a result indicating nothing was found (count/length is 0).';
        }
      } else if (result === null) {
        resultAnalysis.warning = 'Code returned null. The requested node or resource may not exist.';
      } else if (result === undefined) {
        resultAnalysis.warning = 'Code returned undefined. Make sure your code has a return statement.';
      }

      // Only here is a node still a node: it arrives as { id }, like an object that
      // the script built itself.
      try { resultAnalysis.figmaValues = figmaValuesIn(result); } catch (e) { /* the server guesses, as it did before */ }

      if (resultAnalysis.warning) {
        console.warn('🌉 [Desktop Bridge] ⚠️ Result warning:', resultAnalysis.warning);
      }

      figma.ui.postMessage({
        type: 'EXECUTE_CODE_RESULT',
        requestId: msg.requestId,
        success: true,
        result: result,
        resultAnalysis: resultAnalysis,
        // Include file context so users know which file this executed against
        fileContext: {
          fileName: figma.root.name,
          fileKey: figma.fileKey || null
        }
      });

    } catch (error) {
      // Extract error message explicitly - don't rely on console.error serialization
      var errorName = error && error.name ? error.name : 'Error';
      var errorMsg = error && error.message ? error.message : String(error);
      var errorStack = error && error.stack ? error.stack : '';

      // Log error details as strings so they survive intact through the WebSocket bridge into figma_get_console_logs
      console.error('🌉 [Desktop Bridge] Code execution error: [' + errorName + '] ' + errorMsg);
      if (errorStack) {
        console.error('🌉 [Desktop Bridge] Stack:', errorStack);
      }

      figma.ui.postMessage({
        type: 'EXECUTE_CODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorName + ': ' + errorMsg,
        fileContext: {
          fileName: figma.root.name,
          fileKey: figma.fileKey || null
        }
      });
    } finally {
      // A script that ended in time leaves no timer behind
      if (timer !== undefined) clearTimeout(timer);
      // Also here, for a script that has run past its time limit or never ends
      resetSkipHidden();
    }
  }

  // Where a result holds a node, page, style, variable or collection. Each has only its
  // id as a property of its own, and all else behind that, so `getPluginData` is in it
  // and not among its keys. Looks at no more than 5,000 values. A getter isn't called: it's the
  // script's code, and it runs once more when the result is sent.
  function figmaValuesIn(result) {
    var found = { count: 0, paths: [], truncated: false };
    var left = 5000;
    var stack = [{ value: result, path: 'result' }];
    while (stack.length > 0) {
      var here = stack.pop();
      if (typeof here.value !== 'object' || here.value === null || ArrayBuffer.isView(here.value)) continue;
      var keys = Object.keys(here.value);
      if (keys.length === 1 && keys[0] === 'id' && 'getPluginData' in here.value) {
        found.count++;
        if (found.paths.length < 5) found.paths.push(here.path);
        continue;
      }
      if (keys.length > left) { found.truncated = true; keys.length = left; }
      left -= keys.length;
      for (var i = keys.length - 1; i >= 0; i--) {
        var property = Object.getOwnPropertyDescriptor(here.value, keys[i]);
        stack.push({ value: property.value, path: here.path + (Array.isArray(here.value) ? '[' + keys[i] + ']' : '.' + keys[i]) });
      }
    }
    return found;
  }

  // A direct eval sees the variables around it. In here there are none, so a
  // script that forgets to declare `timer` or `msg` gets an error instead of
  // the command's variable. In Figma it doesn't see the names at the top of this
  // file either, only Figma's own globals (live check 3 for 0.6.12), so a script
  // can't call lookUpNodeAsync. The ones that undo steps and resetSkipHidden
  // depend on are `const` all the same, so a script could never replace them.
  const evalScript = function () {
    return eval(arguments[0]);
  };

  // ============================================================================
  // UPDATE_VARIABLE - Update a variable's value in a specific mode
  // ============================================================================
  async function handleUpdateVariable(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Updating variable:', msg.variableId);

      if (msg.scopes !== undefined && !Array.isArray(msg.scopes)) {
        throw new Error('scopes must be an array of scope names');
      }
      var hasValue = msg.modeId !== undefined;
      if (hasValue !== (msg.value !== undefined)) {
        throw new Error('modeId and value must be given together');
      }
      if (!hasValue && msg.scopes === undefined) {
        throw new Error('Nothing to update: give modeId and value, scopes, or both');
      }

      var variable = await figma.variables.getVariableByIdAsync(msg.variableId);
      if (!variable) {
        throw new Error('Variable not found: ' + msg.variableId);
      }

      // Scopes go first; a failed value write puts the old ones back.
      var oldScopes = null;
      if (msg.scopes !== undefined) {
        oldScopes = variable.scopes.slice();
        variable.scopes = msg.scopes;
      }

      if (hasValue) {
        try {
          // Convert value based on variable type
          var value = msg.value;

          // A string starting with "VariableID:" is an alias, unless the caller set
          // literalStrings and the variable is a STRING (then it is plain text).
          if (typeof value === 'string' && value.startsWith('VariableID:') &&
              !(msg.literalStrings === true && variable.resolvedType === 'STRING')) {
            // Convert to VARIABLE_ALIAS format
            value = {
              type: 'VARIABLE_ALIAS',
              id: value
            };
            console.log('🌉 [Desktop Bridge] Converting to variable alias:', value.id);
          } else if (variable.resolvedType === 'COLOR' && typeof value === 'string') {
            // Convert hex string to Figma color
            value = hexToFigmaRGB(value);
          }

          // Set the value for the specified mode
          variable.setValueForMode(msg.modeId, value);
        } catch (writeError) {
          if (oldScopes !== null) {
            try { variable.scopes = oldScopes; } catch (restoreError) {}
          }
          throw writeError;
        }
      }

      console.log('🌉 [Desktop Bridge] Variable updated successfully');

      figma.ui.postMessage({
        type: 'UPDATE_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: true,
        variable: serializeVariable(variable)
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Update variable error:', error);
      figma.ui.postMessage({
        type: 'UPDATE_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // CREATE_VARIABLE - Create a new variable in a collection
  // ============================================================================
  async function handleCreateVariable(msg) {
    // Declared before the try so the catch can remove a variable that was
    // created before a later step (values, hex parsing, scopes) threw.
    var variable = null;
    try {
      console.log('🌉 [Desktop Bridge] Creating variable:', msg.name);

      // Get the collection
      var collection = await figma.variables.getVariableCollectionByIdAsync(msg.collectionId);
      if (!collection) {
        throw new Error('Collection not found: ' + msg.collectionId);
      }

      // Create the variable
      variable = figma.variables.createVariable(msg.name, collection, msg.resolvedType);

      // Set initial values if provided
      if (msg.valuesByMode) {
        for (var modeId in msg.valuesByMode) {
          var value = msg.valuesByMode[modeId];
          // Convert hex colors
          if (msg.resolvedType === 'COLOR' && typeof value === 'string') {
            value = hexToFigmaRGB(value);
          }
          variable.setValueForMode(modeId, value);
        }
      }

      // Set description if provided
      if (msg.description) {
        variable.description = msg.description;
      }

      // Set scopes if provided
      if (msg.scopes) {
        variable.scopes = msg.scopes;
      }

      console.log('🌉 [Desktop Bridge] Variable created:', variable.id);

      figma.ui.postMessage({
        type: 'CREATE_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: true,
        variable: serializeVariable(variable)
      });

    } catch (error) {
      // A later step failed after the variable was created: remove it so a
      // retry cannot collide with a half-made variable. The remove has its
      // own try so a failing rollback never masks the original error.
      var cvNote = '';
      if (variable) {
        try { variable.remove(); cvNote = ' (partially-created variable rolled back)'; }
        catch (removeErr) {
          cvNote = ' (rollback failed: ' + (removeErr && removeErr.message ? removeErr.message : String(removeErr)) + ')';
        }
      }
      console.error('🌉 [Desktop Bridge] Create variable error:', error);
      figma.ui.postMessage({
        type: 'CREATE_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: (error.message || String(error)) + cvNote
      });
    }
  }

  // ============================================================================
  // CREATE_VARIABLE_COLLECTION - Create a new variable collection
  // ============================================================================
  async function handleCreateVariableCollection(msg) {
    var newCollection = null;
    try {
      console.log('🌉 [Desktop Bridge] Creating collection:', msg.name);

      newCollection = figma.variables.createVariableCollection(msg.name);

      // Rename the default mode if a name is provided
      if (msg.initialModeName && newCollection.modes.length > 0) {
        newCollection.renameMode(newCollection.modes[0].modeId, msg.initialModeName);
      }

      // Add additional modes if provided
      if (msg.additionalModes && msg.additionalModes.length > 0) {
        for (var i = 0; i < msg.additionalModes.length; i++) {
          newCollection.addMode(msg.additionalModes[i]);
        }
      }

      console.log('🌉 [Desktop Bridge] Collection created:', newCollection.id);

      figma.ui.postMessage({
        type: 'CREATE_VARIABLE_COLLECTION_RESULT',
        requestId: msg.requestId,
        success: true,
        collection: serializeCollection(newCollection)
      });

    } catch (error) {
      // Mode setup failed after the collection was created — remove the
      // orphan so a retry cannot create twins (mirrors the rollback in the
      // tokens-tools create phase).
      var ccRolledBack = false;
      if (newCollection) {
        try { newCollection.remove(); ccRolledBack = true; } catch (removeErr) {}
      }
      console.error('🌉 [Desktop Bridge] Create collection error:', error);
      figma.ui.postMessage({
        type: 'CREATE_VARIABLE_COLLECTION_RESULT',
        requestId: msg.requestId,
        success: false,
        error: (error.message || String(error)) + (ccRolledBack ? ' (partially-created collection rolled back)' : '')
      });
    }
  }

  // ============================================================================
  // DELETE_VARIABLE - Delete a variable
  // ============================================================================
  async function handleDeleteVariable(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Deleting variable:', msg.variableId);

      var variable = await figma.variables.getVariableByIdAsync(msg.variableId);
      if (!variable) {
        throw new Error('Variable not found: ' + msg.variableId);
      }

      var deletedInfo = {
        id: variable.id,
        name: variable.name
      };

      variable.remove();

      console.log('🌉 [Desktop Bridge] Variable deleted');

      figma.ui.postMessage({
        type: 'DELETE_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: true,
        deleted: deletedInfo
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Delete variable error:', error);
      figma.ui.postMessage({
        type: 'DELETE_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // DELETE_VARIABLE_COLLECTION - Delete a variable collection
  // ============================================================================
  async function handleDeleteVariableCollection(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Deleting collection:', msg.collectionId);

      var collection = await figma.variables.getVariableCollectionByIdAsync(msg.collectionId);
      if (!collection) {
        throw new Error('Collection not found: ' + msg.collectionId);
      }

      var deletedInfo = {
        id: collection.id,
        name: collection.name,
        variableCount: collection.variableIds.length
      };

      collection.remove();

      console.log('🌉 [Desktop Bridge] Collection deleted');

      figma.ui.postMessage({
        type: 'DELETE_VARIABLE_COLLECTION_RESULT',
        requestId: msg.requestId,
        success: true,
        deleted: deletedInfo
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Delete collection error:', error);
      figma.ui.postMessage({
        type: 'DELETE_VARIABLE_COLLECTION_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // RENAME_VARIABLE - Rename a variable
  // ============================================================================
  async function handleRenameVariable(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Renaming variable:', msg.variableId, 'to', msg.newName);

      var variable = await figma.variables.getVariableByIdAsync(msg.variableId);
      if (!variable) {
        throw new Error('Variable not found: ' + msg.variableId);
      }

      var oldName = variable.name;
      variable.name = msg.newName;

      console.log('🌉 [Desktop Bridge] Variable renamed from "' + oldName + '" to "' + msg.newName + '"');

      var serializedVar = serializeVariable(variable);
      serializedVar.oldName = oldName;
      figma.ui.postMessage({
        type: 'RENAME_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: true,
        variable: serializedVar,
        oldName: oldName
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Rename variable error:', error);
      figma.ui.postMessage({
        type: 'RENAME_VARIABLE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // SET_VARIABLE_DESCRIPTION - Set description on a variable
  // ============================================================================
  async function handleSetVariableDescription(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting description on variable:', msg.variableId);

      var variable = await figma.variables.getVariableByIdAsync(msg.variableId);
      if (!variable) {
        throw new Error('Variable not found: ' + msg.variableId);
      }

      variable.description = msg.description || '';

      console.log('🌉 [Desktop Bridge] Variable description set successfully');

      figma.ui.postMessage({
        type: 'SET_VARIABLE_DESCRIPTION_RESULT',
        requestId: msg.requestId,
        success: true,
        variable: serializeVariable(variable)
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set variable description error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_VARIABLE_DESCRIPTION_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // ADD_MODE - Add a mode to a variable collection
  // ============================================================================
  async function handleAddMode(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Adding mode to collection:', msg.collectionId);

      var collection = await figma.variables.getVariableCollectionByIdAsync(msg.collectionId);
      if (!collection) {
        throw new Error('Collection not found: ' + msg.collectionId);
      }

      // Add the mode (returns the new mode ID)
      var newModeId = collection.addMode(msg.modeName);

      console.log('🌉 [Desktop Bridge] Mode "' + msg.modeName + '" added with ID:', newModeId);

      figma.ui.postMessage({
        type: 'ADD_MODE_RESULT',
        requestId: msg.requestId,
        success: true,
        collection: serializeCollection(collection),
        newMode: {
          modeId: newModeId,
          name: msg.modeName
        }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Add mode error:', error);
      figma.ui.postMessage({
        type: 'ADD_MODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // RENAME_MODE - Rename a mode in a variable collection
  // ============================================================================
  async function handleRenameMode(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Renaming mode:', msg.modeId, 'in collection:', msg.collectionId);

      var collection = await figma.variables.getVariableCollectionByIdAsync(msg.collectionId);
      if (!collection) {
        throw new Error('Collection not found: ' + msg.collectionId);
      }

      // Find the current mode name
      var currentMode = collection.modes.find(function(m) { return m.modeId === msg.modeId; });
      if (!currentMode) {
        throw new Error('Mode not found: ' + msg.modeId);
      }

      var oldName = currentMode.name;
      collection.renameMode(msg.modeId, msg.newName);

      console.log('🌉 [Desktop Bridge] Mode renamed from "' + oldName + '" to "' + msg.newName + '"');

      var serializedCol = serializeCollection(collection);
      serializedCol.oldName = oldName;
      figma.ui.postMessage({
        type: 'RENAME_MODE_RESULT',
        requestId: msg.requestId,
        success: true,
        collection: serializedCol,
        oldName: oldName
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Rename mode error:', error);
      figma.ui.postMessage({
        type: 'RENAME_MODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // REFRESH_VARIABLES - Re-fetch and send all variables data
  // ============================================================================
  async function handleRefreshVariables(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Refreshing variables data...');

      var variables = await figma.variables.getLocalVariablesAsync();
      var collections = await figma.variables.getLocalVariableCollectionsAsync();

      var variablesData = {
        success: true,
        timestamp: Date.now(),
        fileKey: figma.fileKey || null,
        variables: variables.map(serializeVariable),
        variableCollections: collections.map(serializeCollection)
      };

      // Update the UI's cached data
      figma.ui.postMessage({
        type: 'VARIABLES_DATA',
        data: variablesData
      });

      // Also send as a response to the request
      figma.ui.postMessage({
        type: 'REFRESH_VARIABLES_RESULT',
        requestId: msg.requestId,
        success: true,
        data: variablesData
      });

      console.log('🌉 [Desktop Bridge] Variables refreshed:', variables.length, 'variables in', collections.length, 'collections');

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Refresh variables error:', error);
      figma.ui.postMessage({
        type: 'REFRESH_VARIABLES_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // GET_COMPONENT - Existing read operation
  // ============================================================================
  async function handleGetComponent(msg) {
    try {
      console.log(`🌉 [Desktop Bridge] Fetching component: ${msg.nodeId}`);

      const node = await lookUpNodeAsync(msg.nodeId);

      if (!node) {
        throw new Error(`Node not found: ${msg.nodeId}`);
      }

      if (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET' && node.type !== 'INSTANCE') {
        throw new Error(`Node is not a component. Type: ${node.type}`);
      }

      // Detect if this is a variant (COMPONENT inside a COMPONENT_SET)
      // Note: Can't use optional chaining (?.) - Figma plugin sandbox doesn't support it
      const isVariant = node.type === 'COMPONENT' && node.parent && node.parent.type === 'COMPONENT_SET';

      // Null when Figma's search throws: this read has more to say than slots.
      let slotIds = null;
      try { slotIds = slotsIn(node).map((slot) => slot.id); } catch (e) { /* left out */ }

      // Extract component data including description fields and annotations
      const componentData = {
        success: true,
        timestamp: Date.now(),
        nodeId: msg.nodeId,
        component: {
          id: node.id,
          name: node.name,
          type: node.type,
          // Variants CAN have their own description
          description: node.description || null,
          descriptionMarkdown: node.descriptionMarkdown || null,
          visible: node.visible,
          locked: node.locked,
          // Dev Mode annotations
          annotations: node.annotations || [],
          // Flag to indicate if this is a variant
          isVariant: isVariant,
          // For component sets and non-variant components only (variants cannot access this)
          componentPropertyDefinitions: (node.type === 'COMPONENT_SET' || (node.type === 'COMPONENT' && !isVariant))
            ? node.componentPropertyDefinitions
            : undefined,
          // Get children info (lightweight) — include SLOT nodes; skip unresolvable slot sublayers
          children: node.children ? liveChildren(node).reduce((acc, child) => {
            try {
              var isSlot = slotIds !== null && (slotIds.indexOf(child.id) !== -1 || (slotKeyOf(child) !== null && isSlotNode(child)));
              var childInfo = { id: child.id, name: child.name, type: isSlot ? 'SLOT' : (slotIds !== null && child.type === 'SLOT' ? 'FRAME' : child.type) };
              if (isSlot) {
                childInfo.isSlot = true;
                try {
                  var childKey = slotKeyOf(child);
                  if (childKey) childInfo.propertyKey = childKey;
                } catch (e) { /* ignore */ }
                try {
                  childInfo.childCount = liveChildren(child).length;
                } catch (e) { /* ignore */ }
              }
              acc.push(childInfo);
            } catch (e) { /* slot sublayer or table cell — skip */ }
            return acc;
          }, []) : undefined
        }
      };

      console.log(`🌉 [Desktop Bridge] Component data ready. Has description: ${!!componentData.component.description}, annotations: ${componentData.component.annotations.length}`);

      // Send to UI
      figma.ui.postMessage({
        type: 'COMPONENT_DATA',
        requestId: msg.requestId, // Echo back the request ID
        data: componentData
      });

    } catch (error) {
      console.error(`🌉 [Desktop Bridge] Error fetching component:`, error);
      figma.ui.postMessage({
        type: 'COMPONENT_ERROR',
        requestId: msg.requestId,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // ANALYZE_COMPONENT_SET - Variant state machine + cross-variant diff
  // For COMPONENT_SET nodes: maps variant states to CSS pseudo-classes,
  // computes visual diffs between default and other variants, and extracts
  // the component API surface (props, slots, conditional elements).
  // ============================================================================
  async function handleAnalyzeComponentSet(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Analyzing component set: ' + msg.nodeId);

      var node = await figma.getNodeByIdAsync(msg.nodeId);
      if (!node) throw new Error('Node not found: ' + msg.nodeId);
      if (node.type !== 'COMPONENT_SET') throw new Error('Node is not a COMPONENT_SET. Type: ' + node.type);

      // Variables' names, with the collection's before one that several have
      var varNames = new Map();
      try {
        var allVars = await figma.variables.getLocalVariablesAsync();
        var allColls = await figma.variables.getLocalVariableCollectionsAsync();
        var seen = new Set();
        var repeated = new Set();
        allVars.forEach(function(v) { (seen.has(v.name) ? repeated : seen).add(v.name); });
        allVars.forEach(function(v) {
          var collection = repeated.has(v.name) && allColls.find(function(c) { return c.id === v.variableCollectionId; });
          varNames.set(v.id, (collection ? collection.name + '/' : '') + v.name);
        });
      } catch(e) {}

      function hexOf(color, alpha) {
        return '#' + [color.r, color.g, color.b].concat(alpha < 1 ? alpha : []).map(function(part) {
          return Math.round(part * 255).toString(16).padStart(2, '0');
        }).join('');
      }

      // Adds the paints you see to a look: the variables' names as partToken, and the
      // rest as partHex. Texts can have several, as figma.mixed.
      function addPaints(look, part, paints) {
        var tokens = [];
        var others = [];
        if (typeof paints === 'symbol') others.push('mixed');
        else (paints || []).forEach(function(paint) {
          if (paint.visible === false) return;
          var variable = paint.boundVariables && paint.boundVariables.color;
          if (variable) tokens.push(varNames.get(variable.id) || variable.id);
          else if (paint.color) others.push(hexOf(paint.color, paint.opacity));
          else others.push([paint.type].concat((paint.gradientStops || []).map(function(stop) { return hexOf(stop.color, stop.color.a); })).join(' '));
        });
        look[part + 'Token'] = tokens.join(', ') || null;
        look[part + 'Hex'] = others.join(', ') || null;
      }

      function isShown(layer) {
        return layer.visible !== false;
      }

      // What a layer looks like, with the color of the first text in it that you see
      function lookOf(layer) {
        var look = {};
        try {
          addPaints(look, 'fill', layer.fills);
          addPaints(look, 'stroke', layer.strokes);
          // Sides that differ give figma.mixed, a symbol, which can't be sent
          look.strokeWeight = typeof layer.strokeWeight === 'symbol' ? 'mixed' : layer.strokeWeight;
          look.effects = layer.effects && layer.effects.length > 0 ? layer.effects : null;
          look.opacity = layer.opacity < 1 ? layer.opacity : null;
          var text = (layer.children || []).find(function(child) { return child.type === 'TEXT' && isShown(child); });
          if (text) addPaints(look, 'text', text.fills);
        } catch(e) {}
        return look;
      }

      // A variant's layers by name, as a Map. A name that comes back gets a number.
      function layersOf(variant) {
        var layers = new Map();
        (variant.children || []).forEach(function(layer) {
          var name = layer.name;
          for (var n = 2; layers.has(name); n++) name = layer.name + ' (' + n + ')';
          layers.set(name, layer);
        });
        return layers;
      }

      // The names of the layers that can be the main interactive one, best first: those
      // with strokes, such as an input's box, then the frames.
      function mainNames(layers) {
        var shown = Array.from(layers).filter(function(entry) { return entry[1].type !== 'TEXT' && isShown(entry[1]); });
        return shown.filter(function(entry) { return entry[1].strokes && entry[1].strokes.length > 0; })
          .concat(shown.filter(function(entry) { return entry[1].type === 'FRAME'; }))
          .map(function(entry) { return entry[0]; });
      }

      // A variant's look is its main layer's, with its own beside it as `self`. Most
      // buttons have no such layer: then it's the variant's own.
      function extractSignature(variant) {
        var layers = layersOf(variant);
        var main = layers.get(mainNames(layers)[0]);
        var sig = main ? Object.assign(lookOf(main), { self: lookOf(variant) }) : lookOf(variant);
        sig.visibilityChanges = Object.fromEntries(Array.from(layers).filter(function(entry) {
          return !isShown(entry[1]);
        }).map(function(entry) { return [entry[0], false]; }));
        return sig;
      }

      // What a look has that the other hasn't. null stands for "none".
      function lookDifference(look, other) {
        var diff = {};
        Object.keys(Object.assign({}, other, look)).forEach(function(field) {
          var its = look[field] === undefined ? null : look[field];
          if (JSON.stringify(its) !== JSON.stringify(other[field] === undefined ? null : other[field])) diff[field] = its;
        });
        return diff;
      }

      // What changes from base to variant. The same layer is compared in both: the main
      // one of either that both show, and the variants themselves.
      function difference(variant, base) {
        var layers = layersOf(variant);
        var others = layersOf(base);
        var names = mainNames(layers);
        var otherNames = mainNames(others);
        // A stroke in either counts more than a frame: a focus ring has one on focus only
        var stroked = names.concat(otherNames).filter(function(name) {
          return [layers, others].some(function(from) { return from.has(name) && (from.get(name).strokes || []).length > 0; });
        });
        var main = stroked.concat(otherNames).find(function(name) {
          return [layers, others].every(function(from) { return from.has(name) && isShown(from.get(name)); });
        });
        var diff = main === undefined ? {} : lookDifference(lookOf(layers.get(main)), lookOf(others.get(main)));
        var own = lookDifference(lookOf(variant), lookOf(base));
        if (names.length === 0 && otherNames.length === 0) diff = own;
        else if (Object.keys(own).length > 0) diff.self = own;

        var changes = Array.from(layers).filter(function(entry) {
          return others.has(entry[0]) && isShown(entry[1]) !== isShown(others.get(entry[0]));
        }).map(function(entry) { return [entry[0], isShown(entry[1])]; });
        if (changes.length > 0) diff.visibilityChanges = Object.fromEntries(changes);

        // A layer that only one of the two has, such as a focus ring
        function onlyIn(its, theirs) {
          return Array.from(its).filter(function(entry) { return !theirs.has(entry[0]) && isShown(entry[1]); });
        }
        var added = onlyIn(layers, others);
        var removed = onlyIn(others, layers);
        if (added.length > 0) {
          diff.addedLayers = Object.fromEntries(added.map(function(entry) {
            var look = lookOf(entry[1]);
            if (!look.strokeToken && !look.strokeHex) delete look.strokeWeight;
            // Without the fields that are null: there's nothing here that they'd be gone from
            return [entry[0], Object.assign({ type: entry[1].type }, lookDifference(look, {}))];
          }));
        }
        if (removed.length > 0) diff.removedLayers = removed.map(function(entry) { return entry[0]; });
        return Object.keys(diff).length > 0 ? diff : null;
      }

      // Parse variant property definitions
      var propDefs = node.componentPropertyDefinitions || {};
      var variantAxes = {};
      var componentProps = {};
      var propKeys = Object.keys(propDefs);
      for (var pk = 0; pk < propKeys.length; pk++) {
        var propKey = propKeys[pk];
        var propDef = propDefs[propKey];
        if (propDef.type === 'VARIANT') {
          variantAxes[propKey] = propDef.variantOptions || [];
        } else {
          componentProps[propKey] = {
            type: propDef.type,
            defaultValue: propDef.defaultValue
          };
        }
      }

      // CSS pseudo-class mapping for state variants
      var stateMapping = new Map(Object.entries({
        'default': null,
        'hover': ':hover',
        'focus': ':focus-visible',
        'focus-visible': ':focus-visible',
        'focused': ':focus-visible',
        'active': ':active',
        'pressed': ':active',
        'disabled': ':disabled, [aria-disabled="true"]',
        'error': '[aria-invalid="true"]',
        'invalid': '[aria-invalid="true"]',
        'filled': '.has-value',
        'selected': '[aria-selected="true"]',
        'checked': ':checked',
        'loading': '[aria-busy="true"]',
        'readonly': '[readonly]',
        'open': '[aria-expanded="true"]',
        'closed': '[aria-expanded="false"]'
      }));

      // Analyze variants grouped by axes
      var variants = node.children || [];
      var stateAxis = stateProperties(node).pop();

      function axesOf(variant) {
        return Object.fromEntries(variantValues(variant.name) || []);
      }
      function selectorOf(state) {
        return stateMapping.get(state.toLowerCase()) || null;
      }

      // A variant's state and its selector. Without a property for the state, it's what the
      // values show, under its own word where there's a selector for that: Selected=True is
      // "selected", not "active". True/false properties come first. A status in another one,
      // as in Type=Danger, comes last, and has no selector: it can say what kind it is.
      function stateOf(variant) {
        if (stateAxis) {
          var value = axesOf(variant)[stateAxis] || 'default';
          return { name: value, selector: selectorOf(value) };
        }
        var shown = Array.from(variantValues(variant.name) || []).map(function(pair) {
          var isSwitch = isOnOrOff(pair[1]);
          var state = readState(pair[0], pair[1]).states[0];
          var isStatus = !isSwitch && /^(error|warning|success)$/.test(state);
          var word = state && wordsIn(pair[isSwitch ? 0 : 1]).find(function(one) { return STATE_WORDS[state].test(one); });
          var name = word && (isStatus || selectorOf(word)) ? word : state;
          // Of several that rank the same, the first in STATE_WORDS: disabled before selected
          var rank = !state ? 0 : (isStatus ? 1 : isSwitch ? 3 : 2) - Object.keys(STATE_WORDS).indexOf(state) / 10;
          return { name: name, selector: name && !isStatus ? selectorOf(name) : null, rank: rank };
        });
        var first = bestOf(shown, function(one) { return one.rank; });
        return first && first.rank > 0 ? first : { name: 'default', selector: null };
      }

      // Each variant is compared with the resting one that's closest to it, whatever
      // its state is called. With none, nothing is compared, and the reply says so.
      var restingFor = restingFinder(node);
      var standard = restingFor(node.defaultVariant);
      var signatures = new Map(variants.map(function(variant) { return [variant.id, extractSignature(variant)]; }));

      var stateMachine = { states: {}, defaultState: null, cssMapping: {} };
      if (standard) {
        var standardState = stateOf(standard).name;
        stateMachine.defaultState = /^default$/i.test(standardState) ? 'default' : standardState;
        stateMachine.defaultSignature = signatures.get(standard.id);
      } else {
        stateMachine.note = 'Nothing to compare these variants with, so every diffFromDefault is null: the set has no resting variant, such as State=Rest, and its default one shows a state too. Compare their signatures instead.';
      }

      var states = new Map();
      var variantDiffs = variants.map(function(variant) {
        var its = stateOf(variant);
        var state = its.name;
        var cssSelector = its.selector;
        var resting = restingFor(variant);
        var compared = resting && resting.id !== variant.id ? resting : null;
        if (cssSelector) stateMachine.cssMapping[state] = cssSelector;
        states.set(state, (states.get(state) || []).concat(variant.id));
        return {
          name: variant.name,
          id: variant.id,
          axes: axesOf(variant),
          state: state,
          cssSelector: cssSelector,
          comparedWith: compared ? { id: compared.id, name: compared.name } : null,
          diffFromDefault: compared ? difference(variant, compared) : null,
          signature: signatures.get(variant.id)
        };
      });

      stateMachine.states = Object.fromEntries(states);

      var result = {
        nodeId: node.id,
        nodeName: node.name,
        variantCount: variants.length,
        variantAxes: variantAxes,
        componentProps: componentProps,
        slots: extractSlots(node),
        stateMachine: stateMachine,
        variants: variantDiffs,
        ai_instruction: 'Use cssMapping to implement interaction states. diffFromDefault shows only what changes from the variant in comparedWith (the resting one closest to it; both are null when there is none, or for that variant itself, and diffFromDefault alone is null when nothing this tool reads differs) — apply these as CSS pseudo-class or attribute overrides. A color is under fillToken, strokeToken or textToken when a variable sets it, under fillHex, strokeHex or textHex when it is hardcoded (an 8-digit hex is see-through, and a gradient is its type and colors). null in diffFromDefault means that the resting variant has it and this one does not. self is the variant\'s own layer, when the rest describes a layer inside it. addedLayers are the layers that only this variant shows and the resting one does not have, by name, with how each looks, such as a focus ring (often an outline or a box-shadow in CSS). removedLayers are the names of those that only the resting one has. componentProps maps to React/Vue component props (BOOLEAN → boolean prop, TEXT → string prop, INSTANCE_SWAP → ReactNode/slot prop). slots lists Figma SLOT properties — implement each as a named slot / children prop (React: {children} or a named ReactNode prop; Web Components: <slot name>); preferredValues lists the components a slot prefers (Figma takes others too), and slotSettings holds its limits (null when none are set). Whether an instance\'s content breaks them is in figma_get_slots on that instance. To populate a slot on an instance, use figma_append_to_slot (not figma_set_instance_properties).'
      };

      console.log('🌉 [Desktop Bridge] Component set analysis complete. ' + variants.length + ' variants, ' + Object.keys(stateMachine.cssMapping).length + ' CSS mappings');

      figma.ui.postMessage({
        type: 'ANALYZE_COMPONENT_SET_RESULT',
        requestId: msg.requestId,
        success: true,
        data: result
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Analyze component set error:', errorMsg);
      figma.ui.postMessage({
        type: 'ANALYZE_COMPONENT_SET_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // DEEP_GET_COMPONENT - Full recursive component extraction for code generation
  // Extracts visual properties, boundVariables, reactions, instance references,
  // and annotations at every level of the component tree.
  // ============================================================================
  async function handleDeepGetComponent(msg) {
    try {
      var maxDepth = msg.depth || 10;
      console.log('🌉 [Desktop Bridge] Deep component fetch: ' + msg.nodeId + ' (depth: ' + maxDepth + ')');

      var rootNode = await lookUpNodeAsync(msg.nodeId);
      if (!rootNode) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      // Build a variable name lookup map for resolving boundVariables
      var varNameMap = {};
      try {
        var allVars = await figma.variables.getLocalVariablesAsync();
        var allCollections = await figma.variables.getLocalVariableCollectionsAsync();
        var collectionMap = {};
        for (var ci = 0; ci < allCollections.length; ci++) {
          collectionMap[allCollections[ci].id] = allCollections[ci].name;
        }
        for (var vi = 0; vi < allVars.length; vi++) {
          var v = allVars[vi];
          varNameMap[v.id] = {
            name: v.name,
            resolvedType: v.resolvedType,
            collection: collectionMap[v.variableCollectionId] || null,
            scopes: v.scopes || [],
            codeSyntax: v.codeSyntax || {}
          };
        }
      } catch (e) {
        console.log('🌉 [Desktop Bridge] Could not build variable map: ' + e.message);
      }

      // Resolve boundVariables to token names
      function resolveBoundVars(bv) {
        if (!bv) return null;
        var resolved = {};
        var keys = Object.keys(bv);
        for (var k = 0; k < keys.length; k++) {
          var prop = keys[k];
          var binding = bv[prop];
          if (Array.isArray(binding)) {
            resolved[prop] = [];
            for (var bi = 0; bi < binding.length; bi++) {
              var b = binding[bi];
              if (b && b.id) {
                var info = varNameMap[b.id];
                resolved[prop].push(info ? { id: b.id, name: info.name, collection: info.collection, resolvedType: info.resolvedType, codeSyntax: info.codeSyntax } : { id: b.id });
              }
            }
          } else if (binding && binding.id) {
            var info = varNameMap[binding.id];
            resolved[prop] = info ? { id: binding.id, name: info.name, collection: info.collection, resolvedType: info.resolvedType, codeSyntax: info.codeSyntax } : { id: binding.id };
          }
        }
        return Object.keys(resolved).length > 0 ? resolved : null;
      }

      // Extract visual properties from a node
      async function extractNodeProps(n) {
        var props = {};

        // Layout
        if (n.layoutMode) props.layoutMode = n.layoutMode;
        if (n.primaryAxisSizingMode) props.primaryAxisSizingMode = n.primaryAxisSizingMode;
        if (n.counterAxisSizingMode) props.counterAxisSizingMode = n.counterAxisSizingMode;
        if (n.layoutSizingHorizontal) props.layoutSizingHorizontal = n.layoutSizingHorizontal;
        if (n.layoutSizingVertical) props.layoutSizingVertical = n.layoutSizingVertical;
        if (n.primaryAxisAlignItems) props.primaryAxisAlignItems = n.primaryAxisAlignItems;
        if (n.counterAxisAlignItems) props.counterAxisAlignItems = n.counterAxisAlignItems;
        if (n.paddingLeft !== undefined && n.paddingLeft !== 0) props.paddingLeft = n.paddingLeft;
        if (n.paddingRight !== undefined && n.paddingRight !== 0) props.paddingRight = n.paddingRight;
        if (n.paddingTop !== undefined && n.paddingTop !== 0) props.paddingTop = n.paddingTop;
        if (n.paddingBottom !== undefined && n.paddingBottom !== 0) props.paddingBottom = n.paddingBottom;
        if (n.itemSpacing !== undefined && n.itemSpacing !== 0) props.itemSpacing = n.itemSpacing;
        if (n.counterAxisSpacing !== undefined && n.counterAxisSpacing !== 0) props.counterAxisSpacing = n.counterAxisSpacing;
        if (n.layoutWrap && n.layoutWrap !== 'NO_WRAP') props.layoutWrap = n.layoutWrap;
        if (n.minWidth !== undefined) props.minWidth = n.minWidth;
        if (n.maxWidth !== undefined) props.maxWidth = n.maxWidth;
        if (n.minHeight !== undefined) props.minHeight = n.minHeight;
        if (n.maxHeight !== undefined) props.maxHeight = n.maxHeight;
        if (n.clipsContent) props.clipsContent = true;

        // Visual
        try {
          if (n.fills && n.fills !== figma.mixed && n.fills.length > 0) props.fills = n.fills;
        } catch (e) { /* mixed fills */ }
        try {
          if (n.strokes && n.strokes.length > 0) props.strokes = n.strokes;
        } catch (e) {}
        if (n.strokeWeight !== undefined && n.strokeWeight !== 0 && n.strokeWeight !== figma.mixed) props.strokeWeight = n.strokeWeight;
        if (n.cornerRadius !== undefined && n.cornerRadius !== 0 && n.cornerRadius !== figma.mixed) props.cornerRadius = n.cornerRadius;
        // A mixed corner radius or stroke weight is reported per corner or side.
        try {
          if (n.cornerRadius === figma.mixed) {
            props.cornerRadius = 'MIXED';
            props.cornerRadiuses = {
              topLeft: n.topLeftRadius,
              topRight: n.topRightRadius,
              bottomRight: n.bottomRightRadius,
              bottomLeft: n.bottomLeftRadius
            };
          }
        } catch (e) {}
        try {
          if (n.strokeWeight === figma.mixed) {
            props.strokeWeight = 'MIXED';
            props.strokeWeights = {
              top: n.strokeTopWeight,
              right: n.strokeRightWeight,
              bottom: n.strokeBottomWeight,
              left: n.strokeLeftWeight
            };
          }
        } catch (e) {}
        try {
          if (n.effects && n.effects.length > 0) props.effects = n.effects;
        } catch (e) {}
        if (n.opacity !== undefined && n.opacity < 1) props.opacity = n.opacity;

        // Typography
        if (n.type === 'TEXT') {
          try { props.characters = n.characters; } catch (e) {}
          try { if (n.fontSize !== figma.mixed) props.fontSize = n.fontSize; } catch (e) {}
          try { if (n.fontName !== figma.mixed) { props.fontFamily = n.fontName.family; props.fontStyle = n.fontName.style; } } catch (e) {}
          try { if (n.fontWeight !== figma.mixed) props.fontWeight = n.fontWeight; } catch (e) {}
          try { if (n.lineHeight !== figma.mixed) props.lineHeight = n.lineHeight; } catch (e) {}
          try { if (n.letterSpacing !== figma.mixed) props.letterSpacing = n.letterSpacing; } catch (e) {}
          try { if (n.textAlignHorizontal) props.textAlignHorizontal = n.textAlignHorizontal; } catch (e) {}
          try { if (n.textAlignVertical) props.textAlignVertical = n.textAlignVertical; } catch (e) {}
          try { if (n.textAutoResize && n.textAutoResize !== 'NONE') props.textAutoResize = n.textAutoResize; } catch (e) {}
          try { if (n.textTruncation && n.textTruncation !== 'DISABLED') props.textTruncation = n.textTruncation; } catch (e) {}
          try { if (n.textCase && n.textCase !== 'ORIGINAL') props.textCase = n.textCase; } catch (e) {}
          try { if (n.textDecoration && n.textDecoration !== 'NONE') props.textDecoration = n.textDecoration; } catch (e) {}

          // Mixed per-character styles are expanded into one entry per styled range.
          try {
            var TYPO_FIELDS = ['fontName', 'fontSize', 'fontWeight', 'textDecoration', 'textCase', 'lineHeight', 'letterSpacing', 'fills', 'textStyleId', 'fillStyleId'];
            var anyMixed = false;
            for (var ti = 0; ti < TYPO_FIELDS.length; ti++) {
              try { if (n[TYPO_FIELDS[ti]] === figma.mixed) { anyMixed = true; break; } } catch (e2) {}
            }
            if (anyMixed && typeof n.getStyledTextSegments === 'function') {
              props.styledSegments = n.getStyledTextSegments(TYPO_FIELDS).map(function (s) {
                var o = { characters: s.characters, start: s.start, end: s.end };
                try { if (s.fontName) { o.fontFamily = s.fontName.family; o.fontStyle = s.fontName.style; } } catch (e3) {}
                if (s.fontSize !== undefined) o.fontSize = s.fontSize;
                if (s.fontWeight !== undefined) o.fontWeight = s.fontWeight;
                if (s.lineHeight !== undefined) o.lineHeight = s.lineHeight;
                if (s.letterSpacing !== undefined) o.letterSpacing = s.letterSpacing;
                if (s.textDecoration !== undefined) o.textDecoration = s.textDecoration;
                if (s.textCase !== undefined) o.textCase = s.textCase;
                if (s.fills !== undefined) o.fills = s.fills;
                // Bracket form on purpose: o is a plain object, and the dot form
                // trips the style-ID rule in tests/dynamic-page-guard.test.ts,
                // which can't tell one from a node
                if (s.textStyleId) o['textStyleId'] = s.textStyleId;
                if (s.fillStyleId) o['fillStyleId'] = s.fillStyleId;
                return o;
              });
            }
          } catch (e) {}
        }

        // Design tokens (resolved to names)
        try {
          var resolved = resolveBoundVars(n.boundVariables);
          if (resolved) props.boundVariables = resolved;
        } catch (e) {}

        // Prototype interactions
        try {
          if (n.reactions && n.reactions.length > 0) {
            props.reactions = n.reactions.map(function(r) {
              var reaction = { trigger: r.trigger };
              if (r.action) {
                reaction.action = { type: r.action.type };
                if (r.action.navigation) reaction.action.navigation = r.action.navigation;
                if (r.action.transition) reaction.action.transition = r.action.transition;
                if (r.action.destinationId) reaction.action.destinationId = r.action.destinationId;
              }
              return reaction;
            });
          }
        } catch (e) {}

        // Annotations
        try {
          if (n.annotations && n.annotations.length > 0) {
            props.annotations = n.annotations.map(function(a) {
              var ann = {};
              if (a.labelMarkdown) ann.labelMarkdown = a.labelMarkdown;
              else if (a.label) ann.label = a.label;
              if (a.properties) ann.properties = a.properties;
              if (a.categoryId) ann.categoryId = a.categoryId;
              return ann;
            });
          }
        } catch (e) {}

        // Component instance reference. Under documentAccess "dynamic-page",
        // reading n.mainComponent throws (the property is write-only), so use
        // the async getter.
        if (n.type === 'INSTANCE') {
          try {
            var mainComponent = await n.getMainComponentAsync();
            if (mainComponent) {
              props.mainComponent = {
                id: mainComponent.id,
                name: mainComponent.name,
                key: mainComponent.key || null,
                isVariant: mainComponent.parent && mainComponent.parent.type === 'COMPONENT_SET'
              };
              if (props.mainComponent.isVariant && mainComponent.parent) {
                props.mainComponent.componentSetName = mainComponent.parent.name;
                props.mainComponent.componentSetId = mainComponent.parent.id;
              }
            }
          } catch (e) {}
          try {
            if (n.componentProperties) props.componentProperties = n.componentProperties;
          } catch (e) {}
        }

        // Component definitions (for COMPONENT and COMPONENT_SET)
        if (n.type === 'COMPONENT_SET' || n.type === 'COMPONENT') {
          try {
            if (n.componentPropertyDefinitions) props.componentPropertyDefinitions = n.componentPropertyDefinitions;
          } catch (e) {}
          try {
            var devSlots = extractSlots(n);
            if (devSlots.length) props.slots = devSlots;
          } catch (e) {}
          if (n.type === 'COMPONENT' && n.variantProperties) {
            props.variantProperties = n.variantProperties;
          }
        }

        // Dimensions
        try {
          props.width = Math.round(n.width);
          props.height = Math.round(n.height);
        } catch (e) {}

        return props;
      }

      // Recursive tree walker
      async function walkNode(n, currentDepth) {
        var nodeData = {
          id: n.id,
          name: n.name,
          type: n.type,
          visible: n.visible
        };

        // Skip invisible nodes (unless they're component set variants)
        if (!n.visible && n.type !== 'COMPONENT') {
          nodeData._hidden = true;
          return nodeData;
        }

        // Extract all properties
        var props = await extractNodeProps(n);
        var propKeys = Object.keys(props);
        for (var pk = 0; pk < propKeys.length; pk++) {
          nodeData[propKeys[pk]] = props[propKeys[pk]];
        }

        // Recurse into children
        if (n.children && currentDepth < maxDepth) {
          nodeData.children = [];
          var layers = liveChildren(n);
          for (var i = 0; i < layers.length; i++) {
            try {
              nodeData.children.push(await walkNode(layers[i], currentDepth + 1));
            } catch (e) {
              // Skip inaccessible slot sublayers
            }
          }
        } else if (n.children) {
          // At max depth, include lightweight child summary
          nodeData.childCount = n.children.length;
          nodeData._depthLimitReached = true;
        }

        return nodeData;
      }

      var result = await walkNode(rootNode, 0);
      result._variableMapSize = Object.keys(varNameMap).length;
      result._maxDepthUsed = maxDepth;

      // figma.mixed is a Symbol and cannot cross postMessage, so any symbol
      // is written as "MIXED" and the parsed copy is sent.
      var resultJson = JSON.stringify(result, function (key, val) {
        return typeof val === 'symbol' ? 'MIXED' : val;
      });
      console.log('🌉 [Desktop Bridge] Deep component data: ' + Math.round(resultJson.length / 1024) + 'KB, vars resolved: ' + Object.keys(varNameMap).length);

      figma.ui.postMessage({
        type: 'DEEP_GET_COMPONENT_RESULT',
        requestId: msg.requestId,
        success: true,
        data: JSON.parse(resultJson)
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Deep component error:', errorMsg);
      figma.ui.postMessage({
        type: 'DEEP_GET_COMPONENT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // GET_LOCAL_COMPONENTS - Get all local components for design system manifest
  // ============================================================================
  async function handleGetLocalComponents(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Fetching all local components for manifest...');

      // Find all component sets and standalone components in the file
      var components = [];
      var componentSets = [];

      // Helper to extract component data
      function extractComponentData(node, isPartOfSet) {
        var data = {
          key: node.key,
          nodeId: node.id,
          name: node.name,
          type: node.type,
          description: node.description || null,
          width: node.width,
          height: node.height
        };

        // Get property definitions for non-variant components. The getter
        // recomputes on every access and throws on a variant: read it once, and
        // only when the node is not part of a set
        if (!isPartOfSet) {
          var propDefs = node.componentPropertyDefinitions;
          if (propDefs) {
            data.properties = [];
            for (var propName in propDefs) {
              if (propDefs.hasOwnProperty(propName)) {
                var propDef = propDefs[propName];
                data.properties.push({
                  name: propName,
                  type: propDef.type,
                  defaultValue: propDef.defaultValue
                });
              }
            }
          }
        }

        // Without its slots, the component still belongs in the list.
        try {
          var compSlots = extractSlots(node);
          if (compSlots.length) data.slots = compSlots;
        } catch (e) { /* left out */ }

        return data;
      }

      // Helper to extract component set data with all variants
      function extractComponentSetData(node) {
        // The getter recomputes on every access; read it once per set
        var setPropDefs = node.componentPropertyDefinitions;
        var variantAxes = {};
        var variants = [];

        // Parse variant properties from children names — skip unresolvable slot sublayers
        if (node.children) {
          node.children.forEach(function(child) {
            try {
              if (child.type === 'COMPONENT') {
                // Parse variant name (e.g., "Size=md, State=default")
                var variantProps = {};
                var parts = child.name.split(',').map(function(p) { return p.trim(); });
                parts.forEach(function(part) {
                  var kv = part.split('=');
                  if (kv.length === 2) {
                    var key = kv[0].trim();
                    var value = kv[1].trim();
                    variantProps[key] = value;

                    // Track all values for each axis
                    if (!variantAxes[key]) {
                      variantAxes[key] = [];
                    }
                    if (variantAxes[key].indexOf(value) === -1) {
                      variantAxes[key].push(value);
                    }
                  }
                });

                variants.push({
                  key: child.key,
                  nodeId: child.id,
                  name: child.name,
                  description: child.description || null,
                  variantProperties: variantProps,
                  width: child.width,
                  height: child.height
                });
              }
            } catch (e) { /* slot sublayer — skip */ }
          });
        }

        // Convert variantAxes object to array format
        var axes = [];
        for (var axisName in variantAxes) {
          if (variantAxes.hasOwnProperty(axisName)) {
            axes.push({
              name: axisName,
              values: variantAxes[axisName]
            });
          }
        }

        var setSlots;
        try { setSlots = extractSlots(node); } catch (e) { /* left out, as above */ }

        return {
          key: node.key,
          nodeId: node.id,
          name: node.name,
          type: 'COMPONENT_SET',
          description: node.description || null,
          variantAxes: axes,
          variants: variants,
          properties: setPropDefs ? Object.keys(setPropDefs).map(function(propName) {
            var propDef = setPropDefs[propName];
            return {
              name: propName,
              type: propDef.type,
              defaultValue: propDef.defaultValue
            };
          }) : [],
          slots: setSlots
        };
      }

      // Load all pages first (required before the search)
      console.log('🌉 [Desktop Bridge] Loading all pages...');
      await figma.loadAllPagesAsync();

      // One native search instead of a JS walk over every node. No timer
      // yields: plugin timers are throttled while Figma is in the background
      // (each setTimeout waits for the next one-minute wake-up).
      var found = figma.root.findAllWithCriteria({ types: ['COMPONENT_SET', 'COMPONENT'] });
      console.log('🌉 [Desktop Bridge] Found ' + found.length + ' component nodes; extracting...');
      for (var fi = 0; fi < found.length; fi++) {
        var fnode = found[fi];
        try {
          if (fnode.type === 'COMPONENT_SET') {
            componentSets.push(extractComponentSetData(fnode));
          } else if (!fnode.parent || fnode.parent.type !== 'COMPONENT_SET') {
            // Standalone components only (variants are reported under their set)
            components.push(extractComponentData(fnode, false));
          }
        } catch (e) { /* unresolvable slot sublayer: skip */ }
      }

      console.log('🌉 [Desktop Bridge] Found ' + components.length + ' components and ' + componentSets.length + ' component sets');

      figma.ui.postMessage({
        type: 'GET_LOCAL_COMPONENTS_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          components: components,
          componentSets: componentSets,
          totalComponents: components.length,
          totalComponentSets: componentSets.length,
          // Include file metadata for context verification
          fileName: figma.root.name,
          fileKey: figma.fileKey || null,
          timestamp: Date.now()
        }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Get local components error:', errorMsg);
      figma.ui.postMessage({
        type: 'GET_LOCAL_COMPONENTS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // INSTANTIATE_COMPONENT - Create a component instance with overrides
  // ============================================================================
  async function handleInstantiateComponent(msg) {
    var instance = null;
    var isPlaced = false;
    try {
      console.log('🌉 [Desktop Bridge] Instantiating component:', msg.componentKey || msg.nodeId);

      // Looked up before the instance is made: see below.
      var parentLookup = msg.parentId ? await getLiveNodeAsync(msg.parentId) : null;

      var component = null;

      // Which variant of a set to place: the one asked for, or the default one.
      var placedFromSet = false;
      var missingVariant = null; // starts the warning, when the set doesn't have the one asked for
      function variantToPlace(set) {
        placedFromSet = true;
        var asked = msg.variant || {};
        if (Object.keys(asked).length === 0) return set.defaultVariant;
        var match = variantWith(set, asked);
        if (match) return match;
        missingVariant = 'No variant of "' + set.name + '" has ' + Object.keys(asked).map(function(property) { return property + '=' + asked[property]; }).join(', ') +
          '. Its default variant, "' + set.defaultVariant.name + '", was placed.';
        return set.defaultVariant;
      }

      // Try published library first (by key), then fall back to local component (by nodeId)
      if (msg.componentKey) {
        // Try importComponentByKeyAsync first (for COMPONENT nodes)
        try {
          var importResult = await Promise.race([
            figma.importComponentByKeyAsync(msg.componentKey),
            new Promise(function(_, reject) {
              setTimeout(function() { reject(new Error('Import timed out after 15s — component may not be published to a team library')); }, 15000);
            })
          ]);
          component = importResult;
        } catch (importError) {
          var importErrMsg = importError && importError.message ? importError.message : String(importError);
          console.log('🌉 [Desktop Bridge] importComponentByKeyAsync failed: ' + importErrMsg);
        }

        // If that failed, try importComponentSetByKeyAsync (for COMPONENT_SET nodes)
        if (!component) {
          var importedSet = null;
          try {
            var setResult = await Promise.race([
              figma.importComponentSetByKeyAsync(msg.componentKey),
              new Promise(function(_, reject) {
                setTimeout(function() { reject(new Error('ComponentSet import timed out after 15s')); }, 15000);
              })
            ]);
            if (setResult && setResult.type === 'COMPONENT_SET') {
              console.log('🌉 [Desktop Bridge] Imported component set "' + setResult.name + '" with ' + setResult.children.length + ' variants');
              importedSet = setResult;
            }
          } catch (setError) {
            var setErrMsg = setError && setError.message ? setError.message : String(setError);
            console.log('🌉 [Desktop Bridge] importComponentSetByKeyAsync also failed: ' + setErrMsg + ', trying local...');
          }
          if (importedSet) component = variantToPlace(importedSet);
        }
      }

      // Fall back to local component by nodeId. A deleted component, set or
      // variant still resolves, so refuse it here rather than instance it.
      if (!component && msg.nodeId) {
        var componentLookup = await getLiveNodeAsync(msg.nodeId);
        if (componentLookup.deleted) {
          throw new Error('Component ' + msg.nodeId + " was deleted, or it's inside a component set that was deleted. Call figma_search_components for current IDs.");
        }
        var node = componentLookup.node;
        if (node) {
          if (node.type === 'COMPONENT') {
            component = node;
          } else if (node.type === 'COMPONENT_SET') {
            component = variantToPlace(node);
          }
        }
      }

      if (!component) {
        // Build detailed error message with actionable guidance
        var errorParts = ['Component not found.'];

        if (msg.componentKey && !msg.nodeId) {
          errorParts.push('Component key "' + msg.componentKey + '" not found. Note: componentKey only works for components from published libraries. For local/unpublished components, you must provide nodeId instead.');
        } else if (msg.componentKey && msg.nodeId) {
          errorParts.push('Neither componentKey "' + msg.componentKey + '" nor nodeId "' + msg.nodeId + '" resolved to a valid component. The identifiers may be stale from a previous session.');
        } else if (msg.nodeId) {
          errorParts.push('NodeId "' + msg.nodeId + '" does not exist in this file. NodeIds are session-specific and become stale when Figma restarts or the file is closed.');
        } else {
          errorParts.push('No componentKey or nodeId was provided.');
        }

        errorParts.push('SOLUTION: Call figma_search_components to get fresh identifiers, then pass BOTH componentKey AND nodeId together for reliable instantiation.');

        throw new Error(errorParts.join(' '));
      }

      // Failures that don't stop it, for the reply.
      var overrideWarnings = [];

      // From here until the instance is in its parent, nothing is awaited. So when
      // something fails, it's as it was made, with nobody's work in it, and can go.
      instance = component.createInstance();

      // Apply position if specified
      if (msg.position) {
        instance.x = msg.position.x || 0;
        instance.y = msg.position.y || 0;
      }

      // Apply size override if specified
      if (msg.size) {
        instance.resize(msg.size.width, msg.size.height);
      }

      if (parentLookup) {
        var parent = parentLookup.node;
        if (parentLookup.deleted || (parent && isDeletedNode(parent))) {
          overrideWarnings.push('parentId "' + msg.parentId + '" was deleted; instance placed on current page');
        } else if (parent && 'appendChild' in parent) {
          parent.appendChild(instance);
        } else {
          overrideWarnings.push('parentId "' + msg.parentId + '" not found or cannot accept children; instance placed on current page');
        }
      }
      isPlaced = true;

      // Pre-load fonts for the instance's text nodes BEFORE applying overrides.
      // Text-property overrides mutate text content, which throws in dynamic-page
      // mode unless the font is already loaded. Loading once up front also avoids
      // the per-node timeouts seen when fonts are loaded inside a loop.
      await loadFontsForNode(instance);

      // Apply property overrides. Property keys on the instance carry #nodeId
      // suffixes ("title#2605:17"), so resolve the caller's bare name first —
      // otherwise setProperties throws "Could not find a component property".
      if (msg.overrides) {
        var instanceProps = {};
        try { instanceProps = instance.componentProperties || {}; } catch (e) { instanceProps = {}; }
        for (var propName in msg.overrides) {
          if (msg.overrides.hasOwnProperty(propName)) {
            var resolvedName = resolvePropertyName(instanceProps, propName);
            try {
              var propsObj = {};
              propsObj[resolvedName || propName] = msg.overrides[propName];
              instance.setProperties(propsObj);
            } catch (propError) {
              var pMsg = propError && propError.message ? propError.message : String(propError);
              console.warn('🌉 [Desktop Bridge] Could not set property ' + propName + ':', pMsg);
              overrideWarnings.push('override "' + propName + '" failed: ' + pMsg);
            }
          }
        }
      }

      if (missingVariant) {
        // An override can be a variant property too, and switch it. Not being able to
        // tell is no failure: the instance is there.
        try {
          var placed = await instance.getMainComponentAsync();
          if (placed && placed.id !== component.id) missingVariant += ' The overrides switched it to "' + placed.name + '".';
        } catch (e) { /* the default's name is all that's known */ }
        overrideWarnings.push(missingVariant);
      }

      // An instance from a set is of the right variant already. Setting it again
      // would undo an override that switched it.
      if (msg.variant && !placedFromSet) {
        try {
          instance.setProperties(msg.variant);
        } catch (variantError) {
          var vMsg = variantError && variantError.message ? variantError.message : String(variantError);
          console.warn('🌉 [Desktop Bridge] Could not set variant:', vMsg);
          overrideWarnings.push('variant selection failed: ' + vMsg);
        }
      }

      console.log('🌉 [Desktop Bridge] Component instantiated:', instance.id);

      figma.ui.postMessage({
        type: 'INSTANTIATE_COMPONENT_RESULT',
        requestId: msg.requestId,
        success: true,
        instance: {
          id: instance.id,
          name: instance.name,
          x: instance.x,
          y: instance.y,
          width: instance.width,
          height: instance.height
        },
        warnings: overrideWarnings.length ? overrideWarnings : undefined
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      // Left on the page, it would be there twice after another try.
      if (instance && !isPlaced) {
        try {
          instance.remove();
        } catch (e) {
          errorMsg = errorMsg.replace(/\.$/, '') + '. The new instance, ' + instance.id + ", couldn't be removed again.";
        }
      } else if (instance && isThere(instance)) {
        errorMsg = errorMsg.replace(/\.$/, '') + '. The new instance, ' + instance.id + ', is in place all the same.';
      }
      console.error('🌉 [Desktop Bridge] Instantiate component error:', errorMsg);
      figma.ui.postMessage({
        type: 'INSTANTIATE_COMPONENT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // CREATE_COMPONENT_SET - Build a component set with variants in one call
  // Two modes:
  //   A) baseComponentId + properties: clone the base for every combination of
  //      the property axes ({State:[default,hover], Size:[sm,lg]} → 4 variants),
  //      rename each to "Prop=Value, Prop=Value", combineAsVariants.
  //      The base component itself BECOMES the first variant (same node ID),
  //      so existing instances of the base survive as instances of that variant.
  //   B) componentIds (+ optional variantProperties): combine existing local
  //      COMPONENT nodes as variants, optionally renaming them first.
  // Variant properties are derived by Figma from the "Prop=Value" names, and
  // componentPropertyDefinitions live on the resulting SET (not the variants).
  // No text is written here, so no font loading is needed (clone() copies text
  // without touching characters).
  // ============================================================================
  async function handleCreateComponentSet(msg) {
    var MAX_VARIANTS = 100;
    // What the clean-up in the catch needs.
    var componentSet = null;
    var clones = []; // [{ id, node }], each noted as soon as it exists
    var originals = []; // [{ id, node, name }], noted before any change
    var setWarnings = [];

    try {
      console.log('🌉 [Desktop Bridge] Creating component set:', msg.name || msg.baseComponentId || (msg.componentIds && msg.componentIds.length + ' components'));

      // Figma parses variant names on "=" and ","
      function checkPart(text, what) {
        if (!text.trim()) throw new Error(what + ' is blank');
        if (text.indexOf('=') !== -1 || text.indexOf(',') !== -1) {
          throw new Error(what + ' must not contain "=" or "," — Figma parses variant names on those characters');
        }
      }
      function nameFor(properties, values) {
        return properties.map(function(property, i) { return property.trim() + '=' + values[i].trim(); }).join(', ');
      }

      // ---- 1. What the call says ----
      var fromBase = !!msg.baseComponentId;
      var ids; // the components to look up
      var plannedNames = null; // one for each variant, or null to keep the names
      if (fromBase) {
        if (!msg.properties || Object.keys(msg.properties).length === 0) {
          throw new Error('properties is required with baseComponentId. Example: { "State": ["default", "hover"], "Size": ["sm", "lg"] }');
        }
        var axes = Object.keys(msg.properties);
        var count = 1;
        var axisValues = axes.map(function(axis) {
          checkPart(axis, 'Property name "' + axis + '"');
          var given = msg.properties[axis];
          if (!given || !given.length) throw new Error('Property axis "' + axis + '" has no values');
          var values = [];
          given.map(String).forEach(function(value) {
            checkPart(value, 'Variant value "' + value + '" (axis "' + axis + '")');
            if (values.indexOf(value.trim()) !== -1) throw new Error('Duplicate value "' + value + '" in axis "' + axis + '"');
            values.push(value.trim());
          });
          count *= values.length;
          return values;
        });
        // Counted before any are made: a few long axes give more than fit in memory.
        if (count > MAX_VARIANTS) {
          throw new Error('Requested ' + count + ' variants — capped at ' + MAX_VARIANTS + '. Split into multiple sets or reduce axis values.');
        }
        // Every combination. The last axis varies fastest, matching Figma's
        // convention of State as the final property.
        var combos = axisValues.reduce(function(made, values) {
          var next = [];
          made.forEach(function(combo) {
            values.forEach(function(value) { next.push(combo.concat(value)); });
          });
          return next;
        }, [[]]);
        plannedNames = combos.map(function(combo) { return nameFor(axes, combo); });
        ids = [msg.baseComponentId];
      } else if (msg.componentIds && msg.componentIds.length) {
        ids = msg.componentIds;
        if (ids.length > MAX_VARIANTS) {
          throw new Error('Requested ' + ids.length + ' variants — capped at ' + MAX_VARIANTS + '.');
        }
        if (msg.variantProperties) {
          if (msg.variantProperties.length !== ids.length) {
            throw new Error('variantProperties length (' + msg.variantProperties.length + ') must match componentIds length (' + ids.length + ')');
          }
          plannedNames = msg.variantProperties.map(function(props, i) {
            var properties = Object.keys(props);
            if (!properties.length) throw new Error('variantProperties[' + i + '] is empty — each entry needs at least one property (e.g. { "State": "hover" })');
            var values = properties.map(function(property) {
              var value = String(props[property]);
              checkPart(property, 'Property name "' + property + '" (variantProperties[' + i + '])');
              checkPart(value, 'Variant value "' + value + '" (property "' + property + '", variantProperties[' + i + '])');
              return value;
            });
            return nameFor(properties, values);
          });
        }
      } else {
        throw new Error('Provide either baseComponentId + properties (generate variants) or componentIds (combine existing components).');
      }

      // ---- 2. The look-ups, the parent's too ----
      var lookups = [];
      for (var li = 0; li < ids.length; li++) lookups.push(await getLiveNodeAsync(ids[li]));
      var parentLookup = msg.parentId ? await getLiveNodeAsync(msg.parentId) : null;

      // ---- 3. Nothing waits from here until the set is made, so what's checked still holds ----
      var components = lookups.map(function(lookup, i) {
        var node = lookup.node;
        // Again: it can have been deleted while a later look-up ran.
        if (lookup.deleted || (node && isDeletedNode(node))) throw deletedNodeError(ids[i]);
        if (!node) throw new Error((fromBase ? 'Base component not found: ' : 'Component not found: ') + ids[i] + '. NodeIds are session-specific — re-search components to get fresh IDs.');
        if (node.type !== 'COMPONENT') {
          throw new Error(fromBase
            ? 'baseComponentId must be a COMPONENT node, got ' + node.type + '. To convert a frame, use figma_execute with figma.createComponentFromNode(frame) first.'
            : 'Node ' + ids[i] + ' is a ' + node.type + ', not a COMPONENT. All componentIds must reference COMPONENT nodes.');
        }
        if (isVariant(node)) {
          throw new Error(fromBase
            ? 'Base component is already a variant inside component set "' + node.parent.name + '". Use a standalone component.'
            : 'Component "' + node.name + '" (' + node.id + ') is already a variant in set "' + node.parent.name + '". Components can only belong to one set.');
        }
        return node;
      });
      components.forEach(function(node, i) {
        var first = components.findIndex(function(other) { return other.id === node.id; });
        if (first !== i) throw new Error('componentIds has "' + node.name + '" (' + node.id + ') twice. Each variant needs a component of its own.');
      });

      // Each name as Figma will read it. It files a name without "=" and "," under "Property 1".
      var variantNames = plannedNames || components.map(function(node) { return node.name; });
      var combinations = variantNames.map(function(name) {
        var plain = name.indexOf('=') === -1 && name.indexOf(',') === -1;
        var values = plain ? variantValues('Property 1=' + name) : variantValues(name);
        if (!values) {
          throw new Error('Figma can\'t read "' + name + '" as variant properties, so nothing was changed. It splits a name on ",", and each part needs one "=", with a name before it and a value after it, as in "Size=S, State=Hover". Pass variantProperties to name the variants.');
        }
        if (plain) {
          setWarnings.push('Component "' + name + '" is not named "Prop=Value" — Figma will file it under "Property 1=' + name + '". Pass variantProperties to control naming.');
        }
        return values;
      });
      // Figma makes a set of these too, and then finds errors in it.
      var odd = combinations.findIndex(function(values) {
        return values.size !== combinations[0].size || Array.from(values.keys()).some(function(property) { return !combinations[0].has(property); });
      });
      if (odd !== -1) {
        throw new Error('The variants of a set all need the same properties, so nothing was changed: ' + [0, odd].map(function(i) {
          return '"' + variantNames[i] + '" has ' + Array.from(combinations[i].keys()).join(', ');
        }).join(', and ') + '. Pass variantProperties with a value for each property.');
      }
      combinations.forEach(function(values, i) {
        for (var other = 0; other < i; other++) {
          if (sameValues(values, combinations[other])) {
            throw new Error('Two variants would have identical properties: "' + variantNames[i] + '". Each variant needs a unique property combination.');
          }
        }
      });

      // combineAsVariants REQUIRES a parent, and the set is created inside it.
      // Fall back to the current page.
      var setParent = figma.currentPage;
      if (parentLookup) {
        var requestedParent = parentLookup.node;
        if (parentLookup.deleted) {
          setWarnings.push('parentId "' + msg.parentId + '" was deleted; created on the current page instead');
        } else if (requestedParent && typeof requestedParent.appendChild === 'function' && requestedParent.type !== 'COMPONENT' && requestedParent.type !== 'COMPONENT_SET' && requestedParent.type !== 'INSTANCE') {
          setParent = requestedParent;
        } else {
          setWarnings.push('parentId "' + msg.parentId + '" not found or cannot contain a component set; created on the current page instead');
        }
      }

      // ---- 4. The changes ----
      originals = components.map(function(node) { return { id: node.id, node: node, name: node.name }; });
      var variantNodes = components.slice();
      if (plannedNames) components.forEach(function(node, i) { node.name = plannedNames[i]; });
      if (fromBase) {
        // Base becomes the first combination; clones fill in the rest.
        // Stack clones vertically so nothing overlaps even without autoArrange.
        var base = components[0];
        var stepY = Math.ceil(base.height) + 40;
        for (var ci = 1; ci < plannedNames.length; ci++) {
          var clone = base.clone();
          clones.push({ id: clone.id, node: clone });
          clone.name = plannedNames[ci];
          clone.x = base.x;
          clone.y = base.y + ci * stepY;
          variantNodes.push(clone);
        }
      }
      componentSet = figma.combineAsVariants(variantNodes, setParent);

      // ---- 5. The set is there. Nothing is taken back any more ----
      if (msg.name) componentSet.name = msg.name;
      if (msg.position) {
        componentSet.x = msg.position.x || 0;
        componentSet.y = msg.position.y || 0;
      }

      // componentPropertyDefinitions live on the SET (not the variants) — read
      // them back so callers see the axes Figma actually derived. Figma throws
      // here for a set it finds errors in.
      var propertyDefinitions = {};
      var defs = componentSet.componentPropertyDefinitions;
      Object.keys(defs).forEach(function(key) {
        propertyDefinitions[key] = {
          type: defs[key].type,
          defaultValue: defs[key].defaultValue,
          variantOptions: defs[key].variantOptions || []
        };
      });

      // Include each variant's key — instantiation uses VARIANT keys, not the set key
      var variantSummaries = componentSet.children
        .filter(function(child) { return child.type === 'COMPONENT'; })
        .map(function(child) { return { id: child.id, name: child.name, key: child.key }; });

      // Showing it isn't part of making it: the page in view can't select a set
      // that was made on another page.
      try {
        figma.currentPage.selection = [componentSet];
        figma.viewport.scrollAndZoomIntoView([componentSet]);
      } catch (e) {
        console.warn('🌉 [Desktop Bridge] Could not select the new component set:', e && e.message ? e.message : String(e));
      }

      console.log('🌉 [Desktop Bridge] Component set created:', componentSet.id, 'with', variantSummaries.length, 'variants');

      // Everything rides in `data` — ui.html's handleResult only forwards
      // whitelisted top-level fields, and msg.data is on that whitelist.
      figma.ui.postMessage({
        type: 'CREATE_COMPONENT_SET_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          componentSet: {
            id: componentSet.id,
            name: componentSet.name,
            key: componentSet.key,
            x: componentSet.x,
            y: componentSet.y,
            width: componentSet.width,
            height: componentSet.height,
            parentId: componentSet.parent ? componentSet.parent.id : null
          },
          variantCount: variantSummaries.length,
          variants: variantSummaries,
          propertyDefinitions: propertyDefinitions,
          warnings: setWarnings.length ? setWarnings : undefined
        }
      });

    } catch (error) {
      var csErrorMsg = error && error.message ? error.message : String(error);
      var made = null;
      if (componentSet) {
        // The clones and the new names are the set's now, so they stay.
        made = { componentSet: { id: componentSet.id, name: componentSet.name }, warnings: setWarnings.length ? setWarnings : undefined };
        csErrorMsg = 'The component set "' + componentSet.name + '" (' + componentSet.id + ') was made, but then this failed: ' + csErrorMsg;
      } else {
        // Each step on its own, so that one failure doesn't stop the rest.
        var leftBehind = [];
        var undo = function(step, whatIsLeft) {
          try {
            step();
          } catch (e) {
            console.error('🌉 [Desktop Bridge] Clean-up failed:', whatIsLeft, e && e.message ? e.message : String(e));
            leftBehind.push(whatIsLeft);
          }
        };
        clones.forEach(function(clone) {
          undo(function() { clone.node.remove(); }, 'the copy ' + clone.id + ' is still there');
        });
        originals.forEach(function(original) {
          undo(function() {
            if (original.node.name !== original.name) original.node.name = original.name;
          }, '"' + original.name + '" (' + original.id + ") didn't get its name back");
        });
        if (leftBehind.length) csErrorMsg += ' (cleaning up failed too: ' + leftBehind.join(', ') + ')';
      }
      console.error('🌉 [Desktop Bridge] Create component set error:', csErrorMsg);
      figma.ui.postMessage({
        type: 'CREATE_COMPONENT_SET_RESULT',
        requestId: msg.requestId,
        success: false,
        error: csErrorMsg,
        data: made || undefined
      });
    }
  }

  // ============================================================================
  // SET_NODE_DESCRIPTION - Set the description of a component or component set
  // ============================================================================
  async function handleSetNodeDescription(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting description on node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      // Check if node supports description
      if (!('description' in node)) {
        throw new Error('Node type ' + node.type + ' does not support description');
      }

      // Markdown in one spelling, to compare what it says. Figma writes a bullet as "-",
      // bold and italics with "*", puts a "\" before a "*" or "_" that's meant as text,
      // and drops blanks at the end.
      function oneSpelling(markdown) {
        return markdown.replace(/\r\n/g, '\n').replace(/^([ \t]*)[*+] /gm, '$1- ').replace(/\\([*_])/g, '$1').replace(/_/g, '*').replace(/[ \t]+$/gm, '').trimEnd();
      }

      // One write: Figma makes the plain text from the markdown.
      var warnings;
      if (msg.descriptionMarkdown) {
        node.descriptionMarkdown = msg.descriptionMarkdown;
        if (oneSpelling(node.descriptionMarkdown) !== oneSpelling(msg.descriptionMarkdown)) {
          warnings = ["Figma changed the markdown it was given: descriptionMarkdown in this reply is what it kept. It has headings with # and ## only, a list needs 4 spaces for each level (2 don't nest it), and a code block needs a language, or its first word is taken for one."];
        }
      } else {
        node.description = msg.description || '';
      }

      console.log('🌉 [Desktop Bridge] Description set successfully');

      figma.ui.postMessage({
        type: 'SET_NODE_DESCRIPTION_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: node.id, name: node.name, description: node.description, descriptionMarkdown: node.descriptionMarkdown },
        warnings: warnings
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set description error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_NODE_DESCRIPTION_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // GET_ANNOTATIONS - Read annotations from a node (and optionally children)
  // ============================================================================
  async function handleGetAnnotations(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Getting annotations for node:', msg.nodeId);

      var node = await lookUpNodeAsync(msg.nodeId);
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      // Get annotation categories for name resolution
      var categories = [];
      try {
        categories = await figma.annotations.getAnnotationCategoriesAsync();
      } catch (e) {
        console.log('🌉 [Desktop Bridge] Could not fetch annotation categories:', e.message);
      }

      // Build category lookup map
      var categoryMap = {};
      for (var ci = 0; ci < categories.length; ci++) {
        categoryMap[categories[ci].id] = categories[ci].label;
      }

      // Helper to extract annotations from a single node
      function extractAnnotations(n) {
        var anns = n.annotations || [];
        var result = [];
        for (var ai = 0; ai < anns.length; ai++) {
          var ann = anns[ai];
          var props = [];
          if (ann.properties) {
            for (var pi = 0; pi < ann.properties.length; pi++) {
              props.push({ type: ann.properties[pi].type });
            }
          }
          result.push({
            label: ann.label || null,
            labelMarkdown: ann.labelMarkdown || null,
            properties: props.length > 0 ? props : null,
            categoryId: ann.categoryId || null,
            categoryName: ann.categoryId && categoryMap[ann.categoryId] ? categoryMap[ann.categoryId] : null
          });
        }
        return result;
      }

      // Collect annotations from the node itself
      var nodeAnnotations = extractAnnotations(node);
      var childAnnotations = [];

      // Optionally walk children
      var includeChildren = msg.includeChildren || false;
      var maxDepth = msg.depth || 1;

      if (includeChildren && 'children' in node && node.children) {
        function walkChildren(parent, currentDepth) {
          if (currentDepth > maxDepth) return;
          var layers = liveChildren(parent);
          for (var i = 0; i < layers.length; i++) {
            var child = layers[i];
            try {
              var anns = extractAnnotations(child);
              if (anns.length > 0) {
                childAnnotations.push({
                  nodeId: child.id,
                  nodeName: child.name,
                  nodeType: child.type,
                  annotations: anns
                });
              }
              if ('children' in child && child.children) {
                walkChildren(child, currentDepth + 1);
              }
            } catch (e) {
              // Skip inaccessible children (slot sublayers, etc.)
            }
          }
        }
        walkChildren(node, 1);
      }

      var result = {
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        annotations: nodeAnnotations,
        annotationCount: nodeAnnotations.length,
        children: includeChildren ? childAnnotations : undefined,
        childAnnotationCount: includeChildren ? childAnnotations.reduce(function(sum, c) { return sum + c.annotations.length; }, 0) : undefined,
        availableCategories: categories.map(function(c) { return { id: c.id, label: c.label, color: c.color, isPreset: c.isPreset }; })
      };

      console.log('🌉 [Desktop Bridge] Annotations retrieved. Node: ' + nodeAnnotations.length + ', Children: ' + (childAnnotations.length || 0));

      figma.ui.postMessage({
        type: 'GET_ANNOTATIONS_RESULT',
        requestId: msg.requestId,
        success: true,
        data: result
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Get annotations error:', errorMsg);
      figma.ui.postMessage({
        type: 'GET_ANNOTATIONS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SET_ANNOTATIONS - Write annotations to a node
  // ============================================================================
  async function handleSetAnnotations(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting annotations on node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      // Verify node supports annotations
      if (!('annotations' in node)) {
        throw new Error('Node type ' + node.type + ' does not support annotations');
      }

      // Build the annotations array
      var newAnnotations = [];
      var inputAnnotations = msg.annotations || [];

      for (var i = 0; i < inputAnnotations.length; i++) {
        var input = inputAnnotations[i];
        var ann = {};

        if (input.label) {
          ann.label = input.label;
        }
        if (input.labelMarkdown) {
          ann.labelMarkdown = input.labelMarkdown;
        }
        if (input.properties && input.properties.length > 0) {
          ann.properties = [];
          for (var p = 0; p < input.properties.length; p++) {
            ann.properties.push({ type: input.properties[p].type });
          }
        }
        if (input.categoryId) {
          ann.categoryId = input.categoryId;
        }

        newAnnotations.push(ann);
      }

      // Optionally append to existing annotations instead of replacing
      if (msg.mode === 'append') {
        var existing = node.annotations || [];
        var merged = [];
        for (var e = 0; e < existing.length; e++) {
          var ex = existing[e];
          var copy = {};
          // Figma auto-populates both label and labelMarkdown on read,
          // but rejects writing both — prefer labelMarkdown when both exist
          if (ex.labelMarkdown) {
            copy.labelMarkdown = ex.labelMarkdown;
          } else if (ex.label) {
            copy.label = ex.label;
          }
          if (ex.properties) copy.properties = ex.properties;
          if (ex.categoryId) copy.categoryId = ex.categoryId;
          merged.push(copy);
        }
        for (var n = 0; n < newAnnotations.length; n++) {
          merged.push(newAnnotations[n]);
        }
        newAnnotations = merged;
      }

      // Set annotations on the node
      node.annotations = newAnnotations;

      console.log('🌉 [Desktop Bridge] Annotations set successfully. Count: ' + newAnnotations.length);

      figma.ui.postMessage({
        type: 'SET_ANNOTATIONS_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          nodeId: node.id,
          nodeName: node.name,
          annotationCount: newAnnotations.length,
          mode: msg.mode || 'replace'
        }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set annotations error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_ANNOTATIONS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // GET_ANNOTATION_CATEGORIES - List available annotation categories
  // ============================================================================
  async function handleGetAnnotationCategories(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Fetching annotation categories');

      var categories = await figma.annotations.getAnnotationCategoriesAsync();
      var result = categories.map(function(c) { return { id: c.id, label: c.label, color: c.color, isPreset: c.isPreset }; });

      console.log('🌉 [Desktop Bridge] Found ' + result.length + ' annotation categories');

      figma.ui.postMessage({
        type: 'GET_ANNOTATION_CATEGORIES_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { categories: result }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Get annotation categories error:', errorMsg);
      figma.ui.postMessage({
        type: 'GET_ANNOTATION_CATEGORIES_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // ADD_COMPONENT_PROPERTY - Add property to component
  // ============================================================================
  async function handleAddComponentProperty(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Adding component property:', msg.propertyName, 'type:', msg.propertyType);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET') {
        throw new Error('Node must be a COMPONENT or COMPONENT_SET. Got: ' + node.type);
      }

      // Check if it's a variant (can't add properties to variants)
      if (node.type === 'COMPONENT' && node.parent && node.parent.type === 'COMPONENT_SET') {
        throw new Error('Cannot add properties to variant components. Add to the parent COMPONENT_SET instead.');
      }

      // Build options if preferredValues and/or description provided (SLOT supports both)
      var options = undefined;
      if (msg.preferredValues || msg.description) {
        options = {};
        if (msg.preferredValues) options.preferredValues = msg.preferredValues;
        if (msg.description) options.description = msg.description;
      }

      // SLOT properties do not support defaultValue — pass empty string.
      // VARIANT properties REQUIRE a non-empty defaultValue (live-validated
      // 2026-07-09: '' throws "Component property default value cannot be
      // empty") — pass the caller's value through untouched.
      var defaultValue = msg.defaultValue;
      if (msg.propertyType === 'SLOT') {
        defaultValue = '';
      }

      // Use msg.propertyType (not msg.type which is the message type 'ADD_COMPONENT_PROPERTY')
      var propertyNameWithId = node.addComponentProperty(msg.propertyName, msg.propertyType, defaultValue, options);

      console.log('🌉 [Desktop Bridge] Property added:', propertyNameWithId);

      figma.ui.postMessage({
        type: 'ADD_COMPONENT_PROPERTY_RESULT',
        requestId: msg.requestId,
        success: true,
        propertyName: propertyNameWithId
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Add component property error:', errorMsg);
      figma.ui.postMessage({
        type: 'ADD_COMPONENT_PROPERTY_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // EDIT_COMPONENT_PROPERTY - Edit existing component property
  // ============================================================================
  async function handleEditComponentProperty(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Editing component property:', msg.propertyName);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET') {
        throw new Error('Node must be a COMPONENT or COMPONENT_SET. Got: ' + node.type);
      }

      var propertyNameWithId = node.editComponentProperty(msg.propertyName, msg.newValue);

      console.log('🌉 [Desktop Bridge] Property edited:', propertyNameWithId);

      figma.ui.postMessage({
        type: 'EDIT_COMPONENT_PROPERTY_RESULT',
        requestId: msg.requestId,
        success: true,
        propertyName: propertyNameWithId
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Edit component property error:', errorMsg);
      figma.ui.postMessage({
        type: 'EDIT_COMPONENT_PROPERTY_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // DELETE_COMPONENT_PROPERTY - Delete a component property
  // ============================================================================
  async function handleDeleteComponentProperty(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Deleting component property:', msg.propertyName);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET') {
        throw new Error('Node must be a COMPONENT or COMPONENT_SET. Got: ' + node.type);
      }

      // Deleting a slot property turns its slots into plain frames, and nothing
      // links them to it afterwards, so they're found first. A variant has no
      // properties to read: Figma's own error answers there.
      var data;
      if (!node.parent || node.parent.type !== 'COMPONENT_SET') {
        try {
          var slots = slotsOnProperty(node, msg.propertyName);
          if (slots) data = { noLongerSlots: slots };
        } catch (e) {
          data = { warning: "Couldn't check which slots used this property." };
        }
      }

      node.deleteComponentProperty(msg.propertyName);

      console.log('🌉 [Desktop Bridge] Property deleted');

      figma.ui.postMessage({
        type: 'DELETE_COMPONENT_PROPERTY_RESULT',
        requestId: msg.requestId,
        success: true,
        data: data
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Delete component property error:', errorMsg);
      figma.ui.postMessage({
        type: 'DELETE_COMPONENT_PROPERTY_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SLOT OPERATIONS — Figma Slots open beta (SlotNode API)
  // ============================================================================

  // CREATE_SLOT — create a SlotNode inside a component via createSlot()
  //
  // createSlot() makes a property with every slot. On a variant that isn't
  // enough: an instance keeps a slot's content across a variant switch only
  // when both variants' slots use one property (#62). So a variant's slot joins
  // the set's property of the same name, and the one it came with goes.
  async function handleCreateSlot(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Creating slot on component:', msg.nodeId);

      var componentNodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (componentNodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var componentNode = componentNodeLookup.node;
      if (!componentNode) {
        throw new Error('Node not found: ' + msg.nodeId);
      }
      if (componentNode.type !== 'COMPONENT') {
        throw new Error('Node must be a COMPONENT (standalone or a variant inside a COMPONENT_SET). Got: ' + componentNode.type + ". Give a variant's ID. Variants whose slots have the same name share one property.");
      }
      if (typeof componentNode.createSlot !== 'function') {
        throw new Error('createSlot() is not available. Update Figma Desktop to a version with Slots support.');
      }

      // Every input is checked before anything is made: createSlot() closes an
      // undo step, so a slot made and removed again would leave steps behind.
      if (msg.layoutMode === 'GRID') {
        throw new Error('GRID layoutMode is not allowed on slot nodes');
      }
      if (msg.layoutMode && ['NONE', 'HORIZONTAL', 'VERTICAL'].indexOf(msg.layoutMode) === -1) {
        throw new Error('layoutMode must be NONE, HORIZONTAL or VERTICAL. Got: ' + msg.layoutMode);
      }
      ['width', 'height'].forEach(function(side) {
        var size = msg[side];
        if (size !== undefined && !(typeof size === 'number' && isFinite(size) && size >= 0.01)) {
          throw new Error(side + ' must be a number of at least 0.01. Got: ' + size);
        }
      });
      var isVariant = !!componentNode.parent && componentNode.parent.type === 'COMPONENT_SET';
      // The set holds its variants' properties.
      var owner = isVariant ? componentNode.parent : componentNode;
      var definitions = owner.componentPropertyDefinitions;
      var keysBefore = Object.keys(definitions);
      var slotKeys = keysBefore.filter(function(key) { return definitions[key].type === 'SLOT'; });
      var slotOn = function(key) {
        return ownSlotsIn(componentNode).filter(function(slot) { return slotKeyOf(slot) === key; })[0];
      };
      var sharedKey = null;
      if (msg.shareWith !== undefined) {
        sharedKey = msg.shareWith;
        var slotKeysHere = ' Slot properties here: ' + (slotKeys.join(', ') || '(none)') + '.';
        if (keysBefore.indexOf(sharedKey) === -1) {
          throw new Error('There\'s no property "' + sharedKey + '" here.' + slotKeysHere);
        }
        if (slotKeys.indexOf(sharedKey) === -1) {
          throw new Error('"' + sharedKey + '" is a ' + definitions[sharedKey].type + ' property, not a SLOT.' + slotKeysHere);
        }
        if (msg.name && msg.name !== propertyNameOf(sharedKey)) {
          throw new Error('A slot takes the name of the property it shares, "' + propertyNameOf(sharedKey) + '". Leave name out, or give that one.');
        }
        if (slotOn(sharedKey)) {
          throw new Error('This component already has a slot on "' + sharedKey + '": ' + slotOn(sharedKey).id + '.');
        }
      } else if (isVariant) {
        // Figma calls a set's first slot "Slot", so that's what no name means.
        var wantedName = msg.name || 'Slot';
        var sameName = slotKeys.filter(function(key) { return propertyNameOf(key) === wantedName; });
        if (sameName.length > 1) {
          throw new Error('The set has ' + sameName.length + ' slot properties named "' + wantedName + '": ' + sameName.join(', ') + '. Nothing was made. Give the one to share as shareWith, or use another name.');
        }
        if (sameName.length === 1 && !slotOn(sameName[0])) sharedKey = sameName[0];
      }

      // Nothing waits from here on, so a slot property that wasn't there before
      // is the new slot's own. A clean-up goes by that, whatever its key is by
      // then, and can't reach a shared one: deleting that would end the slot in
      // every variant.
      var newSlot = null;
      var slotReply;
      try {
        newSlot = componentNode.createSlot();
        // createSlot() takes no name. Renaming the slot renames its property,
        // which changes the key, so the key is read after.
        if (msg.name) newSlot.name = msg.name;
        var ownKey = slotKeyOf(newSlot);
        if (!ownKey || keysBefore.indexOf(ownKey) !== -1) {
          throw new Error("Figma didn't give the new slot a property of its own.");
        }
        if (msg.layoutMode) newSlot.layoutMode = msg.layoutMode;
        if (msg.width !== undefined || msg.height !== undefined) {
          newSlot.resize(
            msg.width !== undefined ? msg.width : newSlot.width,
            msg.height !== undefined ? msg.height : newSlot.height
          );
        }
        if (sharedKey !== null) {
          newSlot.componentPropertyReferences = Object.assign({}, newSlot.componentPropertyReferences, { slotContentId: sharedKey });
          if (slotKeyOf(newSlot) !== sharedKey) {
            throw new Error('Figma didn\'t link the new slot to "' + sharedKey + '".');
          }
          owner.deleteComponentProperty(ownKey);
        }
        slotReply = {
          id: newSlot.id,
          name: newSlot.name,
          type: newSlot.type,
          propertyKey: slotKeyOf(newSlot),
          width: newSlot.width,
          height: newSlot.height,
          layoutMode: newSlot.layoutMode
        };
        if (isVariant || sharedKey !== null) slotReply.shared = sharedKey !== null;
      } catch (error) {
        var left = [];
        if (newSlot) {
          try { newSlot.remove(); } catch (e) { left.push('layer ' + newSlot.id); }
        }
        try {
          var definitionsNow = owner.componentPropertyDefinitions;
          Object.keys(definitionsNow).forEach(function(key) {
            if (definitionsNow[key].type !== 'SLOT' || keysBefore.indexOf(key) !== -1) return;
            try { owner.deleteComponentProperty(key); } catch (e) { left.push('property "' + key + '"'); }
          });
        } catch (e) { left.push('maybe a slot property'); }
        var reason = error && error.message ? error.message : String(error);
        throw new Error(left.length
          ? reason.replace(/\.$/, '') + ". What was made couldn't all be removed again. Still there: " + left.join(', ') + '.'
          : reason);
      }

      figma.ui.postMessage({
        type: 'CREATE_SLOT_RESULT',
        requestId: msg.requestId,
        success: true,
        slot: slotReply
      });
    } catch (error) {
      var createSlotError = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Create slot error:', createSlotError);
      figma.ui.postMessage({
        type: 'CREATE_SLOT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: createSlotError
      });
    }
  }

  // GET_SLOTS — list SlotNode children on a component or instance
  async function handleGetSlots(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Getting slots for node:', msg.nodeId);

      var targetNode = await lookUpNodeAsync(msg.nodeId);
      if (!targetNode) {
        throw new Error('Node not found: ' + msg.nodeId);
      }
      if (targetNode.type !== 'COMPONENT' && targetNode.type !== 'INSTANCE' && targetNode.type !== 'COMPONENT_SET') {
        throw new Error('Node must be a COMPONENT, COMPONENT_SET, or INSTANCE. Got: ' + targetNode.type);
      }

      var slotsResult = [];
      if (targetNode.type === 'COMPONENT_SET') {
        // Aggregate slots from all variant components
        for (var vi = 0; vi < targetNode.children.length; vi++) {
          var variant = targetNode.children[vi];
          if (variant.type !== 'COMPONENT') continue;
          var variantSlots = serializeSlotsFromNode(variant);
          for (var vsi = 0; vsi < variantSlots.length; vsi++) {
            variantSlots[vsi].variantId = variant.id;
            variantSlots[vsi].variantName = variant.name;
          }
          slotsResult = slotsResult.concat(variantSlots);
        }
      } else {
        slotsResult = serializeSlotsFromNode(targetNode);
      }

      figma.ui.postMessage({
        type: 'GET_SLOTS_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          nodeId: targetNode.id,
          nodeType: targetNode.type,
          slots: slotsResult,
          count: slotsResult.length
        }
      });
    } catch (error) {
      var getSlotsError = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Get slots error:', getSlotsError);
      figma.ui.postMessage({
        type: 'GET_SLOTS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: getSlotsError
      });
    }
  }

  // APPEND_TO_SLOT — put a copy, a moved node or a new one into a slot
  //
  // The new content goes in before the old goes out, so a slot that refuses it
  // keeps what it had (#65). Everything that waits comes first: a slot found
  // before a wait can be a plain frame after it, and clearing that would delete
  // ordinary layers.
  async function handleAppendToSlot(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Appending to slot');

      var makers = {
        RECTANGLE: function() { return figma.createRectangle(); },
        ELLIPSE: function() { return figma.createEllipse(); },
        FRAME: function() { return figma.createFrame(); },
        TEXT: function() { return figma.createText(); },
        LINE: function() { return figma.createLine(); },
        POLYGON: function() { return figma.createPolygon(); },
        STAR: function() { return figma.createStar(); },
        VECTOR: function() { return figma.createVector(); }
      };

      var source = null;
      if (msg.sourceNodeId) {
        var sourceLookup = await getLiveNodeAsync(msg.sourceNodeId);
        if (sourceLookup.deleted) throw deletedNodeError(msg.sourceNodeId);
        source = sourceLookup.node;
        if (!source) {
          throw new Error('Source node not found: ' + msg.sourceNodeId);
        }
        // A copy of a main component is a main component too, and a slot takes neither.
        if (source.type === 'COMPONENT' || source.type === 'COMPONENT_SET') {
          throw new Error('ComponentNodes cannot be appended directly to a slot. Create an instance with createInstance() or clone an existing instance instead.');
        }
      } else if (!msg.nodeType) {
        throw new Error('Provide sourceNodeId (to clone/move into slot) or nodeType (to create new content in slot)');
      } else if (!Object.prototype.hasOwnProperty.call(makers, msg.nodeType)) {
        throw new Error('Unsupported node type for slot content: ' + msg.nodeType);
      } else if (msg.nodeType === 'TEXT') {
        await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      }

      var slotNode = await resolveSlotNode(msg);
      // Another command can run between the look-up's answer and this line.
      // From here on, nothing waits.
      if (!isSlotNode(slotNode)) throw notASlotError(slotNode);
      var slotInfo = { id: slotNode.id };
      var inInstance = instanceAround(slotNode) !== null;

      if (source && msg.clone === false) {
        var linked = linkedLayer(source);
        if (linked) {
          throw new Error('"' + linked.name + '" (' + linked.id + ') is ' + (slotKeyOf(linked)
            ? 'a slot. Inside another slot it would become a plain frame. Put in an instance of a component that has a slot.'
            : 'linked to a component property. Moving it into a slot would cut that link, and instances would lose what they set there. Leave clone out to put in a copy, or keep the layer outside the slot.'));
        }
      }

      var content = null;
      var contentInfo;
      var slotLayout;
      // A node made here goes again when the slot doesn't take it. One the
      // caller asked to move never does.
      var madeHere = !(source && msg.clone === false);
      try {
        if (source) {
          content = madeHere ? source.clone() : source;
        } else {
          content = makers[msg.nodeType]();
          var props = msg.properties || {};
          if (msg.nodeType === 'TEXT') {
            content.fontName = { family: 'Inter', style: 'Regular' };
            // Coerce: schema allows string|number; characters requires string.
            // Check !== undefined so 0 and "0" are honored.
            if (props.text !== undefined) content.characters = String(props.text);
          }
          if (props.name) content.name = String(props.name);
          // Coerce to numbers and allow width-only / height-only resizes.
          if (props.width !== undefined || props.height !== undefined) {
            var newWidth = props.width !== undefined ? Number(props.width) : content.width;
            var newHeight = props.height !== undefined ? Number(props.height) : content.height;
            if (!isNaN(newWidth) && !isNaN(newHeight)) content.resize(newWidth, newHeight);
          }
        }
        contentInfo = { id: content.id };
        slotLayout = slotNode.layoutMode;
        // When Figma can't list the old layers, that's said before anything changes.
        if (msg.clearExisting && !knowsAllChildren(slotNode)) {
          throw new Error("After a reset, Figma can't say which layers are in this slot, so nothing was changed. Close and reopen the plugin in this file, and try again.");
        }
        slotNode.appendChild(content);
      } catch (error) {
        var refusal = error && error.message ? error.message : String(error);
        if (content && madeHere) {
          try {
            content.remove();
          } catch (e) {
            refusal = refusal.replace(/\.$/, '') + '. The new layer, ' + content.id + ", couldn't be removed again.";
          }
        }
        throw new Error(refusal);
      }

      // The content is in, and stays in: nothing below may turn this into a
      // failure, or the caller would try again and put in a second copy.

      // A node keeps its x and y when it moves, which can put it outside the
      // slot (live-validated: a clone from elsewhere on the page rendered
      // invisible inside a 100×100 slot). Auto layout places it by itself.
      if (slotLayout === 'NONE' || !slotLayout) {
        try { content.x = 0; content.y = 0; } catch (e) { /* locked/readonly — leave as-is */ }
      }

      // The new content comes last. Its ID can't tell it from the others: a layer that
      // was in this slot already can have another one in this list (see cameBack).
      var notRemoved = [];
      if (msg.clearExisting) {
        var oldChildren = [];
        try {
          if (!knowsAllChildren(slotNode)) throw new Error("after a reset, its list of what's in the slot isn't complete");
          oldChildren = liveChildren(slotNode).slice(0, -1);
        } catch (e) {
          slotInfo.notCleared = e && e.message ? e.message : String(e);
        }
        oldChildren.forEach(function(child) {
          try {
            if (!child.removed) child.remove();
          } catch (e) {
            notRemoved.push({ id: child.id, error: e && e.message ? e.message : String(e) });
          }
        });
      }

      var addFields = function(reply, node, fields) {
        fields.forEach(function(field) {
          try { reply[field] = node[field]; } catch (e) { /* left out */ }
        });
      };
      addFields(slotInfo, slotNode, ['name']);
      if (inInstance) {
        slotInfo.inInstance = true;
        addSlotLimits(slotInfo, slotNode);
      }
      if (notRemoved.length) slotInfo.notRemoved = notRemoved;
      addFields(contentInfo, content, ['name', 'type', 'width', 'height']);

      figma.ui.postMessage({
        type: 'APPEND_TO_SLOT_RESULT',
        requestId: msg.requestId,
        success: true,
        slot: slotInfo,
        appendedNode: contentInfo
      });
    } catch (error) {
      var appendSlotError = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Append to slot error:', appendSlotError);
      figma.ui.postMessage({
        type: 'APPEND_TO_SLOT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: appendSlotError
      });
    }
  }

  // RESET_SLOT — revert instance slot content to component default
  async function handleResetSlot(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Resetting slot');

      var resetSlotNode = await resolveSlotNode(msg);
      // Another command can run between the look-up's answer and this line.
      if (!isSlotNode(resetSlotNode)) throw notASlotError(resetSlotNode);
      // Figma does nothing on a main component's slot, and doesn't say so.
      if (!instanceAround(resetSlotNode)) {
        throw new Error("This slot is in a main component, so there's nothing to reset. figma_reset_slot brings an instance's slot back to this one's content.");
      }
      if (typeof resetSlotNode.resetSlot !== 'function') {
        throw new Error("This layer became a slot after the plugin was opened, so Figma can't reset it yet.");
      }

      var resetReply = {
        type: 'RESET_SLOT_RESULT',
        requestId: msg.requestId,
        success: true,
        slot: { id: resetSlotNode.id }
      };
      resetSlotNode.resetSlot();
      // It's reset now: a read that fails from here on doesn't undo that.
      try {
        resetReply.slot.name = resetSlotNode.name;
        resetReply.slot.childCount = liveChildren(resetSlotNode).length;
      } catch (e) {
        resetReply.warnings = ["The slot was reset, but reading it afterwards failed: " + (e && e.message ? e.message : String(e))];
      }
      figma.ui.postMessage(resetReply);
    } catch (error) {
      var resetSlotError = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Reset slot error:', resetSlotError);
      figma.ui.postMessage({
        type: 'RESET_SLOT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: resetSlotError
      });
    }
  }

  // ============================================================================
  // RESIZE_NODE - Resize any node
  // ============================================================================
  async function handleResizeNode(msg) {
    var resized = false;
    try {
      console.log('🌉 [Desktop Bridge] Resizing node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (!('resize' in node)) {
        throw new Error('Node type ' + node.type + ' does not support resize');
      }

      // Without a height, a layer keeps its own, and text that set its own
      // height goes on doing so (#82). For that its fonts have to be loaded.
      var setsOwnHeight = function() {
        return msg.height === undefined && (node.textAutoResize === 'WIDTH_AND_HEIGHT' || node.textAutoResize === 'HEIGHT');
      };
      if (setsOwnHeight()) {
        var textBefore = textState(node);
        await loadTextFonts(node, undefined, undefined, []);
        if (isDeletedNode(node)) throw deletedNodeError(msg.nodeId);
        // Another font by now isn't loaded, and the resize would stop halfway.
        if (textState(node) !== textBefore) throw new Error(TEXT_CHANGED);
      }

      // Nothing is awaited from here on: this goes by the sizing the layer has now.
      var grows = setsOwnHeight();
      var modes = ['layoutSizingHorizontal', 'layoutSizingVertical', 'textAutoResize'].filter(function(mode) { return mode in node; });
      var modesBefore = modes.map(function(mode) { return node[mode]; });
      var height = msg.height === undefined ? node.height : msg.height;
      var isFlat = msg.height === undefined && height === 0;
      if (msg.withConstraints) {
        node.resize(msg.width, height);
      } else {
        node.resizeWithoutConstraints(msg.width, height);
      }
      resized = true;
      if (grows && node.textAutoResize !== 'HEIGHT') node.textAutoResize = 'HEIGHT';
      var sizingChanged = modes.map(function(mode, i) {
        return { mode: mode, from: modesBefore[i], to: node[mode] };
      }).filter(function(change) { return change.from !== change.to; });

      console.log('🌉 [Desktop Bridge] Node resized to:', node.width, 'x', node.height);

      figma.ui.postMessage({
        type: 'RESIZE_NODE_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: node.id, name: node.name, width: node.width, height: node.height, sizingChanged: sizingChanged.length ? sizingChanged : undefined }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      if (isFlat && /height|0\.01/i.test(errorMsg)) errorMsg = errorMsg.replace(/\.$/, '') + '. The layer is 0 px high, so it needs a height too.';
      if (resized) {
        var size = '';
        // Reading the layer can be what failed, and the reply has to go out.
        try { size = ', to ' + node.width + ' x ' + node.height; } catch (e) { /* the sentence will do */ }
        errorMsg += ' (The size had already changed' + size + '.)';
      }
      console.error('🌉 [Desktop Bridge] Resize node error:', errorMsg);
      figma.ui.postMessage({
        type: 'RESIZE_NODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // MOVE_NODE - Move/position a node
  // ============================================================================
  async function handleMoveNode(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Moving node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (!('x' in node)) {
        throw new Error('Node type ' + node.type + ' does not support positioning');
      }

      node.x = msg.x;
      node.y = msg.y;

      console.log('🌉 [Desktop Bridge] Node moved to:', msg.x, ',', msg.y);

      figma.ui.postMessage({
        type: 'MOVE_NODE_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: node.id, name: node.name, x: node.x, y: node.y }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Move node error:', errorMsg);
      figma.ui.postMessage({
        type: 'MOVE_NODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SET_IMAGE_FILL - Set an image fill on one or more nodes
  // Receives raw image bytes (as Array) from ui.html which decodes base64
  // ============================================================================
  async function handleSetImageFill(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting image fill, bytes:', msg.imageBytes.length);

      // Convert the plain array back to Uint8Array
      var bytes = new Uint8Array(msg.imageBytes);

      // Create the image in Figma
      var image;
      try {
        image = figma.createImage(bytes);
      } catch (imageError) {
        if (!/Image is too large/.test(imageError && imageError.message)) throw imageError;
        throw new Error('The image is more than 4096 px wide or tall, which is the most Figma takes, so nothing was changed. Export a smaller one and try again.');
      }
      var imageHash = image.hash;

      var fill = {
        type: 'IMAGE',
        scaleMode: msg.scaleMode || 'FILL',
        imageHash: imageHash
      };

      // Resolve target nodes
      var nodeIds = msg.nodeIds || (msg.nodeId ? [msg.nodeId] : []);
      var updatedCount = 0;
      var updatedNodes = [];
      var skipWarnings = [];

      for (var i = 0; i < nodeIds.length; i++) {
        var fillLookup = await getLiveNodeAsync(nodeIds[i]);
        var node = fillLookup.node;
        if (fillLookup.deleted) {
          skipWarnings.push('node "' + nodeIds[i] + '" was deleted');
        } else if (!node) {
          skipWarnings.push('node "' + nodeIds[i] + '" not found');
        } else if (!('fills' in node)) {
          skipWarnings.push('node "' + nodeIds[i] + '" (' + node.type + ') does not support fills');
        } else {
          node.fills = [fill];
          updatedCount++;
          updatedNodes.push({ id: node.id, name: node.name });
        }
      }

      if (updatedCount === 0 && nodeIds.length > 0) {
        throw new Error('Image fill applied to 0 node(s): ' + skipWarnings.join('; '));
      }

      console.log('🌉 [Desktop Bridge] Image fill applied to', updatedCount, 'node(s), hash:', imageHash);

      figma.ui.postMessage({
        type: 'SET_IMAGE_FILL_RESULT',
        requestId: msg.requestId,
        success: true,
        imageHash: imageHash,
        updatedCount: updatedCount,
        nodes: updatedNodes,
        warnings: skipWarnings.length ? skipWarnings : undefined
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set image fill error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_IMAGE_FILL_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SET_NODE_OPACITY - Set opacity on a node
  // ============================================================================
  async function handleSetNodeOpacity(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting opacity on node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (!('opacity' in node)) {
        throw new Error('Node type ' + node.type + ' does not support opacity');
      }

      node.opacity = Math.max(0, Math.min(1, msg.opacity));

      console.log('🌉 [Desktop Bridge] Opacity set to:', node.opacity);

      figma.ui.postMessage({
        type: 'SET_NODE_OPACITY_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: node.id, name: node.name, opacity: node.opacity }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set opacity error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_NODE_OPACITY_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SET_NODE_CORNER_RADIUS - Set corner radius on a node
  // ============================================================================
  async function handleSetNodeCornerRadius(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting corner radius on node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (!('cornerRadius' in node)) {
        throw new Error('Node type ' + node.type + ' does not support corner radius');
      }

      node.cornerRadius = msg.radius;

      console.log('🌉 [Desktop Bridge] Corner radius set to:', msg.radius);

      figma.ui.postMessage({
        type: 'SET_NODE_CORNER_RADIUS_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: node.id, name: node.name, cornerRadius: node.cornerRadius }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set corner radius error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_NODE_CORNER_RADIUS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // CLONE_NODE - Clone/duplicate a node
  // ============================================================================
  async function handleCloneNode(msg) {
    var unfinished = null; // { id, node }: a new variant that isn't complete yet
    try {
      console.log('🌉 [Desktop Bridge] Cloning node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (!('clone' in node)) {
        throw new Error('Node type ' + node.type + ' does not support cloning');
      }

      var set = isVariant(node) ? node.parent : null;
      var warnings = [];
      var clonedNode;
      if (msg.variantName === undefined || msg.variantName === null) {
        clonedNode = node.clone();
        if (set) {
          warnings.push('"' + node.name + '" is a variant, and its copy isn\'t: it\'s a component of its own, outside "' + set.name +
            '", and its layers lost their links to the set\'s properties. For a new variant, delete the copy and call figma_clone_node again with variantName.');
        }
      } else {
        // Everything that can refuse comes before the copy.
        if (!set) throw new Error('variantName is for a copy of a variant, and "' + node.name + '" (' + node.type + ") isn't one, so nothing was copied.");
        var newName = newVariantName(node, set, msg.variantName);
        var defaultBefore = set.defaultVariant;
        var slotIds = slotsIn(node).map(function(slot) { return slot.id; });
        var bottom = Math.max.apply(null, set.children.map(function(variant) { return variant.y + variant.height; }));
        var margin = Math.max(0, set.height - bottom);

        // clone() puts the copy on the page and drops its links. They come back once
        // it's in the set: outside it, a component doesn't have the set's properties.
        clonedNode = node.clone();
        unfinished = { id: clonedNode.id, node: clonedNode };
        set.appendChild(clonedNode);
        clonedNode.name = newName;
        copyPropertyLinks(node, clonedNode, slotIds);
        set.componentPropertyDefinitions; // throws when Figma finds errors in the set now
        // Below every other variant, so that the default one stays the default. In a
        // set with auto layout, Figma places it. The set grows last, so that a failure
        // doesn't leave it taller.
        if (set.layoutMode === 'NONE') {
          clonedNode.x = node.x;
          clonedNode.y = bottom + 20;
          set.resizeWithoutConstraints(set.width, Math.max(set.height, clonedNode.y + clonedNode.height + margin));
        }
        var defaultNow = set.defaultVariant;
        if (defaultNow.id !== defaultBefore.id) {
          warnings.push('The default variant of "' + set.name + '" is now "' + defaultNow.name + '" (' + defaultNow.id + '). It was "' + defaultBefore.name + '" (' + defaultBefore.id + '). Figma takes the top-left one.');
        }
        unfinished = null;
      }

      console.log('🌉 [Desktop Bridge] Node cloned:', clonedNode.id);

      figma.ui.postMessage({
        type: 'CLONE_NODE_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: clonedNode.id, name: clonedNode.name, x: clonedNode.x, y: clonedNode.y, parentId: clonedNode.parent ? clonedNode.parent.id : null },
        warnings: warnings.length ? warnings : undefined
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      if (unfinished) {
        try {
          unfinished.node.remove();
          errorMsg += ' (the copy was removed again)';
        } catch (removeError) {
          errorMsg += ' (the unfinished copy, ' + unfinished.id + ", couldn't be removed)";
        }
      }
      console.error('🌉 [Desktop Bridge] Clone node error:', errorMsg);
      figma.ui.postMessage({
        type: 'CLONE_NODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // DELETE_NODE - Delete a node
  // ============================================================================
  async function handleDeleteNode(msg) {
    // From when the window sent it: it can have waited behind a long command.
    var started = msg.sentAt || Date.now();
    var gone = []; // the components that were deleted, as the reply lists them
    try {
      console.log('🌉 [Desktop Bridge] Deleting node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      // Figma can't delete these two. Refused before any component goes for nothing.
      if (node.type === 'DOCUMENT') throw new Error("The whole document can't be deleted, so nothing was.");
      var deletedInfo = { id: node.id, name: node.name };

      // Deleting what holds a component turns its instances into plain frames, on
      // every page. Deleting the component itself doesn't, so those go first (#76).
      var held = [];
      if (node.type !== 'COMPONENT' && node.type !== 'COMPONENT_SET' && typeof node.findAllWithCriteria === 'function') {
        // Layers on a page that isn't loaded can't be searched.
        var searchFailed = function(error) {
          return new Error('Nothing was deleted, because looking for main components in "' + node.name + '" failed: ' + (error && error.message ? error.message : String(error)));
        };
        // One that can't say what it's in is in a slot that this run has read, so its
        // page is loaded.
        var page = isCutOff(node) ? null : pageOf(node);
        try { if (page) await page.loadAsync(); } catch (loadError) { throw searchFailed(loadError); }
        if (isDeletedNode(node)) throw deletedNodeError(msg.nodeId);
        if (node.type === 'PAGE' && !node.isPageDivider && figma.root.children.filter(function(p) { return !p.isPageDivider; }).length === 1) {
          throw new Error('"' + node.name + '" is the only page in the file, and Figma needs one, so nothing was deleted.');
        }
        if (node.id === figma.currentPage.id) {
          throw new Error('"' + node.name + '" is the page in view, which Figma can\'t delete, so nothing was deleted. Open another page first: figma.setCurrentPageAsync(page) in figma_execute does that.');
        }
        try {
          held = node.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] });
        } catch (searchError) { throw searchFailed(searchError); }
        // A set goes as a whole, so its variants aren't listed.
        held = held.filter(function(found) { return !isVariant(found); });
      }
      if (held.length && msg.deleteComponents !== true) {
        var MAX_NAMED = 50;
        var named = held.slice(0, MAX_NAMED).map(function(component) { return '"' + component.name + '" (' + component.id + ')'; }).join(', ');
        if (held.length > MAX_NAMED) named += ' and ' + (held.length - MAX_NAMED) + ' more';
        throw new Error('"' + node.name + '" (' + node.type + ') holds ' + (held.length === 1 ? 'a main component' : held.length + ' main components') + ': ' + named +
          '. Nothing was deleted, because deleting it with them inside turns their instances into plain frames, on every page. Move them out first, or pass deleteComponents: true to delete them too: they go first, so their instances stay instances.');
      }
      // The window gives up after 60 s and reports a failure, so nothing may go after that.
      if (Date.now() - started > 55000) {
        throw new Error('"' + node.name + '" wasn\'t deleted: loading its page, or the command before this one, took too long. Try again.');
      }

      held.forEach(function(component) {
        var info = { id: component.id, name: component.name, type: component.type };
        component.remove();
        gone.push(info);
      });
      // A group goes by itself with the last layer in it. Figma can go on saying
      // that such a node is there until a call on it throws.
      try {
        if (!isDeletedNode(node)) node.remove();
      } catch (removeError) {
        if (!isDeletedNode(node)) throw removeError;
      }
      if (gone.length) deletedInfo.components = gone;

      console.log('🌉 [Desktop Bridge] Node deleted');

      figma.ui.postMessage({
        type: 'DELETE_NODE_RESULT',
        requestId: msg.requestId,
        success: true,
        deleted: deletedInfo
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      if (gone.length) {
        errorMsg = 'Only partly deleted. These components are gone: ' +
          gone.map(function(component) { return '"' + component.name + '" (' + component.id + ')'; }).join(', ') +
          '. The rest is still there, because this failed: ' + errorMsg + '. One undo in Figma brings them back.';
      }
      console.error('🌉 [Desktop Bridge] Delete node error:', errorMsg);
      figma.ui.postMessage({
        type: 'DELETE_NODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // RENAME_NODE - Rename a node
  // ============================================================================
  async function handleRenameNode(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Renaming node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      var oldName = node.name;
      node.name = msg.newName;

      console.log('🌉 [Desktop Bridge] Node renamed from "' + oldName + '" to "' + msg.newName + '"');

      var renamed = { id: node.id, name: node.name, oldName: oldName };
      // Renaming a main component's slot renames its property, so its key changes.
      try {
        var slotKey = slotKeyOf(node);
        if (slotKey) renamed.propertyKey = slotKey;
      } catch (e) { /* left out: the rename is done */ }

      figma.ui.postMessage({
        type: 'RENAME_NODE_RESULT',
        requestId: msg.requestId,
        success: true,
        node: renamed
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Rename node error:', errorMsg);
      figma.ui.postMessage({
        type: 'RENAME_NODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SET_TEXT_CONTENT - Set text on a text node
  // ============================================================================
  async function handleSetTextContent(msg) {
    var changed = [];
    var partsLost = [];
    var stylesBefore = [];
    var variablesBefore = [];
    try {
      console.log('🌉 [Desktop Bridge] Setting text content on node:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (node.type !== 'TEXT') {
        throw new Error('Node must be a TEXT node. Got: ' + node.type);
      }

      var before = textState(node);
      var fallbacks = [];
      var fontOf = await loadTextFonts(node, msg.fontFamily, msg.fontStyle, fallbacks);
      stylesBefore = await textStylesOn(node);
      variablesBefore = await textVariablesOn(node);

      // Nothing is awaited from here on, so no edit can come in between. One
      // that came in until now stays.
      if (isDeletedNode(node)) throw deletedNodeError(msg.nodeId);
      if (textState(node) !== before) throw new Error(TEXT_CHANGED);

      var firstFont = textParts(node)[0].fontName;
      // The font goes first: that way a text in a font this computer lacks can
      // be given another one.
      formatParts(node, 'fontName', fontOf, sameFont, changed, 'font');
      // Its own characters, given back, are no change, whatever line breaks they have.
      var text = msg.text === node.characters ? msg.text : msg.text.replace(/\r\n/g, '\n');
      if (node.characters !== text) {
        var textBefore = node.characters;
        var hadParts = hasParts(node, msg.fontSize !== undefined);
        node.characters = text;
        if (node.characters === textBefore) {
          throw new Error('Figma left the text as it was. When a property of an instance sets this text, use figma_set_instance_properties.');
        }
        changed.push('text');
        if (hadParts) partsLost.push("Parts of the old text looked different, such as a bold word or a link. The new text has the look of the old one's first character all through.");
      }
      if (msg.fontSize !== undefined) formatParts(node, 'fontSize', function() { return msg.fontSize; }, sameSize, changed, 'size');

      var fonts = [];
      var fontSizes = [];
      textParts(node).forEach(function(part) {
        if (!fonts.some(function(font) { return sameFont(font, part.fontName); })) fonts.push({ family: part.fontName.family, style: part.fontName.style });
        if (fontSizes.indexOf(part.fontSize) === -1) fontSizes.push(part.fontSize);
      });
      // New text looks like the first part of the old one, so the other parts' fonts are gone.
      var warnings = fallbacks.filter(function(fallback) {
        return changed.indexOf('text') === -1 || sameFont(fallback.from, firstFont);
      }).map(function(fallback) { return fallback.text; }).filter(function(text, i, all) {
        return all.indexOf(text) === i;
      }).concat(partsLost, lostStyles(node, stylesBefore), lostVariables(node, variablesBefore));

      console.log('🌉 [Desktop Bridge] Text content set');

      figma.ui.postMessage({
        type: 'SET_TEXT_CONTENT_RESULT',
        requestId: msg.requestId,
        success: true,
        node: { id: node.id, name: node.name, characters: node.characters, fonts: fonts, fontSizes: fontSizes, changed: changed },
        warnings: warnings.length ? warnings : undefined
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      if (changed.length) {
        var had = ['The ' + changed.join(' and ') + ' had already changed, at least in part.'];
        // Reading the text can be what failed, and the reply has to go out.
        try { had = had.concat(partsLost, lostStyles(node, stylesBefore), lostVariables(node, variablesBefore)); } catch (e) { /* the first sentence will do */ }
        errorMsg += ' (' + had.join(' ') + ')';
      }
      console.error('🌉 [Desktop Bridge] Set text content error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_TEXT_CONTENT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // CREATE_CHILD_NODE - Create a new child node
  // ============================================================================
  async function handleCreateChildNode(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Creating child node of type:', msg.nodeType);

      var parentLookup = await getLiveNodeAsync(msg.parentId);
      if (parentLookup.deleted) throw deletedNodeError(msg.parentId);
      var parent = parentLookup.node;
      if (!parent) {
        throw new Error('Parent node not found: ' + msg.parentId);
      }

      if (!('appendChild' in parent)) {
        throw new Error('Parent node type ' + parent.type + ' does not support children');
      }

      var newNode;
      var props = msg.properties || {};

      switch (msg.nodeType) {
        case 'RECTANGLE':
          newNode = figma.createRectangle();
          break;
        case 'ELLIPSE':
          newNode = figma.createEllipse();
          break;
        case 'FRAME':
          newNode = figma.createFrame();
          break;
        case 'TEXT':
          newNode = figma.createText();
          // Load default font
          await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
          newNode.fontName = { family: 'Inter', style: 'Regular' };
          if (props.text) {
            newNode.characters = props.text;
          }
          break;
        case 'LINE':
          newNode = figma.createLine();
          break;
        case 'POLYGON':
          newNode = figma.createPolygon();
          break;
        case 'STAR':
          newNode = figma.createStar();
          break;
        case 'VECTOR':
          newNode = figma.createVector();
          break;
        default:
          throw new Error('Unsupported node type: ' + msg.nodeType);
      }

      // Apply common properties
      if (props.name) newNode.name = props.name;
      if (props.x !== undefined) newNode.x = props.x;
      if (props.y !== undefined) newNode.y = props.y;
      if (props.width !== undefined || props.height !== undefined) {
        // An empty text is 0 wide, and resize() refuses that. With only a height it's
        // a fixed box, so text it gets later has to fit: 100 is what other layers start with.
        var resizeWidth = props.width !== undefined ? props.width : newNode.width || 100;
        var resizeHeight = props.height !== undefined ? props.height : newNode.height;
        newNode.resize(resizeWidth, resizeHeight);
        // Text given only a width grows with what's in it. With a height, it's a fixed box.
        if (msg.nodeType === 'TEXT') newNode.textAutoResize = props.height === undefined ? 'HEIGHT' : 'NONE';
      }

      // Apply fills if specified
      if (props.fills) {
        var processedFills = props.fills.map(function(fill) {
          if (fill.type === 'SOLID' && typeof fill.color === 'string') {
            var rgb = hexToFigmaRGB(fill.color);
            return {
              type: 'SOLID',
              color: { r: rgb.r, g: rgb.g, b: rgb.b },
              opacity: rgb.a !== undefined ? rgb.a : 1
            };
          }
          return fill;
        });
        newNode.fills = processedFills;
      }

      // Add to parent
      parent.appendChild(newNode);

      console.log('🌉 [Desktop Bridge] Child node created:', newNode.id);

      figma.ui.postMessage({
        type: 'CREATE_CHILD_NODE_RESULT',
        requestId: msg.requestId,
        success: true,
        node: {
          id: newNode.id,
          name: newNode.name,
          type: newNode.type,
          x: newNode.x,
          y: newNode.y,
          width: newNode.width,
          height: newNode.height
        }
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      // figma.createX() lands the node on the page immediately; a throw from
      // font load / resize / fills / appendChild would otherwise strand it.
      var childRemoved = false;
      if (typeof newNode !== 'undefined' && newNode) {
        try { newNode.remove(); childRemoved = true; } catch (removeErr) {}
      }
      console.error('🌉 [Desktop Bridge] Create child node error:', errorMsg);
      figma.ui.postMessage({
        type: 'CREATE_CHILD_NODE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg + (childRemoved ? ' (partially-created node was removed)' : '')
      });
    }
  }

  // ============================================================================
  // CAPTURE_SCREENSHOT - Capture node screenshot using plugin exportAsync
  // This captures the CURRENT plugin runtime state (not remote state like the REST API)
  // ============================================================================
  async function handleCaptureScreenshot(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Capturing screenshot for node:', msg.nodeId);

      var node = msg.nodeId ? await lookUpNodeAsync(msg.nodeId) : figma.currentPage;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      // Verify node supports export
      if (!('exportAsync' in node)) {
        throw new Error('Node type ' + node.type + ' does not support export');
      }

      // Configure export settings — AI-optimized defaults (PNG 1x)
      var format = msg.format || 'PNG';
      var scale = msg.scale || 1;

      // AI vision cap: Claude API resizes images to 1568px on the longest side
      // before processing, so exporting larger just wastes bandwidth and tokens.
      var AI_MAX_DIMENSION = 1568;
      var nodeWidth = 0;
      var nodeHeight = 0;

      if (node.type === 'PAGE') {
        // Pages don't have fixed dimensions — calculate from visible children
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (var i = 0; i < node.children.length; i++) {
          var child = node.children[i];
          if (child.visible !== false && 'absoluteBoundingBox' in child && child.absoluteBoundingBox) {
            var bb = child.absoluteBoundingBox;
            minX = Math.min(minX, bb.x);
            minY = Math.min(minY, bb.y);
            maxX = Math.max(maxX, bb.x + bb.width);
            maxY = Math.max(maxY, bb.y + bb.height);
          }
        }
        if (minX !== Infinity) {
          nodeWidth = maxX - minX;
          nodeHeight = maxY - minY;
        }
      } else if ('width' in node && 'height' in node) {
        nodeWidth = node.width;
        nodeHeight = node.height;
      }

      // Cap scale so the longest exported side doesn't exceed the AI processing ceiling
      if (nodeWidth > 0 && nodeHeight > 0) {
        var longestSide = Math.max(nodeWidth, nodeHeight);
        var exportedLongest = longestSide * scale;
        if (exportedLongest > AI_MAX_DIMENSION) {
          var cappedScale = AI_MAX_DIMENSION / longestSide;
          console.log('🌉 [Desktop Bridge] Capping scale from', scale, 'to', cappedScale.toFixed(3),
            '(node ' + Math.round(longestSide) + 'px, cap ' + AI_MAX_DIMENSION + 'px)');
          scale = cappedScale;
        }
      }

      // Analyze node content to recommend optimal format
      var imageCount = 0;
      var gradientCount = 0;
      var textCount = 0;
      var vectorCount = 0;
      var maxDepth = 3; // Don't recurse too deep — top-level composition is enough

      function analyzeContent(n, depth) {
        if (depth > maxDepth) return;
        if (n.type === 'TEXT') { textCount++; return; }
        if (n.type === 'VECTOR' || n.type === 'LINE' || n.type === 'STAR' ||
            n.type === 'POLYGON' || n.type === 'ELLIPSE' || n.type === 'BOOLEAN_OPERATION') {
          vectorCount++; return;
        }
        // Check fills for images and gradients
        if ('fills' in n && Array.isArray(n.fills)) {
          for (var f = 0; f < n.fills.length; f++) {
            var fill = n.fills[f];
            if (fill.visible === false) continue;
            if (fill.type === 'IMAGE') imageCount++;
            if (fill.type === 'GRADIENT_LINEAR' || fill.type === 'GRADIENT_RADIAL' ||
                fill.type === 'GRADIENT_ANGULAR' || fill.type === 'GRADIENT_DIAMOND') gradientCount++;
          }
        }
        // Recurse into children
        if ('children' in n) {
          liveChildren(n).forEach(function(child) {
            if (child.visible !== false) analyzeContent(child, depth + 1);
          });
        }
      }
      analyzeContent(node, 0);

      var totalElements = imageCount + gradientCount + textCount + vectorCount;
      var photoHeavy = totalElements > 0 && (imageCount + gradientCount) / totalElements > 0.5;
      var adviceParts = [];

      // Format advice
      if (photoHeavy) {
        adviceParts.push('Image/gradient-heavy content — try format: "JPG" for smaller file.');
      }

      // Scale capping advice
      if (scale < (msg.scale || 1)) {
        adviceParts.push('Scale capped from ' + (msg.scale || 1) + 'x to ' +
          scale.toFixed(2) + 'x (AI vision max: 1568px).');
      }

      // Scope advice for full-page captures with heavy downscaling
      if (node.type === 'PAGE' && scale < 0.5) {
        adviceParts.push('Full-page capture at ' + scale.toFixed(2) +
          'x — text may be unreadable. Pass a nodeId to target a specific frame or component.');
      }

      var formatAdvice = adviceParts.join(' ');

      var exportSettings = {
        format: format,
        constraint: { type: 'SCALE', value: scale }
      };

      // Figma exports a blank image, not an error, for a layer that isn't drawn
      // (#78). Its render bounds say so, whatever hides it. A section has none
      // to read, and a slice, which exports what's behind it, never has any, so
      // for those the walk up decides.
      var hiddenBy = node;
      while (hiddenBy && hiddenBy.visible !== false && hiddenBy.opacity !== 0) hiddenBy = parentOf(hiddenBy);
      var isBlank = 'absoluteRenderBounds' in node && node.type !== 'SLICE'
        ? node.absoluteRenderBounds === null
        : !!hiddenBy;
      var warnings;
      if (isBlank) {
        var label = '"' + node.name + '" (' + node.id + ')';
        if (!hiddenBy) {
          warnings = ['Figma draws nothing for ' + label + ', so the image may be blank.'];
        } else {
          var why = hiddenBy.visible === false ? 'is hidden' : 'has 0 opacity';
          if (hiddenBy !== node) why = 'is inside "' + hiddenBy.name + '" (' + hiddenBy.id + '), which ' + why;
          warnings = [label + ' ' + why + ', so the image is blank.'];
        }
      }

      // Export the node
      var bytes = await node.exportAsync(exportSettings);

      // Convert to base64
      var base64 = figma.base64Encode(bytes);

      // Get node bounds for context
      var bounds = null;
      if ('absoluteBoundingBox' in node) {
        bounds = node.absoluteBoundingBox;
      }

      console.log('🌉 [Desktop Bridge] Screenshot captured:', bytes.length, 'bytes (' + format + ' @ ' + scale.toFixed(2) + 'x)');

      figma.ui.postMessage({
        type: 'CAPTURE_SCREENSHOT_RESULT',
        requestId: msg.requestId,
        success: true,
        image: {
          base64: base64,
          format: format,
          scale: scale,
          byteLength: bytes.length,
          node: {
            id: node.id,
            name: node.name,
            type: node.type
          },
          bounds: bounds,
          formatAdvice: formatAdvice
        },
        warnings: warnings
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Screenshot capture error:', errorMsg);
      figma.ui.postMessage({
        type: 'CAPTURE_SCREENSHOT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // GET_FILE_INFO - Report which file this plugin instance is running in
  // Used by WebSocket bridge to identify the connected file
  // ============================================================================
  async function handleGetFileInfo(msg) {
    try {
      // The selection is a bonus: this reply is the connection handshake, so
      // a selection that can't be read must not stop the file from connecting.
      var selectionSnapshot = null;
      try {
        selectionSnapshot = getSelectionSnapshot();
      } catch (selectionError) {
        selectionSnapshot = null;
      }
      var fileInfoReply = {
        fileName: figma.root.name,
        fileKey: figma.fileKey || null,
        currentPage: figma.currentPage.name,
        currentPageId: figma.currentPage.id,
        selectionCount: selectionSnapshot ? selectionSnapshot.count : 0,
        pluginVersion: PLUGIN_VERSION,
        forkPluginRevision: FORK_PLUGIN_REVISION,
        editorType: __editorType
      };
      if (selectionSnapshot) {
        // Full snapshot so the server knows the selection on connect, not
        // only after the next selectionchange event.
        fileInfoReply.selection = selectionSnapshot;
      }
      figma.ui.postMessage({
        type: 'GET_FILE_INFO_RESULT',
        requestId: msg.requestId,
        success: true,
        fileInfo: fileInfoReply
      });
    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      figma.ui.postMessage({
        type: 'GET_FILE_INFO_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // RESIZE_UI - Dynamically resize the plugin window (e.g., toggling the plugin's expanded panel)
  // ============================================================================
  async function handleResizeUi(msg) {
    figma.ui.resize(msg.width || 240, msg.height || 68);
  }

  // ============================================================================
  // GET_UI_PREFS / SET_UI_PREFS - Whether the window is minimized, kept in
  // figma.clientStorage (per user, across files and restarts). 'uiMinimized'
  // is the plugin's only stored key. A read error answers "not minimized";
  // a write error is only logged. Neither message is a bridge command.
  // ============================================================================
  async function handleGetUiPrefs(msg) {
    var storedMinimized = false;
    try {
      storedMinimized = (await figma.clientStorage.getAsync('uiMinimized')) === true;
    } catch (error) {
      storedMinimized = false;
      console.warn('🌉 [Desktop Bridge] Could not read the window setting:', error && error.message ? error.message : String(error));
    }
    figma.ui.postMessage({ type: 'UI_PREFS', minimized: storedMinimized });
  }

  async function handleSetUiPrefs(msg) {
    try {
      await figma.clientStorage.setAsync('uiMinimized', msg.minimized === true);
    } catch (error) {
      console.warn('🌉 [Desktop Bridge] Could not save the window setting:', error && error.message ? error.message : String(error));
    }
  }

  // ============================================================================
  // RELOAD_UI - Reload the plugin UI iframe (re-establishes WebSocket connection)
  // Uses figma.showUI(__html__) to reload without restarting code.js
  // ============================================================================
  async function handleReloadUi(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Reloading plugin UI');
      figma.ui.postMessage({
        type: 'RELOAD_UI_RESULT',
        requestId: msg.requestId,
        success: true
      });
      // Short delay to let the response message be sent before reload
      setTimeout(function() {
        figma.showUI(__html__, { width: 240, height: 68, visible: true, themeColors: true });
      }, 100);
    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      figma.ui.postMessage({
        type: 'RELOAD_UI_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // SET_INSTANCE_PROPERTIES - Update component properties on an instance
  // Uses instance.setProperties() to update TEXT, BOOLEAN, INSTANCE_SWAP, VARIANT
  // ============================================================================
  async function handleSetInstanceProperties(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Setting instance properties on:', msg.nodeId);

      var nodeLookup = await getLiveNodeAsync(msg.nodeId);
      if (nodeLookup.deleted) throw deletedNodeError(msg.nodeId);
      var node = nodeLookup.node;
      if (!node) {
        throw new Error('Node not found: ' + msg.nodeId);
      }

      if (node.type !== 'INSTANCE') {
        throw new Error('Node must be an INSTANCE. Got: ' + node.type);
      }

      // Load main component first (required for documentAccess: dynamic-page)
      await node.getMainComponentAsync();

      // Get current properties for reference
      var currentProps = node.componentProperties;
      console.log('🌉 [Desktop Bridge] Current properties:', JSON.stringify(Object.keys(currentProps)));

      // Build the properties object
      // Note: TEXT, BOOLEAN, INSTANCE_SWAP properties use the format "PropertyName#nodeId"
      // VARIANT properties use just "PropertyName"
      var propsToSet = {};
      var propUpdates = msg.properties || {};
      var propWarnings = [];
      var hasTextProp = false;

      for (var propName in propUpdates) {
        if (!propUpdates.hasOwnProperty(propName)) continue;
        var newValue = propUpdates[propName];
        var resolvedName = resolvePropertyName(currentProps, propName);

        if (resolvedName !== null) {
          propsToSet[resolvedName] = newValue;
          if (currentProps[resolvedName] && currentProps[resolvedName].type === 'TEXT') {
            hasTextProp = true;
          }
          console.log('🌉 [Desktop Bridge] Setting property:', resolvedName, '=', newValue);
        } else {
          console.warn('🌉 [Desktop Bridge] Property not found:', propName, '- Available:', Object.keys(currentProps).join(', '));
          propWarnings.push('property "' + propName + '" not found; available: ' + Object.keys(currentProps).join(', '));
        }
      }

      if (Object.keys(propsToSet).length === 0) {
        throw new Error('No valid properties to set. Available properties: ' + Object.keys(currentProps).join(', '));
      }

      // Pre-load fonts before applying TEXT-property values. Mutating text
      // content in dynamic-page mode throws unless fonts are already loaded.
      if (hasTextProp) {
        await loadFontsForNode(node);
      }

      // Apply the properties
      node.setProperties(propsToSet);

      // Get updated properties
      var updatedProps = node.componentProperties;

      console.log('🌉 [Desktop Bridge] Instance properties updated');

      var updated = {
        id: node.id,
        name: node.name,
        componentId: undefined,
        propertiesSet: Object.keys(propsToSet),
        currentProperties: Object.keys(updatedProps).reduce(function(acc, key) {
          acc[key] = {
            type: updatedProps[key].type,
            value: updatedProps[key].value
          };
          return acc;
        }, {})
      };
      // Setting a variant property moves the instance to another main component
      // (#66), so it's asked for again. The change is done by now: if Figma
      // can't say, the ID is left out.
      try {
        var mainComponent = await node.getMainComponentAsync();
        updated.componentId = mainComponent ? mainComponent.id : null;
      } catch (e) { /* left out */ }

      figma.ui.postMessage({
        type: 'SET_INSTANCE_PROPERTIES_RESULT',
        requestId: msg.requestId,
        success: true,
        instance: updated,
        warnings: propWarnings.length ? propWarnings : undefined
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Set instance properties error:', errorMsg);
      figma.ui.postMessage({
        type: 'SET_INSTANCE_PROPERTIES_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // LINT_DESIGN - Accessibility and design quality checks on node tree
  // ============================================================================
  async function handleLintDesign(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Running design lint...');

      // ---- Helper functions ----

      // sRGB linearization
      function lintLinearize(c) {
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      }

      // Relative luminance (r, g, b in 0-1 range)
      function lintLuminance(r, g, b) {
        return 0.2126 * lintLinearize(r) + 0.7152 * lintLinearize(g) + 0.0722 * lintLinearize(b);
      }

      // Contrast ratio between two colors (each r, g, b in 0-1)
      function lintContrastRatio(r1, g1, b1, r2, g2, b2) {
        var l1 = lintLuminance(r1, g1, b1);
        var l2 = lintLuminance(r2, g2, b2);
        var lighter = Math.max(l1, l2);
        var darker = Math.min(l1, l2);
        return (lighter + 0.05) / (darker + 0.05);
      }

      // Convert 0-1 RGB to hex string
      function lintRgbToHex(r, g, b) {
        var rr = Math.round(r * 255).toString(16);
        var gg = Math.round(g * 255).toString(16);
        var bb = Math.round(b * 255).toString(16);
        if (rr.length === 1) rr = '0' + rr;
        if (gg.length === 1) gg = '0' + gg;
        if (bb.length === 1) bb = '0' + bb;
        return '#' + rr.toUpperCase() + gg.toUpperCase() + bb.toUpperCase();
      }

      // Effective alpha of a paint: paint opacity x color alpha.
      function lintPaintAlpha(p) {
        var o = (p && p.opacity !== undefined) ? p.opacity : 1;
        var a = (p && p.color && p.color.a !== undefined) ? p.color.a : 1;
        return o * a;
      }

      // Walk up ancestors to find nearest solid fill background color
      function lintGetEffectiveBg(node) {
        var current = parentOf(node);
        while (current) {
          try {
            if (current.fills && current.fills.length > 0) {
              // Iterate reverse (last = topmost visible fill in Figma's stack)
              for (var fi = current.fills.length - 1; fi >= 0; fi--) {
                var fill = current.fills[fi];
                // A transparent fill (0% opacity) paints nothing; keep looking up.
                if (fill.type === 'SOLID' && fill.visible !== false && lintPaintAlpha(fill) >= 0.1) {
                  var opacity = (fill.opacity !== undefined) ? fill.opacity : 1;
                  return { r: fill.color.r, g: fill.color.g, b: fill.color.b, opacity: opacity };
                }
              }
            }
          } catch (e) {
            // Slot sublayer — skip
          }
          current = parentOf(current);
        }
        // Default to white if no bg found
        return { r: 1, g: 1, b: 1, opacity: 1 };
      }

      // Check if text qualifies as "large" per WCAG (18pt=24px regular, 14pt≈18.66px bold 700+)
      function lintIsLargeText(fontSize, fontWeight) {
        if (fontSize >= 24) return true;
        // A mixed weight isn't a number, so it doesn't count as bold.
        return fontSize >= Math.fround(18.66) && typeof fontWeight === 'number' && fontWeight >= 700;
      }

      // Line/paragraph SPACING only affects readability when text actually renders on
      // 2+ lines (or 2+ paragraphs). Single-line labels, buttons, inputs and headings
      // gain nothing from a 1.5 line height, so flagging them is false-positive noise.
      // (WCAG 1.4.12 conformance is a code concern — whether spacing overrides break
      // layout — not something a design's spacing value can prove. These stay best-practice.)
      function textRendersMultipleLines(node, effectiveLh) {
        try {
          var chars = (typeof node.characters === 'string') ? node.characters : '';
          // \n = paragraph break; U+2028 = line break (shift-enter) within a Figma paragraph
          var LINE_SEP = String.fromCharCode(0x2028);
          if (chars.indexOf(String.fromCharCode(10)) !== -1 || chars.indexOf(LINE_SEP) !== -1) return true;
          // WIDTH_AND_HEIGHT auto-resize grows horizontally and never wraps on its own
          if (node.textAutoResize === 'WIDTH_AND_HEIGHT') return false;
          if (effectiveLh && typeof node.height === 'number' && node.height > 0) {
            return (node.height / effectiveLh) >= 1.6; // ≈ 2+ rendered lines
          }
        } catch (e) { /* mixed/slot — treat as single line */ }
        return false;
      }

      function textHasMultipleParagraphs(node) {
        try {
          var chars = (typeof node.characters === 'string') ? node.characters : '';
          return chars.indexOf('\n') !== -1; // \n = paragraph separator in Figma text
        } catch (e) { /* ignore */ }
        return false;
      }

      // ---- Rule configuration ----
      var allRuleIds = [
        'wcag-contrast', 'wcag-text-size', 'wcag-target-size', 'wcag-line-height',
        'wcag-non-text-contrast', 'wcag-color-only', 'wcag-focus-indicator',
        'wcag-letter-spacing', 'wcag-paragraph-spacing', 'wcag-image-alt',
        'wcag-heading-hierarchy', 'wcag-reflow', 'wcag-reading-order',
        'wcag-disabled-no-context', 'token-misuse',
        'hardcoded-color', 'no-text-style', 'default-name', 'detached-component',
        'no-autolayout', 'empty-container',
        'hardcoded-stroke-color', 'unbound-dimension'
      ];

      var ruleGroups = {
        'all': allRuleIds,
        // 'wcag' = genuine WCAG conformance criteria only. Readability "best practice"
        // checks (text size, line/letter/paragraph spacing) live in 'best-practice' so a
        // conformance audit (rules: ['wcag']) is not polluted by non-normative hints.
        // In particular, WCAG 1.4.12 Text Spacing is a "support user overrides without
        // breaking" criterion — NOT a requirement to ship specific spacing values — so a
        // sub-1.5 line height is not a conformance failure (see 'best-practice' below).
        'wcag': [
          'wcag-contrast', 'wcag-target-size',
          'wcag-non-text-contrast', 'wcag-color-only', 'wcag-focus-indicator',
          'wcag-image-alt', 'wcag-heading-hierarchy', 'wcag-reflow', 'wcag-reading-order'
        ],
        // Readability best practices — useful hints, NOT WCAG conformance failures.
        // Opt in with rules: ['best-practice'] (or ['all']); excluded from the default set.
        // 'wcag-disabled-no-context' is a documentation hint for component sets: a
        // library variant can't know WHY a control is disabled (only the screen using it
        // can), and native `disabled` conforms to WCAG. So it's a best practice, not AA.
        'best-practice': [
          'wcag-text-size', 'wcag-line-height', 'wcag-letter-spacing', 'wcag-paragraph-spacing',
          'wcag-disabled-no-context'
        ],
        'design-system': ['hardcoded-color', 'no-text-style', 'default-name', 'detached-component', 'token-misuse'],
        'layout': ['no-autolayout', 'empty-container']
        // 'hardcoded-stroke-color' and 'unbound-dimension' are in 'all' alone: a file
        // without spacing or border variables would get a finding on most layers.
      };

      var severityMap = {
        'wcag-contrast': 'critical',
        'wcag-target-size': 'critical',
        'wcag-non-text-contrast': 'critical',
        'wcag-color-only': 'critical',
        'wcag-focus-indicator': 'critical',
        'wcag-text-size': 'warning',
        'wcag-letter-spacing': 'warning',
        'wcag-image-alt': 'warning',
        'wcag-heading-hierarchy': 'warning',
        'wcag-reflow': 'warning',
        'wcag-reading-order': 'warning',
        'wcag-disabled-no-context': 'info',
        'wcag-line-height': 'info',
        'wcag-paragraph-spacing': 'info',
        'token-misuse': 'warning',
        'hardcoded-color': 'warning',
        'no-text-style': 'warning',
        'default-name': 'warning',
        'detached-component': 'warning',
        'no-autolayout': 'warning',
        'empty-container': 'info',
        'hardcoded-stroke-color': 'warning',
        'unbound-dimension': 'warning'
      };

      // WCAG conformance level per rule — lets teams filter by target level (AA vs AAA)
      var wcagLevelMap = {
        'wcag-contrast': 'aa',           // 1.4.3 Contrast (Minimum) — Level AA
        'wcag-target-size': 'aa',        // 2.5.8 Target Size (Minimum) — Level AA
        'wcag-non-text-contrast': 'aa',  // 1.4.11 Non-text Contrast — Level AA
        'wcag-color-only': 'a',          // 1.4.1 Use of Color — Level A
        'wcag-focus-indicator': 'aa',    // 2.4.7 Focus Visible — Level AA
        'wcag-text-size': 'best-practice', // Not actually 1.4.4; 12px minimum is a readability best practice
        'wcag-line-height': 'best-practice', // 1.4.12 is about supporting user overrides, not requiring specific values
        'wcag-letter-spacing': 'best-practice', // Negative spacing actively harms readability
        'wcag-paragraph-spacing': 'best-practice', // 1.4.12 is about supporting user overrides
        'wcag-image-alt': 'a',           // 1.1.1 Non-text Content — Level A
        'wcag-heading-hierarchy': 'a',   // 1.3.1 Info and Relationships — Level A
        'wcag-reflow': 'aa',            // 1.4.10 Reflow — Level AA
        'wcag-reading-order': 'a',       // 1.3.2 Meaningful Sequence — Level A
        'wcag-disabled-no-context': 'best-practice', // documentation hint; native disabled conforms
        'token-misuse': 'design-system',
        'hardcoded-color': 'design-system',
        'no-text-style': 'design-system',
        'default-name': 'design-system',
        'detached-component': 'design-system',
        'no-autolayout': 'design-system',
        'empty-container': 'design-system',
        'hardcoded-stroke-color': 'design-system',
        'unbound-dimension': 'design-system'
      };

      var ruleDescriptions = {
        'wcag-contrast': 'Text does not meet WCAG AA contrast ratio (4.5:1 normal, 3:1 large text ≥24px or ≥18.66px bold). Best practice: always target 4.5:1, especially in dark mode.',
        'wcag-text-size': 'Text size is below 12px — readability best practice. Note: WCAG 1.4.4 requires supporting 200% text-only zoom (use rem/em units), not a specific minimum size.',
        'wcag-target-size': 'Interactive element is smaller than 24x24px minimum target size (WCAG 2.5.8)',
        'wcag-line-height': 'Multi-line body text has line height below 1.5x font size — a readability best practice (only flagged on text that wraps to 2+ lines; single-line labels, buttons and headings are exempt). NOT a WCAG failure: 1.4.12 requires content to survive a user overriding line height to 1.5x without loss of content, which is verified in code, not by the default value in the design.',
        'wcag-non-text-contrast': 'UI component or graphical object does not meet 3:1 contrast ratio against adjacent color. Also applies to borders and chart elements against adjacent elements (WCAG 1.4.11)',
        'wcag-color-only': 'Information is conveyed only through color change (e.g., error state uses red border without an error message or icon). Color can supplement but must not be the sole indicator (WCAG 1.4.1)',
        'wcag-focus-indicator': 'Interactive component is missing a focus/focused variant or the focus indicator is insufficient. A visible focus state is critical — without it, keyboard users cannot navigate the interface (WCAG 2.4.7)',
        'wcag-letter-spacing': 'Negative letter spacing (tighter than default) harms readability — a best-practice hint, not a WCAG failure. WCAG 1.4.12 is about supporting user-overridden spacing without loss of content (verified in code), not the default tracking in the design.',
        'wcag-paragraph-spacing': 'Multi-paragraph text has paragraph spacing below 2x font size — a readability best practice (only flagged when a text node has 2+ paragraphs). NOT a WCAG failure: 1.4.12 requires content to survive a user overriding paragraph spacing to 2x without loss of content, verified in code, not by the default value in the design.',
        'wcag-image-alt': 'Image or image fill has no description annotation for alternative text. All images need alt text; decorative images should be explicitly marked as decorative. Graphs and charts also need long descriptions (e.g., a data table) (WCAG 1.1.1)',
        'wcag-heading-hierarchy': 'Heading levels skip a level (e.g., H1 followed by H3). Use H1 through H6 sequentially without skipping levels (WCAG 1.3.1)',
        'wcag-reflow': 'Frame uses fixed positioning without auto-layout. Content must support 400% zoom on 1280px viewport (equivalent to 320px minimum width) without horizontal scrolling or loss of content (WCAG 1.4.10)',
        'wcag-reading-order': 'Visual position of elements does not match layer order. Keyboard navigation and screen reader order must follow a logical sequence (WCAG 1.3.2)',
        'wcag-disabled-no-context': 'Component set has disabled variants but its description gives no guidance on telling users why a control is disabled (helper text or a tooltip where it is used). Best practice, not a WCAG failure.',
        'token-misuse': 'A color variable\'s name says one role and the layer uses it for another: a background, surface or container variable as a text fill, or a text or foreground variable as a frame\'s background. The role is read from words anywhere in the name (tokenRoles sets the words). This may cause contrast issues and indicates a misbound token.',
        'hardcoded-color': 'Fill color is not bound to a variable or style',
        'no-text-style': 'Text node is not using a text style',
        'default-name': 'Node has a default Figma name (e.g., "Frame 1")',
        'detached-component': 'Frame uses component naming convention but is not a component or instance',
        'no-autolayout': 'Frame with multiple children does not use auto-layout',
        'empty-container': 'Frame has no children',
        'hardcoded-stroke-color': 'Stroke color is not bound to a variable or style',
        'unbound-dimension': 'Padding, item spacing, corner radius or stroke weight is a typed-in number, not bound to a variable. values has each one.'
      };

      var defaultNameRegex = /^(Frame|Rectangle|Ellipse|Line|Text|Group|Component|Instance|Vector|Polygon|Star|Section)(\s+\d+)?$/;
      // Whole words only ("tab" must not match "table"); camelCase is split first
      // so "IconButton" / "TextInput" still count.
      var interactiveNameRegex = /\b(button|link|input|checkbox|radio|switch|toggle|tabs?|menu[- ]?item)s?\b/i;
      function lintNameWords(name) {
        return String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_]+/g, ' ');
      }

      // Is this layer itself interactive? For BEM-style names ("al-c-input__footer")
      // only the element part counts: "footer" isn't a control just because it
      // lives inside an input block.
      function lintIsInteractiveName(name) {
        if (typeof name !== 'string') return false;
        var el = name.indexOf('__') >= 0 ? name.slice(name.lastIndexOf('__') + 2) : name;
        return interactiveNameRegex.test(lintNameWords(el));
      }

      // Inside a disabled/inactive state? WCAG 1.4.3 and 1.4.11 exempt inactive UI
      // components from contrast. A state is a variant component named like
      // "State=Disabled", or an instance whose VARIANT component properties select one.
      // Instances are read through componentProperties: variantProperties is deprecated.
      function lintIsDisabledState(node) {
        var p = node;
        while (p && p.type !== 'PAGE') {
          try {
            if (isVariant(p) && isDisabledVariant(p)) return true;
          } catch (e) { /* skip */ }
          try {
            if (p.type === 'INSTANCE') {
              var cprops = p.componentProperties;
              if (cprops) {
                for (var vk in cprops) {
                  var cp = cprops[vk];
                  if (!cp || cp.type !== 'VARIANT') continue;
                  if (saysDisabled(vk, String(cp.value))) return true;
                }
              }
            }
          } catch (e) { /* skip */ }
          if (p === rootNode) break;
          p = parentOf(p);
        }
        return false;
      }

      // A focus variant: "State=Focus", "State=Focused", "State=Focus-visible", a
      // boolean "Focus=True" / "Focused=yes", or a plain layer name like "Button Focus".
      // "Focus=False" is the unfocused half of a boolean property, not a focus variant.
      function lintIsFocusVariant(name) {
        var s = String(name);
        if (s.indexOf('=') < 0) return /focus/i.test(s);
        var parts = s.split(',');
        for (var fpi = 0; fpi < parts.length; fpi++) {
          var eq = parts[fpi].indexOf('=');
          if (eq < 0) continue;
          var key = parts[fpi].slice(0, eq).trim();
          var val = parts[fpi].slice(eq + 1).trim();
          if (/^focus(ed)?([- ]?visible)?$/i.test(val)) return true;
          if (/focus/i.test(key) && /^(true|yes|on)$/i.test(val)) return true;
        }
        return false;
      }

      // The outermost interactive layer is the target; its interactive descendants
      // (the box inside a checkbox, its label) are part of the same target.
      // Only an actual control can absorb its descendants as one target: an
      // instance/component whose name is a control word, never a grouping
      // container ("Radio group", "Button bar", "Tabs", "Data Table").
      var lintControlWordRegex = /\b(button|link|input|checkbox|radio|switch|toggle|tab|menu-item)\b/i;
      var lintGroupWordRegex = /\b(group|groups|bar|list|set|container|wrapper|form|toolbar|tabs|table|stack|row|column|section|panel)\b/i;
      function lintIsControlNode(n) {
        if (n.type !== 'INSTANCE' && n.type !== 'COMPONENT' && n.type !== 'COMPONENT_SET') return false;
        // Variant components are named "Checkbox / State=..." or "State=..."; use the set's name.
        var nm = n.name;
        if (n.type === 'COMPONENT' && n.parent && n.parent.type === 'COMPONENT_SET') nm = n.parent.name;
        var words = String(nm).split('/')[0].replace(/([a-z])([A-Z])/g, '$1 $2');
        return lintControlWordRegex.test(words) && !lintGroupWordRegex.test(words);
      }
      function lintHasInteractiveAncestor(node) {
        // Includes the lint root: linting a single control (a Checkbox) must not
        // treat its inner control-named parts as separate targets.
        var p = parentOf(node);
        while (p && p.type !== 'PAGE') {
          // A component set's variants are separate targets, so the set never absorbs them.
          if (p === rootNode && p.type === 'COMPONENT_SET') break;
          try { if (lintIsControlNode(p)) return true; } catch (e) { return false; }
          if (p === rootNode) break;
          p = parentOf(p);
        }
        return false;
      }
      var lintTargets = [];          // every outermost interactive target: { id, box }
      var lintTargetCandidates = []; // undersized ones, judged after the walk (spacing exception)

      // ---- Additional helpers for new WCAG rules ----

      // Get the first visible solid fill color from a node (for non-text contrast)
      function lintGetNodeFillColor(node) {
        try {
          var fills = node.fills;
          if (fills && fills.length > 0) {
            for (var i = fills.length - 1; i >= 0; i--) {
              if (fills[i].type === 'SOLID' && fills[i].visible !== false && lintPaintAlpha(fills[i]) >= 0.1) {
                return { r: fills[i].color.r, g: fills[i].color.g, b: fills[i].color.b };
              }
            }
          }
        } catch (e) { /* slot sublayer */ }
        return null;
      }

      // Get the first visible solid stroke color from a node
      function lintGetNodeStrokeColor(node) {
        try {
          var strokes = node.strokes;
          if (strokes && strokes.length > 0) {
            for (var i = strokes.length - 1; i >= 0; i--) {
              if (strokes[i].type === 'SOLID' && strokes[i].visible !== false && lintPaintAlpha(strokes[i]) >= 0.1) {
                return { r: strokes[i].color.r, g: strokes[i].color.g, b: strokes[i].color.b };
              }
            }
          }
        } catch (e) { /* slot sublayer */ }
        return null;
      }

      // Check if a node has any non-color visual differentiation (icon children, text change, border)
      function lintHasNonColorIndicator(node) {
        try {
          var children = liveChildren(node);
          for (var i = 0; i < children.length; i++) {
            var child = children[i];
            try {
              // Icons are typically vectors, instances, or small frames with vector children
              if (child.type === 'VECTOR' || child.type === 'BOOLEAN_OPERATION') return true;
              if (child.type === 'INSTANCE') return true;
              // Check for visible strokes (borders)
              if (child.strokes && child.strokes.length > 0) {
                for (var si = 0; si < child.strokes.length; si++) {
                  if (child.strokes[si].visible !== false) return true;
                }
              }
            } catch (e) { /* skip */ }
          }
        } catch (e) { /* no children */ }
        return false;
      }

      // Heading level detection from text style name or font size
      var headingStyleRegex = /\bh(\d)\b|heading[\s-]*(\d)/i;
      function lintGetHeadingLevel(node) {
        // Try text style name first
        try {
          if (node.textStyleId && typeof node.textStyleId === 'string') {
            // We can't resolve style name in plugin sandbox directly from ID alone,
            // but we check the node name and font size as fallback
          }
        } catch (e) { /* skip */ }
        // Check node name for heading patterns
        try {
          var match = headingStyleRegex.exec(node.name);
          if (match) return parseInt(match[1] || match[2], 10);
        } catch (e) { /* skip */ }
        // Infer from font size (common convention)
        try {
          var fs = node.fontSize;
          if (typeof fs === 'number') {
            if (fs >= 40) return 1;
            if (fs >= 32) return 2;
            if (fs >= 24) return 3;
            if (fs >= 20) return 4;
            if (fs >= 18) return 5;
          }
        } catch (e) { /* mixed */ }
        return 0; // Not a heading
      }

      // Tracking for heading hierarchy check (reset per root scan)
      var headingSequence = [];

      // Tracking for reading order check — collect positioned children per parent
      // (checked after tree walk per-frame)

      // ---- Resolve active rules ----
      // Default audit = real WCAG conformance + design-system + layout. Best-practice
      // readability hints are opt-in (rules: ['best-practice'] or ['all']) so component
      // library audits aren't flooded with non-normative spacing/size noise.
      var requestedRules = msg.rules || ['wcag', 'design-system', 'layout'];
      var activeRuleSet = {};
      for (var ri = 0; ri < requestedRules.length; ri++) {
        var ruleOrGroup = requestedRules[ri];
        if (ruleGroups[ruleOrGroup]) {
          var groupRules = ruleGroups[ruleOrGroup];
          for (var gi = 0; gi < groupRules.length; gi++) {
            activeRuleSet[groupRules[gi]] = true;
          }
        } else if (severityMap[ruleOrGroup]) {
          activeRuleSet[ruleOrGroup] = true;
        }
      }

      var maxDepth = typeof msg.maxDepth === 'number' ? msg.maxDepth : 10;
      var maxFindings = typeof msg.maxFindings === 'number' ? msg.maxFindings : 100;

      // ---- Resolve root node ----
      var rootNode;
      if (msg.nodeId) {
        rootNode = await lookUpNodeAsync(msg.nodeId);
        if (!rootNode) {
          throw new Error('Node not found: ' + msg.nodeId);
        }
      } else {
        rootNode = figma.currentPage;
      }

      // ---- Collect context (styles and variables for design-system rules) ----
      var paintStyleIds = {};
      var textStyleIds = {};

      if (activeRuleSet['hardcoded-color'] || activeRuleSet['no-text-style']) {
        try {
          var paintStyles = await figma.getLocalPaintStylesAsync();
          for (var pi = 0; pi < paintStyles.length; pi++) {
            paintStyleIds[paintStyles[pi].id] = true;
          }
        } catch (e) { /* ignore */ }

        try {
          var textStyles = await figma.getLocalTextStylesAsync();
          for (var ti = 0; ti < textStyles.length; ti++) {
            textStyleIds[textStyles[ti].id] = true;
          }
        } catch (e) { /* ignore */ }
      }

      // ---- token-misuse context: role lists, and local variable names ----
      var tmRoles = (msg.tokenRoles && typeof msg.tokenRoles === 'object' &&
        Array.isArray(msg.tokenRoles.background) && Array.isArray(msg.tokenRoles.foreground) &&
        Array.isArray(msg.tokenRoles.neither)) ? msg.tokenRoles : null;
      var tmHasVariables = false;
      try { tmHasVariables = !!figma.variables; } catch (e) { /* no variables API */ }
      var skippedRules = [];
      var tmRuns = false;
      var tmLocalNames = {};
      var tmLibraryCandidates = [];
      if (activeRuleSet['token-misuse'] && tmHasVariables) {
        if (tmRoles) {
          tmRuns = true;
          try {
            var tmLocals = await figma.variables.getLocalVariablesAsync();
            for (var tli = 0; tli < tmLocals.length; tli++) {
              tmLocalNames[tmLocals[tli].id] = tmLocals[tli].name;
            }
          } catch (e) { tmLocalNames = {}; }
        } else {
          skippedRules.push({
            rule: 'token-misuse',
            reason: 'No token role lists came with this lint call, so token-misuse was skipped.'
          });
        }
      }

      // ---- Findings storage ----
      var findings = {};
      for (var ai = 0; ai < allRuleIds.length; ai++) {
        if (activeRuleSet[allRuleIds[ai]]) {
          findings[allRuleIds[ai]] = [];
        }
      }
      var totalFindings = 0;
      var nodesScanned = 0;
      var truncated = false;
      var notCompared = []; // wcag-color-only: variants that had nothing to be compared with

      // ---- token-misuse judging: a finding for one layer and variable name, or null ----
      function tmFinding(id, name, type, variableName) {
        var role = tokenRoleOf(variableName, tmRoles);
        if (type === 'TEXT' && role === 'background') {
          return {
            id: id,
            name: name,
            variable: variableName,
            usage: 'text fill',
            expectedPrefix: 'a foreground name, with one of: ' + tmRoles.foreground.join(', '),
            suggestion: 'This text\'s fill uses "' + variableName + '", whose name reads as a background color. Bind it to a foreground (text) variable instead.'
          };
        }
        if (type !== 'TEXT' && role === 'foreground') {
          return {
            id: id,
            name: name,
            variable: variableName,
            usage: 'background fill',
            expectedPrefix: 'a background name, with one of: ' + tmRoles.background.join(', '),
            suggestion: 'This layer\'s background uses "' + variableName + '", whose name reads as a text (foreground) color. Bind it to a background or surface variable instead.'
          };
        }
        return null;
      }

      // ---- Tree walk ----
      function walkNode(node, depth) {
        if (depth > maxDepth) return;
        if (truncated) return;

        nodesScanned++;

        var nodeType, nodeName, nodeId;
        try {
          nodeType = node.type;
          nodeName = node.name;
          nodeId = node.id;
        } catch (e) {
          return; // Slot sublayer — skip entirely
        }

        // Skip pages for most checks but still recurse into their children
        var isPage = nodeType === 'PAGE';
        var isSection = nodeType === 'SECTION';

        // ---- WCAG checks ----

        // wcag-contrast: TEXT nodes
        if (activeRuleSet['wcag-contrast'] && nodeType === 'TEXT' && !truncated) {
          try {
            var fills = node.fills;
            if (fills && fills.length > 0) {
              for (var fci = 0; fci < fills.length; fci++) {
                if (fills[fci].type === 'SOLID' && fills[fci].visible !== false) {
                  var fg = fills[fci].color;
                  var bg = lintGetEffectiveBg(node);
                  var ratio = lintContrastRatio(fg.r, fg.g, fg.b, bg.r, bg.g, bg.b);
                  var fontSize = 16;
                  var fontWeight = null;
                  try { fontSize = node.fontSize; } catch (e) { /* mixed */ }
                  try { fontWeight = node.fontWeight; } catch (e) { /* mixed */ }
                  if (typeof fontSize !== 'number') fontSize = 16;
                  var isLarge = lintIsLargeText(fontSize, fontWeight);
                  var required = isLarge ? 3.0 : 4.5;
                  var fgOpacity = (fills[fci].opacity !== undefined) ? fills[fci].opacity : 1;
                  var approximate = fgOpacity < 1 || bg.opacity < 1;
                  if (ratio < required && !lintIsDisabledState(node)) {
                    if (totalFindings < maxFindings) {
                      var finding = {
                        id: nodeId,
                        name: nodeName,
                        ratio: ratio.toFixed(1) + ':1',
                        required: required.toFixed(1) + ':1',
                        fg: lintRgbToHex(fg.r, fg.g, fg.b),
                        bg: lintRgbToHex(bg.r, bg.g, bg.b)
                      };
                      if (approximate) finding.approximate = true;
                      findings['wcag-contrast'].push(finding);
                      totalFindings++;
                    } else {
                      truncated = true;
                    }
                  }
                  break; // Only check the first visible solid fill
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-text-size: TEXT nodes with fontSize < 12
        if (activeRuleSet['wcag-text-size'] && nodeType === 'TEXT' && !truncated) {
          try {
            var ts = node.fontSize;
            if (typeof ts === 'number' && ts < 12) {
              if (totalFindings < maxFindings) {
                findings['wcag-text-size'].push({
                  id: nodeId,
                  name: nodeName,
                  fontSize: ts
                });
                totalFindings++;
              } else {
                truncated = true;
              }
            }
          } catch (e) { /* slot sublayer or mixed */ }
        }

        // wcag-target-size: Interactive elements < 24x24
        if (activeRuleSet['wcag-target-size'] && !isPage && !isSection && !truncated) {
          try {
            if ((nodeType === 'FRAME' || nodeType === 'COMPONENT' || nodeType === 'INSTANCE' || nodeType === 'COMPONENT_SET') && lintIsInteractiveName(nodeName) && !lintGroupWordRegex.test(String(nodeName).replace(/([a-z])([A-Z])/g, '$1 $2')) && !lintHasInteractiveAncestor(node)) {
              var tw = node.width;
              var th = node.height;
              var tbox = node.absoluteBoundingBox;
              if (tbox) lintTargets.push({ id: nodeId, box: tbox });
              if ((typeof tw === 'number' && tw < 24) || (typeof th === 'number' && th < 24)) {
                lintTargetCandidates.push({ id: nodeId, name: nodeName, width: tw, height: th, box: tbox });
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-line-height: TEXT nodes where lineHeight < 1.5 * fontSize
        if (activeRuleSet['wcag-line-height'] && nodeType === 'TEXT' && !truncated) {
          try {
            var lh = node.lineHeight;
            var fs = node.fontSize;
            var effectiveLh = null;
            if (lh && typeof fs === 'number' && typeof lh === 'object' && typeof lh.value === 'number') {
              if (lh.unit === 'PIXELS') {
                effectiveLh = lh.value;
              } else if (lh.unit === 'PERCENT') {
                effectiveLh = fs * (lh.value / 100);
              }
            }
            if (effectiveLh !== null && effectiveLh < 1.5 * fs && textRendersMultipleLines(node, effectiveLh)) {
              if (totalFindings < maxFindings) {
                findings['wcag-line-height'].push({
                  id: nodeId,
                  name: nodeName,
                  lineHeight: effectiveLh,
                  fontSize: fs,
                  recommended: (1.5 * fs).toFixed(1)
                });
                totalFindings++;
              } else {
                truncated = true;
              }
            }
          } catch (e) { /* slot sublayer or mixed */ }
        }

        // wcag-non-text-contrast: UI components need 3:1 against adjacent color (WCAG 1.4.11).
        // The criterion is about the visual information that IDENTIFIES the control:
        // a field whose border meets 3:1 passes even if its fill is close to the page.
        if (activeRuleSet['wcag-non-text-contrast'] && !isPage && !isSection && !truncated) {
          try {
            if ((nodeType === 'FRAME' || nodeType === 'COMPONENT' || nodeType === 'INSTANCE' || nodeType === 'COMPONENT_SET') && lintIsInteractiveName(nodeName)) {
              var uiFill = lintGetNodeFillColor(node);
              var uiStroke = lintGetNodeStrokeColor(node);
              var uiBg = lintGetEffectiveBg(node);
              var fillRatio = uiFill ? lintContrastRatio(uiFill.r, uiFill.g, uiFill.b, uiBg.r, uiBg.g, uiBg.b) : 0;
              var strokeRatio = uiStroke ? lintContrastRatio(uiStroke.r, uiStroke.g, uiStroke.b, uiBg.r, uiBg.g, uiBg.b) : 0;
              if ((uiFill || uiStroke) && fillRatio < 3.0 && strokeRatio < 3.0 && !lintIsDisabledState(node)) {
                // Either side reaching 3:1 passes, so report the side CLOSEST to passing:
                // raising that one is the smallest fix. Both ratios are reported too.
                var useStroke = strokeRatio >= fillRatio && uiStroke;
                var closest = useStroke ? uiStroke : uiFill;
                if (totalFindings < maxFindings) {
                  findings['wcag-non-text-contrast'].push({
                    id: nodeId,
                    name: nodeName,
                    ratio: (useStroke ? strokeRatio : fillRatio).toFixed(1) + ':1',
                    required: '3.0:1',
                    component: lintRgbToHex(closest.r, closest.g, closest.b),
                    bg: lintRgbToHex(uiBg.r, uiBg.g, uiBg.b),
                    element: useStroke ? 'stroke' : 'fill',
                    elementIs: 'closest to passing (raising it to 3:1 fixes this)',
                    fillRatio: uiFill ? fillRatio.toFixed(1) + ':1' : null,
                    strokeRatio: uiStroke ? strokeRatio.toFixed(1) + ':1' : null,
                    note: 'Neither the fill (' + fillRatio.toFixed(1) + ':1) nor the border (' + strokeRatio.toFixed(1) + ':1) reaches 3:1 against the background, so nothing identifies the control.'
                  });
                  totalFindings++;
                } else { truncated = true; }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-color-only: Component variants that differ only by color (WCAG 1.4.1)
        if (activeRuleSet['wcag-color-only'] && nodeType === 'COMPONENT_SET' && !truncated) {
          try {
            var variants = node.children;
            var neutralFor = neutralFinder(node);
            for (var vi = 0; vi < variants.length && !truncated; vi++) {
              var variant = variants[vi];
              try {
                var showsStatus = statesOf(variant).some(function(state) { return state === 'error' || state === 'warning' || state === 'success'; });
                if (!showsStatus || lintHasNonColorIndicator(variant)) continue;
                var neutralVariant = neutralFor(variant);
                if (!neutralVariant) {
                  notCompared.push('"' + nodeName + ' / ' + variant.name + '" (' + variant.id + ')');
                  continue;
                }
                var varFill = lintGetNodeFillColor(variant);
                var defFill = lintGetNodeFillColor(neutralVariant);
                if (varFill && defFill && (varFill.r !== defFill.r || varFill.g !== defFill.g || varFill.b !== defFill.b)) {
                  if (totalFindings < maxFindings) {
                    findings['wcag-color-only'].push({
                      id: variant.id,
                      name: nodeName + ' / ' + variant.name,
                      comparedWith: neutralVariant.name,
                      variantColor: lintRgbToHex(varFill.r, varFill.g, varFill.b),
                      defaultColor: lintRgbToHex(defFill.r, defFill.g, defFill.b),
                      suggestion: 'Add an icon, text label, or border to differentiate this state beyond color alone'
                    });
                    totalFindings++;
                  } else { truncated = true; }
                }
              } catch (e) { /* skip variant */ }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-focus-indicator: Interactive components missing focus variant (WCAG 2.4.7)
        // The ring is often a child layer ("Focus Ring"), so indicators are looked for on
        // the variant AND its layers, every focus variant is checked, and an indicator only
        // counts if it isn't also on the matching non-focus variant (a ring that's always
        // there doesn't show focus).
        if (activeRuleSet['wcag-focus-indicator'] && nodeType === 'COMPONENT_SET' && !truncated) {
          try {
            // Containers ("Checkbox Group", "Tabs") don't take focus; their items do.
            if (interactiveNameRegex.test(lintNameWords(nodeName)) && !lintGroupWordRegex.test(lintNameWords(nodeName))) {
              var csVariants = node.children || [];
              var focusVariants = [];
              for (var fvi = 0; fvi < csVariants.length; fvi++) {
                if (lintIsFocusVariant(csVariants[fvi].name)) focusVariants.push(csVariants[fvi]);
              }
              if (focusVariants.length === 0) {
                if (totalFindings < maxFindings) {
                  findings['wcag-focus-indicator'].push({
                    id: nodeId,
                    name: nodeName,
                    issue: 'missing-variant',
                    suggestion: 'Add a focus/focused variant with a visible focus ring or outline'
                  });
                  totalFindings++;
                } else { truncated = true; }
              } else {
                for (var fi = 0; fi < focusVariants.length; fi++) {
                  var fv = focusVariants[fi];
                  var counterpart = unfocused(node, fv);
                  var alsoAtRest = new Set(counterpart ? focusMarks(counterpart).map(function(mark) { return mark.key; }) : []);
                  if (focusMarks(fv).every(function(mark) { return alsoAtRest.has(mark.key); })) {
                    if (totalFindings < maxFindings) {
                      findings['wcag-focus-indicator'].push({
                        id: fv.id,
                        name: nodeName + ' / ' + fv.name,
                        issue: 'no-visible-indicator',
                        suggestion: counterpart
                          ? 'This focus variant looks the same as "' + counterpart.name + '": add a visible focus ring, outline or shadow that the non-focus state doesn\'t have.'
                          : 'Focus variant has no visible border, outline or shadow on it or its layers.'
                      });
                      totalFindings++;
                    } else { truncated = true; }
                  }
                }
              }
            }
          } catch (e) { /* skip */ }
        }

        // wcag-letter-spacing: Negative letter spacing (WCAG 1.4.12)
        if (activeRuleSet['wcag-letter-spacing'] && nodeType === 'TEXT' && !truncated) {
          try {
            var ls = node.letterSpacing;
            if (ls && typeof ls === 'object' && typeof ls.value === 'number') {
              if (ls.unit === 'PIXELS' && ls.value < 0) {
                if (totalFindings < maxFindings) {
                  findings['wcag-letter-spacing'].push({
                    id: nodeId,
                    name: nodeName,
                    letterSpacing: ls.value + 'px'
                  });
                  totalFindings++;
                } else { truncated = true; }
              } else if (ls.unit === 'PERCENT' && ls.value < 0) {
                if (totalFindings < maxFindings) {
                  findings['wcag-letter-spacing'].push({
                    id: nodeId,
                    name: nodeName,
                    letterSpacing: ls.value + '%'
                  });
                  totalFindings++;
                } else { truncated = true; }
              }
            }
          } catch (e) { /* slot sublayer or mixed */ }
        }

        // wcag-paragraph-spacing: Paragraph spacing < 2x font size (WCAG 1.4.12)
        if (activeRuleSet['wcag-paragraph-spacing'] && nodeType === 'TEXT' && !truncated) {
          try {
            var ps = node.paragraphSpacing;
            var psFs = node.fontSize;
            if (typeof ps === 'number' && typeof psFs === 'number' && ps > 0) {
              var requiredPs = 2 * psFs;
              if (ps < requiredPs && textHasMultipleParagraphs(node)) {
                if (totalFindings < maxFindings) {
                  findings['wcag-paragraph-spacing'].push({
                    id: nodeId,
                    name: nodeName,
                    paragraphSpacing: ps,
                    fontSize: psFs,
                    recommended: requiredPs
                  });
                  totalFindings++;
                } else { truncated = true; }
              }
            }
          } catch (e) { /* slot sublayer or mixed */ }
        }

        // wcag-image-alt: Image fills without description (WCAG 1.1.1)
        if (activeRuleSet['wcag-image-alt'] && !isPage && !isSection && !truncated) {
          try {
            var hasImageFill = false;
            var imgFills = node.fills;
            if (imgFills && imgFills.length > 0) {
              for (var ifi = 0; ifi < imgFills.length; ifi++) {
                if (imgFills[ifi].type === 'IMAGE' && imgFills[ifi].visible !== false) {
                  hasImageFill = true;
                  break;
                }
              }
            }
            if (hasImageFill) {
              var hasDescription = false;
              try {
                if (node.description && node.description.trim().length > 0) {
                  hasDescription = true;
                }
              } catch (e) { /* skip */ }
              // Also check if node name indicates decorative
              var isDecorative = false;
              try {
                var lowerName = nodeName.toLowerCase();
                if (lowerName === 'decorative' || lowerName === 'decoration' || lowerName.indexOf('decorative') !== -1) {
                  isDecorative = true;
                }
              } catch (e) { /* skip */ }
              if (!hasDescription && !isDecorative) {
                if (totalFindings < maxFindings) {
                  findings['wcag-image-alt'].push({
                    id: nodeId,
                    name: nodeName,
                    suggestion: 'Add a description in the node\'s description field, or name it "decorative" if purely presentational'
                  });
                  totalFindings++;
                } else { truncated = true; }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-heading-hierarchy: Track heading levels for hierarchy check (WCAG 1.3.1)
        if (activeRuleSet['wcag-heading-hierarchy'] && nodeType === 'TEXT' && !truncated) {
          try {
            var hlevel = lintGetHeadingLevel(node);
            if (hlevel > 0) {
              headingSequence.push({ level: hlevel, id: nodeId, name: nodeName });
            }
          } catch (e) { /* skip */ }
        }

        // wcag-reflow: Fixed-position frames without auto-layout (WCAG 1.4.10)
        if (activeRuleSet['wcag-reflow'] && !isPage && !isSection && !truncated) {
          try {
            if ((nodeType === 'FRAME' || nodeType === 'COMPONENT') && node.children && node.children.length >= 3) {
              var rlLayoutMode = 'NONE';
              try { rlLayoutMode = node.layoutMode; } catch (e) { /* skip */ }
              if (!rlLayoutMode || rlLayoutMode === 'NONE') {
                // Check if children use absolute positioning (different x/y values)
                var hasAbsoluteChildren = false;
                var childXs = [];
                var childYs = [];
                var rlChildren = liveChildren(node);
                for (var rci = 0; rci < Math.min(rlChildren.length, 10); rci++) {
                  try {
                    childXs.push(rlChildren[rci].x);
                    childYs.push(rlChildren[rci].y);
                  } catch (e) { /* skip */ }
                }
                if (childXs.length >= 3) {
                  // If children are spread across both axes, it's likely absolute positioning
                  var uniqueXs = [];
                  var uniqueYs = [];
                  for (var uxi = 0; uxi < childXs.length; uxi++) {
                    if (uniqueXs.indexOf(childXs[uxi]) === -1) uniqueXs.push(childXs[uxi]);
                    if (uniqueYs.indexOf(childYs[uxi]) === -1) uniqueYs.push(childYs[uxi]);
                  }
                  hasAbsoluteChildren = uniqueXs.length > 2 && uniqueYs.length > 2;
                }
                if (hasAbsoluteChildren) {
                  if (totalFindings < maxFindings) {
                    findings['wcag-reflow'].push({
                      id: nodeId,
                      name: nodeName,
                      childCount: node.children.length,
                      suggestion: 'Convert to auto-layout so content can reflow at different viewport sizes'
                    });
                    totalFindings++;
                  } else { truncated = true; }
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-reading-order: Check if visual order matches layer order (WCAG 1.3.2)
        if (activeRuleSet['wcag-reading-order'] && !isPage && !isSection && !truncated) {
          try {
            if ((nodeType === 'FRAME' || nodeType === 'COMPONENT' || nodeType === 'INSTANCE') && node.children && node.children.length >= 2) {
              var roLayoutMode = 'NONE';
              try { roLayoutMode = node.layoutMode; } catch (e) { /* skip */ }
              // Only check non-auto-layout frames (auto-layout enforces order)
              if (!roLayoutMode || roLayoutMode === 'NONE') {
                // Collect children y positions (for vertical reading order)
                // Only layers that carry content are read: text, instances, or frames
                // holding text. Shapes, rings and outlines are decoration. (A hidden text
                // inside an instance still counts: skipInvisibleInstanceChildren stays unset.)
                var childPositions = [];
                var roChildren = liveChildren(node);
                for (var roi = 0; roi < roChildren.length; roi++) {
                  try {
                    var roc = roChildren[roi];
                    if (roc.visible === false) continue;
                    var roHasContent = roc.type === 'TEXT' || roc.type === 'INSTANCE' ||
                      ('findOne' in roc && !!roc.findOne(function (d) { return d.type === 'TEXT'; }));
                    if (!roHasContent) continue;
                    childPositions.push({
                      index: childPositions.length,
                      y: roc.y,
                      x: roc.x,
                      name: roc.name
                    });
                  } catch (e) { /* skip */ }
                }
                if (childPositions.length >= 2) {
                  // Sort by visual position (top-to-bottom, left-to-right)
                  var visualOrder = childPositions.slice().sort(function(a, b) {
                    if (Math.abs(a.y - b.y) > 10) return a.y - b.y; // Different row
                    return a.x - b.x; // Same row, left to right
                  });
                  // Check if layer order matches visual order
                  var orderMismatches = 0;
                  for (var omi = 0; omi < visualOrder.length; omi++) {
                    if (visualOrder[omi].index !== omi) {
                      orderMismatches++;
                    }
                  }
                  // Flag if more than 30% of elements are out of order
                  if (orderMismatches > childPositions.length * 0.3 && orderMismatches >= 2) {
                    if (totalFindings < maxFindings) {
                      findings['wcag-reading-order'].push({
                        id: nodeId,
                        name: nodeName,
                        childCount: childPositions.length,
                        mismatches: orderMismatches,
                        suggestion: 'Reorder layers to match visual top-to-bottom, left-to-right reading order'
                      });
                      totalFindings++;
                    } else { truncated = true; }
                  }
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // wcag-disabled-no-context: Disabled variant without tooltip/helper text (Isabella's pattern)
        if (activeRuleSet['wcag-disabled-no-context'] && nodeType === 'COMPONENT_SET' && !truncated) {
          try {
            var csChildren = node.children;
            if (csChildren) {
              for (var dci = 0; dci < csChildren.length && !truncated; dci++) {
                var dcVariant = csChildren[dci];
                try {
                  if (isDisabledVariant(dcVariant)) {
                    // Check if disabled variant has tooltip, helper text, or descriptive child
                    var hasContextChild = false;
                    try {
                      if (dcVariant.children) {
                        var dcChildren = liveChildren(dcVariant);
                        for (var dcci = 0; dcci < dcChildren.length; dcci++) {
                          var dcChild = dcChildren[dcci];
                          try {
                            var dcChildName = (dcChild.name || '').toLowerCase();
                            // Look for tooltip, helper text, hint, description, or error message children
                            if (/tooltip|helper|hint|description|message|caption|note|info|why|reason/i.test(dcChildName)) {
                              hasContextChild = true;
                              break;
                            }
                            // Recurse one level for nested tooltip/helper
                            if (dcChild.children) {
                              var dcGrandchildren = liveChildren(dcChild);
                              for (var dcgci = 0; dcgci < dcGrandchildren.length; dcgci++) {
                                var dcGrandchild = dcGrandchildren[dcgci];
                                try {
                                  if (/tooltip|helper|hint|description|message/i.test(dcGrandchild.name || '')) {
                                    hasContextChild = true;
                                    break;
                                  }
                                } catch (e) { /* skip */ }
                              }
                              if (hasContextChild) break;
                            }
                          } catch (e) { /* skip */ }
                        }
                      }
                    } catch (e) { /* skip */ }
                    // Also check component description for disabled guidance
                    var hasDisabledAnnotation = false;
                    try {
                      var csDesc = (node.description || '').toLowerCase();
                      if (/disabled[\s\S]*(tooltip|helper|hint|explain|reason)|aria-disabled|why[\s\S]*disabled/i.test(csDesc)) {
                        hasDisabledAnnotation = true;
                      }
                    } catch (e) { /* skip */ }
                    if (!hasContextChild && !hasDisabledAnnotation) {
                      // Once per component set, not once per disabled variant.
                      if (totalFindings < maxFindings) {
                        findings['wcag-disabled-no-context'].push({
                          id: nodeId,
                          name: nodeName,
                          suggestion: 'Add guidance to the component description on explaining a disabled state where the component is used (helper text, or a tooltip on an aria-disabled control).'
                        });
                        totalFindings++;
                      } else { truncated = true; }
                      break;
                    }
                  }
                } catch (e) { /* skip variant */ }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // ---- Design System checks ----

        // token-misuse: a color variable's name says one role, the layer uses it for another.
        // A local variable is judged now; any other ID waits for the library pass after the walk.
        if (tmRuns && !isPage && !isSection && !truncated) {
          try {
            var tmIsText = nodeType === 'TEXT';
            var tmIsContainer = nodeType === 'FRAME' || nodeType === 'COMPONENT' || nodeType === 'INSTANCE' || nodeType === 'RECTANGLE';
            var tmFills = (tmIsText || tmIsContainer) ? node.fills : null;
            if (tmFills && tmFills.length > 0) {
              for (var tmi = 0; tmi < tmFills.length && !truncated; tmi++) {
                var tmFill = tmFills[tmi];
                if (tmFill.type === 'SOLID' && tmFill.visible !== false &&
                    tmFill.boundVariables && tmFill.boundVariables.color) {
                  var tmVarId = tmFill.boundVariables.color.id;
                  if (Object.prototype.hasOwnProperty.call(tmLocalNames, tmVarId)) {
                    var tmHit = tmFinding(nodeId, nodeName, nodeType, tmLocalNames[tmVarId]);
                    if (tmHit) {
                      if (totalFindings < maxFindings) {
                        findings['token-misuse'].push(tmHit);
                        totalFindings++;
                      } else { truncated = true; }
                    }
                  } else {
                    tmLibraryCandidates.push({ id: nodeId, name: nodeName, type: nodeType, variableId: tmVarId });
                  }
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // hardcoded-color: Solid fills without variable binding or style
        if (activeRuleSet['hardcoded-color'] && !isPage && !isSection && !truncated) {
          try {
            var hcFills = node.fills;
            if (hcFills && hcFills.length > 0) {
              var hasFillStyle = false;
              try {
                hasFillStyle = node.fillStyleId && node.fillStyleId !== '';
              } catch (e) { /* mixed fill styles */ }

              if (!hasFillStyle) {
                for (var hci = 0; hci < hcFills.length; hci++) {
                  var hcFill = hcFills[hci];
                  if (hcFill.type === 'SOLID' && hcFill.visible !== false) {
                    var hasBoundVar = false;
                    try {
                      if (hcFill.boundVariables && hcFill.boundVariables.color) {
                        hasBoundVar = true;
                      }
                    } catch (e) { /* no bound vars */ }

                    if (!hasBoundVar) {
                      if (totalFindings < maxFindings) {
                        findings['hardcoded-color'].push({
                          id: nodeId,
                          name: nodeName,
                          color: lintRgbToHex(hcFill.color.r, hcFill.color.g, hcFill.color.b)
                        });
                        totalFindings++;
                      } else {
                        truncated = true;
                      }
                      break; // One finding per node
                    }
                  }
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // no-text-style: TEXT nodes without textStyleId
        if (activeRuleSet['no-text-style'] && nodeType === 'TEXT' && !truncated) {
          try {
            var hasTextStyle = node.textStyleId && node.textStyleId !== '';
            if (!hasTextStyle) {
              if (totalFindings < maxFindings) {
                findings['no-text-style'].push({
                  id: nodeId,
                  name: nodeName
                });
                totalFindings++;
              } else {
                truncated = true;
              }
            }
          } catch (e) { /* slot sublayer or mixed */ }
        }

        // default-name: Nodes with default Figma names
        if (activeRuleSet['default-name'] && !isPage && !truncated) {
          try {
            if (defaultNameRegex.test(nodeName)) {
              if (totalFindings < maxFindings) {
                findings['default-name'].push({
                  id: nodeId,
                  name: nodeName,
                  type: nodeType
                });
                totalFindings++;
              } else {
                truncated = true;
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // detached-component: Frames with "/" in name but not component/instance
        if (activeRuleSet['detached-component'] && nodeType === 'FRAME' && !truncated) {
          try {
            if (nodeName.indexOf('/') !== -1) {
              if (totalFindings < maxFindings) {
                findings['detached-component'].push({
                  id: nodeId,
                  name: nodeName
                });
                totalFindings++;
              } else {
                truncated = true;
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // ---- Layout checks ----

        // no-autolayout: Frames with 2+ children and no auto-layout
        if (activeRuleSet['no-autolayout'] && !isPage && !isSection && !truncated) {
          try {
            if (nodeType === 'FRAME' || nodeType === 'COMPONENT' || nodeType === 'COMPONENT_SET') {
              var childCount = 0;
              try { childCount = node.children ? node.children.length : 0; } catch (e) { /* skip */ }
              if (childCount >= 2) {
                var layoutMode = 'NONE';
                try { layoutMode = node.layoutMode; } catch (e) { /* skip */ }
                if (!layoutMode || layoutMode === 'NONE') {
                  if (totalFindings < maxFindings) {
                    findings['no-autolayout'].push({
                      id: nodeId,
                      name: nodeName,
                      childCount: childCount
                    });
                    totalFindings++;
                  } else {
                    truncated = true;
                  }
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // empty-container: Frames with zero children
        if (activeRuleSet['empty-container'] && !isPage && !isSection && !truncated) {
          try {
            if (nodeType === 'FRAME') {
              var ec = 0;
              try { ec = node.children ? node.children.length : 0; } catch (e) { /* skip */ }
              if (ec === 0) {
                if (totalFindings < maxFindings) {
                  findings['empty-container'].push({
                    id: nodeId,
                    name: nodeName
                  });
                  totalFindings++;
                } else {
                  truncated = true;
                }
              }
            }
          } catch (e) { /* slot sublayer */ }
        }

        // ---- Recurse into children ----
        try {
          var layers = liveChildren(node);
          for (var ci = 0; ci < layers.length; ci++) {
            if (truncated) break;
            walkNode(layers[ci], depth + 1);
          }
        } catch (e) { /* no children or slot sublayer */ }
      }

      // ---- Execute walk ----
      walkNode(rootNode, 0);

      // ---- Post-walk: target size with the WCAG 2.5.8 spacing exception ----
      // An undersized target passes when a 24px circle centred on it intersects no
      // other target and no other undersized target's circle.
      if (activeRuleSet['wcag-target-size'] && lintTargetCandidates.length) {
        var distToBox = function (cx, cy, b) {
          var dx = Math.max(b.x - cx, 0, cx - (b.x + b.width));
          var dy = Math.max(b.y - cy, 0, cy - (b.y + b.height));
          return Math.sqrt(dx * dx + dy * dy);
        };
        for (var tci = 0; tci < lintTargetCandidates.length; tci++) {
          var cand = lintTargetCandidates[tci];
          var spaced = false;
          if (cand.box) {
            var ccx = cand.box.x + cand.box.width / 2, ccy = cand.box.y + cand.box.height / 2;
            spaced = true;
            for (var oti = 0; oti < lintTargets.length && spaced; oti++) {
              var ot = lintTargets[oti];
              if (ot.id === cand.id) continue;
              if (distToBox(ccx, ccy, ot.box) < 12) spaced = false;
            }
            for (var oci = 0; oci < lintTargetCandidates.length && spaced; oci++) {
              var oc = lintTargetCandidates[oci];
              if (oc.id === cand.id || !oc.box) continue;
              var ocx = oc.box.x + oc.box.width / 2, ocy = oc.box.y + oc.box.height / 2;
              if (Math.sqrt((ccx - ocx) * (ccx - ocx) + (ccy - ocy) * (ccy - ocy)) < 24) spaced = false;
            }
          }
          if (spaced) continue;
          if (totalFindings < maxFindings) {
            findings['wcag-target-size'].push({ id: cand.id, name: cand.name, width: cand.width, height: cand.height, note: 'Under 24x24 and too close to another target for the spacing exception.' });
            totalFindings++;
          } else { truncated = true; break; }
        }
      }

      // ---- Post-walk: heading hierarchy validation ----
      if (activeRuleSet['wcag-heading-hierarchy'] && headingSequence.length >= 2 && !truncated) {
        var prevLevel = 0;
        for (var hi = 0; hi < headingSequence.length; hi++) {
          var h = headingSequence[hi];
          if (prevLevel > 0 && h.level > prevLevel + 1) {
            // Skipped a level (e.g., H1 → H3)
            if (totalFindings < maxFindings) {
              findings['wcag-heading-hierarchy'].push({
                id: h.id,
                name: h.name,
                level: h.level,
                previousLevel: prevLevel,
                suggestion: 'Expected H' + (prevLevel + 1) + ' but found H' + h.level + '. Do not skip heading levels.'
              });
              totalFindings++;
            } else {
              truncated = true;
              break;
            }
          }
          prevLevel = h.level;
        }
      }

      // ---- Post-walk: token-misuse for variables from libraries ----
      if (tmRuns && tmLibraryCandidates.length > 0 && !truncated) {
        var tmLibraryNames = {};
        for (var tlc = 0; tlc < tmLibraryCandidates.length && !truncated; tlc++) {
          var tmCand = tmLibraryCandidates[tlc];
          if (!Object.prototype.hasOwnProperty.call(tmLibraryNames, tmCand.variableId)) {
            var tmResolved = null;
            try {
              tmResolved = await figma.variables.getVariableByIdAsync(tmCand.variableId);
            } catch (e) { tmResolved = null; }
            tmLibraryNames[tmCand.variableId] = tmResolved ? tmResolved.name : null;
          }
          var tmLibName = tmLibraryNames[tmCand.variableId];
          if (tmLibName === null) continue;
          var tmLibHit = tmFinding(tmCand.id, tmCand.name, tmCand.type, tmLibName);
          if (tmLibHit) {
            if (totalFindings < maxFindings) {
              findings['token-misuse'].push(tmLibHit);
              totalFindings++;
            } else { truncated = true; }
          }
        }
      }

      // ---- Strokes and dimensions without a variable ----
      // Both rules have a walk of their own, after everything else: with 'all' they could
      // fill the limit by themselves, and the other rules' findings come first.
      var ubRules = ['hardcoded-stroke-color', 'unbound-dimension'].filter(function(rule) { return activeRuleSet[rule]; });
      if (!tmHasVariables) {
        ubRules.forEach(function(rule) {
          skippedRules.push({ rule: rule, reason: "FigJam has no variables, so there's nothing to bind here." });
        });
        ubRules = [];
      }

      function ubAdd(rule, finding) {
        if (totalFindings < maxFindings) {
          findings[rule].push(finding);
          totalFindings++;
        } else {
          truncated = true;
        }
      }

      // What was changed in the instance that a layer is a copy in, as a Map from layer ID
      // to fields, or null for a layer that's no copy. The rest comes from the main
      // component, and is reported there. around is the same for the layer around it.
      function ubChangesAt(node, around) {
        // What was put into an instance's slot is nobody's copy, and its ID has no "I". What
        // the slot has from the main component does have one, also once the slot was edited.
        if (node.id.charAt(0) === 'I' && around) return around;
        if (node.type !== 'INSTANCE') return null;
        try {
          return new Map(node.overrides.map(function(change) { return [change.id, change.overriddenFields]; }));
        } catch (e) {
          return new Map();
        }
      }

      function ubCheck(node, type, changes) {
        var bound = node.boundVariables || {};
        var changed = changes && (changes.get(node.id) || []);
        function isOwn(names) {
          return !changed || names.some(function(name) { return changed.indexOf(name) !== -1; });
        }

        // A new layer has a stroke weight and no stroke, so only what's drawn counts.
        var sides = 'strokeTopWeight' in node ? ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'] : null;
        var strokes = (sides || ['strokeWeight']).every(function(side) { return node[side] === 0; }) ? [] : (node.strokes || []).filter(function(paint) {
          return paint.visible !== false && lintPaintAlpha(paint) > 0;
        });
        if (activeRuleSet['hardcoded-stroke-color'] && !node.strokeStyleId && isOwn(['strokes', 'strokeStyleId'])) {
          var typed = strokes.find(function(paint) { return paint.type === 'SOLID' && !(paint.boundVariables && paint.boundVariables.color); });
          if (typed) ubAdd('hardcoded-stroke-color', { id: node.id, name: node.name, color: lintRgbToHex(typed.color.r, typed.color.g, typed.color.b) });
        }

        // An icon is drawn with these four, and its weights and radii are part of the drawing.
        if (!activeRuleSet['unbound-dimension'] || /^(VECTOR|BOOLEAN_OPERATION|STAR|POLYGON)$/.test(type)) return;
        var values = {};
        function take(field, whole) {
          // The typings spell one of the fields a change is listed under stokeTopWeight.
          if (typeof node[field] !== 'number' || bound[field] || !isOwn([field, whole, field.replace('stroke', 'stoke')])) return;
          var value = Math.round(node[field] * 100) / 100;
          if (value !== 0) values[field] = value;
        }
        // Figma binds a radius on the four corners and a stroke weight on the four sides, and
        // on a layer without those under its own name. Four typed-in ones that are the same
        // are one value.
        function takeWhole(whole, parts) {
          if (!parts) return take(whole, whole);
          parts.forEach(function(part) { take(part, whole); });
          var value = values[parts[0]];
          if (value === undefined || parts.some(function(part) { return values[part] !== value; })) return;
          parts.forEach(function(part) { delete values[part]; });
          values[whole] = value;
        }
        if (node.layoutMode && node.layoutMode !== 'NONE') {
          ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'].forEach(function(field) { take(field, field); });
          // Automatic spacing doesn't use the number, and neither does a single layer.
          var inFlow = liveChildren(node).filter(function(child) { return child.layoutPositioning !== 'ABSOLUTE'; });
          if (node.layoutMode !== 'GRID' && !/^SPACE_/.test(node.primaryAxisAlignItems) && inFlow.length > 1) take('itemSpacing', 'itemSpacing');
        }
        takeWhole('cornerRadius', 'topLeftRadius' in node ? ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'] : null);
        if (strokes.length > 0) takeWhole('strokeWeight', sides);
        if (Object.keys(values).length > 0) ubAdd('unbound-dimension', { id: node.id, name: node.name, values: values });
      }

      function ubWalk(node, depth, changes) {
        if (depth > maxDepth || truncated) return;
        var children = [];
        try {
          var type = node.type;
          children = liveChildren(node);
          changes = ubChangesAt(node, changes);
          // The dashed outline around a component set is Figma's.
          if (type !== 'PAGE' && type !== 'SECTION' && type !== 'COMPONENT_SET') ubCheck(node, type, changes);
        } catch (e) { /* a layer that can't be read */ }
        children.forEach(function(child) { ubWalk(child, depth + 1, changes); });
      }

      if (ubRules.length > 0 && !truncated) {
        // A lint can start inside an instance. When Figma can't say where, a copy has no changes.
        var ubChanges = new Map();
        try {
          var ubAround = [];
          for (var ubOuter = parentOf(rootNode); ubOuter && ubOuter.type !== 'PAGE'; ubOuter = parentOf(ubOuter)) ubAround.unshift(ubOuter);
          ubChanges = ubAround.reduce(function(changes, outer) { return ubChangesAt(outer, changes); }, null);
        } catch (e) { /* a layer that can't be read */ }
        ubWalk(rootNode, 0, ubChanges);
      }
      if (truncated) {
        ubRules.filter(function(rule) { return findings[rule].length === 0; }).forEach(function(rule) {
          skippedRules.push({ rule: rule, reason: 'The lint reached its limit of ' + maxFindings + ' findings before this rule found anything. Ask for the rule by itself, or raise maxFindings.' });
        });
      }

      // ---- Build response ----
      var categories = [];
      var summaryObj = { critical: 0, warning: 0, info: 0, total: 0 };

      for (var rk = 0; rk < allRuleIds.length; rk++) {
        var ruleId = allRuleIds[rk];
        if (!findings[ruleId] || findings[ruleId].length === 0) continue;
        var sev = severityMap[ruleId];
        categories.push({
          rule: ruleId,
          severity: sev,
          wcagLevel: wcagLevelMap[ruleId] || null,
          count: findings[ruleId].length,
          description: ruleDescriptions[ruleId],
          nodes: findings[ruleId]
        });
        summaryObj[sev] = (summaryObj[sev] || 0) + findings[ruleId].length;
        summaryObj.total += findings[ruleId].length;
      }

      var responseData = {
        rootNodeId: rootNode.id,
        rootNodeName: rootNode.name,
        nodesScanned: nodesScanned,
        categories: categories,
        summary: summaryObj
      };

      if (notCompared.length > 0) {
        skippedRules.push({
          rule: 'wcag-color-only',
          reason: 'Nothing to compare these variants with: their set has no neutral variant, such as State=Rest, and its default one shows a state too. Not checked: ' +
            notCompared.slice(0, 10).join(', ') + (notCompared.length > 10 ? ' and ' + (notCompared.length - 10) + ' more' : '') + '.'
        });
      }
      if (skippedRules.length > 0) {
        responseData.skippedRules = skippedRules;
      }

      if (truncated) {
        responseData.warning = 'Showing first ' + maxFindings + ' findings...';
      }

      console.log('🌉 [Desktop Bridge] Lint complete: ' + summaryObj.total + ' findings across ' + nodesScanned + ' nodes');

      figma.ui.postMessage({
        type: 'LINT_DESIGN_RESULT',
        requestId: msg.requestId,
        success: true,
        data: responseData
      });

    } catch (error) {
      var errorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Lint design error:', errorMsg);
      figma.ui.postMessage({
        type: 'LINT_DESIGN_RESULT',
        requestId: msg.requestId,
        success: false,
        error: errorMsg
      });
    }
  }

  // ============================================================================
  // AUDIT_COMPONENT_ACCESSIBILITY — Deep accessibility audit for a component set
  // ============================================================================
  async function handleAuditComponentAccessibility(msg) {
    try {
      console.log('🌉 [Desktop Bridge] Running component accessibility audit...');

      // ---- Color science helpers (shared with lint) ----
      function auditLinearize(c) {
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      }
      function auditLuminance(r, g, b) {
        return 0.2126 * auditLinearize(r) + 0.7152 * auditLinearize(g) + 0.0722 * auditLinearize(b);
      }
      function auditContrastRatio(r1, g1, b1, r2, g2, b2) {
        var l1 = auditLuminance(r1, g1, b1);
        var l2 = auditLuminance(r2, g2, b2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      function auditRgbToHex(r, g, b) {
        var rr = Math.round(r * 255).toString(16);
        var gg = Math.round(g * 255).toString(16);
        var bb = Math.round(b * 255).toString(16);
        if (rr.length === 1) rr = '0' + rr;
        if (gg.length === 1) gg = '0' + gg;
        if (bb.length === 1) bb = '0' + bb;
        return '#' + rr.toUpperCase() + gg.toUpperCase() + bb.toUpperCase();
      }

      // ---- Color-blind simulation matrices ----
      // Brettel/Vienot transformation matrices for dichromatic vision
      var colorBlindMatrices = {
        protanopia: [
          [0.152286, 1.052583, -0.204868],
          [0.114503, 0.786281, 0.099216],
          [-0.003882, -0.048116, 1.051998]
        ],
        deuteranopia: [
          [0.367322, 0.860646, -0.227968],
          [0.280085, 0.672501, 0.047413],
          [-0.011820, 0.042940, 0.968881]
        ],
        tritanopia: [
          [1.255528, -0.076749, -0.178779],
          [-0.078411, 0.930809, 0.147602],
          [0.004733, 0.691367, 0.303900]
        ]
      };

      function simulateColorBlind(r, g, b, matrix) {
        var nr = Math.max(0, Math.min(1, matrix[0][0] * r + matrix[0][1] * g + matrix[0][2] * b));
        var ng = Math.max(0, Math.min(1, matrix[1][0] * r + matrix[1][1] * g + matrix[1][2] * b));
        var nb = Math.max(0, Math.min(1, matrix[2][0] * r + matrix[2][1] * g + matrix[2][2] * b));
        return { r: nr, g: ng, b: nb };
      }

      // ---- Node inspection helpers ----
      function auditGetFillColor(node) {
        try {
          var fills = node.fills;
          if (fills && fills.length > 0) {
            for (var i = fills.length - 1; i >= 0; i--) {
              if (fills[i].type === 'SOLID' && fills[i].visible !== false) {
                return { r: fills[i].color.r, g: fills[i].color.g, b: fills[i].color.b };
              }
            }
          }
        } catch (e) { /* skip */ }
        return null;
      }

      function auditGetStrokeColor(node) {
        try {
          var strokes = node.strokes;
          if (strokes && strokes.length > 0) {
            for (var i = strokes.length - 1; i >= 0; i--) {
              if (strokes[i].type === 'SOLID' && strokes[i].visible !== false) {
                return { r: strokes[i].color.r, g: strokes[i].color.g, b: strokes[i].color.b };
              }
            }
          }
        } catch (e) { /* skip */ }
        return null;
      }

      function auditGetEffectiveBg(node) {
        var current = parentOf(node);
        while (current) {
          try {
            if (current.fills && current.fills.length > 0) {
              for (var fi = current.fills.length - 1; fi >= 0; fi--) {
                var fill = current.fills[fi];
                if (fill.type === 'SOLID' && fill.visible !== false) {
                  return { r: fill.color.r, g: fill.color.g, b: fill.color.b };
                }
              }
            }
          } catch (e) { /* skip */ }
          current = parentOf(current);
        }
        return { r: 1, g: 1, b: 1 };
      }

      function auditHasChildOfType(node, types) {
        try {
          var children = liveChildren(node);
          for (var i = 0; i < children.length; i++) {
            var child = children[i];
            try {
              for (var t = 0; t < types.length; t++) {
                if (child.type === types[t]) return true;
              }
              // Recurse one level deeper for nested icons
              var inside = liveChildren(child);
              for (var j = 0; j < inside.length; j++) {
                try {
                  for (var t2 = 0; t2 < types.length; t2++) {
                    if (inside[j].type === types[t2]) return true;
                  }
                } catch (e) { /* skip */ }
              }
            } catch (e) { /* skip */ }
          }
        } catch (e) { /* skip */ }
        return false;
      }

      // Collect all text fill colors and background colors from a variant tree
      function auditCollectColorPairs(node, pairs, depth) {
        if (depth > 5) return;
        try {
          if (node.type === 'TEXT') {
            var fills = node.fills;
            if (fills && fills.length > 0) {
              for (var i = 0; i < fills.length; i++) {
                if (fills[i].type === 'SOLID' && fills[i].visible !== false) {
                  var bg = auditGetEffectiveBg(node);
                  pairs.push({
                    fg: { r: fills[i].color.r, g: fills[i].color.g, b: fills[i].color.b },
                    bg: bg,
                    nodeName: node.name,
                    nodeId: node.id
                  });
                  break;
                }
              }
            }
          }
          liveChildren(node).forEach(function(child) { auditCollectColorPairs(child, pairs, depth + 1); });
        } catch (e) { /* skip */ }
      }

      // ---- Resolve target node ----
      var targetNode;
      if (msg.nodeId) {
        targetNode = await lookUpNodeAsync(msg.nodeId);
        if (!targetNode) {
          throw new Error('Node not found: ' + msg.nodeId);
        }
      } else {
        // Try current selection
        var sel = figma.currentPage.selection;
        if (sel && sel.length === 1) {
          targetNode = sel[0].removed ? liveSelected(sel[0]) : sel[0];
          if (!targetNode) throw new Error("The selected layer can't be read. Select its component set, or provide a nodeId.");
        } else {
          throw new Error('No nodeId provided and no single node selected. Select a component set or provide a nodeId.');
        }
      }

      // If user selected a COMPONENT or INSTANCE, walk up to the COMPONENT_SET
      var componentSet = targetNode;
      if (targetNode.type === 'COMPONENT' && targetNode.parent && targetNode.parent.type === 'COMPONENT_SET') {
        componentSet = targetNode.parent;
      } else if (targetNode.type === 'INSTANCE') {
        try {
          var mainComponent = await targetNode.getMainComponentAsync();
          if (mainComponent && mainComponent.parent && mainComponent.parent.type === 'COMPONENT_SET') {
            componentSet = mainComponent.parent;
          } else if (mainComponent && mainComponent.type === 'COMPONENT') {
            componentSet = mainComponent;
          }
        } catch (e) { /* use target as-is */ }
      }

      var isComponentSet = componentSet.type === 'COMPONENT_SET';
      var isComponent = componentSet.type === 'COMPONENT';
      if (!isComponentSet && !isComponent) {
        throw new Error('Node "' + componentSet.name + '" is type ' + componentSet.type + '. Expected COMPONENT_SET or COMPONENT.');
      }

      // ---- Analyze variants ----
      var variants = isComponentSet ? componentSet.children : [componentSet];
      var variantCount = variants.length;

      // ---- Classify component as interactive vs presentational ----
      var interactiveNames = /^(button|link|input|checkbox|radio|switch|toggle|tab|select|slider|dropdown|menu-item|search|combobox|listbox)/i;
      var presentationalNames = /^(alert|badge|card|avatar|divider|skeleton|tooltip|tag|chip|banner|callout|notification|toast|icon|image|separator|progress|spinner|loader|breadcrumb|label|heading|paragraph|caption|stat|meter|indicator)/i;

      // Parse variant axes from variant names (e.g., "type=success, style=fill" → {type: [...], style: [...]})
      var variantAxes = {};
      var hasStateAxis = false;
      for (var vai = 0; vai < variants.length; vai++) {
        var vParts = variants[vai].name.split(',');
        for (var vpi = 0; vpi < vParts.length; vpi++) {
          var kv = vParts[vpi].trim().split('=');
          if (kv.length === 2) {
            var axisName = kv[0].trim().toLowerCase();
            var axisValue = kv[1].trim().toLowerCase();
            if (!variantAxes[axisName]) variantAxes[axisName] = [];
            if (variantAxes[axisName].indexOf(axisValue) === -1) {
              variantAxes[axisName].push(axisValue);
            }
            // Check if this axis contains interaction state values
            if (axisName === 'state' && /(hover|focus|pressed|disabled|active)/i.test(axisValue)) {
              hasStateAxis = true;
            }
          }
        }
      }

      var componentName = componentSet.name || '';
      var isInteractive = interactiveNames.test(componentName) || hasStateAxis;
      var isPresentational = !isInteractive && (presentationalNames.test(componentName) || !hasStateAxis);
      // If ambiguous, check if any variant mentions interaction states
      if (!isInteractive && !isPresentational) {
        for (var ami = 0; ami < variants.length; ami++) {
          if (/(hover|focus|pressed|disabled)/i.test(variants[ami].name)) {
            isInteractive = true;
            break;
          }
        }
        if (!isInteractive) isPresentational = true;
      }

      // What a variant that shows a state is compared with
      var neutralFor = isComponentSet ? neutralFinder(componentSet) : null;

      // 1. Coverage analysis — adapts to component classification
      var coverageStates = ['default', 'hover', 'focus', 'disabled', 'error', 'active', 'loading'];

      var coveredCount = 0;
      var totalStates = 0;
      var missingStates = [];
      var statesCovered = {};
      var statesFound = {};
      var coverageLabel = '';
      var variantAxisCoverage = null;

      if (isInteractive) {
        // Interactive components: check for interaction states
        coverageLabel = 'interactive-states';
        coverageStates.forEach(function(state) {
          var showing;
          if (state === 'default') {
            // The variant that people see at rest, or the component itself
            showing = isComponentSet ? restingFinder(componentSet)(componentSet.defaultVariant) : componentSet;
          } else {
            showing = variants.find(function(variant) {
              return (isComponentSet ? statesOf(variant) : readWords(wordsIn(variant.name), false).states).indexOf(state) !== -1;
            });
          }
          statesCovered[state] = !!showing;
          statesFound[state] = showing ? showing.name : null;
        });
        for (var sk3 in statesCovered) {
          totalStates++;
          if (statesCovered[sk3]) {
            coveredCount++;
          } else {
            missingStates.push(sk3);
          }
        }
      } else {
        // Presentational components: check variant axis completeness
        coverageLabel = 'variant-axes';
        // Calculate expected combinations vs actual
        var axisNames = [];
        var axisCounts = [];
        var expectedCombinations = 1;
        for (var axName in variantAxes) {
          axisNames.push(axName);
          axisCounts.push(variantAxes[axName].length);
          expectedCombinations *= variantAxes[axName].length;
        }
        // Score: actual variants / expected combinations (capped at 100%)
        var axisCoverageRatio = expectedCombinations > 0 ? Math.min(1, variantCount / expectedCombinations) : 1;
        coveredCount = variantCount;
        totalStates = expectedCombinations;
        variantAxisCoverage = {
          axes: variantAxes,
          axisCount: axisNames.length,
          expectedCombinations: expectedCombinations,
          actualVariants: variantCount,
          completeness: Math.round(axisCoverageRatio * 100) + '%'
        };
        // For presentational, no "missing states" — instead note if combinations are incomplete
        if (variantCount < expectedCombinations) {
          missingStates.push(variantCount + '/' + expectedCombinations + ' axis combinations present');
        }
      }

      // 2. Focus indicator quality
      var focusAnalysis = { hasVariant: false, hasVisibleIndicator: false, contrastRatio: null, details: '' };
      if (statesCovered['focus'] && isComponentSet) {
        focusAnalysis.hasVariant = true;
        for (var fvi = 0; fvi < variants.length; fvi++) {
          if (statesOf(variants[fvi]).indexOf('focus') !== -1) {
            var focusNode = variants[fvi];
            var marks = focusMarks(focusNode);
            var atRest = unfocused(componentSet, focusNode);
            var alsoAtRest = new Set(atRest ? focusMarks(atRest).map(function(mark) { return mark.key; }) : []);
            // What only focus shows, a border before a shadow. Or else one on the variant itself.
            var best = function(list) { return list.find(function(mark) { return mark.color; }) || list[0]; };
            var shown = best(marks.filter(function(mark) { return !alsoAtRest.has(mark.key); }))
              || best(marks.filter(function(mark) { return mark.layer === focusNode; }));
            if (!shown) {
              focusAnalysis.details = 'Focus variant exists but no visible stroke or shadow detected';
              break;
            }
            focusAnalysis.hasVisibleIndicator = true;
            focusAnalysis.details = (shown.kind === 'stroke' ? 'Focus ring (stroke)' : 'Focus indicator via ' + shown.kind)
              + (shown.layer === focusNode ? '' : ' on the layer "' + shown.layer.name + '"');
            if (shown.color) {
              // A ring that's larger than the variant goes around it, so it's seen against what's behind that
              var goesAround = shown.layer.width > focusNode.width || shown.layer.height > focusNode.height;
              var fBg = auditGetEffectiveBg(goesAround ? focusNode : shown.layer);
              var fRatio = auditContrastRatio(shown.color.r, shown.color.g, shown.color.b, fBg.r, fBg.g, fBg.b);
              focusAnalysis.contrastRatio = parseFloat(fRatio.toFixed(1));
              focusAnalysis.details += ' with ' + fRatio.toFixed(1) + ':1 contrast';
            }
            break;
          }
        }
      } else if (!statesCovered['focus']) {
        focusAnalysis.details = 'No focus/focused variant found';
      }

      // 3. Non-color differentiation: each variant that shows a state, compared with a neutral one
      var colorDifferentiation = { issues: [], checked: 0 };
      if (isComponentSet) {
        var comparedStates = ['error', 'warning', 'success', 'disabled', 'active'];
        var notCompared = [];
        variants.forEach(function(variant) {
          var state = statesOf(variant).find(function(shown) { return comparedStates.indexOf(shown) !== -1; });
          if (!state) return;
          var neutralVariant = isInteractive ? neutralFor(variant) : null;
          if (!neutralVariant) {
            notCompared.push(variant.name);
            return;
          }
          colorDifferentiation.checked++;
          var stateFill = auditGetFillColor(variant);
          var neutralFill = auditGetFillColor(neutralVariant);
          var hasIcon = auditHasChildOfType(variant, ['VECTOR', 'BOOLEAN_OPERATION', 'INSTANCE']);
          var hasStroke = auditGetStrokeColor(variant) !== null;
          var colorDiffers = stateFill && neutralFill && (stateFill.r !== neutralFill.r || stateFill.g !== neutralFill.g || stateFill.b !== neutralFill.b);
          if (colorDiffers && !hasIcon && !hasStroke) {
            colorDifferentiation.issues.push({
              variant: variant.name,
              state: state,
              comparedWith: neutralVariant.name,
              variantColor: auditRgbToHex(stateFill.r, stateFill.g, stateFill.b),
              defaultColor: auditRgbToHex(neutralFill.r, neutralFill.g, neutralFill.b),
              suggestion: 'Add icon, border, or text indicator beyond color'
            });
          }
        });
        if (notCompared.length > 0) {
          colorDifferentiation.notCompared = notCompared;
          colorDifferentiation.note = isInteractive
            ? 'Nothing to compare these variants with, so color has no score: the set has no neutral variant, such as State=Rest, and its default one shows a state too.'
            : "These variants weren't compared, so color has no score. In a component people don't interact with, such variants often differ in their text, and this check doesn't see that.";
        }
      }

      // 4. Target size analysis
      // WCAG 2.5.8 applies to interactive targets — presentational components
      // (badges, avatars, progress bars) are not tap targets by definition.
      // Skip target size checking for presentational components to avoid false positives.
      var targetSizeAnalysis = { minWidth: Infinity, minHeight: Infinity, variants: [], issues: [] };
      var minTarget = msg.targetSize || 24; // Default WCAG 2.5.8 minimum
      for (var tvi = 0; tvi < variants.length; tvi++) {
        try {
          var tw = variants[tvi].width;
          var th = variants[tvi].height;
          if (typeof tw === 'number' && typeof th === 'number') {
            targetSizeAnalysis.variants.push({ name: variants[tvi].name, width: tw, height: th });
            if (tw < targetSizeAnalysis.minWidth) targetSizeAnalysis.minWidth = tw;
            if (th < targetSizeAnalysis.minHeight) targetSizeAnalysis.minHeight = th;
            // Only flag target size issues for interactive components
            if (isInteractive && (tw < minTarget || th < minTarget)) {
              targetSizeAnalysis.issues.push({
                variant: variants[tvi].name,
                width: tw,
                height: th,
                required: minTarget + 'x' + minTarget
              });
            }
          }
        } catch (e) { /* skip */ }
      }
      if (targetSizeAnalysis.minWidth === Infinity) targetSizeAnalysis.minWidth = null;
      if (targetSizeAnalysis.minHeight === Infinity) targetSizeAnalysis.minHeight = null;

      // 5. Annotation completeness
      var annotations = { hasDescription: false, description: '', hasA11yNotes: false, a11yNotes: '' };
      try {
        var desc = componentSet.description || '';
        if (desc.trim().length > 0) {
          annotations.hasDescription = true;
          annotations.description = desc.substring(0, 200);
        }
        if (/aria|accessibility|a11y|screen.?reader|keyboard|role|tab.?order/i.test(desc)) {
          annotations.hasA11yNotes = true;
          // Extract just the a11y-relevant section
          var lines = desc.split('\n');
          var a11yLines = [];
          for (var ali = 0; ali < lines.length; ali++) {
            if (/aria|accessibility|a11y|screen.?reader|keyboard|role|tab.?order/i.test(lines[ali])) {
              a11yLines.push(lines[ali].trim());
            }
          }
          annotations.a11yNotes = a11yLines.join('; ').substring(0, 300);
        }
      } catch (e) { /* skip */ }

      // 6. Color-blind simulation
      var colorBlindAnalysis = { simulations: [], issues: [] };
      // Collect all text/bg color pairs from the default variant, or the component itself
      var sampleVariant = isComponentSet ? componentSet.defaultVariant : componentSet;
      var colorPairs = [];
      auditCollectColorPairs(sampleVariant, colorPairs, 0);

      // Also check component fill against its background
      var compFill = auditGetFillColor(sampleVariant);
      var compBg = auditGetEffectiveBg(sampleVariant);
      if (compFill) {
        colorPairs.push({ fg: compFill, bg: compBg, nodeName: sampleVariant.name + ' (fill)', nodeId: sampleVariant.id });
      }

      var cbTypes = ['protanopia', 'deuteranopia', 'tritanopia'];
      for (var cbi = 0; cbi < cbTypes.length; cbi++) {
        var cbType = cbTypes[cbi];
        var matrix = colorBlindMatrices[cbType];
        var failingPairs = [];
        for (var cpi = 0; cpi < Math.min(colorPairs.length, 20); cpi++) {
          var pair = colorPairs[cpi];
          var simFg = simulateColorBlind(pair.fg.r, pair.fg.g, pair.fg.b, matrix);
          var simBg = simulateColorBlind(pair.bg.r, pair.bg.g, pair.bg.b, matrix);
          var originalRatio = auditContrastRatio(pair.fg.r, pair.fg.g, pair.fg.b, pair.bg.r, pair.bg.g, pair.bg.b);
          var simRatio = auditContrastRatio(simFg.r, simFg.g, simFg.b, simBg.r, simBg.g, simBg.b);
          // Flag if simulated contrast drops below 4.5:1 (AA) when original was passing
          if (originalRatio >= 4.5 && simRatio < 4.5) {
            failingPairs.push({
              nodeName: pair.nodeName,
              originalRatio: parseFloat(originalRatio.toFixed(1)),
              simulatedRatio: parseFloat(simRatio.toFixed(1)),
              originalFg: auditRgbToHex(pair.fg.r, pair.fg.g, pair.fg.b),
              simulatedFg: auditRgbToHex(simFg.r, simFg.g, simFg.b)
            });
          }
          // Also flag if contrast drops significantly (>30% reduction) even if still passing
          if (originalRatio >= 4.5 && simRatio >= 4.5 && (simRatio / originalRatio) < 0.7) {
            failingPairs.push({
              nodeName: pair.nodeName,
              originalRatio: parseFloat(originalRatio.toFixed(1)),
              simulatedRatio: parseFloat(simRatio.toFixed(1)),
              originalFg: auditRgbToHex(pair.fg.r, pair.fg.g, pair.fg.b),
              simulatedFg: auditRgbToHex(simFg.r, simFg.g, simFg.b),
              note: 'Significant contrast reduction (>30%)'
            });
          }
        }
        colorBlindAnalysis.simulations.push({
          type: cbType,
          pairsChecked: Math.min(colorPairs.length, 20),
          issues: failingPairs.length,
          details: failingPairs
        });
        if (failingPairs.length > 0) {
          colorBlindAnalysis.issues.push(cbType + ': ' + failingPairs.length + ' color pair(s) lose sufficient contrast');
        }
      }

      // ---- Compute overall score ----
      var scores = {};
      // Coverage: percentage of states (interactive) or axis combinations (presentational)
      scores.variantCoverage = totalStates > 0 ? Math.round((coveredCount / totalStates) * 100) : 100;
      // Focus indicator: 0 (missing), 50 (exists but no indicator), 100 (good indicator)
      // For presentational: N/A → score 100 (don't penalize)
      scores.focusIndicator = isPresentational ? 100 : (!focusAnalysis.hasVariant ? 0 : (!focusAnalysis.hasVisibleIndicator ? 50 : 100));
      // Color differentiation: 100 if no issues, decremented per issue. No score when
      // there were variants to compare and nothing to compare them with: that's no pass.
      scores.colorDifferentiation = colorDifferentiation.checked === 0 ? (colorDifferentiation.notCompared ? null : 100) : Math.max(0, Math.round(((colorDifferentiation.checked - colorDifferentiation.issues.length) / colorDifferentiation.checked) * 100));
      // Target size: N/A for presentational (not tap targets), scored for interactive
      scores.targetSize = isPresentational ? 100 : (targetSizeAnalysis.issues.length === 0 ? 100 : Math.max(0, Math.round(((targetSizeAnalysis.variants.length - targetSizeAnalysis.issues.length) / Math.max(1, targetSizeAnalysis.variants.length)) * 100)));
      // Annotations: 0 (nothing), 50 (description only), 100 (has a11y notes)
      scores.annotations = annotations.hasA11yNotes ? 100 : (annotations.hasDescription ? 50 : 0);
      // Color blind: percentage of simulations with no issues
      var cbPassCount = 0;
      for (var cbsi = 0; cbsi < colorBlindAnalysis.simulations.length; cbsi++) {
        if (colorBlindAnalysis.simulations[cbsi].issues === 0) cbPassCount++;
      }
      scores.colorBlindSafety = colorBlindAnalysis.simulations.length > 0 ? Math.round((cbPassCount / colorBlindAnalysis.simulations.length) * 100) : 100;

      // Overall weighted score — weights differ by component classification
      var weights = isInteractive
        // Interactive: focus and states matter most
        ? { variantCoverage: 20, focusIndicator: 20, colorDifferentiation: 15, targetSize: 15, annotations: 10, colorBlindSafety: 20 }
        // Presentational: variant completeness and color safety matter most, focus is N/A
        : { variantCoverage: 25, colorDifferentiation: 25, annotations: 15, colorBlindSafety: 25, targetSize: 10 };
      // A category without a score leaves its weight to the others.
      var scored = Object.keys(weights).filter(function(category) { return scores[category] !== null; });
      var overall = Math.round(
        scored.reduce(function(sum, category) { return sum + scores[category] * weights[category]; }, 0) /
        scored.reduce(function(sum, category) { return sum + weights[category]; }, 0)
      );

      // ---- Build response ----
      var coverageSection;
      if (isInteractive) {
        coverageSection = {
          mode: 'interactive-states',
          found: statesFound,
          missing: missingStates,
          coverage: coveredCount + '/' + totalStates
        };
      } else {
        coverageSection = {
          mode: 'variant-axes',
          axes: variantAxisCoverage,
          coverage: coveredCount + '/' + totalStates
        };
      }

      var auditResult = {
        component: {
          id: componentSet.id,
          name: componentSet.name,
          type: componentSet.type,
          variantCount: variantCount,
          classification: isInteractive ? 'interactive' : 'presentational'
        },
        overallScore: overall,
        scores: scores,
        variantCoverage: coverageSection,
        focusIndicator: isInteractive ? focusAnalysis : { notApplicable: true, details: 'Focus indicators are not expected for presentational components' },
        colorDifferentiation: colorDifferentiation,
        targetSize: isInteractive ? {
          minimum: minTarget + 'x' + minTarget,
          smallest: targetSizeAnalysis.minWidth + 'x' + targetSizeAnalysis.minHeight,
          issues: targetSizeAnalysis.issues
        } : { notApplicable: true, details: 'Target size checks apply to interactive components (WCAG 2.5.8 is about tap targets)', smallest: targetSizeAnalysis.minWidth + 'x' + targetSizeAnalysis.minHeight },
        annotations: annotations,
        colorBlindSimulation: colorBlindAnalysis,
        recommendations: []
      };

      // Generate recommendations — classification-aware
      if (isInteractive) {
        if (!focusAnalysis.hasVariant) {
          auditResult.recommendations.push({ priority: 'high', area: 'focus', message: 'Add a focus/focused variant with a visible focus ring (WCAG 2.4.7)' });
        } else if (!focusAnalysis.hasVisibleIndicator) {
          auditResult.recommendations.push({ priority: 'medium', area: 'focus', message: 'Focus variant exists but lacks visible indicator — add a border or shadow' });
        }
      }
      if (colorDifferentiation.issues.length > 0) {
        auditResult.recommendations.push({ priority: 'high', area: 'color', message: 'Add non-color indicators (icons, borders, text) to ' + colorDifferentiation.issues.length + ' state variant(s) (WCAG 1.4.1)' });
      }
      if (targetSizeAnalysis.issues.length > 0) {
        auditResult.recommendations.push({ priority: 'high', area: 'target-size', message: targetSizeAnalysis.issues.length + ' variant(s) below ' + minTarget + 'x' + minTarget + 'px minimum target size (WCAG 2.5.8)' });
      }
      if (!annotations.hasDescription) {
        auditResult.recommendations.push({ priority: 'medium', area: 'documentation', message: 'Add a component description with usage guidelines' });
      }
      if (!annotations.hasA11yNotes) {
        var a11yHint = isInteractive
          ? 'Add accessibility notes (ARIA role, keyboard interactions, screen reader behavior)'
          : 'Add accessibility notes (ARIA role, live region behavior, semantic usage)';
        auditResult.recommendations.push({ priority: 'medium', area: 'documentation', message: a11yHint });
      }
      if (colorBlindAnalysis.issues.length > 0) {
        auditResult.recommendations.push({ priority: 'medium', area: 'color-blind', message: colorBlindAnalysis.issues.join('; ') });
      }
      if (isInteractive) {
        for (var msi = 0; msi < missingStates.length; msi++) {
          var ms = missingStates[msi];
          if (ms === 'focus' || ms === 'disabled') {
            auditResult.recommendations.push({ priority: 'medium', area: 'states', message: 'Consider adding a "' + ms + '" variant for complete interactive state coverage' });
          }
        }
      } else if (variantAxisCoverage && variantCount < variantAxisCoverage.expectedCombinations) {
        auditResult.recommendations.push({ priority: 'low', area: 'coverage', message: variantCount + ' of ' + variantAxisCoverage.expectedCombinations + ' axis combinations present — consider adding missing variants for completeness' });
      }

      console.log('🌉 [Desktop Bridge] Component audit complete: score ' + overall + '/100 for "' + componentSet.name + '"');

      figma.ui.postMessage({
        type: 'AUDIT_COMPONENT_ACCESSIBILITY_RESULT',
        requestId: msg.requestId,
        success: true,
        data: auditResult
      });

    } catch (error) {
      var auditErrorMsg = error && error.message ? error.message : String(error);
      console.error('🌉 [Desktop Bridge] Component accessibility audit error:', auditErrorMsg);
      figma.ui.postMessage({
        type: 'AUDIT_COMPONENT_ACCESSIBILITY_RESULT',
        requestId: msg.requestId,
        success: false,
        error: auditErrorMsg
      });
    }
  }

  // ============================================================================
  // FIGJAM TOOLS — Only functional when editorType === 'figjam'
  // ============================================================================

  // CREATE_STICKY - Create a sticky note
  async function handleCreateSticky(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_STICKY is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Creating sticky note');

      var sticky = figma.createSticky();
      await figma.loadFontAsync(sticky.text.fontName);
      sticky.text.characters = msg.text || '';

      if (typeof msg.x === 'number') sticky.x = msg.x;
      if (typeof msg.y === 'number') sticky.y = msg.y;

      // Set sticky color if provided
      if (msg.color) {
        var stickyColor = __stickyColors[msg.color.toUpperCase()];
        if (stickyColor) {
          sticky.fills = [{ type: 'SOLID', color: stickyColor }];
        }
      }

      figma.ui.postMessage({
        type: 'CREATE_STICKY_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { id: sticky.id, type: sticky.type, name: sticky.name, x: sticky.x, y: sticky.y }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Create sticky error:', error);
      figma.ui.postMessage({
        type: 'CREATE_STICKY_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // CREATE_STICKIES - Batch create sticky notes
  async function handleCreateStickies(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_STICKIES is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Batch creating sticky notes:', msg.stickies.length);

      var created = [];
      var failed = [];

      // Load font once for all stickies (they all share the same default font)
      var stickyFontLoaded = false;

      for (var si = 0; si < msg.stickies.length; si++) {
        var batchSticky = null;
        try {
          var spec = msg.stickies[si];
          batchSticky = figma.createSticky();
          if (!stickyFontLoaded) {
            await figma.loadFontAsync(batchSticky.text.fontName);
            stickyFontLoaded = true;
          }
          batchSticky.text.characters = spec.text || '';

          if (typeof spec.x === 'number') batchSticky.x = spec.x;
          if (typeof spec.y === 'number') batchSticky.y = spec.y;

          if (spec.color) {
            var sc = __stickyColors[spec.color.toUpperCase()];
            if (sc) {
              batchSticky.fills = [{ type: 'SOLID', color: sc }];
            }
          }

          created.push({ id: batchSticky.id, type: batchSticky.type, name: batchSticky.name, x: batchSticky.x, y: batchSticky.y });
        } catch (e) {
          // A sticky created before the throw EXISTS on the board but is in
          // neither list — report its id so the caller can find or remove it.
          failed.push({ index: si, id: batchSticky ? batchSticky.id : undefined, error: e.message || String(e) });
        }
      }

      figma.ui.postMessage({
        type: 'CREATE_STICKIES_RESULT',
        requestId: msg.requestId,
        success: failed.length === 0,
        data: { created: created.length, failed: failed.length, results: created, errors: failed }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Batch create stickies error:', error);
      figma.ui.postMessage({
        type: 'CREATE_STICKIES_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // CREATE_CONNECTOR - Connect two nodes with a connector
  async function handleCreateConnector(msg) {
    var connector = null;
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_CONNECTOR is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Creating connector');

      // Validate endpoints FIRST — a stale nodeId is the most common caller
      // error, and creating the connector before checking guaranteed an
      // endpoint-less orphan on every such call.
      var startLookup = await getLiveNodeAsync(msg.startNodeId);
      var endLookup = await getLiveNodeAsync(msg.endNodeId);
      var startNode = startLookup.node;
      var endNode = endLookup.node;

      if (startLookup.deleted) throw deletedNodeError(msg.startNodeId);
      if (!startNode) throw new Error('Start node not found: ' + msg.startNodeId);
      if (endLookup.deleted) throw deletedNodeError(msg.endNodeId);
      if (!endNode) throw new Error('End node not found: ' + msg.endNodeId);

      connector = figma.createConnector();

      connector.connectorStart = {
        endpointNodeId: msg.startNodeId,
        magnet: msg.startMagnet || 'AUTO'
      };
      connector.connectorEnd = {
        endpointNodeId: msg.endNodeId,
        magnet: msg.endMagnet || 'AUTO'
      };

      // Set label text if provided
      if (msg.label) {
        // A new connector's fontName reads as an empty font, so loading it
        // always failed. Inter Medium is the font a connector's text uses.
        await figma.loadFontAsync({ family: 'Inter', style: 'Medium' });
        connector.text.characters = msg.label;
      }

      figma.ui.postMessage({
        type: 'CREATE_CONNECTOR_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { id: connector.id, type: connector.type, name: connector.name }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Create connector error:', error);
      var connectorRemoved = false;
      if (connector) {
        try { connector.remove(); connectorRemoved = true; } catch (e) {}
      }
      figma.ui.postMessage({
        type: 'CREATE_CONNECTOR_RESULT',
        requestId: msg.requestId,
        success: false,
        error: (error.message || String(error)) + (connectorRemoved ? ' (partially-created node was removed)' : '')
      });
    }
  }

  // CREATE_SECTION - Create a section on FigJam board
  async function handleCreateSection(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_SECTION is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Creating section');

      var section = figma.createSection();
      if (msg.name) section.name = msg.name;
      if (typeof msg.x === 'number') section.x = msg.x;
      if (typeof msg.y === 'number') section.y = msg.y;
      if (typeof msg.width === 'number' && typeof msg.height === 'number') {
        section.resizeWithoutConstraints(msg.width, msg.height);
      }
      if (msg.fillColor) {
        var scHex = msg.fillColor.replace('#', '');
        var scR = parseInt(scHex.substring(0, 2), 16) / 255;
        var scG = parseInt(scHex.substring(2, 4), 16) / 255;
        var scB = parseInt(scHex.substring(4, 6), 16) / 255;
        section.fills = [{ type: 'SOLID', color: { r: scR, g: scG, b: scB } }];
      }

      figma.ui.postMessage({
        type: 'CREATE_SECTION_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          id: section.id,
          type: section.type,
          name: section.name,
          x: section.x,
          y: section.y,
          width: section.width,
          height: section.height
        }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Create section error:', error);
      figma.ui.postMessage({
        type: 'CREATE_SECTION_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // CREATE_SHAPE_WITH_TEXT - Create a labeled shape
  async function handleCreateShapeWithText(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_SHAPE_WITH_TEXT is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Creating shape with text');

      var shape = figma.createShapeWithText();

      // Set shape type if provided
      if (msg.shapeType) {
        shape.shapeType = msg.shapeType;
      }

      // Set position
      if (typeof msg.x === 'number') shape.x = msg.x;
      if (typeof msg.y === 'number') shape.y = msg.y;

      // Resize (before text so text reflows to fit)
      if (typeof msg.width === 'number' && typeof msg.height === 'number') {
        shape.resize(msg.width, msg.height);
      } else if (typeof msg.width === 'number') {
        shape.resize(msg.width, shape.height);
      } else if (typeof msg.height === 'number') {
        shape.resize(shape.width, msg.height);
      }

      // Fill color
      if (msg.fillColor) {
        var fHex = msg.fillColor.replace('#', '');
        var fR = parseInt(fHex.substring(0, 2), 16) / 255;
        var fG = parseInt(fHex.substring(2, 4), 16) / 255;
        var fB = parseInt(fHex.substring(4, 6), 16) / 255;
        shape.fills = [{ type: 'SOLID', color: { r: fR, g: fG, b: fB } }];
      }

      // Stroke color
      if (msg.strokeColor) {
        var sHex = msg.strokeColor.replace('#', '');
        var sR = parseInt(sHex.substring(0, 2), 16) / 255;
        var sG = parseInt(sHex.substring(2, 4), 16) / 255;
        var sB = parseInt(sHex.substring(4, 6), 16) / 255;
        shape.strokes = [{ type: 'SOLID', color: { r: sR, g: sG, b: sB } }];
        shape.strokeWeight = 1;
      }

      // Dash pattern
      if (msg.strokeDashPattern) {
        var parts = msg.strokeDashPattern.split(',').map(function(p) { return parseFloat(p.trim()); });
        shape.dashPattern = parts;
      }

      // Set text (after resize so text reflows to fit new size)
      if (msg.text) {
        try {
          await figma.loadFontAsync(shape.text.fontName);
        } catch (e) {
          await figma.loadFontAsync({ family: 'Inter', style: 'Medium' });
          shape.text.fontName = { family: 'Inter', style: 'Medium' };
        }
        shape.text.characters = msg.text;
        if (typeof msg.fontSize === 'number') {
          shape.text.fontSize = msg.fontSize;
        }
      }

      figma.ui.postMessage({
        type: 'CREATE_SHAPE_WITH_TEXT_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { id: shape.id, type: shape.type, name: shape.name, x: shape.x, y: shape.y, width: shape.width, height: shape.height }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Create shape with text error:', error);
      figma.ui.postMessage({
        type: 'CREATE_SHAPE_WITH_TEXT_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // CREATE_TABLE - Create a table with data
  async function handleCreateTable(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_TABLE is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Creating table:', msg.rows, 'x', msg.columns);

      var ctTable = figma.createTable(msg.rows, msg.columns);

      if (typeof msg.x === 'number') ctTable.x = msg.x;
      if (typeof msg.y === 'number') ctTable.y = msg.y;

      // Populate cells if data provided
      if (msg.data && Array.isArray(msg.data)) {
        for (var row = 0; row < msg.data.length && row < msg.rows; row++) {
          for (var col = 0; col < msg.data[row].length && col < msg.columns; col++) {
            var cell = ctTable.cellAt(row, col);
            if (cell && msg.data[row][col] != null) {
              await figma.loadFontAsync(cell.text.fontName);
              cell.text.characters = String(msg.data[row][col]);
            }
          }
        }
      }

      figma.ui.postMessage({
        type: 'CREATE_TABLE_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { id: ctTable.id, type: ctTable.type, name: ctTable.name, rows: msg.rows, columns: msg.columns }
      });

    } catch (error) {
      // A font-load failure mid cell-loop leaves a half-populated table.
      var ctTableRemoved = false;
      if (typeof ctTable !== 'undefined' && ctTable) {
        try { ctTable.remove(); ctTableRemoved = true; } catch (removeErr) {}
      }
      console.error('🌉 [Desktop Bridge] Create table error:', error);
      figma.ui.postMessage({
        type: 'CREATE_TABLE_RESULT',
        requestId: msg.requestId,
        success: false,
        error: (error.message || String(error)) + (ctTableRemoved ? ' (partially-created node was removed)' : '')
      });
    }
  }

  // CREATE_CODE_BLOCK - Create a code block
  async function handleCreateCodeBlock(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('CREATE_CODE_BLOCK is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Creating code block');

      var codeBlock = figma.createCodeBlock();

      // Code blocks require Source Code Pro font, fall back to Inter if unavailable
      try {
        await figma.loadFontAsync({ family: 'Source Code Pro', style: 'Medium' });
      } catch (e) {
        await figma.loadFontAsync({ family: 'Inter', style: 'Medium' });
      }

      if (msg.code) {
        codeBlock.code = msg.code;
      }
      if (msg.language) {
        codeBlock.codeLanguage = msg.language;
      }

      if (typeof msg.x === 'number') codeBlock.x = msg.x;
      if (typeof msg.y === 'number') codeBlock.y = msg.y;

      figma.ui.postMessage({
        type: 'CREATE_CODE_BLOCK_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { id: codeBlock.id, type: codeBlock.type, name: codeBlock.name, x: codeBlock.x, y: codeBlock.y }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Create code block error:', error);
      figma.ui.postMessage({
        type: 'CREATE_CODE_BLOCK_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // GET_BOARD_CONTENTS - Read all FigJam nodes from the current page
  async function handleGetBoardContents(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('GET_BOARD_CONTENTS is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Reading board contents');

      var maxNodes = msg.maxNodes || 500;
      var filterTypes = msg.nodeTypes || null;

      // FigJam node types we care about
      var figjamTypes = ['STICKY', 'SHAPE_WITH_TEXT', 'CONNECTOR', 'TABLE', 'CODE_BLOCK', 'SECTION', 'FRAME', 'TEXT'];

      var allNodes = figma.currentPage.children;
      var results = [];
      var truncated = false;

      for (var ni = 0; ni < allNodes.length && results.length < maxNodes; ni++) {
        var node = allNodes[ni];

        // Skip if filtering and this type isn't in the filter list
        if (filterTypes && filterTypes.indexOf(node.type) === -1) continue;
        // Skip if not a FigJam-relevant type
        if (!filterTypes && figjamTypes.indexOf(node.type) === -1) continue;

        var entry = {
          id: node.id,
          type: node.type,
          name: node.name,
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height
        };

        // Extract text content based on node type
        if (node.type === 'STICKY') {
          entry.text = node.text ? node.text.characters : '';
          if (node.fills && node.fills.length > 0 && node.fills[0].color) {
            entry.color = node.fills[0].color;
          }
        } else if (node.type === 'SHAPE_WITH_TEXT') {
          entry.text = node.text ? node.text.characters : '';
          entry.shapeType = node.shapeType || 'ROUNDED_RECTANGLE';
        } else if (node.type === 'CONNECTOR') {
          entry.connectorStart = node.connectorStart || null;
          entry.connectorEnd = node.connectorEnd || null;
          entry.text = node.text ? node.text.characters : '';
        } else if (node.type === 'CODE_BLOCK') {
          entry.code = node.code || '';
          entry.codeLanguage = node.codeLanguage || '';
        } else if (node.type === 'TABLE') {
          entry.numRows = node.numRows;
          entry.numColumns = node.numColumns;
          // Read first 10 rows of cell data to avoid huge payloads
          var cellData = [];
          var maxCellRows = Math.min(node.numRows, 10);
          for (var row = 0; row < maxCellRows; row++) {
            var rowData = [];
            for (var col = 0; col < node.numColumns; col++) {
              try {
                var cell = node.cellAt(row, col);
                rowData.push(cell && cell.text ? cell.text.characters : '');
              } catch (e) {
                rowData.push('');
              }
            }
            cellData.push(rowData);
          }
          entry.cellData = cellData;
          if (node.numRows > 10) entry.cellDataTruncated = true;
        } else if (node.type === 'SECTION') {
          entry.childCount = node.children ? node.children.length : 0;
        } else if (node.type === 'TEXT') {
          entry.text = node.characters || '';
        }

        results.push(entry);
      }

      if (results.length >= maxNodes) truncated = true;

      figma.ui.postMessage({
        type: 'GET_BOARD_CONTENTS_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          nodes: results,
          totalFound: results.length,
          truncated: truncated,
          page: figma.currentPage.name
        }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Get board contents error:', error);
      figma.ui.postMessage({
        type: 'GET_BOARD_CONTENTS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // GET_CONNECTIONS - Read the connection graph from the board
  async function handleGetConnections(msg) {
    try {
      if (__editorType !== 'figjam') {
        throw new Error('GET_CONNECTIONS is only available in FigJam files');
      }
      console.log('🌉 [Desktop Bridge] Reading connection graph');

      var connectors = figma.currentPage.findAll(function(n) { return n.type === 'CONNECTOR'; });
      var edges = [];
      var nodeMap = {};

      for (var ci = 0; ci < connectors.length; ci++) {
        var conn = connectors[ci];
        var startId = conn.connectorStart ? conn.connectorStart.endpointNodeId : null;
        var endId = conn.connectorEnd ? conn.connectorEnd.endpointNodeId : null;
        var label = conn.text ? conn.text.characters : '';

        edges.push({
          connectorId: conn.id,
          startNodeId: startId,
          endNodeId: endId,
          label: label
        });

        // Build a lookup of connected nodes with their names/types
        if (startId && !nodeMap[startId]) {
          var startNode = await figma.getNodeByIdAsync(startId);
          if (startNode) {
            nodeMap[startId] = {
              id: startId,
              type: startNode.type,
              name: startNode.name,
              text: startNode.text ? startNode.text.characters : (startNode.characters || '')
            };
          }
        }
        if (endId && !nodeMap[endId]) {
          var endNode = await figma.getNodeByIdAsync(endId);
          if (endNode) {
            nodeMap[endId] = {
              id: endId,
              type: endNode.type,
              name: endNode.name,
              text: endNode.text ? endNode.text.characters : (endNode.characters || '')
            };
          }
        }
      }

      figma.ui.postMessage({
        type: 'GET_CONNECTIONS_RESULT',
        requestId: msg.requestId,
        success: true,
        data: {
          edges: edges,
          connectedNodes: nodeMap,
          totalConnectors: connectors.length,
          totalConnectedNodes: Object.keys(nodeMap).length
        }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Get connections error:', error);
      figma.ui.postMessage({
        type: 'GET_CONNECTIONS_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }

  // ============================================================================
  // TEXT STYLES
  // ============================================================================

  // GET_TEXT_STYLES - Get all local text styles
  async function handleGetTextStyles(msg) {
    try {
      var textStyles = await figma.getLocalTextStylesAsync();
      var styles = [];
      for (var si = 0; si < textStyles.length; si++) {
        var style = textStyles[si];
        styles.push({
          id: style.id,
          name: style.name,
          description: style.description || '',
          fontSize: style.fontSize,
          fontFamily: style.fontName ? style.fontName.family : 'unknown',
          fontStyle: style.fontName ? style.fontName.style : 'unknown',
          letterSpacing: style.letterSpacing,
          lineHeight: style.lineHeight,
          textCase: style.textCase,
          textDecoration: style.textDecoration
        });
      }
      console.log('🌉 [Desktop Bridge] Got ' + styles.length + ' text styles');

      figma.ui.postMessage({
        type: 'GET_TEXT_STYLES_RESULT',
        requestId: msg.requestId,
        success: true,
        data: { styles: styles, count: styles.length }
      });

    } catch (error) {
      console.error('🌉 [Desktop Bridge] Get text styles error:', error);
      figma.ui.postMessage({
        type: 'GET_TEXT_STYLES_RESULT',
        requestId: msg.requestId,
        success: false,
        error: error.message || String(error)
      });
    }
  }
  // message-handlers:end

// Every command the window can send, and the function that runs it.
var COMMAND_HANDLERS = new Map([
  ['EXECUTE_CODE', handleExecuteCode],
  ['UPDATE_VARIABLE', handleUpdateVariable],
  ['CREATE_VARIABLE', handleCreateVariable],
  ['CREATE_VARIABLE_COLLECTION', handleCreateVariableCollection],
  ['DELETE_VARIABLE', handleDeleteVariable],
  ['DELETE_VARIABLE_COLLECTION', handleDeleteVariableCollection],
  ['RENAME_VARIABLE', handleRenameVariable],
  ['SET_VARIABLE_DESCRIPTION', handleSetVariableDescription],
  ['ADD_MODE', handleAddMode],
  ['RENAME_MODE', handleRenameMode],
  ['REFRESH_VARIABLES', handleRefreshVariables],
  ['GET_COMPONENT', handleGetComponent],
  ['ANALYZE_COMPONENT_SET', handleAnalyzeComponentSet],
  ['DEEP_GET_COMPONENT', handleDeepGetComponent],
  ['GET_LOCAL_COMPONENTS', handleGetLocalComponents],
  ['INSTANTIATE_COMPONENT', handleInstantiateComponent],
  ['CREATE_COMPONENT_SET', handleCreateComponentSet],
  ['SET_NODE_DESCRIPTION', handleSetNodeDescription],
  ['GET_ANNOTATIONS', handleGetAnnotations],
  ['SET_ANNOTATIONS', handleSetAnnotations],
  ['GET_ANNOTATION_CATEGORIES', handleGetAnnotationCategories],
  ['ADD_COMPONENT_PROPERTY', handleAddComponentProperty],
  ['EDIT_COMPONENT_PROPERTY', handleEditComponentProperty],
  ['DELETE_COMPONENT_PROPERTY', handleDeleteComponentProperty],
  ['CREATE_SLOT', handleCreateSlot],
  ['GET_SLOTS', handleGetSlots],
  ['APPEND_TO_SLOT', handleAppendToSlot],
  ['RESET_SLOT', handleResetSlot],
  ['RESIZE_NODE', handleResizeNode],
  ['MOVE_NODE', handleMoveNode],
  ['SET_IMAGE_FILL', handleSetImageFill],
  ['SET_NODE_OPACITY', handleSetNodeOpacity],
  ['SET_NODE_CORNER_RADIUS', handleSetNodeCornerRadius],
  ['CLONE_NODE', handleCloneNode],
  ['DELETE_NODE', handleDeleteNode],
  ['RENAME_NODE', handleRenameNode],
  ['SET_TEXT_CONTENT', handleSetTextContent],
  ['CREATE_CHILD_NODE', handleCreateChildNode],
  ['CAPTURE_SCREENSHOT', handleCaptureScreenshot],
  ['GET_FILE_INFO', handleGetFileInfo],
  ['RESIZE_UI', handleResizeUi],
  ['GET_UI_PREFS', handleGetUiPrefs],
  ['SET_UI_PREFS', handleSetUiPrefs],
  ['RELOAD_UI', handleReloadUi],
  ['SET_INSTANCE_PROPERTIES', handleSetInstanceProperties],
  ['LINT_DESIGN', handleLintDesign],
  ['AUDIT_COMPONENT_ACCESSIBILITY', handleAuditComponentAccessibility],
  ['CREATE_STICKY', handleCreateSticky],
  ['CREATE_STICKIES', handleCreateStickies],
  ['CREATE_CONNECTOR', handleCreateConnector],
  ['CREATE_SECTION', handleCreateSection],
  ['CREATE_SHAPE_WITH_TEXT', handleCreateShapeWithText],
  ['CREATE_TABLE', handleCreateTable],
  ['CREATE_CODE_BLOCK', handleCreateCodeBlock],
  ['GET_BOARD_CONTENTS', handleGetBoardContents],
  ['GET_CONNECTIONS', handleGetConnections],
  ['GET_TEXT_STYLES', handleGetTextStyles],
]);

// What each command does, in the same order: 'write' can change the file,
// 'read' only looks at it, and 'window' only touches the plugin's window.
// A write is its own undo step (see figma.ui.onmessage). A command missing
// from here counts as a write.
const COMMAND_KINDS = new Map([
  ['EXECUTE_CODE', 'write'],
  ['UPDATE_VARIABLE', 'write'],
  ['CREATE_VARIABLE', 'write'],
  ['CREATE_VARIABLE_COLLECTION', 'write'],
  ['DELETE_VARIABLE', 'write'],
  ['DELETE_VARIABLE_COLLECTION', 'write'],
  ['RENAME_VARIABLE', 'write'],
  ['SET_VARIABLE_DESCRIPTION', 'write'],
  ['ADD_MODE', 'write'],
  ['RENAME_MODE', 'write'],
  ['REFRESH_VARIABLES', 'read'],
  ['GET_COMPONENT', 'read'],
  ['ANALYZE_COMPONENT_SET', 'read'],
  ['DEEP_GET_COMPONENT', 'read'],
  ['GET_LOCAL_COMPONENTS', 'read'],
  ['INSTANTIATE_COMPONENT', 'write'],
  ['CREATE_COMPONENT_SET', 'write'],
  ['SET_NODE_DESCRIPTION', 'write'],
  ['GET_ANNOTATIONS', 'read'],
  ['SET_ANNOTATIONS', 'write'],
  ['GET_ANNOTATION_CATEGORIES', 'read'],
  ['ADD_COMPONENT_PROPERTY', 'write'],
  ['EDIT_COMPONENT_PROPERTY', 'write'],
  ['DELETE_COMPONENT_PROPERTY', 'write'],
  ['CREATE_SLOT', 'write'],
  ['GET_SLOTS', 'read'],
  ['APPEND_TO_SLOT', 'write'],
  ['RESET_SLOT', 'write'],
  ['RESIZE_NODE', 'write'],
  ['MOVE_NODE', 'write'],
  ['SET_IMAGE_FILL', 'write'],
  ['SET_NODE_OPACITY', 'write'],
  ['SET_NODE_CORNER_RADIUS', 'write'],
  ['CLONE_NODE', 'write'],
  ['DELETE_NODE', 'write'],
  ['RENAME_NODE', 'write'],
  ['SET_TEXT_CONTENT', 'write'],
  ['CREATE_CHILD_NODE', 'write'],
  ['CAPTURE_SCREENSHOT', 'read'],
  ['GET_FILE_INFO', 'read'],
  ['RESIZE_UI', 'window'],
  ['GET_UI_PREFS', 'window'],
  ['SET_UI_PREFS', 'window'],
  ['RELOAD_UI', 'window'],
  ['SET_INSTANCE_PROPERTIES', 'write'],
  ['LINT_DESIGN', 'read'],
  ['AUDIT_COMPONENT_ACCESSIBILITY', 'read'],
  ['CREATE_STICKY', 'write'],
  ['CREATE_STICKIES', 'write'],
  ['CREATE_CONNECTOR', 'write'],
  ['CREATE_SECTION', 'write'],
  ['CREATE_SHAPE_WITH_TEXT', 'write'],
  ['CREATE_TABLE', 'write'],
  ['CREATE_CODE_BLOCK', 'write'],
  ['GET_BOARD_CONTENTS', 'read'],
  ['GET_CONNECTIONS', 'read'],
  ['GET_TEXT_STYLES', 'read'],
]);

// Whether a command can change the file. A script can, unless the server marked
// it readOnly: it does that for a few scripts of its own that only look
// something up, so a status check adds no undo step.
const commandWrites = function (msg) {
  if (msg.type === 'EXECUTE_CODE' && msg.readOnly === true) return false;
  var kind = COMMAND_KINDS.get(msg.type);
  return kind !== 'read' && kind !== 'window';
};

// Whether Figma leaves out hidden layers inside instances, as it was when the
// plugin started: true in Dev Mode, false elsewhere. The setting belongs to the
// whole plugin, so a script that turns it on would hide those layers from every
// later command (#137). It goes back to this value and not to the one from just
// before the script, which can be another running script's.
const SKIPPED_HIDDEN_AT_START = figma.skipInvisibleInstanceChildren;
const resetSkipHidden = function () {
  if (figma.skipInvisibleInstanceChildren !== SKIPPED_HIDDEN_AT_START) {
    figma.skipInvisibleInstanceChildren = SKIPPED_HIDDEN_AT_START;
  }
};

// A write has ended: close its undo step, so one Ctrl+Z takes back one command
// and not everything since the plugin was opened (#90). commitUndo() closes
// whatever is open, so two writes that overlap can share a step or be split
// between two. That's accepted: a queue would hold every write behind a script
// that never ends, and a count of running writes would stop committing for good.
//
// Then tell the window, which tells every connected server to drop what it had
// cached for this file (#132). No server knows by itself when a script that ran
// past its time limit really ends, or when another server's command does.
//
// Nothing gets out of here, not even an error from the log. In the dispatcher's
// `finally` it would replace the command's own error.
const writeEnded = function () {
  try {
    // In Dev Mode the call always throws, so there's nothing to report.
    if (figma.editorType !== 'dev') figma.commitUndo();
  } catch (error) {
    try {
      console.warn('🌉 [Desktop Bridge] figma.commitUndo() failed, so this change shares its undo step with the next one:', error);
    } catch (logError) {
      // The window is gone, and the log with it
    }
  }
  try {
    figma.ui.postMessage({ type: 'WRITE_ENDED' });
  } catch (error) {
    // The window is gone, and every server with it
  }
};

// Listen for requests from UI (e.g., component data requests, write operations)
figma.ui.onmessage = async (msg) => {
  var handler = COMMAND_HANDLERS.get(msg.type);
  if (!handler) return;
  var writes = commandWrites(msg);
  try {
    await handler(msg);
  } finally {
    if (writes) writeEnded();
  }
};

// selection-snapshot:begin
// Snapshot of the current selection, in the SelectionInfo shape the server
// stores. Sent on every selectionchange and in GET_FILE_INFO (on connect).
function getSelectionSnapshot() {
  var selection = figma.currentPage.selection;
  var selectedNodes = [];
  for (var i = 0; i < Math.min(selection.length, 50); i++) {
    try {
      var node = selection[i].removed ? liveSelected(selection[i]) : selection[i];
      selectedNodes.push({
        id: node.id,
        name: node.name,
        type: node.type,
        width: node.width,
        height: node.height
      });
    } catch (e) {
      // Slot sublayers and table cells may not be fully resolvable:
      // reading .name throws "does not exist" for these node types.
      // Skip the node rather than failing the whole snapshot.
    }
  }
  return {
    nodes: selectedNodes,
    count: selection.length,
    page: figma.currentPage.name,
    timestamp: Date.now()
  };
}
// selection-snapshot:end

// Selection change listener: tracks what the user has selected in Figma.
// Registered at load, not after loadAllPagesAsync() like the documentchange listener below:
// selectionchange does not need every page loaded, and a change made while
// pages load would otherwise be lost (the GET_FILE_INFO snapshot may already
// have been sent).
figma.on('selectionchange', function() {
  figma.ui.postMessage({
    type: 'SELECTION_CHANGE',
    data: getSelectionSnapshot()
  });
});

// Page change listener: tracks which page the user is viewing. Registered at
// load too: only documentchange needs loadAllPagesAsync() under dynamic-page.
// Registered after it, a page change while pages load was lost, and a failed
// load left no page listener.
figma.on('currentpagechange', function() {
  figma.ui.postMessage({
    type: 'PAGE_CHANGE',
    data: {
      pageId: figma.currentPage.id,
      pageName: figma.currentPage.name,
      timestamp: Date.now()
    }
  });
});

// metadata-change:begin
// Entries for the two node fields Figma's REST never returns: the description
// (with its Markdown) and the annotations. A change on a removed node, whose
// reads throw, gives none. Each entry reads in its own try, so one that throws
// is dropped and the other stays.
function metadataEntriesFor(change) {
  var entries = [];
  if (!change || change.type !== 'PROPERTY_CHANGE' || !change.node || !Array.isArray(change.properties)) {
    return entries;
  }
  var node = change.node;
  try {
    if (node.removed === true) return entries;
  } catch (e) {
    return entries;
  }
  var props = change.properties;
  if (props.indexOf('description') !== -1 || props.indexOf('descriptionMarkdown') !== -1) {
    try {
      var descEntry = {
        node_id: node.id,
        node_name: node.name || null,
        node_type: node.type || null,
        field: 'description',
        new_value: node.description,
        timestamp: Date.now()
      };
      if (typeof node.descriptionMarkdown === 'string') {
        descEntry.new_value_markdown = node.descriptionMarkdown;
      }
      entries.push(descEntry);
    } catch (e) {
      // A read can throw on a detached node
    }
  }
  if (props.indexOf('annotations') !== -1) {
    try {
      var annotations = node.annotations;
      if (Array.isArray(annotations)) {
        annotations = annotations.map(function(a) {
          return {
            label: a.label || null,
            labelMarkdown: a.labelMarkdown || null,
            categoryId: a.categoryId || null,
            properties: a.properties || []
          };
        });
      }
      entries.push({
        node_id: node.id,
        node_name: node.name || null,
        node_type: node.type || null,
        field: 'annotations',
        new_value: annotations,
        timestamp: Date.now()
      });
    } catch (e) {
      // A read can throw on a detached node
    }
  }
  return entries;
}
// metadata-change:end

// ============================================================================
// DOCUMENT CHANGE LISTENER - Forward change events for cache invalidation
// Fires when styles or nodes change, by hand or through the API. Variable
// edits fired no event when measured, so the server doesn't count on it for
// them (src/core/cache-invalidation.ts).
// Requires figma.loadAllPagesAsync() in dynamic-page mode before registering.
// ============================================================================
figma.loadAllPagesAsync().then(function() {
  figma.on('documentchange', function(event) {
    var hasStyleChanges = false;
    var hasNodeChanges = false;
    var changedNodeIds = [];

    // v1.25.0: also collect metadata-only changes (descriptions, annotations).
    // These are properties that the REST API DOESN'T expose in version snapshots,
    // so figma_diff_versions can't see them through REST alone. Forwarding them
    // via the Plugin API + WebSocket is the only way to make them diff-visible.
    var metadataChanges = [];

    for (var i = 0; i < event.documentChanges.length; i++) {
      var change = event.documentChanges[i];
      if (change.type === 'STYLE_CREATE' || change.type === 'STYLE_DELETE' || change.type === 'STYLE_PROPERTY_CHANGE') {
        hasStyleChanges = true;
      } else if (change.type === 'CREATE' || change.type === 'DELETE' || change.type === 'PROPERTY_CHANGE') {
        hasNodeChanges = true;
        if (change.id && changedNodeIds.length < 50) {
          changedNodeIds.push(change.id);
        }
      }

      // Metadata change detection: see metadataEntriesFor above.
      var entries = metadataEntriesFor(change);
      for (var m = 0; m < entries.length; m++) {
        metadataChanges.push(entries[m]);
      }
    }

    if (metadataChanges.length > 0) {
      figma.ui.postMessage({
        type: 'METADATA_CHANGE',
        data: { changes: metadataChanges }
      });
    }

    if (hasStyleChanges || hasNodeChanges) {
      figma.ui.postMessage({
        type: 'DOCUMENT_CHANGE',
        data: {
          hasStyleChanges: hasStyleChanges,
          hasNodeChanges: hasNodeChanges,
          changedNodeIds: changedNodeIds,
          changeCount: event.documentChanges.length,
          timestamp: Date.now()
        }
      });
    }
  });
  console.log('🌉 [Desktop Bridge] Document change listener registered');
}).catch(function(err) {
  console.warn('🌉 [Desktop Bridge] Could not register the document change listener:', err);
});

console.log('🌉 [Desktop Bridge] Ready to handle component requests');
console.log('🌉 [Desktop Bridge] Plugin will stay open until manually closed');

// Plugin stays open - no auto-close
// UI iframe remains accessible so the in-iframe WebSocket bridge client can keep relaying state to the MCP server
