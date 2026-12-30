// R1 shell wiring: the transcript bar's destructive action is STOP while the conversation
// has live work, and it rides the EXISTING
// `POST /sessions/{id}/threads/{tid}/cancel` route with NO confirmation dialog.
//
// This is the wiring proof that the standalone board tests cannot give:
//   - `main.ts` passes `stopThread` into the board (mirroring how `deleteThread` reaches
//     it), so a live conversation's bar leads with `Stop` rather than a disabled `Delete`;
//   - one press sends exactly ONE cancel for the pressed thread, and no DELETE and no
//     dialog layer ever appear (R3 took the delete confirmation off every surface, so a
//     Stop press and a Delete press are both un-asked-for presses now);
//   - the control flips back to `Delete` from the ROSTER the shell re-reads after the stop
//     (`cancelViewThread` -> `refreshRoster` -> `applyView`), not from a local flag;
//   - and the Delete that follows needs nothing: the FIRST press is the
//     `DELETE .../threads/{tid}`, then the snapshot reconcile.
//
// `main.ts` boots on import, so (exactly like thread-delete-main.test.ts) the fixture stubs
// fetch and opens a saved session through the raw routes; `viewAwareFetch` compiles the
// answers into the display wire. The canonical `harness.v1` socket double supplies
// live frames; the legacy `/events` route remains only as a strict-adapter probe.
//
// Run: yarn vitest run --config src/frontend/vitest.config.ts thread-stop-main.test.ts

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
    HarnessDescriptor,
    SessionSnapshot,
    SessionThread,
    SessionTurn
} from '../server/protocol';
import { viewAwareFetch, viewOf, summaryOfTurn, wireRowOf } from './view-test-support';
import type { StreamDouble } from './view-test-support';

const T = 1_700_000_000_000;
const SESSION_KEY = 'underload-harness-app:session';

const descriptor = (): HarnessDescriptor =>
    ({
        name: 'instruct',
        title: 'Instruct',
        description: 'A general instruction-following agent.',
        requiresEndpoint: true,
        agents: ['instruct'],
        tools: [],
        coreTools: ['read'],
        entry: 'instruct',
        ranks: { instruct: 'A' },
        builtin: true,
        editable: true
    }) as HarnessDescriptor;

const agents = [
    {
        name: 'instruct',
        title: 'Instruct',
        description: 'Answers directly.',
        instruction: 'Answer.',
        guidelines: []
    }
];

const defaults = { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false };

const thread = (overrides: Partial<SessionThread> = {}): SessionThread => ({
    id: 'thread-a',
    agent: 'instruct',
    origin: 'host',
    status: 'running',
    sequence: 1,
    label: 'IN1',
    invocationIds: ['inv-a'],
    messages: [
        { role: 'user', content: 'hello thread' },
        { role: 'assistant', content: 'hello answer' }
    ],
    ...overrides
});

const turn = (overrides: Partial<SessionTurn> = {}): SessionTurn => ({
    id: 'turn-a',
    index: 0,
    prompt: 'hello thread',
    threadId: 'thread-a',
    status: 'running',
    startedAt: T,
    updatedAt: T + 100,
    events: [
        { type: 'start', agent: 'instruct', model: 'm1' },
        { type: 'text', agent: 'instruct', delta: 'hello answer' }
    ],
    eventTimes: [T, T + 50],
    ...overrides
});

// The conversation as the server holds it while the thread is mid-run.
const running = (): SessionSnapshot =>
    ({
        id: 's1',
        harness: 'instruct',
        status: 'running',
        model: 'm1',
        createdAt: 1,
        updatedAt: 2,
        messages: [],
        turns: [turn()],
        threads: [thread()]
    }) as SessionSnapshot;

// What the roster re-read answers once the cancel landed: the SAME conversation, thread
// `stopped`, its turn `cancelled`. Newer `updatedAt`, or `applyView` would reject it.
const stopped = (): SessionSnapshot =>
    ({
        ...running(),
        status: 'idle',
        updatedAt: 20,
        turns: [turn({ status: 'cancelled', updatedAt: T + 200 })],
        threads: [thread({ status: 'stopped' })]
    }) as SessionSnapshot;

const emptyAfterDelete = (from: SessionSnapshot): SessionSnapshot =>
    ({ ...from, updatedAt: 30, turns: [], threads: [] }) as SessionSnapshot;

const json = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 40));
};

type Call = { url: string; method: string | undefined };
type DeferredRowPage = { started: Promise<void>; release: () => void };

// The fixture server. `current` mutates as writes land, so a roster re-read after the stop
// answers the STOPPED document rather than the one the conversation opened with. The
// canonical stream double is installed before `main` is imported, exactly like the real
// harness.v1 observer; the raw routes remain the source for every composed REST answer.
type Fixture = {
    calls: Call[];
    canonical: Call[];
    stream: StreamDouble;
    current: SessionSnapshot;
    holdRowPage: () => DeferredRowPage;
};

const stubServer = async (initial: SessionSnapshot): Promise<Fixture> => {
    const calls: Call[] = [];
    const canonical: Call[] = [];
    let current = initial;
    let holdNextRowPage = false;
    let rowPageGate: Promise<void> | undefined;
    let releaseGate: (() => void) | undefined;
    let markStarted: (() => void) | undefined;

    const holdRowPage = (): DeferredRowPage => {
        holdNextRowPage = true;
        const started = new Promise<void>((resolve) => {
            markStarted = resolve;
        });
        rowPageGate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });

        return { started, release: () => releaseGate?.() };
    };

    const adapted = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        calls.push({ url, method });

        if (url === '/api') {
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults,
                sessions: [current],
                agents
            });
        }
        if (url === '/api/models') return json({ models: ['m1'] });

        // The per-thread cancel already exists server-side; the Stop control must be
        // the thing that dials it.
        if (url === '/api/sessions/s1/threads/thread-a/cancel' && method === 'POST') {
            current = stopped();

            return json({ cancelled: true });
        }

        if (url === '/api/sessions/s1/threads/thread-a' && method === 'DELETE') {
            current = emptyAfterDelete(current);

            return json({ deleted: true, session: current });
        }

        // Keep the legacy route answerable for strict adapters. The shell's live
        // sequence below uses the canonical socket, not this empty SSE body.
        if (url === '/api/sessions/s1/events') {
            return new Response(new ReadableStream<Uint8Array>(), {
                status: 200,
                headers: { 'Content-Type': 'text/event-stream' }
            });
        }

        if (url === '/api/sessions/s1' && method === undefined) return json({ session: current });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [current] });

        // A steer receipt names the existing row, which makes the shell perform its
        // bounded row-page re-read. The test holds that response before settlement.
        if (url === '/api/sessions/s1/tasks' && method === 'POST') {
            return json({ session: current, turn: current.turns[0] ?? turn(), steered: true }, 202);
        }

        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            canonical.push({ url, method: init?.method });

            if (holdNextRowPage && url.includes('/sessions/s1/turns?')) {
                holdNextRowPage = false;
                // Capture the PRE-SETTLEMENT response first, then hold it until the
                // test releases it after the live terminal frames have landed.
                const response = await adapted(input, init);
                markStarted?.();
                await rowPageGate;
                return response;
            }

            return adapted(input, init);
        })
    );

    const support = await import('./view-test-support');
    const stream = support.installHarnessStream({
        sessionId: 's1',
        snapshot: () => current,
        record: () => current
    });

    return {
        calls,
        canonical,
        stream,
        holdRowPage,
        get current() {
            return current;
        },
        set current(next: SessionSnapshot) {
            current = next;
        }
    };
};

const byClass = <K extends keyof HTMLElementTagNameMap>(
    selector: string,
    tag: K
): HTMLElementTagNameMap[K] => {
    const found = document.querySelector<HTMLElementTagNameMap[K]>(selector);
    if (found === null) throw new Error(`missing element ${selector}`);
    return found;
};

// R3: NO layer of any kind may appear around either press. Counting every panel — instead
// of filtering on the content class the removed confirmation used to carry — also catches
// a stray second dialog, which is what the old helper could not tell apart.
const dialogPanels = (): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>('.dialog'));

// The bar's ONE destructive control, in whichever meaning it currently has.
const actionOf = (): HTMLButtonElement =>
    byClass('.tile-transcript-action .thread-delete', 'button');

const expandOnlyTile = async (): Promise<HTMLElement> => {
    const tile = byClass('.tile', 'article');
    if (!tile.classList.contains('is-expanded')) {
        tile.querySelector<HTMLButtonElement>('.tile-select')?.click();
        await flush();
    }
    expect(tile.classList.contains('is-expanded')).toBe(true);

    return tile;
};

beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
    vi.unstubAllGlobals();
});

it('shows Stop for a running thread and cancels it with one press and no dialog', async () => {
    localStorage.setItem(SESSION_KEY, 's1');
    const fixture = await stubServer(running());

    await import('./main');
    await flush();

    const tile = await expandOnlyTile();
    expect(tile.dataset.threadId).toBe('thread-a');

    const bar = byClass('.tile-transcript-action', 'div');
    expect([...bar.children].map((node) => node.className)).toEqual([
        'thread-delete thread-stop',
        // T4/R2: the third child is the permanent Resume slot; this thread is `running`,
        // not `stopped`, so it is unpainted and the Stop/Transcript pair is still what the
        // reader sees.
        'resume-open action-resume',
        'transcript-open action-transcript'
    ]);
    expect(bar.querySelector<HTMLElement>('.resume-open')?.hidden).toBe(true);

    const button = actionOf();
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(false);
    expect(button.querySelector('.action-label')?.textContent).toBe('Stop');
    expect(button.getAttribute('aria-label')).toBe('Stop thread IN1');
    expect(button.title).toBe('Stop this thread');

    button.click();
    await flush();
    await flush();

    // The existing cancel route, exactly once, and nothing destructive: no DELETE and no
    // layer of any kind. R3 is what makes that statement complete — the DELETE this
    // surface would otherwise grow would not have asked either.
    expect(
        fixture.calls.filter((call) => call.url.endsWith('/threads/thread-a/cancel'))
    ).toEqual([{ url: '/api/sessions/s1/threads/thread-a/cancel', method: 'POST' }]);
    expect(fixture.calls.filter((call) => call.method === 'DELETE')).toEqual([]);
    expect(document.querySelectorAll('.dialog-overlay')).toHaveLength(0);
    expect(dialogPanels()).toHaveLength(0);

    // The stop does not destroy the conversation: the tile and its focus survive.
    expect(document.querySelector('.tile')).not.toBeNull();
    expect(document.querySelector('.composer-target')?.textContent).toBe('Continuing IN1 (m1)');
});

it('turns the same control back into Delete once the stopped roster lands, and the delete still works', async () => {
    localStorage.setItem(SESSION_KEY, 's1');
    const fixture = await stubServer(running());

    await import('./main');
    await flush();

    await expandOnlyTile();
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Stop');

    actionOf().click();
    await flush();
    await flush();

    // The roster the shell re-read after the cancel is what flips the control back: the
    // thread is `stopped` and its turn is terminal, so the same button is a Delete again.
    const button = actionOf();
    expect(button.classList.contains('thread-stop')).toBe(false);
    expect(button.className).toBe('thread-delete');
    expect(button.querySelector('.action-label')?.textContent).toBe('Delete');
    // T5e: the `X` character became the drawn @rightless/icons `close` figure (exact `d`
    // hardcoded; the figure morphed back from the stop square by protection state) — no
    // text node.
    expect(button.querySelector('.action-glyph')?.textContent).toBe('');
    expect(button.querySelector('svg.action-glyph')?.getAttribute('data-figure')).toBe('delete');
    expect(button.querySelector('svg.action-glyph path')?.getAttribute('d')).toBe('M6 6l12 12M18 6L6 18');
    expect(button.getAttribute('aria-label')).toBe('Delete thread IN1');
    expect(button.title).toBe(
        'Delete this thread: it leaves this session, and its transcript is kept until the session is deleted'
    );
    expect(button.disabled).toBe(false);

    // R3: the same control, ONE press, the existing DELETE route. The confirmation this
    // surface used to require (jsdom cannot prove a desktop) is gone, and with it every
    // trace of a layer.
    button.click();
    expect(dialogPanels()).toHaveLength(0);
    await flush();
    await flush();

    expect(
        fixture.calls.filter((call) => call.method === 'DELETE')
    ).toEqual([{ url: '/api/sessions/s1/threads/thread-a', method: 'DELETE' }]);
    expect(document.querySelector('.tile')).toBeNull();
    expect(document.querySelector('.dialog')).toBeNull();
    expect(document.querySelector('.composer-target')?.textContent).toBe('New thread (m1)');
});

const waitForSessionSubscription = async (fixture: Fixture): Promise<void> => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        if (fixture.stream.subscriptions.some((entry) => entry.scope === 'session')) return;
        await flush();
    }
    throw new Error('missing session subscription');
};

const completed = (): SessionSnapshot =>
    ({
        ...running(),
        status: 'idle',
        updatedAt: T + 100,
        turns: [turn({ status: 'done', updatedAt: T + 100 })],
        threads: [thread({ status: 'idle' })]
    }) as SessionSnapshot;

const preSettlement = (): SessionSnapshot =>
    ({
        ...running(),
        updatedAt: T + 100,
        turns: [turn({ status: 'queued', startedAt: undefined, updatedAt: T + 100, events: [] })]
    }) as SessionSnapshot;

const wireTurn = (snapshot: SessionSnapshot, record: SessionTurn): Record<string, unknown> =>
    wireRowOf(summaryOfTurn(snapshot, record));

const pushCompletedFrames = async (fixture: Fixture): Promise<void> => {
    const settled = completed();
    fixture.current = settled;
    fixture.stream.push({ kind: 'thread.upsert', thread: wireThread(settled, 'idle'), at: T + 100 });
    await flush();
    fixture.stream.push({
        kind: 'turn.upsert',
        turn: wireTurn(settled, settled.turns[0] as SessionTurn),
        at: T + 100
    });
    await flush();
    fixture.stream.push({ kind: 'session.updated', session: { id: 's1', status: 'idle', revision: 2 } });
    await flush();
};

const wireThread = (snapshot: SessionSnapshot, status: 'idle' | 'running' | 'stopped'): Record<string, unknown> => {
    const source = snapshot.threads.find((entry) => entry.id === 'thread-a');
    if (source === undefined) throw new Error('missing thread-a fixture');
    const messages = Array.isArray(source.messages) ? source.messages : [];

    return {
        id: source.id,
        agent: source.agent,
        origin: source.origin,
        status,
        sequence: source.sequence,
        ...(source.label === undefined ? {} : { label: source.label }),
        transcript_state: 'ok',
        message_count: messages.length,
        has_transcript: messages.length > 0
    };
};

it('flips Stop to Delete on the streamed terminal sequence without a reload', async () => {
    localStorage.setItem(SESSION_KEY, 's1');
    const fixture = await stubServer(running());

    await import('./main');
    await flush();
    await expandOnlyTile();
    await waitForSessionSubscription(fixture);
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Stop');

    // Install the explicit raw transcript authority before settlement. Its raw
    // running turn must be reconciled by the streamed terminal row, not allowed
    // to win Stop/Delete protection forever.
    byClass('.tile-transcript-action .transcript-open', 'button').click();
    await flush();
    await flush();
    expect(document.querySelector('.thread-transcript-json')).not.toBeNull();
    byClass('.dialog-close', 'button').click();
    await flush();

    // The receipt triggers the bounded row-page read. Its response is captured
    // while the server still has a queued row at the SAME updatedAt that the
    // terminal frame will carry.
    fixture.current = preSettlement();
    const deferred = fixture.holdRowPage();
    const input = byClass('.composer-input', 'textarea');
    input.value = 'steer while running';
    byClass('.composer', 'form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await flush();
    await flush();
    await deferred.started;
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Stop');

    const rowPageReads = (): Call[] =>
        fixture.canonical.filter((call) => call.method === undefined && call.url.includes('/sessions/s1/turns?'));
    const sessionReads = (): Call[] =>
        fixture.canonical.filter((call) => call.method === undefined && call.url.endsWith('/sessions/s1'));
    const rowPagesBeforeSettlement = rowPageReads().length;
    const sessionReadsBeforeSettlement = sessionReads().length;

    // R2's settlement order: idle roster, terminal turn, then idle/empty queue.
    // The turn op alone must repaint the action bar; no header or GET is needed.
    fixture.current = completed();
    fixture.stream.push({
        kind: 'thread.upsert',
        thread: wireThread(completed(), 'idle'),
        at: T + 100
    });
    await flush();
    fixture.stream.push({
        kind: 'turn.upsert',
        turn: wireTurn(completed(), completed().turns[0] as SessionTurn),
        at: T + 100
    });
    await flush();
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Delete');
    expect(document.querySelector('.tile')?.getAttribute('data-state')).toBe('done');

    fixture.stream.push({
        kind: 'session.updated',
        session: { id: 's1', status: 'idle', revision: 2 }
    });
    await flush();

    // Release the deferred pre-settlement row page. It must not regenerate Stop
    // or issue another document/row-page read.
    deferred.release();
    await flush();
    await flush();
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Delete');
    expect(actionOf().classList.contains('thread-stop')).toBe(false);
    expect(document.querySelector('.tile')?.getAttribute('data-state')).toBe('done');
    expect(rowPageReads()).toHaveLength(rowPagesBeforeSettlement);
    expect(sessionReads()).toHaveLength(sessionReadsBeforeSettlement);
});

it('drops a late terminal row-page response after the streamed settlement', async () => {
    localStorage.setItem(SESSION_KEY, 's1');
    const fixture = await stubServer(running());
    await import('./main');
    await flush();
    await expandOnlyTile();
    await waitForSessionSubscription(fixture);

    // This response is terminal too, so equal-stamp terminal absorption alone
    // cannot hide it: without the request generation guard it would replace the
    // streamed `done` row with `error`.
    fixture.current = {
        ...running(),
        updatedAt: T + 100,
        turns: [turn({ status: 'error', updatedAt: T + 100, events: [] })]
    } as SessionSnapshot;
    const deferred = fixture.holdRowPage();
    const input = byClass('.composer-input', 'textarea');
    input.value = 'late steer';
    byClass('.composer', 'form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await flush();
    await flush();
    await deferred.started;

    await pushCompletedFrames(fixture);
    expect(document.querySelector('.tile')?.getAttribute('data-state')).toBe('done');

    deferred.release();
    await flush();
    await flush();
    expect(document.querySelector('.tile')?.getAttribute('data-state')).toBe('done');
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Delete');
});

it('keeps the streamed terminal row when a late transcript view read lands', async () => {
    localStorage.setItem(SESSION_KEY, 's1');
    const fixture = await stubServer(running());
    await import('./main');
    await flush();
    await expandOnlyTile();
    await waitForSessionSubscription(fixture);

    fixture.current = preSettlement();
    // Invalidate the adapter's composed-document memo so this open captures the
    // pre-settlement queued row rather than the initial running response.
    (await import('./view-test-support')).bumpFixtureEpoch();
    const deferred = fixture.holdRowPage();
    byClass('.tile-transcript-action .transcript-open', 'button').click();
    await deferred.started;

    await pushCompletedFrames(fixture);
    deferred.release();
    await flush();
    await flush();
    await flush();

    // The transcript freshness read is a whole-document apply. Its equal-stamp
    // queued row must lose to the already streamed done row, not repaint Stop.
    expect(document.querySelector('.tile')?.getAttribute('data-state')).toBe('done');
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Delete');
});

it('recomputes the composer after a stale DELETE removes the terminal row', async () => {
    localStorage.setItem(SESSION_KEY, 's1');
    const fixture = await stubServer(running());
    await import('./main');
    await flush();
    await expandOnlyTile();
    await waitForSessionSubscription(fixture);

    const settled = completed();
    fixture.current = settled;
    fixture.stream.push({ kind: 'thread.upsert', thread: wireThread(settled, 'idle'), at: T + 100 });
    await flush();
    fixture.stream.push({
        kind: 'turn.upsert',
        turn: wireTurn(settled, settled.turns[0] as SessionTurn),
        at: T + 100
    });
    await flush();
    expect(actionOf().querySelector('.action-label')?.textContent).toBe('Delete');

    const action = byClass('.composer-action', 'button');
    expect(action.dataset.action).toBe('stop');
    actionOf().click();
    await flush();
    await flush();

    expect(document.querySelector('.tile')).toBeNull();
    // The deleted thread owned the last live row; no session header frame arrived.
    expect(action.dataset.action).toBe('none');
});
