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

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTurnBoard } from './turns';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const setClipboard = (writeText: ((text: string) => Promise<void>) | undefined): void => {
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: writeText === undefined ? undefined : { writeText }
    });
};

const mount = (): ReturnType<typeof createTurnBoard> => {
    const board = createTurnBoard({});
    document.body.replaceChildren(board.element);
    return board;
};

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
