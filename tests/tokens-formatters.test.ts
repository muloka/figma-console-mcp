/**
 * Tests for the v1.28.0 formatter expansion: Tailwind v4, Tailwind v3,
 * SCSS, TypeScript module, JSON (flat + nested), Style Dictionary v3,
 * Tokens Studio.
 *
 * Each formatter gets a primitive-token test, a multi-mode test, an alias
 * test, and a cross-library skip test. Heavier integration verification
 * happens in tests/tokens.test.ts.
 */

import type { TokenDocument } from "../src/core/tokens/index.js";

import { formatTailwindV4 } from "../src/core/tokens/formatters/tailwind-v4.js";
import { formatTailwindV3 } from "../src/core/tokens/formatters/tailwind-v3.js";
import { formatScss } from "../src/core/tokens/formatters/scss.js";
import { formatTsModule } from "../src/core/tokens/formatters/ts-module.js";
import {
  formatJsonFlat,
  formatJsonNested,
} from "../src/core/tokens/formatters/json.js";
import { formatStyleDictionaryV3 } from "../src/core/tokens/formatters/style-dictionary-v3.js";
import { formatTokensStudio } from "../src/core/tokens/formatters/tokens-studio.js";
import { formatCssVars } from "../src/core/tokens/formatters/css-vars.js";
import { isFunctionalExpression } from "../src/core/tokens/formatters/css-values.js";

const SIMPLE_DOC: TokenDocument = {
  sets: [
    {
      name: "Primitives",
      modes: ["Default"],
      tokens: [
        {
          path: ["color", "primary"],
          type: "color",
          values: { Default: { literal: "#4085F2" } },
        },
        {
          path: ["spacing", "md"],
          type: "dimension",
          values: { Default: { literal: 16 } },
        },
      ],
    },
  ],
};

const MULTI_MODE_DOC: TokenDocument = {
  sets: [
    {
      name: "Theme",
      modes: ["Light", "Dark"],
      tokens: [
        {
          path: ["color", "bg"],
          type: "color",
          values: {
            Light: { literal: "#FFFFFF" },
            Dark: { literal: "#000000" },
          },
        },
      ],
    },
  ],
};

const ALIAS_DOC: TokenDocument = {
  sets: [
    {
      name: "Semantic",
      modes: ["Default"],
      tokens: [
        {
          path: ["color", "brand"],
          type: "color",
          values: { Default: { reference: "{color.primary}" } },
        },
        {
          path: ["color", "library-ref"],
          type: "color",
          values: { Default: { reference: "{__library:VariableID:4:4975}" } },
        },
      ],
    },
  ],
};

describe("Tailwind v4 formatter", () => {
  it("emits @theme inline block with primitive tokens", () => {
    const r = formatTailwindV4(SIMPLE_DOC, { target: { format: "tailwind-v4" } });
    const content = r.files[0].content;
    expect(content).toContain("@theme inline {");
    expect(content).toContain("--color-primary: #4085F2;");
    expect(content).toContain("--spacing-md: 16px;");
    expect(content).toContain("}");
  });

  it("emits multi-mode with .dark selector convention", () => {
    const r = formatTailwindV4(MULTI_MODE_DOC, {
      target: { format: "tailwind-v4" },
    });
    const content = r.files[0].content;
    expect(content).toContain("@theme inline {");
    expect(content).toContain("--color-bg: #FFFFFF;"); // Light is primary
    expect(content).toContain(".dark {");
    expect(content).toContain("--color-bg: #000000;");
  });

  it("renders local aliases as var() and skips cross-library", () => {
    const r = formatTailwindV4(ALIAS_DOC, {
      target: { format: "tailwind-v4" },
    });
    const content = r.files[0].content;
    expect(content).toContain("--color-brand: var(--color-primary);");
    expect(content).toContain("skipped — cross-library alias to VariableID:4:4975");
  });
});

describe("SCSS formatter", () => {
  it("emits $var: value primitives", () => {
    const r = formatScss(SIMPLE_DOC, { target: { format: "scss" } });
    const content = r.files[0].content;
    expect(content).toContain("$color-primary: #4085F2;");
    expect(content).toContain("$spacing-md: 16px;");
  });

  it("emits multi-mode tokens with mode-keyed SCSS map", () => {
    const r = formatScss(MULTI_MODE_DOC, { target: { format: "scss" } });
    const content = r.files[0].content;
    expect(content).toContain("$color-bg: #FFFFFF;"); // primary (Light)
    expect(content).toContain("$color-bg--modes: (");
    expect(content).toContain('"Dark": #000000');
  });

  it("renders local aliases as $variable references", () => {
    const r = formatScss(ALIAS_DOC, { target: { format: "scss" } });
    const content = r.files[0].content;
    expect(content).toContain("$color-brand: $color-primary;");
  });
});

describe("TypeScript module formatter", () => {
  it("emits export const tokens = { ... } as const", () => {
    const r = formatTsModule(SIMPLE_DOC, { target: { format: "ts-module" } });
    const content = r.files[0].content;
    expect(content).toContain("export const tokens =");
    expect(content).toContain("as const;");
    expect(content).toContain('primary: "#4085F2"');
    expect(content).toContain('md: "16px"');
    expect(content).toContain("export type Tokens = typeof tokens;");
  });

  it("multi-mode emits { ModeName: value } objects", () => {
    const r = formatTsModule(MULTI_MODE_DOC, {
      target: { format: "ts-module" },
    });
    const content = r.files[0].content;
    expect(content).toMatch(/bg:\s*\{\s*Light:\s*"#FFFFFF",\s*Dark:\s*"#000000"/);
  });

  it("cross-library aliases emit null with TODO comment", () => {
    const r = formatTsModule(ALIAS_DOC, { target: { format: "ts-module" } });
    const content = r.files[0].content;
    expect(content).toContain("null /* TODO: cross-library alias unresolved */");
  });
});

describe("Tailwind v3 formatter", () => {
  it("emits module.exports namespaced by Tailwind theme keys", () => {
    const r = formatTailwindV3(SIMPLE_DOC, {
      target: { format: "tailwind-v3" },
    });
    const content = r.files[0].content;
    expect(content).toContain("module.exports = {");
    expect(content).toContain('colors:');
    expect(content).toContain('primary: "#4085F2"');
    expect(content).toContain('spacing:');
    expect(content).toContain('md: "16px"');
  });

  it("resolves alias chains to literal values; warns on unresolvable refs", () => {
    const r = formatTailwindV3(ALIAS_DOC, {
      target: { format: "tailwind-v3" },
    });
    const warnings = r.warnings.join("\n");
    // {color.primary} target doesn't exist in ALIAS_DOC → unresolved warning.
    expect(warnings).toContain("alias target not found");
    expect(warnings).toContain("{color.primary}");
    // Cross-library refs always skip regardless of resolution capability.
    expect(warnings).toContain("cross-library alias");
  });
});

describe("JSON flat formatter", () => {
  it("flattens path into hyphenated keys with prefix", () => {
    const r = formatJsonFlat(SIMPLE_DOC, {
      target: { format: "json-flat", prefix: "ds-" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed["ds-color-primary"]).toBe("#4085F2");
    expect(parsed["ds-spacing-md"]).toBe("16px");
  });

  it("suffixes non-primary modes", () => {
    const r = formatJsonFlat(MULTI_MODE_DOC, {
      target: { format: "json-flat" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed["color-bg"]).toBe("#FFFFFF"); // Light is primary, no suffix
    expect(parsed["color-bg--dark"]).toBe("#000000");
  });
});

describe("JSON nested formatter", () => {
  it("emits nested object structure", () => {
    const r = formatJsonNested(SIMPLE_DOC, {
      target: { format: "json-nested" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed.color.primary).toBe("#4085F2");
    expect(parsed.spacing.md).toBe("16px");
  });

  it("multi-mode emits mode-keyed objects", () => {
    const r = formatJsonNested(MULTI_MODE_DOC, {
      target: { format: "json-nested" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed.color.bg).toEqual({ Light: "#FFFFFF", Dark: "#000000" });
  });
});

describe("Style Dictionary v3 formatter", () => {
  it("emits {value, type} with bare keys (no $-prefix)", () => {
    const r = formatStyleDictionaryV3(SIMPLE_DOC, {
      target: { format: "style-dictionary-v3" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed.color.primary).toEqual({
      value: "#4085F2",
      type: "color",
    });
    expect(parsed.spacing.md).toEqual({
      value: "16px",
      type: "spacing",
    });
  });

  it("preserves aliases in SD's {path.to.token} syntax", () => {
    const r = formatStyleDictionaryV3(ALIAS_DOC, {
      target: { format: "style-dictionary-v3" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed.color.brand.value).toBe("{color.primary}");
  });

  it("uses SD's `comment` field for descriptions", () => {
    const doc: TokenDocument = {
      sets: [
        {
          name: "P",
          modes: ["Default"],
          tokens: [
            {
              path: ["color", "primary"],
              type: "color",
              description: "Brand primary color",
              values: { Default: { literal: "#4085F2" } },
            },
          ],
        },
      ],
    };
    const r = formatStyleDictionaryV3(doc, {
      target: { format: "style-dictionary-v3" },
    });
    const parsed = JSON.parse(r.files[0].content);
    expect(parsed.color.primary.comment).toBe("Brand primary color");
  });
});

describe("Tokens Studio formatter", () => {
  it("emits per-set token files plus $metadata and $themes", () => {
    const r = formatTokensStudio(SIMPLE_DOC, {
      target: { format: "tokens-studio" },
    });
    const filenames = r.files.map((f) => f.path);
    expect(filenames).toContain("primitives.json");
    expect(filenames).toContain("$metadata.json");
    expect(filenames).toContain("$themes.json");

    const setFile = r.files.find((f) => f.path === "primitives.json")!;
    const parsed = JSON.parse(setFile.content);
    expect(parsed.color.primary).toEqual({
      value: "#4085F2",
      type: "color",
    });

    const metadata = JSON.parse(
      r.files.find((f) => f.path === "$metadata.json")!.content,
    );
    expect(metadata.tokenSetOrder).toContain("primitives");
  });

  it("multi-mode emits one file per (set, mode) pair", () => {
    const r = formatTokensStudio(MULTI_MODE_DOC, {
      target: { format: "tokens-studio" },
    });
    const filenames = r.files.map((f) => f.path);
    expect(filenames).toContain("theme/light.json");
    expect(filenames).toContain("theme/dark.json");

    const lightFile = r.files.find((f) => f.path === "theme/light.json")!;
    const parsed = JSON.parse(lightFile.content);
    expect(parsed.color.bg.value).toBe("#FFFFFF");
  });

  it("$themes.json has one entry per mode", () => {
    const r = formatTokensStudio(MULTI_MODE_DOC, {
      target: { format: "tokens-studio" },
    });
    const themes = JSON.parse(
      r.files.find((f) => f.path === "$themes.json")!.content,
    );
    expect(Array.isArray(themes)).toBe(true);
    expect(themes).toHaveLength(2);
    const names = themes.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["Dark", "Light"]);
  });
});

describe("Dispatcher: all formats route through format()", () => {
  // Sanity check that the dispatcher in formatters/index.ts now handles
  // every format without throwing TokenFormatNotImplementedError.
  it("does not throw NotImplementedError for any newly-shipped format", async () => {
    const { format } = await import("../src/core/tokens/formatters/index.js");
    const shippedFormats = [
      "dtcg",
      "css-vars",
      "tailwind-v4",
      "tailwind-v3",
      "scss",
      "ts-module",
      "json-flat",
      "json-nested",
      "style-dictionary-v3",
      "tokens-studio",
    ] as const;

    for (const fmt of shippedFormats) {
      // The dispatcher should route to the right formatter without throwing.
      expect(() =>
        format(SIMPLE_DOC, { target: { format: fmt } }),
      ).not.toThrow();
    }
  });
});

describe("CSS functions and motion values (#51 items 1 and 3)", () => {
  const str = (path: string[], literal: string) => ({ path, type: "string", values: { Default: { literal } } });
  const doc: TokenDocument = {
    sets: [
      {
        name: "Primitives",
        modes: ["Default"],
        tokens: [
          str(["motion", "ease", "out"], "cubic-bezier(0.22, 1, 0.36, 1)"),
          str(["layout", "section", "gap"], "calc(clamp(6rem, 8vw, 10rem) * var(--space-factor))"),
          str(["layout", "inset"], "var(--space-4)"),
          str(["fill", "legacy"], "-webkit-gradient(linear, 0 0, 0 100%)"),
          str(["brand", "name"], "Example Studio"),
          str(["label", "odd"], "Hello(world"),
          str(["label", "unbalanced"], "calc((1 + 2)"),
          str(["label", "injected"], "var(--x); color: var(--y)"),
          { path: ["motion", "ease", "standard"], type: "cubicBezier", values: { Default: { literal: [0.4, 0, 0.2, 1] } } },
          { path: ["motion", "duration", "quick"], type: "duration", values: { Default: { literal: { value: 300, unit: "ms" } } } },
        ],
      },
    ],
  } as TokenDocument;

  it.each([
    ["css-vars", formatCssVars, "--"],
    ["scss", formatScss, "$"],
    ["tailwind-v4", formatTailwindV4, "--"],
  ] as const)("%s writes functions unquoted, text quoted, and motion values as CSS", (name, format, sigil) => {
    const out = format(doc, { target: { format: name } }).files.map((f) => f.content).join("\n");
    expect(out).toContain(`${sigil}layout-section-gap: calc(clamp(6rem, 8vw, 10rem) * var(--space-factor));`);
    expect(out).toContain(`${sigil}motion-ease-out: cubic-bezier(0.22, 1, 0.36, 1);`);
    expect(out).toContain(`${sigil}layout-inset: var(--space-4);`);
    expect(out).toContain(`${sigil}fill-legacy: -webkit-gradient(linear, 0 0, 0 100%);`);
    expect(out).toContain('"Example Studio"');
    expect(out).toContain('"Hello(world"');
    expect(out).toContain('"calc((1 + 2)"');
    expect(out).toContain('"var(--x); color: var(--y)"');
    expect(out).toContain(`${sigil}motion-ease-standard: cubic-bezier(0.4, 0, 0.2, 1);`);
    expect(out).toContain(`${sigil}motion-duration-quick: 300ms;`);
    expect(out).not.toContain("[0.4,0,0.2,1]");
    expect(out).not.toContain('{"value"');
  });

  it.each([
    ["cubic-bezier(0.22, 1, 0.36, 1)", true],
    ["  var(--x)  ", true],
    ["translate3d(0, 0, 0)", true],
    ["calc(clamp(1rem, 2vw, 3rem) * var(--f))", true],
    ['url("a(b.png")', true],
    ["-webkit-gradient(linear)", true],
    ["Hello(world", false],
    ["calc((1 + 2)", false],
    ["var(--x); color: var(--y)", false],
    ["var(--a) var(--b)", false],
    ["rgb(0 0 0) }", false],
    ["Example Studio", false],
    [String.raw`f("a\"b")`, true],
    ["f(';')", true],
    ['f("a)', false],
  ])("isFunctionalExpression(%j) is %s", (s, expected) => expect(isFunctionalExpression(s)).toBe(expected));
});

describe("export ambiguity warnings (#96)", () => {
  const brand = (name: string, primary: string, link: string) => ({
    name,
    modes: ["Default"],
    tokens: [
      { path: ["color", "primary"], type: "color", values: { Default: { literal: primary } } },
      { path: ["color", "link"], type: "color", values: { Default: { reference: link } } },
    ],
  });
  const SHARED_DOC: TokenDocument = {
    sets: [
      brand("Brand A", "#111111", "{brand-a.color.primary}"),
      brand("Brand B", "#222222", "{brand-b.color.primary}"),
    ],
  };
  const BARE_DOC: TokenDocument = {
    sets: [
      SHARED_DOC.sets[0],
      brand("Brand B", "#222222", "{color.primary}"),
    ],
  };
  const ambiguity = (r: { warnings: string[] }) =>
    r.warnings.filter((w) => w.includes("exists in multiple collections"));

  const formatters: Array<[string, (d: TokenDocument) => { warnings: string[] }]> = [
    ["css-vars", (d) => formatCssVars(d, { target: { format: "css-vars" } })],
    ["scss", (d) => formatScss(d, { target: { format: "scss" } })],
    ["tailwind-v4", (d) => formatTailwindV4(d, { target: { format: "tailwind-v4" } })],
    ["style-dictionary-v3", (d) => formatStyleDictionaryV3(d, { target: { format: "style-dictionary-v3" } })],
    ["tokens-studio", (d) => formatTokensStudio(d, { target: { format: "tokens-studio" } })],
  ];

  describe.each(formatters)("%s", (_name, run) => {
    it("two collections that share paths, with set-qualified aliases, give no ambiguity warning", () => {
      expect(ambiguity(run(SHARED_DOC))).toEqual([]);
    });

    it("a bare reference to a shared path gives one warning", () => {
      const w = ambiguity(run(BARE_DOC));
      expect(w).toHaveLength(1);
      expect(w[0]).toContain(
        'Token path "color.primary" exists in multiple collections ("Brand A", "Brand B")',
      );
    });
  });
});
