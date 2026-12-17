import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

type Sent = { method: string; to: string | null; refused: boolean };
type CaseResult = { sent: Sent[]; isError: boolean; text: string };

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
		it(`${transport}: without fileKey each sends to the active file, as before`, () => {
			for (const tool of FOURTEEN) {
				const r = result[transport][`${tool}:active`];
				expect({ tool, isError: r.isError }).toEqual({ tool, isError: false });
				expect({ tool, sent: r.sent.length > 0 }).toEqual({ tool, sent: true });
				expect({ tool, to: r.sent.map((s) => s.to) }).toEqual({ tool, to: r.sent.map(() => null) });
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
});
