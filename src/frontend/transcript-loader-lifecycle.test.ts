// Per-session transcript loader generation regression for image inspection.

import type { ThreadTranscriptPayload } from './view-model';
import { createThreadTranscriptLoader } from './view-api';
import { describe, expect, it, vi } from 'vitest';

const payload = (threadId: string, raw: string): ThreadTranscriptPayload => ({
    threadId,
    agent: 'instruct',
    messages: [],
    raw,
    revision: 1
});

describe('transcript loader session generations', () => {
    it('drops an invalidated A read after A→B→A reuses the same thread id', async () => {
        const stale = payload('thread-1', 'stale-a');
        const fresh = payload('thread-1', 'fresh-a');
        const other = payload('thread-1', 'session-b');
        let releaseA!: (value: ThreadTranscriptPayload) => void;
        const firstResolved = vi.fn();
        const loaderA = createThreadTranscriptLoader('A', {
            fetch: () => new Promise<ThreadTranscriptPayload>((resolve) => {
                releaseA = resolve;
            }),
            onResolved: firstResolved
        });

        const pendingA = loaderA.load('thread-1');
        // Releasing A invalidates its queue before B is opened.
        loaderA.invalidate();
        const loaderB = createThreadTranscriptLoader('B', { fetch: async () => other });
        expect(await loaderB.load('thread-1')).toBe(other);

        const secondResolved = vi.fn();
        const loaderAA = createThreadTranscriptLoader('A', {
            fetch: async () => fresh,
            onResolved: secondResolved
        });
        releaseA(stale);

        expect(await pendingA).toBeUndefined();
        expect(firstResolved).not.toHaveBeenCalled();
        expect(await loaderAA.load('thread-1')).toBe(fresh);
        expect(secondResolved).toHaveBeenCalledWith('thread-1', fresh);
    });

    it('shares one request settlement across duplicate waiters and settles failures', async () => {
        const fresh = payload('thread-1', 'fresh');
        let release!: (value: ThreadTranscriptPayload) => void;
        const began = vi.fn();
        const settled = vi.fn();
        const loader = createThreadTranscriptLoader('A', {
            fetch: () =>
                new Promise<ThreadTranscriptPayload>((resolve) => {
                    release = resolve;
                }),
            onRequest: (threadId) => {
                began(threadId);
                return settled;
            }
        });

        const first = loader.load('thread-1');
        const duplicate = loader.load('thread-1');
        expect(began).toHaveBeenCalledTimes(1);
        release(fresh);
        expect(await first).toBe(fresh);
        expect(await duplicate).toBe(fresh);
        expect(settled).toHaveBeenCalledTimes(1);
        expect(settled).toHaveBeenCalledWith(fresh);

        const failedSettlement = vi.fn();
        const failed = createThreadTranscriptLoader('A', {
            fetch: async () => {
                throw new Error('unreadable');
            },
            onRequest: () => failedSettlement
        });
        expect(await failed.load('thread-2')).toBeUndefined();
        expect(failedSettlement).toHaveBeenCalledWith(undefined);
    });

    it('allocates queued and rerun claims at request-begin without changing dedupe', async () => {
        const firstPayload = payload('thread-1', 'first');
        const rerunPayload = payload('thread-1', 'rerun');
        const secondPayload = payload('thread-2', 'second');
        const resolvers: ((value: ThreadTranscriptPayload) => void)[] = [];
        const settlements: ReturnType<typeof vi.fn>[] = [];
        const began: string[] = [];
        const loader = createThreadTranscriptLoader('A', {
            concurrency: 1,
            fetch: () =>
                new Promise<ThreadTranscriptPayload>((resolve) => {
                    resolvers.push(resolve);
                }),
            onRequest: (threadId) => {
                began.push(threadId);
                const settled = vi.fn();
                settlements.push(settled);
                return settled;
            }
        });

        const first = loader.load('thread-1');
        const second = loader.load('thread-2');
        void loader.refresh('thread-1');
        expect(began).toEqual(['thread-1', 'thread-2', 'thread-1']);
        expect(resolvers).toHaveLength(1);

        resolvers[0]?.(firstPayload);
        expect(await first).toBe(firstPayload);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(resolvers).toHaveLength(2);

        resolvers[1]?.(rerunPayload);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(resolvers).toHaveLength(3);
        resolvers[2]?.(secondPayload);
        expect(await second).toBe(secondPayload);

        expect(settlements[0]).toHaveBeenCalledWith(firstPayload);
        expect(settlements[1]).toHaveBeenCalledWith(secondPayload);
        expect(settlements[2]).toHaveBeenCalledWith(rerunPayload);
    });
});
