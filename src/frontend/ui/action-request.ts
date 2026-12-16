// Interactive actionRequest card (N3 / A1).
//
// One card per `action_request` event. The card is the ONLY place a human can
// answer a model's bounded question, and the only place a fork/autoanswer child
// request is shown read-only:
//
//   - ROOT requests (no `thread`) are interactive: the recommended option is
//     highlighted first, every alternative follows it, and a free-text ("custom")
//     answer is ALWAYS available (the frozen request contract sets allowCustom).
//   - NON-ROOT requests (thread.kind delegation/fork/autoanswer) are read-only.
//     The immediate owner fork answers them automatically, so human buttons here
//     would invite an answer that can never be sent. The card still reports the
//     question and its pending/resolved state.
//
// Interaction rules:
//   - selecting a recommendation is NEVER automatic; the user must select a radio
//     (or type custom text) and press Answer explicitly;
//   - while the POST is in flight every control is disabled ("submitting");
//   - a failure is recoverable: the chosen option and the custom text are kept,
//     the error is shown, and the controls are enabled again;
//   - `setAnswer` is the authoritative update from an `action_answer` event (the
//     source may be 'owner' or 'auto') and always wins over local guessing;
//   - `setExpired` is terminal (turn cancelled/failed/done, or a session switch):
//     the controls are disabled and the reason is shown. An answered card never
//     regresses to expired.
//
// Styling lives in src/frontend/styles.css (`.action-request`, `.action-option`,
// `.action-custom`, `.action-status`, `.action-error`). This module owns only the
// DOM and state; networking/routing is the turn board's answer callback.

import type { HarnessActionAnswer, HarnessActionChoice, HarnessActionRequest } from '../../types';

// D7: the server refuses a custom answer longer than
// `ACTION_REQUEST_LIMITS.customTextMax` (`packages/underload/harness/src/engine/core/action.ts`,
// validated by `actionShaChoice`) with HTTP 400
// (`actionRequest.choice.text is N characters; the maximum is 4000.`). The
// frontend package does not depend on the server package, so the same literal is
// mirrored here rather than imported across packages. The textarea maxLength, the
// visible counter and the submit guard all read THIS constant, so they cannot
// disagree with each other.
export const ACTION_CUSTOM_TEXT_MAX = 4000;

export type ActionCardState = 'pending' | 'submitting' | 'answered' | 'expired' | 'error';

export type ActionRequestCard = {
    element: HTMLElement;
    requestId: string;
    state: () => ActionCardState;
    // Authoritative answer from an action_answer event (owner or auto). Applies to
    // expired/submitting cards too: the record is newer than any local projection.
    setAnswer: (answer: HarnessActionAnswer) => void;
    // Terminal, recoverable-in-DOM state. The card keeps the question visible.
    setExpired: (reason: string) => void;
    destroy: () => void;
};

export type ActionRequestCardOptions = {
    request: HarnessActionRequest;
    // Root request = human-interactive. Non-root (autoanswer/fork child) = read-only.
    interactive: boolean;
    // PROVENANCE, not interactivity (C2/R4): true only when this request belongs to a
    // CHILD thread whose immediate owner answers it automatically. The note below
    // claims "the owner fork answered it", so it may rest ONLY on this flag — a settled
    // ROOT request is `interactive:false` as well, and deriving the note from that flag
    // is what printed "Auto-answered by the owner fork" under a human answer.
    forkAnswered?: boolean;
    // Initial authoritative answer (a replayed action_answer) or expiry (a settled
    // historical turn). Both are optional; a live pending root request has neither.
    answer?: HarnessActionAnswer;
    expired?: string;
    // Sends the human choice. Undefined for a read-only card or when the page has no
    // routing callback; submission then reports a recoverable local error.
    onAnswer?: (choice: HarnessActionChoice) => Promise<void>;
    // R2 (grouped actionRequest): reports every REAL state transition so the turn
    // board can repaint the progress line of the group this card belongs to
    // (`pending` -> `submitting` -> `answered`/`error`, and expiry). It is NOT
    // invoked for the initial `pending` state — the board reads `card.state()`
    // right after creating the card — and never twice for the same value.
    onStateChange?: (state: ActionCardState) => void;
};

// Human-readable text for an answer. Option ids resolve to their label; an id
// that is not in the request (a server-side legacy answer) falls back to the raw
// id so the card never claims a different option. Custom answers are verbatim.
export const actionChoiceText = (request: HarnessActionRequest, choice: HarnessActionChoice): string => {
    if (choice.kind === 'custom') return choice.text;

    const option = request.options.find((candidate) => candidate.id === choice.optionId);
    return option?.label ?? choice.optionId;
};

// Unique DOM ids. A module counter is enough: one document.
let nextId = 0;

const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (className !== undefined) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
};

// Recommended option first; alternatives keep the request's order. The server
// guarantees `recommended` names an option, but a malformed/legacy payload must
// still render: then nothing is highlighted and the original order is kept.
const orderedOptions = (request: HarnessActionRequest) => {
    const recommended = request.options.find((option) => option.id === request.recommended);
    const alternatives = request.options.filter((option) => option.id !== request.recommended);

    return recommended === undefined
        ? { recommended: undefined, options: request.options }
        : { recommended, options: [recommended, ...alternatives] };
};

export const createActionRequestCard = (options: ActionRequestCardOptions): ActionRequestCard => {
    const { request } = options;
    const cardId = `action-${++nextId}`;
    const questionId = `${cardId}-question`;
    const customId = `${cardId}-custom`;
    const radioName = `${cardId}-choice`;

    const root = el('section', 'action-request');
    root.dataset.requestId = request.requestId;
    root.setAttribute('role', 'group');
    root.setAttribute('aria-labelledby', questionId);

    const question = el('p', 'action-question', request.question);
    question.id = questionId;
    root.append(question);

    // A settled ROOT request has no controls either, so `readonly` stays tied to
    // interactivity (no radios/textarea/button). The note is a different fact.
    if (!options.interactive) root.dataset.readonly = 'true';

    // C2/R4: the note states WHO answered, so it rests on provenance alone — a CHILD
    // request (`forkAnswered`, from `entry.key !== ROOT_KEY`) whose recorded answer did
    // not come from the human. A root card, settled or reloaded, never claims a fork.
    const ownerForkNote =
        options.forkAnswered === true && options.answer?.source !== 'owner'
            ? el('p', 'action-note', 'Auto-answered by the owner fork.')
            : undefined;
    if (ownerForkNote !== undefined) root.append(ownerForkNote);

    // An `action_answer` with `source:'owner'` is the human speaking, so a fork note
    // mounted earlier is false from that frame on and must leave the DOM.
    const clearOwnerForkNote = (): void => {
        ownerForkNote?.remove();
    };

    const { recommended, options: ordered } = orderedOptions(request);

    // Read-only rendering: static option list, recommended first and labelled.
    // No radios, textarea or submit button, because a human answer cannot be sent.
    if (!options.interactive) {
        const list = el('ul', 'action-options action-options-static');
        for (const option of ordered) {
            const item = el('li', 'action-option-static');
            if (option.id === recommended?.id) item.dataset.recommended = 'true';
            item.append(el('span', 'action-option-label', option.label));
            if (option.id === recommended?.id) item.append(el('span', 'action-recommended', 'Recommended'));
            if (option.description !== undefined) {
                item.append(el('span', 'action-option-description', option.description));
            }
            list.append(item);
        }
        root.append(list);
    }

    const optionsHost = options.interactive ? el('div', 'action-options') : undefined;
    optionsHost?.setAttribute('role', 'radiogroup');
    optionsHost?.setAttribute('aria-labelledby', questionId);

    // One radio per option (+ the always-present custom path). The label wraps the
    // whole row, so clicking the text selects it; the radio input is a real radio
    // for keyboard/assistive use.
    const radios: Array<{ optionId: string; input: HTMLInputElement }> = [];
    if (optionsHost !== undefined) {
        for (const option of ordered) {
            const label = el('label', 'action-option');
            if (option.id === recommended?.id) label.dataset.recommended = 'true';

            const input = el('input', 'action-radio');
            input.type = 'radio';
            input.name = radioName;
            input.value = option.id;
            input.id = `${cardId}-${option.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;

            const body = el('span', 'action-option-body');
            const line = el('span', 'action-option-line');
            line.append(el('span', 'action-option-label', option.label));
            if (option.id === recommended?.id) line.append(el('span', 'action-recommended', 'Recommended'));
            body.append(line);
            if (option.description !== undefined) {
                body.append(el('span', 'action-option-description', option.description));
            }

            label.append(input, body);
            optionsHost.append(label);
            radios.push({ optionId: option.id, input });
        }

        // ALWAYS custom: the free-text path is part of the frozen contract, not an
        // optional extra, so it is rendered even when every option is offered.
        const customLabel = el('label', 'action-option action-custom');
        const customRadio = el('input', 'action-radio');
        customRadio.type = 'radio';
        customRadio.name = radioName;
        customRadio.value = '__custom';
        customRadio.id = customId;
        const customBody = el('span', 'action-option-body');
        customBody.append(el('span', 'action-option-label', 'Your own answer'));
        customLabel.append(customRadio, customBody);
        optionsHost.append(customLabel);
        radios.push({ optionId: '__custom', input: customRadio });

        const customInput = el('textarea', 'action-custom-input');
        customInput.id = `${customId}-text`;
        customInput.rows = 2;
        customInput.placeholder = 'Type a custom answer';
        customInput.setAttribute('aria-label', 'Custom answer');
        // D7: stop the user from ever typing past the server's contract. The
        // browser enforces this on typing/paste; the `hasChoice`/`buildChoice`
        // guards below also cover a programmatically assigned value, which
        // maxLength alone does not.
        customInput.maxLength = ACTION_CUSTOM_TEXT_MAX;
        // Visible live count. `aria-describedby` (not `aria-live`) keeps the
        // count discoverable without announcing every keystroke; the status line
        // owns the polite live region.
        const customCounter = el('span', 'action-custom-counter');
        customCounter.id = `${customId}-counter`;
        customInput.setAttribute('aria-describedby', customCounter.id);
        optionsHost.append(customInput, customCounter);

        root.append(optionsHost);

        const controls = el('div', 'action-controls');
        const submit = el('button', 'button primary action-submit', 'Answer');
        submit.type = 'button';
        const status = el('span', 'action-status');
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        const error = el('p', 'action-error');
        error.hidden = true;
        error.setAttribute('role', 'alert');
        controls.append(submit, status);
        root.append(controls, error);

        // --- card state ---------------------------------------------------
        let state: ActionCardState = 'pending';
        let selected: string | undefined;

        const allInputs = (): HTMLInputElement[] => radios.map((radio) => radio.input);
        const customSelected = (): boolean => selected === '__custom';
        // D7: the server validates the TRIMMED custom text against 4000, so the
        // client does too. `maxLength` already bounds typing, but an assigned value
        // can exceed it (a test/embedding), and submitting that would only earn a
        // 400 the user cannot fix from here.
        const customTextTooLong = (): boolean =>
            customInput.value.trim().length > ACTION_CUSTOM_TEXT_MAX;
        const hasChoice = (): boolean =>
            selected === '__custom'
                ? customInput.value.trim().length > 0 && !customTextTooLong()
                : selected !== undefined;

        const paintCounter = (): void => {
            // D7: the server validates the TRIMMED text and `customTextTooLong` measures
            // exactly that. The counter must use the same measure, or a programmatically
            // assigned value whose excess is whitespace would read "4001 / 4000" with
            // `data-over` while the Answer button stayed enabled — two surfaces
            // contradicting each other about the same string.
            customCounter.textContent = `${customInput.value.trim().length} / ${ACTION_CUSTOM_TEXT_MAX}`;
            customCounter.dataset.over = customTextTooLong() ? 'true' : 'false';
        };

        const paint = (): void => {
            root.dataset.state = state;
            const locked = state !== 'pending' && state !== 'error';
            for (const input of allInputs()) input.disabled = locked;
            customInput.disabled = locked || !customSelected();
            submit.hidden = state === 'answered' || state === 'expired';
            paintCounter();
            submit.disabled = locked || !hasChoice();
            submit.textContent = state === 'submitting' ? 'Sending…' : 'Answer';
        };

        // The ONE state writer: paint first (so an observer reading `dataset.state`
        // agrees with the value it is told) and notify only on a real transition.
        const applyState = (next: ActionCardState): void => {
            const changed = state !== next;
            state = next;
            paint();
            if (changed) options.onStateChange?.(state);
        };

        const choose = (value: string): void => {
            if (state !== 'pending' && state !== 'error') return;
            selected = value;
            for (const radio of radios) radio.input.checked = radio.optionId === value;
            error.hidden = true;
            // Selecting again after a failed submit is the failure-recovery
            // transition (`error` -> `pending`); selecting while pending keeps the
            // same state and only repaints the controls.
            applyState(state === 'error' ? 'pending' : state);
        };

        for (const radio of radios) {
            radio.input.addEventListener('change', () => {
                if (!radio.input.checked) return;
                choose(radio.optionId);
                if (radio.optionId === '__custom') customInput.focus();
            });
        }

        // Typing is itself a selection: the user should not have to click the
        // custom radio first. The text stays when they go back to an option so a
        // failed submit can be retried without retyping.
        customInput.addEventListener('input', () => {
            if (state === 'answered' || state === 'expired' || state === 'submitting') return;
            if (!customSelected()) {
                selected = '__custom';
                for (const radio of radios) radio.input.checked = radio.optionId === '__custom';
            }
            error.hidden = true;
            // Typing after a failed submit is the same `error` -> `pending` recovery;
            // the ternary must see the ORIGINAL state, so it replaces the old assignment.
            applyState(state === 'error' ? 'pending' : state);
        });

        const buildChoice = (): HarnessActionChoice | undefined => {
            if (selected === undefined) return undefined;
            if (selected === '__custom') {
                const text = customInput.value.trim();
                // D7: an over-limit answer is never sent (the disabled button is the
                // visible guard; this is the programmatic-click guard).
                return text.length === 0 || text.length > ACTION_CUSTOM_TEXT_MAX
                    ? undefined
                    : { kind: 'custom', text };
            }

            return { kind: 'option', optionId: selected };
        };

        submit.addEventListener('click', () => {
            if (state !== 'pending' && state !== 'error') return;

            const choice = buildChoice();
            if (choice === undefined) return;

            if (options.onAnswer === undefined) {
                error.textContent = 'This page cannot send an answer; reload and try again.';
                error.hidden = false;
                applyState('error');
                return;
            }

            error.hidden = true;
            applyState('submitting');

            void options
                .onAnswer(choice)
                .then(() => {
                    // The action_answer event may already have settled the card (it
                    // is authoritative, including an automatic answer). Only a card
                    // still in flight is completed from the successful POST.
                    if (state !== 'submitting') return;
                    status.textContent = `Answered: ${actionChoiceText(request, choice)}`;
                    applyState('answered');
                })
                .catch((cause: unknown) => {
                    // A turn/session expiry during the round trip is terminal; the
                    // failure must not reopen controls the board already disabled.
                    if (state !== 'submitting') return;

                    error.textContent = `Could not send the answer: ${
                        cause instanceof Error ? cause.message : String(cause)
                    }`;
                    error.hidden = false;
                    // Keep the user's choice/text; only the status line changes.
                    applyState('error');
                });
        });

        // --- authoritative updates ---------------------------------------
        const setAnswer = (answer: HarnessActionAnswer): void => {
            // C2/R4: a human answer retires the owner-fork note (see `ownerForkNote`).
            if (answer.source === 'owner') clearOwnerForkNote();
            selected =
                answer.choice.kind === 'option'
                    ? answer.choice.optionId
                    : '__custom';
            if (answer.choice.kind === 'custom') customInput.value = answer.choice.text;
            for (const radio of radios) radio.input.checked = radio.optionId === selected;
            const prefix = answer.source === 'auto' ? 'Auto-answered' : 'Answered';
            status.textContent = `${prefix}: ${actionChoiceText(request, answer.choice)}`;
            error.hidden = true;
            applyState('answered');
        };

        const setExpired = (reason: string): void => {
            if (state === 'answered') return;
            status.textContent = reason;
            error.hidden = true;
            applyState('expired');
        };

        const applyInitial = (): void => {
            if (options.answer !== undefined) {
                setAnswer(options.answer);
                return;
            }
            if (options.expired !== undefined) {
                setExpired(options.expired);
                return;
            }
            status.textContent = 'Choose an answer, then press Answer.';
            paint();
        };

        applyInitial();

        return {
            element: root,
            requestId: request.requestId,
            state: () => state,
            setAnswer,
            setExpired,
            destroy: (): void => {
                root.remove();
            }
        };
    }

    // Read-only cards share the same status surface, minus every control.
    const status = el('span', 'action-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    root.append(status);

    let state: ActionCardState = 'pending';
    const paint = (): void => {
        root.dataset.state = state;
    };

    // Same contract as the interactive branch: notify only a REAL transition.
    const applyState = (next: ActionCardState): void => {
        const changed = state !== next;
        state = next;
        paint();
        if (changed) options.onStateChange?.(state);
    };

    const setAnswer = (answer: HarnessActionAnswer): void => {
        // C2/R4: a human answer retires the owner-fork note (see `ownerForkNote`).
        if (answer.source === 'owner') clearOwnerForkNote();
        const prefix = answer.source === 'auto' ? 'Auto-answered' : 'Answered';
        status.textContent = `${prefix}: ${actionChoiceText(request, answer.choice)}`;
        applyState('answered');
    };

    const setExpired = (reason: string): void => {
        if (state === 'answered') return;
        status.textContent = reason;
        applyState('expired');
    };

    if (options.answer !== undefined) setAnswer(options.answer);
    else if (options.expired !== undefined) setExpired(options.expired);
    else {
        status.textContent = 'Waiting for the automatic owner answer…';
        paint();
    }

    return {
        element: root,
        requestId: request.requestId,
        state: () => state,
        setAnswer,
        setExpired,
        destroy: (): void => {
            root.remove();
        }
    };
};
