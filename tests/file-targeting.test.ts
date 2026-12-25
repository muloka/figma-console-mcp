import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

type Sent = { method: string; to: string | null; refused: boolean };
type Rest = { method: string; fileKey: string };
type CaseResult = { sent: Sent[]; isError: boolean; text: string; rest: Rest[]; scripts: unknown[] };

/** The distinct commands a case sent, sorted. */
const methods = (c: CaseResult) => [...new Set(c.sent.map((s) => s.method))].sort();
/** The distinct files a case's commands went to (null: untargeted). */
const to = (c: CaseResult) => [...new Set(c.sent.map((s) => s.to))];

// What each fileUrl case must send, and where. Only reconstruction sends
// nothing, so any other case that sends nothing fails.
const FILE_URL_CASES: Array<{ name: string; methods: string[]; to: Array<string | null> }> = [
	{ name: "component:D", methods: ["GET_COMPONENT"], to: ["D"] },
	// No fileUrl: bound to the active file's key, not sent untargeted.
	{ name: "component:active", methods: ["GET_COMPONENT"], to: ["A"] },
	{ name: "for-development:D", methods: ["GET_ANNOTATIONS", "GET_COMPONENT"], to: ["D"] },
	{ name: "component-doc:D", methods: ["GET_COMPONENT", "REFRESH_VARIABLES"], to: ["D"] },
	{ name: "component:branch", methods: ["GET_COMPONENT"], to: ["BR"] },
	{ name: "component:branch-query", methods: ["GET_COMPONENT"], to: ["BR"] },
	{ name: "component:reconstruction", methods: [], to: [] },
];

const FOURTEEN = [
	"figma_create_slot",
	"figma_add_slot_property",
	"figma_append_to_slot",
	"figma_reset_slot",
	"figma_get_slots",
	"figma_set_instance_properties",
	"figma_set_annotations",
	"figma_get_annotations",
	"figma_get_annotation_categories",
	"figma_analyze_component_set",
	"figma_get_component_for_development_deep",
	"figma_get_library_variables",
	"figma_import_library_variable",
	"figma_get_text_styles",
];

// The design-system manifest tools: one manifest build per file (#68).
const MANIFEST_TOOLS = [
	"figma_get_design_system_summary",
	"figma_search_components",
	"figma_get_component_details",
	"figma_get_token_values",
];
/** A manifest build: one variable read and one component scan. */
const MANIFEST_BUILD = ["GET_LOCAL_COMPONENTS", "REFRESH_VARIABLES"];
const LIBRARY_URL_ERROR = "Could not extract file key from URL";

describe("file targeting through local.ts", () => {
	let result: Record<string, Record<string, CaseResult>>;

	beforeAll(() => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/file-targeting.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		result = JSON.parse(out);
	});

	for (const transport of ["stdio", "http"] as const) {
		it(`${transport}: each of the 14 tools sends every command to the fileKey file while another is active`, () => {
			for (const tool of FOURTEEN) {
				const r = result[transport][`${tool}:D`];
				expect({ tool, isError: r.isError }).toEqual({ tool, isError: false });
				expect({ tool, sent: r.sent.length > 0 }).toEqual({ tool, sent: true });
				expect({ tool, to: r.sent.map((s) => s.to) }).toEqual({ tool, to: r.sent.map(() => "D") });
			}
		});
		it(`${transport}: without fileKey each sends to the active file, by its key (#112)`, () => {
			for (const tool of FOURTEEN) {
				const r = result[transport][`${tool}:active`];
				expect({ tool, isError: r.isError }).toEqual({ tool, isError: false });
				expect({ tool, sent: r.sent.length > 0 }).toEqual({ tool, sent: true });
				expect({ tool, to: r.sent.map((s) => s.to) }).toEqual({ tool, to: r.sent.map(() => "A") });
			}
		});
		it(`${transport}: a fileKey that isn't connected is refused, and nothing goes to another file`, () => {
			for (const tool of FOURTEEN) {
				const r = result[transport][`${tool}:Z`];
				expect({ tool, isError: r.isError }).toEqual({ tool, isError: true });
				expect(r.text).toContain("File Z is not connected");
				expect({ tool, sent: r.sent.length > 0 }).toEqual({ tool, sent: true });
				expect({ tool, sent: r.sent }).toEqual({ tool, sent: r.sent.map((s) => ({ ...s, to: "Z", refused: true })) });
			}
		});
	}

	// figma_update_variable without fileKey sends UPDATE_VARIABLE, then
	// SET_VARIABLE_DESCRIPTION; the active file changes between them (#112).
	const BOTH_TO_A: Sent[] = [
		{ method: "UPDATE_VARIABLE", to: "A", refused: false },
		{ method: "SET_VARIABLE_DESCRIPTION", to: "A", refused: false },
	];
	for (const transport of ["stdio", "http"] as const) {
		describe(`${transport}: a call without fileKey sends every command to the file active when it started (#112)`, () => {
			for (const name of ["two-commands:switch-design", "two-commands:switch-dev"]) {
				it(`${name}: a switch between its commands doesn't move the second`, () => {
					const r = result[transport][name];
					expect(r.isError).toBe(false);
					expect(r.sent).toEqual(BOTH_TO_A);
				});
			}
			it("two-commands:closed: when its file closes, the second command is refused and nothing goes to the new active file (Review Focus 6)", () => {
				const r = result[transport]["two-commands:closed"];
				expect(r.isError).toBe(true);
				expect(r.text).toContain("File A is not connected");
				expect(r.text).toContain("so nothing was sent");
				expect(r.sent).toEqual([BOTH_TO_A[0], { ...BOTH_TO_A[1], refused: true }]);
			});
			it("two-commands:held-pin: with no active file nothing is bound, and the held pin refuses the call", () => {
				const r = result[transport]["two-commands:held-pin"];
				expect(r.isError).toBe(true);
				expect(r.text).toContain("The pinned file Z isn't connected");
				expect(r.sent).toEqual([{ method: "UPDATE_VARIABLE", to: null, refused: true }]);
			});
			it("two-commands:pin-during: a pin taken during the call doesn't stop it", () => {
				const r = result[transport]["two-commands:pin-during"];
				expect(r.isError).toBe(false);
				expect(r.sent).toEqual(BOTH_TO_A);
			});
			it("reconnect:switch: figma_reconnect's reload goes where its probe went, not to the new active file", () => {
				const r = result[transport]["reconnect:switch"];
				expect(r.isError).toBe(true);
				expect(r.sent).toEqual([
					{ method: "EXECUTE_CODE", to: "A", refused: false },
					{ method: "RELOAD_UI", to: "A", refused: false },
				]);
			});
			it("reconnect:closed: when its file closes during the probe, the reload is refused and the reply says so, not 'not responding'", () => {
				const r = result[transport]["reconnect:closed"];
				expect(r.isError).toBe(true);
				expect(r.text).toContain("File A is not connected");
				expect(r.text).toContain("so nothing was sent");
				expect(r.text).not.toContain("not responding");
				expect(r.sent).toEqual([
					{ method: "EXECUTE_CODE", to: "A", refused: false },
					{ method: "RELOAD_UI", to: "A", refused: true },
				]);
			});
		});
	}

	for (const transport of ["stdio", "http"] as const) {
		describe(`${transport}: the manifest tools`, () => {
			it("with fileKey, build the named file's manifest while another is active", () => {
				for (const tool of MANIFEST_TOOLS) {
					const r = result[transport][`${tool}:D`];
					expect({ tool, isError: r.isError, methods: methods(r) }).toEqual({ tool, isError: false, methods: MANIFEST_BUILD });
					expect({ tool, to: r.sent.map((s) => s.to) }).toEqual({ tool, to: r.sent.map(() => "D") });
				}
				// The summary's reply names the file it describes.
				expect(JSON.parse(result[transport]["figma_get_design_system_summary:D"].text).fileKey).toBe("D");
			});
			it("without fileKey, build the active file's manifest, pinned to its key", () => {
				for (const tool of MANIFEST_TOOLS) {
					const r = result[transport][`${tool}:active`];
					expect({ tool, isError: r.isError, methods: methods(r) }).toEqual({ tool, isError: false, methods: MANIFEST_BUILD });
					expect({ tool, to: r.sent.map((s) => s.to) }).toEqual({ tool, to: r.sent.map(() => "A") });
				}
			});
			it("a fileKey that isn't connected is refused and nothing is sent", () => {
				for (const tool of MANIFEST_TOOLS) {
					const r = result[transport][`${tool}:Z`];
					expect({ tool, isError: r.isError }).toEqual({ tool, isError: true });
					expect(r.text).toContain("File Z is not connected");
					expect({ tool, sent: r.sent }).toEqual({ tool, sent: [] });
				}
			});
			it("an empty fileKey builds the active file's manifest", () => {
				const r = result[transport]["summary:empty-key"];
				expect(r.isError).toBe(false);
				expect(methods(r)).toEqual(MANIFEST_BUILD);
				expect(to(r)).toEqual(["A"]);
			});
			it("a manifest cached for a file that has since closed isn't served", () => {
				const r = result[transport]["summary:D-closed"];
				expect(r.isError).toBe(true);
				expect(r.text).toContain("File D is not connected");
				expect(r.sent).toEqual([]);
			});
			it("a manifest cached for D isn't served to the active file, and D's forced refresh keeps A's (Review Focus 3)", () => {
				const active = result[transport]["summary:D-then-active"];
				expect(active.isError).toBe(false);
				expect(methods(active)).toEqual(MANIFEST_BUILD);
				expect(to(active)).toEqual(["A"]);
				expect(JSON.parse(active.text).fileKey).toBe("A");
				const refresh = result[transport]["summary:D-force-refresh"];
				expect(refresh.isError).toBe(false);
				expect(methods(refresh)).toEqual(MANIFEST_BUILD);
				expect(to(refresh)).toEqual(["D"]);
				// A's entry survived D's refresh: answered from the cache, nothing sent.
				const again = result[transport]["summary:active-after-D-refresh"];
				expect(again.isError).toBe(false);
				expect(again.sent).toEqual([]);
				expect(JSON.parse(again.text).fileKey).toBe("A");
			});
			it("with no WebSocket server, a fileKey is refused as figma_get_selection refuses it", () => {
				const r = result[transport]["summary:no-server"];
				expect(r.isError).toBe(true);
				expect(r.text).toContain("WebSocket not connected. Open the ");
				expect(r.sent).toEqual([]);
			});
			for (const name of ["search:library-key", "search:library-url"]) {
				it(`${name}: the library is read over REST, and fileKey isn't used`, () => {
					const r = result[transport][name];
					expect(r.isError).toBe(false);
					expect(JSON.parse(r.text).source).toBe("library");
					expect(r.sent).toEqual([]);
					expect(r.rest.length).toBeGreaterThan(0);
					expect(r.rest).toEqual(r.rest.map((c) => ({ ...c, fileKey: "LIB" })));
				});
			}
			for (const name of ["search:library-bad-branch", "search:library-not-figma"]) {
				it(`${name}: a libraryFileUrl that doesn't name a file is refused, and nothing is read`, () => {
					const r = result[transport][name];
					expect(r.isError).toBe(true);
					expect(r.text).toContain(LIBRARY_URL_ERROR);
					expect(r.sent).toEqual([]);
					expect(r.rest).toEqual([]);
				});
			}
		});
	}

	for (const transport of ["stdio", "http"] as const) {
		// The plugin gives a script marked readOnly no undo step (#90), so only one that can't write may carry the mark.
		describe(`${transport}: the scripts the server sends`, () => {
			it.each([
				["status:unidentified", "the status check"],
				["reconnect:switch", "the reconnect check"],
				["selection:D:verbose", "the selection's details"],
				["figma_get_library_variables:D", "the library listing"],
			])("%s: %s is marked readOnly", (name) => {
				expect(result[transport][name].scripts).toEqual([true]);
			});
			it.each(["figma_import_library_variable:D", "figma_add_slot_property:D", "execute"])("%s isn't", (name) => {
				expect(result[transport][name].scripts).toEqual([null]);
			});
		});
	}

	for (const transport of ["stdio", "http"] as const) {
		describe(`${transport}: figma_get_selection`, () => {
			it("reads the named file's selection and sends nothing", () => {
				const r = result[transport]["selection:D"];
				const body = JSON.parse(r.text);
				expect(r.isError).toBe(false);
				expect(body.selection[0].id).toBe("2:2");
				expect(body.page).toBe("Page D");
				expect(r.sent).toEqual([]);
			});
			it("verbose sends only to the named file", () => {
				const r = result[transport]["selection:D:verbose"];
				expect(r.sent.length).toBeGreaterThan(0);
				expect(r.sent.map((s) => s.to)).toEqual(r.sent.map(() => "D"));
			});
			it("verbose without a key sends only to the file active when the call started", () => {
				const r = result[transport]["selection:active:verbose"];
				expect(r.sent.length).toBeGreaterThan(0);
				expect(r.sent.map((s) => s.to)).toEqual(r.sent.map(() => "A"));
			});
			it("an empty fileKey reads the active file", () => {
				const r = result[transport]["selection:empty-key"];
				expect(r.isError).toBe(false);
				expect(JSON.parse(r.text).selection[0].id).toBe("1:1");
			});
			it("a fileKey that isn't connected is refused and nothing is sent", () => {
				const r = result[transport]["selection:Z"];
				expect(r.isError).toBe(true);
				expect(r.text).toContain("File Z is not connected");
				expect(r.sent).toEqual([]);
			});
			it("a connected file with nothing selected answers with count 0 and no error", () => {
				const r = result[transport]["selection:E"];
				expect(r.isError).toBe(false);
				expect(JSON.parse(r.text).count).toBe(0);
				expect(r.text).toContain("Nothing is selected");
			});
		});
	}

	for (const transport of ["stdio", "http"] as const) {
		describe(`${transport}: the fileUrl tools`, () => {
			it("send their plugin calls only to the URL's file, or to the active file's key without one", () => {
				for (const want of FILE_URL_CASES) {
					const r = result[transport][want.name];
					expect({ name: want.name, isError: r.isError, methods: methods(r), to: to(r) }).toEqual({
						name: want.name,
						isError: false,
						methods: want.methods,
						to: want.to,
					});
				}
			});
			for (const name of ["component:branch", "component:branch-query"]) {
				it(`${name}: a branch that isn't connected is refused, and REST reads the branch`, () => {
					const r = result[transport][name];
					expect(r.sent.length).toBeGreaterThan(0);
					expect(r.sent).toEqual(r.sent.map((s) => ({ ...s, to: "BR", refused: true })));
					expect(r.isError).toBe(false);
					expect(JSON.parse(r.text).source).toBe("rest_api");
					expect(r.rest.length).toBeGreaterThan(0);
					expect(r.rest).toEqual(r.rest.map((c) => ({ ...c, fileKey: "BR" })));
				});
			}
			it("reconstruction asks the plugin nothing and reads the URL's file over REST", () => {
				const r = result[transport]["component:reconstruction"];
				expect(r.rest).toContainEqual({ method: "getComponentData", fileKey: "D" });
				expect(r.rest).toEqual(r.rest.map((c) => ({ ...c, fileKey: "D" })));
			});
		});
	}

	// The version tools send no plugin command, so these cases check the reply
	// and the REST calls.
	for (const transport of ["stdio", "http"] as const) {
		describe(`${transport}: figma_diff_versions and the active file's selection`, () => {
			it("with another file's fileUrl, reads that file and doesn't use the selection", () => {
				const r = result[transport]["diff:D"];
				expect(r.isError).toBe(false);
				expect(r.sent).toEqual([]);
				expect(JSON.parse(r.text).summary.used_selection).toBe(false);
				expect(r.rest.length).toBeGreaterThan(0);
				expect(r.rest).toEqual(r.rest.map((c) => ({ ...c, fileKey: "D" })));
			});
			it("without a fileUrl, reads the active file and uses its selection", () => {
				const r = result[transport]["diff:active"];
				expect(r.isError).toBe(false);
				expect(r.sent).toEqual([]);
				expect(JSON.parse(r.text).summary.used_selection).toBe(true);
				expect(r.rest.length).toBeGreaterThan(0);
				expect(r.rest).toEqual(r.rest.map((c) => ({ ...c, fileKey: "A" })));
			});
		});
	}
});
