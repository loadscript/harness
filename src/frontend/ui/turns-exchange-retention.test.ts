// R-UI-1: a settled question is a LIVE surface, not history.
//
// The reported defect: a question the human already answered stayed on screen (with
// its "answered · <option>" notice) after the NEXT turn of the same conversation
// began, because every exchange of one persistent thread shares one `.conversation`
// host and nothing pruned the older exchange.
//
// The rule pinned here:
//   - every direct `.turn-row` of a conversation except the newest is marked
//     `data-older-exchange="true"` at placement time;
//   - an `answered`/`expired` card (and the compiled `answer`-tone notice that echoes
//     it) in an older exchange is REMOVED from the DOM, not collapsed or hidden, and
//     its group wrapper leaves with it;
//   - pending/submitting/error cards stay — they are still actionable/recoverable;
//   - a card that settles AFTER the next exchange began (late answer, terminal
//     expiry) is removed in that transition, not on a later paint;
//   - reload/hydration and repaint read the live marker, so a removed surface cannot
//     come back;
//   - a different conversation is untouched, and when the newest exchange is deleted
//     the surviving one becomes newest again: marker cleared AND its settled surfaces
//     restored EAGERLY from the last compiled tree it was given. (A raw-event tile owns
//     no compiled tree and still needs the next render/reload.)
//
// `SessionTurn.events` / the server record are NOT touched: this is a render rule.
//
// Run: yarn vitest run --config src/frontend/vitest.config.ts ui/turns-exchange-retention.test.ts

import type { SessionView } from '../../server/protocol';
import type { DisplayActionSummary, DisplayStep, TurnDisplay, TurnSection, TurnSummary } from '../../shared/turn-display';
import type { HarnessEvent, SessionTurn } from '../../server/protocol';
import type { HarnessActionAnswer, HarnessActionRequest } from '../../types';
import type {
    DisplayNode as WireNode,
    DisplayStep as WireStep,
    TurnDisplay as WireTurnDisplay,
    TurnSection as WireTurnSection
} from '../../shared/harness-api';
import { projectDisplay, projectStep } from '../display-project';
import { createTurnBoard } from './turns';
import type { ActionRequestHydration } from './turns';
import type { SessionThreadEntry } from './threads';

const T = 1_700_000_000_000;

// --- compiled fixtures -----------------------------------------------------

const actionStep = (
    turnId: string,
    requestId: string,
    answered: boolean
): TurnSection['nodes'][number] => ({
    kind: 'action',
    id: '1',
    turnId,
    sectionId: `${turnId}:0`,
    callId: 'call-1',
    name: 'Which path?',
    state: answered ? 'ok' : 'running',
    action: {
        requestId,
        question: 'Which path?',
        options: [
            { id: 'a', label: 'Path A' },
            { id: 'b', label: 'Path B' }
        ],
        recommended: 'a',
        allowCustom: true,
        ...(answered
            ? { answered: { choice: { kind: 'option', optionId: 'a' }, source: 'owner' } }
            : {}),
        expired: false
    },
    detail: { stepId: '1', hasResult: answered, truncated: false }
});

const answerNotice = (id: string): TurnSection['nodes'][number] => ({
    kind: 'notice',
    id,
    tone: 'answer',
    text: 'answered · Path A',
    stepId: '1'
});

const wakeNotice = (id: string): TurnSection['nodes'][number] => ({
    kind: 'notice',
    id,
    tone: 'wake',
    text: 'a wake line'
});

const section = (turnId: string, nodes: TurnSection['nodes']): TurnSection =>
    ({
        id: `${turnId}:0`,
        rank: 'A',
        agent: 'writer',
        agentLabel: 'WR1',
        state: 'done',
        nodes,
        startedAt: T,
        endedAt: T + 100,
        threadId: 'thread-1',
        threadLabel: 'WR1'
    }) as unknown as TurnSection;

const summary = (
    id: string,
    threadId: string,
    state: 'done' | 'streaming',
    index = 0
): TurnSummary =>
    ({
        id,
        index,
        prompt: id,
        status: state === 'streaming' ? 'running' : 'done',
        state,
        threadId,
        threadLabel: 'WR1',
        updatedAt: T + 100,
        sectionCount: 1,
        stepCount: 0,
        activeAgents: ['writer'],
        blocks: []
    }) as TurnSummary;

const display = (turnId: string, sections: TurnSection[]): TurnDisplay => ({ turnId, sections });

const viewOf = (
    entries: Array<{ summary: TurnSummary; sections: TurnSection[] }>
): SessionView =>
    ({
        id: 's1',
        harness: 'writer',
        status: 'idle',
        model: 'm1',
        createdAt: 1,
        updatedAt: T + 100,
        turns: entries.map((entry) => entry.summary),
        displays: Object.fromEntries(
            entries.map((entry) => [
                entry.summary.id,
                display(entry.summary.id, entry.sections)
            ])
        )
    }) as unknown as SessionView;

const roster: SessionThreadEntry[] = [
    // The board groups by the turn's `threadId`; the roster makes the conversation
    // label deterministic (the rule itself does not depend on the roster).
    {
        id: 'thread-1',
        agent: 'Writer',
        origin: 'host',
        status: 'idle',
        sequence: 1,
        label: 'WR1'
    },
    {
        id: 'thread-2',
        agent: 'Writer',
        origin: 'host',
        status: 'idle',
        sequence: 2,
        label: 'WR2'
    }
];

const mounted = () => {
    const board = createTurnBoard({});
    document.body.replaceChildren(board.element);
    board.bindSession('s1');
    board.setThreads(roster);

    return board;
};

const rowsOf = (board: ReturnType<typeof mounted>): HTMLElement[] => [
    ...board.element.querySelectorAll<HTMLElement>('.conversation[data-thread-id="thread-1"] > .turn-row')
];

const hostOf = (board: ReturnType<typeof mounted>, threadId: string): HTMLElement =>
    board.element.querySelector<HTMLElement>(`.conversation[data-thread-id="${threadId}"]`) as HTMLElement;

const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
};

// --- SHIPPED-WIRE fixtures (R-UI-1 / C1) ------------------------------------
//
// Everything in the C1 describes below is built the way the display route actually
// authors it, then run through the PRODUCTION projection (`projectDisplay` /
// `projectStep`) before the board sees it.
//
// `wireStepOf` takes an OPTIONAL action summary so both shapes can be stated explicitly:
//   - the primary tests pass `wireAnsweredQuestion(...)`, the REAL shipped shape: the
//     projector mints `action` with the recorded `answered` and `expired: false`
//     (turn-projector.ts:3694/3733/4029) and the display route transports it verbatim
//     (api.ts:5745 spreads `projector.display()` and casts);
//   - the separate `defensive` describe omits it, covering a relay/older producer that
//     drops the field. The board must still settle from `state` and recover the recorded
//     answer from the one lazy detail read. That is the fallback, NOT the shipped shape.
//
// The projector pushes a step into `section.nodes` under its own kind vocabulary
// (`tool` / `action`, turn-display.ts:675), so the shipped node array carries records
// the spec's `DisplayNode` union does not name. The cast is the same boundary
// assertion `projectNode` itself makes (display-project.ts header, point 3).
const wireStepOf = (
    turnId: string,
    state: WireStep['state'],
    action?: DisplayActionSummary
): WireStep & { action?: DisplayActionSummary } => ({
    kind: 'action',
    id: '1',
    turnId,
    sectionId: `${turnId}:0`,
    callId: 'call-1',
    name: 'Which path?',
    state,
    ...(action === undefined ? {} : { action })
});

const wireNodeOf = (step: WireStep): WireNode => step as unknown as WireNode;

const wireQuestion = (requestId: string): DisplayActionSummary => ({
    requestId,
    question: 'Which path?',
    options: [
        { id: 'a', label: 'Path A' },
        { id: 'b', label: 'Path B' }
    ],
    recommended: 'a',
    allowCustom: true,
    expired: false
});

const wireAnsweredQuestion = (requestId: string): DisplayActionSummary => ({
    ...wireQuestion(requestId),
    answered: { choice: { kind: 'option', optionId: 'a' }, source: 'owner' }
});

const wireAnswerNotice = (id: string): WireNode =>
    ({ kind: 'notice', id, tone: 'answer', text: 'answered · Path A', stepId: '1' }) as WireNode;

const wireSection = (turnId: string, nodes: WireNode[], threadId: string): WireTurnSection => ({
    id: `${turnId}:0`,
    rank: 'A',
    agent: 'writer',
    agentLabel: 'WR1',
    state: 'done',
    nodes,
    startedAt: T,
    endedAt: T + 100,
    threadId,
    threadLabel: threadId === 'thread-1' ? 'WR1' : 'WR2'
});

const wireDisplay = (
    turnId: string,
    nodes: WireNode[],
    threadId = 'thread-1'
): WireTurnDisplay => ({
    turnId,
    revision: 1,
    sections: [wireSection(turnId, nodes, threadId)]
});

// A view whose displays have gone through the production projection. The summary
// stays the board's own internal row shape (it is not part of the reported gap), but
// the tree the board paints is exactly `projectDisplay(wire)`.
const wireViewOf = (
    entries: Array<{ summary: TurnSummary; display: WireTurnDisplay }>
): SessionView =>
    ({
        id: 's1',
        harness: 'writer',
        status: 'idle',
        model: 'm1',
        createdAt: 1,
        updatedAt: T + 100,
        turns: entries.map((entry) => entry.summary),
        displays: Object.fromEntries(
            entries.map((entry) => [entry.summary.id, projectDisplay(entry.display)])
        )
    }) as unknown as SessionView;

// --- raw fixtures ----------------------------------------------------------

const request: HarnessActionRequest = {
    requestId: 'req-1',
    question: 'Which path?',
    recommended: 'a',
    options: [
        { id: 'a', label: 'Path A' },
        { id: 'b', label: 'Path B' }
    ],
    allowCustom: true
};

const answer: HarnessActionAnswer = {
    requestId: 'req-1',
    choice: { kind: 'option', optionId: 'a' },
    source: 'owner'
};

const requestEvent = (): HarnessEvent => ({
    type: 'action_request',
    agent: 'writer',
    callId: 'call-1',
    request
});

const answerEvent = (): HarnessEvent => ({
    type: 'action_answer',
    agent: 'writer',
    requestId: answer.requestId,
    answer
});

const recordOf = (id: string, events: HarnessEvent[]): SessionTurn => ({
    id,
    index: 0,
    prompt: id,
    status: 'done',
    startedAt: T,
    updatedAt: T + 100,
    threadId: 'thread-1',
    threadLabel: 'WR1',
    events,
    eventTimes: events.map((_event, index) => T + index)
});

describe('settled cards leave an older exchange (R-UI-1)', () => {
    it('removes the answered card and its ANSWER notice, keeps the newer pending card', () => {
        // Turn 1: answered question + its compiled echo + a wake line (not a question).
        // Turn 2: still running, so its question is genuinely answerable.
        const board = mounted();
        board.hydrateView(
            viewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'done'),
                    sections: [
                        section('turn-1', [
                            actionStep('turn-1', 'req-1', true),
                            answerNotice('2'),
                            wakeNotice('3')
                        ])
                    ]
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming'),
                    sections: [section('turn-2', [actionStep('turn-2', 'req-2', false)])]
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        expect(rows[0].dataset.olderExchange).toBe('true');
        expect(rows[1].dataset.olderExchange).toBeUndefined();

        // Removed, not hidden: no card and no wrapper to leave a blank row.
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.action-group')).toHaveLength(0);
        // The compiled echo leaves with its question; the wake line is not a question.
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
        expect(rows[0].querySelector('.agent-notice[data-tone="wake"] .agent-notice-text')?.textContent).toBe(
            'a wake line'
        );

        // The newest exchange is untouched and its question is still answerable.
        const pending = rows[1].querySelector<HTMLElement>('.action-request');
        expect(pending?.dataset.state).toBe('pending');
        expect(pending?.querySelector('.action-submit')).not.toBeNull();
    });

    it('removes an expired card from an older settled exchange', () => {
        const board = mounted();
        board.hydrateView(
            viewOf([
                {
                    // A settled turn with NO recorded answer opens its card expired.
                    summary: summary('turn-1', 'thread-1', 'done'),
                    sections: [section('turn-1', [actionStep('turn-1', 'req-1', false)])]
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming'),
                    sections: [section('turn-2', [actionStep('turn-2', 'req-2', false)])]
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.action-group')).toHaveLength(0);
        expect(rows[1].querySelectorAll('.action-request')).toHaveLength(1);
    });

    it('keeps a pending card in the older exchange until it is answered, then removes it', () => {
        const board = (() => {
            const created = createTurnBoard({});
            document.body.replaceChildren(created.element);
            return created;
        })();

        const first = board.begin('first', [], 'thread-1');
        first.apply({ type: 'start', agent: 'writer', model: 'm1' });
        first.apply(requestEvent());

        const second = board.begin('second', [], 'thread-1');
        second.apply({ type: 'start', agent: 'writer', model: 'm1' });

        const firstRow = first.element.parentElement as HTMLElement;
        expect(firstRow.dataset.olderExchange).toBe('true');
        // Still pending => still a live question, even though the exchange is old.
        expect(firstRow.querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('pending');
        expect(second.element.parentElement?.dataset.olderExchange).toBeUndefined();

        // The answer arrives AFTER the next turn began: the removal is the state
        // transition, not a later paint.
        first.apply(answerEvent());

        expect(firstRow.querySelectorAll('.action-request')).toHaveLength(0);
        expect(firstRow.querySelectorAll('.action-group')).toHaveLength(0);
        expect(second.element.parentElement?.querySelectorAll('.action-request')).toHaveLength(0);
    });

    it('removes a pending older card when its turn expires after the next turn began', () => {
        const board = (() => {
            const created = createTurnBoard({});
            document.body.replaceChildren(created.element);
            return created;
        })();

        const first = board.begin('first', [], 'thread-1');
        first.apply({ type: 'start', agent: 'writer', model: 'm1' });
        first.apply(requestEvent());

        const second = board.begin('second', [], 'thread-1');
        second.apply({ type: 'start', agent: 'writer', model: 'm1' });

        expect(first.element.parentElement?.querySelector('.action-request')).not.toBeNull();

        // The terminal turn status is what expires an unresolved question (a `done`
        // AGENT frame only closes one agent's response; the tile settles via the row).
        first.setState('done');

        expect(first.element.parentElement?.querySelectorAll('.action-request')).toHaveLength(0);
        expect(first.element.parentElement?.querySelectorAll('.action-group')).toHaveLength(0);
    });

    it('removes a pending older card when a compiled step:set settles it', () => {
        const pendingFirst = [section('turn-1', [actionStep('turn-1', 'req-1', false)])];
        const board = mounted();
        const handles = board.hydrateView(
            viewOf([
                // Both running, so turn 1's question mounted as a live PENDING card
                // before turn 2 existed; retirement must keep it at first.
                { summary: summary('turn-1', 'thread-1', 'streaming'), sections: pendingFirst },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming'),
                    sections: [section('turn-2', [actionStep('turn-2', 'req-2', false)])]
                }
            ])
        );

        const firstRow = rowsOf(board)[0];
        expect(firstRow.querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('pending');

        handles[0].applyOps([
            {
                op: 'step:set',
                turnId: 'turn-1',
                sectionId: 'turn-1:0',
                step: actionStep('turn-1', 'req-1', true) as DisplayStep
            }
        ]);

        // The step:set destroyed the DOM; retirement must also unregister the card so
        // it can never be re-attached with its stale pending state.
        expect(firstRow.querySelectorAll('.action-request')).toHaveLength(0);
        expect(firstRow.querySelectorAll('.action-group')).toHaveLength(0);

        // Prove the registry is clean: promoting the row back to newest and doing a
        // full render mounts the server's ANSWERED card, not the stale pending one.
        board.reconcileView(
            viewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'done'),
                    sections: [section('turn-1', [actionStep('turn-1', 'req-1', true)])]
                }
            ])
        );
        board.turns()[0].renderDisplay(
            display('turn-1', [section('turn-1', [actionStep('turn-1', 'req-1', true)])])
        );

        const restored = rowsOf(board)[0].querySelector<HTMLElement>('.action-request');
        expect(restored?.dataset.state).toBe('answered');
        expect(restored?.querySelector('.action-status')?.textContent).toBe('Answered: Path A');
    });

    it('never re-renders the removed surfaces on hydration/repaint', () => {
        const firstSections = [
            section('turn-1', [actionStep('turn-1', 'req-1', true), answerNotice('2')])
        ];
        const board = mounted();
        const handles = board.hydrateView(
            viewOf([
                { summary: summary('turn-1', 'thread-1', 'done'), sections: firstSections },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming'),
                    sections: [section('turn-2', [actionStep('turn-2', 'req-2', false)])]
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);

        // A reload-equivalent full paint of the retired tile must respect the marker.
        handles[0].renderDisplay(display('turn-1', firstSections));
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
    });

    it('does not render an older answered card when two historical turns hydrate raw', () => {
        const board = (() => {
            const created = createTurnBoard({});
            document.body.replaceChildren(created.element);
            created.bindSession('s1');
            created.setThreads(roster);
            return created;
        })();

        board.hydrate([
            recordOf('turn-1', [requestEvent(), answerEvent()]),
            recordOf('turn-2', [])
        ]);

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
    });

    it('leaves a separate conversation alone and clears the marker when the newest row is removed', () => {
        const firstSections = [
            section('turn-1', [actionStep('turn-1', 'req-1', true), answerNotice('2')])
        ];
        const otherSections = [section('turn-a', [actionStep('turn-a', 'req-a', true)])];
        const board = mounted();
        const view = viewOf([
            { summary: summary('turn-1', 'thread-1', 'done'), sections: firstSections },
            {
                summary: summary('turn-2', 'thread-1', 'streaming'),
                sections: [section('turn-2', [actionStep('turn-2', 'req-2', false)])]
            },
            { summary: summary('turn-a', 'thread-2', 'done'), sections: otherSections }
        ]);
        board.hydrateView(view);

        // One exchange in another conversation: nothing is older, nothing is removed.
        const otherHost = hostOf(board, 'thread-2');
        expect(otherHost.querySelectorAll(':scope > .turn-row')).toHaveLength(1);
        expect(otherHost.querySelector<HTMLElement>(':scope > .turn-row')?.dataset.olderExchange).toBeUndefined();
        expect(otherHost.querySelectorAll('.action-request')).toHaveLength(1);
        expect(otherHost.querySelector('.action-request')?.getAttribute('data-state')).toBe('answered');

        // Dropping the newest exchange promotes turn-1 back to newest: the marker is
        // cleared AND the settled surfaces are restored eagerly by the un-retire repaint
        // (R-UI-1/C4) — no manual render is needed.
        board.reconcileView(
            viewOf([
                { summary: summary('turn-1', 'thread-1', 'done'), sections: firstSections },
                { summary: summary('turn-a', 'thread-2', 'done'), sections: otherSections }
            ])
        );

        const surviving = rowsOf(board);
        expect(surviving).toHaveLength(1);
        expect(surviving[0].dataset.olderExchange).toBeUndefined();

        expect(surviving[0].querySelectorAll('.action-request')).toHaveLength(1);
        expect(surviving[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('answered');
        expect(
            surviving[0].querySelector('.agent-notice[data-tone="answer"] .agent-notice-text')?.textContent
        ).toBe('answered · Path A');
    });
});

// R-UI-1 / C1: WHICH SHAPE the board reads, and from what.
//
// THE SHIPPED WIRE (primary tests below): the projector mints `action` on an owner
// question — request, options, the recorded `answered` and the server's `expired`
// verdict (turn-projector.ts:3694/3733/4029) — and `getSessionTurnDisplay` transports
// the record verbatim (api.ts:5745 spreads `projector.display()` and casts), so an
// answered step arrives with `action.answered` and `expired: false`. Every primary
// fixture here uses that real shape and is projected by the production
// `projectDisplay`/`projectStep` before the board sees it.
//
// THE DEFENSIVE SHAPE (separate `describe`): the spec's closed `DisplayStep` omits
// `action`, so a relay or an older producer could drop it. The board must still settle
// the card from the step's `state` and recover the recorded answer from the one lazy
// detail read. It is NOT the shipped shape; it is the fallback that keeps the defect
// closed even when the inline summary is missing.
describe('shipped-wire projection: a recorded answer settles the card (R-UI-1 / C1)', () => {
    it('drops an answered step from an older still-running exchange', () => {
        // Turn 1 is STILL RUNNING and its question was already answered: the real wire
        // carries `state: 'ok'` + `action.answered`. Turn 2 (running) is the newer
        // exchange, so turn 1 is retired by the record.
        const board = mounted();
        board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1'))),
                        wireAnswerNotice('2')
                    ])
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        expect(rows[0].dataset.olderExchange).toBe('true');
        // No card, no group, no compiled ANSWER echo in the retired exchange.
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.action-group')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);

        // The newest exchange is untouched and its question is still answerable.
        const pending = rows[1].querySelector<HTMLElement>('.action-request');
        expect(pending?.dataset.state).toBe('pending');
        expect(pending?.querySelector('.action-submit')).not.toBeNull();
    });

    it('renders a recorded answer in the newest settled exchange without claiming expiry', () => {
        // The exact screenshot anomaly: a `done` turn whose question WAS answered. The
        // wire carries both the answer summary and the "answered · Path A" notice; the
        // card must open ANSWERED, never with the turn-expiry sentence.
        const wire = wireDisplay('turn-1', [
            wireNodeOf(wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1'))),
            wireAnswerNotice('2')
        ]);
        const projected = projectDisplay(wire);

        // Prove the shape: the production projection PRESERVES the real wire's summary
        // (the non-generated local declaration in display-project.ts), including the
        // recorded answer the card must mount from.
        const projectedStep = projected.sections[0]?.nodes[0] as DisplayStep;
        expect(projectedStep.kind).toBe('action');
        expect(projectedStep.state).toBe('ok');
        expect(projectedStep.action?.answered).toEqual({
            choice: { kind: 'option', optionId: 'a' },
            source: 'owner'
        });
        expect(projectedStep.action?.expired).toBe(false);

        const board = mounted();
        board.hydrateView(
            wireViewOf([{ summary: summary('turn-1', 'thread-1', 'done'), display: wire }])
        );

        const card = rowsOf(board)[0].querySelector<HTMLElement>('.action-request');
        expect(card?.dataset.state).toBe('answered');
        expect(card?.querySelector('.action-status')?.textContent).toBe('Answered: Path A');
        expect(card?.textContent).not.toContain('This question expired');
        // The separate server-authored echo is present too; that pairing is the reported
        // screenshot and is no longer contradictory.
        expect(
            rowsOf(board)[0].querySelector('.agent-notice[data-tone="answer"] .agent-notice-text')
                ?.textContent
        ).toBe('answered · Path A');
    });

    it('cannot resurrect a retired settled card through step:set or a full repaint', () => {
        const board = mounted();
        const pendingWire = wireDisplay('turn-1', [
            wireNodeOf(wireStepOf('turn-1', 'running', wireQuestion('req-1')))
        ]);
        const settledWire = wireDisplay('turn-1', [
            wireNodeOf(wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1'))),
            wireAnswerNotice('2')
        ]);
        const handles = board.hydrateView(
            wireViewOf([
                { summary: summary('turn-1', 'thread-1', 'streaming', 0), display: pendingWire },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

        const row = rowsOf(board)[0];
        expect(row.querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('pending');

        // The settling frame: the same real summary, now with `answered`, projected by the
        // production helper `view-api.ts` uses for `step:set`.
        const settledStep = projectStep(
            wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1')),
            { turnId: 'turn-1', sectionId: 'turn-1:0' }
        );
        expect(settledStep.action?.answered).toBeDefined();
        handles[0].applyOps([
            { op: 'step:set', turnId: 'turn-1', sectionId: 'turn-1:0', step: settledStep }
        ]);

        expect(row.querySelectorAll('.action-request')).toHaveLength(0);
        expect(row.querySelectorAll('.action-group')).toHaveLength(0);

        // A reload-equivalent full repaint of the retired tile cannot bring it back.
        handles[0].renderDisplay(projectDisplay(settledWire));
        expect(row.querySelectorAll('.action-request')).toHaveLength(0);
        expect(row.querySelectorAll('.action-group')).toHaveLength(0);
        expect(row.querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
    });

    it('keeps a running step in an older exchange visible and answerable', () => {
        // A RUNNING step is the real live shape: `action` is present (request + options),
        // no `answered`, `expired: false`, `state: 'running'`.
        const board = mounted();
        board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'running', wireQuestion('req-1')))
                    ])
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

        const row = rowsOf(board)[0];
        expect(row.dataset.olderExchange).toBe('true');

        const card = row.querySelector<HTMLElement>('.action-request');
        expect(card?.dataset.state).toBe('pending');
        // Still the human-interactive card, not a read-only record.
        expect(card?.dataset.readonly).toBeUndefined();
        expect(card?.querySelectorAll('.action-radio')).toHaveLength(3);

        card?.querySelector<HTMLInputElement>('input[value="b"]')?.click();
        expect(card?.querySelector<HTMLButtonElement>('.action-submit')?.disabled).toBe(false);
    });
});

// R-UI-1 / C1 DEFENSIVE: the spec's closed `DisplayStep` declares no `action`, so a
// relay or an older producer can ship the same settled step WITHOUT the inline summary.
// This is NOT the shape the real projector sends (see the block above); it is the
// fallback the board must keep correct. Settling comes from `state`; the chosen option
// comes from the ONE lazy step-detail read (`StepDetailPayload.answer`).
describe('defensive: a settled step without an inline action summary (R-UI-1 / C1)', () => {
    it('drops a state-settled step from an older still-running exchange', () => {
        const board = mounted();
        board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'ok')),
                        wireAnswerNotice('2')
                    ])
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        expect(rows[0].dataset.olderExchange).toBe('true');
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.action-group')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
        expect(rows[1].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('pending');
    });

    it('recovers the recorded answer through the one lazy detail read', async () => {
        const wire = wireDisplay('turn-1', [
            wireNodeOf(wireStepOf('turn-1', 'ok')),
            wireAnswerNotice('2')
        ]);
        const projected = projectDisplay(wire);

        // The shape under test: no inline summary reaches the render model.
        const projectedStep = projected.sections[0]?.nodes[0] as DisplayStep;
        expect(projectedStep.kind).toBe('action');
        expect(projectedStep.action).toBeUndefined();

        const trees = new Map<string, TurnDisplay>([['turn-1', projected]]);
        let board: ReturnType<typeof createTurnBoard>;
        board = createTurnBoard({
            // The step detail route's document, as main.ts now returns it: the verbatim
            // opening request AND the recorded answer.
            loadActionRequest: async (): Promise<ActionRequestHydration> => ({ request, answer }),
            onActionHydrated: (turnId) => {
                const tree = trees.get(turnId);
                if (tree !== undefined) {
                    board.turns().find((turn) => turn.id() === turnId)?.renderDisplay(tree);
                }
            }
        });
        document.body.replaceChildren(board.element);
        board.bindSession('s1');
        board.setThreads(roster);
        board.hydrateView(
            wireViewOf([{ summary: summary('turn-1', 'thread-1', 'done'), display: wire }])
        );

        await flush();

        const card = rowsOf(board)[0].querySelector<HTMLElement>('.action-request');
        expect(card?.dataset.state).toBe('answered');
        expect(card?.querySelector('.action-status')?.textContent).toBe('Answered: Path A');
        expect(card?.textContent).not.toContain('This question expired');
    });

    it('cannot resurrect a retired settled card from state alone', () => {
        const board = mounted();
        const handles = board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'running', wireQuestion('req-1')))
                    ])
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

        const row = rowsOf(board)[0];
        expect(row.querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('pending');

        const settledStep = projectStep(wireStepOf('turn-1', 'ok'), {
            turnId: 'turn-1',
            sectionId: 'turn-1:0'
        });
        expect(settledStep.action).toBeUndefined();
        handles[0].applyOps([
            { op: 'step:set', turnId: 'turn-1', sectionId: 'turn-1:0', step: settledStep }
        ]);

        expect(row.querySelectorAll('.action-request')).toHaveLength(0);
        expect(row.querySelectorAll('.action-group')).toHaveLength(0);

        handles[0].renderDisplay(
            projectDisplay(
                wireDisplay('turn-1', [wireNodeOf(wireStepOf('turn-1', 'ok')), wireAnswerNotice('2')])
            )
        );
        expect(row.querySelectorAll('.action-request')).toHaveLength(0);
        expect(row.querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
    });
});

// R-UI-1 / C1 REGRESSION (pass 2): the optimistic-submit window. A submit has no
// recorded index yet and its receipt row carries `index: -1` (view-api.ts:378). Those
// are UNKNOWN, not older than index 0: if the recorded-index rule lets the previous
// turn win, the new row is marked older and the previous answered card + ANSWER notice
// stay on screen — the exact user symptom, reproduced during submit.
describe('an optimistic submit is the newest exchange (R-UI-1 / C1 regression)', () => {
    const answeredTurn = () =>
        wireViewOf([
            {
                summary: summary('turn-4', 'thread-1', 'done', 4),
                display: wireDisplay('turn-4', [
                    wireNodeOf(wireStepOf('turn-4', 'ok', wireAnsweredQuestion('req-4'))),
                    wireAnswerNotice('2')
                ])
            }
        ]);

    it('keeps an optimistic begin row newest and retires the previous answered exchange', () => {
        const board = mounted();
        board.hydrateView(answeredTurn());
        expect(rowsOf(board)[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe(
            'answered'
        );

        // The production submit path (main.ts): a draft tile with NO server record.
        const next = board.begin('next prompt', [], 'thread-1');
        expect(next.recordedIndex()).toBeUndefined();

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        expect(rows[1].dataset.olderExchange).toBeUndefined();
        expect(rows[0].dataset.olderExchange).toBe('true');
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
    });

    it('keeps an optimistic receipt row (index -1) newest', () => {
        const board = mounted();
        board.hydrateView(answeredTurn());

        const next = board.begin('next prompt', [], 'thread-1');
        const receipt = {
            ...(summary('turn-5', 'thread-1', 'streaming', -1) as TurnSummary),
            prompt: 'next prompt',
            status: 'queued',
            state: 'queued',
            optimistic: true
        } as TurnSummary;

        board.upsertView(
            receipt,
            wireViewOf([{ summary: receipt, display: wireDisplay('turn-5', []) }])
        );

        expect(next.id()).toBe('turn-5');

        // Force a production placement pass over the receipt row (a view reconcile). The
        // sentinel `-1` must be read as UNKNOWN here too; a rule that only special-cased
        // `undefined` would let the previous turn's real index win on this pass.
        const receiptRows = rowsOf(board);
        expect(receiptRows).toHaveLength(2);
        board.reconcileView(
            wireViewOf([
                {
                    summary: summary('turn-4', 'thread-1', 'done', 4),
                    display: wireDisplay('turn-4', [
                        wireNodeOf(wireStepOf('turn-4', 'ok', wireAnsweredQuestion('req-4'))),
                        wireAnswerNotice('2')
                    ])
                },
                { summary: receipt, display: wireDisplay('turn-5', []) }
            ])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        expect(rows[1].dataset.olderExchange).toBeUndefined();
        expect(rows[0].dataset.olderExchange).toBe('true');
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
    });

    it('keeps the optimistic row newest when an older-index row is upserted after begin', () => {
        const board = mounted();
        board.hydrateView(answeredTurn()); // turn-4: index 4, answered

        const next = board.begin('next prompt', [], 'thread-1');
        expect(next.recordedIndex()).toBeUndefined();

        // A server row for an OLDER turn (index 2) lands AFTER the submit and is appended
        // at the DOM tail with a real index. Max-index must not demote the optimistic row:
        // the submit the reader just made is still the newest exchange, so the previous
        // answered card stays retired.
        const late = summary('turn-2', 'thread-1', 'done', 2);
        board.upsertView(
            late,
            wireViewOf([
                {
                    summary: late,
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'ok', wireAnsweredQuestion('req-2'))),
                        wireAnswerNotice('2')
                    ])
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(3);
        // DOM: [turn-4 (index 4), optimistic submit, turn-2 (index 2)] — the optimistic row
        // sits in the MIDDLE and is still newest.
        expect(rows[1].querySelector<HTMLElement>('.tile')?.dataset.turnId).toBeUndefined();
        expect(rows[1].dataset.olderExchange).toBeUndefined();
        expect(rows[0].dataset.olderExchange).toBe('true');
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);
        // The late older turn is retired too.
        expect(rows[2].dataset.olderExchange).toBe('true');
        expect(rows[2].querySelectorAll('.action-request')).toHaveLength(0);
    });
});

// R-UI-1 / C2 + C3: which row is the "newest exchange".
describe('newest exchange follows the recorded turn index (R-UI-1 / C2/C3)', () => {
    it('keeps the newer recorded exchange newest when an older one is adopted late', () => {
        const board = mounted();
        const newestWire = wireDisplay('turn-9', [
            wireNodeOf(wireStepOf('turn-9', 'ok', wireAnsweredQuestion('req-9')))
        ]);
        board.hydrateView(
            wireViewOf([{ summary: summary('turn-9', 'thread-1', 'done', 5), display: newestWire }])
        );
        expect(rowsOf(board)[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe(
            'answered'
        );

        // The late adoption is appended at the DOM tail but its recorded index (2) is
        // OLDER than the existing row's (5). Board order must not demote turn-9.
        const olderWire = wireDisplay('turn-3', [
            wireNodeOf(wireStepOf('turn-3', 'ok', wireAnsweredQuestion('req-3')))
        ]);
        board.upsertView(
            summary('turn-3', 'thread-1', 'done', 2),
            wireViewOf([{ summary: summary('turn-3', 'thread-1', 'done', 2), display: olderWire }])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);
        // turn-9 is FIRST in the DOM and still newest by record: marker absent, recorded
        // answer still mounted.
        expect(rows[0].dataset.olderExchange).toBeUndefined();
        expect(rows[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('answered');
        // The late, older turn is the retired one.
        expect(rows[1].dataset.olderExchange).toBe('true');
        expect(rows[1].querySelectorAll('.action-request')).toHaveLength(0);
    });

    it('does not count a child-conversation continuation as an owner exchange', () => {
        const childRoster: SessionThreadEntry[] = [
            roster[0],
            {
                id: 'thread-2',
                agent: 'Writer',
                origin: 'host',
                status: 'idle',
                sequence: 2,
                label: 'WR2',
                // A persistent child conversation: placed inside the owner host with
                // `data-child-thread`, because the owner tile holds no nested card for it.
                ownerThreadId: 'thread-1'
            }
        ];
        const board = createTurnBoard({});
        document.body.replaceChildren(board.element);
        board.bindSession('s1');
        board.setThreads(childRoster);
        board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-owner', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-owner', [
                        wireNodeOf(wireStepOf('turn-owner', 'ok', wireAnsweredQuestion('req-owner')))
                    ])
                },
                {
                    summary: summary('turn-child', 'thread-2', 'streaming', 1),
                    display: wireDisplay(
                        'turn-child',
                        [wireNodeOf(wireStepOf('turn-child', 'running', wireQuestion('req-child')))],
                        'thread-2'
                    )
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows).toHaveLength(2);

        // The owner exchange is the only OWNER exchange, so it stays newest and keeps its
        // recorded answer even though a child continuation sits after it in the host.
        const owner = rows[0];
        expect(owner.dataset.childThread).toBeUndefined();
        expect(owner.dataset.olderExchange).toBeUndefined();
        expect(owner.querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('answered');

        // The child continuation is neither retired nor counted as the newest owner
        // exchange; it keeps its own (pending) surface.
        const child = rows[1];
        expect(child.dataset.childThread).toBe('thread-2');
        expect(child.dataset.olderExchange).toBeUndefined();
        expect(child.querySelector<HTMLElement>('.action-request')?.dataset.state).toBe('pending');
    });
});

// R-UI-1 / C4: un-retiring a row must restore its settled surfaces through the
// PRODUCTION reconcile path, not only through a manual `renderDisplay`/reload. The tree
// is unchanged when the newer exchange is deleted, so `syncDisplay`'s unchanged-tree gate
// skips; the un-retire itself has to repaint the tile.
describe('un-retiring restores settled surfaces through reconcile (R-UI-1 / C4)', () => {
    it('restores the surviving answered card when the newest exchange is deleted', () => {
        const board = mounted();
        const answeredWire = wireDisplay('turn-1', [
            wireNodeOf(wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1'))),
            wireAnswerNotice('2')
        ]);
        board.hydrateView(
            wireViewOf([
                { summary: summary('turn-1', 'thread-1', 'done', 0), display: answeredWire },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

        const rows = rowsOf(board);
        expect(rows[0].dataset.olderExchange).toBe('true');
        expect(rows[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(rows[0].querySelectorAll('.agent-notice[data-tone="answer"]')).toHaveLength(0);

        // Delete the newest exchange. The surviving tree is byte-identical, so this is the
        // path where the unchanged-tree gate used to leave the settled surfaces gone.
        board.reconcileView(
            wireViewOf([{ summary: summary('turn-1', 'thread-1', 'done', 0), display: answeredWire }])
        );

        const surviving = rowsOf(board);
        expect(surviving).toHaveLength(1);
        expect(surviving[0].dataset.olderExchange).toBeUndefined();
        expect(surviving[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe(
            'answered'
        );
        expect(surviving[0].querySelector('.action-status')?.textContent).toBe('Answered: Path A');
        expect(
            surviving[0].querySelector('.agent-notice[data-tone="answer"] .agent-notice-text')
                ?.textContent
        ).toBe('answered · Path A');
    });
});

// R-UI-1 / C5: removing the card must not drop keyboard/AT focus to <body>.
describe('focus survives the removal of a retired card (R-UI-1 / C5)', () => {
    const twoPendingTurns = (board: ReturnType<typeof createTurnBoard>) =>
        board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'running', wireQuestion('req-1')))
                    ])
                },
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [
                        wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                    ])
                }
            ])
        );

    it('moves focus to the next answerable question', () => {
        const board = mounted();
        const handles = twoPendingTurns(board);

        const retiredCard = rowsOf(board)[0].querySelector<HTMLElement>('.action-request');
        const focused = retiredCard?.querySelector<HTMLInputElement>('.action-radio');
        focused?.focus();
        expect(document.activeElement).toBe(focused);

        // The old exchange's question settles (state alone; no `action` summary): the
        // card leaves in this transition and focus must not fall to <body>.
        handles[0].applyOps([
            {
                op: 'step:set',
                turnId: 'turn-1',
                sectionId: 'turn-1:0',
                step: projectStep(wireStepOf('turn-1', 'ok'), {
                    turnId: 'turn-1',
                    sectionId: 'turn-1:0'
                })
            }
        ]);

        const nextCard = rowsOf(board)[1].querySelector<HTMLElement>('.action-request');
        expect(nextCard).not.toBeNull();
        expect(nextCard?.contains(document.activeElement)).toBe(true);
    });

    it('falls back to the composer when no question survives', () => {
        const board = mounted();
        const composer = document.createElement('div');
        composer.className = 'composer-input';
        composer.contentEditable = 'true';
        composer.tabIndex = 0;
        // Mounted after the board so `mounted()`'s replaceChildren cannot drop it.
        document.body.append(composer);

        const handles = board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'running', wireQuestion('req-1')))
                    ])
                },
                // The newer exchange asks nothing, so once turn 1's card leaves there is
                // no surviving question to hand focus to.
                {
                    summary: summary('turn-2', 'thread-1', 'streaming', 1),
                    display: wireDisplay('turn-2', [])
                }
            ])
        );

        const focused = rowsOf(board)[0].querySelector<HTMLInputElement>('.action-radio');
        focused?.focus();
        expect(document.activeElement).toBe(focused);

        handles[0].applyOps([
            {
                op: 'step:set',
                turnId: 'turn-1',
                sectionId: 'turn-1:0',
                step: projectStep(wireStepOf('turn-1', 'ok'), {
                    turnId: 'turn-1',
                    sectionId: 'turn-1:0'
                })
            }
        ]);

        expect(rowsOf(board)[0].querySelectorAll('.action-request')).toHaveLength(0);
        expect(document.activeElement).toBe(composer);
    });

    it('keeps focus on the equivalent control when a card is repainted in place', () => {
        const board = mounted();
        const handles = twoPendingTurns(board);

        const radio = rowsOf(board)[1].querySelector<HTMLInputElement>('input[value="b"]');
        radio?.focus();
        expect(document.activeElement).toBe(radio);

        // A `step:set` for the SAME running step repaints the card in place. Focus must stay
        // on the equivalent radio in the NEWEST exchange, not jump backwards to the older
        // pending question (the measured over-application of the handoff).
        handles[1].applyOps([
            {
                op: 'step:set',
                turnId: 'turn-2',
                sectionId: 'turn-2:0',
                step: projectStep(wireStepOf('turn-2', 'running', wireQuestion('req-2')), {
                    turnId: 'turn-2',
                    sectionId: 'turn-2:0'
                })
            }
        ]);

        const active = document.activeElement as HTMLInputElement | null;
        expect(active?.value).toBe('b');
        expect(rowsOf(board)[1].contains(active)).toBe(true);
        expect(rowsOf(board)[0].contains(active)).toBe(false);
    });

    it('keeps focus across a full renderDisplay of the same tree', () => {
        const board = mounted();
        const handles = twoPendingTurns(board);

        const radio = rowsOf(board)[1].querySelector<HTMLInputElement>('input[value="b"]');
        radio?.focus();
        expect(document.activeElement).toBe(radio);

        // A whole-tree paint rebuilds the card (a new element), so focus is restored to the
        // equivalent control rather than handed to another exchange.
        handles[1].renderDisplay(
            projectDisplay(
                wireDisplay('turn-2', [
                    wireNodeOf(wireStepOf('turn-2', 'running', wireQuestion('req-2')))
                ])
            )
        );

        const active = document.activeElement as HTMLInputElement | null;
        expect(active?.value).toBe('b');
        expect(rowsOf(board)[1].contains(active)).toBe(true);
        expect(rowsOf(board)[0].contains(active)).toBe(false);
    });

    const composerOf = (): HTMLElement => {
        const composer = document.createElement('div');
        composer.className = 'composer-input';
        composer.contentEditable = 'true';
        composer.tabIndex = 0;
        document.body.append(composer);

        return composer;
    };

    const singlePendingTurn = (board: ReturnType<typeof createTurnBoard>) => {
        const handles = board.hydrateView(
            wireViewOf([
                {
                    summary: summary('turn-1', 'thread-1', 'streaming', 0),
                    display: wireDisplay('turn-1', [
                        wireNodeOf(wireStepOf('turn-1', 'running', wireQuestion('req-1')))
                    ])
                }
            ])
        );
        const focused = rowsOf(board)[0].querySelector<HTMLInputElement>('input[value="b"]');
        focused?.focus();
        expect(document.activeElement).toBe(focused);

        return handles;
    };

    it('moves focus to the composer when a step:set settles the focused card', () => {
        const board = mounted();
        const composer = composerOf();
        const handles = singlePendingTurn(board);

        // The repaint settles the card: the radio/textarea/submit are gone (read-only
        // answered record), so the equivalent control cannot take focus. It must land on a
        // survivor, not <body>.
        handles[0].applyOps([
            {
                op: 'step:set',
                turnId: 'turn-1',
                sectionId: 'turn-1:0',
                step: projectStep(wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1')), {
                    turnId: 'turn-1',
                    sectionId: 'turn-1:0'
                })
            }
        ]);

        expect(rowsOf(board)[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe(
            'answered'
        );
        expect(document.activeElement).toBe(composer);
    });

    it('moves focus to the composer when a full render settles the focused card', () => {
        const board = mounted();
        const composer = composerOf();
        const handles = singlePendingTurn(board);

        handles[0].renderDisplay(
            projectDisplay(
                wireDisplay('turn-1', [
                    wireNodeOf(wireStepOf('turn-1', 'ok', wireAnsweredQuestion('req-1')))
                ])
            )
        );

        expect(rowsOf(board)[0].querySelector<HTMLElement>('.action-request')?.dataset.state).toBe(
            'answered'
        );
        expect(document.activeElement).toBe(composer);
    });
});
