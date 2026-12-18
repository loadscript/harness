// Fenced-code copy affordance for transcript Markdown (R1-R3).
//
// Pins the post-sanitization decorator contract:
//   - one real <button> per rendered `pre.code-block`, appended as the SECOND child
//     of a `.code-shell` (a sibling of the scrollport, never inside it);
//   - the button is the shared `createTextCopyButton` control, so its glyph, live
//     feedback child and accessible label come from ui/dialog.ts;
//   - clicking copies THIS fence's Markdown source only — no fence markers, no
//     language caption, original newlines/indentation — including fences whose
//     rendered DOM was truncated at the 40k highlight cap;
//   - fences nested in blockquotes/lists pair in document order;
//   - a raw model-supplied `pre.code-block` still gets a control but copies its DOM
//     text, and a document with no fence is returned untouched.
//
// Run: yarn vitest run --config src/frontend/vitest.config.ts src/frontend/ui/code-copy.test.ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CODE_COPY_CLASS, CODE_SHELL_CLASS, enhanceCodeBlocks } from './code-copy';
import { markdownFragment } from './markdown';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// jsdom's navigator has no clipboard by default. Define/restore an own property so
// each test states exactly which clipboard path is available (same helper as
// ui/dialog-copy.test.ts:27-34).
const setClipboard = (writeText: ((text: string) => Promise<void>) | undefined): void => {
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: writeText === undefined ? undefined : { writeText }
    });
};

// Render exactly the way ui/turns.ts does: sanitize the Markdown, decorate the
// fragment, then mount it inside a `.markdown` host (the CSS scope the button and
// wrapping rules target).
const render = (markdown: string): HTMLElement => {
    const host = document.createElement('div');
    host.className = 'markdown';
    host.append(enhanceCodeBlocks(markdownFragment(markdown), markdown));
    document.body.append(host);
    return host;
};

const shells = (host: HTMLElement): HTMLElement[] =>
    Array.from(host.querySelectorAll<HTMLElement>(`.${CODE_SHELL_CLASS}`));

const copyButton = (shell: Element): HTMLButtonElement => {
    const button = shell.querySelector<HTMLButtonElement>(`button.${CODE_COPY_CLASS}`);
    if (button === null) throw new Error('copy button missing from shell');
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

it('appends exactly one copy button beside each fence, never inside the pre', () => {
    const host = render('```ts\nconst a = 1;\n```\n\n```js\nlet b = 2;\n```');
    const wrapped = shells(host);

    expect(wrapped).toHaveLength(2);
    for (const shell of wrapped) {
        // Shell children in order: the original sanitized <pre>, then the button.
        expect(shell.children).toHaveLength(2);
        const [pre, button] = Array.from(shell.children);
        expect(pre.tagName).toBe('PRE');
        expect(pre.className).toBe('code-block');
        expect(pre.querySelector('button')).toBeNull();
        expect(button.tagName).toBe('BUTTON');
        expect(button.className).toBe(`text-copy ${CODE_COPY_CLASS}`);
        expect(button.getAttribute('type')).toBe('button');
        expect(button.getAttribute('aria-label')).toBe('Copy code');
        // R1: a native, tabbable button — no tabindex hack and no disabled state.
        expect(button.tabIndex).toBe(0);
        expect(button.disabled).toBe(false);
    }
});

it('uses the shared copy glyph and the hidden live feedback child', () => {
    const host = render('```ts\nconst a = 1;\n```');
    const button = copyButton(shells(host)[0]);

    const icon = button.querySelector('svg.dialog-copy-icon');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.getAttribute('focusable')).toBe('false');
    // The @rightless/icons `copy` glyph's back-sheet path (the front sheet is a <rect>, so
    // `path` lands here first) — exact `d`, hardcoded.
    expect(icon?.querySelector('path')?.getAttribute('d')).toBe(
        'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'
    );

    const feedback = button.querySelector('.dialog-copy-feedback');
    expect(feedback?.getAttribute('role')).toBe('status');
    expect(feedback?.getAttribute('aria-live')).toBe('polite');
    expect(feedback?.textContent).toBe('');
    expect(button.title).toBe('Copy code');
});

it('copies only the clicked fence, in document order', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    const host = render('```ts\nconst a = 1;\n```\n\ntext between\n\n```js\nlet b = 2;\n```');
    const [first, second] = shells(host).map(copyButton);

    first.click();
    await flush();
    second.click();
    await flush();

    expect(writeText.mock.calls).toEqual([['const a = 1;'], ['let b = 2;']]);
});

it('copies the fence source without markers, label or caption, preserving newlines and indentation', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    const host = render('```ts\nfunction x() {\n    return 1;\n}\n```');
    // The caption and the class are renderer output; neither may reach the payload.
    expect(host.querySelector('pre.code-block')?.getAttribute('data-language')).toBe('ts');
    expect(host.querySelector('pre.code-block > code')?.className).toBe('hljs language-typescript');

    copyButton(shells(host)[0]).click();
    await flush();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('function x() {\n    return 1;\n}');
});

it('copies the complete source of a fence past the 40k highlight cap', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    // The renderer keeps the first 40_000 characters (markdown.ts:246-278); the
    // decorator must still hand the clipboard the untruncated Markdown source.
    const source = 'x'.repeat(40_001);
    const host = render(`\`\`\`\n${source}\n\`\`\``);

    expect(host.querySelector('pre.code-block > code')?.textContent?.length).toBe(40_000);
    copyButton(shells(host)[0]).click();
    await flush();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(source);
});

it('pairs fences nested in a blockquote and a list in document order', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    const host = render(
        '> ```ts\n> const quoted = 1;\n> ```\n\n- item\n\n    ```js\n    const listed = 2;\n    ```'
    );
    const buttons = shells(host).map(copyButton);
    expect(buttons).toHaveLength(2);

    buttons[0].click();
    await flush();
    buttons[1].click();
    await flush();

    expect(writeText.mock.calls).toEqual([['const quoted = 1;'], ['const listed = 2;']]);
});

it('decorates a raw model-supplied pre with its rendered DOM text', async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);

    // Raw HTML has no parser `code` token, so it cannot borrow a fence's source.
    const host = render('raw:\n\n<pre class="code-block"><code>plain &lt;tag&gt;</code></pre>');
    const wrapped = shells(host);
    expect(wrapped).toHaveLength(1);

    copyButton(wrapped[0]).click();
    await flush();

    expect(writeText).toHaveBeenCalledWith('plain <tag>');
});

it('returns the fragment untouched when the document has no fence', () => {
    const fragment = markdownFragment('plain **prose**');
    const paragraph = fragment.firstElementChild;

    expect(enhanceCodeBlocks(fragment, 'plain **prose**')).toBe(fragment);
    expect(paragraph?.tagName).toBe('P');
    expect(fragment.querySelector(`.${CODE_SHELL_CLASS}`)).toBeNull();
    expect(fragment.querySelector('button')).toBeNull();
});
