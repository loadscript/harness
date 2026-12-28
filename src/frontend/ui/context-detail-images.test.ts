// Empty-text RESULT and safe image rendering for the block-detail inspector.

import type { ContextBlock, TurnBlockDetail } from '../../shared/turn-display';
import type { HarnessAttachment } from '../../types';
import {
    blockDetailCacheKeyOf,
    blockDetailCopyTextOf,
    blockDetailFingerprintOf,
    cachedBlockDetail,
    clearBlockDetailCache,
    openBlockDetail
} from './context-detail';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const PNG = 'iVBORw0KGgoAAAAA';
const ARGS = '{"path":"shot.png"}';

const attachment = (overrides: Partial<HarnessAttachment> = {}): HarnessAttachment => ({
    id: 'shot-1',
    kind: 'image',
    marker: '[Image 1]',
    name: 'shot-1.png',
    mime: 'image/png',
    size: 12,
    data: PNG,
    ...overrides
});

const meta = (overrides: Partial<ContextBlock> = {}): ContextBlock => ({
    kind: 'tool',
    id: '0-tool-7',
    turnId: 't1',
    sectionId: 't1:0',
    name: 'screenshot',
    chars: ARGS.length,
    argsChars: ARGS.length,
    resultChars: 0,
    inPrompt: true,
    state: 'ok',
    eventFrom: 7,
    eventTo: 9,
    ...overrides
});

const detail = (overrides: Partial<TurnBlockDetail> = {}): TurnBlockDetail => ({
    ...meta(),
    sessionId: 's1',
    args: ARGS,
    result: '',
    ...overrides
});

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const resultPane = (): HTMLElement => {
    const pane = document.querySelector<HTMLElement>('.block-detail-pane[data-pane="result"]');
    if (pane === null) throw new Error('missing result pane');
    return pane;
};

beforeEach(() => {
    clearBlockDetailCache();
    document.body.innerHTML = '<div id="app"></div>';
});

describe('block-detail image result', () => {
    it('renders the attached image for an empty settled result without caching bytes', async () => {
        const imageInputs: { block: ContextBlock; refresh: boolean }[] = [];
        const loadImage = vi.fn(async (input: { block: ContextBlock; refresh: boolean }) => {
            imageInputs.push(input);
            return attachment();
        });
        openBlockDetail({
            block: meta(),
            turnId: 't1',
            sessionId: 's1',
            load: async () => detail(),
            loadImage
        });
        await settled();

        expect(resultPane().querySelector<HTMLImageElement>('img')?.src).toBe(`data:image/png;base64,${PNG}`);
        expect(resultPane().textContent).toContain('empty text result · image attached');
        expect(document.querySelector('.block-detail')?.getAttribute('data-image')).toBe('ready');
        expect(resultPane().querySelector('.tool-copy')?.getAttribute('aria-label')).toBe('Copy result');
        expect(loadImage).toHaveBeenCalledTimes(1);
        expect(imageInputs.map((input) => input.refresh)).toEqual([true]);
        expect(imageInputs.map((input) => input.block.id)).toEqual(['0-tool-7']);

        const payload = cachedBlockDetail(blockDetailCacheKeyOf('s1', 't1', '0-tool-7'), blockDetailFingerprintOf(meta()));
        expect(payload).toBeDefined();
        expect(JSON.stringify(payload)).not.toContain(PNG);
        expect(blockDetailCopyTextOf(payload as NonNullable<typeof payload>)).toBe(`${ARGS}\n\n`);
    });

    it('keeps undefined result pending and never asks for an image', async () => {
        const loadImage = vi.fn(async () => attachment());
        openBlockDetail({
            block: meta({ state: 'running', resultChars: undefined, eventTo: 7 }),
            turnId: 't1',
            sessionId: 's1',
            load: async () => detail({ state: 'running', result: undefined, resultChars: undefined, eventTo: 7 }),
            loadImage
        });
        await settled();

        expect(document.querySelector('.block-detail-note')?.getAttribute('data-detail')).toBe('pending');
        expect(document.querySelector('.block-detail-note')?.textContent).toBe('no result recorded for this call yet');
        expect(resultPane().querySelector('img')).toBeNull();
        expect(loadImage).not.toHaveBeenCalled();
    });

    it('labels an empty result honestly when no image can be resolved', async () => {
        openBlockDetail({
            block: meta(),
            turnId: 't1',
            sessionId: 's1',
            load: async () => detail()
        });
        await settled();

        expect(resultPane().querySelector('img')).toBeNull();
        expect(resultPane().querySelector('.block-detail-note')?.textContent).toBe('empty text result · image unavailable');
    });

    it('refuses an unsafe image MIME instead of creating a scriptable source', async () => {
        openBlockDetail({
            block: meta(),
            turnId: 't1',
            sessionId: 's1',
            load: async () => detail(),
            loadImage: async () => attachment({ mime: 'image/svg+xml', name: 'shot-1.svg' })
        });
        await settled();

        expect(resultPane().querySelector('img')).toBeNull();
        expect(resultPane().textContent).toContain('This image type is not previewed inline for safety.');
        expect(resultPane().textContent).not.toContain(PNG);
    });

    it('does not paint a late image after the inspector closes', async () => {
        let release!: (value: HarnessAttachment) => void;
        let markStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            markStarted = resolve;
        });
        const loadImage = vi.fn(() => {
            markStarted();
            return new Promise<HarnessAttachment>((resolve) => {
                release = resolve;
            });
        });
        const handle = openBlockDetail({
            block: meta(),
            turnId: 't1',
            sessionId: 's1',
            load: async () => detail(),
            loadImage
        });

        // Wait for the actual image request, not merely the text-detail request.
        await started;
        expect(loadImage).toHaveBeenCalledTimes(1);
        expect(release).toBeTypeOf('function');
        handle.close();
        release(attachment());
        await settled();

        expect(document.querySelector('.dialog')).toBeNull();
        expect(document.querySelector('.block-detail-pane img')).toBeNull();
    });
});
