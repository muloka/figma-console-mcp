/**
 * A fake `figma.variables` for running the server's Plugin API scripts in
 * tests, and a connector over it.
 *
 * It builds in only what the figma-plugin-field-notes record. Each rule cites
 * its entry by title, or field-notes issue #21 (the 2026-12-16 live probes,
 * not yet in the notes), or the plugin typings where the rule is only an API's
 * shape. Everything else fails loudly:
 * - a method the fake doesn't model isn't there, so calling it throws
 *   "is not a function";
 * - a modelled method given input the notes don't cover throws
 *   `fake figma: not modelled: <what>`;
 * - setting a property the fake doesn't model throws the same.
 * A script may catch that throw and carry on, so each one is also recorded,
 * and importing this module registers an `afterEach` that fails the test it
 * happened in. A test that reaches "not modelled" on purpose takes the record
 * with `takeNotModelled()`. Anything else a test needs to fail, it fails
 * through `throwOn`.
 *
 * Scripts run as the plugin runs them (code.js EXECUTE_CODE): an async
 * function body with `figma` in scope.
 */

/** A file's variables in REFRESH_VARIABLES' shape (code.js serializeVariable and serializeCollection). */
export interface FigmaState {
  variableCollections: any[];
  variables: any[];
}

export interface FakeCall {
  method:
    | "createVariableCollection" | "renameMode" | "addMode" | "removeCollection"
    | "createVariable" | "setName" | "setDescription" | "setValueForMode" | "setScopes"
    | "setVariableCodeSyntax" | "removeVariableCodeSyntax" | "removeVariable"
    // lookups: throwOn sees them, but calls doesn't record them
    | "getVariableByIdAsync" | "getVariableCollectionByIdAsync"
    | "getLocalVariablesAsync" | "getLocalVariableCollectionsAsync" | "createVariableAlias";
  collectionId?: string;
  collectionName?: string;
  variableId?: string;
  /**
   * The variable's name before this call. For createVariable, the name it's
   * given; for setName, `value` holds the new name.
   */
  variableName?: string;
  modeId?: string;
  /**
   * What the call writes: setValueForMode's value; the new name, description
   * or scopes; createVariable's resolved type; renameMode's and addMode's mode
   * name; `{ platform, syntax }` for setVariableCodeSyntax, and the platform
   * for removeVariableCodeSyntax.
   */
  value?: unknown;
}

export interface FakeFigma {
  /** What the scripts call: figma.variables.* */
  figma: { variables: Record<string, unknown> };
  /** The file's variables in REFRESH_VARIABLES' shape (code.js serializeVariable and serializeCollection). */
  snapshot(): FigmaState;
  /**
   * Every call that changed something, in order. Lookups aren't recorded. A
   * create's entry carries the id it made (variableId, collectionId or modeId).
   */
  calls: FakeCall[];
}

type ResolvedType = "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";

interface VariableRecord {
  id: string;
  name: string;
  resolvedType: ResolvedType;
  variableCollectionId: string;
  valuesByMode: Record<string, unknown>;
  scopes: string[];
  codeSyntax: Record<string, string>;
  description: string;
  [field: string]: unknown;
}

interface CollectionRecord {
  id: string;
  name: string;
  modes: Array<{ modeId: string; name: string }>;
  defaultModeId?: string;
  variableIds: string[];
  [field: string]: unknown;
}

const RESOLVED_TYPES: readonly string[] = ["COLOR", "FLOAT", "STRING", "BOOLEAN"];

// "A new variable has a value in every mode before you set one, and a new mode
// copies the last mode's values": what a mode nobody set reads.
const UNSET_VALUE: Record<ResolvedType, unknown> = {
  FLOAT: 0,
  COLOR: { r: 1, g: 1, b: 1, a: 1 },
  STRING: "String value",
  BOOLEAN: false,
};

// "Assigning `scopes` that don't fit the variable's type throws, and keeps the
// old scopes": the scopes each type accepted on its own. TRANSFORM is FLOAT's,
// though the typings lack it. Their union is every name Figma knows: the
// typings' VariableScope plus TRANSFORM.
const SCOPES_BY_TYPE: Record<ResolvedType, readonly string[]> = {
  COLOR: ["ALL_SCOPES", "ALL_FILLS", "FRAME_FILL", "SHAPE_FILL", "TEXT_FILL", "STROKE_COLOR", "EFFECT_COLOR"],
  FLOAT: [
    "ALL_SCOPES", "TEXT_CONTENT", "CORNER_RADIUS", "WIDTH_HEIGHT", "GAP", "STROKE_FLOAT", "EFFECT_FLOAT", "OPACITY",
    "COLOR_OPACITY", "FONT_WEIGHT", "FONT_SIZE", "LINE_HEIGHT", "LETTER_SPACING", "PARAGRAPH_SPACING",
    "PARAGRAPH_INDENT", "TRANSFORM",
  ],
  STRING: ["ALL_SCOPES", "TEXT_CONTENT", "FONT_FAMILY", "FONT_STYLE"],
  BOOLEAN: ["ALL_SCOPES"],
};
const SCOPE_NAMES = new Set(Object.values(SCOPES_BY_TYPE).flat());
const FILL_SCOPES = new Set(["FRAME_FILL", "SHAPE_FILL", "TEXT_FILL"]);

/** The typings' CodeSyntaxPlatform. */
const CODE_SYNTAX_PLATFORMS = new Set(["WEB", "ANDROID", "iOS"]);

/** Every not-modelled throw since the last take, scripts' caught ones included. */
const notModelledHits: string[] = [];

function notModelled(what: string): Error {
  const message = `fake figma: not modelled: ${what}`;
  notModelledHits.push(message);
  return new Error(message);
}

/** Returns the not-modelled throws recorded since the last take, and clears the record. */
export function takeNotModelled(): string[] {
  return notModelledHits.splice(0);
}

/**
 * Fails when anything was not modelled since the last take, and clears the
 * record. Every test file that imports this module runs it after each test,
 * so a not-modelled throw fails its test even when a script caught it.
 */
export function failOnNotModelled(): void {
  const hits = takeNotModelled();
  if (hits.length > 0) {
    throw new Error(
      `The fake figma was asked for something it doesn't model (a script may have caught the throw):\n${hits.join("\n")}`,
    );
  }
}

// Jest evaluates this module once per test file, at import, so this is a
// root-level hook in each file that imports it, directly or through token-bridge.
if (typeof afterEach === "function") afterEach(failOnNotModelled);

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/** `{ type: "VARIABLE_ALIAS", id }` and nothing else: the alias object Figma takes. */
export function isVariableAlias(value: unknown): value is { type: "VARIABLE_ALIAS"; id: string } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.type === "VARIABLE_ALIAS" && typeof v.id === "string" && Object.keys(v).length === 2;
}

/**
 * "Writing variable aliases requires Figma's `VARIABLE_ALIAS` object": a
 * literal of the variable's own type is stored as given.
 */
function isLiteralOf(type: ResolvedType, value: unknown): boolean {
  switch (type) {
    case "FLOAT":
      return typeof value === "number" && Number.isFinite(value);
    case "STRING":
      return typeof value === "string";
    case "BOOLEAN":
      return typeof value === "boolean";
    case "COLOR": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const v = value as Record<string, unknown>;
      return (
        Object.keys(v).sort().join() === "a,b,g,r" &&
        ["r", "g", "b", "a"].every((k) => typeof v[k] === "number" && Number.isFinite(v[k]))
      );
    }
  }
}

/**
 * The message Figma refuses `scopes` with, or undefined when it accepts them.
 * Source: "Assigning `scopes` that don't fit the variable's type throws, and
 * keeps the old scopes", and #21 for FLOAT, STRING and BOOLEAN.
 */
function scopesRefusal(type: ResolvedType, scopes: unknown): string | undefined {
  if (typeof scopes === "string") {
    return 'in set_scopes: Property "scopes" failed validation: Expected array, received string';
  }
  if (!Array.isArray(scopes)) throw notModelled(`scopes = ${JSON.stringify(scopes)}`);
  if (scopes.some((s) => typeof s !== "string")) throw notModelled(`scopes = ${JSON.stringify(scopes)}`);

  // Neither the entry nor #21 says which message wins when there are two
  // faults, so each fault found is collected and more than one isn't modelled.
  const faults: string[] = [];
  const unknown = scopes.flatMap((s, i) => (SCOPE_NAMES.has(s) ? [] : [i]));
  if (unknown.length > 0) {
    // The entry abbreviates the list of every scope as `"ALL_SCOPES"|…|"FONT_WEIGHT"`,
    // and so does the fake. #21: the index is the unknown name's position.
    faults.push(
      ...unknown.map(
        (i) => `in set_scopes: Property "scopes" failed validation: Invalid option: expected one of "ALL_SCOPES"|…|"FONT_WEIGHT" at index ${i}`,
      ),
    );
  }
  const known = scopes.filter((s) => SCOPE_NAMES.has(s));
  if (new Set(known).size !== known.length) faults.push("in set_scopes: Duplicate scopes");
  if (known.includes("ALL_SCOPES") && known.some((s) => s !== "ALL_SCOPES")) {
    faults.push("in set_scopes: If ALL_SCOPES is set, other scopes cannot be set");
  }
  if (known.includes("ALL_FILLS") && known.some((s) => s !== "ALL_FILLS")) {
    // The entry tried ALL_FILLS with FRAME_FILL; with a scope that isn't a fill, such as STROKE_COLOR, isn't tested.
    if (known.some((s) => s !== "ALL_FILLS" && !FILL_SCOPES.has(s))) {
      throw notModelled(`scopes = ${JSON.stringify(scopes)}: ALL_FILLS with a scope that isn't a fill`);
    }
    faults.push("in set_scopes: If ALL_FILLS is set, other fill scopes cannot be set");
  }
  // BOOLEAN accepts ALL_SCOPES only, and refuses [] with the same message.
  if (known.some((s) => !SCOPES_BY_TYPE[type].includes(s)) || (type === "BOOLEAN" && scopes.length === 0)) {
    faults.push("in set_scopes: Invalid scope for this variable type");
  }

  if (faults.length > 1) throw notModelled(`scopes = ${JSON.stringify(scopes)} on a ${type}: more than one fault`);
  return faults[0];
}

/** A fake over a deep copy of `state`. throwOn returns a message to make a call throw it before it changes anything. */
export function createFakeFigma(
  state: FigmaState,
  opts: { throwOn?: (call: FakeCall) => string | undefined } = {},
): FakeFigma {
  const collections = new Map<string, CollectionRecord>();
  const variables = new Map<string, VariableRecord>();
  for (const c of clone(state.variableCollections)) {
    collections.set(c.id, {
      ...c,
      variableIds: c.variableIds ?? state.variables.filter((v) => v.variableCollectionId === c.id).map((v) => v.id),
    });
  }
  for (const v of clone(state.variables)) {
    // A fixture may leave out scopes, codeSyntax and description. Every real
    // variable has them (serializeVariable always sends all three), so an
    // absent one reads as a new variable's: never set.
    variables.set(v.id, {
      ...v,
      scopes: v.scopes ?? ["ALL_SCOPES"],
      codeSyntax: v.codeSyntax ?? {},
      description: v.description ?? "",
    });
  }

  const calls: FakeCall[] = [];
  const counters = { collection: 0, variable: 0, mode: 0 };
  const recordOfHandle = new WeakMap<object, VariableRecord | CollectionRecord>();
  const handleOfRecord = new WeakMap<object, any>();

  function ask(call: FakeCall): void {
    const message = opts.throwOn?.(call);
    if (message !== undefined) throw new Error(message);
  }

  /** Ids count from 0 for each fake; a state that already holds one isn't modelled. */
  function nextId(prefix: string, kind: keyof typeof counters, taken: (id: string) => boolean): string {
    const id = `${prefix}${counters[kind]++}`;
    if (taken(id)) throw notModelled(`a state that already has ${id}, an id the fake numbers itself`);
    return id;
  }
  const modeTaken = (id: string) => [...collections.values()].some((c) => c.modes.some((m) => m.modeId === id));

  const collectionOf = (v: VariableRecord): CollectionRecord => {
    const c = collections.get(v.variableCollectionId);
    if (!c) throw notModelled(`variable ${v.id}, whose collection ${v.variableCollectionId} isn't in the file`);
    return c;
  };
  const membersOf = (c: CollectionRecord) => [...variables.values()].filter((v) => v.variableCollectionId === c.id);

  /** A setter for each property a script may set; setting any other throws. */
  function guarded<T extends object>(kind: string, target: T): T {
    return new Proxy(target, {
      set(t, prop, value) {
        const setter = Object.getOwnPropertyDescriptor(t, prop)?.set;
        if (!setter) throw notModelled(`setting ${kind}.${String(prop)}`);
        setter.call(t, value);
        return true;
      },
    });
  }

  function variableHandle(rec: VariableRecord): any {
    const cached = handleOfRecord.get(rec);
    if (cached) return cached;
    const live = () => {
      if (variables.get(rec.id) !== rec) throw notModelled(`using variable ${rec.id} after it was removed`);
      return rec;
    };
    const callFor = (method: FakeCall["method"], extra: Partial<FakeCall> = {}): FakeCall => ({
      method,
      collectionId: rec.variableCollectionId,
      collectionName: collections.get(rec.variableCollectionId)?.name,
      variableId: rec.id,
      variableName: rec.name,
      ...extra,
    });
    const handle = guarded("Variable", {
      get id() { return live().id; },
      get resolvedType() { return live().resolvedType; },
      get variableCollectionId() { return live().variableCollectionId; },
      get valuesByMode() { return clone(live().valuesByMode); },
      get codeSyntax() { return clone(live().codeSyntax); },

      get name(): any { return live().name; },
      set name(name: any) {
        const v = live();
        const call = callFor("setName", { value: name });
        ask(call);
        if (typeof name !== "string" || name === "") throw notModelled(`variable name ${JSON.stringify(name)}`);
        if (membersOf(collectionOf(v)).some((o) => o !== v && o.name === name)) {
          throw notModelled(`renaming ${v.name} to ${name}, which its collection already has`);
        }
        v.name = name;
        calls.push(call);
      },

      get description(): any { return live().description; },
      set description(description: any) {
        const v = live();
        const call = callFor("setDescription", { value: description });
        ask(call);
        if (typeof description !== "string") throw notModelled(`description ${JSON.stringify(description)}`);
        v.description = description;
        calls.push(call);
      },

      get scopes(): any { return clone(live().scopes); },
      set scopes(scopes: any) {
        const v = live();
        const call = callFor("setScopes", { value: clone(scopes) });
        ask(call);
        // "Assigning `scopes` that don't fit the variable's type throws, and
        // keeps the old scopes": accepted or refused whole. Figma reads several
        // scopes back in its own order (#21); the fake keeps the order given,
        // so a test compares them sorted.
        const refusal = scopesRefusal(v.resolvedType, scopes);
        if (refusal !== undefined) throw new Error(refusal);
        v.scopes = [...scopes];
        calls.push(call);
      },

      setValueForMode(modeId: unknown, value: unknown) {
        const v = live();
        const call = callFor("setValueForMode", { modeId: modeId as string, value: clone(value) });
        ask(call);
        if (typeof modeId !== "string") throw notModelled(`setValueForMode with mode id ${JSON.stringify(modeId)}`);

        // "Writing variable aliases requires Figma's `VARIABLE_ALIAS` object":
        // an alias object or a literal of the variable's type is stored as
        // given; a bare id string is refused on COLOR, and is a string on STRING.
        let mismatch = false;
        if (isVariableAlias(value)) {
          const target = variables.get(value.id);
          if (!target) throw notModelled(`an alias to ${value.id}, which isn't in the file`);
          if (target === v) throw notModelled(`variable ${v.id} aliasing itself`);
          if (target.resolvedType !== v.resolvedType) {
            throw notModelled(`a ${v.resolvedType} variable aliasing a ${target.resolvedType} one`);
          }
        } else if (v.resolvedType === "COLOR" && typeof value === "string" && value.startsWith("VariableID:")) {
          mismatch = true;
        } else if (!isLiteralOf(v.resolvedType, value)) {
          throw notModelled(`setValueForMode(${JSON.stringify(value)}) on a ${v.resolvedType} variable`);
        }

        // "`setValueForMode()` throws for a mode outside the variable's
        // collection, and changes nothing": another collection's mode, or an
        // id that exists nowhere. A string that isn't an id throws "Invalid mode
        // id" instead, and the fake can't tell one from a fixture's own mode id.
        if (!collectionOf(v).modes.some((m) => m.modeId === modeId)) {
          if (mismatch) throw notModelled(`a bare id string for mode ${modeId}, outside the variable's collection`);
          if (modeTaken(modeId) || /^\d+:\d+$/.test(modeId)) {
            throw new Error(`in setValueForMode: mode with id ${modeId} not defined for variable`);
          }
          throw notModelled(`setValueForMode with mode id ${modeId}, which no collection has`);
        }
        if (mismatch) throw new Error(`in setValueForMode: Mismatched variable resolved type for mode ${modeId}`);
        v.valuesByMode[modeId] = clone(value);
        calls.push(call);
      },

      // The typings' setVariableCodeSyntax(platform, value) and removeVariableCodeSyntax(platform).
      setVariableCodeSyntax(platform: unknown, syntax: unknown) {
        const v = live();
        const call = callFor("setVariableCodeSyntax", { value: { platform, syntax } });
        ask(call);
        if (typeof platform !== "string" || !CODE_SYNTAX_PLATFORMS.has(platform)) {
          throw notModelled(`code syntax platform ${JSON.stringify(platform)}`);
        }
        if (typeof syntax !== "string" || syntax === "") throw notModelled(`code syntax ${JSON.stringify(syntax)}`);
        v.codeSyntax[platform] = syntax;
        calls.push(call);
      },
      removeVariableCodeSyntax(platform: unknown) {
        const v = live();
        const call = callFor("removeVariableCodeSyntax", { value: platform });
        ask(call);
        if (typeof platform !== "string" || !CODE_SYNTAX_PLATFORMS.has(platform)) {
          throw notModelled(`code syntax platform ${JSON.stringify(platform)}`);
        }
        delete v.codeSyntax[platform];
        calls.push(call);
      },

      remove() {
        const v = live();
        const call = callFor("removeVariable");
        ask(call);
        variables.delete(v.id);
        const c = collections.get(v.variableCollectionId);
        if (c) c.variableIds = c.variableIds.filter((id) => id !== v.id);
        calls.push(call);
      },
    });
    recordOfHandle.set(handle, rec);
    handleOfRecord.set(rec, handle);
    return handle;
  }

  function collectionHandle(rec: CollectionRecord): any {
    const cached = handleOfRecord.get(rec);
    if (cached) return cached;
    const live = () => {
      if (collections.get(rec.id) !== rec) throw notModelled(`using collection ${rec.id} after it was removed`);
      return rec;
    };
    const callFor = (method: FakeCall["method"], extra: Partial<FakeCall> = {}): FakeCall => ({
      method,
      collectionId: rec.id,
      collectionName: rec.name,
      ...extra,
    });
    const handle = guarded("VariableCollection", {
      get id() { return live().id; },
      get name() { return live().name; },
      get modes() { return clone(live().modes); },
      get variableIds() { return clone(live().variableIds); },
      get defaultModeId() {
        const c = live();
        if (c.defaultModeId === undefined) throw notModelled(`defaultModeId of ${c.id}, which the state gave without one`);
        return c.defaultModeId;
      },

      renameMode(modeId: unknown, name: unknown) {
        const c = live();
        const call = callFor("renameMode", { modeId: modeId as string, value: name });
        ask(call);
        const mode = c.modes.find((m) => m.modeId === modeId);
        if (!mode) throw notModelled(`renameMode of ${JSON.stringify(modeId)}, which isn't a mode of ${c.id}`);
        if (typeof name !== "string" || name === "") throw notModelled(`mode name ${JSON.stringify(name)}`);
        if (c.modes.some((m) => m !== mode && m.name === name)) throw notModelled(`a second mode named ${name}`);
        mode.name = name;
        calls.push(call);
      },

      addMode(name: unknown) {
        const c = live();
        const call = callFor("addMode", { value: name });
        ask(call);
        if (typeof name !== "string" || name === "") throw notModelled(`mode name ${JSON.stringify(name)}`);
        if (c.modes.some((m) => m.name === name)) throw notModelled(`a second mode named ${name}`);
        // "A new variable has a value in every mode before you set one, and a
        // new mode copies the last mode's values": each variable gets the value
        // of the collection's last mode. #21: an alias there is copied as the
        // same alias object, not the value it resolves to.
        const last = c.modes[c.modes.length - 1].modeId;
        const members = membersOf(c);
        for (const v of members) {
          if (!(last in v.valuesByMode)) throw notModelled(`addMode when ${v.id} has no value in the last mode`);
        }
        const modeId = nextId("new-mode:", "mode", modeTaken);
        c.modes.push({ modeId, name });
        for (const v of members) v.valuesByMode[modeId] = clone(v.valuesByMode[last]);
        calls.push({ ...call, modeId });
        return modeId;
      },

      // The typings: "Removes this variable collection and all of its variables from the document."
      remove() {
        const c = live();
        const call = callFor("removeCollection");
        ask(call);
        for (const v of membersOf(c)) variables.delete(v.id);
        collections.delete(c.id);
        calls.push(call);
      },
    });
    recordOfHandle.set(handle, rec);
    handleOfRecord.set(rec, handle);
    return handle;
  }

  const variablesApi = {
    createVariableCollection(name: unknown) {
      const call: FakeCall = { method: "createVariableCollection", collectionName: name as string };
      ask(call);
      if (typeof name !== "string" || name === "") throw notModelled(`collection name ${JSON.stringify(name)}`);
      if ([...collections.values()].some((c) => c.name === name)) throw notModelled(`a second collection named ${name}`);
      // A new collection has one mode, its defaultModeId. The notes don't
      // record that mode's name; every script renames it, and no test may
      // depend on "Mode 1".
      const id = nextId("VariableCollectionId:new:", "collection", (i) => collections.has(i));
      const modeId = nextId("new-mode:", "mode", modeTaken);
      const rec: CollectionRecord = {
        id,
        name,
        modes: [{ modeId, name: "Mode 1" }],
        defaultModeId: modeId,
        variableIds: [],
      };
      collections.set(id, rec);
      calls.push({ ...call, collectionId: id });
      return collectionHandle(rec);
    },

    createVariable(name: unknown, collection: unknown, resolvedType: unknown) {
      const c =
        collection && typeof collection === "object" ? (recordOfHandle.get(collection) as CollectionRecord | undefined) : undefined;
      const call: FakeCall = {
        method: "createVariable",
        collectionId: typeof collection === "string" ? collection : c?.id,
        collectionName: c?.name,
        variableName: name as string,
        value: resolvedType,
      };
      ask(call);
      // "Passing an id instead of the variable or collection throws under
      // `documentAccess: "dynamic-page"`": a string, before any lookup.
      if (typeof collection === "string") {
        throw new Error(
          "in createVariable: Cannot call createVariable with a collection id in incremental mode. Please pass the collection node instead.",
        );
      }
      if (!c || collections.get(c.id) !== c) throw notModelled("createVariable with something that isn't a collection in the file");
      if (typeof resolvedType !== "string" || !RESOLVED_TYPES.includes(resolvedType)) {
        throw notModelled(`createVariable of type ${JSON.stringify(resolvedType)}`);
      }
      if (typeof name !== "string" || name === "") throw notModelled(`variable name ${JSON.stringify(name)}`);
      if (membersOf(c).some((v) => v.name === name)) throw notModelled(`a second variable named ${name} in ${c.name}`);
      const type = resolvedType as ResolvedType;
      const id = nextId("VariableID:new:", "variable", (i) => variables.has(i));
      // "A new variable has a value in every mode before you set one, and a
      // new mode copies the last mode's values"; "Assigning `scopes` that
      // don't fit the variable's type throws, and keeps the old scopes": a new
      // variable starts with ['ALL_SCOPES'].
      const rec: VariableRecord = {
        id,
        name,
        resolvedType: type,
        variableCollectionId: c.id,
        valuesByMode: Object.fromEntries(c.modes.map((m) => [m.modeId, clone(UNSET_VALUE[type])])),
        scopes: ["ALL_SCOPES"],
        codeSyntax: {},
        description: "",
      };
      variables.set(id, rec);
      c.variableIds.push(id);
      calls.push({ ...call, variableId: id });
      return variableHandle(rec);
    },

    // The lookups answer null when nothing matches (the typings' `Variable | null`).
    async getVariableByIdAsync(id: unknown) {
      ask({ method: "getVariableByIdAsync", variableId: id as string });
      if (typeof id !== "string") throw notModelled(`getVariableByIdAsync(${JSON.stringify(id)})`);
      const rec = variables.get(id);
      return rec ? variableHandle(rec) : null;
    },
    async getVariableCollectionByIdAsync(id: unknown) {
      ask({ method: "getVariableCollectionByIdAsync", collectionId: id as string });
      if (typeof id !== "string") throw notModelled(`getVariableCollectionByIdAsync(${JSON.stringify(id)})`);
      const rec = collections.get(id);
      return rec ? collectionHandle(rec) : null;
    },
    async getLocalVariablesAsync(...args: unknown[]) {
      ask({ method: "getLocalVariablesAsync" });
      if (args.length > 0) throw notModelled("getLocalVariablesAsync with a type filter");
      return [...variables.values()].map(variableHandle);
    },
    async getLocalVariableCollectionsAsync(...args: unknown[]) {
      ask({ method: "getLocalVariableCollectionsAsync" });
      if (args.length > 0) throw notModelled("getLocalVariableCollectionsAsync with an argument");
      return [...collections.values()].map(collectionHandle);
    },
    // The typings' createVariableAlias(variable): VariableAlias, the object
    // "Writing variable aliases requires Figma's `VARIABLE_ALIAS` object" names.
    createVariableAlias(variable: unknown) {
      const rec =
        variable && typeof variable === "object" ? (recordOfHandle.get(variable) as VariableRecord | undefined) : undefined;
      ask({
        method: "createVariableAlias",
        collectionId: rec?.variableCollectionId,
        collectionName: rec ? collections.get(rec.variableCollectionId)?.name : undefined,
        variableId: rec?.id,
        variableName: rec?.name,
      });
      if (!rec || variables.get(rec.id) !== rec) throw notModelled("createVariableAlias of something that isn't a variable in the file");
      return { type: "VARIABLE_ALIAS", id: rec.id };
    },
  };

  return {
    figma: { variables: variablesApi },
    snapshot: () => clone({ variableCollections: [...collections.values()], variables: [...variables.values()] }),
    calls,
  };
}

/** Runs a server-built script the way the plugin does: an async function body with `figma` in scope. */
export function runScript(fake: FakeFigma, script: string): Promise<any> {
  // As code.js EXECUTE_CODE wraps it, and tests/write-tools.test.ts' runAgainst runs it.
  const fn = new Function("figma", `return (async () => {\n${script}\n})();`);
  return fn(fake.figma);
}

export interface FigmaConnectorOptions {
  fileKey?: string;                                           // default "FILE"
  rejectExec?: (script: string) => string | undefined;        // reject without running it
  landThenReject?: (script: string) => string | undefined;    // run it, then reject: the answer came too late
  failExec?: (script: string) => string | undefined;          // resolve { success: false, error } without running it
  failDelete?: (variableId: string) => string | undefined;    // resolve { success: false, error } without deleting: how the relay reports its own time-out
  rejectDelete?: (variableId: string) => string | undefined;  // reject this delete without deleting: the server's time-out, or a lost connection
}

type ConnectorCall = { type: "create" | "update" | "delete"; detail: any; script?: string };

/** The JSON payload a script embeds after `marker`, as the import's builders write it. */
function extractJson(script: string, marker: string): any {
  const idx = script.indexOf(marker);
  if (idx === -1) throw new Error(`marker not found: ${marker}`);
  const start = idx + marker.length;
  const end = script.indexOf(";\n", start);
  return JSON.parse(script.slice(start, end));
}

/**
 * A connector over one fake that keeps what's written: scripts write to it, readVariables reads it
 * back, and deleteVariable removes from it. Records calls and reads as makeMockConnector does.
 */
export function figmaConnector(fake: FakeFigma, opts: FigmaConnectorOptions = {}) {
  const fileKey = opts.fileKey ?? "FILE";
  const calls: ConnectorCall[] = [];
  const reads: Array<string | undefined> = [];
  return {
    calls,
    reads,
    getTargetFile: () => ({ fileKey, fileName: "Test file" }),
    readVariables: async (readKey?: string): Promise<any> => {
      reads.push(readKey);
      return { success: true, timestamp: 0, fileKey: null, ...fake.snapshot() };
    },
    executeCodeViaUI: async (script: string, _timeoutMs?: number): Promise<any> => {
      if (script.includes("const plan = ")) {
        calls.push({ type: "create", detail: extractJson(script, "const plan = "), script });
      } else {
        calls.push({ type: "update", detail: extractJson(script, "const updates = "), script });
      }
      const rejection = opts.rejectExec?.(script);
      if (rejection !== undefined) throw new Error(rejection);
      const failure = opts.failExec?.(script);
      if (failure !== undefined) return { success: false, error: failure };
      const late = opts.landThenReject?.(script);
      // code.js EXECUTE_CODE answers a script's throw as `<name>: <message>`,
      // and its result crosses the WebSocket as JSON.
      let answer: any;
      try {
        answer = { success: true, result: clone(await runScript(fake, script)) };
      } catch (err) {
        const e = err as Error;
        answer = { success: false, error: `${e?.name ?? "Error"}: ${e?.message ?? String(err)}` };
      }
      if (late !== undefined) throw new Error(late);
      return answer;
    },
    deleteVariable: async (variableId: string): Promise<any> => {
      calls.push({ type: "delete", detail: variableId });
      const rejection = opts.rejectDelete?.(variableId);
      if (rejection !== undefined) throw new Error(rejection);
      const failure = opts.failDelete?.(variableId);
      if (failure !== undefined) return { success: false, error: failure };
      // code.js DELETE_VARIABLE: look the variable up, remove it, and answer with its id and name.
      const api = fake.figma.variables as any;
      try {
        const variable = await api.getVariableByIdAsync(variableId);
        if (!variable) throw new Error("Variable not found: " + variableId);
        const deleted = { id: variable.id, name: variable.name };
        variable.remove();
        return { success: true, deleted };
      } catch (err) {
        return { success: false, error: (err as Error)?.message ?? String(err) };
      }
    },
  };
}
