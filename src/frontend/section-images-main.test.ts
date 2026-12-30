// Main-shell proof that a compact screenshot descriptor reaches both image surfaces
// through the real transcript loader: the timeline dialog and the block inspector.

import type { HarnessAssistantMessage, HarnessDescriptor, SessionSnapshot, SessionTurn } from '../server/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bumpFixtureEpoch, viewAwareFetch } from './view-test-support';

const SESSION_KEY = 'underload-harness-app:session';
const T = 1_700_000_000_000;
const PNG = 'iVBORw0KGgoAAAAA';
const PNG_B = 'iVBORw0KGgoAAAB';
const PNG_C = 'iVBORw0KGgoAAAC';
const ARGS = '{"path":"shot-1.png"}';

const descriptor = (): HarnessDescriptor =>
    ({
        name: 'instruct',
        title: 'Instruct',
        description: 'A general instruction-following agent.',
        requiresEndpoint: true,
        agents: ['instruct'],
        tools: ['screenshot'],
        coreTools: ['screenshot'],
        entry: 'instruct',
        ranks: { instruct: 'A' },
        builtin: true,
        editable: true
    }) as HarnessDescriptor;

const agents = [
    {
        name: 'instruct',
        title: 'Instruct',
        description: 'Answers directly with the full toolbox.',
        instruction: 'Answer the request directly.',
        guidelines: []
    }
];

const assistant = (): HarnessAssistantMessage =>
    ({
        role: 'assistant',
        content: 'the recorded answer',
        reasoning: '',
        toolCalls: [],
        model: 'm1',
        stopReason: 'stop'
    }) as HarnessAssistantMessage;

const imageAttachment = () => ({
    id: 'shot-1',
    kind: 'image',
    marker: '[Image 1]',
    name: 'shot-1.png',
    mime: 'image/png',
    size: 12,
    data: PNG
});

const recorded = (): SessionTurn =>
    ({
        id: 't1',
        index: 0,
        prompt: 'take a screenshot',
        status: 'done',
        threadId: 'thread-1',
        startedAt: T,
        updatedAt: T + 3000,
        events: [
            { type: 'start', agent: 'instruct', model: 'm1' },
            { type: 'tool_call', agent: 'instruct', call: { id: 'c1', name: 'screenshot', arguments: ARGS } },
            {
                type: 'tool_result',
                agent: 'instruct',
                name: 'screenshot',
                content: '',
                isError: false,
                callId: 'c1',
                media: [{ id: 'shot-1', kind: 'image', name: 'shot-1.png', mime: 'image/png', size: 12 }]
            },
            { type: 'text', agent: 'instruct', delta: 'the recorded answer' },
            { type: 'done', agent: 'instruct', message: assistant() }
        ],
        eventTimes: [T, T + 200, T + 1200, T + 1500, T + 2000]
    }) as SessionTurn;

const snapshot = (): SessionSnapshot =>
    ({
        id: 's1',
        harness: 'instruct',
        status: 'idle',
        model: 'm1',
        createdAt: 1,
        updatedAt: 2,
        messages: [],
        turns: [recorded()],
        threads: [
            {
                id: 'thread-1',
                agent: 'instruct',
                origin: 'host',
                status: 'idle',
                sequence: 1,
                invocationId: 'run-1',
                messages: [
                    {
                        role: 'tool',
                        toolCallId: 'c1',
                        name: 'screenshot',
                        content: '',
                        attachments: [imageAttachment()]
                    }
                ]
            }
        ],
        harnessDefinition: descriptor()
    }) as unknown as SessionSnapshot;

const withImageForPublication = (data: string, updatedAt: number): SessionSnapshot =>
    ({
        ...snapshot(),
        updatedAt,
        threads: (snapshot().threads ?? []).map((row) => ({
            ...row,
            messages: [
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ]
        }))
    }) as unknown as SessionSnapshot;

const json = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 40));
};

const stubShell = (): { url: string; method: string | undefined }[] => {
    const session = snapshot();
    const calls: { url: string; method: string | undefined }[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const method = init?.method;
            calls.push({ url, method });

            if (url === '/api')
                return json({
                    rootPath: '/api',
                    presets: [descriptor()],
                    tools: [],
                    defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                    sessions: [session],
                    agents
                });
            if (url === '/api/models') return json({ models: ['m1'] });
            if (url === '/api/sessions/s1' && method === undefined) return json({ session });
            if (url === '/api/sessions' && method === undefined) return json({ sessions: [session] });

            throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
        }, { root: '/api' }))
    );

    return calls;
};

beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
    for (const button of document.querySelectorAll<HTMLButtonElement>('.dialog-close')) button.click();
    vi.unstubAllGlobals();
});

it('shows the transcript image in the latest-image dialog and the empty RESULT inspector', async () => {
    stubShell();
    localStorage.setItem(SESSION_KEY, 's1');

    await import('./main');
    await flush();
    await flush();

    const tile = document.querySelector<HTMLElement>('.tile') as HTMLElement;
    const imageButton = tile.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    expect(imageButton).not.toBeNull();
    expect(imageButton.getAttribute('aria-haspopup')).toBe('dialog');

    imageButton.click();
    await flush();
    await flush();

    expect(document.querySelectorAll('.dialog')).toHaveLength(1);
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG}`);
    // The view-aware adapter composes the transcript routes from this raw session;
    // the image assertion above is the shell-level proof of that wiring.

    // Close the latest-image modal, then use the same transcript bytes in the
    // block-detail RESULT pane. The block payload itself still has result: ''.
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    const segment = tile.querySelector<HTMLElement>('.context-bar-segment[data-block-id="0-tool-1"]') as HTMLElement;
    segment.click();
    await flush();
    await flush();

    const result = document.querySelector<HTMLElement>('.block-detail-pane[data-pane="result"]') as HTMLElement;
    expect(result.querySelector<HTMLImageElement>('img')?.src).toBe(`data:image/png;base64,${PNG}`);
    expect(result.textContent).toContain('empty text result · image attached');
    expect(result.textContent).not.toContain(PNG);
});

it('drops a first-session transcript response after A→B→A reuses the thread id', async () => {
    const withTranscriptData = (id: string, data?: string): SessionSnapshot => {
        const base = snapshot();
        return {
            ...base,
            id,
            threads: (base.threads ?? []).map((row) => ({
                ...row,
                messages:
                    data === undefined
                        ? []
                        : [
                              {
                                  role: 'tool',
                                  toolCallId: 'c1',
                                  name: 'screenshot',
                                  content: '',
                                  attachments: [{ ...imageAttachment(), data }]
                              }
                          ]
            }))
        } as unknown as SessionSnapshot;
    };
    const sessionA = withTranscriptData('s1');
    const sessionB = withTranscriptData('s2', PNG_B);
    const sessions = [sessionA, sessionB];
    const pendingA: ((response: Response) => void)[] = [];
    let holdA = false;

    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions,
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: sessionA });
        if (url === '/api/sessions/s2' && method === undefined) return json({ session: sessionB });
        if (url === '/api/sessions' && method === undefined) return json({ sessions });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const document = url.match(/^\/v1\/harness\/sessions\/([^/]+)\/threads\/thread-1\/transcript\/document$/);
            if (holdA && document?.[1] === 's1')
                return new Promise<Response>((resolve) => {
                    pendingA.push(resolve);
                });
            return canonicalFetch(input, init);
        })
    );

    const selectSession = async (id: string): Promise<void> => {
        if (document.querySelector('.session-pills-bar-dialog') === null)
            (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
        (document.querySelector(`.session-pills-bar-dialog .session-pill-select[data-session-id="${id}"]`) as HTMLButtonElement).click();
        await flush();
        await flush();
    };
    const documentResponse = (data: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ])
        });

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    await selectSession('s1');

    const firstButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    expect(firstButton).not.toBeNull();
    holdA = true;
    firstButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(pendingA).toHaveLength(1);

    await selectSession('s2');
    await selectSession('s1');

    const secondButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    expect(secondButton).not.toBeNull();
    secondButton.click();
    await flush();
    await flush();
    for (let attempt = 0; attempt < 10 && pendingA.length < 2; attempt += 1) await flush();
    expect(pendingA).toHaveLength(2);

    // The new A queue wins first; the old A response arrives afterwards and must not
    // replace its bytes merely because the session id is A again.
    pendingA[1]?.(documentResponse(PNG_C));
    await flush();
    await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);

    pendingA[0]?.(documentResponse(PNG));
    await flush();
    await flush();
    expect(document.querySelectorAll('.dialog')).toHaveLength(1);
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
});

it('keeps a fresh empty transcript authoritative over retained image bytes', async () => {
    const before = snapshot();
    const empty = {
        ...before,
        updatedAt: 99,
        threads: (before.threads ?? []).map((row) => ({ ...row, messages: [] }))
    } as unknown as SessionSnapshot;
    let host = before;

    const fetchMock = vi.fn(viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' }));
    vi.stubGlobal('fetch', fetchMock);

    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    await openTranscript();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain('shot-1');
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    host = empty;
    bumpFixtureEpoch();
    await openTranscript();
    const freshJson = document.querySelector('.thread-transcript-json')?.textContent;
    const freshDocument = JSON.parse(freshJson ?? 'null') as { thread: { messages: unknown } };
    expect(freshDocument.thread.messages).toEqual([]);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    const documentReads = (): number =>
        fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/transcript/document')).length;
    const readsBeforeImage = documentReads();
    imageButton.click();
    await flush();
    await flush();
    expect(documentReads()).toBe(readsBeforeImage + 1);
    expect(document.querySelector('.dialog .preview-image img')).toBeNull();
    expect(document.querySelector('.dialog .preview-note')?.textContent).toContain('unavailable');
});

it('keeps the fresh raw image when an older loader response completes last', async () => {
    let host = snapshot();
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    const pendingDocuments: ((response: Response) => void)[] = [];
    let holdDocuments = false;
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const document = url.match(/^\/v1\/harness\/sessions\/([^/]+)\/threads\/thread-1\/transcript\/document$/);
            if (holdDocuments && document?.[1] === 's1')
                return new Promise<Response>((resolve) => {
                    pendingDocuments.push(resolve);
                });
            return canonicalFetch(input, init);
        })
    );

    const documentResponse = (data: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ])
        });
    const selectSession = async (id: string): Promise<void> => {
        if (document.querySelector('.session-pills-bar-dialog') === null)
            (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
        (document.querySelector(`.session-pills-bar-dialog .session-pill-select[data-session-id="${id}"]`) as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    };
    const waitForDocuments = async (count: number): Promise<void> => {
        for (let attempt = 0; attempt < 20 && pendingDocuments.length < count; attempt += 1) await flush();
        expect(pendingDocuments).toHaveLength(count);
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    await selectSession('s1');

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    expect(imageButton).not.toBeNull();
    holdDocuments = true;
    imageButton.click();
    await waitForDocuments(1);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    // The explicit raw refresh is the newer request. Its document carries a new
    // image while the loader's first document remains unresolved.
    host = {
        ...snapshot(),
        updatedAt: 99,
        threads: (snapshot().threads ?? []).map((row) => ({
            ...row,
            messages: [
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data: PNG_C }]
                }
            ]
        }))
    } as unknown as SessionSnapshot;
    bumpFixtureEpoch();
    (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
    await waitForDocuments(2);

    pendingDocuments[1]?.(documentResponse(PNG_C));
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG_C);

    // Complete the older loader read last. It must not replace either the raw
    // snapshot or the board's fresh image cache.
    pendingDocuments[0]?.(documentResponse(PNG));
    await waitForDocuments(3);
    const rawAfterStaleLoader = document.querySelector('.thread-transcript-json')?.textContent;
    expect(rawAfterStaleLoader).toContain(PNG_C);
    expect(rawAfterStaleLoader).not.toContain(PNG);

    // Check the board cache before the forced rerun can repair it: the stale
    // loader completion must already have been rejected, not merely overwritten.
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    pendingDocuments[2]?.(documentResponse(PNG_C));
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
});

it('reconciles a fresh raw empty transcript before the older loader response', async () => {
    let host = snapshot();
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    const pendingDocuments: ((response: Response) => void)[] = [];
    let holdDocuments = false;
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const document = url.match(/^\/v1\/harness\/sessions\/([^/]+)\/threads\/thread-1\/transcript\/document$/);
            if (holdDocuments && document?.[1] === 's1')
                return new Promise<Response>((resolve) => {
                    pendingDocuments.push(resolve);
                });
            return canonicalFetch(input, init);
        })
    );
    const documentResponse = (data?: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify(
                data === undefined
                    ? []
                    : [
                          {
                              role: 'tool',
                              toolCallId: 'c1',
                              name: 'screenshot',
                              content: '',
                              attachments: [{ ...imageAttachment(), data }]
                          }
                      ]
            )
        });
    const selectSession = async (id: string): Promise<void> => {
        if (document.querySelector('.session-pills-bar-dialog') === null)
            (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
        (document.querySelector(`.session-pills-bar-dialog .session-pill-select[data-session-id="${id}"]`) as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    };
    const waitForDocuments = async (count: number): Promise<void> => {
        for (let attempt = 0; attempt < 20 && pendingDocuments.length < count; attempt += 1) await flush();
        expect(pendingDocuments).toHaveLength(count);
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    await selectSession('s1');

    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    };

    // Establish the retained raw image through a real export read first. The next
    // refresh must preserve those bytes when its compact row omits `messages`.
    await openTranscript();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    holdDocuments = true;
    host = {
        ...snapshot(),
        updatedAt: 99,
        threads: (snapshot().threads ?? []).map((row) => ({ ...row, messages: [] }))
    } as unknown as SessionSnapshot;
    bumpFixtureEpoch();
    await openTranscript();
    await waitForDocuments(2);
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);

    // The raw response wins the reconciliation while the first loader document is
    // still pending. Assert the exact empty value BEFORE releasing that loader.
    pendingDocuments[1]?.(documentResponse());
    for (let attempt = 0; attempt < 20; attempt += 1) {
        if (document.querySelector('.thread-transcript-json')?.textContent.includes('"updatedAt": 99') === true) break;
        await flush();
    }
    const freshJson = document.querySelector('.thread-transcript-json')?.textContent;
    expect(freshJson).toContain('"updatedAt": 99');
    const freshDocument = JSON.parse(freshJson ?? 'null') as { thread: { messages: unknown } };
    expect(freshDocument.thread.messages).toEqual([]);

    // The older loader response arrives last with an image. It is stale and cannot
    // resurrect that image in either the raw authority or the board cache.
    pendingDocuments[0]?.(documentResponse(PNG));
    for (let attempt = 0; attempt < 10; attempt += 1) {
        for (let index = 2; index < pendingDocuments.length; index += 1) {
            pendingDocuments[index]?.(documentResponse());
        }
        await flush();
    }
    holdDocuments = false;

    (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    const currentButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    currentButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector('.dialog .preview-image img')).toBeNull();
    expect(document.querySelector('.dialog .preview-note')?.textContent).toContain('unavailable');
});

it('publishes independent thread transcripts without invalidating each other', async () => {
    const base = snapshot();
    const secondTurn = JSON.parse(JSON.stringify(recorded()).replace(/c1/g, 'c2').replace(/shot-1/g, 'shot-2')) as SessionTurn;
    secondTurn.id = 't2';
    secondTurn.index = 1;
    secondTurn.threadId = 'thread-2';
    const firstThread = (base.threads ?? [])[0];
    const secondThread = {
        ...firstThread,
        id: 'thread-2',
        sequence: 2,
        invocationId: 'run-2',
        messages: [
            {
                role: 'tool',
                toolCallId: 'c2',
                name: 'screenshot',
                content: '',
                attachments: [{ ...imageAttachment(), id: 'shot-2', name: 'shot-2.png', data: PNG_B }]
            }
        ]
    };
    const host = {
        ...base,
        turns: [...(base.turns ?? []), secondTurn],
        threads: [...(base.threads ?? []), secondThread]
    } as unknown as SessionSnapshot;

    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    const pending = new Map<string, ((response: Response) => void)[]>();
    let holdDocuments = false;
    let failRaw = false;
    let rawFailures = 0;
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (failRaw && url === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                rawFailures += 1;
                return json({ error: { message: 'raw composition failed' } }, 500);
            }
            const document = url.match(/^\/v1\/harness\/sessions\/s1\/threads\/(thread-[12])\/transcript\/document$/);
            const threadId = document?.[1];
            if (holdDocuments && threadId !== undefined) {
                return new Promise<Response>((resolve) => {
                    const waiting = pending.get(threadId) ?? [];
                    waiting.push(resolve);
                    pending.set(threadId, waiting);
                });
            }
            return canonicalFetch(input, init);
        })
    );
    const documentResponse = (threadId: 'thread-1' | 'thread-2', data: string): Response =>
        json({
            session_id: 's1',
            thread_id: threadId,
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: threadId === 'thread-1' ? 'c1' : 'c2',
                    name: 'screenshot',
                    content: '',
                    attachments: [
                        {
                            ...imageAttachment(),
                            id: threadId === 'thread-1' ? 'shot-1' : 'shot-2',
                            name: threadId === 'thread-1' ? 'shot-1.png' : 'shot-2.png',
                            data
                        }
                    ]
                }
            ])
        });
    const selectSession = async (id: string): Promise<void> => {
        if (document.querySelector('.session-pills-bar-dialog') === null)
            (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
        (document.querySelector(`.session-pills-bar-dialog .session-pill-select[data-session-id="${id}"]`) as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    };
    const buttonFor = (threadId: string): HTMLButtonElement => {
        const button = document.querySelector<HTMLButtonElement>(`.tile[data-thread-id="${threadId}"] .context-bar-image-button`);
        if (button === null) throw new Error(`missing image button for ${threadId}`);
        return button;
    };
    const waitFor = async (threadId: string, count: number): Promise<void> => {
        for (let attempt = 0; attempt < 20 && (pending.get(threadId)?.length ?? 0) < count; attempt += 1) await flush();
        expect(pending.get(threadId)).toHaveLength(count);
    };
    const transcriptTextFor = (threadId: string): string | undefined => {
        const open = document.querySelector<HTMLButtonElement>(
            `.tile[data-thread-id="${threadId}"] .tile-transcript-action .transcript-open`
        );
        if (open === null) throw new Error(`missing transcript action for ${threadId}`);
        open.click();
        const text = document.querySelector('.thread-transcript-json')?.textContent;
        (document.querySelector('.dialog-close') as HTMLButtonElement).click();
        return text;
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    await selectSession('s1');
    expect(document.querySelectorAll('.context-bar-image-button')).toHaveLength(2);

    holdDocuments = true;
    buttonFor('thread-1').click();
    await waitFor('thread-1', 1);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    buttonFor('thread-2').click();
    await waitFor('thread-2', 1);

    // Fail a raw composition after both loader reads have begun. Neither the
    // failed composition nor its unrelated thread claim may suppress publication.
    failRaw = true;
    (document.querySelector('.tile[data-thread-id="thread-1"] .tile-transcript-action .transcript-open') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(rawFailures).toBe(1);
    failRaw = false;
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    // Resolve in the opposite order. Each thread owns a token; neither completion
    // may invalidate the other thread's publication.
    pending.get('thread-2')?.[0]?.(documentResponse('thread-2', PNG));
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    pending.get('thread-1')?.[0]?.(documentResponse('thread-1', PNG_C));
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    for (let index = 1; index < (pending.get('thread-1')?.length ?? 0); index += 1) {
        pending.get('thread-1')?.[index]?.(documentResponse('thread-1', PNG_C));
    }
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    // Read the installed authority synchronously, before another network read can
    // mask a rejected publication with a fresh fixture response.
    expect(transcriptTextFor('thread-1')).toContain(PNG_C);
    expect(transcriptTextFor('thread-2')).toContain(PNG);
    expect(transcriptTextFor('thread-2')).not.toContain(PNG_B);

    buttonFor('thread-1').click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    buttonFor('thread-2').click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG}`);
});

it('merges raw and compact rows by property presence', async () => {
    stubShell();
    localStorage.setItem(SESSION_KEY, 's1');
    const { reconcileRawSnapshot } = await import('./main');
    for (let attempt = 0; attempt < 3; attempt += 1) await flush();

    const retained = snapshot();
    const retainedMessages = retained.threads?.[0]?.messages;
    const rawRow = {
        ...(retained.threads?.[0] ?? {}),
        id: 'thread-1',
        status: 'idle',
        label: 'raw-label',
        messages: []
    };
    const compactRow = { ...rawRow, status: 'running', label: 'compact-label' } as Record<string, unknown>;
    delete compactRow.messages;
    const incoming = [rawRow, compactRow] as unknown as Parameters<typeof reconcileRawSnapshot>[1];
    const fresh = {
        ...retained,
        threads: [rawRow],
        threadViews: [compactRow]
    } as unknown as SessionSnapshot;

    const merged = reconcileRawSnapshot(fresh, incoming, undefined, retained);
    expect(merged.threads?.[0]).toMatchObject({
        id: 'thread-1',
        status: 'running',
        label: 'compact-label',
        messages: []
    });
    expect((merged as SessionSnapshot & { threadViews?: { messages?: unknown }[] }).threadViews?.[0]?.messages).toEqual([]);

    // Legacy absent/undefined compact messages still inherit the retained raw
    // bytes; only an explicit raw [] clears them.
    const legacyRaw = { ...rawRow, messages: undefined };
    const legacyIncoming = [legacyRaw, compactRow] as unknown as Parameters<typeof reconcileRawSnapshot>[1];
    const legacy = reconcileRawSnapshot(
        { ...fresh, threads: [legacyRaw] } as unknown as SessionSnapshot,
        legacyIncoming,
        undefined,
        retained
    );
    expect(legacy.threads?.[0]?.messages).toEqual(retainedMessages);

    // A failed document read is not a new invalid verdict either: reconciliation
    // retains the previous exact invalid record until a genuine document arrives.
    const { transcriptReadFailureMarker } = await import('./view-api');
    const invalidRecord = {
        id: 'thread-1',
        agent: 'instruct',
        error: 'stored value is not a transcript',
        messages: { broken: true }
    };
    const failedRow = { ...rawRow, messages: undefined, [transcriptReadFailureMarker]: true };
    const invalidRetained = { ...retained, invalidThreads: [invalidRecord] } as unknown as SessionSnapshot;
    const withFailure = reconcileRawSnapshot(
        { ...invalidRetained, threads: [failedRow], invalidThreads: [] } as unknown as SessionSnapshot,
        [failedRow] as unknown as Parameters<typeof reconcileRawSnapshot>[1],
        undefined,
        invalidRetained
    );
    expect(withFailure.invalidThreads).toEqual([invalidRecord]);
});

it('recovers from unreadable to readable through loader and raw publication', async () => {
    const readable = snapshot();
    const stored = { edited: 'by hand', broken: [1, 2] };
    const invalid = {
        ...readable,
        threads: (readable.threads ?? []).map((row) => ({
            ...row,
            messages: [{ role: 'system', content: '[transcript unreadable]' }]
        })),
        invalidThreads: [
            { id: 'thread-1', agent: 'instruct', error: 'stored value is not a transcript', messages: stored }
        ]
    } as unknown as SessionSnapshot;
    let host = invalid;
    let failRaw = false;

    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            if (failRaw && String(input) === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                return json({ error: { message: 'raw composition failed' } }, 500);
            }
            return canonicalFetch(input, init);
        })
    );
    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    expect(document.querySelector('[data-thread-id="thread-1"][data-invalid="true"]')).not.toBeNull();
    await openTranscript();
    expect(document.querySelector<HTMLTextAreaElement>('.thread-transcript-editor')?.value).toBe(JSON.stringify(stored, null, 2));
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    // The raw composition fails, but the valid loader payload must recover both
    // the main invalid map and the board's roster invalid map.
    host = { ...readable, updatedAt: 99 } as SessionSnapshot;
    bumpFixtureEpoch();
    failRaw = true;
    await openTranscript();
    expect(document.querySelector('[data-thread-id="thread-1"][data-invalid="true"]')).toBeNull();
    expect(document.querySelector('.thread-transcript-editor')).toBeNull();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG}`);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    // A later compact/raw repaint must not reintroduce the old invalid verdict
    // from the derived fallback.
    failRaw = false;
    await openTranscript();
    expect(document.querySelector('[data-thread-id="thread-1"][data-invalid="true"]')).toBeNull();
    expect(document.querySelector('.thread-transcript-editor')).toBeNull();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
});

it('publishes a valid loader after raw composition fails after token assignment', async () => {
    let failRaw = false;
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [snapshot()],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: snapshot() });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [snapshot()] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });
    const pendingDocuments: ((response: Response) => void)[] = [];
    let holdDocuments = false;
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (failRaw && url === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                return json({ error: { message: 'raw composition failed' } }, 500);
            }
            const document = url.match(/^\/v1\/harness\/sessions\/s1\/threads\/thread-1\/transcript\/document$/);
            if (holdDocuments && document !== null)
                return new Promise<Response>((resolve) => {
                    pendingDocuments.push(resolve);
                });
            return canonicalFetch(input, init);
        })
    );
    const documentResponse = (data: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ])
        });
    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // Establish the raw authority through a successful export first.
    await openTranscript();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    holdDocuments = true;
    failRaw = true;
    await openTranscript();
    expect(pendingDocuments).toHaveLength(1);

    // The raw composition has already failed, but the loader's valid response must
    // still publish into both the board and the retained raw authority.
    pendingDocuments[0]?.(documentResponse(PNG_C));
    for (let attempt = 0; attempt < 10; attempt += 1) {
        for (let index = 1; index < pendingDocuments.length; index += 1) {
            pendingDocuments[index]?.(documentResponse(PNG_C));
        }
        await flush();
    }
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG_C);
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    holdDocuments = false;
    failRaw = false;

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
});

it('keeps the newer raw payload when a newer loader fails and an older raw completes last', async () => {
    let host = snapshot();
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    type RawRequest = {
        input: RequestInfo | URL;
        init?: RequestInit;
        resolve: (response: Response) => void;
        reject: (reason: Error) => void;
    };
    type DocumentRequest = {
        kind: 'loader' | 'raw';
        resolve: (response: Response) => void;
    };
    const rawRequests: RawRequest[] = [];
    const documents: DocumentRequest[] = [];
    let holdRaw = false;
    let holdDocuments = false;
    let rawDocumentPhase = false;

    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (holdRaw && url === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                return new Promise<Response>((resolve, reject) => {
                    rawRequests.push({ input, init, resolve, reject });
                });
            }
            const document = url.match(/^\/v1\/harness\/sessions\/s1\/threads\/thread-1\/transcript\/document$/);
            if (holdDocuments && document !== null) {
                return new Promise<Response>((resolve) => {
                    documents.push({ kind: rawDocumentPhase ? 'raw' : 'loader', resolve });
                });
            }
            return canonicalFetch(input, init);
        })
    );

    const withImage = (data: string, updatedAt: number): SessionSnapshot =>
        ({
            ...snapshot(),
            updatedAt,
            threads: (snapshot().threads ?? []).map((row) => ({
                ...row,
                messages: [
                    {
                        role: 'tool',
                        toolCallId: 'c1',
                        name: 'screenshot',
                        content: '',
                        attachments: [{ ...imageAttachment(), data }]
                    }
                ]
            }))
        }) as unknown as SessionSnapshot;
    const documentResponse = (data: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ])
        });
    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 6; attempt += 1) await flush();
    };
    const closeDialog = (): void => {
        (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    };
    const releaseRaw = async (index: number): Promise<void> => {
        const request = rawRequests[index];
        if (request === undefined) throw new Error(`missing raw request ${index}`);
        const response = await canonicalFetch(request.input, request.init);
        request.resolve(response ?? json({ error: { message: 'missing raw response' } }, 500));
    };
    const waitFor = async (condition: () => boolean): Promise<void> => {
        for (let attempt = 0; attempt < 25 && !condition(); attempt += 1) await flush();
        expect(condition()).toBe(true);
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // Establish a readable raw authority through a successful export first.
    await openTranscript();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
    closeDialog();

    // A is the older raw composition. Its list read is held after its token was
    // allocated; its loader read is allowed to finish while A remains pending.
    holdRaw = true;
    holdDocuments = true;
    await openTranscript();
    await waitFor(() => rawRequests.length === 1 && documents.length === 1);
    closeDialog();
    documents[0]?.resolve(documentResponse(PNG_B));
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // B is newer than A. Hold its list read, then release it with the new image;
    // its own raw document read is held separately from the loader document read.
    host = withImage(PNG_C, 99);
    bumpFixtureEpoch();
    await openTranscript();
    await waitFor(() => rawRequests.length === 2 && documents.length === 2);
    rawDocumentPhase = true;
    await releaseRaw(1);
    await waitFor(() => documents.length === 3 && documents[2]?.kind === 'raw');
    documents[2]?.resolve(documentResponse(PNG_C));
    for (let attempt = 0; attempt < 10; attempt += 1) await flush();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG_C);

    // Finish B's older loader read. It must not replace the raw watermark.
    documents[1]?.resolve(documentResponse(PNG_B));
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    closeDialog();

    // C begins after B's raw token. Its raw composition is cancelled, and its
    // loader document fails too; neither outcome may erase B's watermark.
    rawDocumentPhase = false;
    await openTranscript();
    await waitFor(() => rawRequests.length === 3 && documents.length === 4);
    rawRequests[2]?.reject(new Error('cancelled raw composition'));
    for (let attempt = 0; attempt < 3; attempt += 1) await flush();
    documents[3]?.resolve(json({ error: { message: 'newer loader failed' } }, 500));
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // A finally completes with an older image but a newer session watermark, so
    // it reaches the request-token guard rather than returning at the watermark.
    host = withImage(PNG_B, 100);
    bumpFixtureEpoch();
    rawDocumentPhase = true;
    await releaseRaw(0);
    await waitFor(() => documents.length === 5 && documents[4]?.kind === 'raw');
    documents[4]?.resolve(documentResponse(PNG_B));
    for (let attempt = 0; attempt < 12; attempt += 1) await flush();

    const recovered = document.querySelector('.thread-transcript-json')?.textContent;
    expect(recovered).toContain(PNG_C);
    expect(recovered).not.toContain(PNG_B);
    closeDialog();

    // The board cache must still name B's bytes, not C's failed empty response.
    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
    closeDialog();
    holdRaw = false;
    holdDocuments = false;
}, 15000);

it('does not let a stale raw watermark suppress a valid loader', async () => {
    let host = withImageForPublication(PNG, 100);
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    type RawRequest = {
        input: RequestInfo | URL;
        init?: RequestInit;
        resolve: (response: Response) => void;
        reject: (reason: Error) => void;
    };
    type DocumentRequest = {
        kind: 'loader' | 'raw';
        resolve: (response: Response) => void;
    };
    const rawRequests: RawRequest[] = [];
    const documents: DocumentRequest[] = [];
    let holdRaw = false;
    let holdDocuments = false;
    let rawDocumentPhase = false;

    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (holdRaw && url === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                return new Promise<Response>((resolve, reject) => {
                    rawRequests.push({ input, init, resolve, reject });
                });
            }
            const document = url.match(/^\/v1\/harness\/sessions\/s1\/threads\/thread-1\/transcript\/document$/);
            if (holdDocuments && document !== null) {
                return new Promise<Response>((resolve) => {
                    documents.push({ kind: rawDocumentPhase ? 'raw' : 'loader', resolve });
                });
            }
            return canonicalFetch(input, init);
        })
    );

    const documentResponse = (data: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ])
        });
    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 6; attempt += 1) await flush();
    };
    const closeDialog = (): void => {
        (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    };
    const releaseRaw = async (index: number): Promise<void> => {
        const request = rawRequests[index];
        if (request === undefined) throw new Error(`missing raw request ${index}`);
        const response = await canonicalFetch(request.input, request.init);
        request.resolve(response ?? json({ error: { message: 'missing raw response' } }, 500));
    };
    const waitFor = async (condition: () => boolean): Promise<void> => {
        for (let attempt = 0; attempt < 25 && !condition(); attempt += 1) await flush();
        expect(condition()).toBe(true);
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // The first export establishes snapshotMark.at = 100 and a readable image.
    await openTranscript();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
    closeDialog();

    // A's raw token is allocated while its loader document is pending. The loader
    // publishes PNG_C first; raw A has not published anything yet. The stale host
    // is installed before every part of A starts, including its session header.
    host = withImageForPublication(PNG_B, 50);
    bumpFixtureEpoch();
    holdRaw = true;
    holdDocuments = true;
    await openTranscript();
    await waitFor(() => rawRequests.length === 1 && documents.length === 1);
    documents[0]?.resolve(documentResponse(PNG_C));
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG_C);

    // Release A with updatedAt below the established watermark. If the watermark
    // return is bypassed, its newer request token would incorrectly restore PNG_B.
    rawDocumentPhase = true;
    await releaseRaw(0);
    await waitFor(() => documents.length === 2 && documents[1]?.kind === 'raw');
    documents[1]?.resolve(documentResponse(PNG_B));
    for (let attempt = 0; attempt < 10; attempt += 1) await flush();

    const current = document.querySelector('.thread-transcript-json')?.textContent;
    expect(current).toContain(PNG_C);
    expect(current).not.toContain(PNG_B);
    closeDialog();

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
    closeDialog();
    holdRaw = false;
    holdDocuments = false;
}, 15000);

it('retains the published image when only the raw document read fails', async () => {
    let host = snapshot();
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    type RawRequest = {
        input: RequestInfo | URL;
        init?: RequestInit;
        resolve: (response: Response) => void;
    };
    type DocumentRequest = {
        kind: 'loader' | 'raw';
        resolve: (response: Response) => void;
    };
    const rawRequests: RawRequest[] = [];
    const documents: DocumentRequest[] = [];
    let holdRaw = false;
    let holdDocuments = false;
    let rawDocumentPhase = false;

    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (holdRaw && url === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                return new Promise<Response>((resolve) => {
                    rawRequests.push({ input, init, resolve });
                });
            }
            const document = url.match(/^\/v1\/harness\/sessions\/s1\/threads\/thread-1\/transcript\/document$/);
            if (holdDocuments && document !== null) {
                return new Promise<Response>((resolve) => {
                    documents.push({ kind: rawDocumentPhase ? 'raw' : 'loader', resolve });
                });
            }
            return canonicalFetch(input, init);
        })
    );

    const documentResponse = (data: string): Response =>
        json({
            session_id: 's1',
            thread_id: 'thread-1',
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: 'c1',
                    name: 'screenshot',
                    content: '',
                    attachments: [{ ...imageAttachment(), data }]
                }
            ])
        });
    const openTranscript = async (): Promise<void> => {
        (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 6; attempt += 1) await flush();
    };
    const closeDialog = (): void => {
        (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    };
    const releaseRaw = async (): Promise<void> => {
        const request = rawRequests[0];
        if (request === undefined) throw new Error('missing raw request');
        const response = await canonicalFetch(request.input, request.init);
        request.resolve(response ?? json({ error: { message: 'missing raw response' } }, 500));
    };
    const waitFor = async (condition: () => boolean): Promise<void> => {
        for (let attempt = 0; attempt < 25 && !condition(); attempt += 1) await flush();
        expect(condition()).toBe(true);
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // Establish a readable raw authority and image before the failing composition.
    await openTranscript();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG);
    closeDialog();

    host = withImageForPublication(PNG_C, 99);
    bumpFixtureEpoch();
    holdRaw = true;
    holdDocuments = true;
    await openTranscript();
    await waitFor(() => rawRequests.length === 1 && documents.length === 1);

    // The loader publishes the newer image while the raw composition is still
    // pending. Its token is older than the raw token, so the raw result is the
    // authority that must not erase it when the document transport fails.
    documents[0]?.resolve(documentResponse(PNG_C));
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    expect(document.querySelector('.thread-transcript-json')?.textContent).toContain(PNG_C);

    rawDocumentPhase = true;
    await releaseRaw();
    await waitFor(() => documents.length === 2 && documents[1]?.kind === 'raw');
    documents[1]?.resolve(json({ error: { message: 'document transport failed' } }, 500));
    for (let attempt = 0; attempt < 12; attempt += 1) await flush();

    const rawText = document.querySelector('.thread-transcript-json')?.textContent;
    expect(rawText).toContain(PNG_C);
    const rawDocument = JSON.parse(rawText ?? 'null') as {
        thread: { messages: { attachments: { data: string }[] }[] };
    };
    expect(rawDocument.thread.messages[0]?.attachments[0]?.data).toBe(PNG_C);
    closeDialog();

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    imageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
    closeDialog();

    // A genuine HTTP-success empty document is different from the failed read:
    // it must clear the retained image and remain authoritative on this repaint.
    host = {
        ...withImageForPublication(PNG_C, 100),
        threads: (withImageForPublication(PNG_C, 100).threads ?? []).map((row) => ({ ...row, messages: [] }))
    } as unknown as SessionSnapshot;
    bumpFixtureEpoch();
    holdRaw = false;
    holdDocuments = false;
    await openTranscript();
    const emptyText = document.querySelector('.thread-transcript-json')?.textContent;
    const emptyDocument = JSON.parse(emptyText ?? 'null') as { thread: { messages: unknown } };
    expect(emptyDocument.thread.messages).toEqual([]);
    closeDialog();
    const emptyImageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    emptyImageButton.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector('.dialog .preview-image img')).toBeNull();
    expect(document.querySelector('.dialog .preview-note')?.textContent).toContain('unavailable');
    closeDialog();

    // A confirmed unreadable document still installs its exact stored value and
    // invalid marker; transport failure must not be conflated with this state.
    const broken = { edited: 'by hand', broken: [1, 2] };
    host = {
        ...withImageForPublication(PNG_C, 101),
        threads: (withImageForPublication(PNG_C, 101).threads ?? []).map((row) => ({
            ...row,
            messages: [{ role: 'system', content: '[transcript unreadable]' }]
        })),
        invalidThreads: [
            { id: 'thread-1', agent: 'instruct', error: 'stored value is not a transcript', messages: broken }
        ]
    } as unknown as SessionSnapshot;
    bumpFixtureEpoch();
    await openTranscript();
    expect(document.querySelector<HTMLTextAreaElement>('.thread-transcript-editor')?.value).toBe(
        JSON.stringify(broken, null, 2)
    );
    expect(document.querySelector('[data-thread-id="thread-1"][data-invalid="true"]')).not.toBeNull();
    closeDialog();
}, 30000);

it('shows an honest unavailable state when the first raw document read fails', async () => {
    const initial = snapshot();
    initial.threads = (initial.threads ?? []).map((row) => ({ ...row, messages: [] })) as unknown as SessionSnapshot['threads'];
    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [initial],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: initial });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [initial] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input) === '/v1/harness/sessions/s1/threads/thread-1/transcript/document') {
                return json({ error: { message: 'initial document unavailable' } }, 500);
            }
            return canonicalFetch(input, init);
        })
    );

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    (document.querySelector('.tile-transcript-action .transcript-open') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 10; attempt += 1) await flush();

    expect(document.querySelector('[data-thread-id="thread-1"][data-invalid="true"]')).toBeNull();
    expect(document.querySelector('.thread-transcript-editor')).toBeNull();
    const rawText = document.querySelector('.thread-transcript-json')?.textContent;
    const rawDocument = JSON.parse(rawText ?? 'null') as { thread: { messages?: unknown } };
    expect(rawDocument.thread.messages).toBeUndefined();
    (document.querySelector('.dialog-close') as HTMLButtonElement).click();

    const imageButton = document.querySelector<HTMLButtonElement>('.context-bar-image-button') as HTMLButtonElement;
    imageButton.click();
    for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    expect(document.querySelector('.dialog .preview-image img')).toBeNull();
    expect(document.querySelector('.dialog .preview-note')?.textContent).toContain('unavailable');
}, 20000);

it('keeps mixed raw document success and failure independent per thread', async () => {
    const base = snapshot();
    const secondTurn = JSON.parse(JSON.stringify(recorded()).replace(/c1/g, 'c2').replace(/shot-1/g, 'shot-2')) as SessionTurn;
    secondTurn.id = 't2';
    secondTurn.index = 1;
    secondTurn.threadId = 'thread-2';
    const firstThread = (base.threads ?? [])[0];
    const secondThread = {
        ...firstThread,
        id: 'thread-2',
        sequence: 2,
        invocationId: 'run-2',
        messages: [
            {
                role: 'tool',
                toolCallId: 'c2',
                name: 'screenshot',
                content: '',
                attachments: [{ ...imageAttachment(), id: 'shot-2', name: 'shot-2.png', data: PNG_B }]
            }
        ]
    };
    const twoThreadBase = {
        ...base,
        turns: [...(base.turns ?? []), secondTurn],
        threads: [...(base.threads ?? []), secondThread]
    } as unknown as SessionSnapshot;
    let host = twoThreadBase;
    const makeHost = (firstData: string, secondData: string, updatedAt: number): SessionSnapshot =>
        ({
            ...twoThreadBase,
            updatedAt,
            threads: (twoThreadBase.threads ?? []).map((row) => {
                const first = row.id === 'thread-1';
                return {
                    ...row,
                    messages: [
                        {
                            role: 'tool',
                            toolCallId: first ? 'c1' : 'c2',
                            name: 'screenshot',
                            content: '',
                            attachments: [
                                {
                                    ...imageAttachment(),
                                    id: first ? 'shot-1' : 'shot-2',
                                    name: first ? 'shot-1.png' : 'shot-2.png',
                                    data: first ? firstData : secondData
                                }
                            ]
                        }
                    ]
                };
            })
        }) as unknown as SessionSnapshot;

    const canonicalFetch = viewAwareFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method;
        if (url === '/api')
            return json({
                rootPath: '/api',
                presets: [descriptor()],
                tools: [],
                defaults: { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false },
                sessions: [host],
                agents
            });
        if (url === '/api/models') return json({ models: ['m1'] });
        if (url === '/api/sessions/s1' && method === undefined) return json({ session: host });
        if (url === '/api/sessions' && method === undefined) return json({ sessions: [host] });
        throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
    }, { root: '/api' });

    type RawRequest = {
        input: RequestInfo | URL;
        init?: RequestInit;
        resolve: (response: Response) => void;
    };
    type RawDocument = {
        threadId: 'thread-1' | 'thread-2';
        resolve: (response: Response) => void;
    };
    const rawRequests: RawRequest[] = [];
    const rawDocuments: RawDocument[] = [];
    let holdRaw = false;
    let rawDocumentPhase = false;
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (holdRaw && url === '/v1/harness/sessions/s1/threads?limit=100&include_inactive=true') {
                return new Promise<Response>((resolve) => {
                    rawRequests.push({ input, init, resolve });
                });
            }
            const document = url.match(/^\/v1\/harness\/sessions\/s1\/threads\/(thread-[12])\/transcript\/document$/);
            const threadId = document?.[1] as 'thread-1' | 'thread-2' | undefined;
            if (rawDocumentPhase && threadId !== undefined) {
                return new Promise<Response>((resolve) => {
                    rawDocuments.push({ threadId, resolve });
                });
            }
            return canonicalFetch(input, init);
        })
    );

    const documentResponse = (threadId: 'thread-1' | 'thread-2', data: string): Response =>
        json({
            session_id: 's1',
            thread_id: threadId,
            agent: 'instruct',
            revision: 1,
            transcript_state: 'ok',
            document: JSON.stringify([
                {
                    role: 'tool',
                    toolCallId: threadId === 'thread-1' ? 'c1' : 'c2',
                    name: 'screenshot',
                    content: '',
                    attachments: [
                        {
                            ...imageAttachment(),
                            id: threadId === 'thread-1' ? 'shot-1' : 'shot-2',
                            name: threadId === 'thread-1' ? 'shot-1.png' : 'shot-2.png',
                            data
                        }
                    ]
                }
            ])
        });
    const openTranscript = async (threadId: string): Promise<void> => {
        (document.querySelector(`.tile[data-thread-id="${threadId}"] .tile-transcript-action .transcript-open`) as HTMLButtonElement).click();
        for (let attempt = 0; attempt < 8; attempt += 1) await flush();
    };
    const closeDialog = (): void => {
        (document.querySelector('.dialog-close') as HTMLButtonElement).click();
    };
    const waitFor = async (condition: () => boolean): Promise<void> => {
        for (let attempt = 0; attempt < 25 && !condition(); attempt += 1) await flush();
        expect(condition()).toBe(true);
    };
    const transcriptData = (text: string | undefined): string | undefined => {
        const parsed = JSON.parse(text ?? 'null') as {
            thread: { messages: { attachments: { data: string }[] }[] };
        };
        return parsed.thread.messages[0]?.attachments[0]?.data;
    };

    localStorage.setItem(SESSION_KEY, 's1');
    await import('./main');
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    if (document.querySelector('.session-pills-bar-dialog') === null)
        (document.querySelector('.harness-title-button') as HTMLButtonElement).click();
    (document.querySelector('.session-pills-bar-dialog .session-pill-select[data-session-id="s1"]') as HTMLButtonElement).click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();

    // Establish both threads' raw payloads through one real raw composition.
    await openTranscript('thread-1');
    expect(transcriptData(document.querySelector('.thread-transcript-json')?.textContent)).toBe(PNG);
    closeDialog();

    host = makeHost(PNG, PNG_C, 99);
    bumpFixtureEpoch();
    holdRaw = true;
    await openTranscript('thread-1');
    await waitFor(() => rawRequests.length === 1);
    const rawRequest = rawRequests[0];
    if (rawRequest === undefined) throw new Error('missing mixed raw request');
    const rawResponse = await canonicalFetch(rawRequest.input, rawRequest.init);
    rawDocumentPhase = true;
    rawRequest.resolve(rawResponse ?? json({ error: { message: 'missing mixed raw response' } }, 500));
    await waitFor(() => rawDocuments.length === 2);

    // thread-1 fails while thread-2 succeeds in the SAME composition.
    rawDocuments.find((entry) => entry.threadId === 'thread-1')?.resolve(
        json({ error: { message: 'thread one document unavailable' } }, 500)
    );
    rawDocuments.find((entry) => entry.threadId === 'thread-2')?.resolve(documentResponse('thread-2', PNG_C));
    for (let attempt = 0; attempt < 12; attempt += 1) await flush();

    expect(transcriptData(document.querySelector('.thread-transcript-json')?.textContent)).toBe(PNG);
    closeDialog();
    await openTranscript('thread-2');
    expect(transcriptData(document.querySelector('.thread-transcript-json')?.textContent)).toBe(PNG_C);
    closeDialog();

    const firstImage = document.querySelector<HTMLButtonElement>('.tile[data-thread-id="thread-1"] .context-bar-image-button') as HTMLButtonElement;
    firstImage.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG}`);
    closeDialog();
    const secondImage = document.querySelector<HTMLButtonElement>('.tile[data-thread-id="thread-2"] .context-bar-image-button') as HTMLButtonElement;
    secondImage.click();
    for (let attempt = 0; attempt < 5; attempt += 1) await flush();
    expect(document.querySelector<HTMLImageElement>('.dialog .preview-image img')?.src).toBe(`data:image/png;base64,${PNG_C}`);
    closeDialog();
    holdRaw = false;
    rawDocumentPhase = false;
}, 30000);
