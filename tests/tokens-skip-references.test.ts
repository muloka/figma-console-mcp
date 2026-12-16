/**
 * #51 item 5 (decisions 13 and 14): a token that aliases a skipped token, directly or along a
 * chain, is skipped too, in CSS, SCSS, Tailwind v4, Style Dictionary v3 and Tokens Studio. Each
 * format skips it as it skips an opaque library reference today, so no output references a token
 * it never defines. Each mode layout keeps the aliases it can still write.
 */

import type { Token, TokenDocument, TokenValue } from "../src/core/tokens/index.js";
import { format, type FormatResult } from "../src/core/tokens/formatters/index.js";
import { skipReferencesToSkipped, type SkipRule } from "../src/core/tokens/skip-references.js";

const OPAQUE = "{__library:VariableID:gone/1:1}";
const ROOT = "VariableID:gone/1:1";

type Fmt = "css-vars" | "tailwind-v4" | "scss" | "style-dictionary-v3" | "tokens-studio";
const FIVE: Fmt[] = ["css-vars", "tailwind-v4", "scss", "style-dictionary-v3", "tokens-studio"];

const lit = (literal: string): TokenValue => ({ literal });
const ref = (reference: string): TokenValue => ({ reference });
const color = (path: string, values: Record<string, TokenValue>): Token => ({
  path: path.split("."),
  type: "color",
  values,
});

function run(doc: TokenDocument, fmt: Fmt, opts: { splitByMode?: boolean; splitByCollection?: boolean } = {}): FormatResult {
  return format(doc, { target: { format: fmt, ...opts } });
}

function file(result: FormatResult, path: string): string {
  const f = result.files.find((x) => x.path === path);
  if (!f) throw new Error(`no ${path} in ${result.files.map((x) => x.path).join(", ")}`);
  return f.content;
}

/** The declarations of one selector block in a CSS file. */
function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {\n`);
  if (start < 0) throw new Error(`no ${selector} block`);
  return css.slice(start, css.indexOf("\n}", start));
}

/** SCSS variables the file uses but never defines. */
function undefinedScssVars(out: string): string[] {
  const defined = new Set([...out.matchAll(/^\s*(\$[A-Za-z0-9_-]+)\s*:/gm)].map((m) => m[1]));
  return [...out.matchAll(/(?<![\w-])(\$[A-Za-z0-9_-]+)(?![\w-]*\s*:)/g)].map((m) => m[1]).filter((u) => !defined.has(u));
}

function skipWarnings(result: FormatResult): string[] {
  return result.warnings.filter((w) => w.startsWith("Skipped "));
}

// Set "theme", mode Default: a chain fg.accent → link → link.hover that starts at a library
// variable, and a valid alias beside it (surface → bg) as the positive control.
const CHAIN: TokenDocument = {
  sets: [
    {
      name: "theme",
      modes: ["Default"],
      tokens: [
        color("fg.accent", { Default: ref(OPAQUE) }),
        color("link", { Default: ref("{theme.fg.accent}") }),
        color("link.hover", { Default: ref("{theme.link}") }),
        color("bg", { Default: lit("#FFFFFF") }),
        color("surface", { Default: ref("{theme.bg}") }),
      ],
    },
  ],
};

// fg is a library alias in Light only; link aliases fg in both modes.
const LIGHT_DARK: TokenDocument = {
  sets: [
    {
      name: "theme",
      modes: ["Light", "Dark"],
      tokens: [
        color("fg", { Light: ref(OPAQUE), Dark: lit("#FFFFFF") }),
        color("link", { Light: ref("{theme.fg}"), Dark: ref("{theme.fg}") }),
      ],
    },
  ],
};

describe("a token that aliases a skipped token is skipped too (#51 item 5)", () => {
  it("CSS, SCSS and Tailwind v4 skip the whole chain, each with its comment, and keep the valid alias", () => {
    const css = run(CHAIN, "css-vars");
    const cssOut = file(css, "tokens.css");
    expect(cssOut).toContain(`/* --link: skipped — cross-library alias to ${ROOT} */`);
    expect(cssOut).toContain(`/* --link-hover: skipped — cross-library alias to ${ROOT} */`);
    expect(cssOut).not.toContain("var(--fg-accent)");
    expect(cssOut).not.toContain("var(--link)");
    expect(cssOut).toContain("--surface: var(--bg);");
    expect(css.warnings).toEqual(
      expect.arrayContaining([
        `Skipped link in CSS — references cross-library variable ${ROOT}.`,
        `Skipped link.hover in CSS — references cross-library variable ${ROOT}.`,
      ]),
    );

    const tw = run(CHAIN, "tailwind-v4");
    const twOut = file(tw, "tailwind.theme.css");
    expect(twOut).toContain(`/* --color-link: skipped — cross-library alias to ${ROOT} */`);
    expect(twOut).toContain(`/* --color-link-hover: skipped — cross-library alias to ${ROOT} */`);
    expect(twOut).not.toContain("var(--color-fg-accent)");
    expect(twOut).not.toContain("var(--color-link)");
    expect(twOut).toContain("--color-surface: var(--color-bg);");
    expect(tw.warnings).toEqual(
      expect.arrayContaining([
        `Skipped link in Tailwind v4 — references cross-library variable ${ROOT}.`,
        `Skipped link.hover in Tailwind v4 — references cross-library variable ${ROOT}.`,
      ]),
    );

    const scss = run(CHAIN, "scss");
    const scssOut = file(scss, "_tokens.scss");
    expect(scssOut).toContain(`// $link: skipped — cross-library alias to ${ROOT}`);
    expect(scssOut).toContain(`// $link-hover: skipped — cross-library alias to ${ROOT}`);
    expect(scssOut).not.toContain("$link: $fg-accent;");
    expect(scssOut).not.toContain("$link-hover: $link;");
    expect(scssOut).toContain("$surface: $bg;");
    expect(scss.warnings).toEqual(
      expect.arrayContaining([
        `Skipped link in SCSS — cross-library variable ${ROOT}.`,
        `Skipped link.hover in SCSS — cross-library variable ${ROOT}.`,
      ]),
    );
  });

  it("Style Dictionary and Tokens Studio leave no reference to a skipped token, and keep the valid alias", () => {
    const sd = run(CHAIN, "style-dictionary-v3");
    const sdOut = file(sd, "tokens.sd.json");
    expect(sdOut).not.toContain('"{fg.accent}"');
    expect(sdOut).not.toContain('"{link}"');
    expect(JSON.parse(sdOut).surface.value).toBe("{bg}");
    expect(sd.warnings).toEqual(
      expect.arrayContaining([
        "Skipped link in Style Dictionary v3 — cross-library alias unresolved.",
        "Skipped link.hover in Style Dictionary v3 — cross-library alias unresolved.",
      ]),
    );

    const ts = run(CHAIN, "tokens-studio");
    const tsOut = file(ts, "theme.json");
    expect(tsOut).not.toContain('"{fg.accent}"');
    expect(tsOut).not.toContain('"{link}"');
    expect(JSON.parse(tsOut).surface.value).toBe("{bg}");
    expect(ts.warnings).toEqual(
      expect.arrayContaining([
        "Skipped link in Tokens Studio — cross-library alias unresolved.",
        "Skipped link.hover in Tokens Studio — cross-library alias unresolved.",
      ]),
    );
  });

  it("CSS and Tailwind v4 keep a reference whose target the same mode defines, and SCSS skips one whose target's primary mode is skipped", () => {
    const css = file(run(LIGHT_DARK, "css-vars"), "tokens.css");
    expect(block(css, ".dark")).toContain("--link: var(--fg);");
    const light = block(css, ":root");
    expect(light).toContain(`/* --link: skipped — cross-library alias to ${ROOT} */`);
    expect(light).not.toContain("var(--fg)");

    const tw = file(run(LIGHT_DARK, "tailwind-v4"), "tailwind.theme.css");
    expect(block(tw, ".dark")).toContain("--color-link: var(--color-fg);");
    const twLight = block(tw, "@theme inline");
    expect(twLight).toContain(`/* --color-link: skipped — cross-library alias to ${ROOT} */`);
    expect(twLight).not.toContain("var(--color-fg)");

    const scss = file(run(LIGHT_DARK, "scss"), "_tokens.scss");
    expect(scss).not.toContain("$link: $fg;");
    expect(scss).not.toContain('"Dark": $fg');
    expect(undefinedScssVars(scss)).toEqual([]);
  });

  it("SCSS uses each set's primary mode, even when it isn't listed first", () => {
    // brand's primary mode is Light, where fg is a library alias: $fg is never defined.
    const doc: TokenDocument = {
      sets: [
        { name: "brand", modes: ["Dark", "Light"], tokens: [color("fg", { Dark: lit("#000000"), Light: ref(OPAQUE) })] },
        { name: "semantic", modes: ["Dark", "Light"], tokens: [color("text", { Dark: ref("{brand.fg}"), Light: lit("#111111") })] },
      ],
    };
    const scss = file(run(doc, "scss"), "_tokens.scss");
    expect(undefinedScssVars(scss)).toEqual([]);
    expect(scss).toContain("$text: #111111;");
    expect(scss).toContain(`// $fg: skipped — cross-library alias to ${ROOT}`);
  });

  it("a cross-mode loop ends", () => {
    const loop: TokenDocument = {
      sets: [
        { name: "a", modes: ["Light", "Dark"], tokens: [color("x", { Light: ref("{b.y}"), Dark: lit("#000000") })] },
        { name: "b", modes: ["Default"], tokens: [color("y", { Default: ref("{a.x}") })] },
      ],
    };
    // An unrelated library alias, so the rule gets past its early exit and walks the loop.
    const withOpaque: TokenDocument = {
      sets: [...loop.sets, { name: "c", modes: ["Default"], tokens: [color("z", { Default: ref(OPAQUE) })] }],
    };
    for (const fmt of FIVE) {
      const before = run(loop, fmt);
      expect(skipWarnings(before)).toEqual([]);

      const after = run(withOpaque, fmt);
      const skipped = skipWarnings(after);
      expect(skipped.length).toBeGreaterThan(0);
      for (const w of skipped) expect(w).toMatch(/^Skipped z in /);

      // a.x and b.y are written as before: every line of every token file is still there.
      for (const f of before.files) {
        if (f.path.startsWith("$")) continue; // Tokens Studio's $themes (random ids) and $metadata (set list)
        const afterLines = new Set(file(after, f.path).split("\n"));
        const missing = f.content.split("\n").filter((line) => !afterLines.has(line));
        expect({ fmt, path: f.path, missing }).toEqual({ fmt, path: f.path, missing: [] });
      }
    }
  });

  it("a loop through a skipped value ends, and each format skips what it writes from it", () => {
    // x's Dark value is a library alias. y has no Light or Dark value, so y depends on any of
    // x's modes, and is skipped; x's Light value then depends on y's only value, and is skipped
    // too. x is checked first, before y is marked, so that last step comes from the worklist.
    const doc: TokenDocument = {
      sets: [
        { name: "a", modes: ["Light", "Dark"], tokens: [color("x", { Light: ref("{b.y}"), Dark: ref(OPAQUE) })] },
        { name: "b", modes: ["Default"], tokens: [color("y", { Default: ref("{a.x}") })] },
      ],
    };
    const skippedNames = (r: FormatResult) => skipWarnings(r).map((w) => w.split(" ")[1]);
    const expected: Record<Fmt, string[]> = {
      // One block (or file) per mode: x in Light and in Dark, y in Default.
      "css-vars": ["x", "x", "y"],
      "tailwind-v4": ["x", "x", "y"],
      "tokens-studio": ["x", "x", "y"],
      // $x (Light) and $y; x's Dark map entry is left out, without a warning.
      scss: ["x", "y"],
      // Style Dictionary writes x's Light value and y's Default value, and neither leads to
      // x's Dark value, so nothing it writes is skipped.
      "style-dictionary-v3": [],
    };
    for (const fmt of FIVE) expect({ fmt, skipped: skippedNames(run(doc, fmt)) }).toEqual({ fmt, skipped: expected[fmt] });

    const css = file(run(doc, "css-vars"), "tokens.css");
    expect(css).toContain(`/* --x: skipped — cross-library alias to ${ROOT} */`);
    expect(css).toContain(`/* --y: skipped — cross-library alias to ${ROOT} */`);
    expect(css).not.toContain("var(");
    const sd = JSON.parse(file(run(doc, "style-dictionary-v3"), "tokens.sd.json"));
    expect(sd).toEqual({ x: { value: "{y}", type: "color" }, y: { value: "{x}", type: "color" } });
  });

  it("returns the document itself when nothing is rewritten, and counts what it rewrites", () => {
    const rules: SkipRule[] = [
      { kind: "same-mode" },
      { kind: "primary-mode" },
      { kind: "written-mode", writtenMode: (_set, token) => Object.keys(token.values)[0] },
    ];
    const plain: TokenDocument = {
      sets: [{ name: "theme", modes: ["Default"], tokens: [color("bg", { Default: lit("#FFFFFF") }), color("surface", { Default: ref("{theme.bg}") })] }],
    };
    // Only the library alias itself: it's already opaque, so nothing is rewritten.
    const rootOnly: TokenDocument = { sets: [{ ...plain.sets[0], tokens: [...plain.sets[0].tokens, color("fg", { Default: ref(OPAQUE) })] }] };
    for (const rule of rules) {
      expect(skipReferencesToSkipped(plain, rule)).toEqual({ document: plain, skipped: 0 });
      expect(skipReferencesToSkipped(plain, rule).document).toBe(plain);
      expect(skipReferencesToSkipped(rootOnly, rule).document).toBe(rootOnly);

      const { document, skipped } = skipReferencesToSkipped(CHAIN, rule);
      expect(skipped).toBe(2);
      const values = Object.fromEntries(document.sets[0].tokens.map((t) => [t.path.join("."), t.values.Default]));
      expect(values).toEqual({
        "fg.accent": ref(OPAQUE),
        link: ref(OPAQUE),
        "link.hover": ref(OPAQUE),
        bg: lit("#FFFFFF"),
        surface: ref("{theme.bg}"),
      });
      // Tokens the rule doesn't rewrite are the input's own.
      expect(document.sets[0].tokens[3]).toBe(CHAIN.sets[0].tokens[3]);
    }
  });

  it("a library alias without an id is skipped as unknown, and so is the alias that leads to it", () => {
    const doc: TokenDocument = {
      sets: [{ name: "theme", modes: ["Default"], tokens: [color("fg", { Default: ref("{__library:}") }), color("link", { Default: ref("{theme.fg}") })] }],
    };
    const css = file(run(doc, "css-vars"), "tokens.css");
    expect(css).toContain("/* --fg: skipped — cross-library alias to unknown */");
    expect(css).toContain("/* --link: skipped — cross-library alias to unknown */");
    expect(css).not.toContain("var(");
    const tw = file(run(doc, "tailwind-v4"), "tailwind.theme.css");
    expect(tw).toContain("/* --color-link: skipped — cross-library alias to unknown */");
    expect(tw).not.toContain("var(");
    const scss = file(run(doc, "scss"), "_tokens.scss");
    expect(scss).toContain("// $link: skipped — cross-library alias to unknown");
    expect(undefinedScssVars(scss)).toEqual([]);
  });

  it("the input document isn't changed", () => {
    for (const doc of [CHAIN, LIGHT_DARK]) {
      const copy = JSON.parse(JSON.stringify(doc));
      for (const fmt of FIVE) {
        run(doc, fmt);
        run(doc, fmt, { splitByMode: true });
        run(doc, fmt, { splitByCollection: true });
      }
      expect(doc).toEqual(copy);
    }
  });

  describe("what must survive (decision 14: the fuzz test can't catch skipping too much)", () => {
    it("CSS split by mode keeps a secondary mode's alias whose target that mode defines", () => {
      const r = run(LIGHT_DARK, "css-vars", { splitByMode: true });
      expect(file(r, "dark.css")).toContain("--link: var(--fg);");
      const light = file(r, "light.css");
      expect(light).toContain(`/* --link: skipped — cross-library alias to ${ROOT} */`);
      expect(light).not.toContain("var(--fg)");
    });

    it("SCSS not split by mode keeps $link: $fg; when fg is opaque only outside its primary mode", () => {
      // Light is the primary mode though Dark is listed first. $fg holds Light's colour, so
      // $link (Light) keeps referring to it; link's Dark entry would stand for fg's Dark value,
      // which is skipped, so it's left out of the map.
      const doc: TokenDocument = {
        sets: [
          {
            name: "theme",
            modes: ["Dark", "Light"],
            tokens: [
              color("fg", { Dark: ref(OPAQUE), Light: lit("#000000") }),
              color("link", { Dark: ref("{theme.fg}"), Light: ref("{theme.fg}") }),
            ],
          },
        ],
      };
      for (const opts of [{}, { splitByCollection: true }]) {
        const r = run(doc, "scss", opts);
        const scss = r.files[0].content;
        expect(scss).toContain("$fg: #000000;");
        expect(scss).toContain("$link: $fg;");
        expect(scss).not.toContain('"Dark": $fg');
        expect(undefinedScssVars(scss)).toEqual([]);
        expect(skipWarnings(r)).toEqual([]);
      }
    });

    it("SCSS split by mode keeps a secondary mode's alias whose target that mode defines", () => {
      const r = run(LIGHT_DARK, "scss", { splitByMode: true });
      expect(file(r, "_dark.scss")).toContain("$link: $fg;");
      const light = file(r, "_light.scss");
      expect(light).toContain(`// $link: skipped — cross-library alias to ${ROOT}`);
      expect(light).not.toContain("$link: $fg;");
    });

    it("Style Dictionary judges a target by the mode it writes for it, combined and split by collection", () => {
      // Two sets with different mode orders. No mode is named Default, Light or Value, so the
      // combined file writes every token's Dark value (the first of [Dark, Night]); split by
      // collection, brand writes Dark and semantic writes Night.
      const doc: TokenDocument = {
        sets: [
          {
            name: "brand",
            modes: ["Dark", "Night"],
            tokens: [
              color("link", { Dark: ref("{semantic.fg}"), Night: ref("{semantic.fg}") }),
              color("link2", { Dark: ref("{semantic.fg2}"), Night: ref("{semantic.fg2}") }),
            ],
          },
          {
            name: "semantic",
            modes: ["Night", "Dark"],
            tokens: [
              color("fg", { Night: lit("#111111"), Dark: ref(OPAQUE) }),
              color("fg2", { Night: ref(OPAQUE), Dark: lit("#222222") }),
            ],
          },
        ],
      };

      // Combined: fg is written in Dark, where it's opaque, so link is skipped; fg2's Dark is a
      // colour, so link2 is kept although fg2 is opaque in Night.
      const combined = run(doc, "style-dictionary-v3");
      const tree = JSON.parse(file(combined, "tokens.sd.json"));
      expect(tree.fg).toBeUndefined();
      expect(tree.link).toBeUndefined();
      expect(tree.fg2.value).toBe("#222222");
      expect(tree.link2.value).toBe("{fg2}");
      expect(skipWarnings(combined)).toEqual([
        "Skipped link in Style Dictionary v3 — cross-library alias unresolved.",
        "Skipped fg in Style Dictionary v3 — cross-library alias unresolved.",
      ]);

      // Split by collection: semantic writes Night, so fg is "#111111" and link is kept, though
      // fg is opaque in Dark, the mode brand writes link in; fg2 is opaque in Night, so link2 is skipped.
      const split = run(doc, "style-dictionary-v3", { splitByCollection: true });
      const brand = JSON.parse(file(split, "brand.sd.json"));
      const semantic = JSON.parse(file(split, "semantic.sd.json"));
      expect(semantic.fg.value).toBe("#111111");
      expect(semantic.fg2).toBeUndefined();
      expect(brand.link.value).toBe("{fg}");
      expect(brand.link2).toBeUndefined();
      expect(skipWarnings(split)).toEqual([
        "Skipped link2 in Style Dictionary v3 — cross-library alias unresolved.",
        "Skipped fg2 in Style Dictionary v3 — cross-library alias unresolved.",
      ]);

      // A target without a value in the primary mode (Light) is written in its first usable mode:
      // t in Dark (a colour), u in Dark (opaque). So a is kept and b is skipped.
      const fallback: TokenDocument = {
        sets: [
          {
            name: "theme",
            modes: ["Light", "Dark", "Night"],
            tokens: [
              color("t", { Dark: lit("#222222"), Night: ref(OPAQUE) }),
              color("u", { Dark: ref(OPAQUE), Night: lit("#333333") }),
              color("a", { Light: ref("{theme.t}"), Dark: ref("{theme.t}"), Night: ref("{theme.t}") }),
              color("b", { Light: ref("{theme.u}"), Dark: ref("{theme.u}"), Night: ref("{theme.u}") }),
            ],
          },
        ],
      };
      const fb = JSON.parse(file(run(fallback, "style-dictionary-v3"), "tokens.sd.json"));
      expect(fb.t.value).toBe("#222222");
      expect(fb.a.value).toBe("{t}");
      expect(fb.u).toBeUndefined();
      expect(fb.b).toBeUndefined();
    });

    it("Style Dictionary split by mode keeps each mode file's aliases whose target that mode defines", () => {
      const r = run(LIGHT_DARK, "style-dictionary-v3", { splitByMode: true });
      const dark = JSON.parse(file(r, "dark.sd.json"));
      expect(dark.fg.value).toBe("#FFFFFF");
      expect(dark.link.value).toBe("{fg}");
      expect(JSON.parse(file(r, "light.sd.json"))).toEqual({});
      expect(skipWarnings(r)).toEqual([
        "Skipped fg in Style Dictionary v3 — cross-library alias unresolved.",
        "Skipped link in Style Dictionary v3 — cross-library alias unresolved.",
      ]);
    });

    it("Tokens Studio's mode files each keep the aliases their own mode can resolve", () => {
      const r = run(LIGHT_DARK, "tokens-studio");
      expect(JSON.parse(file(r, "theme/dark.json")).link.value).toBe("{fg}");
      expect(JSON.parse(file(r, "theme/light.json")).link).toBeUndefined();
      expect(skipWarnings(r)).toEqual([
        "Skipped fg in Tokens Studio — cross-library alias unresolved.",
        "Skipped link in Tokens Studio — cross-library alias unresolved.",
      ]);
    });
  });
});
