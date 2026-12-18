// Create-harness form: identity validation, entry choice, ranked member chips and
// the exact POST body. The server owns the final descriptor; this component owns
// only what a user can express: a unique slug, a title and a team of presets.

import type { AgentDescriptor } from '../contract';
import { createCreateHarnessPanel } from './create-harness';
import type { CreateHarnessPanel } from './create-harness';

const agents: AgentDescriptor[] = [
    { name: 'instruct', title: 'Instruct', description: '', instruction: '', guidelines: [] },
    { name: 'summarizer', title: 'Summarizer', description: '', instruction: '', guidelines: [] },
    { name: 'workspace', title: 'Workspace', description: '', instruction: '', guidelines: [] }
];

const tick = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
};

const mount = (onSubmit = vi.fn(async () => undefined)) => {
    const onCancel = vi.fn();
    const panel: CreateHarnessPanel = createCreateHarnessPanel({
        agents: () => agents,
        existingNames: () => ['instruct'],
        onCancel,
        onSubmit
    });

    document.body.replaceChildren(panel.element);
    panel.open();
    return { panel, onSubmit, onCancel };
};

const byClass = <K extends keyof HTMLElementTagNameMap>(
    selector: string,
    tag: K
): HTMLElementTagNameMap[K] => {
    const found = document.querySelector<HTMLElementTagNameMap[K]>(selector);
    if (found === null) throw new Error(`missing element ${selector}`);
    return found;
};

const submit = (): void => {
    byClass('.create-form', 'form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
};

describe('createCreateHarnessPanel', () => {
    it('opens in a dialog with the first preset as entry agent and every preset on the team', () => {
        const { panel } = mount();

        expect(panel.isOpen()).toBe(true);
        // The form is a modal, not an inline rail section.
        expect(document.querySelector('.dialog .create-harness')).not.toBeNull();
        expect(document.querySelector('.dialog-title')?.textContent).toBe('New harness');
        expect(byClass('.create-entry', 'select').value).toBe('instruct');
        // F4/R3: every option reads the single-word display title; the slug stays the
        // option VALUE (what the form submits) and is never rendered as text.
        expect([...byClass('.create-entry', 'select').options].map((option) => option.textContent)).toEqual([
            'Instruct',
            'Summarizer',
            'Workspace'
        ]);
        // Every preset starts on the team, so nothing is left to add.
        expect(
            [...byClass('.create-agent-select', 'select').options].map((option) => option.textContent)
        ).toEqual(['No agents left to add']);
        expect(byClass('.create-form', 'form').textContent).not.toContain('summarizer');
        expect(byClass('.create-form', 'form').textContent).not.toContain('workspace');
        // There is no empty state on open: the strip shows every preset, the entry agent
        // flagged and each member carrying its own rank.
        expect(document.querySelector('.create-empty')).toBeNull();
        expect([...document.querySelectorAll<HTMLElement>('.create-chip')].map((chip) => [chip.dataset.agent, chip.dataset.entry ?? ''])).toEqual([
            ['instruct', 'true'],
            ['summarizer', ''],
            ['workspace', '']
        ]);
        expect([...document.querySelectorAll('.create-chip-rank-value')].map((node) => node.textContent)).toEqual([
            'Rank A',
            'Rank B',
            'Rank B'
        ]);
        expect(byClass('.create-agent-select', 'select').disabled).toBe(true);
    });

    it('rejects an invalid or duplicate name before calling the server', async () => {
        const { onSubmit } = mount();

        submit();
        expect(byClass('.create-error', 'p').textContent).toBe(
            'Use a name that starts with a letter, then letters, digits, dashes or underscores (e.g. release-captain).'
        );

        byClass('.create-name', 'input').value = '9lives';
        submit();
        expect(byClass('.create-error', 'p').textContent).toBe(
            'Use a name that starts with a letter, then letters, digits, dashes or underscores (e.g. release-captain).'
        );

        byClass('.create-name', 'input').value = 'instruct';
        submit();
        expect(byClass('.create-error', 'p').textContent).toBe('A harness named "instruct" already exists.');
        expect(onSubmit).not.toHaveBeenCalled();
        await tick();
    });

    it('submits the exact name, title, entry agent, roster and rank map', async () => {
        const { panel, onSubmit, onCancel } = mount();

        byClass('.create-name', 'input').value = 'release-captain';
        // An empty title defaults to the name: the request always has a title.
        byClass('.create-title-input', 'input').value = '';

        const entrySelect = byClass('.create-entry', 'select');
        entrySelect.value = 'workspace';
        entrySelect.dispatchEvent(new Event('change', { bubbles: true }));
        // The default team already holds every agent. Changing the entry role drops the
        // new entry agent from the added list (a roster never names an agent twice), so
        // the agent the picker can still offer is the previous entry agent, `instruct`.
        expect([...byClass('.create-agent-select', 'select').options].map((option) => option.value)).toEqual([
            'instruct'
        ]);

        // The chip strip is the WHOLE team: the entry agent first (flagged `data-entry` and with
        // the `entry` flag word), then every added member. Rank steps render on every chip, entry
        // agent included, because a rank is a per-member fact rather than a property of one slot.
        const chips = [...document.querySelectorAll<HTMLElement>('.create-chip')];
        expect(chips.map((chip) => [chip.dataset.agent, chip.dataset.entry ?? ''])).toEqual([
            ['workspace', 'true'],
            ['summarizer', '']
        ]);
        expect([...document.querySelectorAll('.create-chip-name')].map((chip) => chip.textContent)).toEqual([
            'Workspace',
            'Summarizer'
        ]);
        expect([...document.querySelectorAll('.create-chip-rank-value')].map((node) => node.textContent)).toEqual([
            'Rank B',
            'Rank B'
        ]);
        expect(document.querySelectorAll('.create-chip-flag')).toHaveLength(1);
        expect(document.querySelector('.create-chip-flag')?.textContent).toBe('entry');
        // T5d: each chip's rank stepper draws the @rightless/icons `minus` (raise, toward A)
        // / `plus` (lower) figure — exact `d` hardcoded; the characters they replaced
        // contributed text, the figures contribute none.
        expect(
            [...document.querySelectorAll<HTMLElement>('.chip-rank-step')].map((button) => button.textContent)
        ).toEqual(['', '', '', '']);
        expect(
            [...document.querySelectorAll('.chip-rank-raise path')].map((path) => path.getAttribute('d'))
        ).toEqual(['M5 12h14', 'M5 12h14']);
        expect(
            [...document.querySelectorAll('.chip-rank-lower path')].map((path) => path.getAttribute('d'))
        ).toEqual(['M12 5v14M5 12h14', 'M12 5v14M5 12h14']);
        // The slug is still carried internally (chip `data-agent`), and only an ADDED member has
        // a remove control: the entry agent leaves the team through the entry select, which is the
        // single choice that put it there. The remove control names the one-word title (R3/F4).
        expect(chips[1]?.querySelector('.chip-remove')?.getAttribute('aria-label')).toBe(
            'Remove Summarizer from the new harness'
        );
        expect(chips[0]?.querySelector('.chip-remove')).toBeNull();
        // T5c: the remove draws the @rightless/icons `close` glyph (exact `d` hardcoded; a
        // redraw in the icon package must fail here) as a decorative svg child — the `×`
        // character it replaced contributed text, the glyph contributes none, and the
        // accessible name stays the button's own `aria-label` above.
        const addedRemove = chips[1]?.querySelector<HTMLButtonElement>('.chip-remove');
        expect(addedRemove?.textContent).toBe('');
        expect(addedRemove?.querySelector('svg.chip-remove-glyph')?.getAttribute('viewBox')).toBe(
            '0 0 24 24'
        );
        expect(addedRemove?.querySelector('svg.chip-remove-glyph')?.getAttribute('aria-hidden')).toBe(
            'true'
        );
        expect(addedRemove?.querySelector('svg.chip-remove-glyph')?.getAttribute('focusable')).toBe(
            'false'
        );
        expect(addedRemove?.querySelector('svg.chip-remove-glyph path')?.getAttribute('d')).toBe(
            'M6 6l12 12M18 6L6 18'
        );

        submit();
        await tick();

        // R20 request shape: the roster in declaration order (entry first), the entry agent, and
        // one rank letter per member — no `primary`/`subagents` pair on the wire.
        expect(onSubmit).toHaveBeenCalledWith({
            name: 'release-captain',
            title: 'release-captain',
            agents: ['workspace', 'summarizer'],
            entry: 'workspace',
            ranks: { workspace: 'B', summarizer: 'B' }
        });
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(panel.isOpen()).toBe(false);
        // The form is reset for the next harness: every preset is selected again. The
        // dialog layer is gone, so the panel's own subtree is inspected directly.
        expect(panel.element.querySelector<HTMLInputElement>('.create-name')?.value).toBe('');
        expect(panel.element.querySelectorAll('.create-chip')).toHaveLength(3);
    });

    it('removes a chosen member and drops a changed entry agent from the chip list', () => {
        const { panel } = mount();

        byClass('.create-name', 'input').value = 'triage';

        // The default team is every preset: remove one added member.
        const chipRemove = byClass('.chip-remove', 'button');
        chipRemove.click();
        // Only an ADDED member has a remove control, so the entry agent's chip stays.
        expect([...document.querySelectorAll<HTMLElement>('.create-chip')].map((chip) => chip.dataset.agent)).toEqual([
            'instruct',
            'workspace'
        ]);
        expect(document.querySelector<HTMLElement>('.create-chip')?.dataset.entry).toBe('true');
        // The removed member is offered by the add picker again.
        expect([...byClass('.create-agent-select', 'select').options].map((option) => option.value)).toEqual([
            'summarizer'
        ]);

        // Add it back, then promote it to the entry role: the roster can name an agent
        // only once, so the promotion drops it from the added list.
        byClass('.create-agent-add', 'button').click();
        const entrySelect = byClass('.create-entry', 'select');
        entrySelect.value = 'summarizer';
        entrySelect.dispatchEvent(new Event('change', { bubbles: true }));

        // The roster keeps the new entry agent plus the other member that was still on
        // the team; the old entry agent (`instruct`) is not added implicitly.
        const chips = [...document.querySelectorAll<HTMLElement>('.create-chip')];
        expect(chips.map((chip) => [chip.dataset.agent, chip.dataset.entry ?? ''])).toEqual([
            ['summarizer', 'true'],
            ['workspace', '']
        ]);
        expect([...byClass('.create-agent-select', 'select').options].map((option) => option.value)).toEqual([
            'instruct'
        ]);
        expect(panel.isOpen()).toBe(true);
    });

    it('keeps the draft open and shows the server error when creation fails', async () => {
        const onSubmit = vi.fn(async () => {
            throw new Error('Harness "triage" already exists.');
        });
        const { panel } = mount(onSubmit);

        byClass('.create-name', 'input').value = 'triage';
        submit();
        await tick();
        await tick();

        expect(byClass('.create-error', 'p').textContent).toBe('Harness "triage" already exists.');
        expect(panel.isOpen()).toBe(true);
        expect(byClass('.create-submit', 'button').disabled).toBe(false);
        expect(byClass('.create-name', 'input').value).toBe('triage');
    });

    it('closes on Escape without submitting', () => {
        const { panel, onSubmit } = mount();

        byClass('.create-harness', 'section').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );

        expect(panel.isOpen()).toBe(false);
        expect(onSubmit).not.toHaveBeenCalled();
    });
});
