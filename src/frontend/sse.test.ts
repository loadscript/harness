// Rust-shaped regenerate/sample SSE fixtures. The parser is driven in arbitrary
// chunks; the client tests assert the exact POST bodies and terminal results.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    consumeHarnessSse,
    createHarnessSseParser,
    HarnessSseFrameError
} from './sse';
import type { RegenerateStreamFrame, SampleStreamFrame } from '@loadscript/harness/shared/harness-api';
import {
    pinApiRoot,
    regenerateThreadMessage,
    sampleThread,
    sampleThreadStream
} from './api';

const encoder = new TextEncoder();

const streamResponse = (chunks: readonly string[], headers: Record<string, string> = {}): Response => {
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
            controller.close();
        }
    });

    return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', ...headers }
    });
};

const jsonResponse = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' }
    });

const doneRegenerate: RegenerateStreamFrame = {
    type: 'done',
    revision: 7,
    message: {
        content: 'hello',
        reasoning: 'think',
        model: 'rust-model',
        usage: { input: 2, output: 3, total: 5 }
    }
};

beforeEach(() => {
    pinApiRoot('/v1/harness');
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('harness SSE parser', () => {
    it('handles CRLF, split chunks, comments, and multi-line data events', () => {
        const parser = createHarnessSseParser<RegenerateStreamFrame>();
        const chunks = [
            ': keepalive\r\n',
            'data: {"type":"delta",\r',
            '\ndata: "delta":"Hel"}\r\n\r\n',
            'data: {"type":"reset"}\n\n',
            'data: {"type":"delta","delta":"lo"}'
        ];

        const frames = chunks.flatMap((chunk) => parser.push(chunk));
        frames.push(...parser.end());

        expect(frames).toEqual([
            { type: 'delta', delta: 'Hel' },
            { type: 'reset' },
            { type: 'delta', delta: 'lo' }
        ]);
    });

    it('settles an abort while a stream read is still pending', async () => {
        const controller = new AbortController();
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(streamController) {
                pulls += 1;
                if (pulls === 1) {
                    streamController.enqueue(encoder.encode('data: {"type":"delta","delta":"Par"}\n\n'));
                }
                // The second read deliberately remains pending.
            }
        });
        const response = new Response(body, { status: 200 });
        const consumed = consumeHarnessSse<RegenerateStreamFrame>(response, { signal: controller.signal });

        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        controller.abort();

        await expect(consumed).resolves.toEqual({ content: 'Par', aborted: true });
    });

    it('returns partial content for Node fetch plain Error abort rejections', async () => {
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(streamController) {
                if (pulls++ === 0) {
                    streamController.enqueue(encoder.encode('data: {"type":"delta","delta":"Par"}\n\n'));
                    return;
                }
                // Native Node fetch rejects the request body with this plain
                // Error rather than a DOMException named AbortError.
                streamController.error(new Error('aborted'));
            }
        });
        const response = new Response(body, { status: 200 });

        await expect(
            consumeHarnessSse<RegenerateStreamFrame>(response)
        ).resolves.toEqual({ content: 'Par', aborted: true });
    });

    it('stops parsing at a terminal frame even when the same chunk has trailing bytes', () => {
        const parser = createHarnessSseParser<RegenerateStreamFrame>();
        const frames = parser.push(
            `data: ${JSON.stringify(doneRegenerate)}\n\ndata: {not-json}\n\n`,
            true
        );

        expect(frames).toEqual([doneRegenerate]);
    });

    it('returns partial content on abort and throws the canonical terminal error', async () => {
        const controller = new AbortController();
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(streamController) {
                if (pulls++ === 0) {
                    streamController.enqueue(encoder.encode('data: {"type":"delta","delta":"Par"}\n\n'));
                    return;
                }
                controller.abort();
                streamController.error(new DOMException('aborted', 'AbortError'));
            }
        });
        const response = new Response(body, { status: 200 });

        await expect(
            consumeHarnessSse<RegenerateStreamFrame>(response, { signal: controller.signal })
        ).resolves.toEqual({ content: 'Par', aborted: true });

        const errorResponse = streamResponse([
            'data: {"type":"error","error":{"message":"The model returned an empty answer.","code":"empty-answer"}}\n\n'
        ]);
        const failure = consumeHarnessSse<SampleStreamFrame>(errorResponse);

        await expect(failure).rejects.toBeInstanceOf(HarnessSseFrameError);
        await expect(failure).rejects.toMatchObject({ code: 'empty-answer' });
    });
});

describe('Rust regenerate and sample clients', () => {
    it('posts the canonical regenerate body and applies reset/done in order', async () => {
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        const deltas: string[] = [];
        let resets = 0;
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                calls.push({ url: String(input), init });
                return streamResponse(
                    [
                        'data: {"type":"delta","delta":"Hel"}\n\n',
                        'data: {"type":"reset"}\n\n',
                        'data: {"type":"delta","delta":"lo"}\n\n',
                        `data: ${JSON.stringify(doneRegenerate)}\n\n`
                    ],
                    { 'X-Harness-Epoch': 'rust-epoch', 'X-Harness-Revision': '7' }
                );
            })
        );

        const result = await regenerateThreadMessage(
            'session/a',
            'thread b',
            { message_id: 'message-1', model: '' },
            {
                onDelta: (content) => deltas.push(content),
                onReset: () => {
                    resets += 1;
                }
            }
        );

        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe('/v1/harness/sessions/session%2Fa/threads/thread%20b/regenerate');
        expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ message_id: 'message-1' });
        expect(calls[0]?.init?.headers).toEqual({
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            'X-Harness-Client': 'ui'
        });
        expect(deltas).toEqual(['Hel', 'lo']);
        expect(resets).toBe(1);
        expect(result).toEqual({
            content: 'hello',
            aborted: false,
            revision: 7,
            reasoning: 'think',
            model: 'rust-model',
            usage: { input: 2, output: 3, total: 5 },
            epoch: 'rust-epoch'
        });
    });

    it('maps a pre-stream Rust error envelope without consuming it as SSE', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () =>
                jsonResponse({ error: { message: 'Thread "t1" is running; stop it before regenerating a message.' } }, 409)
            )
        );

        await expect(
            regenerateThreadMessage('s1', 't1', { message_id: 'm1' })
        ).rejects.toThrow('Thread "t1" is running; stop it before regenerating a message.');
    });

    it('reads the non-writing JSON sample response without inventing a revision', async () => {
        const responseBody = {
            session_id: 's1',
            thread_id: 't1',
            message: { content: 'sample', model: 'rust-model' }
        };
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                calls.push({ url: String(input), init });
                return jsonResponse(responseBody);
            })
        );

        await expect(
            sampleThread('s1', {
                thread_id: 't1',
                messages: [{ role: 'user', content: 'continue' }]
            })
        ).resolves.toEqual(responseBody);
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe('/v1/harness/sessions/s1/sample');
        expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
            thread_id: 't1',
            messages: [{ role: 'user', content: 'continue' }]
        });
    });

    it('returns the sample done addresses/message and partial content on abort', async () => {
        const done: SampleStreamFrame = {
            type: 'done',
            session_id: 's1',
            thread_id: 't1',
            message: { content: 'sample answer', model: 'rust-model' }
        };
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => streamResponse([`data: ${JSON.stringify(done)}\n\n`]))
        );

        await expect(
            sampleThreadStream('s1', { thread_id: 't1', messages: [] })
        ).resolves.toEqual({
            session_id: 's1',
            thread_id: 't1',
            message: done.message,
            content: 'sample answer',
            aborted: false
        });

        const controller = new AbortController();
        controller.abort();
        await expect(
            sampleThreadStream('s1', { thread_id: 't1', messages: [] }, { signal: controller.signal })
        ).resolves.toEqual({ session_id: 's1', thread_id: 't1', content: '', aborted: true });
    });
});
