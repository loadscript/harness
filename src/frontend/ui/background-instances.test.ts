// Background browser/canvas inventory under context-bar segments.
//
// The board owns one session inventory; the bar only paints the joined map. These
// tests use the same compiled Display fixtures as turns-context-bar.test.ts and
// assert exact ownership, routes, DOM/canvas markers, and timer cleanup.

import type {
    BackgroundInstance,
    DeleteBackgroundInstanceResult
} from '../../shared/harness-api';
import type {
    ContextBlock,
    TurnBlockDetail,
    TurnDisplay,
    TurnSection,
    TurnSummary
} from '../../shared/turn-display';
import type { SessionView } from '../../server/protocol';
import type { TurnBoard } from './turns';
import { createTurnBoard } from './turns';
import type { ContextBarModel } from '../view-context';
import { contextBarOf } from '../view-context';
import { mountContextBar } from './context-bar';
import { clearBlockDetailCache, openBlockDetail } from './context-detail';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const T = 1_700_000_000_000;
const boards: TurnBoard[] = [];

const instance = (overrides: Partial<BackgroundInstance> = {}): BackgroundInstance => ({
    kind: 'browser',
    id: 'browser-11111111-1111-4111-8111-111111111111',
    threadId: 'thread-root',
    callId: 'call-1',
    startedAt: T,
    url: 'http://browser.local/one',
    title: 'Research browser',
    ...overrides
});

const receipt = (value: BackgroundInstance): DeleteBackgroundInstanceResult => ({
    killed: true,
    kind: value.kind,
    id: value.id
});

const block = (overrides: Partial<ContextBlock> = {}): ContextBlock => ({
    kind: 'tool',
    id: '0-tool-7',
    turnId: 't1',
    sectionId: 't1:0',
    name: 'read',
    chars: 28,
    argsChars: 10,
    resultChars: 18,
    inPrompt: true,
    state: 'ok',
    eventFrom: 7,
    eventTo: 9,
    at: T,
    endedAt: T + 800,
    ...overrides
});

const step = (overrides: Partial<TurnSection['nodes'][number]> = {}): TurnSection['nodes'][number] =>
    ({
        kind: 'tool',
        id: '7',
        turnId: 't1',
        sectionId: 't1:0',
        callId: 'call-1',
        name: 'read',
        state: 'ok',
        startedAt: T,
        endedAt: T + 800,
        durationMs: 800,
        detail: { stepId: '7', hasResult: true, truncated: false },
        ...overrides
    }) as TurnSection['nodes'][number];

const rootSection = (overrides: Partial<TurnSection> = {}): TurnSection => ({
    id: 't1:0',
    threadId: 'thread-root',
    rank: 'A',
    agent: 'instruct',
    agentLabel: 'RR1',
    state: 'streaming',
    nodes: [],
    ...overrides
});

const childSection = (overrides: Partial<TurnSection> = {}): TurnSection => ({
    id: 't1:1',
    parentSectionId: 't1:0',
    threadId: 'thread-child',
    rank: 'B',
    agent: 'helper',
    agentLabel: 'RH1',
    state: 'streaming',
    nodes: [],
    ...overrides
});

const summary = (overrides: Partial<TurnSummary> = {}): TurnSummary => ({
    id: 't1',
    index: 0,
    prompt: 'read the notes',
    status: 'running',
    state: 'streaming',
    threadId: 'thread-root',
    updatedAt: T,
    sectionCount: 1,
    stepCount: 1,
    activeAgents: ['instruct'],
    blocks: [],
    ...overrides
});

const documentOf = (sections: TurnSection[]): SessionView =>
    ({
        id: 's1',
        harness: 'instruct',
        status: 'running',
        model: 'm1',
        createdAt: 1,
        updatedAt: T,
        turns: [summary()],
        displays: { t1: { turnId: 't1', sections } }
    }) as unknown as SessionView;

const mount = (options: Parameters<typeof createTurnBoard>[0] = {}): { board: TurnBoard; tile: () => HTMLElement } => {
    const empty = document.createElement('div');
    const board = createTurnBoard({ ...options, empty });
    boards.push(board);
    board.bindSession('s1');
    document.body.replaceChildren(board.element);

    return { board, tile: () => document.querySelector<HTMLElement>('.tile') as HTMLElement };
};

const render = (board: TurnBoard, view: SessionView): void => {
    board.upsertView(summary(), view).renderDisplay((view.displays as Record<string, TurnDisplay>).t1);
};

const settled = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
};

const segments = (root: ParentNode): HTMLButtonElement[] =>
    Array.from(root.querySelectorAll<HTMLButtonElement>('.context-bar-segment'));

const detailFor = (source: ContextBlock): TurnBlockDetail => ({
    ...source,
    sessionId: 's1',
    args: '{"path":"notes.md"}',
    result: 'the whole recorded file body'
});

beforeEach(() => {
    clearBlockDetailCache();
    document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
    for (const button of document.querySelectorAll<HTMLButtonElement>('.dialog-close')) button.click();
    for (const board of boards.splice(0)) board.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('background instance segment badges', () => {
    it('joins one session inventory by threadId + callId and paints exact DOM metadata', async () => {
        const first = instance();
        const second = instance({
            kind: 'canvas',
            id: 'canvas-22222222-2222-4222-8222-222222222222',
            title: undefined,
            url: undefined,
            width: 800,
            height: 600,
            revision: 4,
            ops: 9
        });
        const other = instance({ id: 'browser-other', callId: 'call-2', threadId: 'thread-other' });
        const list = vi.fn(async () => ({ instances: [first, second, other] }));
        const view = documentOf([
            rootSection({
                context: [block(), block({ id: '0-tool-12', eventFrom: 12, name: 'bash' })],
                nodes: [step(), step({ id: '12', callId: 'call-2', name: 'bash' })]
            })
        ]);
        const { board, tile } = mount({ listBackgroundInstances: list });
        render(board, view);
        await settled();

        expect(list).toHaveBeenCalledTimes(1);
        const [owned, otherSegment] = segments(tile());
        expect(owned.dataset.backgroundCount).toBe('2');
        expect(owned.dataset.backgroundInstanceIds).toBe(`${first.id},${second.id}`);
        expect(owned.querySelector('.context-bar-background-badge')?.textContent).toBe('2');
        expect(owned.title).toBe(
            `read · tool · ok · 28 characters · args 10 + result 18 · 800ms · 2 background instances running: ${first.id}, ${second.id}`
        );
        expect(owned.getAttribute('aria-label')).toBe(
            `1 of 2 · read · tool · ok · 28 characters · args 10 + result 18 · 800ms · 2 background instances running: ${first.id}, ${second.id}`
        );
        expect(otherSegment.dataset.backgroundCount).toBeUndefined();
        expect(otherSegment.querySelector('.context-bar-background-badge')).toBeNull();
        expect(tile().querySelector('.context-bar')?.getAttribute('data-background-instances')).toBe('2');
    });

    it('uses sectionForBlock/threadForSection for delegated segments, not ContextBlock.callId', async () => {
        const childInstance = instance({
            id: 'browser-child',
            threadId: 'thread-child',
            callId: 'call-9'
        });
        const list = vi.fn(async () => ({ instances: [childInstance] }));
        const rootBlock = block({ id: '0-tool-7', eventFrom: 7 });
        const childBlock = block({
            id: '1-tool-4',
            sectionId: 't1:1',
            eventFrom: 4,
            name: 'grep'
        });
        const view = documentOf([
            rootSection({ context: [rootBlock], nodes: [step()] }),
            childSection({
                context: [childBlock],
                nodes: [step({ id: '4', sectionId: 't1:1', callId: 'call-9', name: 'grep' })]
            })
        ]);
        const { board } = mount({ listBackgroundInstances: list });
        render(board, view);
        await settled();

        const row = document.querySelector<HTMLElement>('.thread-row') as HTMLElement;
        expect(segments(row).map((node) => node.dataset.backgroundCount)).toEqual(['1']);
        expect(segments(document.querySelector<HTMLElement>('.tile') as HTMLElement).map((node) => node.dataset.backgroundCount)).toEqual([undefined]);
        expect(list).toHaveBeenCalledTimes(1);
    });

    it('refreshes a loaded session cache on a later surface sync without reading per segment', async () => {
        const owned = instance();
        const list = vi
            .fn()
            .mockResolvedValueOnce({ instances: [] })
            .mockResolvedValueOnce({ instances: [owned] });
        const view = documentOf([rootSection({ context: [block(), block({ id: '0-tool-12', eventFrom: 12 })], nodes: [step(), step({ id: '12', callId: 'call-2' })] })]);
        const { board, tile } = mount({ listBackgroundInstances: list });
        render(board, view);
        await settled();
        expect(segments(tile()).map((node) => node.dataset.backgroundCount)).toEqual([undefined, undefined]);
        expect(list).toHaveBeenCalledTimes(1);

        render(board, documentOf([rootSection({ context: [block(), block({ id: '0-tool-12', eventFrom: 12 })], nodes: [step(), step({ id: '12', callId: 'call-2' })] })]));
        await settled();

        expect(list).toHaveBeenCalledTimes(2);
        expect(segments(tile()).map((node) => node.dataset.backgroundCount)).toEqual(['1', undefined]);
    });

    it('paints a canvas count marker and includes the instance in the accessible option', () => {
        const paints: unknown[][] = [];
        const texts: unknown[][] = [];
        const context = {
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 0,
            globalAlpha: 1,
            font: '',
            textBaseline: '',
            setTransform: () => {
                paints.length = 0;
                texts.length = 0;
            },
            clearRect: () => undefined,
            fillRect: (...args: unknown[]) => paints.push(args),
            strokeRect: () => undefined,
            fillText: (...args: unknown[]) => texts.push(args)
        } as unknown as CanvasRenderingContext2D;
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);

        const source = block();
        const model: ContextBarModel = contextBarOf({
            turnId: 't1',
            sections: [{ id: 't1:0', context: [source] } as never]
        });
        model.backgroundByBlock = { [source.id]: [instance()] };
        const bar = mountContextBar({ width: 600 });
        document.body.replaceChildren(bar.element);
        bar.setModel(model);

        expect(bar.mode()).toBe('canvas');
        expect(bar.element.dataset.backgroundInstances).toBe('1');
        expect(paints.some((paint) => paint[2] === 10 && paint[3] === 10)).toBe(true);
        expect(texts.some((text) => text[0] === '1')).toBe(true);
        expect(bar.element.querySelector('.context-bar-option')?.textContent).toBe(
            `1 of 1 · read · tool · ok · 28 characters · args 10 + result 18 · 800ms · 1 background instance running: ${instance().id}`
        );
        bar.destroy();
    });
});

describe('segment dialog background management', () => {
    it('opens the instance section, kills the exact route entry, and removes the badge without rereading text', async () => {
        const owned = instance();
        const list = vi.fn(async () => ({ instances: [owned] }));
        const kill = vi.fn(async (_session: string, _kind: string, _id: string) => receipt(owned));
        const loadBlock = vi.fn(async () => detailFor(block()));
        const view = documentOf([rootSection({ context: [block()], nodes: [step()] })]);
        const { board, tile } = mount({
            listBackgroundInstances: list,
            killBackgroundInstance: kill,
            loadBlockDetail: loadBlock
        });
        render(board, view);
        await settled();

        segments(tile())[0].click();
        await settled();
        expect(document.querySelector('.block-detail-background')).not.toBeNull();
        expect(document.querySelector('.background-instance-id')?.textContent).toBe(owned.id);
        expect(document.querySelector('.background-instance-summary')?.textContent).toBe('Research browser · http://browser.local/one');
        expect(document.querySelector('.background-instance-started')?.textContent).toBe(`started ${new Date(T).toISOString()}`);
        expect(loadBlock).toHaveBeenCalledTimes(1);

        const killButton = document.querySelector<HTMLButtonElement>('.background-instance-kill') as HTMLButtonElement;
        killButton.click();
        await settled();
        await settled();

        expect(kill).toHaveBeenCalledWith('s1', 'browser', owned.id);
        expect(document.querySelector('.block-detail-background')).toBeNull();
        expect(segments(tile())[0].dataset.backgroundCount).toBeUndefined();
        expect(loadBlock).toHaveBeenCalledTimes(1);
        expect(list).toHaveBeenCalledTimes(3);
    });

    it('refreshes only the instance section when inventory changes', async () => {
        const owned = instance();
        const load = vi.fn(async () => detailFor(block()));
        const handle = openBlockDetail({
            block: block(),
            turnId: 't1',
            sessionId: 's1',
            load,
            backgroundInstances: [owned]
        });
        await settled();
        expect(document.querySelector('.background-instance-summary')?.textContent).toBe(
            'Research browser · http://browser.local/one'
        );

        handle.refreshBackground([
            instance({ title: 'Renamed browser', url: 'http://browser.local/two', revision: 8 })
        ]);
        expect(document.querySelector('.background-instance-summary')?.textContent).toBe(
            'Renamed browser · http://browser.local/two'
        );
        expect(load).toHaveBeenCalledTimes(1);

        handle.refreshBackground([]);
        expect(document.querySelector('.block-detail-background')).toBeNull();
        expect(load).toHaveBeenCalledTimes(1);
        handle.close();
    });

    it('keeps the instance and states a kill refusal in the dialog', async () => {
        const owned = instance();
        const list = vi.fn(async () => ({ instances: [owned] }));
        const kill = vi.fn(async () => {
            throw new Error('browser is busy');
        });
        const view = documentOf([rootSection({ context: [block()], nodes: [step()] })]);
        const { board, tile } = mount({ listBackgroundInstances: list, killBackgroundInstance: kill });
        render(board, view);
        await settled();
        segments(tile())[0].click();
        await settled();

        const killButton = document.querySelector('.background-instance-kill') as HTMLButtonElement;
        killButton.click();
        expect(killButton.disabled).toBe(true);
        expect(killButton.textContent).toBe('Killing…');
        await settled();
        expect(killButton.disabled).toBe(false);
        expect(killButton.textContent).toBe('Kill');

        expect(document.querySelector('[data-note="background"]')?.textContent).toBe(
            `could not kill ${owned.id}: browser is busy`
        );
        expect(document.querySelector('.background-instance-id')?.textContent).toBe(owned.id);
        expect(segments(tile())[0].dataset.backgroundCount).toBe('1');
    });
});

describe('inventory lifecycle', () => {
    it('polls only while a badge is visible and stops on destroy', async () => {
        vi.useFakeTimers();
        const owned = instance();
        const list = vi.fn(async () => ({ instances: [owned] }));
        const view = documentOf([rootSection({ context: [block()], nodes: [step()] })]);
        const { board, tile } = mount({ listBackgroundInstances: list });
        render(board, view);
        await vi.advanceTimersByTimeAsync(0);

        expect(segments(tile())[0].dataset.backgroundCount).toBe('1');
        expect(list).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(list).toHaveBeenCalledTimes(2);
        board.destroy();
        await vi.advanceTimersByTimeAsync(6_000);
        expect(list).toHaveBeenCalledTimes(2);
    });

    it('ignores a stale response after the session changes', async () => {
        const first = instance();
        let resolveFirst: ((value: { instances: BackgroundInstance[] }) => void) | undefined;
        const list = vi.fn((sessionId: string) => {
            if (sessionId === 's1')
                return new Promise<{ instances: BackgroundInstance[] }>((resolve) => {
                    resolveFirst = resolve;
                });
            return Promise.resolve({ instances: [] });
        });
        const view = documentOf([rootSection({ context: [block()], nodes: [step()] })]);
        const { board, tile } = mount({ listBackgroundInstances: list });
        render(board, view);
        board.bindSession('s2');
        resolveFirst?.({ instances: [first] });
        await settled();

        expect(list.mock.calls.map((call) => call[0])).toEqual(['s1', 's2']);
        expect(segments(tile()).map((node) => node.dataset.backgroundCount)).toEqual([undefined]);
    });
});
