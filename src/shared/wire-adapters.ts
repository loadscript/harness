// Explicit REST-wire ↔ display/domain adapters.
//
// Rust owns the wire in `contract.rs`: pages use `next_cursor`/`observed_at`, turn rows use
// `promptPreview`/`promptChars`, and display reads stamp `revision`. The in-process display model
// keeps its camelCase `prompt` field and its revision-less cold projection. These pure functions are
// the only translation layer; they do not import server runtime code and are safe in the browser.

import type {
    DisplaySteerSummary as WireDisplaySteerSummary,
    PageMeta,
    TurnSummary as WireTurnSummary,
} from './harness-api';
import type {
    DisplaySteerSummary as DomainDisplaySteerSummary,
    TurnDisplay as DomainTurnDisplay,
    TurnSummary as DomainTurnSummary,
} from './turn-display';

/** Browser/page view-model spelling; the wire spelling remains `PageMeta & { items }`. */
export type HarnessPage<T> = {
    items: T[];
    nextCursor: string | null;
    observedAt: number;
    revision: number;
    limit: number;
};

/** A flat Rust page body, including the `PageMeta` fields flattened by serde. */
export type WirePage<T> = PageMeta & { items: T[] };

/** Adapt one Rust page without losing its observation time or collection revision. */
export const pageOf = <T>(body: WirePage<T>): HarnessPage<T> => ({
    items: body.items,
    nextCursor: body.next_cursor,
    observedAt: body.observed_at,
    revision: body.revision,
    limit: body.limit,
});

/** UTF-16 code-unit length, matching JavaScript `.length` and Rust's display counter. */
export const displayChars = (text: string): number => text.length;

/** Adapt one bounded steer row from the REST shape to the full-prompt domain shape. */
export const displaySteerToDomain = (
    steer: WireDisplaySteerSummary,
): DomainDisplaySteerSummary => {
    const { promptPreview, promptChars: _promptChars, ...rest } = steer;
    return { ...rest, prompt: promptPreview };
};

/**
 * Adapt a Rust turn row to the in-process display model.
 *
 * The preview is intentionally used as the domain prompt: the full verbatim prompt remains available
 * through `TurnResource.prompt` or the context block detail route, never invented from `promptChars`.
 */
export const turnSummaryToDomain = (row: WireTurnSummary): DomainTurnSummary => {
    const { promptPreview, promptChars: _promptChars, steers, ...rest } = row;

    return {
        ...rest,
        prompt: promptPreview,
        ...(steers === undefined ? {} : { steers: steers.map(displaySteerToDomain) }),
    };
};

/** Stamp the owning turn revision that the REST display route adds to a cold projector document. */
export const turnDisplayWithRevision = (
    display: DomainTurnDisplay,
    revision: number,
): DomainTurnDisplay & { revision: number } => ({ ...display, revision });
