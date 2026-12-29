// Canonical session background-instance routes (generated contract T14).

import type { BackgroundInstance, DeleteBackgroundInstanceResult } from '../shared/harness-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { killSessionBackgroundInstance, listSessionBackgroundInstances, pinApiRoot } from './api';

const owned: BackgroundInstance = {
    kind: 'browser',
    id: 'browser-11111111-1111-4111-8111-111111111111',
    threadId: 'thread-1',
    callId: 'call-1',
    runScope: 'scope-1',
    startedAt: 1_700_000_000_000,
    url: 'http://browser.local/one'
};

const killed: DeleteBackgroundInstanceResult = {
    killed: true,
    kind: 'browser',
    id: owned.id
};

beforeEach(() => {
    pinApiRoot('/v1/harness');
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('session background instance client', () => {
    it('lists the session inventory through the generated GET route', async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify({ instances: [owned] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            })
        );
        vi.stubGlobal('fetch', fetchMock);

        await expect(listSessionBackgroundInstances('session/1')).resolves.toEqual({ instances: [owned] });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String(fetchMock.mock.calls[0][0])).toBe(
            '/v1/harness/sessions/session%2F1/background-instances'
        );
        expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined();
    });

    it('deletes exactly one kind/id through the generated DELETE route', async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify(killed), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            })
        );
        vi.stubGlobal('fetch', fetchMock);

        await expect(killSessionBackgroundInstance('s1', 'browser', owned.id)).resolves.toEqual(killed);
        expect(String(fetchMock.mock.calls[0][0])).toBe(
            `/v1/harness/sessions/s1/background-instances/browser/${owned.id}`
        );
        expect(fetchMock.mock.calls[0][1]?.method).toBe('DELETE');
    });
});
