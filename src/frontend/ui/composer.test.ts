// Composer state helpers (R9/R10).
//
// These are the two decisions main.ts delegates to this module:
//   - which SINGLE action the field shows (submit / stop / none);
//   - how tall the auto-grown textarea is (one row, capped, scroll past the cap).
//
// The DOM wiring and the visual contract are pinned in composer-control.test.ts;
// this file pins the pure math so every state of the matrix is exact rather than
// "looks about right".

import { describe, expect, it } from 'vitest';
import {
    composerActionOf,
    composerFieldHeight,
    composerGrowPreservingScroll,
    composerLineHeight,
    composerMaxHeight,
    composerMaxLines,
    composerScrollCapture,
    composerScrollRestore
} from './composer';

describe('composerActionOf', () => {
    // R10 matrix: text present (idle OR running) => submit; empty + running => stop;
    // empty + idle => none. Text wins over pending so a running session can queue.
    it.each([
        ['text, idle', 'hello', false, 'submit'],
        ['text, running', 'hello', true, 'submit'],
        ['text with surrounding spaces, running', '  hello  ', true, 'submit'],
        ['empty, idle', '', false, 'none'],
        ['empty, running', '', true, 'stop'],
        // Whitespace is not submittable (run() trims), so it must behave as empty.
        ['spaces, idle', '   ', false, 'none'],
        ['spaces, running', '   ', true, 'stop'],
        ['newlines and tabs, idle', '\n\t \n', false, 'none'],
        ['newlines and tabs, running', '\n\t \n', true, 'stop']
    ] as const)('returns %s', (_label, value, pending, expected) => {
        expect(composerActionOf(value, pending)).toBe(expected);
    });

    // T5: a READY attachment makes an empty prompt submittable (the server accepts
    // an attachment-only turn). A pending read is excluded by the caller, which
    // passes the count of ENCODED files only.
    it('treats a ready attachment as submittable content', () => {
        expect(composerActionOf('', false, 1)).toBe('submit');
        expect(composerActionOf('', true, 1)).toBe('submit');
        expect(composerActionOf('   ', true, 2)).toBe('submit');
        // No text and no ready attachment keeps the old empty-field matrix.
        expect(composerActionOf('', true, 0)).toBe('stop');
        expect(composerActionOf('', false, 0)).toBe('none');
    });
});

describe('composerFieldHeight', () => {
    // scrollHeight 0 is the "no layout information" signal (jsdom/detached node):
    // the caller keeps the stylesheet's one-row default instead of collapsing.
    it('reports 0 when there is no measurement', () => {
        expect(composerFieldHeight(0, 2, 200)).toBe(0);
        expect(composerFieldHeight(-4, 2, 200)).toBe(0);
        expect(composerFieldHeight(Number.NaN, 2, 200)).toBe(0);
    });

    // border-box: scrollHeight excludes the border, so it is added back exactly once.
    it('adds the vertical borders to the measured content', () => {
        expect(composerFieldHeight(40, 2, 200)).toBe(42);
        expect(composerFieldHeight(120, 2, 200)).toBe(122);
        // Missing/nonsense border metrics never subtract or corrupt the height.
        expect(composerFieldHeight(40, 0, 200)).toBe(40);
        expect(composerFieldHeight(40, Number.NaN, 200)).toBe(40);
        expect(composerFieldHeight(40, -2, 200)).toBe(40);
    });

    // Grow freely until the cap, then clamp: styles.css turns the overflowing
    // content into a scroller at exactly this height.
    it('grows to the content and clamps at the cap', () => {
        expect(composerFieldHeight(119, 2, 200)).toBe(121);
        expect(composerFieldHeight(198, 2, 200)).toBe(200);
        expect(composerFieldHeight(199, 2, 200)).toBe(200);
        expect(composerFieldHeight(400, 2, 200)).toBe(200);
        // A missing cap (`max-height: none` parses to NaN) means no clamp at all.
        expect(composerFieldHeight(400, 2, 0)).toBe(402);
        expect(composerFieldHeight(400, 2, Number.NaN)).toBe(402);
    });
});

describe('composerMaxLines', () => {
    // R5: 3 text lines on the phone viewport, 5 on desktop. 860 is the SAME width the
    // shell's own `@media (max-width: 860px)` layout query switches at, so the cap and
    // the layout never disagree about what a "phone" is.
    it('gives phones 3 lines and desktop 5 lines at the shell breakpoint', () => {
        expect(composerMaxLines(320)).toBe(3);
        expect(composerMaxLines(600)).toBe(3);
        expect(composerMaxLines(860)).toBe(3);
        expect(composerMaxLines(861)).toBe(5);
        expect(composerMaxLines(1024)).toBe(5);
        expect(composerMaxLines(2560)).toBe(5);
    });

    // A width the browser cannot state (detached/embedded document) takes the roomier
    // desktop budget rather than silently clipping a draft to 3 lines.
    it('falls back to the desktop budget for non-finite widths', () => {
        expect(composerMaxLines(Number.NaN)).toBe(5);
        expect(composerMaxLines(Number.POSITIVE_INFINITY)).toBe(5);
    });
});

describe('composerLineHeight', () => {
    // A real browser resolves line-height to px, so that value is used verbatim.
    it('uses a resolved pixel line-height verbatim', () => {
        expect(composerLineHeight('20px', '13.5px')).toBe(20);
        expect(composerLineHeight('19.575px', '13.5px')).toBe(19.575);
        expect(composerLineHeight(24, 16)).toBe(24);
    });

    // `line-height: normal` is NOT resolved by getComputedStyle (jsdom reports it, and
    // a browser can too before layout). The stylesheet's own 1.45 ratio is the fallback
    // so the cap keeps matching the rendered line box instead of an invented number.
    it('derives the line box from font-size * 1.45 when line-height is unresolved', () => {
        expect(composerLineHeight('normal', '13.5px')).toBe(19.575);
        expect(composerLineHeight('normal', '14px')).toBe(20.3);
        expect(composerLineHeight('normal', 20)).toBe(29);
    });

    // jsdom's untouched computed style reports `normal` / `medium`: both fall through
    // to the stylesheet's 13.5px * 1.45 = 19.575px, never to NaN or 0.
    it('falls back to the stylesheet font-size when the size is unreadable', () => {
        expect(composerLineHeight('normal', 'medium')).toBe(19.575);
        expect(composerLineHeight('', '')).toBe(19.575);
        expect(composerLineHeight('0px', '0px')).toBe(19.575);
        expect(composerLineHeight('normal', '-4px')).toBe(19.575);
    });
});

describe('composerMaxHeight', () => {
    // The cap is the OUTER height of N readable lines in a border-box textarea:
    // N * line-height + vertical padding + the caller's summed vertical borders.
    it('caps desktop at 5 text lines plus padding and borders', () => {
        expect(
            composerMaxHeight({
                viewportWidth: 1024,
                lineHeight: '20px',
                fontSize: '13.5px',
                paddingTop: '10px',
                paddingBottom: '10px',
                borders: 2
            })
        ).toBe(122);
        // Exactly at the breakpoint the phone budget applies; one pixel wider is 5.
        expect(
            composerMaxHeight({
                viewportWidth: 860,
                lineHeight: 20,
                fontSize: 13.5,
                paddingTop: 10,
                paddingBottom: 10,
                borders: 2
            })
        ).toBe(82);
        expect(
            composerMaxHeight({
                viewportWidth: 861,
                lineHeight: 20,
                fontSize: 13.5,
                paddingTop: 10,
                paddingBottom: 10,
                borders: 2
            })
        ).toBe(122);
    });

    // The shipped font/line-height (13.5px * 1.45 = 19.575px) is fractional; rounding
    // UP keeps the last line whole instead of clipping its bottom pixel row.
    it('rounds a fractional line box up, never truncating the last line', () => {
        expect(
            composerMaxHeight({
                viewportWidth: 1024,
                lineHeight: '19.575px',
                fontSize: '13.5px',
                paddingTop: '10px',
                paddingBottom: '10px',
                borders: 2
            })
        ).toBe(120);
        expect(
            composerMaxHeight({
                viewportWidth: 320,
                lineHeight: '19.575px',
                fontSize: '13.5px',
                paddingTop: '10px',
                paddingBottom: '10px',
                borders: 2
            })
        ).toBe(81);
    });

    // jsdom's untouched computed style is `line-height: normal`, `font-size: medium`,
    // `padding: 0`, `border-width: medium`: the cap must still be a stable number.
    it('stays a real number when the computed metrics are unreadable', () => {
        expect(
            composerMaxHeight({
                viewportWidth: 1024,
                lineHeight: 'normal',
                fontSize: 'medium',
                paddingTop: '0',
                paddingBottom: '0',
                borders: Number.NaN
            })
        ).toBe(98);
        expect(
            composerMaxHeight({
                viewportWidth: 600,
                lineHeight: 'normal',
                fontSize: 'medium',
                paddingTop: '0',
                paddingBottom: '0',
                borders: Number.NaN
            })
        ).toBe(59);
    });

    // The horizontal padding (the 52px right gutter that keeps text off the action)
    // must NOT count against the vertical budget; only top/bottom do.
    it('counts only vertical padding and borders', () => {
        expect(
            composerMaxHeight({
                viewportWidth: 1024,
                lineHeight: '20px',
                fontSize: '13.5px',
                paddingTop: '10px',
                paddingBottom: '10px',
                borders: 0
            })
        ).toBe(120);
    });
});

// R1/R2 (mobile follow-up): the transient `height: auto` measurement removes the
// field's overflow and the browser clamps `scrollTop` to 0. These pin the exact
// capture/restore math that puts the reader back: scrolled-up stays exact, a
// bottom-pinned field follows the new bottom, and a shrink clamps to the new range.
describe('composerScrollCapture / composerScrollRestore', () => {
    it('captures a scrolled-up offset and restores the exact value afterwards', () => {
        const snapshot = composerScrollCapture({ scrollTop: 80, scrollHeight: 400, clientHeight: 100 });

        expect(snapshot).toEqual({ scrollTop: 80, atBottom: false });
        expect(composerScrollRestore(snapshot, { scrollHeight: 400, clientHeight: 100 })).toBe(80);
        // The same offset survives a LARGER final content box (rows added below).
        expect(composerScrollRestore(snapshot, { scrollHeight: 600, clientHeight: 100 })).toBe(80);
    });

    it('treats the bottom edge as pinned within one pixel', () => {
        // maxScroll = 300: 299 is still the edge, 298 is a reader who scrolled up.
        expect(
            composerScrollCapture({ scrollTop: 299, scrollHeight: 400, clientHeight: 100 })
        ).toEqual({ scrollTop: 299, atBottom: true });
        expect(
            composerScrollCapture({ scrollTop: 298, scrollHeight: 400, clientHeight: 100 })
        ).toEqual({ scrollTop: 298, atBottom: false });
    });

    it('follows the NEW bottom when the field was pinned there', () => {
        const snapshot = composerScrollCapture({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 });

        expect(snapshot).toEqual({ scrollTop: 300, atBottom: true });
        // 600 - 100 = a new maxScroll of 500, not the old 300.
        expect(composerScrollRestore(snapshot, { scrollHeight: 600, clientHeight: 100 })).toBe(500);
        // A shrink under a pinned reader also lands on the new (smaller) bottom.
        expect(composerScrollRestore(snapshot, { scrollHeight: 350, clientHeight: 100 })).toBe(250);
    });

    it('clamps a scrolled-up offset to a shrunk travel range', () => {
        const snapshot = composerScrollCapture({ scrollTop: 200, scrollHeight: 400, clientHeight: 100 });

        expect(snapshot.atBottom).toBe(false);
        // 250 - 100 = 150: the old 200 is no longer reachable.
        expect(composerScrollRestore(snapshot, { scrollHeight: 250, clientHeight: 100 })).toBe(150);
    });

    it('lands on 0 when there is no overflow at all', () => {
        const snapshot = composerScrollCapture({ scrollTop: 0, scrollHeight: 80, clientHeight: 100 });

        expect(snapshot).toEqual({ scrollTop: 0, atBottom: true });
        expect(composerScrollRestore(snapshot, { scrollHeight: 80, clientHeight: 100 })).toBe(0);
        expect(composerScrollRestore({ scrollTop: 60, atBottom: false }, { scrollHeight: 80, clientHeight: 80 })).toBe(0);
    });

    it('normalizes nonsense metrics to a safe 0 instead of leaking NaN', () => {
        expect(
            composerScrollCapture({ scrollTop: -5, scrollHeight: Number.NaN, clientHeight: Number.NaN })
        ).toEqual({ scrollTop: 0, atBottom: true });
        expect(
            composerScrollRestore(
                { scrollTop: 0, atBottom: false },
                { scrollHeight: Number.NaN, clientHeight: Number.NaN }
            )
        ).toBe(0);
        // No travel range (client taller than content) also reads as empty.
        expect(
            composerScrollRestore({ scrollTop: 30, atBottom: true }, { scrollHeight: 10, clientHeight: 40 })
        ).toBe(0);
    });
});

// The DOM half of the same contract: capture before `grow`, write after it. A plain
// <div> with stubbed scroll metrics stands in for the contentEditable field because
// jsdom has no layout; the callback itself clears `scrollTop` to mimic the browser's
// clamp during the transient `height: auto` pass.
describe('composerGrowPreservingScroll', () => {
    const scrollField = (metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }) => {
        const element = document.createElement('div');
        document.body.append(element);

        let scrollTop = metrics.scrollTop;
        const maxScroll = (): number => Math.max(0, metrics.scrollHeight - metrics.clientHeight);
        Object.defineProperty(element, 'scrollTop', {
            configurable: true,
            get: () => scrollTop,
            set: (value: number) => {
                scrollTop = Math.min(Math.max(0, value), maxScroll());
            }
        });
        Object.defineProperty(element, 'scrollHeight', {
            configurable: true,
            get: () => metrics.scrollHeight
        });
        Object.defineProperty(element, 'clientHeight', {
            configurable: true,
            get: () => metrics.clientHeight
        });

        return {
            element,
            metrics,
            read: (): number => scrollTop
        };
    };

    it('restores a scrolled-up field after the grow callback clamps it to 0', () => {
        const field = scrollField({ scrollTop: 80, scrollHeight: 400, clientHeight: 100 });

        composerGrowPreservingScroll(field.element, () => {
            // The browser's own clamp when `height: auto` removes the overflow.
            field.element.scrollTop = 0;
        });

        expect(field.read()).toBe(80);
        field.element.remove();
    });

    it('follows the new bottom when the field was pinned', () => {
        const field = scrollField({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 });

        composerGrowPreservingScroll(field.element, () => {
            field.element.scrollTop = 0;
            // Content grew while the reader was pinned.
            field.metrics.scrollHeight = 600;
        });

        expect(field.read()).toBe(500);
        field.element.remove();
    });

    it('clamps to 0 when the grown box has no overflow left', () => {
        const field = scrollField({ scrollTop: 80, scrollHeight: 400, clientHeight: 100 });

        composerGrowPreservingScroll(field.element, () => {
            field.element.scrollTop = 0;
            // The field grew tall enough to fit every row.
            field.metrics.clientHeight = 400;
        });

        expect(field.read()).toBe(0);
        field.element.remove();
    });
});
