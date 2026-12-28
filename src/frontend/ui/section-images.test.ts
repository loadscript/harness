// Screenshot/image inspector regressions for compact turn sections.
//
// The fixtures deliberately put newer steps before older steps in `nodes` and use
// repeated `shot-N` ids. Selection must use settlement identity, not array order or
// the spelling of a media id.

import type { HarnessAttachment, ToolMediaDescriptor } from '../../types';
import type { ContextBlock, DisplayStep, TurnBlockDetail, TurnDisplay, TurnSection, TurnSummary } from '../../shared/turn-display';
import type { SessionView } from '../../server/protocol';
import type { TurnDisplay as WireTurnDisplay } from '../../shared/harness-api';
import type { ThreadTranscriptPayload } from '../view-model';
import { projectDisplay } from '../display-project';
import { projectOp } from '../view-api';
import { applyOpsToDisplay } from '../view-state';
import { createTurnBoard } from './turns';
import type { TurnBoard } from './turns';
import { clearBlockDetailCache } from './context-detail';
import { latestSectionImage, resolveToolImageAttachment, toolImageAttachmentInTranscript } from './preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PNG_A = 'iVBORw0KGgoAAAAA';
const PNG_B = 'iVBORw0KGgoAAAB';
const PNG_C = 'iVBORw0KGgoAAAC';

const attachment = (id: string, data: string, name = `${id}.png`): HarnessAttachment => ({
    id,
    kind: 'image',
    marker: '[Image 1]',
    name,
    mime: 'image/png',
    size: 12,
    data
});

const media = (id: string, kind: ToolMediaDescriptor['kind'] = 'image'): ToolMediaDescriptor => ({
    id,
    kind,
    name: `${id}.png`,
    mime: kind === 'image' ? 'image/png' : 'video/mp4',
    size: 12
});

const step = (
    id: string,
    resultStepId: string | undefined,
    mediaEntries: ToolMediaDescriptor[],
    overrides: Partial<DisplayStep> = {}
): DisplayStep => ({
    kind: 'tool',
    id,
    turnId: 't1',
    sectionId: 't1:0',
    callId: `call-${id}`,
    name: 'screenshot',
    preview: '',
    state: 'ok',
    outcome: 'completed',
    media: mediaEntries,
    detail: { stepId: id, ...(resultStepId === undefined ? {} : { resultStepId }), hasResult: resultStepId !== undefined, truncated: false },
    ...overrides
} as DisplayStep);

const block = (stepValue: DisplayStep): ContextBlock => ({
    kind: 'tool',
    id: `0-tool-${stepValue.id}`,
    turnId: 't1',
    sectionId: 't1:0',
    name: stepValue.name,
    chars: 0,
    argsChars: 0,
    resultChars: 0,
    inPrompt: true,
    state: stepValue.state,
    eventFrom: Number(stepValue.id),
    eventTo: Number(stepValue.detail.resultStepId ?? stepValue.id)
});

const section = (nodes: DisplayStep[]): TurnSection => ({
    id: 't1:0',
    rank: 'A',
    agent: 'instruct',
    agentLabel: 'RR1',
    threadId: 'thread-1',
    state: 'streaming',
    nodes,
    context: nodes.map(block)
});

const summary = (): TurnSummary => ({
    id: 't1',
    index: 0,
    prompt: 'take screenshots',
    status: 'running',
    state: 'streaming',
    threadId: 'thread-1',
    updatedAt: 1,
    sectionCount: 1,
    stepCount: 1,
    activeAgents: ['instruct'],
    blocks: []
});

const displayOf = (sectionValue: TurnSection): TurnDisplay => ({ turnId: 't1', sections: [sectionValue] });
const viewOf = (display: TurnDisplay): SessionView =>
    ({
        id: 's1',
        harness: 'instruct',
        status: 'running',
        model: 'm1',
        createdAt: 1,
        updatedAt: 1,
        turns: [summary()],
        displays: { t1: display }
    }) as unknown as SessionView;

const transcript = (messages: unknown[], revision = 1): ThreadTranscriptPayload => ({
    threadId: 'thread-1',
    agent: 'instruct',
    messages,
    raw: '',
    revision
});

const toolMessage = (callId: string, attachmentValue: HarnessAttachment): Record<string, unknown> => ({
    role: 'tool',
    toolCallId: callId,
    name: 'screenshot',
    content: '',
    attachments: [attachmentValue]
});

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    clearBlockDetailCache();
    document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
    for (const button of document.querySelectorAll<HTMLButtonElement>('.dialog-close')) button.click();
    vi.unstubAllGlobals();
});

describe('latest section image selection', () => {
    it('uses result event order and the last image in that step, not node order or shot-N order', () => {
        const older = step('7', '9', [media('shot-10'), media('shot-2')]);
        const newer = step('12', '20', [media('shot-10'), media('shot-2'), media('video-1', 'video')]);
        const sectionValue = section([newer, older]);

        const latest = latestSectionImage(sectionValue);
        expect(latest?.step.id).toBe('12');
        expect(latest?.media.id).toBe('shot-2');
        expect(latest?.mediaIndex).toBe(1);
    });

    it('treats a result-only step as settled at its own event index', () => {
        const resultOnly = step('30', undefined, [media('shot-1')], {
            detail: { stepId: '30', hasResult: false, truncated: false }
        });
        const older = step('12', '20', [media('shot-2')]);

        expect(latestSectionImage(section([older, resultOnly]))?.step.id).toBe('30');
    });

    it('does not choose an ambiguous attachment or another call with the same shot id', () => {
        const current = step('7', '9', [media('shot-1')]);
        const first = attachment('shot-1', PNG_A);
        const second = attachment('shot-1', PNG_B);
        const payload = transcript([
            toolMessage('call-7', first),
            toolMessage('call-7', second)
        ]);

        expect(toolImageAttachmentInTranscript(payload, current, 0)).toBeUndefined();
        expect(toolImageAttachmentInTranscript(transcript([toolMessage('call-8', first)]), current, 0)).toBeUndefined();
    });

    it('uses a cached match directly and refreshes only a stale cache miss', async () => {
        const current = step('7', '9', [media('shot-1')]);
        const expected = attachment('shot-1', PNG_A);
        const cached = transcript([toolMessage('call-8', attachment('shot-1', PNG_B))]);
        const load = vi.fn(async (refresh: boolean) => {
            expect(refresh).toBe(true);
            return transcript([toolMessage('call-7', expected)], 2);
        });

        const resolved = await resolveToolImageAttachment({ step: current, mediaIndex: 0, transcript: cached, load });
        expect(resolved).toBe(expected);
        expect(load).toHaveBeenCalledTimes(1);

        const freshLoad = vi.fn(async () => transcript([toolMessage('call-7', expected)], 3));
        const fresh = await resolveToolImageAttachment({
            step: current,
            mediaIndex: 0,
            transcript: transcript([toolMessage('call-8', attachment('shot-1', PNG_B))], 3),
            load: freshLoad,
            refreshOnMiss: false
        });
        expect(fresh).toBeUndefined();
        expect(freshLoad).not.toHaveBeenCalled();

        const newerBytes = attachment('shot-1', PNG_C);
        const forcedLoad = vi.fn(async (refresh: boolean) => {
            expect(refresh).toBe(true);
            return transcript([toolMessage('call-7', newerBytes)], 4);
        });
        const forced = await resolveToolImageAttachment({
            step: current,
            mediaIndex: 0,
            transcript: transcript([toolMessage('call-7', expected)], 3),
            load: forcedLoad,
            forceRefresh: true
        });
        expect(forced).toBe(newerBytes);
        expect(forcedLoad).toHaveBeenCalledTimes(1);
    });
});

describe('section image button and live dialog', () => {
    const mountBoard = (
        initialSection: TurnSection,
        loadThreadTranscript: (input: { threadId: string; refresh: boolean }) => Promise<ThreadTranscriptPayload | undefined>,
        loadBlockDetail?: (input: { turnId: string; blockId: string; sessionId?: string }) => Promise<TurnBlockDetail>
    ): { board: TurnBoard; view: SessionView } => {
        const empty = document.createElement('div');
        const board = createTurnBoard({ empty, loadThreadTranscript, ...(loadBlockDetail === undefined ? {} : { loadBlockDetail }) });
        board.bindSession('s1');
        document.body.replaceChildren(board.element);
        const view = viewOf(displayOf(initialSection));
        const handle = board.upsertView(summary(), view);
        handle.renderDisplay(displayOf(initialSection));
        return { board, view };
    };

    it('projects the Rust media envelope and out-of-order settlement identities into the real icon path', async () => {
        // Both steps have the same timestamp. Only resultStepId can distinguish their
        // completion order: step 7 settled at event 20, after step 12 at event 9.
        const laterSettlement = step('7', '20', [media('shot-late')], { endedAt: 100 });
        const earlierSettlement = step('12', '9', [media('shot-early')], { endedAt: 100 });
        const wireStep = (value: DisplayStep) => ({
            ...value,
            // This is the genuine Rust summarize_media shape, not the frontend array.
            media: { media: value.media ?? [], count: value.media?.length ?? 0 }
        });
        const wireSection = {
            ...section([laterSettlement, earlierSettlement]),
            nodes: [wireStep(laterSettlement), wireStep(earlierSettlement)]
        };
        const projected = projectDisplay(
            JSON.parse(JSON.stringify({ turnId: 't1', sections: [wireSection] })) as WireTurnDisplay
        );
        const projectedSection = projected.sections[0];
        if (projectedSection === undefined) throw new Error('missing projected section');

        const projectedLater = projectedSection.nodes.find((node) => node.id === '7');
        expect(projectedLater).toMatchObject({
            endedAt: 100,
            media: [media('shot-late')],
            detail: { stepId: '7', resultStepId: '20', hasResult: true, truncated: false }
        });
        expect(latestSectionImage(projectedSection)?.step.id).toBe('7');

        const projectedOp = projectOp({
            op: 'step:set',
            turnId: 't1',
            sectionId: 't1:0',
            step: wireStep(laterSettlement) as unknown as DisplayStep
        });
        expect(projectedOp).toMatchObject({
            op: 'step:set',
            step: {
                endedAt: 100,
                media: [media('shot-late')],
                detail: { stepId: '7', resultStepId: '20', hasResult: true, truncated: false }
            }
        });

        const payload = transcript([
            toolMessage('call-7', attachment('shot-late', PNG_A)),
            toolMessage('call-12', attachment('shot-early', PNG_B))
        ]);
        const mounted = mountBoard(projectedSection, vi.fn(async () => payload));
        mounted.board.setThreadTranscript('thread-1', payload);

        const button = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
        expect(button.dataset.imageStep).toBe('7');
        expect(button.getAttribute('aria-label')).toBe('Open latest image for RR1 · t1:0');
        button.click();
        await settled();
        expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_A}`);
    });

    it('keeps result-only Rust media through projection and the timeline icon', async () => {
        const orphan = step('30', undefined, [media('shot-orphan')], {
            endedAt: 100,
            detail: { stepId: '30', hasResult: false, truncated: false }
        });
        const wireSection = {
            ...section([orphan]),
            nodes: [{ ...orphan, media: { media: orphan.media ?? [], count: 1 } }]
        };
        const projected = projectDisplay(
            JSON.parse(JSON.stringify({ turnId: 't1', sections: [wireSection] })) as WireTurnDisplay
        );
        const projectedSection = projected.sections[0];
        if (projectedSection === undefined) throw new Error('missing result-only section');
        expect(latestSectionImage(projectedSection)?.step.id).toBe('30');

        // Apply the SAME Rust-envelope result-only frame through the live reducer,
        // not only through the cold display projection.
        const projectedOp = projectOp({
            op: 'step:set',
            turnId: 't1',
            sectionId: 't1:0',
            step: wireSection.nodes[0] as unknown as DisplayStep
        });
        if (projectedOp === undefined) throw new Error('missing result-only step op');
        const reducedView = viewOf(displayOf(section([step('29', '29', [])])));
        applyOpsToDisplay(reducedView, 't1', [projectedOp], new Map());
        const reducedSection = reducedView.displays.t1?.sections[0];
        expect(latestSectionImage(reducedSection)?.step.media).toEqual([media('shot-orphan')]);
        expect(latestSectionImage(reducedSection)?.step.id).toBe('30');

        const payload = transcript([toolMessage('call-30', attachment('shot-orphan', PNG_A))]);
        const mounted = mountBoard(projectedSection, vi.fn(async () => payload));
        mounted.board.setThreadTranscript('thread-1', payload);
        const button = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
        expect(button.dataset.imageStep).toBe('30');
        button.click();
        await settled();
        expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_A}`);
    });

    it('places an accessible image button below the caption and updates the same dialog', async () => {
        const firstStep = step('7', '9', [media('shot-1')]);
        const runningStep = step('12', undefined, [], {
            state: 'running',
            outcome: undefined,
            detail: { stepId: '12', hasResult: false, truncated: false }
        });
        const initialSection = section([firstStep, runningStep]);
        const firstPayload = transcript([toolMessage('call-7', attachment('shot-1', PNG_A))]);
        let board: TurnBoard | undefined;
        const loadThreadTranscript = vi.fn(async () => {
            const payload = transcript(
                [
                    toolMessage('call-7', attachment('shot-1', PNG_A)),
                    toolMessage('call-12', attachment('shot-2', PNG_B))
                ],
                2
            );
            board?.setThreadTranscript('thread-1', payload);
            return payload;
        });
        const mounted = mountBoard(initialSection, loadThreadTranscript);
        board = mounted.board;
        board.setThreadTranscript('thread-1', firstPayload);

        const bar = document.querySelector<HTMLElement>('.context-bar') as HTMLElement;
        const button = bar.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(button?.getAttribute('aria-haspopup')).toBe('dialog');
        expect(button?.getAttribute('aria-label')).toBe('Open latest image for RR1 · t1:0');
        expect(button?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
        expect(button?.parentElement?.lastElementChild).toBe(button);
        expect(bar.querySelector('.context-bar-caption')?.nextElementSibling).toBe(button);

        button?.click();
        await settled();
        expect(document.querySelectorAll('.dialog')).toHaveLength(1);
        expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_A}`);

        (document.querySelector('.dialog-close') as HTMLButtonElement).click();
        expect(document.activeElement).toBe(button);
        button.click();
        await settled();
        expect(document.querySelectorAll('.dialog')).toHaveLength(1);

        const settledStep = step('12', '20', [media('shot-2')]);
        const ops = [{ op: 'step:set', turnId: 't1', sectionId: 't1:0', step: settledStep }] as const;
        applyOpsToDisplay(mounted.view, 't1', ops, new Map());
        board.applyViewOps('t1', ops, mounted.view);
        await settled();
        await settled();

        expect(document.querySelectorAll('.dialog')).toHaveLength(1);
        expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_B}`);
        expect(loadThreadTranscript).toHaveBeenCalledTimes(1);
    });

    it('refreshes an open inspector when step:set replaces the image', async () => {
        const firstStep = step('7', '9', [media('shot-1')]);
        const initialSection = section([firstStep]);
        const first = attachment('shot-1', PNG_A);
        const second = attachment('shot-2', PNG_B);
        const payload = transcript([toolMessage('call-7', first), toolMessage('call-7', second)]);
        const mounted = mountBoard(
            initialSection,
            vi.fn(async () => payload),
            async () => ({ ...block(firstStep), sessionId: 's1', args: '{}', result: '' })
        );
        mounted.board.setThreadTranscript('thread-1', payload);

        const segment = document.querySelector<HTMLElement>('.context-bar-segment[data-block-id="0-tool-7"]') as HTMLElement;
        segment.click();
        await settled();
        expect(document.querySelector<HTMLImageElement>('.block-detail-pane[data-pane="result"] img')?.src).toBe(`data:image/png;base64,${PNG_A}`);

        const updatedStep = step('7', '10', [media('shot-2')]);
        const ops = [{ op: 'step:set', turnId: 't1', sectionId: 't1:0', step: updatedStep }] as const;
        applyOpsToDisplay(mounted.view, 't1', ops, new Map());
        mounted.board.applyViewOps('t1', ops, mounted.view);
        await settled();

        expect(document.querySelectorAll('.dialog')).toHaveLength(1);
        expect(document.querySelector<HTMLImageElement>('.block-detail-pane[data-pane="result"] img')?.src).toBe(`data:image/png;base64,${PNG_B}`);
    });

    it('closes a loading inspector when its owning session is rebound', async () => {
        const firstStep = step('7', '9', [media('shot-1')]);
        const initialSection = section([firstStep]);
        const payload = transcript([toolMessage('call-7', attachment('shot-1', PNG_A))]);
        let release!: (value: ThreadTranscriptPayload) => void;
        let markStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            markStarted = resolve;
        });
        const loadThreadTranscript = vi.fn(() => {
            markStarted();
            return new Promise<ThreadTranscriptPayload>((resolve) => {
                release = resolve;
            });
        });
        const mounted = mountBoard(
            initialSection,
            loadThreadTranscript,
            async () => ({ ...block(firstStep), sessionId: 's1', args: '{}', result: '' })
        );
        mounted.board.setThreadTranscript('thread-1', payload);

        const segment = document.querySelector<HTMLElement>('.context-bar-segment[data-block-id="0-tool-7"]') as HTMLElement;
        segment.click();
        await started;
        expect(loadThreadTranscript).toHaveBeenCalledTimes(1);
        expect(release).toBeTypeOf('function');

        mounted.board.bindSession('s2');
        expect(document.querySelector('.dialog')).toBeNull();
        release(payload);
        await settled();
        expect(document.querySelector('.dialog')).toBeNull();
        expect(document.querySelector('.block-detail-pane img')).toBeNull();
    });

    it('closes the image dialog and button when the board is cleared', async () => {
        const initialSection = section([step('7', '9', [media('shot-1')])]);
        const payload = transcript([toolMessage('call-7', attachment('shot-1', PNG_A))]);
        const mounted = mountBoard(initialSection, vi.fn(async () => payload));
        mounted.board.setThreadTranscript('thread-1', payload);

        const button = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
        button.click();
        await settled();
        expect(document.querySelector('.dialog')).not.toBeNull();

        mounted.board.clear();
        expect(document.querySelector('.dialog')).toBeNull();
        expect(document.querySelector('.context-bar-image-button')).toBeNull();
    });

    it('drops a stale byte response after a newer transcript arrives and cleans up on section removal', async () => {
        const firstStep = step('7', '9', [media('shot-1')]);
        const initialSection = section([firstStep]);
        let board: TurnBoard | undefined;
        let release: ((payload: ThreadTranscriptPayload) => void) | undefined;
        const loadThreadTranscript = vi.fn(() => new Promise<ThreadTranscriptPayload>((resolve) => {
            release = resolve;
        }));
        const mounted = mountBoard(initialSection, loadThreadTranscript);
        board = mounted.board;

        const button = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
        button.click();
        await settled();
        expect(document.querySelector('.dialog .preview-note')?.textContent).toContain('Loading latest image');

        const newerPayload = transcript([toolMessage('call-7', attachment('shot-1', PNG_C))], 2);
        board.setThreadTranscript('thread-1', newerPayload);
        await settled();
        expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);

        release?.(transcript([toolMessage('call-7', attachment('shot-1', PNG_B))], 1));
        await settled();
        expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);

        const ops = [{ op: 'section:remove', turnId: 't1', sectionId: 't1:0' }] as const;
        applyOpsToDisplay(mounted.view, 't1', ops, new Map());
        board.applyViewOps('t1', ops, mounted.view);
        expect(document.querySelector('.dialog')).toBeNull();
        expect(document.querySelector('.context-bar-image-button')).toBeNull();
    });
});
