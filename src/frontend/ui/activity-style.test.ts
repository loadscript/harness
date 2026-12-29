// Activity-ring CSS contract.
//
// The visual is CSS, so jsdom cannot compute it; this test reads the stylesheet
// source and pins the properties that make the ring work and stay accessible:
//   - a diagonal-covering square rotor animated only by `transform`, with no
//     registered paint-only custom property;
//   - the accepted 0–250deg transparent / 330deg accent / 360deg light-accent arc;
//   - a 1px fixed outer mask with pointer-events: none and the tile border as track;
//   - quiet/silent hosts retain the arc but stop the rotor animation;
//   - reduced motion keeps the static ring but removes that animation;
//   - forced colors replaces every activity mount with a system-colour outline.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// `import.meta.url` is not a file: URL under jsdom. Resolve the stylesheet from
// the package root (`npm test`) or the frontend root (vitest.config.ts `root`).
const stylesheet = ['src/frontend/styles.css', 'src/styles.css', 'packages/loadscript/harness/src/frontend/styles.css']
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
if (stylesheet === undefined) throw new Error('styles.css not found');

const css = readFileSync(stylesheet, 'utf8');

const blockOf = (selector: string): string => {
    const start = css.indexOf(selector);
    if (start < 0) throw new Error(`missing selector ${selector}`);

    const open = css.indexOf('{', start);
    const close = css.indexOf('}', open);
    return css.slice(open + 1, close);
};

it('keeps the accepted conic arc behind a fixed mask and rotates only transform', () => {
    const ring = blockOf('.activity-ring {');
    const rotor = blockOf('.activity-ring-rotor {');

    // The outer element stays shaped by the host and clips the oversized rotor.
    expect(ring).toContain('position: absolute');
    expect(ring).toContain('container-type: size');
    expect(ring).toContain('inset: 0');
    expect(ring).toContain('display: none');
    expect(ring).toContain('overflow: hidden');
    expect(ring).toContain('padding: 1px');
    expect(ring).toContain('border-radius: inherit');
    expect(ring).toContain('mask-composite: exclude');
    expect(ring).toContain('pointer-events: none');

    // Exact accepted arc, now at a fixed angle. The square's side is 150% of
    // the larger container axis, exceeding sqrt(2) * max(W, H) at every aspect
    // ratio; its incircle therefore covers the host throughout rotation.
    expect(rotor).toContain('top: 50%');
    expect(rotor).toContain('left: 50%');
    expect(rotor).toContain('inline-size: max(150cqw, 150cqh)');
    expect(rotor).toContain('aspect-ratio: 1');
    expect(rotor).toContain('translate: -50% -50%');
    expect(rotor).not.toContain('inset: -50%');
    expect(rotor).toContain('from 0deg');
    expect(rotor).toContain('transparent 0deg');
    expect(rotor).toContain('transparent 250deg');
    expect(rotor).toContain('var(--accent) 330deg');
    expect(rotor).toContain('#b9cdff 360deg');
    expect(rotor).toContain('animation: agent-ring-spin 900ms linear infinite');
    expect(rotor).toContain('pointer-events: none');

    expect(blockOf('@keyframes agent-ring-spin')).toContain('transform: rotate(1turn)');
    expect(css).not.toContain('--agent-ring-angle');
    expect(css).not.toContain('@property');

    // Host-state visibility keeps the mount out of idle layouts without a second
    // imperative paint path. The tile border remains the dim track.
    expect(blockOf(".agent-tile[data-activity='active'] > .activity-ring,")).toContain('inset: -1px');
    expect(blockOf(".agent-tile[data-activity='active'] > .activity-ring,")).toContain('display: block');
    expect(blockOf('.agent-tile {')).toContain('border: 1px solid var(--border)');
});

it('reveals agent active, quiet and silent rings and stops only quiet rotation', () => {
    for (const state of ['active', 'quiet', 'silent']) {
        const reveal = blockOf(`.agent-tile[data-activity='${state}'] > .activity-ring`);
        expect(reveal).toContain('inset: -1px');
        expect(reveal).toContain('display: block');
    }

    const quiet = blockOf(":is(.tile, .thread-tile):not(.is-expanded)[data-quiet] > .activity-ring,");
    expect(quiet).toContain('opacity: 0.5');
    expect(
        blockOf(":is(.tile, .thread-tile):not(.is-expanded)[data-quiet] > .activity-ring > .activity-ring-rotor,")
    ).toContain('animation: none');

    const silent = blockOf(":is(.tile, .thread-tile):not(.is-expanded)[data-quiet='silent'] > .activity-ring,");
    expect(silent).toContain('opacity: 0.3');
    expect(blockOf(".agent-tile[data-activity='silent'] > .activity-ring")).toContain('display: block');
});

it('keeps a static ring under reduced motion and an outline under forced colors', () => {
    // The reduced-motion block must include the rotor's animation, not just dots.
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toMatch(
        /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.activity-ring-rotor,[\s\S]*?animation: none !important;/
    );

    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toMatch(
        /@media \(forced-colors: active\)[\s\S]*?\.agent-tile\[data-activity='active'\],[\s\S]*?outline: 2px solid CanvasText;/
    );
    expect(css).toMatch(
        /@media \(forced-colors: active\)[\s\S]*?\.agent-tile\[data-activity='active'\] > \.activity-ring,[\s\S]*?display: none;/
    );
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
    expect(forced).toContain(".agent-tile[data-activity='quiet'] > .activity-ring");
    expect(forced).toContain(".agent-tile[data-activity='silent'] > .activity-ring");
});
