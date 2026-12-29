/**
 * A small model of Figma's slots, for running code.js and the slot tools'
 * scripts against. Every rule is one the field notes measured live
 * (notes/components-and-slots.md, v5.20.4) or live checks 1 and 2 did, except
 * the ones marked "assumed". It isn't Figma:
 * - switching a variant only changes `getMainComponentAsync()`;
 * - later changes to a main component don't reach its instances, except a frame
 *   that becomes a slot (`resetSlot()` does fetch the slot's children);
 * - `findAllWithCriteria()` on an instance sees every layer, hidden ones too.
 *
 * In an instance, a search gives other objects than `children` and a look-up by
 * ID do (live checks 2 and 3):
 * - each side keeps the type it first saw, so one can say SLOT and the other FRAME;
 * - a layer put into the slot has another ID in a search, and a look-up finds it
 *   by both, under its own;
 * - the first edit in a slot gives the layers it has from the main component other
 *   IDs. An object that was there before keeps the ID it had, and a look-up finds
 *   the layer by both;
 * - once `children` was read on an edited slot, or on a layer in it, a reset leaves
 *   dead entries there, for the rest of the run, where the main slot's layers are
 *   back on the canvas. A search has the live ones, in the same order. Looked up by
 *   ID, they're dead, and what's in one of them throws when it's asked for its
 *   parent. What was read before the edit leaves no dead entry, and removing a
 *   layer clears its own. An object that a search gave stays live through later
 *   edits. (Not here: a write to such a layer clears its dead entry too.) A dead
 *   entry says its ID and type and throws on the rest, and the layer's own ID gives
 *   that same entry.
 *   The page's selection has the dead ones too.
 *
 * Assumed, because the notes measured something close and not this:
 * - a cloned instance keeps its slots, and a cloned slot layer is a frame;
 * - binding a key that isn't there throws, and so does adding a layer to an
 *   instance outside its slots;
 * - moving into a slot cuts every kind of property link (measured for text).
 */
type Kind = "PAGE" | "FRAME" | "GROUP" | "SECTION" | "COMPONENT" | "COMPONENT_SET" | "INSTANCE" | "RECTANGLE" | "TEXT";
type Definition = { type: string; description?: string | null; preferredValues?: unknown[]; slotSettings?: Record<string, unknown>; defaultValue?: unknown };

/** What a search takes in a design file, of the types a layer can have. It refuses any other. */
const SEARCHABLE = new Set("SLICE FRAME GROUP COMPONENT COMPONENT_SET INSTANCE BOOLEAN_OPERATION VECTOR RECTANGLE LINE ELLIPSE POLYGON STAR TEXT SECTION SLOT".split(" "));
const HOLDS_CHILDREN = new Set<Kind>(["PAGE", "FRAME", "GROUP", "SECTION", "COMPONENT", "COMPONENT_SET", "INSTANCE"]);

export function fakeSlots() {
	const nodes = new Map<string, FakeNode>();
	let lastId = 0;
	/** Every rename, move, removal, resize and new link, also one that's put back. */
	let changes = 0;
	const document = { id: "0:0", type: "DOCUMENT", removed: false, parent: null };

	class FakeNode {
		private readonly firstId: string;
		/** The ID since the slot it's in was edited, for a layer from the main component. */
		private editedId: string | null = null;
		/** Read before that edit: `children` and look-ups go on with the first ID. */
		known = false;
		/** What the plugin's object says it is. Only `nextRun()` corrects it. */
		seen: string;
		/** The same for the object a search in an instance gives, once one has. */
		found: string | null = null;
		/** For an instance's slot, that its content was changed. For a layer in one, that it was read since. */
		edited = false;
		read = false;
		/** The dead object that `children` and look-ups give for this live layer, and a slot's, by main layer. */
		deadEntry: FakeNode | null = null;
		deadEntries = new Map<FakeNode, FakeNode>();
		slot = false;
		removed = false;
		remote = false;
		parent: any = null;
		kids: FakeNode[] = [];
		refs: Record<string, string> = {};
		definitions: Record<string, Definition> = {};
		main: FakeNode | null = null;
		origin: FakeNode | null = null;
		layout = "NONE";
		width = 100;
		height = 100;
		x = 0;
		y = 0;
		characters = "";
		visible = true;
		fills: unknown[] = [];
		strokes: unknown[] = [];
		strokeWeight = 1;
		exportAsync = async () => new Uint8Array([1, 2, 3]);
		/** An instance's own changes. Nothing here fills it. */
		overrides: Array<{ id: string; overriddenFields: string[] }> = [];
		fontName: unknown = { family: "Inter", style: "Regular" };
		private label: string;

		constructor(readonly kind: Kind, name: string, id?: string) {
			this.firstId = id ?? `1:${++lastId}`;
			this.seen = kind;
			this.label = name;
			nodes.set(this.firstId, this);
		}

		get id() { return this.known ? this.firstId : this.searchId; }
		/** What a search calls it, but for a layer that was put into a slot. */
		private get searchId() { return this.editedId ?? this.firstId; }
		get type() { return this.seen; }
		get key() { return `key-${this.id}`; }
		get children(): FakeNode[] | undefined {
			if (!HOLDS_CHILDREN.has(this.kind)) return undefined;
			for (const kid of this.kids) kid.noteRead();
			return this.kids.map((kid) => kid.seenById());
		}

		/** The slots around it, itself included, that belong to an instance. */
		private slotsAround() { return [this as FakeNode, ...this.ancestors()].filter((n) => n.slot && n.instance()); }
		noteRead() {
			if (this.parent !== document && this.slotsAround().some((slot) => slot !== this && slot.edited)) this.read = true;
			else this.known = true;
		}
		/** A change to this layer, or to what's in it. */
		private touch() {
			changes++;
			if (this.parent) for (const slot of this.slotsAround()) slot.edit();
		}
		private edit() {
			this.edited = true;
			for (const kid of this.all()) {
				if (!kid.origin || kid.editedId) continue;
				kid.editedId = `${this.id};1:${++lastId}`;
				nodes.set(kid.editedId, kid);
			}
		}
		/** The object that `children` and a look-up give. */
		seenById(): FakeNode {
			return this.deadEntry?.asDead() ?? (this.isCutOff() ? this.differing({ parent: this.noParent }) : this);
		}
		private dead: FakeNode | null = null;
		/** All that Figma still says about a dead entry is its ID, its type and that it's removed. */
		private asDead(): FakeNode {
			return (this.dead ??= new Proxy(this, {
				get: (node, key) => {
					if (typeof key === "symbol" || ["id", "type", "removed", "then", "toJSON", "asymmetricMatch"].includes(key)) return Reflect.get(node, key, node);
					throw new Error(`in get_${key}: The node (instance sublayer or table cell) with id "${node.id}" does not exist`);
				},
			}));
		}
		/** Whether it's in a layer that `children` has a dead entry for. */
		private isCutOff() { return !!this.parent?.deadEntry; }
		private noParent = (): never => { throw new Error(`in get_parent: The node (instance sublayer or table cell) with id "${this.parent.deadEntry.id}" does not exist`); };

		get name() {
			if (this.removed) throw new Error(`in get_name: The node (instance sublayer or table cell) with id "${this.id}" does not exist`);
			return this.label;
		}
		set name(value: string) {
			this.touch();
			this.label = value;
			if (this.slot && !this.instance()) renameProperty(this.owner()!, this.refs.slotContentId, value);
		}
		/** Renames only this layer, as binding does. */
		relabel(value: string) { this.label = value; }

		ancestors(): FakeNode[] {
			const list: FakeNode[] = [];
			for (let n = this.parent; n && n !== document; n = n.parent) list.push(n);
			return list;
		}
		instance() { return this.ancestors().find((n) => n.kind === "INSTANCE") ?? null; }
		component() { return this.kind === "COMPONENT" ? this : (this.ancestors().find((n) => n.kind === "COMPONENT") ?? null); }
		/** The node that holds this layer's component's properties: the set, for a variant. */
		owner(): FakeNode | null {
			const component = this.component();
			return component?.parent?.kind === "COMPONENT_SET" ? component.parent : component;
		}
		all(): FakeNode[] { return this.kids.flatMap((k) => [k, ...k.all()]); }

		get componentPropertyDefinitions() {
			if (this.kind === "COMPONENT" && this.parent?.kind === "COMPONENT_SET") {
				throw new Error("in get_componentPropertyDefinitions: Can only get component property definitions of a component set or non-variant component");
			}
			return { ...(this.kind === "COMPONENT_SET" ? this.axes() : {}), ...structuredClone(this.definitions) };
		}
		/** A set's VARIANT properties, which Figma reads out of its variants' names. */
		axes(): Record<string, Definition> {
			const variants = this.kids.map((variant) => new Map(variant.name.split(",").map((part) => part.split("=").map((side) => side.trim()) as [string, string])));
			const broken = this.kids.some((variant) => variant.name.split(",").some((part) => part.split("=").length !== 2));
			const names = variants.map((values) => [...values].map((v) => v.join("=")).sort().join());
			if (broken || new Set(names).size < names.length || variants.some((values) => values.size !== variants[0].size)) {
				throw new Error("in get_componentPropertyDefinitions: Component set has existing errors");
			}
			const standard = variants[this.kids.indexOf(this.defaultVariant!)];
			return Object.fromEntries([...standard].map(([property, value]) => [property, { type: "VARIANT", defaultValue: value, variantOptions: [...new Set(variants.map((v) => v.get(property)))] }]));
		}
		/** The top-left variant. Of those level with the topmost one, the leftmost (assumed: how level is measured). */
		get defaultVariant(): FakeNode | undefined {
			if (this.kind !== "COMPONENT_SET") return undefined;
			const top = this.kids.reduce((a, b) => (b.y < a.y ? b : a));
			return this.kids.filter((k) => k === top || k.y < top.y + top.height).reduce((a, b) => (b.x < a.x ? b : a));
		}
		addComponentProperty(name: string, type: string, defaultValue: unknown, options: Partial<Definition> = {}) {
			const key = `${name}#${++lastId}:0`;
			this.definitions[key] = type === "SLOT" ? { type, description: null, preferredValues: [], ...options } : { type, defaultValue, ...options };
			return key;
		}
		deleteComponentProperty(key: string) {
			if (!this.definitions[key]) throw new Error(`in deleteComponentProperty: Could not find a component property with name: '${key}'`);
			delete this.definitions[key];
			for (const node of linkedTo(this, key)) node.unbind();
		}

		/** `null` on a layer that's in no component and no instance, as the typings say. */
		get componentPropertyReferences(): Record<string, string> | null {
			return this.ancestors().some((n) => n.kind === "COMPONENT" || n.kind === "INSTANCE") ? { ...this.refs } : null;
		}
		set componentPropertyReferences(value: Record<string, string>) {
			const key = value.slotContentId;
			const refuse = (why: string) => { throw new Error(`in set_componentPropertyReferences: ${why}`); };
			if (key !== undefined && key !== this.refs.slotContentId) {
				if (this.kind !== "FRAME") refuse("Slot property cannot be applied to a non-frame node");
				if (this.layout === "GRID") refuse('Slot property cannot be applied to frame nodes with "GRID" layoutMode');
				if (!this.component() || this.instance() || this.ancestors().some((n) => n.slot) || this.all().some((n) => n.slot)) refuse("Slot property cannot be applied to this frame node");
				if (this.owner()!.definitions[key]?.type !== "SLOT") refuse(`Could not find a component property with name: '${key}'`);
			}
			if (this.ancestors().some((n) => n.slot)) refuse("Cannot set component property references on slot sublayer");
			for (const linked of Object.values(value)) if (!this.owner()?.definitions[linked]) refuse(`Could not find a component property with name: '${linked}'`);
			changes++;
			if (key === undefined) this.unbind();
			this.refs = { ...value };
			if (key !== undefined) {
				this.slot = true;
				this.label = nameOf(key);
				// Instances made before this have the slot too, and a search on one finds it at once.
				for (const copy of nodes.values()) {
					if (copy.origin !== this) continue;
					copy.slot = true;
					copy.refs = { ...copy.refs, slotContentId: key };
					copy.label = this.label;
				}
			}
		}
		unbind() {
			this.slot = false;
			delete this.refs.slotContentId;
		}

		/** Missing on an object that still reads FRAME, as in the run that bound it. */
		get resetSlot() {
			if (this.seen !== "SLOT") return undefined;
			return () => this.reset();
		}
		reset() {
			if (!this.instance() || !this.origin) return;
			const before = this.all().filter((kid) => kid.origin);
			const known = before.filter((kid) => kid.known).map((kid) => kid.origin);
			for (const kid of this.kids) kid.vanish();
			this.kids = [];
			this.edited = false;
			// IDs start with the instance that's no copy itself: I<outer>;<inner>;<layer>.
			mirror(this.origin, this, this.ancestors().find((n) => n.kind === "INSTANCE" && n.id[0] !== "I")!.id);
			for (const old of before) if (old.read && !old.known && !this.deadEntries.has(old.origin!)) this.deadEntries.set(old.origin!, old);
			for (const kid of this.all()) {
				kid.deadEntry = this.deadEntries.get(kid.origin!) ?? null;
				kid.known = known.includes(kid.origin);
			}
		}
		get limitViolations(): string[] | undefined {
			return this.seen === "SLOT" ? this.violations() : undefined;
		}
		violations(): string[] {
			// The main component's own slot reads [] whatever is in it.
			const definition = this.instance()?.main!.owner()!.definitions[this.refs.slotContentId];
			const settings = definition?.slotSettings;
			const live = this.kids.filter((kid) => !kid.removed);
			const preferred = (kid: FakeNode) => (definition!.preferredValues as Array<{ key: string }>).some((v) => v.key === kid.main?.key);
			return [
				...(typeof settings?.minChildren === "number" && live.length < settings.minChildren ? ["BELOW_MIN"] : []),
				...(typeof settings?.maxChildren === "number" && live.length > settings.maxChildren ? ["ABOVE_MAX"] : []),
				...(settings?.allowPreferredValuesOnly && !live.every(preferred) ? ["HAS_NON_PREFERRED"] : []),
			];
		}

		get layoutMode() { return this.layout; }
		set layoutMode(value: string) {
			if (value === "GRID" && this.slot) throw new Error("in set_layoutMode: GRID layoutMode cannot be applied to Slot frames");
			this.layout = value;
		}
		resize(width: number, height: number) {
			if (!(width >= 0.01) || !(height >= 0.01)) throw new Error("in resize: Expected number to be at least 0.01");
			this.touch();
			this.width = width;
			this.height = height;
		}

		resizeWithoutConstraints(width: number, height: number) { this.resize(width, height); }

		createSlot() {
			if (this.kind !== "COMPONENT") throw new Error("createSlot is not a function");
			const owner = this.owner()!;
			const taken = Object.keys(owner.definitions).map(nameOf);
			let name = "Slot";
			for (let i = 2; taken.includes(name); i++) name = `Slot ${i}`;
			const slot = new FakeNode("FRAME", name);
			slot.seen = "SLOT";
			slot.slot = true;
			slot.refs = { slotContentId: owner.addComponentProperty(name, "SLOT", "") };
			slot.put(this);
			return slot;
		}

		put(parent: FakeNode) {
			changes++;
			this.leave();
			this.parent = parent;
			parent.kids.push(this);
			if (!this.origin) this.touch();
		}
		/** A group goes by itself with its last layer (live check 1). */
		leave() {
			if (!this.parent) return;
			this.parent.kids = this.parent.kids.filter((k: FakeNode) => k !== this);
			if (this.parent.kind === "GROUP" && this.parent.kids.length === 0) this.parent.remove();
		}
		appendChild(child: FakeNode) {
			if (child.removed) throw new Error("in appendChild: The node does not exist");
			if (child === this || this.ancestors().includes(child)) throw new Error("in appendChild: Cannot move node. A node cannot be its own ancestor");
			if ((this.kind === "INSTANCE" || this.instance()) && !this.slot && !this.ancestors().some((n) => n.slot)) throw new Error("in appendChild: Cannot move node. New parent is an instance or is inside of an instance");
			const ownInstance = child.kind === "INSTANCE" && !this.instance() && child.main === this.component();
			if (this.slot && (child.kind === "COMPONENT" || child.kind === "COMPONENT_SET" || ownInstance)) {
				throw new Error("in appendChild: Cannot move node. Node is not allowed SLOT node");
			}
			child.put(this);
			if (this.slot || this.ancestors().some((n) => n.slot)) child.unlink();
		}
		/** What moving into a slot does to a layer's links. An instance keeps what's inside it. */
		unlink() {
			this.slot = false;
			this.refs = {};
			if (this.kind !== "INSTANCE") for (const kid of this.kids) kid.unlink();
		}
		vanish() {
			this.removed = true;
			for (const kid of this.kids) kid.vanish();
		}
		remove() {
			// Assumed: like reading its name, measured on the removed child a reset leaves in the list.
			if (this.removed) throw new Error(`in remove: The node (instance sublayer or table cell) with id "${this.id}" does not exist`);
			if (this.origin && !this.ancestors().find((n) => n.slot)) throw new Error("in remove: Removing this node is not allowed");
			this.touch();
			for (const slot of this.slotsAround()) for (const gone of [this as FakeNode, ...this.all()]) if (gone.origin) slot.deadEntries.delete(gone.origin);
			const holder = this.kind !== "COMPONENT" && this.kind !== "COMPONENT_SET";
			const lost = this.all().filter((n) => n.kind === "COMPONENT");
			if (this.kind === "PAGE") figma.root.children = figma.root.children.filter((p) => p !== this);
			else this.leave();
			this.vanish();
			// Removed with what holds it, a component takes its instances along: each is a plain frame from then on.
			if (holder) for (const n of nodes.values()) if (!n.removed && n.kind === "INSTANCE" && lost.includes(n.main!)) n.demote();
		}
		demote() {
			(this as { kind: Kind }).kind = "FRAME";
			this.seen = "FRAME";
			this.main = null;
		}
		clone(): FakeNode {
			const copy = new FakeNode(this.kind, this.name);
			Object.assign(copy, { layout: this.layout, width: this.width, height: this.height, characters: this.characters, visible: this.visible, fills: this.fills, strokes: this.strokes, main: this.main, x: this.x, y: this.y });
			// A plain copy loses its links, and a slot's copy is a frame. An instance's copy is
			// an instance of the same component, with that component's slots.
			if (this.kind === "INSTANCE") for (const kid of this.kids) kid.mirrored(copy.id, kid.origin).put(copy);
			else for (const kid of this.kids) kid.clone().put(copy);
			copy.put(page);
			return copy;
		}

		/** This layer as an instance shows it, with all it holds. */
		mirrored(instanceId: string, origin: FakeNode | null): FakeNode {
			const copy = new FakeNode(this.kind, this.name, `I${instanceId};${(origin ?? this).id.replace("I", "")}`);
			Object.assign(copy, { slot: this.slot, seen: this.slot ? "SLOT" : this.kind, refs: { ...this.refs }, layout: this.layout, width: this.width, height: this.height, characters: this.characters, visible: this.visible, fills: this.fills, strokes: this.strokes, x: this.x, y: this.y, main: this.main, origin });
			for (const kid of this.kids) kid.mirrored(instanceId, origin === this ? kid : kid.origin).put(copy);
			return copy;
		}

		findAllWithCriteria({ types }: { types: string[] }) {
			const unknown = types.find((type) => !SEARCHABLE.has(type));
			if (unknown) throw new Error(`in findAllWithCriteria: Property "criteria" failed validation: Invalid option: ${unknown}`);
			return this.all().filter((n) => types.includes(n.slot ? "SLOT" : n.kind)).map((n) => n.asFound());
		}
		findAll(test: (n: FakeNode) => boolean = () => true) { return this.all().map((n) => n.seenById()).filter(test); }
		/** The object a search gives: this one, or in an instance maybe one that differs in its type or ID. */
		asFound(): FakeNode {
			if (!this.instance()) return this;
			const type = (this.found ??= this.slot ? "SLOT" : this.kind);
			const added = !this.origin && this.parent.slot;
			const id = added ? `${this.parent.id};${this.id}` : this.searchId;
			if (added) nodes.set(id, this);
			if (type === this.seen && id === this.id && this.slotsAround().every((slot) => slot === this)) return this;
			return this.differing({
				type: () => type,
				resetSlot: () => (type === "SLOT" ? () => this.reset() : undefined),
				limitViolations: () => (type === "SLOT" ? this.violations() : undefined),
				id: () => id,
				...(this.isCutOff() ? { parent: this.noParent } : {}),
			});
		}
		/** This layer as another object, that says other things about itself. */
		private differing(differs: Record<PropertyKey, () => unknown>): FakeNode {
			return new Proxy(this, {
				get: (node, key) => {
					if (Object.hasOwn(differs, key) && !(["resetSlot", "limitViolations", "type"].includes(key as string) && Object.hasOwn(node, key))) return differs[key as string]();
					const value = Reflect.get(node, key, node);
					return typeof value === "function" ? value.bind(node) : value;
				},
				set: (node, key, value) => Reflect.set(node, key, value, node),
			});
		}

		createInstance() {
			const instance = new FakeNode("INSTANCE", this.name);
			instance.main = this;
			mirror(this, instance, instance.id);
			instance.put(page);
			return instance;
		}
		async getMainComponentAsync() { return this.main; }
		/** Only an instance has them. */
		get componentProperties() {
			if (!this.main) return undefined;
			const values = Object.fromEntries(this.main!.name.split(", ").filter((p) => p.includes("=")).map((p) => p.split("=")));
			return Object.fromEntries(Object.entries(this.main!.owner()!.componentPropertyDefinitions).map(([key, d]) => [key, d.type === "SLOT" ? { type: "SLOT", preferredValues: [] } : { type: d.type, value: values[key] ?? d.defaultValue }]));
		}
		setProperties(properties: Record<string, unknown>) {
			const owner = this.main!.owner()!;
			if (Object.keys(properties).some((key) => owner.definitions[key]?.type === "SLOT")) throw new Error("in setProperties: Slot component property values cannot be edited");
			if (owner.kind !== "COMPONENT_SET") return;
			// Each value given takes the place of the instance's own (assumed: a combination that isn't there changes nothing).
			const values = { ...valuesOf(this.main!), ...properties };
			this.main = owner.kids.find((variant) => Object.entries(valuesOf(variant)).every(([property, value]) => values[property] === value)) ?? this.main;
		}
	}

	const valuesOf = (variant: FakeNode): Record<string, unknown> => Object.fromEntries(variant.name.split(",").map((part) => part.split("=").map((side) => side.trim())));
	const nameOf = (key: string) => key.replace(/#[^#]*$/, "");

	/** The slots on this property: the owner's own and their copies in its instances. A cloned set's have the same key. */
	function linkedTo(owner: FakeNode, key: string): FakeNode[] {
		return [...nodes.values()].filter((n) => n.refs.slotContentId === key && root(n).owner() === owner);
	}
	const root = (node: FakeNode): FakeNode => (node.origin ? root(node.origin) : node);

	function renameProperty(owner: FakeNode, key: string, name: string) {
		const next = name + key.slice(key.lastIndexOf("#"));
		if (next === key) return;
		owner.definitions[next] = owner.definitions[key];
		delete owner.definitions[key];
		for (const node of linkedTo(owner, key)) {
			node.refs.slotContentId = next;
			node.relabel(name);
		}
	}

	/** Gives `into` copies of what `from` holds, as an instance shows its component. */
	function mirror(from: FakeNode, into: FakeNode, instanceId: string, kids = from.kids) {
		for (const kid of kids) kid.mirrored(instanceId, kid).put(into);
	}

	const page = new FakeNode("PAGE", "Page 1", "0:1") as any;
	page.parent = document;
	page.selection = [];
	page.loadAsync = async () => {};

	const make = (kind: Kind) => (name = kind as string, parent: any = page): any => {
		const node = new FakeNode(kind, name);
		node.put(parent);
		return node;
	};
	const figma = {
		root: Object.assign(document, {
			name: "Test file",
			children: [page],
			findAllWithCriteria: (criteria: { types: string[] }) => page.findAllWithCriteria(criteria),
		}),
		currentPage: page,
		/** A deleted layer resolves to null. (A deleted component doesn't, which nothing here needs.) */
		getNodeByIdAsync: async (id: string) => {
			if (id === document.id) return figma.root;
			const node = nodes.get(id);
			if (!node || (node.removed && !node.deadEntry)) return null;
			node.noteRead();
			return node.seenById();
		},
		loadFontAsync: async (_font: unknown) => {},
		base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
		viewport: { scrollAndZoomIntoView: () => {} },
		/** It takes any names, and says nothing about ones it can't read. */
		combineAsVariants: (components: any[], parent: any) => {
			const set = make("COMPONENT_SET")("Component 1", parent);
			for (const component of components) {
				if (!component.name.includes("=")) component.name = `Property 1=${component.name}`;
				component.put(set);
			}
			return set;
		},
		createRectangle: () => make("RECTANGLE")("Rectangle 1"),
		createFrame: () => make("FRAME")("Frame 1"),
		createText: () => make("TEXT")("Text"),
	};
	return {
		figma,
		page,
		component: make("COMPONENT"),
		frame: make("FRAME"),
		rect: make("RECTANGLE"),
		text: make("TEXT"),
		group: make("GROUP"),
		section: make("SECTION"),
		/** Another page. */
		addPage(name: string): any {
			const other = new FakeNode("PAGE", name) as any;
			other.parent = document;
			other.loadAsync = async () => {};
			figma.root.children.push(other);
			return other;
		},
		/** A component set with those variants, such as `State=rest`. */
		set(name: string, variants: string[]): any {
			const set = make("COMPONENT_SET")(name);
			for (const variant of variants) make("COMPONENT")(variant, set);
			return set;
		},
		/** Every node object reads its real type again, as after closing and reopening the plugin. */
		nextRun() {
			for (const node of nodes.values()) {
				node.seen = node.slot ? "SLOT" : node.kind;
				node.found = null;
				node.known = false;
				node.read = false;
				node.deadEntry = null;
				node.deadEntries.clear();
			}
		},
		/** How many changes there have been. */
		changes: () => changes,
		/** The document as text: each layer's id, type, name, links, size, layout and text, and each component's properties. */
		picture(): string {
			const lines: string[] = [];
			const walk = (node: any, depth: number) => {
				if (node.removed) return void lines.push(`${"  ".repeat(depth)}${node.id} removed`);
				const { id, kind, name, refs, x, y, width, height, layout, characters, visible, definitions } = node;
				lines.push("  ".repeat(depth) + JSON.stringify([id, kind, name, node.slot, refs, x, y, width, height, layout, characters, visible, definitions]));
				for (const kid of node.kids) walk(kid, depth + 1);
			};
			for (const each of figma.root.children) walk(each, 0);
			return lines.join("\n");
		},
	};
}
