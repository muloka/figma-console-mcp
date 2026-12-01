/**
 * The MCP App UIs theme themselves from the host context. ext-apps' helpers
 * each take ONE part of it (theme, style variables, font CSS), and
 * onhostcontextchanged delivers only the fields that changed. Passing the whole
 * context object to each helper (what both UIs did) hands them the wrong type.
 *
 * The helpers are mocked because they write to `document`; what is under test
 * is which part of the context each one receives.
 */
jest.mock("@modelcontextprotocol/ext-apps", () => ({
	applyDocumentTheme: jest.fn(),
	applyHostStyleVariables: jest.fn(),
	applyHostFonts: jest.fn(),
}));

import {
	applyDocumentTheme,
	applyHostFonts,
	applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { applyHostContext } from "../src/apps/shared/ui/host";

const theme = applyDocumentTheme as jest.Mock;
const variables = applyHostStyleVariables as jest.Mock;
const fonts = applyHostFonts as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("applyHostContext", () => {
	it("hands each helper its own part of a full host context", () => {
		const styleVariables = { "--color-background-primary": "#fff" };
		applyHostContext({
			theme: "dark",
			styles: { variables: styleVariables, css: { fonts: "@font-face{}" } },
		} as any);
		expect(theme).toHaveBeenCalledWith("dark");
		expect(variables).toHaveBeenCalledWith(styleVariables);
		expect(fonts).toHaveBeenCalledWith("@font-face{}");
	});

	it("applies only the fields a partial context change carries", () => {
		applyHostContext({ theme: "light" } as any);
		expect(theme).toHaveBeenCalledWith("light");
		expect(variables).not.toHaveBeenCalled();
		expect(fonts).not.toHaveBeenCalled();
	});

	it("does nothing without a context", () => {
		applyHostContext(undefined);
		expect(theme).not.toHaveBeenCalled();
		expect(variables).not.toHaveBeenCalled();
		expect(fonts).not.toHaveBeenCalled();
	});
});
