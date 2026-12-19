// Harness UI Vitest setup for happy-dom compatibility.
//
// Standalone-repo copy of the workspace root `vitest.setup.ts`: this package is also
// a standalone GitHub repo, and its CI runs these tests with no monorepo around it.
// The code below is kept identical to the workspace root file; update both together.
//
// The shims below patch gaps in happy-dom 21.0.4 that break DOMPurify (which
// caches prototype getters and relies on spec NodeIterator behaviour while it
// removes elements) and make Storage.prototype spyable like jsdom.
import ClassMethodBinder from 'happy-dom/lib/utilities/ClassMethodBinder.js';

const HAPPY_DOM = typeof navigator !== 'undefined' && /HappyDOM\//.test(navigator.userAgent);

if (HAPPY_DOM && typeof Node !== 'undefined' && typeof Element !== 'undefined' && typeof Document !== 'undefined') {
    // happy-dom defines `nodeName` as a concrete getter on each node subclass
    // (Element, Text, Comment, Document, DocumentType, …) while Node.prototype
    // carries a fallback getter returning ''. Code that caches the
    // `Node.prototype.nodeName` getter and applies it to a node — DOMPurify
    // does this (`lookupGetter(Node.prototype, 'nodeName')`) as a clobber
    // safety measure — reads '' for every element, treats it as disallowed and
    // strips allowed tags. Make the Node.prototype getter dispatch to the most
    // specific prototype getter, matching browser behaviour.
    const nodePrototype = Node.prototype;
    const originalNodeName = Object.getOwnPropertyDescriptor(nodePrototype, 'nodeName');
    if (originalNodeName?.get) {
        const originalGet = originalNodeName.get;
        Object.defineProperty(nodePrototype, 'nodeName', {
            configurable: originalNodeName.configurable,
            enumerable: originalNodeName.enumerable,
            set: originalNodeName.set,
            get(this: Node): string {
                let proto: object | null = Object.getPrototypeOf(this);
                while (proto && proto !== nodePrototype) {
                    const descriptor = Object.getOwnPropertyDescriptor(proto, 'nodeName');
                    if (descriptor?.get) {
                        return descriptor.get.call(this);
                    }
                    proto = Object.getPrototypeOf(proto);
                }
                return originalGet.call(this);
            }
        });
    }

    // happy-dom's NodeIterator delegates to TreeWalker without the DOM
    // pre-removing steps. When a node that the iterator is positioned on (or
    // inside) is removed — exactly what DOMPurify does on every stripped tag —
    // its detached node has no parent/sibling and the next `nextNode()` stops
    // the walk, leaving all following markup unsanitized. Install a
    // spec-shaped NodeIterator (with removal notification from `removeChild`)
    // so sanitising continues past removed nodes.
    const FILTER_ACCEPT = 1;
    const FILTER_SKIP = 3;
    const SHOW_MASK_BY_NODE_TYPE: Record<number, number> = {
        1: 1, // SHOW_ELEMENT
        2: 2, // SHOW_ATTRIBUTE
        3: 4, // SHOW_TEXT
        4: 8, // SHOW_CDATA_SECTION
        5: 16, // SHOW_ENTITY_REFERENCE
        6: 32, // SHOW_ENTITY
        7: 64, // SHOW_PROCESSING_INSTRUCTION
        8: 128, // SHOW_COMMENT
        9: 256, // SHOW_DOCUMENT
        10: 512, // SHOW_DOCUMENT_TYPE
        11: 1024, // SHOW_DOCUMENT_FRAGMENT
        12: 2048 // SHOW_NOTATION
    };

    const isInclusiveAncestor = (ancestor: Node, node: Node): boolean => {
        let current: Node | null = node;
        while (current) {
            if (current === ancestor) return true;
            current = current.parentNode;
        }
        return false;
    };

    const lastInclusiveDescendant = (node: Node): Node => {
        let current = node;
        while (current.lastChild) current = current.lastChild;
        return current;
    };

    interface NodePointer {
        node: Node;
        before: boolean;
    }

    type NodeIteratorFilter = ((node: Node) => number) | { acceptNode(node: Node): number } | null;

    class SpecNodeIterator {
        readonly root: Node;
        readonly whatToShow: number;
        readonly filter: NodeIteratorFilter;
        #referenceNode: Node;
        #pointerBeforeReferenceNode = true;

        constructor(root: Node, whatToShow: number, filter: NodeIteratorFilter) {
            this.root = root;
            this.whatToShow = whatToShow;
            this.filter = filter;
            this.#referenceNode = root;
            const reference = new WeakRef(this);
            activeIterators.add(reference);
            iteratorFinalizer.register(this, reference);
        }

        get referenceNode(): Node {
            return this.#referenceNode;
        }

        get pointerBeforeReferenceNode(): boolean {
            return this.#pointerBeforeReferenceNode;
        }

        detach(): void {}

        #filterResult(node: Node): number {
            const mask = SHOW_MASK_BY_NODE_TYPE[node.nodeType];
            /* eslint-disable no-bitwise */
            if (mask && (this.whatToShow & mask) === 0) return FILTER_SKIP;
            /* eslint-enable no-bitwise */
            if (typeof this.filter === 'function') return this.filter(node);
            if (this.filter && typeof this.filter.acceptNode === 'function') return this.filter.acceptNode(node);
            return FILTER_ACCEPT;
        }

        #following(node: Node): Node | null {
            if (node.firstChild) return node.firstChild;
            let current: Node | null = node;
            while (current && current !== this.root) {
                if (current.nextSibling) return current.nextSibling;
                current = current.parentNode;
            }
            return null;
        }

        #preceding(node: Node): Node | null {
            if (node === this.root) return null;
            if (node.previousSibling) return lastInclusiveDescendant(node.previousSibling);
            return node.parentNode;
        }

        #firstFollowingOutside(node: Node): Node | null {
            let current: Node | null = node;
            while (current && current !== this.root) {
                if (current.nextSibling) return current.nextSibling;
                current = current.parentNode;
            }
            return null;
        }

        nextNode(): Node | null {
            let candidate: NodePointer = {
                node: this.#referenceNode,
                before: this.#pointerBeforeReferenceNode
            };
            while (true) {
                if (candidate.before) {
                    candidate = { node: candidate.node, before: false };
                } else {
                    const following = this.#following(candidate.node);
                    if (!following) return null;
                    candidate = { node: following, before: false };
                }
                if (this.#filterResult(candidate.node) === FILTER_ACCEPT) {
                    this.#referenceNode = candidate.node;
                    this.#pointerBeforeReferenceNode = false;
                    return candidate.node;
                }
            }
        }

        previousNode(): Node | null {
            let candidate: NodePointer = {
                node: this.#referenceNode,
                before: this.#pointerBeforeReferenceNode
            };
            while (true) {
                if (candidate.before) {
                    const preceding = this.#preceding(candidate.node);
                    if (!preceding) return null;
                    candidate = { node: preceding, before: true };
                } else {
                    candidate = { node: candidate.node, before: true };
                }
                if (this.#filterResult(candidate.node) === FILTER_ACCEPT) {
                    this.#referenceNode = candidate.node;
                    this.#pointerBeforeReferenceNode = true;
                    return candidate.node;
                }
            }
        }

        preRemove(toBeRemoved: Node): void {
            const adjust = (pointer: NodePointer): NodePointer => {
                if (!isInclusiveAncestor(toBeRemoved, pointer.node)) return pointer;
                if (isInclusiveAncestor(toBeRemoved, this.root)) return pointer;
                if (pointer.before) {
                    const next = this.#firstFollowingOutside(toBeRemoved);
                    if (next) return { node: next, before: true };
                }
                const previousSibling = toBeRemoved.previousSibling;
                const nextNode = previousSibling
                    ? lastInclusiveDescendant(previousSibling)
                    : toBeRemoved.parentNode;
                return nextNode ? { node: nextNode, before: false } : pointer;
            };

            const adjusted = adjust({
                node: this.#referenceNode,
                before: this.#pointerBeforeReferenceNode
            });
            this.#referenceNode = adjusted.node;
            this.#pointerBeforeReferenceNode = adjusted.before;
        }
    }

    const activeIterators = new Set<WeakRef<SpecNodeIterator>>();
    const iteratorFinalizer = new FinalizationRegistry<WeakRef<SpecNodeIterator>>((reference) => {
        activeIterators.delete(reference);
    });

    const notifyPreRemove = (node: Node): void => {
        for (const reference of activeIterators) {
            const iterator = reference.deref();
            if (!iterator) {
                activeIterators.delete(reference);
                continue;
            }
            iterator.preRemove(node);
        }
    };

    // `document` in happy-dom's Vitest environment does not inherit from the
    // `Document` global exposed to tests (happy-dom ships separate HTMLDocument
    // subclass realms), so patch `createNodeIterator` on whichever prototype in
    // the live document's chain actually owns the method.
    const patchCreateNodeIterator = (proto: object | null): void => {
        while (proto) {
            const descriptor = Object.getOwnPropertyDescriptor(proto, 'createNodeIterator');
            if (descriptor && typeof descriptor.value === 'function') {
                Object.defineProperty(proto, 'createNodeIterator', {
                    ...descriptor,
                    value: function (
                        this: Document,
                        root: Node,
                        whatToShow = 0xffffffff,
                        filter: NodeIteratorFilter = null
                    ): NodeIterator {
                        return new SpecNodeIterator(root, whatToShow, filter) as unknown as NodeIterator;
                    }
                });
                return;
            }
            proto = Object.getPrototypeOf(proto);
        }
    };
    patchCreateNodeIterator(Object.getPrototypeOf(document));
    if (Document.prototype !== Object.getPrototypeOf(document)) {
        patchCreateNodeIterator(Document.prototype);
    }

    const originalRemoveChild = Node.prototype.removeChild;
    Node.prototype.removeChild = function <T extends Node>(this: Node, node: T): T {
        if (node && node.parentNode === this) {
            notifyPreRemove(node);
        }
        return originalRemoveChild.call(this, node) as T;
    } as typeof Node.prototype.removeChild;

    // happy-dom's Storage proxy binds prototype methods onto the instance the
    // first time they are read (ClassMethodBinder), which snapshots the method
    // function. Tests that `vi.spyOn(Storage.prototype, 'setItem')` after any
    // earlier localStorage access then patch a prototype the bound instance
    // method no longer consults. Leave Storage methods unbound so prototype
    // spies keep working, matching jsdom.
    if (typeof Storage !== 'undefined') {
        const binder = ClassMethodBinder.prototype as unknown as {
            bind(name: PropertyKey): void;
            target: unknown;
        };
        const originalBind = binder.bind;
        binder.bind = function (this: { target: unknown }, name: PropertyKey): void {
            if (this.target instanceof Storage) return;
            originalBind.call(this, name);
        };
    }

    // happy-dom's WheelEvent extends UIEvent instead of MouseEvent and never
    // copies clientX/clientY (or the other pointer fields) from its init dict.
    // Code that reads the wheel position (canvas zoom-at-pointer) then sees
    // undefined. Replace it with a MouseEvent-derived constructor that carries
    // the delta fields and static DOM_DELTA_* constants.
    if (typeof MouseEvent !== 'undefined' && typeof globalThis.WheelEvent !== 'undefined') {
        class CompatWheelEvent extends MouseEvent {
            static readonly DOM_DELTA_PIXEL = 0;
            static readonly DOM_DELTA_LINE = 1;
            static readonly DOM_DELTA_PAGE = 2;
            readonly deltaX: number;
            readonly deltaY: number;
            readonly deltaZ: number;
            readonly deltaMode: number;

            constructor(type: string, eventInit: WheelEventInit = {}) {
                super(type, eventInit);
                this.deltaX = eventInit.deltaX ?? 0;
                this.deltaY = eventInit.deltaY ?? 0;
                this.deltaZ = eventInit.deltaZ ?? 0;
                this.deltaMode = eventInit.deltaMode ?? 0;
            }
        }
        Object.defineProperty(globalThis, 'WheelEvent', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: CompatWheelEvent
        });
    }

    // happy-dom exposes a getter-only navigator.clipboard object; code written
    // for jsdom (where clipboard is absent) assigns or deletes the property.
    // Install an undefined writable data property on Navigator.prototype so
    // assignment creates an own property and deletion returns to undefined.
    if (typeof navigator !== 'undefined') {
        let proto: object | null = Object.getPrototypeOf(navigator);
        while (proto) {
            const descriptor = Object.getOwnPropertyDescriptor(proto, 'clipboard');
            if (descriptor) {
                if (descriptor.get && !descriptor.set) {
                    Object.defineProperty(proto, 'clipboard', {
                        configurable: true,
                        enumerable: descriptor.enumerable,
                        writable: true,
                        value: undefined
                    });
                }
                break;
            }
            proto = Object.getPrototypeOf(proto);
        }
    }

    // happy-dom's Headers keeps the caller's original casing and yields it from
    // `keys()`/`entries()`/`forEach`/iteration. The Fetch standard lowercases
    // header names; normalise those iterators so `Object.fromEntries(new
    // Headers(...).entries())` matches browsers.
    if (typeof Headers !== 'undefined') {
        const proto = Headers.prototype;
        const entries = proto.entries;
        const lowerEntries = function* (this: Headers): Generator<[string, string]> {
            for (const [name, value] of entries.call(this)) {
                yield [name.toLowerCase(), value];
            }
        };
        Object.defineProperty(proto, 'entries', {
            configurable: true,
            writable: true,
            value: lowerEntries
        });
        Object.defineProperty(proto, 'keys', {
            configurable: true,
            writable: true,
            value: function* (this: Headers): Generator<string> {
                for (const [name] of lowerEntries.call(this)) yield name;
            }
        });
        Object.defineProperty(proto, Symbol.iterator, {
            configurable: true,
            writable: true,
            value: lowerEntries
        });
        Object.defineProperty(proto, 'forEach', {
            configurable: true,
            writable: true,
            value: function (
                this: Headers,
                callback: (value: string, key: string, parent: Headers) => void,
                thisArg?: unknown
            ): void {
                for (const [name, value] of lowerEntries.call(this)) {
                    callback.call(thisArg, value, name, this);
                }
            }
        });
    }
}

type NodeIteratorFilter = ((node: Node) => number) | { acceptNode(node: Node): number } | null;
