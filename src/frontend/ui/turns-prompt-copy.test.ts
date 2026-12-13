// The user prompt's copy affordance.
//
// Every turn shows its submitted prompt in a `.turn-prompt` block. The control
// lives in a `.prompt-shell` SIBLING of that block, at its top-right, so the
// Markdown re-parse that follows an attachment update never removes it.
//
// What is pinned here:
//   - one shared text-copy button per user prompt, outside the Markdown surface;
//   - the payload provider is the ORIGINAL prompt string, not the rendered DOM and
//     not the truncated `.tile-prompt` header preview (which is only
//     `plainPreview(prompt, 220)`), so a press copies the complete prompt;
//   - the press uses the shared success/feedback path.
//
// Run: yarn vitest run --config src/frontend/vitest.config.ts ui/turns-prompt-copy.test.ts

import type { SessionView } from '../../server/protocol';
import type { TurnSummary } from '../../shared/turn-display';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTurnBoard } from './turns';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const setClipboard = (writeText: ((text: string) => Promise<void>) | undefined): void => {
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: writeText === undefined ? undefined : { writeText }
    });
};

const mount = (
    options: Parameters<typeof createTurnBoard>[0] = {},
    sessionId?: string
): ReturnType<typeof createTurnBoard> => {
    const board = createTurnBoard(options);
    if (sessionId !== undefined) board.bindSession(sessionId);
    document.body.replaceChildren(board.element);
    return board;
};

const viewOfRow = (row: TurnSummary): SessionView =>
    ({
        id: 's1',
        harness: 'instruct',
        status: 'running',
        model: 'm1',
        createdAt: 1,
        updatedAt: 2,
        turns: [row],
        displays: {}
    }) as unknown as SessionView;

const previewRow = (preview: string, fullLength: number): TurnSummary =>
    ({
        id: 't1',
        index: 0,
        // The canonical wire row: `prompt` holds the bounded preview and the marker
        // says so. The verbatim text is NOT on this object.
        prompt: preview,
        promptPreview: preview,
        promptChars: fullLength,
        promptIsPreview: true,
        status: 'done',
        state: 'done',
        updatedAt: 2,
        sectionCount: 0,
        stepCount: 0,
        activeAgents: [],
        blocks: []
    }) as unknown as TurnSummary;

const copyButton = (): HTMLButtonElement => {
    const button = document.querySelector<HTMLButtonElement>('.prompt-copy');
    if (button === null) throw new Error('missing prompt copy button');
    return button;
};

beforeEach(() => {
    document.body.innerHTML = '';
    setClipboard(undefined);
});

afterEach(() => {
    document.body.innerHTML = '';
    setClipboard(undefined);
});

it('puts one copy control at the top-right of every user prompt, outside the Markdown', () => {
    const board = mount();
    board.begin('first prompt');
    board.begin('second prompt');

    const shells = [...document.querySelectorAll<HTMLElement>('.prompt-shell')];
    expect(shells).toHaveLength(2);

    for (const shell of shells) {
        const prompt = shell.querySelector<HTMLElement>('.turn-prompt');
        const button = shell.querySelector<HTMLButtonElement>('.prompt-copy');

        expect(prompt).not.toBeNull();
        expect(button).not.toBeNull();
        expect(prompt?.querySelector('button')).toBeNull();
        expect(button?.parentElement).toBe(shell);
        expect(shell.firstElementChild).toBe(prompt);
        expect(button?.className).toBe('text-copy prompt-copy');
        expect(button?.getAttribute('aria-label')).toBe('Copy prompt');
        expect(button?.title).toBe('Copy prompt');
        expect(button?.querySelector('svg.dialog-copy-icon > path')).not.toBeNull();
        expect(button?.querySelector('.dialog-copy-feedback')?.textContent).toBe('');
    }
});

it('copies the entire prompt even when the header preview truncates it', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    const prompt = `# Long task\n\n${Array.from({ length: 80 }, (_, index) => `step ${index}`).join('\n')}`;
    const board = mount();
    board.begin(prompt);

    const preview = document.querySelector<HTMLElement>('.tile-prompt')?.textContent ?? '';
    expect(preview.length).toBeLessThan(prompt.length);
    expect(preview.endsWith('\u2026')).toBe(true);

    const button = copyButton();
    button.click();
    await flush();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(prompt);
    expect(button.dataset.state).toBe('success');
    expect(button.querySelector('.dialog-copy-feedback')?.textContent).toBe('Copied');
});

it('reads the verbatim prompt for a loaded, preview-only row before copying it', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    const full = `# Recorded task\n\n${Array.from({ length: 80 }, (_, index) => `recorded step ${index}`).join('\n')}`;
    const preview = `${full.slice(0, 280).trimEnd()}\u2026`;
    const loadTurnPrompt = vi.fn(async () => full);

    const board = mount({ loadTurnPrompt }, 's1');
    const row = previewRow(preview, full.length);
    const turn = board.upsertView(row, viewOfRow(row));
    board.expand(turn);

    expect(document.querySelector<HTMLElement>('.turn-prompt')?.textContent).toContain('Recorded task');

    const button = copyButton();
    button.click();
    await flush();

    // The row never carried the full text, so the copy paid exactly ONE identified read
    // for that turn — and the clipboard received its answer, not the preview.
    expect(loadTurnPrompt).toHaveBeenCalledTimes(1);
    expect(loadTurnPrompt).toHaveBeenCalledWith({ turnId: 't1', sessionId: 's1' });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(full);

    // The resolved text is retained by the tile: a second press costs no second read.
    button.click();
    await flush();
    expect(loadTurnPrompt).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith(full);
});

it('reports failure instead of copying the preview when the verbatim read is unwired', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    const board = mount({}, 's1');
    const row = previewRow('truncated preview\u2026', 4_000);
    const turn = board.upsertView(row, viewOfRow(row));
    board.expand(turn);

    const button = copyButton();
    button.click();
    await flush();

    expect(writeText).not.toHaveBeenCalled();
    expect(button.dataset.state).toBe('error');
    expect(button.querySelector('.dialog-copy-feedback')?.textContent).toBe('Copy failed');
});
