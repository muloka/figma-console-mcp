/**
 * The opacity rule (#85, #51 item 2) and what it changes in export:
 * a FLOAT the rule picks is a `number` token that keeps Figma's percent.
 */

import {
  composedOpacityVariableIds,
  isOpacityVariable,
} from "../src/core/tokens/opacity.js";
import { convertFigmaVariablesToDocument } from "../src/core/tokens/index.js";
import { formatCssVars } from "../src/core/tokens/formatters/css-vars.js";
import { formatDtcg } from "../src/core/tokens/formatters/dtcg.js";
import { formatTailwindV3 } from "../src/core/tokens/formatters/tailwind-v3.js";
import { formatTailwindV4 } from "../src/core/tokens/formatters/tailwind-v4.js";
import { parseDtcg } from "../src/core/tokens/parsers/dtcg.js";
import { computeDiffPlan } from "../src/core/tokens-tools.js";

describe("the opacity rule (#85, #51 item 2)", () => {
  it.each([
    ["OPACITY scope", { name: "overlay/strong", scopes: ["OPACITY"] }, true],
    ["COLOR_OPACITY scope", { name: "fill/mix", scopes: ["COLOR_OPACITY"] }, true],
    ["both opacity scopes", { name: "fill/both", scopes: ["COLOR_OPACITY", "OPACITY"] }, true],
    ["a name with opacity, no scopes", { name: "opacity/disabled" }, true],
    ["a name with alpha, ALL_SCOPES", { name: "Surface/Alpha", scopes: ["ALL_SCOPES"] }, true],
    ["a name with opacity, scopes []", { name: "opacity/disabled", scopes: [] }, true],
    ["a name with opacity, other scopes", { name: "overlay/opacity", scopes: ["CORNER_RADIUS"] }, false],
    ["an opacity scope and another", { name: "opacity/mixed", scopes: ["OPACITY", "CORNER_RADIUS"] }, false],
    ["no opacity scope or name", { name: "space/4" }, false],
    ["no opacity name, scopes []", { name: "space/4", scopes: [] }, false],
    ["scopes that aren't all strings: the name decides", { name: "opacity/odd", scopes: ["OPACITY", 1] }, true],
  ])("%s", (_label, v, expected) => {
    expect(isOpacityVariable({ resolvedType: "FLOAT", ...v })).toBe(expected);
  });

  it("a composed colour's opacity part is one, whatever its scopes and name", () => {
    expect(isOpacityVariable({ resolvedType: "FLOAT", name: "p/pct", scopes: ["CORNER_RADIUS"], composedOpacityPart: true })).toBe(true);
  });

  it("only a FLOAT is one", () => {
    expect(isOpacityVariable({ resolvedType: "STRING", name: "opacity/label" })).toBe(false);
    expect(isOpacityVariable({ resolvedType: "STRING", name: "opacity/label", composedOpacityPart: true })).toBe(false);
  });

  it("composedOpacityVariableIds finds an opacity alias in any mode, and nothing else", () => {
    const ids = composedOpacityVariableIds([
      { resolvedType: "COLOR", valuesByMode: {
        l: { color: { r: 0, g: 0, b: 0, a: 1 }, opacity: { type: "VARIABLE_ALIAS", id: "V:pct" } },
        d: { color: { type: "VARIABLE_ALIAS", id: "V:black" }, opacity: 50 } } },
      { resolvedType: "FLOAT", valuesByMode: { m: { type: "VARIABLE_ALIAS", id: "V:other" } } },
    ]);
    expect([...ids]).toEqual(["V:pct"]);
  });
});

interface FloatSpec {
  name: string;
  scopes?: string[];
  value: number;
}

/** One collection "Opacity" (mode Default) holding the given FLOATs. */
function floatPayload(specs: FloatSpec[]) {
  return {
    collections: [
      {
        id: "C:1",
        name: "Opacity",
        modes: [{ modeId: "m1", name: "Default" }],
        defaultModeId: "m1",
        variableIds: specs.map((_, i) => `V:${i}`),
      },
    ],
    variables: specs.map((s, i) => ({
      id: `V:${i}`,
      name: s.name,
      resolvedType: "FLOAT" as const,
      variableCollectionId: "C:1",
      ...(s.scopes ? { scopes: s.scopes } : {}),
      valuesByMode: { m1: s.value },
    })),
  };
}

const dtcgNodeAt = (parsed: Record<string, any>, path: string[]) =>
  path.reduce((n, k) => n[k], parsed);

describe("export's token type for a FLOAT", () => {
  it.each([
    ["overlay/strong", ["OPACITY"], 50, "number", "--overlay-strong: 50;"],
    ["fill/mix", ["COLOR_OPACITY"], 30, "number", "--fill-mix: 30;"],
    ["opacity/disabled", undefined, 40, "number", "--opacity-disabled: 40;"],
    ["overlay/opacity", ["CORNER_RADIUS"], 8, "dimension", "--overlay-opacity: 8px;"],
    ["opacity/delay", ["CORNER_RADIUS"], 8, "dimension", "--opacity-delay: 8px;"],
    ["space/4", undefined, 4, "dimension", "--space-4: 4px;"],
    ["font/weight-bold", ["FONT_WEIGHT"], 700, "fontWeight", "--font-weight-bold: 700;"],
  ])("%s with scopes %j exports as %s", (name, scopes, value, type, css) => {
    const { document } = convertFigmaVariablesToDocument(
      floatPayload([{ name, scopes, value }]),
    );
    const token = document.sets[0].tokens[0];
    expect(token.type).toBe(type);
    const out = formatCssVars(document, { target: { format: "css-vars" } });
    expect(out.files[0].content).toContain(css);
  });

  it("a composed colour's opacity part exports as a number, though collectionIds leaves the colour's collection out", () => {
    const payload = {
      collections: [
        { id: "C:p", name: "Primitives", modes: [{ modeId: "m1", name: "Default" }], defaultModeId: "m1", variableIds: ["V:pct"] },
        { id: "C:t", name: "Theme", modes: [{ modeId: "m2", name: "Default" }], defaultModeId: "m2", variableIds: ["V:scrim"] },
      ],
      variables: [
        { id: "V:pct", name: "p/pct", resolvedType: "FLOAT" as const, variableCollectionId: "C:p", valuesByMode: { m1: 50 } },
        {
          id: "V:scrim", name: "color/scrim", resolvedType: "COLOR" as const, variableCollectionId: "C:t",
          valuesByMode: { m2: { color: { r: 0, g: 0, b: 0, a: 1 }, opacity: { type: "VARIABLE_ALIAS", id: "V:pct" } } },
        },
      ],
    };
    const { document } = convertFigmaVariablesToDocument(payload as never, { collectionIds: ["C:p"] });
    expect(document.sets).toHaveLength(1);
    expect(document.sets[0].tokens[0].type).toBe("number");
  });

  it("an opacity keeps its value: 40 exports as 40", () => {
    const { document } = convertFigmaVariablesToDocument(
      floatPayload([{ name: "opacity/disabled", value: 40 }]),
    );
    const token = document.sets[0].tokens[0];
    expect(token.values.Default.literal).toBe(40);
    expect((token.extensions?.["figma-console-mcp"] as { lastSyncedValue?: unknown }).lastSyncedValue).toEqual({ Default: { literal: 40 } });
    const parsed = JSON.parse(formatDtcg(document, { target: { format: "dtcg" } }).files[0].content);
    expect(dtcgNodeAt(parsed, ["opacity", "opacity", "disabled"]).$value).toBe(40);
  });

  it("both DTCG dialects write a scoped opacity as a bare number, and a non-opacity as their dimension", () => {
    const { document } = convertFigmaVariablesToDocument(
      floatPayload([
        { name: "overlay/strong", scopes: ["OPACITY"], value: 50 },
        { name: "overlay/opacity", scopes: ["CORNER_RADIUS"], value: 8 },
      ]),
    );
    const find = (parsed: Record<string, any>) => {
      const root = parsed.opacity;
      return { strong: root.overlay.strong, opacity: root.overlay.opacity };
    };

    const legacyText = formatDtcg(document, { target: { format: "dtcg" } }).files[0].content;
    const legacy = find(JSON.parse(legacyText));
    expect(legacy.strong.$type).toBe("number");
    expect(legacy.strong.$value).toBe(50);
    expect(legacy.opacity.$type).toBe("dimension");
    expect(legacy.opacity.$value).toBe(8);

    const modernText = formatDtcg(document, { target: { format: "dtcg", dtcgDialect: "2025" } }).files[0].content;
    const modern = find(JSON.parse(modernText));
    expect(modern.strong.$type).toBe("number");
    expect(modern.strong.$value).toBe(50);
    expect(modern.opacity.$value).toEqual({ value: 8, unit: "px" });

    for (const text of [legacyText, modernText]) {
      const parsedBack = parseDtcg({ payload: text }).document;
      const plan = computeDiffPlan(document, parsedBack);
      expect(plan.toUpdate).toEqual([]);
      expect(plan.toCreate).toEqual([]);
    }
  });
});

describe("Tailwind output for the new types (decision 3)", () => {
  it("Tailwind v3 moves a scoped opacity to extend and an opacity name with other scopes to spacing", () => {
    const { document } = convertFigmaVariablesToDocument(
      floatPayload([
        { name: "overlay/strong", scopes: ["OPACITY"], value: 50 },
        { name: "overlay/opacity", scopes: ["CORNER_RADIUS"], value: 8 },
        { name: "opacity/disabled", value: 40 },
      ]),
    );
    const content = formatTailwindV3(document, { target: { format: "tailwind-v3" } }).files[0].content;
    const compact = content.replace(/\s+/g, "").replace(/,([}\]])/g, "$1");
    expect(compact).toContain("extend:{overlay:{strong:50}}");
    expect(compact).toContain("opacity:{disabled:40}");
    expect(compact).toContain('spacing:{overlay:{opacity:"8px"}}');
    expect(content).not.toContain("50px");
  });

  it("Tailwind v4 names an alias's target with the target's type", () => {
    // weight/strong is an opacity by its scopes (number, in spacing). weight/alias has no
    // scopes, so the "weight" name rule makes it fontWeight: the two types differ.
    const payload = floatPayload([
      { name: "weight/strong", scopes: ["OPACITY"], value: 50 },
    ]);
    payload.collections[0].variableIds.push("V:alias");
    payload.variables.push({
      id: "V:alias",
      name: "weight/alias",
      resolvedType: "FLOAT",
      variableCollectionId: "C:1",
      valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: "V:0" } },
    } as never);
    const { document } = convertFigmaVariablesToDocument(payload);
    const content = formatTailwindV4(document, { target: { format: "tailwind-v4" } }).files[0].content;
    expect(content).toContain("--spacing-weight-strong: 50;");
    expect(content).toContain("--font-weight-weight-alias: var(--spacing-weight-strong);");
    expect(content).not.toContain("var(--font-weight-weight-strong)");
  });
});
