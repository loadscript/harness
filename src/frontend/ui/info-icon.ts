// The shared marks for the two catalogues' corner controls.
//
// Why this module exists
// ----------------------
// The Tools Catalogue puts an INFO BUTTON in the top-right corner of every row — exactly
// the footprint the enablement tick box used to hold (./main.ts `toolInfoButtonOf`) — and
// the Plugins catalogue needs the identical mark for its row dialog. The glyph GEOMETRY
// comes from @rightless/icons — the repo's single icon source — through its SVG STRING
// layer (`src/components/svg`), deep-imported on purpose: this frontend is framework-free
// (vanilla DOM) and the package barrel's React layer must never enter this bundle. Each
// `ICON_*` constant is pure inner-SVG markup owned by the icon package; this module keeps
// the shell contract — one decorative <svg>, one paint class, no state — and mounts the
// markup inside the shell it builds. (./dialog.ts and ./turns.ts follow the same pattern
// for their own glyphs.)
//
// It is deliberately generic: no tool/plugin/row vocabulary, no state, no label. The caller
// owns the accessible name, the tooltip and every state attribute; this factory only builds
// a decorative <svg> so the control it is appended to keeps ONE accessible name.
//
// The second export, `createWarningIcon`, is the SAME control's failure figure (R4): when a
// row's enablement PATCH is refused, main.ts swaps the mark's child from the info glyph to
// this one and puts `data-toggle='error'` on the button, which is the state the sheet paints
// red (./styles.css `.tool-tab-info[data-toggle='error']` / `.plugin-tab-info[data-toggle='error']`).
// Two factories rather than one stateful one because the glyph carries no state itself — the
// BUTTON does — so a caller can never mount a warning mark that disagrees with its attribute.
//
// Cross-references:
//   - ./main.ts `toolInfoButtonOf`      — the Tools Catalogue's corner control (class `tool-tab-info`)
//   - ./main.ts `pluginInfoButtonOf`    — the Plugins Catalogue's corner control (class `plugin-tab-info`)
//   - ../styles.css `.info-icon`        — the single rule that sizes BOTH glyphs
//   - @rightless/icons src/components/svg/definitions.ts — ICON_INFO / ICON_WARNING geometry

import { ICON_INFO, ICON_WARNING } from '@rightless/icons/src/components/svg';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// The class both glyphs carry by default. ONE rule (styles.css `.info-icon`) sizes every
// copy of either mark, and the FAILURE colour arrives from the button's own `color`: the
// @rightless/icons stroke elements paint `stroke="currentColor"`, so the mark follows the
// control's state colour without a second declaration. Each pane sizes its own instance from
// its own control, so restyling one catalogue can never move the other. The warning glyph
// deliberately reuses this class instead of a twin: size and joins are the same figure, and
// a second class would be a second rule to keep in step.
export const INFO_ICON_CLASS = 'info-icon';

export type InfoIconOptions = {
    // Override for a caller that must size the mark from its own class name. Omit it and
    // the glyph carries `INFO_ICON_CLASS`, which is already sized.
    className?: string;
};

// The one drawing routine: both glyphs differ ONLY by their geometry (the @rightless/icons
// `ICON_*` markup), so they cannot drift in any other respect. The shell is created in the
// SVG namespace because this module (like every module in ./ui) never parses HTML documents;
// the markup it injects is icon-package data mounted into an element this module owns, and
// the inner markup rides in the SVG namespace with it. `aria-hidden` and `focusable='false'`
// keep the mark out of the accessible name of the control it is appended to and out of the
// tab order, which is what lets an icon-only button stay named by its own `aria-label` alone.
const createGlyph = (content: string, options: InfoIconOptions): SVGSVGElement => {
    const icon = document.createElementNS(SVG_NAMESPACE, 'svg');

    icon.setAttribute('class', options.className ?? INFO_ICON_CLASS);
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    icon.innerHTML = content;

    return icon;
};

// Build one decorative info glyph — the resting figure of both corner controls
// (@rightless/icons `info`: ring + stem + dot).
export const createInfoIcon = (options: InfoIconOptions = {}): SVGSVGElement =>
    createGlyph(ICON_INFO, options);

// Build one decorative warning glyph — the SAME footprint and stroke, used by a corner control
// whose row has a refused enablement write outstanding (./main.ts `setToolToggleFailure` for a
// tool row, `setPluginToggleFailure` for a plugin row; @rightless/icons `warning`). Nothing
// here says "error": the caller sets `data-toggle='error'`, which is what paints the red, and
// the two must be written in one pass.
export const createWarningIcon = (options: InfoIconOptions = {}): SVGSVGElement =>
    createGlyph(ICON_WARNING, options);
