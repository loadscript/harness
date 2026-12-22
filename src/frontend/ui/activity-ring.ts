// Compositor-friendly activity-ring mount.
//
// The visible ring keeps its conic-gradient appearance, but the HOST never
// animates a custom property. Instead, `mountActivityRing` gives each host two
// real children:
//
//   - `.activity-ring`, a fixed outer mask shaped from the host's own radius;
//   - `.activity-ring-rotor`, a fixed 0deg conic gradient whose only animation
//     is `transform: rotate(1turn)`.
//
// Keeping the mask on the outer element is essential for the rounded rectangular
// turn/thread tiles: rotating the old masked pseudo-element itself would rotate
// the rounded window as well. The rotor is 200% wide and high and centred, so
// every rotation of that rectangle still contains the host's 100% x 100% box.
// The outer mask clips it back to the exact one-pixel activity border.
//
// One mount per host is intentional. Host constructors call this helper during
// creation; `paintActivity` and the turn state writer change only the host state
// consumed by styles.css. That keeps the ring out of every repaint loop, leaves
// pointer/accessibility semantics unchanged, and lets the host removal retire it.

const RING_CLASS = 'activity-ring';
const ROTOR_CLASS = 'activity-ring-rotor';

// Create (or reuse) the decorative ring pair directly under `host`.
export const mountActivityRing = (host: HTMLElement): HTMLElement => {
    const existing = host.querySelector<HTMLElement>(`:scope > .${RING_CLASS}`);
    if (existing !== null) return existing;

    const ring = document.createElement('div');
    ring.className = RING_CLASS;
    ring.setAttribute('aria-hidden', 'true');

    const rotor = document.createElement('div');
    rotor.className = ROTOR_CLASS;
    rotor.setAttribute('aria-hidden', 'true');
    ring.append(rotor);
    host.append(ring);

    return ring;
};
