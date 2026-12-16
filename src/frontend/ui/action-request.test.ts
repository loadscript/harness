// actionRequest card (N3 / A1).
//
// Pins the human half of the frozen interaction contract:
//   - recommended option is rendered FIRST and labelled; alternatives follow;
//   - a custom text path is ALWAYS present;
//   - selecting a recommendation does not submit: the Answer button is explicit;
//   - submitting disables the controls, a failure is recoverable and preserves the
//     user's choice/text, and success/`action_answer` produce an answered state;
//   - a non-root (autoanswer/fork) request is read-only with no human buttons;
//   - expiry is terminal and an authoritative answer still wins.

import type { HarnessActionAnswer, HarnessActionRequest } from '../../types';
import type { ActionCardState } from './action-request';
import { actionChoiceText, ACTION_CUSTOM_TEXT_MAX, createActionRequestCard } from './action-request';

const request = (overrides: Partial<HarnessActionRequest> = {}): HarnessActionRequest => ({
    requestId: 'req-1',
    question: 'Which file should I read?',
    recommended: 'b',
    options: [
        { id: 'a', label: 'Alpha', description: 'the first option' },
        { id: 'b', label: 'Beta' },
        { id: 'c', label: 'Gamma' }
    ],
    allowCustom: true,
    ...overrides
});

const optionTexts = (root: HTMLElement): string[] => [
    ...root.querySelectorAll<HTMLElement>('.action-option-label')
].map((node) => node.textContent ?? '');

const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('actionChoiceText', () => {
    it('resolves option ids to their label and keeps custom text verbatim', () => {
        expect(actionChoiceText(request(), { kind: 'option', optionId: 'b' })).toBe('Beta');
        expect(actionChoiceText(request(), { kind: 'custom', text: 'read package.json' })).toBe(
            'read package.json'
        );
        // A legacy answer naming an option this request no longer carries must not
        // be relabelled as a different choice.
        expect(actionChoiceText(request(), { kind: 'option', optionId: 'gone' })).toBe('gone');
    });
});

describe('createActionRequestCard (interactive root)', () => {
    it('renders the recommendation first, alternatives after, and always custom', () => {
        const card = createActionRequestCard({ request: request(), interactive: true });
        const root = card.element;

        expect(root.dataset.state).toBe('pending');
        expect(optionTexts(root)).toEqual(['Beta', 'Alpha', 'Gamma', 'Your own answer']);
        expect(root.querySelectorAll('.action-radio')).toHaveLength(4);
        expect(root.querySelector('.action-custom-input')).not.toBeNull();

        const options = [...root.querySelectorAll<HTMLElement>('.action-option')];
        expect(options[0].dataset.recommended).toBe('true');
        expect(options[1].dataset.recommended).toBeUndefined();
        expect(options[0].querySelector('.action-recommended')?.textContent).toBe('Recommended');

        const submit = root.querySelector<HTMLButtonElement>('.action-submit');
        expect(submit?.disabled).toBe(true);
        // Custom text is present but only enabled after choosing the custom path.
        expect(root.querySelector<HTMLTextAreaElement>('.action-custom-input')?.disabled).toBe(true);
        expect(root.querySelector('.action-status')?.textContent).toBe(
            'Choose an answer, then press Answer.'
        );
    });

    it('requires an explicit submit and sends the selected option', async () => {
        const sent: unknown[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onAnswer: async (choice) => {
                sent.push(choice);
            }
        });
        const root = card.element;
        document.body.replaceChildren(root);

        const beta = root.querySelector<HTMLInputElement>('input[value="b"]');
        beta?.click();
        // Selecting alone must NOT answer automatically.
        expect(sent).toEqual([]);
        expect(card.state()).toBe('pending');

        const submit = root.querySelector<HTMLButtonElement>('.action-submit');
        expect(submit?.disabled).toBe(false);
        submit?.click();

        expect(card.state()).toBe('submitting');
        expect(root.dataset.state).toBe('submitting');
        expect(root.querySelector<HTMLInputElement>('input[value="b"]')?.disabled).toBe(true);
        expect(submit?.disabled).toBe(true);

        await flush();

        expect(sent).toEqual([{ kind: 'option', optionId: 'b' }]);
        expect(card.state()).toBe('answered');
        expect(root.querySelector('.action-status')?.textContent).toBe('Answered: Beta');
        expect(root.querySelector<HTMLButtonElement>('.action-submit')?.hidden).toBe(true);
    });

    it('sends custom text and keeps it after a recoverable failure', async () => {
        const attempts: unknown[] = [];
        let fail = true;
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onAnswer: async (choice) => {
                attempts.push(choice);
                if (fail) throw new Error('network down');
            }
        });
        const root = card.element;

        const custom = root.querySelector<HTMLTextAreaElement>('.action-custom-input');
        expect(custom).not.toBeNull();
        custom!.value = 'read the docs';
        custom!.dispatchEvent(new Event('input'));

        expect(root.querySelector<HTMLInputElement>('input[value="__custom"]')?.checked).toBe(true);
        expect(custom!.disabled).toBe(false);

        root.querySelector<HTMLButtonElement>('.action-submit')?.click();
        await flush();

        expect(attempts).toEqual([{ kind: 'custom', text: 'read the docs' }]);
        expect(card.state()).toBe('error');
        expect(root.querySelector('.action-error')?.textContent).toBe(
            'Could not send the answer: network down'
        );
        // The user's input survives the failure and the controls are usable again.
        expect(custom!.value).toBe('read the docs');
        expect(custom!.disabled).toBe(false);
        expect(root.querySelector<HTMLButtonElement>('.action-submit')?.disabled).toBe(false);

        fail = false;
        root.querySelector<HTMLButtonElement>('.action-submit')?.click();
        await flush();

        expect(attempts).toEqual([
            { kind: 'custom', text: 'read the docs' },
            { kind: 'custom', text: 'read the docs' }
        ]);
        expect(card.state()).toBe('answered');
        expect(root.querySelector('.action-status')?.textContent).toBe('Answered: read the docs');
    });

    it('accepts the authoritative automatic answer', () => {
        const card = createActionRequestCard({ request: request(), interactive: true });
        const answer: HarnessActionAnswer = {
            requestId: 'req-1',
            choice: { kind: 'option', optionId: 'a' },
            source: 'auto',
            branchId: 'branch-9'
        };

        card.setAnswer(answer);

        expect(card.state()).toBe('answered');
        expect(card.element.querySelector('.action-status')?.textContent).toBe('Auto-answered: Alpha');
        expect(card.element.querySelector<HTMLInputElement>('input[value="a"]')?.checked).toBe(true);
        expect(card.element.querySelector<HTMLInputElement>('input[value="a"]')?.disabled).toBe(true);
    });

    it('expires controls, but a later authoritative answer still wins', () => {
        const card = createActionRequestCard({ request: request(), interactive: true });
        const root = card.element;

        card.setExpired('This question expired when the turn ended.');

        expect(card.state()).toBe('expired');
        expect(root.dataset.state).toBe('expired');
        expect(root.querySelector('.action-status')?.textContent).toBe(
            'This question expired when the turn ended.'
        );
        expect(root.querySelector<HTMLInputElement>('input[value="b"]')?.disabled).toBe(true);
        expect(root.querySelector<HTMLTextAreaElement>('.action-custom-input')?.disabled).toBe(true);
        expect(root.querySelector<HTMLButtonElement>('.action-submit')?.hidden).toBe(true);

        card.setAnswer({
            requestId: 'req-1',
            choice: { kind: 'custom', text: 'late answer' },
            source: 'owner'
        });
        expect(card.state()).toBe('answered');
        expect(root.querySelector('.action-status')?.textContent).toBe('Answered: late answer');
    });
});

describe('createActionRequestCard (read-only child)', () => {
    it('renders a static recommended list with no human controls', () => {
        // C2/R4: the provenance note is a CHILD fact (`forkAnswered`), not a
        // consequence of `interactive:false` — a settled ROOT card is read-only too and
        // must not claim a fork answered it.
        const card = createActionRequestCard({
            request: request(),
            interactive: false,
            forkAnswered: true
        });
        const root = card.element;

        expect(root.dataset.readonly).toBe('true');
        expect(root.querySelector('.action-radio')).toBeNull();
        expect(root.querySelector('.action-custom-input')).toBeNull();
        expect(root.querySelector('.action-submit')).toBeNull();
        expect(optionTexts(root)).toEqual(['Beta', 'Alpha', 'Gamma']);
        expect(root.querySelector('.action-note')?.textContent).toBe('Auto-answered by the owner fork.');
        expect(root.querySelector('.action-status')?.textContent).toBe(
            'Waiting for the automatic owner answer…'
        );
    });

    it('shows an automatic answer as resolved', () => {
        const card = createActionRequestCard({ request: request(), interactive: false });
        card.setAnswer({
            requestId: 'req-1',
            choice: { kind: 'option', optionId: 'c' },
            source: 'auto',
            branchId: 'branch-1'
        });

        expect(card.state()).toBe('answered');
        expect(card.element.querySelector('.action-status')?.textContent).toBe('Auto-answered: Gamma');
    });
});

// R2 (grouped actionRequest): the card is one member of a question group, and the
// board owns that group's progress line. These tests pin the exact transition list
// the board listens to — one notification per REAL state change, never for a
// re-statement of the same state and never for a plain selection.
describe('createActionRequestCard onStateChange', () => {
    it('reports submitting then answered for a successful submit', async () => {
        const states: ActionCardState[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onStateChange: (state) => states.push(state),
            onAnswer: async () => undefined
        });
        const root = card.element;
        document.body.replaceChildren(root);

        root.querySelector<HTMLInputElement>('input[value="b"]')?.click();
        expect(states).toEqual([]);

        root.querySelector<HTMLButtonElement>('.action-submit')?.click();
        expect(states).toEqual(['submitting']);

        await flush();
        expect(states).toEqual(['submitting', 'answered']);

        // The board normally re-applies the same authoritative answer after a mount;
        // that is not a second transition.
        card.setAnswer({
            requestId: 'req-1',
            choice: { kind: 'option', optionId: 'b' },
            source: 'owner'
        });
        expect(states).toEqual(['submitting', 'answered']);
    });

    it('reports a recoverable failure, its pending recovery, and the retry', async () => {
        const states: ActionCardState[] = [];
        let fail = true;
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onStateChange: (state) => states.push(state),
            onAnswer: async () => {
                if (fail) throw new Error('network down');
            }
        });
        const root = card.element;
        document.body.replaceChildren(root);

        root.querySelector<HTMLInputElement>('input[value="a"]')?.click();
        root.querySelector<HTMLButtonElement>('.action-submit')?.click();
        expect(states).toEqual(['submitting']);

        await flush();
        expect(states).toEqual(['submitting', 'error']);

        // Selecting again after the error is the documented recovery path.
        root.querySelector<HTMLInputElement>('input[value="b"]')?.click();
        expect(states).toEqual(['submitting', 'error', 'pending']);

        fail = false;
        root.querySelector<HTMLButtonElement>('.action-submit')?.click();
        expect(states).toEqual(['submitting', 'error', 'pending', 'submitting']);

        await flush();
        expect(states).toEqual(['submitting', 'error', 'pending', 'submitting', 'answered']);

        // Answered never regresses to expired, so no further notification.
        card.setExpired('This question expired when the turn ended.');
        expect(states).toEqual(['submitting', 'error', 'pending', 'submitting', 'answered']);
        expect(card.state()).toBe('answered');
    });

    it('reports expiration once and still accepts a later authoritative answer', () => {
        const states: ActionCardState[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onStateChange: (state) => states.push(state)
        });
        document.body.replaceChildren(card.element);

        card.setExpired('This question expired when the turn ended.');
        card.setExpired('a repeated expiry is not a transition');
        expect(states).toEqual(['expired']);

        card.setAnswer({
            requestId: 'req-1',
            choice: { kind: 'custom', text: 'late answer' },
            source: 'owner'
        });
        expect(states).toEqual(['expired', 'answered']);
    });

    it('reports the recorded initial answer at construction', () => {
        const states: ActionCardState[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: false,
            answer: {
                requestId: 'req-1',
                choice: { kind: 'option', optionId: 'b' },
                source: 'owner'
            },
            onStateChange: (state) => states.push(state)
        });

        expect(states).toEqual(['answered']);
        expect(card.state()).toBe('answered');
    });

    it('reports the read-only expiry path too', () => {
        const states: ActionCardState[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: false,
            onStateChange: (state) => states.push(state)
        });
        document.body.replaceChildren(card.element);

        card.setExpired('This question expired when the turn ended.');
        expect(states).toEqual(['expired']);
        expect(card.element.dataset.state).toBe('expired');
    });
});

// D7: the custom path used to have NO client-side bound, so the only feedback for
// an over-limit answer was a server 400 after the round trip
// (`actionRequest.choice.text is N characters; the maximum is 4000.`). The three
// surfaces below must agree with `ACTION_CUSTOM_TEXT_MAX` and with each other.
describe('custom answer length bound (D7)', () => {
    it('caps the textarea and paints the live count from the shared limit', () => {
        const card = createActionRequestCard({ request: request(), interactive: true });
        const root = card.element;
        const custom = root.querySelector<HTMLTextAreaElement>('.action-custom-input');
        const counter = root.querySelector<HTMLElement>('.action-custom-counter');

        expect(custom?.maxLength).toBe(ACTION_CUSTOM_TEXT_MAX);
        expect(custom?.maxLength).toBe(4000);
        expect(counter?.textContent).toBe('0 / 4000');
        expect(counter?.dataset.over).toBe('false');

        custom!.value = 'hello';
        custom!.dispatchEvent(new Event('input'));

        expect(counter?.textContent).toBe('5 / 4000');
        expect(counter?.dataset.over).toBe('false');
        // Typing selects the custom path, so the now-valid answer is submittable.
        expect(root.querySelector<HTMLButtonElement>('.action-submit')?.disabled).toBe(false);
    });

    it('accepts exactly the limit and refuses an over-limit assigned value', async () => {
        const sent: unknown[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onAnswer: async (choice) => {
                sent.push(choice);
            }
        });
        const root = card.element;
        const custom = root.querySelector<HTMLTextAreaElement>('.action-custom-input');
        const counter = root.querySelector<HTMLElement>('.action-custom-counter');
        const submit = root.querySelector<HTMLButtonElement>('.action-submit');

        // The browser's maxLength stops typing/paste, but a programmatic assignment
        // can still exceed it; the submit guard must be the second line of defence.
        custom!.value = 'x'.repeat(ACTION_CUSTOM_TEXT_MAX + 1);
        custom!.dispatchEvent(new Event('input'));

        expect(counter?.textContent).toBe('4001 / 4000');
        expect(counter?.dataset.over).toBe('true');
        expect(submit?.disabled).toBe(true);

        submit?.click();
        await flush();
        expect(sent).toEqual([]);
        expect(card.state()).toBe('pending');

        custom!.value = 'y'.repeat(ACTION_CUSTOM_TEXT_MAX);
        custom!.dispatchEvent(new Event('input'));

        expect(counter?.textContent).toBe('4000 / 4000');
        expect(counter?.dataset.over).toBe('false');
        expect(submit?.disabled).toBe(false);

        submit?.click();
        await flush();
        expect(sent).toEqual([{ kind: 'custom', text: 'y'.repeat(ACTION_CUSTOM_TEXT_MAX) }]);
        expect(card.state()).toBe('answered');
    });

    it('measures the counter with the same trimmed length the submit guard uses', async () => {
        const sent: unknown[] = [];
        const card = createActionRequestCard({
            request: request(),
            interactive: true,
            onAnswer: async (choice) => {
                sent.push(choice);
            }
        });
        const root = card.element;
        const custom = root.querySelector<HTMLTextAreaElement>('.action-custom-input');
        const counter = root.querySelector<HTMLElement>('.action-custom-counter');
        const submit = root.querySelector<HTMLButtonElement>('.action-submit');

        // 4001 RAW characters whose only excess is a leading space: the server validates
        // the trimmed text (4000), so the counter must report that same measure. Counting
        // the raw length would paint "4001 / 4000" + `data-over` while the guard (and the
        // server) accepted the answer — two statements about the same string.
        custom!.value = ` ${'x'.repeat(ACTION_CUSTOM_TEXT_MAX)}`;
        custom!.dispatchEvent(new Event('input'));

        expect(counter?.textContent).toBe('4000 / 4000');
        expect(counter?.dataset.over).toBe('false');
        expect(submit?.disabled).toBe(false);

        submit?.click();
        await flush();

        expect(sent).toEqual([{ kind: 'custom', text: 'x'.repeat(ACTION_CUSTOM_TEXT_MAX) }]);
        expect(card.state()).toBe('answered');
        // The submitted text is the TRIMMED one, exactly what the server bounds.
        expect(root.querySelector('.action-status')?.textContent).toBe(
            `Answered: ${'x'.repeat(ACTION_CUSTOM_TEXT_MAX)}`
        );

        // The opposite direction still reports the truth: over the bound after trim.
        const over = createActionRequestCard({ request: request(), interactive: true });
        const overCustom = over.element.querySelector<HTMLTextAreaElement>('.action-custom-input');
        const overCounter = over.element.querySelector<HTMLElement>('.action-custom-counter');
        overCustom!.value = `${'y'.repeat(ACTION_CUSTOM_TEXT_MAX + 1)} `;
        overCustom!.dispatchEvent(new Event('input'));

        expect(overCounter?.textContent).toBe('4001 / 4000');
        expect(overCounter?.dataset.over).toBe('true');
        expect(over.element.querySelector<HTMLButtonElement>('.action-submit')?.disabled).toBe(true);
    });

    it('does not count a non-custom option against the custom bound', () => {
        const card = createActionRequestCard({ request: request(), interactive: true });
        const root = card.element;
        document.body.replaceChildren(root);

        // The textarea may hold a long stale draft while an option is selected; the
        // option answer is what is sent, so the custom over-limit state must not
        // disable the submit button.
        root.querySelector<HTMLTextAreaElement>('.action-custom-input')!.value = 'z'.repeat(
            ACTION_CUSTOM_TEXT_MAX + 1
        );
        root.querySelector<HTMLInputElement>('input[value="b"]')?.click();

        expect(root.querySelector<HTMLButtonElement>('.action-submit')?.disabled).toBe(false);
    });
});

