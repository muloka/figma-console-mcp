/**
 * What the import does when a plugin call times out or gets no answer (#60).
 *
 * The plugin doesn't stop a script that timed out, so its writes may still
 * land, and a later phase's script could run while it's still writing. So
 * after a call that timed out, or got no answer at all (decision 8), no later
 * phase runs, and the delete loop stops at its first such delete. The reply
 * keeps what the earlier phases did, and applyResult.notRun lists the phases
 * and deletes that didn't run, none of them counted as failed (decision 9). A
 * failure the plugin answered stops nothing.
 *
 * The import runs against a fake figma that keeps what's written, so each
 * test can check what landed and what was never sent. Token files are made
 * as export makes them, then edited.
 */

import {
  createFakeFigma,
  figmaConnector,
  type FakeFigma,
  type FigmaConnectorOptions,
  type FigmaState,
} from "./helpers/fake-figma";
import { captureImportHandler, edit, exportFrom, runImportRaw } from "./helpers/token-bridge";
import { cancelledCommandMessage } from "../src/core/cancelled-command";

// ============================================================================
// Fixtures
// ============================================================================

const white = { r: 1, g: 1, b: 1, a: 1 }; // #FFFFFF

/** The server's own time-out, which rejects (websocket-server.ts sendCommand). */
const SERVER_TIMEOUT = "WebSocket command EXECUTE_CODE timed out after 32000ms";
/** The plugin's own time-out answer, which resolves (code.js EXECUTE_CODE). */
const PLUGIN_TIMEOUT = "Error: Execution timed out after 30000ms";
/** sendCommand's refusal when the plugin isn't connected in the target file. */
const NOT_CONNECTED = "File FILE is not connected to the Toko Relay plugin, so nothing was sent.";

const isCreate = (script: string) => script.includes("const plan = ");
const isUpdate = (script: string) => script.includes("const updates = ");

/** The target file: Theme (one mode, m1 "Default") holding color/<name> for each name, at VariableID:1:10 up, all white. */
function themeState(names: string[]): FigmaState {
  const ids = names.map((_, i) => `VariableID:1:${10 + i}`);
  return {
    variableCollections: [
      {
        id: "VariableCollectionId:1:1",
        name: "Theme",
        modes: [{ modeId: "m1", name: "Default" }],
        variableIds: ids,
      },
    ],
    variables: names.map((name, i) => ({
      id: ids[i],
      name: `color/${name}`,
      resolvedType: "COLOR" as const,
      variableCollectionId: "VariableCollectionId:1:1",
      valuesByMode: { m1: white },
    })),
  };
}

/** A one-mode colour token: its mode is "Default". */
const oneMode = (value: string) => ({ $type: "color", $value: value });

/** `state`'s export, edited by `change`. */
function tokenFile(state: FigmaState, change: (doc: any) => void): string {
  return edit(exportFrom(state, "FILE")[0].content, change);
}

/** Imports `payload` into a fake over `state` that keeps what's written. */
async function importInto(
  state: FigmaState,
  payload: string,
  strategy: "merge" | "replace",
  connectorOpts: FigmaConnectorOptions = {},
) {
  const fake = createFakeFigma(state);
  const connector = figmaConnector(fake, connectorOpts);
  const { res, body } = await runImportRaw(captureImportHandler(connector), {
    payload,
    dryRun: false,
    strategy,
  });
  return { res, body, fake, connector };
}

/** The collection `name` as the fake holds it now. */
function collectionIn(fake: FakeFigma, name: string): any {
  return fake.snapshot().variableCollections.find((c) => c.name === name);
}

/** The variable `name` in the collection `collectionName`, as the fake holds it now. */
function variableIn(fake: FakeFigma, collectionName: string, name: string): any {
  const collection = collectionIn(fake, collectionName);
  return fake.snapshot().variables.find((v) => v.variableCollectionId === collection?.id && v.name === name);
}

/** Whether the fake still holds the variable `id`. */
function holds(fake: FakeFigma, id: string): boolean {
  return fake.snapshot().variables.some((v) => v.id === id);
}

/**
 * replace, one of each phase: create Brand::color.base in a new collection,
 * update Theme::color.bg, and delete the Figma-only Theme::color.fg (1:11).
 */
const allThree = themeState(["bg", "fg"]);
const allThreeFile = tokenFile(allThree, (doc) => {
  doc.theme.color.bg.$value = "#000000";
  delete doc.theme.color.fg;
  doc.Brand = { color: { base: oneMode("#FF00FF") } };
});
const fgDelete = { key: "Theme::color.fg", variableId: "VariableID:1:11" };

// ============================================================================
// Time-outs and calls with no answer
// ============================================================================

describe("figma_import_tokens after a plugin call that timed out or got no answer (#60)", () => {
  it("a time-out on the update phase keeps created and newCollections, sets timedOut, and the delete phase doesn't run", async () => {
    // Review Focus 4.
    const { res, body, fake, connector } = await importInto(allThree, allThreeFile, "replace", {
      landThenReject: (s) => (isUpdate(s) ? SERVER_TIMEOUT : undefined),
    });

    expect(res.isError).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.error).toBeUndefined();
    const brand = collectionIn(fake, "Brand");
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 1,
        createdCollections: 1,
        newCollections: [{ name: "Brand", id: brand.id }],
        applied: 0,
        deleted: 0,
        failed: 1,
        timedOut: true,
        notRun: { phases: ["delete"], deletes: [fgDelete] },
      }),
    );
    expect(body.applyResult.errors).toEqual([{ phase: "update", error: SERVER_TIMEOUT }]);
    // The planned delete was never sent, so fg is still in the file.
    expect(connector.calls.map((c) => c.type)).toEqual(["create", "update"]);
    expect(holds(fake, "VariableID:1:11")).toBe(true);
    expect(body.applyNote).toContain("The plugin timed out, so some of these writes may still land.");
    expect(body.applyNote).toContain("The delete phase didn't run.");
    expect(body.applyNote).toContain("1 delete(s) weren't attempted: they're in applyResult.notRun.deletes.");
    expect(body.applyNote).toContain("Run the import again with dryRun: true to see what's left.");
    expect(body.applyNote).not.toContain("  ");
  });

  it("a time-out on the create phase is an error with timedOut, and the update phase isn't sent", async () => {
    const state = themeState(["bg", "fg"]);
    const payload = tokenFile(state, (doc) => {
      doc.theme.color.bg.$value = "#000000";
      doc.theme.color.fresh = oneMode("#123456");
      doc.Brand = { color: { base: oneMode("#FF00FF") } };
    });
    const { res, body, fake, connector } = await importInto(state, payload, "merge", {
      landThenReject: (s) => (isCreate(s) ? SERVER_TIMEOUT : undefined),
    });

    expect(res.isError).toBe(true);
    expect(body.success).toBe(false);
    expect(body.mode).toBe("applied");
    expect(body.hint).toBeUndefined();
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 0,
        applied: 0,
        failed: 2,
        timedOut: true,
        notRun: { phases: ["update"], deletes: [] },
      }),
    );
    expect(connector.calls.map((c) => c.type)).toEqual(["create"]);
    // The script ran before the answer came too late: what it wrote is in the file.
    expect(variableIn(fake, "Theme", "color/fresh")).toBeDefined();
    expect(variableIn(fake, "Brand", "color/base")).toBeDefined();
    expect(variableIn(fake, "Theme", "color/bg").valuesByMode).toEqual({ m1: white });
    expect(body.applyNote).toContain("may still land");
    expect(body.applyNote).toContain("The update phase didn't run.");
    expect(body.applyNote).not.toContain("weren't attempted");
    expect(body.applyNote).toContain("dryRun: true");
  });

  it.each([
    // [who, how it arrives, message, timedOut]
    ["the relay's time-out", "failDelete", "DELETE_VARIABLE request timed out after 15000ms", true],
    ["the server's time-out", "rejectDelete", "WebSocket command DELETE_VARIABLE timed out after 17000ms", true],
    ["a lost connection", "rejectDelete", cancelledCommandMessage("replaced"), false],
  ] as const)("%s stops the remaining deletes and lists them, keeping the earlier phases", async (_who, how, message, timedOut) => {
    // Theme's a, b and c (1:11–1:13) are deleted, in that order, and b's delete fails.
    const state = themeState(["bg", "a", "b", "c"]);
    const payload = tokenFile(state, (doc) => {
      delete doc.theme.color.a;
      delete doc.theme.color.b;
      delete doc.theme.color.c;
      doc.theme.color.fresh = oneMode("#123456");
    });
    const { res, body, fake, connector } = await importInto(state, payload, "replace", {
      [how]: (id: string) => (id === "VariableID:1:12" ? message : undefined),
    });

    expect(res.isError).toBeUndefined();
    // The create is kept, as #60's comment asks.
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 1,
        deleted: 1,
        failed: 1,
        timedOut,
        notRun: { phases: [], deletes: [{ key: "Theme::color.c", variableId: "VariableID:1:13" }] },
      }),
    );
    expect(variableIn(fake, "Theme", "color/fresh")).toBeDefined();
    expect(body.applyResult.errors).toEqual([
      { phase: "delete", key: "Theme::color.b", variableId: "VariableID:1:12", error: message },
    ]);
    expect(connector.calls.filter((c) => c.type === "delete").map((c) => c.detail)).toEqual([
      "VariableID:1:11",
      "VariableID:1:12",
    ]);
    expect(holds(fake, "VariableID:1:11")).toBe(false);
    expect(holds(fake, "VariableID:1:12")).toBe(true);
    expect(holds(fake, "VariableID:1:13")).toBe(true);
    expect(body.applyNote).toContain(
      timedOut
        ? "The plugin timed out, so some of these writes may still land."
        : "The plugin didn't answer, so the import stopped, and the write it was waiting on may or may not have landed.",
    );
    expect(body.applyNote).not.toContain("phase didn't run");
    expect(body.applyNote).toContain("1 delete(s) weren't attempted: they're in applyResult.notRun.deletes.");
    expect(body.applyNote).toContain("dryRun: true");
  });

  it("a rejection that isn't a time-out keeps the earlier counts and stops the later phases", async () => {
    // Review Focus 5.
    const { res, body, fake, connector } = await importInto(allThree, allThreeFile, "replace", {
      rejectExec: (s) => (isUpdate(s) ? NOT_CONNECTED : undefined),
    });

    // Not the outer error reply, which would drop the counts.
    expect(res.isError).toBeUndefined();
    expect(body.error).toBeUndefined();
    expect(body.hint).toBeUndefined();
    const brand = collectionIn(fake, "Brand");
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 1,
        createdCollections: 1,
        newCollections: [{ name: "Brand", id: brand.id }],
        applied: 0,
        deleted: 0,
        failed: 1,
        timedOut: false,
        notRun: { phases: ["delete"], deletes: [fgDelete] },
      }),
    );
    expect(body.applyResult.errors).toEqual([{ phase: "update", error: NOT_CONNECTED }]);
    expect(connector.calls.map((c) => c.type)).toEqual(["create", "update"]);
    expect(holds(fake, "VariableID:1:11")).toBe(true);
    expect(body.applyNote).toContain(
      "The plugin didn't answer, so the import stopped, and the write it was waiting on may or may not have landed.",
    );
    expect(body.applyNote).not.toContain("timed out");
    expect(body.applyNote).toContain("The delete phase didn't run.");
    expect(body.applyNote).toContain("dryRun: true");
  });

  it("a failure the plugin answered that isn't a time-out lets the update phase run, and replace's deletes wait for every write to land", async () => {
    const { res, body, fake, connector } = await importInto(allThree, allThreeFile, "replace", {
      failExec: (s) => (isCreate(s) ? "Error: in createVariable: boom" : undefined),
    });

    expect(res.isError).toBeUndefined();
    expect(connector.calls.map((c) => c.type)).toEqual(["create", "update"]);
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 0,
        applied: 1,
        deleted: 0,
        failed: 1,
        timedOut: false,
        notRun: { phases: ["delete"], deletes: [fgDelete] },
      }),
    );
    expect(holds(fake, "VariableID:1:11")).toBe(true);
    expect(body.applyNote).toContain("The delete phase didn't run.");
    expect(body.applyNote).toContain("Under replace, deletes wait until every create and update has landed");
    expect(body.applyNote).not.toContain("didn't answer");
    expect(body.applyNote).not.toContain("dryRun: true");
  });

  it("the plugin's own time-out answer stops the later phases too", async () => {
    const { res, body, fake, connector } = await importInto(allThree, allThreeFile, "replace", {
      failExec: (s) => (isCreate(s) ? PLUGIN_TIMEOUT : undefined),
    });

    expect(res.isError).toBe(true);
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 0,
        failed: 1,
        timedOut: true,
        notRun: { phases: ["update", "delete"], deletes: [fgDelete] },
      }),
    );
    expect(connector.calls.map((c) => c.type)).toEqual(["create"]);
    expect(holds(fake, "VariableID:1:11")).toBe(true);
    expect(body.applyNote).toContain("may still land");
    expect(body.applyNote).toContain("The update and delete phases didn't run.");
    expect(body.applyNote).toContain("1 delete(s) weren't attempted: they're in applyResult.notRun.deletes.");
    expect(body.applyNote).toContain("dryRun: true");
  });

  it("a create-phase rejection that isn't a time-out is an error reply that keeps its counts and stops the later phases", async () => {
    const { res, body, fake, connector } = await importInto(allThree, allThreeFile, "replace", {
      rejectExec: (s) => (isCreate(s) ? NOT_CONNECTED : undefined),
    });

    // The nothing-written error reply, not the outer one, which drops the counts.
    expect(res.isError).toBe(true);
    expect(body.success).toBe(false);
    expect(body.mode).toBe("applied");
    expect(body.hint).toBeUndefined();
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        created: 0,
        failed: 1,
        timedOut: false,
        notRun: { phases: ["update", "delete"], deletes: [fgDelete] },
      }),
    );
    expect(body.applyResult.errors).toEqual([{ phase: "create", error: NOT_CONNECTED }]);
    // rejectExec rejects without running the script, and nothing after it is sent.
    expect(connector.calls.map((c) => c.type)).toEqual(["create"]);
    expect(collectionIn(fake, "Brand")).toBeUndefined();
    expect(holds(fake, "VariableID:1:11")).toBe(true);
    expect(body.applyNote).toContain(
      "The plugin didn't answer, so the import stopped, and the write it was waiting on may or may not have landed.",
    );
    expect(body.applyNote).not.toContain("timed out");
    expect(body.applyNote).toContain("The update and delete phases didn't run.");
    expect(body.applyNote).toContain("dryRun: true");
  });

  it("a delete failure the plugin answered that isn't a time-out lets the remaining deletes run", async () => {
    // Theme's a, b and c (1:11–1:13) are deleted, in that order, and the relay answers b's delete with a failure.
    const state = themeState(["bg", "a", "b", "c"]);
    const payload = tokenFile(state, (doc) => {
      delete doc.theme.color.a;
      delete doc.theme.color.b;
      delete doc.theme.color.c;
    });
    const notFound = "Variable not found: VariableID:1:12";
    const { res, body, fake, connector } = await importInto(state, payload, "replace", {
      failDelete: (id) => (id === "VariableID:1:12" ? notFound : undefined),
    });

    expect(res.isError).toBeUndefined();
    expect(body.applyResult).toEqual(
      expect.objectContaining({
        deleted: 2,
        failed: 1,
        timedOut: false,
        notRun: { phases: [], deletes: [] },
      }),
    );
    expect(body.applyResult.errors).toEqual([
      { phase: "delete", key: "Theme::color.b", variableId: "VariableID:1:12", error: notFound },
    ]);
    expect(connector.calls.filter((c) => c.type === "delete").map((c) => c.detail)).toEqual([
      "VariableID:1:11",
      "VariableID:1:12",
      "VariableID:1:13",
    ]);
    expect(holds(fake, "VariableID:1:11")).toBe(false);
    expect(holds(fake, "VariableID:1:13")).toBe(false);
    expect(body.applyNote).not.toContain("didn't answer");
    expect(body.applyNote).not.toContain("timed out");
    expect(body.applyNote).not.toContain("weren't attempted");
  });
});
