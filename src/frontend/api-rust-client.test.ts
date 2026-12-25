// Captured Rust REST shapes for the generic client uplift: display identity
// headers, session plugins, agent instruction writes, and receipt adaptation.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getSessionAgent,
    getSessionPlugin,
    getTurnDisplay,
    getTurnDisplayDomain,
    getTurnDisplayResource,
    listSessionPlugins,
    listTurnEvents,
    patchTurnBlock,
    pinApiRoot,
    resumeSessionThread,
    updateSessionAgentInstruction,
    updateSessionPluginSettings
} from './api';

const calls: Array<{ method: string; url: string; body?: unknown }> = [];

const json = (value: unknown, headers: Record<string, string> = {}, status = 200): Response =>
    new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers }
    });

const serve = (handler: (url: string, init?: RequestInit) => Response): void => {
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            calls.push({
                method: init?.method ?? 'GET',
                url,
                body: init?.body === undefined ? undefined : JSON.parse(String(init.body))
            });
            return handler(url, init);
        })
    );
};

const wireDisplay = {
    turnId: 'turn 1',
    revision: 4,
    sections: [
        {
            id: 'section-0',
            rank: 'A',
            agent: 'instruct',
            agentLabel: 'IT1',
            state: 'done',
            nodes: [{ kind: 'text', id: 'node-1', text: 'answer', committed: true, chars: 6 }]
        }
    ]
};

beforeEach(() => {
    calls.length = 0;
    pinApiRoot('/v1/harness');
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('Rust display resource reads', () => {
    it('preserves epoch/header revision and adapts the domain display without losing either', async () => {
        serve(() =>
            json(
                { display: wireDisplay },
                { 'X-Harness-Epoch': 'epoch-rust', 'X-Harness-Revision': '12' }
            )
        );

        const resource = await getTurnDisplayResource('session 1', 'turn 1');
        expect(resource).toEqual({
            data: { ...wireDisplay, revision: 12 },
            epoch: 'epoch-rust',
            revision: 12
        });

        const legacy = await getTurnDisplay('session 1', 'turn 1');
        expect(legacy).toEqual({ ...wireDisplay, revision: 12, epoch: 'epoch-rust' });

        const domain = await getTurnDisplayDomain('session 1', 'turn 1');
        expect(domain).toEqual({
            turnId: 'turn 1',
            revision: 12,
            epoch: 'epoch-rust',
            sections: [
                {
                    id: 'section-0',
                    rank: 'A',
                    agent: 'instruct',
                    agentLabel: 'IT1',
                    state: 'done',
                    nodes: [{ kind: 'text', id: 'node-1', text: 'answer', committed: true, chars: 6 }]
                }
            ]
        });
        expect(calls.map((call) => call.url)).toEqual([
            '/v1/harness/sessions/session%201/turns/turn%201/display',
            '/v1/harness/sessions/session%201/turns/turn%201/display',
            '/v1/harness/sessions/session%201/turns/turn%201/display'
        ]);
    });

    it('uses the body revision when a proxy omits the revision header', async () => {
        serve(() => json({ display: wireDisplay }, { 'X-Harness-Epoch': 'epoch-rust' }));

        await expect(getTurnDisplayResource('s1', 'u1')).resolves.toEqual({
            data: { ...wireDisplay, revision: 4 },
            epoch: 'epoch-rust',
            revision: 4
        });
    });
});

describe('Rust session plugin and agent routes', () => {
    it('reads a session plugin page with Rust paging metadata and clears source_id with null', async () => {
        const plugin = {
            name: 'chat-preload',
            title: 'Chat preload',
            builtin: true,
            enabled: true,
            settings: [],
            values: { source_id: 'thread-1' }
        };
        serve((url, init) => {
            if (url.includes('/plugins?')) {
                return json({
                    items: [plugin],
                    limit: 25,
                    next_cursor: null,
                    observed_at: 123456,
                    revision: 8
                });
            }
            return json({ plugin: init?.method === 'PATCH' ? { ...plugin, values: {} } : plugin });
        });

        const page = await listSessionPlugins('s 1', { q: 'preload' });
        expect(page).toEqual({
            items: [plugin],
            nextCursor: null,
            observedAt: 123456,
            revision: 8,
            limit: 25
        });

        await expect(getSessionPlugin('s 1', 'chat-preload')).resolves.toEqual(plugin);
        await updateSessionPluginSettings('s 1', 'chat-preload', { source_id: null });
        expect(calls).toEqual([
            {
                method: 'GET',
                url: '/v1/harness/sessions/s%201/plugins?limit=25&q=preload',
                body: undefined
            },
            {
                method: 'GET',
                url: '/v1/harness/sessions/s%201/plugins/chat-preload',
                body: undefined
            },
            {
                method: 'PATCH',
                url: '/v1/harness/sessions/s%201/plugins/chat-preload',
                body: { settings: { source_id: null } }
            }
        ]);
    });

    it('reads one agent and patches the complete instruction subresource', async () => {
        const agent = {
            agent_id: 'instruct',
            profile: 'instruct',
            rank: 'A',
            origin: 'definition',
            model: 'm1',
            inherited_model: 'm0',
            instruction_source: 'catalogue',
            instruction_chars: 42,
            editable: true,
            deletable: false,
            restorable: true,
            revision: 7
        };
        const instruction = {
            session_id: 's1',
            agent_id: 'instruct',
            source: 'session',
            instruction: 'Follow the answer.',
            guidelines: [],
            chars: 18
        };
        serve((url) => (url.endsWith('/instruction') ? json(instruction) : json({ agent })));

        await expect(getSessionAgent('s1', 'instruct')).resolves.toEqual(agent);
        await expect(
            updateSessionAgentInstruction('s1', 'instruct', { instruction: null })
        ).resolves.toEqual(instruction);
        expect(calls).toEqual([
            { method: 'GET', url: '/v1/harness/sessions/s1/agents/instruct', body: undefined },
            {
                method: 'PATCH',
                url: '/v1/harness/sessions/s1/agents/instruct/instruction',
                body: { instruction: null }
            }
        ]);
    });
});

describe('Rust turn event paging', () => {
    it('sends the recorded-event type filter with cursor and limit', async () => {
        serve(() =>
            json({
                items: [],
                limit: 2,
                next_cursor: null,
                observed_at: 50,
                revision: 3,
                turn_id: 'u1',
                total_events: 0,
                partial: false
            })
        );

        const page = await listTurnEvents('s1', 'u1', { limit: 2, cursor: 'c2', type: 'text' });
        expect(page).toEqual({
            items: [],
            nextCursor: null,
            observedAt: 50,
            revision: 3,
            limit: 2,
            totalEvents: 0,
            partial: false
        });
        expect(calls[0]?.url).toBe('/v1/harness/sessions/s1/turns/u1/events?limit=2&cursor=c2&type=text');
    });
});

describe('Rust receipt contracts', () => {
    it('returns the bare Rust block receipt for both write axes', async () => {
        const receipt = {
            session_id: 's1',
            turn_id: 'u1',
            block_id: 'b1',
            included: false,
            reasoning_included: false,
            revision: 9
        };
        serve(() => json(receipt));
        await expect(patchTurnBlock('s1', 'u1', 'b1', { reasoningIncluded: false })).resolves.toEqual(receipt);
        await expect(patchTurnBlock('s1', 'u1', 'b1', { included: false })).resolves.toEqual(receipt);
    });

    it('retains the Rust resume TaskReceipt shape', async () => {
        const receipt = {
            session_id: 's1',
            turn_id: 'u1',
            status: 'queued',
            thread_id: 't1',
            session_revision: 4,
            accepted_at: 100,
            links: { turn: '/turn', turns: '/turns', thread: '/thread', stream: '/stream' }
        };
        serve(() => json(receipt));

        await expect(resumeSessionThread('s1', 't1')).resolves.toEqual(receipt);
        expect(calls[0]?.url).toBe('/v1/harness/sessions/s1/threads/t1/resume');
    });
});
