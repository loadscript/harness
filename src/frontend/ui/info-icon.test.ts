// The shared glyphs (./info-icon.ts) — the mark the Tools Catalogue's corner INFO control wears
// (`../styles.css .tool-tab-info`), the mark the Plugins pane's row control wears
// (`../styles.css .plugin-tab-info`), and the WARNING mark either of them swaps to while a
// refused enablement switch is outstanding on its row (R4 — `../main.ts setToolToggleFailure` /
// `setPluginToggleFailure`, painted by `.tool-tab-info[data-toggle='error']`).
//
// The geometry is @rightless/icons (deep svg-layer import — see ./info-icon.ts): ICON_INFO and
// ICON_WARNING are the icon package's raw inner markup, mounted with innerHTML inside the shell
// this module builds. So the pins here are the SAME two halves of the contract: the SHELL
// (class, viewBox, aria-hidden, focusable — the sheet hangs `.info-icon` off the class) and the
// MARKUP the icon package owns (element set, order, `d` values, and the shared stroke
// vocabulary). A rename here, a geometry change in the icon package, or a stroke-vocabulary
// drift in it is a failing test rather than a visual diff in EVERY pane at once.
// `tools-tab.test.ts` and `plugins-tab.test.ts` pin the buttons AROUND these glyphs; this file
// pins the glyphs.
//
// Run: yarn vitest run --config src/frontend/vitest.config.ts info-icon.test.ts

import { INFO_ICON_CLASS, createInfoIcon, createWarningIcon } from './info-icon';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// The attributes both factories must set, in the same order, on the same element — ONE drawing
// routine (./info-icon.ts `createGlyph`), so a drift in one glyph is a drift in both and the pin
// runs against both.
const GLYPH_ATTRIBUTES = [
    `class=${INFO_ICON_CLASS}`,
    'viewBox=0 0 24 24',
    'aria-hidden=true',
    'focusable=false'
];

// The presentation the @rightless/icons stroke family bakes into EVERY stroked element
// (its definitions.ts STROKE constant): fill disabled, stroke currentColor, round caps and
// joins at width 2. Pinned once, asserted per element, so a stroke-vocabulary change in the
// icon package surfaces here instead of thinning every mark in the UI.
const STROKE_ATTRIBUTES = [
    'fill=none',
    'stroke=currentColor',
    'stroke-width=2',
    'stroke-linecap=round',
    'stroke-linejoin=round'
];

// One mounted element as DATA: tag name + its attribute list in markup order. This IS the
// exact-content pin (every attribute, in order) — asserted per glyph below against hardcoded
// values verified against packages/rightless/icons src/components/svg/definitions.ts
// (ICON_INFO = ring circle + stem + dot; ICON_WARNING = triangle-alert outline + stem + dot),
// so a redraw in the icon package that moves the figure by a unit fails HERE, not as a visual
// diff nobody notices. The element map is compared instead of the raw `innerHTML` string
// because DOM serializers disagree on void-element spelling (`<path/>` vs `<path></path>`).
const mounted = (element: Element): [string, string[]] => [
    element.tagName,
    [...element.attributes].map((attr) => `${attr.name}=${attr.value}`)
];

// The full mounted glyph as DATA — the whole figure, every element, in order.
const glyphData = (icon: SVGSVGElement): [string, string[]][] => [...icon.children].map(mounted);

describe('createInfoIcon', () => {
    it('builds one detached <svg> in the SVG namespace, sized by the shared class', () => {
        const icon = createInfoIcon();

        // The namespace is not decoration: an `svg` made by `document.createElement` has the HTML
        // namespace and renders NOTHING in a browser, which is why ./ui never parses HTML documents.
        expect(icon.namespaceURI).toBe(SVG_NAMESPACE);
        expect(icon.tagName).toBe('svg');
        // Attribute SET, in construction order — `class` first, because that is the hook
        // `.info-icon` (styles.css) hangs the sizing on.
        expect([...icon.attributes].map((attr) => `${attr.name}=${attr.value}`)).toEqual(GLYPH_ATTRIBUTES);
        // The class name is part of the contract with the sheet, so it is pinned literally here
        // as well as through the export a caller might rename.
        expect(INFO_ICON_CLASS).toBe('info-icon');
        // The geometry is the sheet's sizing contract: `.info-icon` is 13x13 CSS pixels, and the
        // glyph only stays upright if its coordinates live in the 24-unit box it scales from.
        expect(icon.getAttribute('viewBox')).toBe('0 0 24 24');
        // A caller appends the mark to a button that names itself, so the glyph must contribute
        // nothing to that name and must not be a tab stop of its own.
        expect(icon.getAttribute('aria-hidden')).toBe('true');
        expect(icon.getAttribute('focusable')).toBe('false');
        // Nothing is attached by the factory: the control owns placement (and the tools-tab
        // registration paints the row in document order).
        expect(icon.parentElement).toBeNull();
        expect(icon.parentNode).toBeNull();
    });

    it('mounts the @rightless/icons info markup EXACTLY: ring circle, stem, dot — nothing else', () => {
        const icon = createInfoIcon();

        // The icon package's markup, verbatim through the innerHTML mount: three children in
        // order (circle, stem path, dot path), each with the shared stroke vocabulary.
        expect(icon.childElementCount).toBe(3);
        expect(glyphData(icon)).toEqual([
            ['circle', ['cx=12', 'cy=12', 'r=10', ...STROKE_ATTRIBUTES]],
            ['path', ['d=M12 16v-4', ...STROKE_ATTRIBUTES]],
            ['path', ['d=M12 8h.01', ...STROKE_ATTRIBUTES]]
        ]);
        // Every child is SVG-namespace: the shell parses its innerHTML in the foreign content
        // mode, so no child silently becomes an inert HTML element.
        expect([...icon.children].every((child) => child.namespaceURI === SVG_NAMESPACE)).toBe(true);
    });

    it('lets a caller re-size the mark from its own class without redrawing it', () => {
        // The Plugins pane (or any later caller) owns its own footprint: it swaps the class and
        // keeps the drawing, which is the whole reason the class is a parameter rather than a
        // constant baked into the markup.
        const icon = createInfoIcon({ className: 'plugin-tab-info-icon' });

        expect(icon.getAttribute('class')).toBe('plugin-tab-info-icon');
        expect(icon.getAttribute('viewBox')).toBe('0 0 24 24');
        expect((icon.firstElementChild as SVGElement).tagName).toBe('circle');
        expect(icon.querySelector('path')?.getAttribute('d')).toBe('M12 16v-4');
        // An explicit `className` of `''` is a REAL value, not "omit it": the factory merges with
        // `??`, so a caller that sizes the mark from its parent's selector can drop the shared
        // class entirely rather than inherit `.info-icon`'s 13px.
        expect(createInfoIcon({ className: '' }).getAttribute('class')).toBe('');
    });

    it('returns a fresh element per call, so two panes can never share one node', () => {
        const first = createInfoIcon();
        const second = createInfoIcon();

        expect(first).not.toBe(second);
        expect(first.firstElementChild).not.toBe(second.firstElementChild);

        // Appending one and mutating it leaves the other untouched — a moved node inside a live
        // document would otherwise repaint the OTHER pane's mark.
        const host = document.createElement('button');

        host.append(first);
        first.setAttribute('class', 'repainted');

        expect(second.parentElement).toBeNull();
        expect(second.getAttribute('class')).toBe(INFO_ICON_CLASS);
        expect(host.children).toHaveLength(1);
    });
});

// R4 — the failure figure. A pane's corner control swaps its ONLY child between these two glyphs,
// so the pair is pinned as a pair: same shell, same attributes, same class, same stroke
// vocabulary, and DIFFERENT markup. Anything else and a swap would repaint the control's size or
// weight, and the reader would watch the button jump instead of its figure changing.
describe('createWarningIcon', () => {
    it('builds the same element as the info glyph, down to the shared paint class', () => {
        const icon = createWarningIcon();

        expect(icon.namespaceURI).toBe(SVG_NAMESPACE);
        expect(icon.tagName).toBe('svg');
        // Attribute-for-attribute identical to `createInfoIcon` (same construction order), and
        // `class` is the FIRST of them: both glyphs are painted by the ONE `.info-icon` rule, and
        // the failure colour arrives from the BUTTON's `color` through `stroke: currentColor`
        // (../styles.css `.tool-tab-info[data-toggle='error']`), not from a second glyph rule.
        expect([...icon.attributes].map((attr) => `${attr.name}=${attr.value}`)).toEqual(GLYPH_ATTRIBUTES);
        expect(icon.getAttribute('class')).toBe(INFO_ICON_CLASS);
        expect(icon.getAttribute('viewBox')).toBe('0 0 24 24');
        // Decorative like its twin: the button owns the accessible name, and in the failure state
        // that name carries the reason (`Details for <name> · switch failed: …`), so the glyph must
        // not add a second announcement or become a tab stop.
        expect(icon.getAttribute('aria-hidden')).toBe('true');
        expect(icon.getAttribute('focusable')).toBe('false');
        expect(icon.parentElement).toBeNull();
        expect(icon.parentNode).toBeNull();
    });

    it('mounts the @rightless/icons warning markup EXACTLY: triangle, stem, dot', () => {
        const icon = createWarningIcon();

        // Three stroked paths in order — the Lucide `triangle-alert` outline, the exclamation
        // stem and its dot — each carrying the shared stroke vocabulary and nothing else.
        expect(icon.childElementCount).toBe(3);
        expect(glyphData(icon)).toEqual([
            [
                'path',
                [
                    'd=m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z',
                    ...STROKE_ATTRIBUTES
                ]
            ],
            ['path', ['d=M12 9v4', ...STROKE_ATTRIBUTES]],
            ['path', ['d=M12 17h.01', ...STROKE_ATTRIBUTES]]
        ]);
        expect([...icon.children].every((child) => child.namespaceURI === SVG_NAMESPACE)).toBe(true);
        // The pair never collides: a mounted warning mark is NOT a mounted info mark.
        expect(glyphData(icon)).not.toEqual(glyphData(createInfoIcon()));
    });

    it('takes the same className override as its twin, so either pane can size either glyph', () => {
        const icon = createWarningIcon({ className: 'plugin-tab-info-icon' });

        expect(icon.getAttribute('class')).toBe('plugin-tab-info-icon');
        expect(icon.querySelector('path')?.getAttribute('d')).toBe(
            'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'
        );
        expect(createWarningIcon({ className: '' }).getAttribute('class')).toBe('');
        // Both panes mount these marks from `createInfoIcon()` / `createWarningIcon()` with NO
        // argument, so the DEFAULT is the contract that matters: the shared class, unchanged.
        expect(createWarningIcon().getAttribute('class')).toBe('info-icon');
    });

    it('returns a fresh element per call, so a swap never moves a node between rows', () => {
        const first = createWarningIcon();
        const second = createWarningIcon();

        expect(first).not.toBe(second);
        expect(first.firstElementChild).not.toBe(second.firstElementChild);

        // The real usage is `replaceChildren` on a live button (main.ts): a node returned by one
        // call must never already belong to another control, or mounting it would DISMOUNT the
        // first row's mark and leave the failure figure on the wrong row.
        expect(first.parentElement).toBeNull();
        expect(second.parentElement).toBeNull();
        // And the info glyph is not the warning glyph's node: a pane that mounts one after the
        // other replaces it, rather than relocating a shared element.
        expect(createInfoIcon().firstElementChild).not.toBe(first.firstElementChild);
    });
});
