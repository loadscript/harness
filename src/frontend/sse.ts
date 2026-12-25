// Incremental SSE parsing and terminal-frame consumption for the Rust preview routes.
//
// Regenerate and sample-stream both put one JSON `RegenerateStreamFrame` /
// `SampleStreamFrame` on each SSE event. The parser below implements the wire rules
// rather than assuming one `data:` line per chunk: CRLF/CR/LF, split UTF-8 chunks,
// comments, and multi-line `data:` fields are all legal. `done` and `error` are
// terminal; an abort returns the partial content instead of turning cancellation
// into a provider failure.

import {
    HARNESS_EPOCH_HEADER,
    HARNESS_REVISION_HEADER
} from '@loadscript/harness/shared/harness-api';
import type {
    RegenerateStreamFrame,
    SampleStreamFrame,
    StreamErrorPayload
} from '@loadscript/harness/shared/harness-api';

/** The closed frame union shared by regenerate and sample-stream. */
export type HarnessSseFrame = RegenerateStreamFrame | SampleStreamFrame;

/** A terminal `done` frame, without the terminal `error` variant. */
export type HarnessSseDoneFrame = Extract<HarnessSseFrame, { type: 'done' }>;

/** A terminal error frame and its machine-readable Rust error class. */
export type HarnessSseErrorFrame = Extract<HarnessSseFrame, { type: 'error' }>;

/** Callbacks invoked as each frame is applied, in wire order. */
export type HarnessSseConsumeOptions<F extends HarnessSseFrame> = {
    signal?: AbortSignal;
    onFrame?: (frame: F) => void;
    onDelta?: (content: string, frame: F) => void;
    onReset?: () => void;
};

/** The result of consuming one preview response body. */
export type HarnessSseConsumption<F extends HarnessSseFrame> = {
    /** Present only for a terminal `done`; aborts have no terminal frame. */
    frame?: Extract<F, { type: 'done' }>;
    /** Accumulated delta text, or the authoritative done content when supplied by the caller. */
    content: string;
    aborted: boolean;
    /** Response headers are retained even when the terminal frame has its own revision. */
    epoch?: string;
    revision?: number;
};

/** A stream-time `{type:'error'}` frame surfaced as an actionable error. */
export class HarnessSseFrameError extends Error {
    readonly code: StreamErrorPayload['code'];
    readonly frame: HarnessSseErrorFrame;

    constructor(frame: HarnessSseErrorFrame) {
        const message = frame.error?.message;
        super(typeof message === 'string' && message.length > 0 ? message : 'The harness preview stream reported an error.');
        this.name = 'HarnessSseFrameError';
        this.code = frame.error?.code;
        this.frame = frame;
    }
}

/** True for DOM abort errors, including Node fetch's plain `Error: aborted`. */
export const isHarnessAbortError = (error: unknown): boolean => {
    if (typeof error !== 'object' || error === null) return false;
    const { name, message } = error as { name?: unknown; message?: unknown };

    // Native Node fetch rejects an aborted request body with a plain Error whose
    // name is `Error`, not the DOMException `AbortError` used by browsers.
    return name === 'AbortError' || (name === 'Error' && message === 'aborted');
};

/** The incremental parser surface; chunks are decoded text, not Uint8Array values. */
export type HarnessSseParser<F extends HarnessSseFrame> = {
    push(chunk: string, stopOnTerminal?: boolean): F[];
    end(): F[];
};

/**
 * Create one incremental SSE parser. A blank line dispatches the accumulated
 * `data:` lines with SSE's single-newline join; `end()` also dispatches a final
 * unterminated event so a server that closes immediately after `done` is not
 * mistaken for a truncated response.
 */
export const createHarnessSseParser = <F extends HarnessSseFrame = HarnessSseFrame>(): HarnessSseParser<F> => {
    let buffer = '';
    let dataLines: string[] = [];

    // One complete event -> one canonical frame. Blank data is a keepalive, not a
    // JSON protocol error; malformed non-blank data names a bounded excerpt.
    const takeEvent = (): F | null => {
        if (dataLines.length === 0) return null;

        const text = dataLines.join('\n');
        dataLines = [];
        if (text.trim().length === 0) return null;

        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw new Error(`The harness event stream sent a malformed frame: ${text.slice(0, 160)}`);
        }

        if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { type?: unknown }).type !== 'string') {
            throw new Error(`The harness event stream sent a frame without a type: ${text.slice(0, 160)}`);
        }

        return parsed as F;
    };

    // SSE removes exactly one optional space after the colon. Other whitespace
    // belongs to the JSON payload and is intentionally preserved.
    const takeLine = (line: string): F | null => {
        if (line.length === 0) return takeEvent();
        if (line.startsWith(':')) return null;
        if (line === 'data') {
            dataLines.push('');
            return null;
        }
        if (!line.startsWith('data:')) return null;

        const value = line.slice('data:'.length);
        dataLines.push(value.startsWith(' ') ? value.slice(1) : value);

        return null;
    };

    // Find the next line ending without splitting a CRLF pair across chunks. A
    // trailing CR is held until the next push (or end()) so it cannot become two
    // line endings when the following chunk starts with LF.
    const drain = (final: boolean, stopOnTerminal = false): F[] => {
        const frames: F[] = [];

        for (;;) {
            let newline = -1;
            for (let index = 0; index < buffer.length; index += 1) {
                const character = buffer[index];
                if (character === '\n' || character === '\r') {
                    newline = index;
                    break;
                }
            }

            if (newline < 0) break;
            if (!final && buffer[newline] === '\r' && newline === buffer.length - 1) break;

            const line = buffer.slice(0, newline);
            const carriageReturn = buffer[newline] === '\r';
            const width = carriageReturn && buffer[newline + 1] === '\n' ? 2 : 1;
            buffer = buffer.slice(newline + width);

            const frame = takeLine(line);
            if (frame !== null) {
                frames.push(frame);
                if (stopOnTerminal && (frame.type === 'done' || frame.type === 'error')) return frames;
            }
        }

        if (final && buffer.length > 0) {
            const line = buffer;
            buffer = '';
            const frame = takeLine(line);
            if (frame !== null) frames.push(frame);
        }

        // EOF dispatches a final data event even without a blank line.
        if (final) {
            const frame = takeEvent();
            if (frame !== null) frames.push(frame);
        }

        return frames;
    };

    return {
        push: (chunk, stopOnTerminal) => {
            buffer += chunk;
            return drain(false, stopOnTerminal);
        },
        end: () => drain(true)
    };
};

/**
 * Consume one Rust SSE response. Delta/reset callbacks observe the accumulated
 * content; `done` stops at the authoritative terminal frame, `error` throws
 * `HarnessSseFrameError`, and abort/EOF without `done` are distinguished.
 */
export const consumeHarnessSse = async <F extends HarnessSseFrame>(
    response: Response,
    options: HarnessSseConsumeOptions<F> = {}
): Promise<HarnessSseConsumption<F>> => {
    const reader = response.body?.getReader();
    if (reader === undefined || reader === null) {
        throw new Error('The harness preview response carried no readable event stream.');
    }

    const epoch = response.headers.get(HARNESS_EPOCH_HEADER) ?? undefined;
    const revisionRaw = response.headers.get(HARNESS_REVISION_HEADER);
    const parsedRevision = revisionRaw === null ? Number.NaN : Number(revisionRaw);
    const revision = Number.isFinite(parsedRevision) ? parsedRevision : undefined;
    const metadata = {
        ...(epoch === undefined ? {} : { epoch }),
        ...(revision === undefined ? {} : { revision })
    };

    const decoder = new TextDecoder();
    const parser = createHarnessSseParser<F>();
    const signal = options.signal;
    let content = '';
    let terminal: Extract<F, { type: 'done' }> | undefined;
    let aborted = false;
    let stopped = false;

    // Apply frames in arrival order. Unknown future frame types are tolerated;
    // the closed Rust variants are the only ones that mutate or terminate.
    const apply = (frame: F): boolean => {
        options.onFrame?.(frame);

        if (frame.type === 'delta') {
            if (typeof frame.delta === 'string') {
                content += frame.delta;
                options.onDelta?.(content, frame);
            }
            return false;
        }

        if (frame.type === 'reset') {
            content = '';
            options.onReset?.();
            return false;
        }

        if (frame.type === 'error') {
            throw new HarnessSseFrameError(frame as HarnessSseErrorFrame);
        }

        if (frame.type === 'done') {
            // The done message is authoritative and may include a final
            // normalization that was never present in the delta chunks.
            if (typeof frame.message?.content === 'string') content = frame.message.content;
            terminal = frame as Extract<F, { type: 'done' }>;
            return true;
        }

        return false;
    };

    const applyFrames = (frames: readonly F[]): boolean => {
        for (const frame of frames) {
            if (apply(frame)) return true;
        }
        return false;
    };

    // Race a pending read against abort as well as checking between reads. A
    // custom ReadableStream is allowed to leave read() pending forever; the
    // caller's AbortSignal must still settle the preview with partial content.
    const readChunk = async () => {
        if (signal === undefined) return reader.read();
        if (signal.aborted) return { done: true as const, value: undefined };

        return new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
            const cleanup = (): void => signal.removeEventListener('abort', onAbort);
            const onAbort = (): void => {
                cleanup();
                resolve({ done: true, value: undefined });
            };

            signal.addEventListener('abort', onAbort, { once: true });
            void reader.read().then(
                (result) => {
                    cleanup();
                    resolve(result);
                },
                (error: unknown) => {
                    cleanup();
                    reject(error);
                }
            );
        });
    };

    try {
        for (;;) {
            if (signal?.aborted === true) {
                aborted = true;
                break;
            }

            const read = await readChunk();
            if (read.done) break;

            const frames = parser.push(decoder.decode(read.value, { stream: true }), true);
            if (applyFrames(frames)) {
                stopped = true;
                break;
            }
        }

        if (signal?.aborted === true) aborted = true;

        // Flush decoder bytes and a final unterminated event only on a natural
        // EOF. A done/error/abort path must not manufacture another terminal.
        if (!stopped && !aborted) {
            if (applyFrames(parser.push(decoder.decode(), true))) stopped = true;
            if (!stopped && applyFrames(parser.end())) stopped = true;
        }
    } catch (error) {
        if (signal?.aborted === true || isHarnessAbortError(error)) {
            aborted = true;
        } else {
            throw error;
        }
    } finally {
        // done/error/abort leaves the rest of the body unread; cancelling also
        // releases the Rust SSE task through its disconnect token.
        void reader.cancel().catch(() => undefined);
    }

    if (aborted) return { content, aborted: true, ...metadata };
    if (terminal !== undefined) return { frame: terminal, content, aborted: false, ...metadata };

    throw new Error('The harness preview event stream ended before it reported done.');
};
