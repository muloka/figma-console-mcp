/**
 * A small fake of the Figma Plugin API's node tree, for running a generated
 * bridge script the way the plugin does and asserting on the tree it leaves:
 *
 *   new Function("figma", "return (async () => {\n" + script + "\n})();")(fake.figma)
 *
 * It models only what the arrange script and its tests touch:
 * - nodes are plain objects, so a test can assign or redefine any property;
 * - `children[0]` is the bottom layer; `appendChild` / `insertChild` reparent;
 * - `absoluteTransform` sums `x` / `y` up to the page;
 * - a page's `selection` takes only that page's own descendants;
 * - `appendChild` / `insertChild` on a page throw until `loadAsync()` has
 *   loaded it, as the plugin runs with documentAccess "dynamic-page";
 * - a set's `defaultVariant` is its top-left variant: of those level with the
 *   topmost one, the leftmost (how Figma measures level is assumed);
 * - `figma.createFrame()` / `createText()` append to `figma.currentPage`.
 *
 * Auto-layout, fonts and rendering are not modelled.
 */

export interface FakeNode {
	id: string;
	type: string;
	name: string;
	parent: FakeNode | null;
	children: FakeNode[];
	x: number;
	y: number;
	width: number;
	height: number;
	removed: boolean;
	readonly absoluteTransform: number[][];
	appendChild(child: FakeNode): void;
	insertChild(index: number, child: FakeNode): void;
	remove(): void;
	resize(width: number, height: number): void;
	findAll(predicate: (node: FakeNode) => boolean): FakeNode[];
	[property: string]: any;
}

export interface FakePage extends FakeNode {
	loaded: boolean;
	selection: FakeNode[];
	loadAsync(): Promise<void>;
}

export interface FakeFigma {
	figma: {
		currentPage: FakePage;
		getNodeByIdAsync(id: string): Promise<FakeNode | null>;
		createFrame(): FakeNode;
		createText(): FakeNode;
		loadFontAsync: jest.Mock;
		viewport: { scrollAndZoomIntoView: jest.Mock };
	};
	/** Adds a page. `createFakeFigma` makes the first one, the current page. */
	addPage(name: string, options?: { loaded?: boolean }): FakePage;
	/** Builds a node under `parent` for a test's starting tree, skipping the load check. */
	add(parent: FakeNode, type: string, props?: Partial<FakeNode>): FakeNode;
}

export function isDescendant(node: FakeNode, ancestor: FakeNode): boolean {
	for (let n = node.parent; n; n = n.parent) {
		if (n === ancestor) return true;
	}
	return false;
}

function detach(node: FakeNode): void {
	if (node.parent) {
		const siblings = node.parent.children;
		siblings.splice(siblings.indexOf(node), 1);
	}
	node.parent = null;
}

export function createFakeFigma(): FakeFigma {
	let lastId = 0;
	const pages: FakePage[] = [];

	function makeNode(type: string, props: Partial<FakeNode> = {}): FakeNode {
		const node: FakeNode = {
			id: `1:${++lastId}`,
			type,
			name: type,
			parent: null,
			children: [],
			x: 0,
			y: 0,
			width: 100,
			height: 100,
			removed: false,
			get absoluteTransform() {
				let x = 0;
				let y = 0;
				for (let n: FakeNode | null = node; n && n.type !== "PAGE"; n = n.parent) {
					x += n.x;
					y += n.y;
				}
				return [
					[1, 0, x],
					[0, 1, y],
				];
			},
			appendChild(child) {
				node.insertChild(node.children.length, child);
			},
			insertChild(index, child) {
				if (node.type === "PAGE" && !node.loaded) {
					throw new Error(`Page "${node.name}" is not loaded: call loadAsync() before changing its children`);
				}
				if (child === node || isDescendant(node, child)) {
					throw new Error("Cannot move a node inside itself");
				}
				detach(child);
				node.children.splice(Math.min(index, node.children.length), 0, child);
				child.parent = node;
			},
			remove() {
				detach(node);
				node.removed = true;
			},
			get defaultVariant() {
				if (node.type !== "COMPONENT_SET") return undefined;
				const top = node.children.reduce((a, b) => (b.y < a.y ? b : a));
				return node.children.filter((v) => v === top || v.y < top.y + top.height).reduce((a, b) => (b.x < a.x ? b : a));
			},
			resize(width, height) {
				node.width = width;
				node.height = height;
			},
			findAll(predicate) {
				const found: FakeNode[] = [];
				const walk = (n: FakeNode) => {
					for (const child of n.children) {
						if (predicate(child)) found.push(child);
						walk(child);
					}
				};
				walk(node);
				return found;
			},
			...props,
		};
		return node;
	}

	function addPage(name: string, { loaded = true }: { loaded?: boolean } = {}): FakePage {
		const page = makeNode("PAGE", { name, loaded }) as FakePage;
		let selection: FakeNode[] = [];
		Object.defineProperty(page, "selection", {
			enumerable: true,
			get: () => selection,
			set: (nodes: FakeNode[]) => {
				for (const n of nodes) {
					if (!isDescendant(n, page)) {
						throw new Error(`Node ${n.id} is not on page "${page.name}"`);
					}
				}
				selection = [...nodes];
			},
		});
		page.loadAsync = async () => {
			page.loaded = true;
		};
		pages.push(page);
		return page;
	}

	function add(parent: FakeNode, type: string, props: Partial<FakeNode> = {}): FakeNode {
		const node = makeNode(type, props);
		parent.children.push(node);
		node.parent = parent;
		return node;
	}

	const currentPage = addPage("Page 1");
	const figma: FakeFigma["figma"] = {
		currentPage,
		async getNodeByIdAsync(id) {
			for (const page of pages) {
				if (page.id === id) return page;
				const [found] = page.findAll((n) => n.id === id);
				if (found) return found;
			}
			return null;
		},
		createFrame() {
			const frame = makeNode("FRAME");
			figma.currentPage.appendChild(frame);
			return frame;
		},
		createText() {
			const text = makeNode("TEXT", { characters: "" });
			figma.currentPage.appendChild(text);
			return text;
		},
		loadFontAsync: jest.fn(async () => undefined),
		viewport: { scrollAndZoomIntoView: jest.fn() },
	};

	return { figma, addPage, add };
}
