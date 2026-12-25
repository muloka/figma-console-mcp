/**
 * Run all of figma-desktop-bridge/ui.html's script, once, against a small fake
 * page: start-up, the port scan, the sockets, the method table, Activity and
 * the message switch. `loadJoined` runs it with all of code.js behind it, so a
 * command goes from a server's socket through both plugin files and back.
 *
 * Messages cross between the two as a browser delivers them: copied, and one
 * per turn of the event loop.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWholePlugin, type WholePlugin } from "./whole-plugin";

const uiHtml = readFileSync(join(__dirname, "..", "..", "figma-desktop-bridge", "ui.html"), "utf8");

function windowScript(): string {
	const scripts = [...uiHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
	if (scripts.length !== 1) throw new Error(`ui.html has ${scripts.length} inline scripts, not one`);
	return scripts[0][1];
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);
const encodeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const encodeAttribute = (s: string) => encodeText(s).replace(/"/g, "&quot;");

/** An element with what ui.html's script uses. Setting `innerHTML` parses it, so what shows as text and what becomes a tag can be told apart. */
export class FakeElement {
	attributes = new Map<string, string>();
	childNodes: Array<FakeElement | string> = [];
	dataset: Record<string, string> = {};
	style: Record<string, string> = {};
	hidden = false;
	value = "";
	scrollTop = 0;
	scrollHeight = 0;
	offsetWidth = 0;
	clientWidth = 0;
	offsetHeight = 0;

	constructor(
		readonly tagName: string,
		private readonly page?: { selected?: FakeElement; activeElement?: FakeElement | null },
	) {}

	get children(): FakeElement[] {
		return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
	}
	get lastElementChild(): FakeElement | null {
		return this.children.at(-1) ?? null;
	}
	get className(): string {
		return this.attributes.get("class") ?? "";
	}
	set className(value: string) {
		this.attributes.set("class", value);
	}
	get title(): string {
		return this.attributes.get("title") ?? "";
	}
	set title(value: string) {
		this.attributes.set("title", value);
	}
	get classList() {
		const names = () => this.className.split(/\s+/).filter(Boolean);
		return {
			contains: (name: string) => names().includes(name),
			toggle: (name: string, on?: boolean) => {
				const want = on ?? !names().includes(name);
				this.className = [...names().filter((n) => n !== name), ...(want ? [name] : [])].join(" ");
			},
		};
	}
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	setAttribute(name: string, value: string): void {
		this.attributes.set(name, String(value));
	}
	get textContent(): string {
		return this.childNodes.map((n) => (typeof n === "string" ? n : n.textContent)).join("");
	}
	set textContent(value: string) {
		this.childNodes = value === "" ? [] : [String(value)];
	}
	get outerHTML(): string {
		const attributes = [...this.attributes].map(([k, v]) => ` ${k}="${encodeAttribute(v)}"`).join("");
		return `<${this.tagName}${attributes}>${this.innerHTML}</${this.tagName}>`;
	}
	get innerHTML(): string {
		return this.childNodes.map((n) => (typeof n === "string" ? encodeText(n) : n.outerHTML)).join("");
	}
	set innerHTML(html: string) {
		const root = new FakeElement("root");
		const open = [root];
		const token = /<\/(\w+)>|<(\w+)((?:\s+[\w-]+="[^"]*")*)\s*(\/?)>|([^<]+)/gy;
		let at = 0;
		for (let m = token.exec(html); m; m = token.exec(html)) {
			at = token.lastIndex;
			const [, closes, tag, attributes, closed, text] = m;
			if (text !== undefined) open[0].childNodes.push(decode(text));
			else if (closes !== undefined) {
				if (open[0].tagName !== closes) throw new Error(`</${closes}> closes <${open[0].tagName}> in: ${html}`);
				open.shift();
			} else {
				const element = new FakeElement(tag);
				for (const [, name, value] of attributes.matchAll(/([\w-]+)="([^"]*)"/g)) element.attributes.set(name, decode(value));
				open[0].childNodes.push(element);
				if (!closed) open.unshift(element);
			}
		}
		if (at !== html.length || open.length !== 1) throw new Error(`the fake page can't read this HTML: ${html}`);
		this.childNodes = root.childNodes;
	}
	/** Every element inside, at any depth. */
	all(): FakeElement[] {
		return this.children.flatMap((c) => [c, ...c.all()]);
	}
	/** Only `.name` is supported. */
	querySelector(selector: string): FakeElement | null {
		if (!/^\.[\w-]+$/.test(selector)) throw new Error(`the fake page can't look up ${selector}`);
		return this.all().find((e) => e.classList.contains(selector.slice(1))) ?? null;
	}
	appendChild(child: FakeElement): FakeElement {
		this.childNodes.push(child);
		return child;
	}
	removeChild(child: FakeElement): FakeElement {
		this.childNodes.splice(this.childNodes.indexOf(child), 1);
		return child;
	}
	contains(other: FakeElement): boolean {
		return other === this || this.all().includes(other);
	}
	getBoundingClientRect() {
		return { height: 68 };
	}
	matches(): boolean {
		return false;
	}
	focus(): void {
		if (this.page) this.page.activeElement = this;
	}
	select(): void {
		if (this.page) this.page.selected = this;
	}
}

/** A server's end of one connection. */
export class FakeSocket {
	readyState = 0;
	/** What the window sent, parsed. */
	sent: any[] = [];
	onopen?: () => void;
	onmessage?: (event: { data: string }) => void;
	onerror?: () => void;
	onclose?: (event: { code: number; reason: string }) => void;
	/** Called with each message the window sends. */
	heard?: (message: any) => void;

	constructor(readonly port: number) {}

	send(text: string): void {
		const message = JSON.parse(text);
		this.sent.push(message);
		this.heard?.(message);
	}
	close(code = 1005, reason = ""): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		setImmediate(() => this.onclose?.({ code, reason }));
	}
}

/** The method table's names, read from the source: the table is local to its function. */
export function windowMethods(): string[] {
	const table = /\/\/ method-table:begin\n([\s\S]*?)\/\/ method-table:end/.exec(uiHtml);
	if (!table) throw new Error("ui.html has no method-table section");
	return [...table[1].matchAll(/^ {8}'([A-Z_]+)': function\(/gm)].map((m) => m[1]);
}

export interface WholeWindow {
	/** ui.html's window */
	window: any;
	/** Messages posted to code.js, in order. */
	toPlugin: any[];
	/** Delivers one message from code.js. */
	fromPlugin(message: any): void;
	/** The open socket to that server; `sent` is parsed JSON. */
	socket(port: number): FakeSocket;
	/** Sends a server's command. Resolves with what the window answers: { result } or { error }. */
	command(port: number, method: string, params: Record<string, unknown>, app?: string): Promise<any>;
	/** Activity's rows. */
	rows(): FakeElement[];
	/** Presses Copy, returns the text. */
	copied(): string;
	/** `windowMethods()`. */
	methods(): string[];
	/** Drops that socket and waits for the next. The window dials again after 1 s on its clock. */
	reconnect(port: number): Promise<void>;
}

export interface WholeWindowOptions {
	ports: number[];
	/** Answers a message posted to code.js. What it returns, if anything, is delivered as a message of its own. */
	plugin?: (message: any) => unknown;
	/** The window's clock. The default is the real one, unref'd. */
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimeout?: (id: unknown) => void;
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Waits, a turn at a time, for at most 5 s. */
export async function until(what: string, done: () => boolean): Promise<void> {
	const end = Date.now() + 5000;
	while (!done()) {
		if (Date.now() > end) throw new Error(`waited 5 s for ${what}`);
		await turn();
	}
}

/** A live timer keeps a Jest worker from exiting. */
const unref = <A extends unknown[]>(start: (fn: () => void, ...rest: A) => NodeJS.Timeout) => (fn: () => void, ...rest: A) => {
	const timer = start(fn, ...rest);
	timer.unref();
	return timer;
};

/** Runs ui.html's script and waits until it's connected to every port in `ports`. */
export async function loadWholeWindow(options: WholeWindowOptions): Promise<WholeWindow> {
	const page: { selected?: FakeElement; activeElement?: FakeElement | null } = { activeElement: null };
	const element = (tag: string) => new FakeElement(tag, page);
	const byId = new Map<string, FakeElement>();
	const wrap = element("div");
	const body = element("body");
	const document = {
		body,
		documentElement: element("html"),
		get activeElement() {
			return page.activeElement;
		},
		createElement: element,
		getElementById: (id: string) => {
			const found = byId.get(id) ?? element("div");
			byId.set(id, found);
			return found;
		},
		querySelector: (selector: string) => (selector === ".wrap" ? wrap : null),
		execCommand: () => page.selected !== undefined,
	};

	const sockets: FakeSocket[] = [];
	const served = (port: number) => options.ports.includes(port);
	class PageSocket extends FakeSocket {
		constructor(url: string) {
			super(Number(new URL(url).port));
			sockets.push(this);
			setImmediate(() => {
				if (this.readyState !== 0) return;
				if (served(this.port)) {
					this.readyState = 1;
					this.onopen?.();
				} else {
					this.readyState = 3;
					this.onerror?.();
					this.onclose?.({ code: 1006, reason: "" });
				}
			});
		}
	}
	const open = (port: number) => sockets.find((s) => s.port === port && s.readyState === 1);
	const socket = (port: number): FakeSocket => {
		const found = open(port);
		if (!found) throw new Error(`the window has no open socket to port ${port}`);
		return found;
	};

	const getComputedStyle = () => ({ paddingTop: "0", paddingBottom: "0" });
	const window: any = { addEventListener: () => {}, getComputedStyle };
	const toPlugin: any[] = [];
	const fromPlugin = (message: any) => {
		const copy = structuredClone(message);
		setImmediate(() => window.onmessage({ data: { pluginMessage: copy } }));
	};
	const parent = {
		postMessage: ({ pluginMessage }: any) => {
			const copy = structuredClone(pluginMessage);
			toPlugin.push(copy);
			setImmediate(() => {
				const answer = options.plugin?.(copy);
				if (answer !== undefined) fromPlugin(answer);
			});
		},
	};
	const fetch = async (url: string) => {
		const { port, pathname } = new URL(url);
		if (pathname !== "/health" || !served(Number(port))) throw new TypeError("Failed to fetch");
		return { ok: true, json: async () => ({ status: "ok", version: "0.0.0", clients: 0 }) };
	};
	const globals: Record<string, unknown> = {
		window,
		document,
		parent,
		WebSocket: PageSocket,
		fetch,
		console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
		setTimeout: options.setTimeout ?? unref(setTimeout),
		clearTimeout: options.clearTimeout ?? clearTimeout,
		setInterval: unref(setInterval),
		clearInterval,
		requestAnimationFrame: (fn: () => void) => setImmediate(fn),
		getComputedStyle,
		atob,
		navigator: {},
	};
	const inner = new Function(...Object.keys(globals), `${windowScript()}\nreturn { copyLogToClipboard };`)(
		...Object.values(globals),
	);
	await until("the window to connect", () => options.ports.every((port) => open(port)));

	let commands = 0;
	return {
		window,
		toPlugin,
		fromPlugin,
		socket,
		command: (port, method, params, app) => {
			const id = `cmd-${++commands}`;
			const to = socket(port);
			return new Promise((resolve) => {
				const before = to.heard;
				to.heard = (message) => {
					before?.(message);
					if (message.id !== id) return;
					const { id: _id, ...answer } = message;
					resolve(answer);
				};
				to.onmessage?.({ data: JSON.stringify({ id, method, params, app }) });
			});
		},
		rows: () => document.getElementById("log-entries").children,
		copied: () => {
			page.selected = undefined;
			inner.copyLogToClipboard();
			const text = (page.selected as FakeElement | undefined)?.value;
			if (text === undefined) throw new Error("Copy selected nothing");
			return text;
		},
		methods: windowMethods,
		reconnect: async (port) => {
			const old = socket(port);
			old.close(1006);
			await until(`a new socket to port ${port}`, () => open(port) !== undefined);
		},
	};
}

/**
 * Both plugin files, joined: the window posts to code.js, and code.js's
 * messages reach the window, all but its console capture. The clock given here
 * is the window's; code.js keeps the real one. `plugin.events` and
 * `plugin.posted` start empty. The window asks for the file's info once, half
 * a second after it opens, so look for the messages you mean, not for a whole
 * list of them.
 */
export async function loadJoined(
	options: Omit<WholeWindowOptions, "plugin"> & { figma?: Record<string, unknown> },
): Promise<{ window: WholeWindow; plugin: WholePlugin }> {
	const early: any[] = [];
	let deliver = (message: any): void => {
		early.push(message);
	};
	const plugin = await loadWholePlugin({ figma: options.figma, onPost: (message) => deliver(message) });
	const window = await loadWholeWindow({
		ports: options.ports,
		setTimeout: options.setTimeout,
		clearTimeout: options.clearTimeout,
		plugin: (message) => {
			void plugin.send(message);
		},
	});
	deliver = window.fromPlugin;
	early.forEach(window.fromPlugin);
	await until("each server to get the file's identity", () =>
		options.ports.every((port) => window.socket(port).sent.some((m) => m.type === "FILE_INFO")),
	);
	plugin.events.length = 0;
	plugin.posted.length = 0;
	return { window, plugin };
}
