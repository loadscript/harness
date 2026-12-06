// Fenced-code copy affordance for harness transcript Markdown (R1-R3).
//
// SECURITY BOUNDARY: `markdownHtml` (ui/markdown.ts) sanitizes model output with
// DOMPurify and deliberately forbids <button> (SANITIZE_OPTIONS.FORBID_TAGS,
// markdown.ts:357-389). The transcript therefore cannot ask the renderer for a
// button; this module decorates the ALREADY sanitized `pre.code-block` nodes with
// markup it builds itself. The only untrusted value involved is a fence's source
// text, which travels to the clipboard as a string and is never inserted as HTML.
//
// WHY A WRAPPER (R2): `.code-block` is the scrollport (`overflow: auto;
// max-height: 420px`, styles.css:6296-6310). A button inside it would scroll with
// the source and be clipped at the block's edge. Each <pre> is therefore wrapped in
// `.code-shell` and the real <button> is appended as the shell's second child:
// top-right of the well, outside the scrollport.
//
// SOURCE OF TRUTH (R3): `highlightCode` truncates a fence at
// MAX_HIGHLIGHT_CHARS = 40_000 (markdown.ts:246-278), so `code.textContent` is NOT
// the source of a very long fence. The exact Markdown string passed to
// `markdownHtml` is re-lexed with the harness dialect
// (`new Marked({ gfm: true, breaks: false })`, markdown.ts:311) and every block
// `code` token is paired, in document order, with a renderer-produced <pre>.
// `token.text` is the complete source the harness renderer received, newlines and
// indentation included and fence markers/info string excluded.
//
// PAIRING IS STRUCTURAL (mirrors the chat package's decorator, but stays local:
// chat depends on harness, so harness must never import from it):
// The HTML profile allows <pre>/<code>/class, so a model can inject its own
// `pre.code-block`. Text equality alone would let such a node claim a fence's
// payload. A block is paired ONLY when (a) its text equals the next code token, or
// is exactly the renderer's 40k truncation prefix, and (b) it has the exact shape
// the harness fence renderer emits (markdown.ts:313-338): `class="code-block"`,
// only `class`/`data-language` attributes, `data-language` equal to the sanitized
// author label, one direct <code> child whose only attribute is the optional
// `hljs language-<safe id>` class, and only text/hljs-span children. A block that
// fails the guard is still decorated (it is a `pre.code-block` the reader sees),
// but its button copies its rendered DOM text instead: it is raw HTML, not a
// Markdown fence. If token and block counts disagree, unmatched blocks use that
// DOM text rather than borrowing a neighbour's source.
//
// COPY CONTROL: the button is the shell's shared `createTextCopyButton`
// (ui/dialog.ts:778-805), so it inherits the proven clipboard path (async Clipboard
// API plus the focused-textarea/execCommand fallback for the plain-HTTP LAN
// deployment, dialog.ts:320-407), the inline copy/tick/error glyph
// (`svg.dialog-copy-icon`) and the visually hidden `role="status"` announcement.
// This module only supplies the per-fence payload provider and the `code-copy`
// layout hook.
import { Marked } from 'marked';
import { createTextCopyButton } from './dialog';

// The wrapper created around one sanitized `<pre class="code-block">`. Styled in
// styles.css (the `.markdown .code-shell` group); keeps the button outside the
// scrollport.
export const CODE_SHELL_CLASS = 'code-shell';

// The per-fence copy control's layout hook. The button also carries the shared
// `text-copy` class from ui/dialog.ts, so the icon/feedback children stay styled.
export const CODE_COPY_CLASS = 'code-copy';

// The harness's exact Markdown dialect. Options only: this instance never renders
// HTML, it only enumerates code tokens so it cannot become a second render path.
// Cross-reference: `markdownRenderer` in ui/markdown.ts:311.
const markdownLexer = new Marked({ gfm: true, breaks: false });

// One parser `code` token: the full payload plus the fence info string (marked's
// `token.lang`), which the structural guard needs. `lang` is the raw info string
// (empty string for an unlabelled fence); the renderer only reads its first
// whitespace-separated word.
type CodeBlockToken = {
    text: string;
    language: string | undefined;
};

// The harness cap, mirrored (not imported) because `MAX_HIGHLIGHT_CHARS` is a
// module-private const in ui/markdown.ts:246. This is the ONLY length at which
// `highlightCode` truncates (line 253: `code.length > MAX_HIGHLIGHT_CHARS`), so a
// shorter rendered prefix is never legitimate.
const HARNESS_HIGHLIGHT_CAP = 40_000;

// Mirrors `SAFE_LANGUAGE_ID` / `SAFE_LANGUAGE_LABEL` in ui/markdown.ts:212-213.
// The label is what `data-language` carries; the id is what the `hljs language-*`
// class carries.
const SAFE_LANGUAGE_ID = /^[a-z0-9_-]{1,32}$/;
const SAFE_LANGUAGE_LABEL = /[^A-Za-z0-9_+#./-]/g;

// The author label the harness renderer puts in `data-language`, computed with the
// same first-word / trim / strip / cap operations as `markdownRenderer.code`
// (markdown.ts:316, 324-325, 333-335) and `safeLanguageLabel` (220-224). An empty
// result means the renderer emits no `data-language` attribute at all.
const languageLabel = (language: string | undefined): string => {
    // `lang.split(/\s+/)[0]` exactly as the renderer does it (including the empty
    // first element a leading space produces).
    const requested = language === undefined ? undefined : language.split(/\s+/)[0];
    return (requested ?? '').trim().replace(SAFE_LANGUAGE_LABEL, '').slice(0, 32);
};

// The one direct `<code>` child of a renderer-produced block, or null when the
// shape is not renderer output. The fence renderer emits exactly one child and no
// stray text/whitespace (markdown.ts:333-335).
const directCodeOf = (block: HTMLPreElement): HTMLElement | null => {
    const children = Array.from(block.childNodes);
    if (children.length !== 1) return null;
    const [code] = children;
    if (!(code instanceof HTMLElement) || code.tagName !== 'CODE') return null;
    return code;
};

// True only when `block` has the exact shape the harness `code` renderer emits for
// `token` (markdown.ts:313-338). This is the structural discriminator: raw model
// HTML can copy a fence's TEXT, but an ordinary `<pre class="code-block">` lacks the
// renderer's `data-language` / `hljs language-*` structure and cannot claim that
// fence's payload.
//
// Exact shape enforced:
//   - `<pre class="code-block">` with no attributes other than that class and an
//     optional `data-language` equal to {@link languageLabel} (the renderer emits
//     `data-language` iff the label is non-empty; lines 333-335);
//   - exactly one direct child, a `<code>` element, with no attributes except an
//     optional class (lines 326-335 concatenate only class);
//   - when the fence has no language label, `<code>` must be class-less (the
//     renderer's `resolved === undefined` branch);
//   - any code class must be the renderer's exact `hljs language-<safe id>`;
//   - code content may only be text or highlight.js `<span>`s (every `code`
//     branch returns escaped text and/or hljs markup; lines 258-277).
//
// RESIDUAL AMBIGUITY: this guard verifies the renderer's observable shape and the
// author label, but it deliberately does not duplicate the harness's language-alias
// table. A raw node that ALSO forges the matching `data-language` can still claim a
// class-less fence token, and one that reproduces the class and exact hljs markup is
// byte-identical after DOMPurify. Separating either would mean importing/duplicating
// the alias table or re-running the renderer/sanitizer here, which this module
// deliberately does not do.
const isHarnessCodeBlock = (block: HTMLPreElement, token: CodeBlockToken): boolean => {
    // The renderer writes exactly this class; extra classes are not renderer output.
    if (block.className !== 'code-block') return false;

    // Only `class` + optional `data-language` may be present on a harness <pre>.
    if (block.getAttributeNames().some((name) => name !== 'class' && name !== 'data-language')) {
        return false;
    }

    // `data-language` is present iff the sanitized author label is non-empty.
    const label = languageLabel(token.language);
    const dataLanguage = block.getAttribute('data-language');
    if (label.length === 0 ? dataLanguage !== null : dataLanguage !== label) return false;

    const code = directCodeOf(block);
    if (code === null) return false;

    // <code> carries no attribute except its optional class.
    if (code.getAttributeNames().some((name) => name !== 'class')) return false;

    const codeClass = code.getAttribute('class');
    if (label.length === 0) {
        // No fence language: the renderer leaves <code> class-less (auto-detect
        // still adds spans, but never a class).
        if (codeClass !== null) return false;
    } else if (codeClass !== null) {
        // With a language, the only class the renderer writes is this pair.
        const languageClass = /^hljs language-(.+)$/.exec(codeClass);
        if (languageClass === null || !SAFE_LANGUAGE_ID.test(languageClass[1])) return false;
    }

    // The renderer's content is escaped text and/or hljs <span> elements only.
    return Array.from(code.childNodes).every(
        (child) =>
            child.nodeType === Node.TEXT_NODE ||
            (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName === 'SPAN')
    );
};

// Collect every block-level code token, with its fence info string, in the order the
// parser emits its HTML. `walkTokens` visits a parent before its children, and
// marked emits a list/blockquote wrapper before the blocks inside it, so this order
// matches `querySelectorAll('pre.code-block')` document order — including fences
// nested in lists and blockquotes.
//
// Inline code is a `codespan` token, never `code`, so it cannot leak in here.
// `token.text` is the same string the harness `code` renderer receives; marked has
// already applied its own tab/CRLF normalization, exactly as it did for rendering.
const codeBlockTokens = (markdown: string): CodeBlockToken[] => {
    const tokens: CodeBlockToken[] = [];
    markdownLexer.walkTokens(markdownLexer.lexer(markdown), (token) => {
        if (token.type === 'code') {
            tokens.push({ text: token.text, language: token.lang });
        }
    });
    return tokens;
};

// True when a rendered <pre>'s text is the token's full source (the normal case) or
// exactly the renderer's 40k truncation prefix. The cap branch mirrors
// `highlightCode`'s truncation condition (markdown.ts:253-254: it slices BEFORE
// highlighting/escaping, so the rendered text is exactly `token.text.slice(0,
// MAX_HIGHLIGHT_CHARS)`); a shorter prefix is never renderer output, so a raw <pre>
// containing the beginning of the next fence cannot claim that fence's token.
const matchesTokenSource = (rendered: string, candidate: string): boolean => {
    if (rendered === candidate) return true;
    return (
        rendered.length === HARNESS_HIGHLIGHT_CAP &&
        candidate.length > HARNESS_HIGHLIGHT_CAP &&
        candidate.startsWith(rendered)
    );
};

// Wrap one `<pre>` in the positioned shell and append its copy control. `replaceWith`
// detaches the <pre>; appending it to the shell restores the exact sanitized node
// (same attributes, same highlighted children). The button is a SIBLING of the
// scroll container, never a child (R2).
const decorateBlock = (block: HTMLPreElement, source: string): void => {
    const shell = document.createElement('div');
    shell.className = CODE_SHELL_CLASS;
    block.replaceWith(shell);
    shell.append(
        block,
        // `text` is a provider because the shared control resolves the payload on
        // every activation; the closure returns the immutable source of THIS fence.
        createTextCopyButton({
            label: 'Copy code',
            text: () => source,
            className: CODE_COPY_CLASS
        })
    );
};

// Decorate every rendered fenced code block in a sanitized fragment with its own
// copy control. `fragment` is the output of `markdownFragment(text)` and `markdown`
// is the exact string it was rendered from, so token order and DOM order describe the
// same document.
//
// Returns the same fragment (the caller inserts it directly). When the document has
// no fence the fragment is returned untouched and no lexer pass runs, which keeps
// plain prose and the streaming path cheap.
export const enhanceCodeBlocks = (
    fragment: DocumentFragment,
    markdown: string
): DocumentFragment => {
    const blocks = Array.from(fragment.querySelectorAll<HTMLPreElement>('pre.code-block'));
    if (blocks.length === 0) return fragment;

    const tokens = codeBlockTokens(markdown);
    let tokenIndex = 0;

    for (const block of blocks) {
        const token = tokens[tokenIndex];
        const rendered = block.textContent ?? '';

        // Advance the token cursor only on a full structural + text match, so a
        // rejected raw <pre> never shifts the pairing of the fences that follow it.
        let source: string | undefined;
        if (
            token !== undefined &&
            matchesTokenSource(rendered, token.text) &&
            isHarnessCodeBlock(block, token)
        ) {
            source = token.text;
            tokenIndex += 1;
        }

        // Fallback: this block has no trustworthy fence token (raw model HTML, or
        // fewer tokens than rendered blocks). Copy what the reader actually sees —
        // preferring the direct <code> child's text when the block has one.
        if (source === undefined) {
            source = directCodeOf(block)?.textContent ?? rendered;
        }

        decorateBlock(block, source);
    }

    return fragment;
};
