// DOM contract for the shared activity-ring mount. happy-dom cannot inspect
// computed masks or compositor layers, so these tests pin the exact host-owned
// structure that styles.css depends on; the CSS text contract lives in
// activity-style.test.ts.

import { createAgentRow } from './agents';
import { mountActivityRing } from './activity-ring';
import { createTurnBoard } from './turns';

const mountRow = (activity: readonly string[] = []): HTMLElement =>
    createAgentRow({
        members: ['instruct', 'helper'],
        entry: 'instruct',
        ranks: { instruct: 'A', helper: 'B' },
        agents: [],
        editable: true,
        activity,
        onAdd: () => undefined,
        onRemove: () => undefined
    });

describe('mountActivityRing', () => {
    it('mounts one hidden decorative mask with one fixed-gradient rotor', () => {
        const host = document.createElement('article');
        const ring = mountActivityRing(host);

        expect(ring).toBe(host.firstElementChild);
        expect(ring.parentElement).toBe(host);
        expect(ring.className).toBe('activity-ring');
        expect(ring.getAttribute('aria-hidden')).toBe('true');
        expect(ring.children).toHaveLength(1);
        expect(ring.firstElementChild?.className).toBe('activity-ring-rotor');
        expect(ring.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
        expect(ring.textContent).toBe('');
    });

    it('reuses the direct mount instead of duplicating it', () => {
        const host = document.createElement('article');
        const first = mountActivityRing(host);

        expect(mountActivityRing(host)).toBe(first);
        expect(host.querySelectorAll('.activity-ring')).toHaveLength(1);
        expect(host.querySelectorAll('.activity-ring-rotor')).toHaveLength(1);
    });

    it('retires the rotor when its host is removed', () => {
        const host = document.createElement('article');
        const parent = document.createElement('section');
        const ring = mountActivityRing(host);
        parent.append(host);

        host.remove();

        expect(host.contains(ring)).toBe(true);
        expect(ring.isConnected).toBe(false);
    });

    it('mounts one ring on each agent card, main tile, and thread tile', () => {
        const row = mountRow(['helper']);
        document.body.replaceChildren(row);
        expect(
            [...row.querySelectorAll<HTMLElement>('.agent-tile')].map(
                (tile) => tile.querySelectorAll(':scope > .activity-ring').length
            )
        ).toEqual([1, 1]);

        const board = createTurnBoard({});
        document.body.replaceChildren(board.element);
        const turn = board.begin('delegate work');
        turn.apply({ type: 'start', agent: 'writer', model: 'writer-model' });
        turn.apply({
            type: 'tool_call',
            agent: 'writer',
            call: {
                id: 'delegate-1',
                name: 'delegate',
                arguments: JSON.stringify({ agent: 'helper', input: 'read the docs' })
            }
        });

        const main = turn.element;
        const thread = document.querySelector<HTMLElement>('.thread-tile');
        expect(main.classList.contains('tile')).toBe(true);
        expect(thread).not.toBeNull();
        expect(main.querySelectorAll(':scope > .activity-ring')).toHaveLength(1);
        expect(thread?.querySelectorAll(':scope > .activity-ring')).toHaveLength(1);
        expect(document.querySelectorAll('.activity-ring')).toHaveLength(2);
    });
});
