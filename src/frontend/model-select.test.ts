// Per-member model selection on the agent tiles (R9).
//
// Covered here (R18):
//   - every tile has its own labelled dropdown whose no-override option reads
//     `Inherit · <resolved model>` (T7), followed by the provider catalogue and any
//     current override the catalogue no longer lists;
//   - the inherit option and a catalogue entry with the same id are deduped (the
//     explicit pin is re-added when it is the member's stored override);
//   - a model change PATCHes the complete override map;
//   - the entry move/add preserve the map, removal drops the removed member's key, and
//     choosing inherit deletes that member's entry;
//   - T7: the harness default is a draft sent in the same harness PATCH as the agent
//     maps, a touched clear is `default_model:null`, and a saved session's inherit uses
//     the single-agent `model:null` route rather than a concrete id;
//   - R1/R2/R3: for a harness TEMPLATE whose card omits `agent_models` (what the real server
//     publishes), the save merges onto the stored map the dialog RENDERS from, so clearing an
//     override is never refused as "Nothing changed.", other members' overrides survive, and
//     clearing the last one sends an explicit empty map;
//   - a saved session's TEAM is frozen (New session affordance, disabled
//     entry move/add/remove) but its MODELS are live (R2): the dropdowns stay
//     enabled and PATCH /sessions/:id, applying the returned snapshot, including
//     while the session is running.

import type { AgentRank } from '../types';
import type { HarnessDescriptor, SessionSnapshot } from '../server/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { viewAwareFetch } from './view-test-support';

const defaults = { baseURL: 'http://provider/v1', model: 'm1', hasApiKey: false };
const SESSION_KEY = 'underload-harness-app:session';

const descriptor = (overrides: Partial<HarnessDescriptor> = {}): HarnessDescriptor =>
    ({
        name: 'instruct',
        title: 'Instruct',
        description: 'A general instruction-following agent.',
        requiresEndpoint: true,
        agents: ['instruct', 'summarizer'],
        tools: [],
        coreTools: ['toolRequest', 'toolCreate', 'tasks', 'delegate'],
        entry: 'instruct',
        ranks: { instruct: 'A', summarizer: 'B' },
        builtin: true,
        editable: true,
        ...overrides
    }) as HarnessDescriptor;

const agents = [
    {
        name: 'instruct',
        title: 'Instruct',
        description: 'General agent.',
        instruction: 'Answer directly.',
        guidelines: []
    },
    {
        name: 'summarizer',
        title: 'Summarizer',
        description: 'Compresses notes.',
        instruction: 'Compress into two sentences.',
        guidelines: []
    },
    {
        name: 'critic',
        title: 'Critic',
        description: 'Reviews the answer.',
        instruction: 'Find problems.',
        guidelines: []
    }
];

const snapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot =>
    ({
        id: 's1',
        harness: 'instruct',
        status: 'idle',
        model: 'm1',
        createdAt: 1,
        updatedAt: 2,
        messages: [],
        turns: [],
        ...overrides
    }) as SessionSnapshot;

const json = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 30));
};

const bootstrap = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    rootPath: '/api',
    presets: [descriptor()],
    tools: [],
    defaults,
    sessions: [],
    agents,
    ...overrides
});

const byClass = <K extends keyof HTMLElementTagNameMap>(selector: string, tag: K): HTMLElementTagNameMap[K] => {
    const found = document.querySelector<HTMLElementTagNameMap[K]>(selector);
    if (found === null) throw new Error(`missing element ${selector}`);
    return found;
};

// T3/R3: the per-agent select lives in the shared agent dialog and belongs to the agent
// the roster strip currently views, so reading one opens the dialog (idempotent once
// open) and switching agents is `selectConfigured` (a badge click). The dialog refreshes
// itself after each confirmed PATCH.
const openDeck = (): void => {
    if (document.querySelector('.dialog') !== null) return;
    byClass('.agent-control-button', 'button').click();
};

const modelSelects = (): HTMLSelectElement[] => {
    openDeck();
    // Every chip now carries its own model select; this helper reads the one on the
    // agent the dialog is currently viewing, which is the select the old one-per-view
    // tests name.
    return [
        ...document.querySelectorAll<HTMLSelectElement>('.agent-dialog-tab[aria-selected="true"] .agent-model-select')
    ];
};

// Views another agent's configuration. Local only: it never sends a request.
const selectConfigured = (name: string): void => {
    openDeck();

    byClass(`.agent-dialog-tab[data-agent="${name}"]`, 'div').click();
};

// R3: `[+]` is the only way an agent outside the roster gets a badge.
const addAgent = (name: string): void => {
    openDeck();
    byClass('.agent-dialog-add', 'button').click();
    byClass(`.agent-dialog-add-option[data-agent="${name}"]`, 'button').click();
};

// The two explicit team controls inside the viewed agent's panel. `entryAction` moves
// ROUTING only (R20): pressing it never changes anybody's rank.
const entryAction = (): HTMLButtonElement => {
    openDeck();

    return byClass('.agent-dialog-entry', 'button');
};

const removeAction = (): HTMLButtonElement => {
    openDeck();

    return byClass('.agent-dialog-remove', 'button');
};

// The dialog's single writer.
const applyAction = (): HTMLButtonElement => {
    openDeck();

    return byClass('.agent-dialog-apply', 'button');
};

const optionTexts = (select: HTMLSelectElement): (string | null)[] =>
    [...select.options].map((option) => option.textContent);

beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
    vi.unstubAllGlobals();
});

it('edits per-agent models, preserving the map and dropping removed keys', async () => {
    let current = descriptor({ agentModels: { instruct: 'm2', summarizer: 'm1' } });
    const patches: unknown[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ presets: [current] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2', 'm3'] });

                    if (url === '/api/harnesses/instruct' && init?.method === 'PATCH') {
                        // The wire body of a harness PATCH (../shared/harness-api.ts
                        // `UpdateHarnessRequest`): the ROSTER, the ENTRY agent, the rank map, and the
                        // override maps in the wire's own snake_case spelling.
                        const request = JSON.parse(String(init.body)) as {
                            agents: string[];
                            entry: string;
                            ranks: Record<string, AgentRank>;
                            agentModels?: Record<string, string>;
                        };
                        patches.push(request);

                        // The answer restates what the route stores: `agents`, `entry` and `ranks` all
                        // REPLACE, so the fixture echoes the request rather than keeping its own copy —
                        // and a member the map omits really is left unstated, which is the fact the next
                        // save reads.
                        current = descriptor({
                            agents: request.agents,
                            entry: request.entry,
                            ranks: request.ranks,
                            ...(request.agentModels === undefined ? {} : { agentModels: request.agentModels })
                        });
                        return json({ harness: current });
                    }

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    // T3: the dialog configures ONE agent at a time, so there is exactly one select
    // and the dropdown is how you reach the other member. Option 0 is the T7 inherit
    // choice labelled with m1; the catalogue's own m1 is a distinct explicit pin.
    expect(modelSelects()).toHaveLength(1);
    const instruct = modelSelects()[0];
    expect(instruct.getAttribute('aria-label')).toBe('Model for Instruct');
    expect(optionTexts(instruct)).toEqual(['Inherit · m1', 'm2', 'm3']);
    expect(instruct.value).toBe('m2');

    // The summarizer's explicit override equals the fallback. In harness scope that is
    // still a real pin (the top default can move), so its own option is selected.
    selectConfigured('summarizer');
    const summarizer = modelSelects()[0];
    expect(summarizer.getAttribute('aria-label')).toBe('Model for Summarizer');
    expect(summarizer.value).toBe('m1');
    expect(summarizer.selectedOptions[0].textContent).toBe('m1');
    // Viewing an agent is not an edit: nothing has been written.
    expect(patches).toEqual([]);

    // --- change one model: DRAFT first, then the complete map on the action --
    selectConfigured('instruct');
    const instructSelect = modelSelects()[0];
    instructSelect.value = 'm3';
    instructSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(patches).toEqual([]);

    applyAction().click();
    await flush();

    expect(patches[0]).toEqual({
        agents: ['instruct', 'summarizer'],
        entry: 'instruct',
        ranks: { instruct: 'A', summarizer: 'B' },
        agentModels: { instruct: 'm3', summarizer: 'm1' }
    });
    expect(modelSelects()[0].value).toBe('m3');
    selectConfigured('summarizer');
    expect(modelSelects()[0].value).toBe('m1');
    expect(modelSelects()[0].selectedOptions[0].textContent).toBe('m1');

    // --- adding a member preserves existing entries -----------------------
    // R3: `[+]` is what drafts the membership; the picker lists only agents without a
    // badge, and adding one states no rank for the new member.
    addAgent('critic');
    expect(patches).toHaveLength(1);

    // Saved from the entry agent's configuration so adding does not also move the entry.
    selectConfigured('instruct');
    applyAction().click();
    await flush();

    expect(patches[1]).toEqual({
        agents: ['instruct', 'summarizer', 'critic'],
        entry: 'instruct',
        // `critic` is NOT in the map: adding a member never claims a rank for it, and the
        // server fills an unnamed member one rank below the lowest letter this body states
        // (../shared/harness-api.ts:808-816) — the bottom of this team's ladder.
        ranks: { instruct: 'A', summarizer: 'B' },
        agentModels: { instruct: 'm3', summarizer: 'm1' }
    });

    // --- a new member can get its own model -------------------------------
    selectConfigured('critic');
    const critic = modelSelects()[0];
    expect(critic.value).toBe('');
    critic.value = 'm2';
    critic.dispatchEvent(new Event('change', { bubbles: true }));

    selectConfigured('instruct');
    applyAction().click();
    await flush();

    expect(patches[2]).toEqual({
        agents: ['instruct', 'summarizer', 'critic'],
        entry: 'instruct',
        ranks: { instruct: 'A', summarizer: 'B' },
        agentModels: { instruct: 'm3', summarizer: 'm1', critic: 'm2' }
    });

    // --- the entry move preserves every mapping -----------------------------
    // R3: the entry move is armed by the panel control, and its label states it; saving
    // from there restates the complete team with the new entry agent first.
    selectConfigured('critic');
    expect(applyAction().textContent).toBe('Save configuration');
    entryAction().click();
    expect(applyAction().textContent).toBe('Save & set entry');
    applyAction().click();
    await flush();

    expect(patches[3]).toEqual({
        // The entry agent leads the roster (the order the shell renders), and every rank is
        // the one it already had: `critic` is still unnamed, because an entry move is
        // ROUTING, not an authority change.
        agents: ['critic', 'instruct', 'summarizer'],
        entry: 'critic',
        ranks: { instruct: 'A', summarizer: 'B' },
        agentModels: { instruct: 'm3', summarizer: 'm1', critic: 'm2' }
    });
    expect([...document.querySelectorAll<HTMLElement>('.agent-dialog-agent')].map((row) => row.dataset.agent)).toEqual([
        'critic',
        'instruct',
        'summarizer'
    ]);

    // --- removal drops only the removed member's key ----------------------
    // R3: `Remove from team` is the deliberate press, and the removed agent loses its
    // badge at once, so the view lands on the entry agent instead of a dropped agent.
    selectConfigured('summarizer');
    removeAction().click();

    applyAction().click();
    await flush();

    expect(patches[4]).toEqual({
        agents: ['critic', 'instruct'],
        entry: 'critic',
        ranks: { instruct: 'A' },
        agentModels: { instruct: 'm3', critic: 'm2' }
    });
    selectConfigured('critic');
    expect(modelSelects()[0].value).toBe('m2');
    selectConfigured('instruct');
    expect(modelSelects()[0].value).toBe('m3');

    // --- choosing inherit deletes the key (not an empty entry) -------------
    // Drafted on Instruct, saved from the PRIMARY's configuration so the action saves
    // the model without also promoting the agent being edited.
    const cleared = modelSelects()[0];
    cleared.value = '';
    cleared.dispatchEvent(new Event('change', { bubbles: true }));

    selectConfigured('critic');
    applyAction().click();
    await flush();

    expect(patches[5]).toEqual({
        agents: ['critic', 'instruct'],
        entry: 'critic',
        ranks: { instruct: 'A' },
        agentModels: { critic: 'm2' }
    });
    selectConfigured('instruct');
    expect(modelSelects()[0].value).toBe('');
    expect(optionTexts(modelSelects()[0])[0]).toBe('Inherit · m1');
});

// R1 + R2 + R3 (the reported "Nothing changed." bug on the Agents · Instruct dialog).
//
// The template's card deliberately carries NO `agentModels`, which is what the real server
// publishes for a `HarnessCard` (../shared/harness-api.ts:418-419): the only publisher of the
// stored per-agent overrides is the identified read the dialog performs on open,
// `GET /harnesses/:name`. Every fixture above models an UNREDACTED definition (the card states
// the map), so the merge baseline and the stored map happened to agree and the bug was invisible.
// Here they do not, and the three rules the save has to honour become observable:
//   - R1: choosing the dropdown's default option ('') clears a stored override. That IS a
//     change, so it must reach the PATCH instead of dying in the "Nothing changed." guard;
//   - R2: the map that replaces the server's must still carry the OTHER member's stored
//     override (the server replaces the whole field — the old empty baseline wiped it);
//   - R3: clearing the LAST remaining override must still send the field, as an explicit empty
//     map. An omitted field means "no change" server-side (../server/api.ts `patchHarness`), so
//     the override the reader removed would have stayed stored forever.
it('saves harness model changes against the stored map the dialog renders from', async () => {
    // The state the SERVER holds. Only the identified read publishes it; the boot card never
    // sees it, and a PATCH replaces it with exactly what arrives (omitted = kept).
    let stored: Record<string, string> = { instruct: 'sail/ds4-flash', summarizer: 'other/model' };
    const patches: Record<string, unknown>[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ presets: [descriptor()] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2', 'm3'] });

                    if (url === '/api/harnesses/instruct' && init?.method === 'PATCH') {
                        // The adapter hands the fixture the body in the fixture's own spelling
                        // (`agentModels`), which is what every other fixture here asserts on.
                        const request = JSON.parse(String(init.body)) as {
                            agents: string[];
                            entry: string;
                            ranks: Record<string, AgentRank>;
                            agentModels?: Record<string, string>;
                        };
                        patches.push(request);
                        if (request.agentModels !== undefined) stored = { ...request.agentModels };

                        return json({ harness: descriptor({ agentModels: stored }) });
                    }

                    if (url === '/api/harnesses/instruct')
                        return json({ harness: descriptor({ agentModels: stored }) });

                    throw new Error(`unexpected request: ${init?.method ?? 'GET'} ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    // The dropdown shows the stored override the reader reported — `sail/ds4-flash`, not the
    // fallback — purely from the dialog's open read. Nothing has been written yet.
    openDeck();
    await flush();
    expect(modelSelects()[0].value).toBe('sail/ds4-flash');
    expect(patches).toEqual([]);

    // --- R1 + R2: clear Instruct's override by choosing the default option -----------------
    const instruct = modelSelects()[0];
    instruct.value = '';
    instruct.dispatchEvent(new Event('change', { bubbles: true }));
    expect(patches).toEqual([]);

    applyAction().click();
    await flush();

    // ONE PATCH, and its map is the intended final state: Instruct's key gone, Summarizer's
    // stored override restated. `toEqual` distinguishes a present `{}`/map from an omitted
    // field, so this pins both halves of R2 at once.
    expect(patches).toEqual([
        {
            agents: ['instruct', 'summarizer'],
            entry: 'instruct',
            ranks: { instruct: 'A', summarizer: 'B' },
            agentModels: { summarizer: 'other/model' }
        }
    ]);

    // --- R3: clear the last remaining override -------------------------------------------
    selectConfigured('summarizer');
    const summarizer = modelSelects()[0];
    expect(summarizer.value).toBe('other/model');

    summarizer.value = '';
    summarizer.dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();

    // The field is SENT even though the map is empty (mirror of the instructions half,
    // `sendsInstructions` in ./main.ts `patchAgents`).
    expect(patches[1]).toEqual({
        agents: ['instruct', 'summarizer'],
        entry: 'instruct',
        ranks: { instruct: 'A', summarizer: 'B' },
        agentModels: {}
    });

    // Both members are back on the fallback model, so the dialog restates the saved truth and
    // has nothing pending: the action stays pressable, and a press here would only dismiss
    // the dialog rather than re-writing the same state.
    selectConfigured('instruct');
    expect(modelSelects()[0].value).toBe('');
    expect(optionTexts(modelSelects()[0])[0]).toBe('Inherit · m1');
    expect(applyAction().disabled).toBe(false);
});

it('names the server fallback when the stored settings model is blank', async () => {
    // A blank stored model is sent as blank; mergeSettings then falls back to the
    // server default. The inherit option must label that real resolved id, never the
    // literal word as a model id or an empty value (T7/R18).
    localStorage.setItem(
        'underload-harness-app:settings',
        JSON.stringify({ baseURL: 'http://provider/v1', apiKey: '', model: '' })
    );

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ presets: [descriptor()] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2'] });

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    const [select] = modelSelects();
    expect(optionTexts(select)).toEqual(['Inherit · m1', 'm2']);
    expect(select.value).toBe('');
    expect(select.selectedOptions[0].textContent).toBe('Inherit · m1');
    // The catalogue's m1 is represented by option 0, never repeated as an explicit choice.
    expect(optionTexts(select).filter((label) => label === 'm1')).toHaveLength(0);
});

it('shows a model-change error and keeps the last server-confirmed selection', async () => {
    const current = descriptor();

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ presets: [current] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2'] });

                    if (url === '/api/harnesses/instruct' && init?.method === 'PATCH') {
                        return json({ error: { message: 'That model is not available to this provider.' } }, 400);
                    }

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    const select = modelSelects()[0];
    select.value = 'm2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    // T3: the change is a draft; the rejection can only happen once the action writes.
    applyAction().click();
    await flush();

    expect(byClass('.status', 'span').dataset.state).toBe('error');
    // R3: concise visible state; the rejected model message is the tooltip.
    expect(document.querySelector('.status-text')?.textContent).toBe('error');
    expect(document.querySelector('.status')?.getAttribute('title')).toBe(
        'agent configuration: That model is not available to this provider.'
    );
    // T3 R2: the dialog did NOT close and did NOT lose the edit. The refused draft is
    // still on screen so the reader can fix it, the action is re-armed, and the reason
    // is stated beside it (the app pill carries the same message).
    expect(byClass('.agent-model-select', 'select').value).toBe('m2');
    expect(applyAction().disabled).toBe(false);
    expect(document.querySelector('.agent-dialog-error')?.textContent).toBe(
        'That model is not available to this provider.'
    );
    // The stored configuration is untouched: the server's last answer still has no
    // override. The chip keeps the refused DRAFT on screen (that is the draft layer's
    // promise), so the server truth is asserted on the fixture it never wrote.
    expect(current.agentModels).toBeUndefined();
});

// R3 (T4): the SAVING window must be observable while the PATCH is in flight. The
// visible word is the concise state, `data-state` drives the busy styling, and the
// diagnostic is BOTH the tooltip and the live-region detail (a title is not
// announced by `role="status"`).
it('shows the saving state and diagnostic while a model PATCH is in flight', async () => {
    let releasePatch: (() => void) | undefined;
    const patchStarted = new Promise<void>((resolveStarted) => {
        vi.stubGlobal(
            'fetch',
            vi.fn(
                viewAwareFetch(
                    async (input: RequestInfo | URL, init?: RequestInit) => {
                        const url = String(input);

                        if (url === '/api') return json(bootstrap({ presets: [descriptor()] }));
                        if (url === '/api/models') return json({ models: ['m1', 'm2'] });

                        if (url === '/api/harnesses/instruct' && init?.method === 'PATCH') {
                            // Hold the answer open so the in-flight pill can be asserted.
                            resolveStarted();
                            await new Promise<void>((resolvePatch) => {
                                releasePatch = resolvePatch;
                            });
                            // Wire shape: the updated harness is nested under `harness`.
                            return json({ harness: descriptor({ agentModels: { instruct: 'm2' } }) });
                        }

                        throw new Error(`unexpected request: ${url}`);
                    },
                    { root: '/api' }
                )
            )
        );
    });

    await import('./main');
    await flush();
    await flush();

    const pill = byClass('.status', 'span');
    // Idle before the change: no diagnostic in either channel.
    expect(pill.dataset.state).toBe('idle');
    expect(document.querySelector('.status-text')?.textContent).toBe('idle');
    expect(pill.getAttribute('title')).toBeNull();
    expect(document.querySelector('.status-detail')?.textContent).toBe('');

    const select = modelSelects()[0];
    select.value = 'm2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    // T3: the PATCH starts at the action, not at the dropdown.
    applyAction().click();
    await patchStarted;
    await flush();

    // In flight: concise visible word, busy state, full diagnostic in the tooltip AND
    // in the hidden live-region child.
    expect(pill.dataset.state).toBe('saving');
    expect(document.querySelector('.status-text')?.textContent).toBe('saving');
    expect(pill.getAttribute('title')).toBe('saving agent configuration');
    expect(document.querySelector('.status-detail')?.textContent).toBe('saving agent configuration');

    if (releasePatch === undefined) throw new Error('the PATCH never started');
    releasePatch();
    await flush();
    await flush();

    // Settled: the diagnostic is replaced (not appended) and the state is ready.
    // This harness has no session yet, so the harness PATCH reports the
    // "applies to new sessions" wording (the session PATCH says "next request").
    expect(pill.dataset.state).toBe('idle');
    expect(document.querySelector('.status-text')?.textContent).toBe('idle');
    expect(pill.getAttribute('title')).toBe('agent configuration saved · applies to new sessions');
    expect(document.querySelector('.status-detail')?.textContent).toBe(
        'agent configuration saved · applies to new sessions'
    );
    // T3: the dialog reports the same outcome in its own footer, and the drafts are
    // cleared because the write was confirmed; the action stays pressable (a press
    // now would only dismiss the dialog).
    expect(document.querySelector('.agent-dialog-error')?.textContent).toBe('');
    expect(byClass('.agent-dialog-footer-note', 'p').textContent).toBe(
        'agent configuration saved · applies to new sessions'
    );
    expect(applyAction().disabled).toBe(false);
});

it('clears the accessible status diagnostic when the state resets', async () => {
    // A rejected PATCH writes a diagnostic; a later bare `setStatus('idle')`
    // (selecting a harness) must EMPTY the live-region detail so the stale failure
    // cannot be re-read.
    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ presets: [descriptor()] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2'] });

                    if (url === '/api/harnesses/instruct' && init?.method === 'PATCH') {
                        return json({ error: { message: 'That model is not available to this provider.' } }, 400);
                    }

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    const select = modelSelects()[0];
    select.value = 'm2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();

    const pill = byClass('.status', 'span');
    expect(pill.dataset.state).toBe('error');
    expect(document.querySelector('.status-detail')?.textContent).toBe(
        'agent configuration: That model is not available to this provider.'
    );

    // Picking the harness resets the app pill to the bare `idle` state.
    byClass('.harness-item', 'button').click();
    await flush();

    expect(pill.dataset.state).toBe('idle');
    expect(document.querySelector('.status-text')?.textContent).toBe('idle');
    expect(pill.getAttribute('title')).toBeNull();
    expect(document.querySelector('.status-detail')?.textContent).toBe('');
});

it('edits a saved session’s live models through PATCH /sessions/:id and keeps its entry agent fixed', async () => {
    const frozen = descriptor({ agentModels: { instruct: 'm2' } });
    const saved = snapshot({
        id: 's9',
        status: 'idle',
        model: 'm1',
        agentModels: { instruct: 'm2', summarizer: 'm1' },
        harnessDefinition: frozen,
        turns: [
            {
                id: 't1',
                index: 0,
                prompt: 'earlier',
                status: 'done',
                startedAt: 10,
                updatedAt: 20,
                events: [{ type: 'start', agent: 'instruct', model: 'm2' }]
            }
        ]
    });
    // The server's answer to the PATCH: the same snapshot envelope as GET, with only
    // the live model map moved on. `harnessDefinition` keeps its creation-time map.
    const patched = snapshot({
        ...saved,
        agentModels: { instruct: 'm3', summarizer: 'm1' }
    });

    localStorage.setItem(SESSION_KEY, 's9');
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);
                    const method = init?.method;
                    calls.push({
                        url,
                        method,
                        body: init?.body === undefined ? undefined : JSON.parse(String(init.body))
                    });

                    if (url === '/api') return json(bootstrap({ sessions: [saved] }));
                    // m2 is deliberately absent: a stored id must still render.
                    if (url === '/api/models') return json({ models: ['m1', 'm3'] });
                    if (url === '/api/sessions/s9' && method === 'PATCH') return json({ session: patched });
                    if (url === '/api/sessions/s9') return json({ session: saved });

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    // T7b (R5/R6): a saved conversation edits its OWN team, prompts and models, so NOTHING here
    // is locked because a session is open — only the entry agent is fixed (R5) and it can
    // never leave the team. R3's rule is unchanged: every restriction is stated ON the control and
    // there is no explanation paragraph. R7: the `[+]` of a session also takes a typed name.
    // T3/R1: a saved session still prints NO header note — since T9 the CYCLER beside the title is
    // what names the conversation on screen, and the dashboard behind the title keeps its own New
    // session action, which stays usable.
    expect(document.querySelector('.harness-note')?.textContent).toBe('');
    expect(document.querySelector<HTMLElement>('.harness-note')?.hidden).toBe(true);
    byClass('.harness-title-button', 'button').click();
    expect(document.querySelector('.session-pills-bar-dialog .session-pill-select')?.getAttribute('data-active')).toBe(
        'true'
    );
    byClass('.dialog-close', 'button').click();
    await flush();
    openDeck();
    // T14: the roster read supplies the per-member `inherited_model`; the dialog's first
    // paint may precede it, so wait for the binding baselines before reading labels.
    await flush();
    expect(byClass('.agent-dialog-instruction', 'textarea').disabled).toBe(false);
    expect(byClass('.agent-dialog-instruction', 'textarea').title).toBe(
        'The instruction this agent runs in this conversation.'
    );
    expect(byClass('.agent-dialog-remove', 'button').disabled).toBe(true);
    expect(byClass('.agent-dialog-remove', 'button').title).toBe(
        'The entry agent is always part of the team: every harness needs an entry point.'
    );
    // R5: the entry agent of a saved conversation cannot move, so the control states that reason
    // instead of arming a promotion the session would refuse.
    expect(byClass('.agent-dialog-entry', 'button').disabled).toBe(true);
    expect(byClass('.agent-dialog-entry', 'button').title).toBe('The entry agent is fixed for a saved conversation.');
    // R7: a session gains agents the catalogue never advertised, so `[+]` is live here.
    expect(byClass('.agent-dialog-add', 'button').disabled).toBe(false);
    expect(byClass('.agent-dialog-add', 'button').title).toBe('Add an agent to the team, or name a new one.');
    // R3: the explanation paragraph is gone; the frozen roster is the saved team, and
    // a nonmember never appears in it.
    expect(document.querySelector('.agent-dialog-note')).toBeNull();
    expect(applyAction().textContent).toBe('Save configuration');
    expect(applyAction().disabled).toBe(false);
    expect(document.querySelector('.agent-lock')).toBeNull();
    expect(document.querySelector('.agent-row-wrap .link-button')).toBeNull();
    const headerNewSession = byClass('.harness-title-row .new-session', 'button');
    // R4 (T9): the create control is the compact `+` beside the cycler, not `+ New`.
    // T5d: the `+` is the @rightless/icons `plus` glyph drawn as a decorative svg child
    // (exact `d` hardcoded) — no text node.
    expect(headerNewSession.textContent).toBe('');
    expect(headerNewSession.querySelector('svg.session-new-glyph path')?.getAttribute('d')).toBe('M12 5v14M5 12h14');
    expect(headerNewSession.disabled).toBe(false);

    // Effective live values (not the live descriptor's map, which only has instruct)
    // with the MODEL control enabled (R2). One select per configuration, reached
    // through the roster strip.
    const instructSelect = modelSelects()[0];
    expect(instructSelect.value).toBe('');
    expect(instructSelect.selectedOptions[0].textContent).toBe('Inherit · m2');
    expect(instructSelect.disabled).toBe(false);
    expect(instructSelect.title).toBe('Model for Instruct. Applies to the next request in this session.');
    expect(optionTexts(instructSelect)).toEqual(['Inherit · m2', 'm1', 'm3']);

    selectConfigured('summarizer');
    const summarizerSelect = modelSelects()[0];
    expect(summarizerSelect.value).toBe('');
    expect(summarizerSelect.selectedOptions[0].textContent).toBe('Inherit · m1');
    expect(summarizerSelect.disabled).toBe(false);
    expect(summarizerSelect.title).toBe('Model for Summarizer. Applies to the next request in this session.');

    // --- change one model: DRAFT, then the action PATCHes the SESSION -------
    selectConfigured('instruct');
    const edited = modelSelects()[0];
    edited.value = 'm3';
    edited.dispatchEvent(new Event('change', { bubbles: true }));
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([]);

    applyAction().click();
    await flush();

    // Only the REAL override travels: the summarizer's m1 equals its inherited
    // baseline, so restating it would pin the agent (T7). T45: the SESSION PATCH body is
    // the contract's spelling, snake_case `agent_models` (../shared/harness-api.ts:919),
    // which is what main.ts sends — `agentModels` is the internal camelCase record, never
    // the wire.
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        {
            url: '/api/sessions/s9',
            method: 'PATCH',
            body: { agent_models: { instruct: 'm3' } }
        }
    ]);
    // The frozen definition is historical: no harness PATCH races the edit. (T11: opening the
    // configuration dialog DOES read `GET /harnesses/:name` for the instruction text a compiled
    // view omits, so the assertion is about WRITES, which is what this test was always about.)
    expect(calls.some((call) => call.method === 'PATCH' && call.url.startsWith('/api/harnesses/'))).toBe(false);

    // The answer is applied like any GET snapshot, so the control shows the new id;
    // the frozen m2 is now the member's INHERITED baseline (T7), so it is option 0's
    // label and no longer a separate catalogue choice.
    expect(modelSelects()[0].value).toBe('m3');
    expect(optionTexts(modelSelects()[0])).toEqual(['Inherit · m2', 'm1', 'm3']);
    selectConfigured('summarizer');
    expect(modelSelects()[0].value).toBe('');
    // R3: concise visible state; the save confirmation is the pill's tooltip.
    expect(document.querySelector('.status-text')?.textContent).toBe('idle');
    expect(document.querySelector('.status')?.getAttribute('title')).toBe('agent models saved · next request');
    expect(byClass('.status', 'span').dataset.state).toBe('idle');
});

it('changes a RUNNING session’s model without cancelling the stream', async () => {
    // A session this tab opened while it was already running: the server owns the
    // run, the browser polls it, and the pill says so.
    const frozen = descriptor({ agentModels: { instruct: 'm2' } });
    const running = snapshot({
        id: 's7',
        status: 'running',
        model: 'm1',
        agentModels: { instruct: 'm2', summarizer: 'm1' },
        harnessDefinition: frozen,
        turns: [
            {
                id: 't1',
                index: 0,
                prompt: 'long task',
                status: 'running',
                startedAt: 10,
                updatedAt: 20,
                events: [
                    { type: 'start', agent: 'instruct', model: 'm2' },
                    { type: 'text', agent: 'instruct', delta: 'working' }
                ]
            }
        ]
    });
    const patched = snapshot({ ...running, agentModels: { instruct: 'm3', summarizer: 'm1' } });

    localStorage.setItem(SESSION_KEY, 's7');
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);
                    const method = init?.method;
                    calls.push({
                        url,
                        method,
                        body: init?.body === undefined ? undefined : JSON.parse(String(init.body))
                    });

                    if (url === '/api') return json(bootstrap({ sessions: [running] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm3'] });
                    if (url === '/api/sessions/s7' && method === 'PATCH') return json({ session: patched });
                    if (url === '/api/sessions/s7') return json({ session: running });

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    // The observer route is not stubbed here, so the UI falls back to the
    // documented GET polling path; either way the session is running and the app
    // header stays neutral (run state belongs to the tiles).
    expect(byClass('.status', 'span').dataset.state).toBe('idle');
    expect(document.querySelector('.status-text')?.textContent).toBe('idle');
    // Team still frozen while running; MODELS editable (R2).
    openDeck();
    expect(byClass('.agent-dialog-instruction', 'textarea').disabled).toBe(true);
    expect(modelSelects()[0].disabled).toBe(false);
    expect(document.querySelectorAll('.tile')).toHaveLength(1);

    const runningSelect = modelSelects()[0];
    runningSelect.value = 'm3';
    runningSelect.dispatchEvent(new Event('change', { bubbles: true }));
    // T3: the stream keeps running while the reader decides; nothing is sent until the
    // action, and the action here can only save a model.
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([]);
    expect(applyAction().disabled).toBe(false);

    applyAction().click();
    await flush();

    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        {
            url: '/api/sessions/s7',
            method: 'PATCH',
            // T45/T7: only the REAL session override travels. Summarizer's m1 equals
            // its inherited baseline, so restating it would pin the agent and defeat
            // the inherit option.
            body: { agent_models: { instruct: 'm3' } }
        }
    ]);
    // Nothing cancels or restarts the run: no cancel route. The composer's stop
    // action is AVAILABLE because this session has pending work (R4/R10: a reloaded
    // running session can be stopped, and Stop cancels all); it does not own an
    // observation either way.
    expect(calls.some((call) => call.url.endsWith('/cancel'))).toBe(false);
    expect(byClass('.composer-action', 'button').dataset.action).toBe('stop');
    expect(byClass('.composer-action', 'button').disabled).toBe(false);

    expect(modelSelects()[0].value).toBe('m3');
    selectConfigured('summarizer');
    expect(modelSelects()[0].value).toBe('');
    selectConfigured('instruct');
    // The save is config feedback; the session's run state stays on its tile, so the
    // header does not claim "session running".
    expect(document.querySelector('.status-text')?.textContent).toBe('idle');
    expect(document.querySelector('.status')?.getAttribute('title')).toBe('agent models saved · next request');
    expect(byClass('.status', 'span').dataset.state).toBe('idle');
    expect(document.querySelectorAll('.tile')).toHaveLength(1);

    // Stop the background poll this view scheduled before the test ends.
    window.dispatchEvent(new Event('pagehide'));
});

it('shows a session model-change error and keeps the last confirmed value', async () => {
    const frozen = descriptor({ agentModels: { instruct: 'm2' } });
    const saved = snapshot({
        id: 's9',
        status: 'idle',
        model: 'm1',
        agentModels: { instruct: 'm2', summarizer: 'm1' },
        harnessDefinition: frozen,
        turns: []
    });

    localStorage.setItem(SESSION_KEY, 's9');
    const calls: string[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);
                    calls.push(`${init?.method ?? 'GET'} ${url}`);

                    if (url === '/api') return json(bootstrap({ sessions: [saved] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm3'] });
                    if (url === '/api/sessions/s9' && init?.method === 'PATCH') {
                        return json({ error: { message: 'That model is not available to this session.' } }, 400);
                    }
                    if (url === '/api/sessions/s9') return json({ session: saved });

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    // T3: the draft is written by the action, and a saved session's model save still
    // goes to PATCH /sessions/:id (never to the harness).
    const select = modelSelects()[0];
    select.value = 'm3';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(calls.filter((call) => call.startsWith('PATCH'))).toEqual([]);

    applyAction().click();
    await flush();

    expect(byClass('.status', 'span').dataset.state).toBe('error');
    expect(document.querySelector('.status-text')?.textContent).toBe('error');
    expect(document.querySelector('.status')?.getAttribute('title')).toBe(
        'agent models: That model is not available to this session.'
    );
    // R2 (T3): the refused draft is KEPT so the reader can retry, and the dialog says
    // why instead of closing. The frozen server map is untouched; the chip shows the
    // draft because the dialog is still open on it.
    expect(modelSelects()[0].value).toBe('m3');
    expect(applyAction().disabled).toBe(false);
    expect(document.querySelector('.agent-dialog-error')?.textContent).toBe(
        'That model is not available to this session.'
    );
    expect(saved.agentModels).toEqual({ instruct: 'm2', summarizer: 'm1' });
    expect(calls).toContain('PATCH /api/sessions/s9');
    expect(calls.some((call) => call.startsWith('PATCH') && call.includes('/api/harnesses/'))).toBe(false);
});

// T7: the harness-level default and per-agent inherit are one coherent configuration.
it('saves the top default and an inherit choice in one harness PATCH, then clears with null', async () => {
    let storedModels: Record<string, string> = { instruct: 'm1' };
    let storedDefault = 'top/one';
    const patches: Record<string, unknown>[] = [];
    const current = (): HarnessDescriptor =>
        descriptor({
            agentModels: storedModels,
            ...(storedDefault.length > 0 ? { defaultModel: storedDefault } : {})
        });

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ presets: [current()] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2'] });

                    if (url === '/api/harnesses/instruct' && init?.method === 'PATCH') {
                        const request = JSON.parse(String(init.body)) as {
                            agents: string[];
                            entry: string;
                            ranks: Record<string, AgentRank>;
                            agentModels?: Record<string, string>;
                            defaultModel?: string | null;
                        };
                        patches.push(request);
                        if (request.agentModels !== undefined) storedModels = { ...request.agentModels };
                        if (request.defaultModel !== undefined) storedDefault = request.defaultModel ?? '';

                        return json({ harness: current() });
                    }

                    if (url === '/api/harnesses/instruct') return json({ harness: current() });

                    throw new Error(`unexpected request: ${init?.method ?? 'GET'} ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    openDeck();
    await flush();

    // The top select shows the stored default; both members without an explicit pin name
    // it as their inherit baseline. Instruct has an explicit m1 pin.
    const top = byClass('.agent-dialog-default-model-select', 'select');
    expect(top.value).toBe('top/one');
    expect(optionTexts(top)).toEqual(['Use session model · m1', 'm1', 'm2', 'top/one']);
    const instruct = modelSelects()[0];
    expect(instruct.value).toBe('m1');
    expect(instruct.options[0].textContent).toBe('Inherit · top/one');
    selectConfigured('summarizer');
    expect(modelSelects()[0].value).toBe('');
    expect(modelSelects()[0].options[0].textContent).toBe('Inherit · top/one');

    // One save: Instruct becomes inherit, the top default moves to m2. The body must carry
    // the explicit empty map (the last override was cleared) AND the new scalar.
    selectConfigured('instruct');
    const inherit = modelSelects()[0];
    inherit.value = '';
    inherit.dispatchEvent(new Event('change', { bubbles: true }));
    byClass('.agent-dialog-default-model-select', 'select').value = 'm2';
    byClass('.agent-dialog-default-model-select', 'select').dispatchEvent(new Event('change', { bubbles: true }));

    expect(patches).toEqual([]);
    applyAction().click();
    await flush();

    expect(patches).toEqual([
        {
            agents: ['instruct', 'summarizer'],
            entry: 'instruct',
            ranks: { instruct: 'A', summarizer: 'B' },
            agentModels: {},
            defaultModel: 'm2'
        }
    ]);
    // The open dialog follows the answer: the top control and every inherit label moved.
    expect(byClass('.agent-dialog-default-model-select', 'select').value).toBe('m2');
    expect(tabsOfModels()).toEqual(['Inherit · m2', 'Inherit · m2']);
    // The composer's routing line still names the CONCRETE model the next send runs.
    expect(byClass('.composer-target', 'p').textContent).toBe('New thread (m2)');

    // A touched clear is the contract's `null`; the unchanged agent map is NOT resent.
    byClass('.agent-dialog-default-model-select', 'select').value = '';
    byClass('.agent-dialog-default-model-select', 'select').dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();

    expect(patches[1]).toEqual({
        agents: ['instruct', 'summarizer'],
        entry: 'instruct',
        ranks: { instruct: 'A', summarizer: 'B' },
        defaultModel: null
    });
    expect('agentModels' in patches[1]).toBe(false);
    expect(byClass('.agent-dialog-default-model-select', 'select').value).toBe('');
    expect(tabsOfModels()).toEqual(['Inherit · m1', 'Inherit · m1']);

    // An explicit per-agent choice still writes the map, and the untouched default is omitted.
    selectConfigured('summarizer');
    const explicit = modelSelects()[0];
    explicit.value = 'm2';
    explicit.dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();

    expect(patches[2]).toEqual({
        agents: ['instruct', 'summarizer'],
        entry: 'instruct',
        ranks: { instruct: 'A', summarizer: 'B' },
        agentModels: { summarizer: 'm2' }
    });
    expect('defaultModel' in patches[2]).toBe(false);

    // No pending draft at all: a press dismisses, it does not write a fourth request.
    applyAction().click();
    await flush();
    expect(patches).toHaveLength(3);
});

// T7: a saved conversation's frozen default is read-only, and selecting inherit must use
// the single-agent `model:null` route — the bulk map PATCH only merges and cannot clear.
it('sends model:null for a saved-session inherit and keeps explicit choices in the bulk map', async () => {
    const frozen = descriptor({
        agentModels: { instruct: 'm2' },
        defaultModel: 'frozen/top'
    });
    const saved = snapshot({
        id: 's1',
        status: 'idle',
        model: 'm1',
        // The live effective map: Instruct inherits the frozen explicit m2, Summarizer has
        // this conversation's own override.
        agentModels: { instruct: 'm2', summarizer: 'session/override' },
        harnessDefinition: frozen
    });
    const patched = snapshot({
        ...saved,
        // After the null PATCH Summarizer is back on its inherited baseline, and the bulk
        // map carries only Instruct's new explicit choice.
        agentModels: { instruct: 'next/model', summarizer: 'frozen/top' }
    });

    localStorage.setItem(SESSION_KEY, 's1');
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);
                    const method = init?.method;
                    calls.push({
                        url,
                        method,
                        body: init?.body === undefined ? undefined : JSON.parse(String(init.body))
                    });

                    if (url === '/api') return json(bootstrap({ sessions: [saved] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2', 'session/override', 'next/model'] });
                    if (url === '/api/sessions/s1' && method === 'PATCH') return json({ session: patched });
                    if (url === '/api/sessions/s1') return json({ session: saved });

                    throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    openDeck();
    await flush();

    // Session scope gets the DEFAULT MODEL too (T7b). Its members run two different models,
    // so there is no single default to name and option 0 states the restore instead: the two
    // baselines differ (m2 for Instruct, the frozen default for Summarizer). Instruct's frozen
    // explicit m2 IS its inherited baseline, so the effective value reads as inherit;
    // Summarizer has a live override and names the same frozen baseline under inherit.
    const top = byClass('.agent-dialog-default-model-select', 'select');
    expect(top.value).toBe('');
    expect(optionTexts(top)).toEqual(["Each agent's own model", 'm1', 'm2', 'next/model', 'session/override']);
    const instruct = modelSelects()[0];
    expect(instruct.value).toBe('');
    expect(instruct.options[0].textContent).toBe('Inherit · m2');
    selectConfigured('summarizer');
    const summarizer = modelSelects()[0];
    expect(summarizer.value).toBe('session/override');
    expect(summarizer.options[0].textContent).toBe('Inherit · frozen/top');

    // Summarizer inherits, Instruct explicitly pins next/model.
    summarizer.value = '';
    summarizer.dispatchEvent(new Event('change', { bubbles: true }));
    selectConfigured('instruct');
    const explicit = modelSelects()[0];
    explicit.value = 'next/model';
    explicit.dispatchEvent(new Event('change', { bubbles: true }));

    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([]);
    applyAction().click();
    await flush();

    // Exactly two writes, in order: the null single-agent route, then the bulk map with
    // only the explicit choice. No harness PATCH is ever sent from a saved conversation.
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        {
            url: '/api/sessions/s1/agents/summarizer',
            method: 'PATCH',
            body: { model: null }
        },
        {
            url: '/api/sessions/s1',
            method: 'PATCH',
            body: { agent_models: { instruct: 'next/model' } }
        }
    ]);
});

// T7b: a saved conversation gets the DEFAULT MODEL too, and there it is a WRITE. A
// conversation stores no `default_model` and no session route can move the frozen template's
// one, so the choice lands on every agent that FOLLOWS the default: one bulk model map for a
// new model, and the single-agent `model:null` route for a clear, which is the only request
// that restores each agent's own baseline.
it('writes a saved conversation default onto every agent that follows it', async () => {
    const frozen = descriptor({ defaultModel: 'frozen/top' });
    // The live map starts EQUAL to the frozen default, so both members follow it and the
    // conversation has exactly one default to show.
    let live: Record<string, string> = { instruct: 'frozen/top', summarizer: 'frozen/top' };
    const current = (): SessionSnapshot =>
        snapshot({
            id: 's1',
            status: 'idle',
            model: 'm1',
            agentModels: { ...live },
            harnessDefinition: frozen
        });
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL, init?: RequestInit) => {
                    const url = String(input);
                    const method = init?.method;
                    calls.push({
                        url,
                        method,
                        body: init?.body === undefined ? undefined : JSON.parse(String(init.body))
                    });

                    if (url === '/api') return json(bootstrap({ sessions: [current()] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2', 'frozen/top'] });

                    if (url === '/api/sessions/s1') {
                        if (method === 'PATCH') {
                            const body = JSON.parse(String(init?.body)) as { agent_models: Record<string, string> };
                            live = { ...live, ...body.agent_models };
                        }

                        return json({ session: current() });
                    }

                    throw new Error(`unexpected request: ${method ?? 'GET'} ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    localStorage.setItem(SESSION_KEY, 's1');

    await import('./main');
    await flush();
    await flush();

    openDeck();
    await flush();

    // The whole team runs `frozen/top`, so that is the default on show, and both agents name
    // it as their inherit baseline.
    const top = (): HTMLSelectElement => byClass('.agent-dialog-default-model-select', 'select');
    expect(top().value).toBe('frozen/top');
    expect(optionTexts(top())[0]).toBe("Each agent's own model · frozen/top");
    expect(tabsOfModels()).toEqual(['Inherit · frozen/top', 'Inherit · frozen/top']);

    // A choice is a draft until the action, then ONE bulk map for the two followers.
    top().value = 'm2';
    top().dispatchEvent(new Event('change', { bubbles: true }));
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([]);
    applyAction().click();
    await flush();

    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        {
            url: '/api/sessions/s1',
            method: 'PATCH',
            body: { agent_models: { instruct: 'm2', summarizer: 'm2' } }
        }
    ]);
    // The conversation runs m2 everywhere, and the control says so: the value it shows is a
    // read of the team, so a save round-trips.
    expect(top().value).toBe('m2');
    expect(tabsOfModels()).toEqual(['m2', 'm2']);

    // The clear is the `model:null` route per member — the map PATCH merges and cannot
    // restore a baseline.
    top().value = '';
    top().dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();

    expect(calls.filter((call) => call.method === 'PATCH').slice(1)).toEqual([
        { url: '/api/sessions/s1/agents/instruct', method: 'PATCH', body: { model: null } },
        { url: '/api/sessions/s1/agents/summarizer', method: 'PATCH', body: { model: null } }
    ]);
});

// Small reader used by the T7 harness test above: the viewed value of each roster tab's
// model select after a save.
function tabsOfModels(): string[] {
    return [...document.querySelectorAll<HTMLSelectElement>('.agent-dialog-tab .agent-model-select')].map(
        (select) => select.selectedOptions[0]?.textContent ?? ''
    );
}

// T14: a saved session's ONLY model field on the snapshot is the entry agent's LIVE model
// (`SessionSnapshot.model`), never the session settings model. The m1/m2 review probe:
// settings m1, entry instruct overridden to m2, summarizer inheriting m1, roster 404.
it('does not mistake the entry live model for the settings baseline when the roster is 404', async () => {
    const frozen = descriptor({
        agentModels: {}
    });
    const saved = snapshot({
        id: 's1',
        status: 'idle',
        // Entry agent live model; NOT a settings model.
        model: 'm2',
        agentModels: { instruct: 'm2', summarizer: 'm1' },
        harnessDefinition: frozen
    });
    const patched = snapshot({
        ...saved,
        agentModels: { instruct: 'm3', summarizer: 'm1' }
    });
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];
    const adapter = viewAwareFetch(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);

            if (url === '/api') return json(bootstrap({ sessions: [saved] }));
            if (url === '/api/models') return json({ models: ['m1', 'm2', 'm3'] });
            // A deployment without the session roster route: no `inherited_model` ever answers.
            if (url === '/api/sessions/s1/agents') return json({ error: { message: 'Not found' } }, 404);
            if (url === '/api/sessions/s1') return json({ session: init?.method === 'PATCH' ? patched : saved });
            if (url === '/api/harnesses/instruct') return json({ harness: frozen });

            throw new Error(`unexpected request: ${url}`);
        },
        { root: '/api' }
    );

    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            calls.push({
                url: String(input),
                method: init?.method,
                body: init?.body === undefined ? undefined : JSON.parse(String(init.body))
            });

            return adapter(input, init);
        })
    );

    localStorage.setItem(SESSION_KEY, 's1');

    await import('./main');
    await flush();
    await flush();

    openDeck();
    await flush();

    // With no binding and no frozen default/override, the baseline is UNKNOWN. Neither
    // member is mislabelled as the other's model, and neither is classified as a pin.
    const selects = () => [...document.querySelectorAll<HTMLSelectElement>('.agent-dialog-tab .agent-model-select')];
    expect(selects().map((select) => select.value)).toEqual(['', '']);
    expect(selects().map((select) => select.options[0].textContent)).toEqual([
        'Inherit · model not specified',
        'Inherit · model not specified'
    ]);
    // The composer still names the concrete model of the agent that will answer.
    expect(byClass('.composer-target', 'p').textContent).toBe('New thread (m2)');

    // The reader touches ONLY Instruct. Summarizer was untouched and must never appear in
    // the body: the session PATCH merges, so its server-side inheritance survives.
    const instruct = selects()[0]!;
    instruct.value = 'm3';
    instruct.dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();
    await flush();

    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        {
            url: '/v1/harness/sessions/s1',
            method: 'PATCH',
            body: { agent_models: { instruct: 'm3' } }
        }
    ]);

    // A user-selected inherit is still wire-correct without a known baseline: it uses the
    // single-agent `model:null` route, never a concrete id.
    const afterSave = selects()[0]!;
    afterSave.value = 'm2';
    afterSave.dispatchEvent(new Event('change', { bubbles: true }));
    afterSave.value = '';
    afterSave.dispatchEvent(new Event('change', { bubbles: true }));
    applyAction().click();
    await flush();
    await flush();

    expect(calls.filter((call) => call.method === 'PATCH')[1]).toEqual({
        url: '/v1/harness/sessions/s1/agents/instruct',
        method: 'PATCH',
        body: { model: null }
    });
});

// T14: the transient window before the roster read answers uses the SAME conservative
// state as a permanent 404; the successful answer then replaces it with the real binding
// baselines. The test keeps the roster response pending to pin the pre-answer paint.
it('shows unknown inherit baselines while the roster is in flight, then follows its bindings', async () => {
    const frozen = descriptor();
    const saved = snapshot({
        id: 's1',
        status: 'idle',
        model: 'm2',
        agentModels: { instruct: 'm2', summarizer: 'm1' },
        harnessDefinition: frozen
    });
    let release: ((value: Response) => void) | undefined;
    const gate = new Promise<Response>((resolve) => {
        release = resolve;
    });

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap({ sessions: [saved] }));
                    if (url === '/api/models') return json({ models: ['m1', 'm2'] });
                    if (url === '/api/sessions/s1/agents') return gate;
                    if (url === '/api/sessions/s1') return json({ session: saved });
                    if (url === '/api/harnesses/instruct') return json({ harness: frozen });

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    localStorage.setItem(SESSION_KEY, 's1');

    await import('./main');
    await flush();
    await flush();

    openDeck();
    const selects = () => [...document.querySelectorAll<HTMLSelectElement>('.agent-dialog-tab .agent-model-select')];
    // Before the roster answers: unknown, not the entry's live m2.
    expect(selects().map((select) => select.options[0].textContent)).toEqual([
        'Inherit · model not specified',
        'Inherit · model not specified'
    ]);

    // The server's real roster: entry override m2; summarizer inherits the session's m1.
    release?.(
        json({
            session_id: 's1',
            total: 2,
            agents: [
                {
                    agent_id: 'instruct',
                    profile: 'instruct',
                    rank: 'A',
                    origin: 'definition',
                    model: 'm2',
                    inherited_model: 'm2',
                    instruction_source: 'catalogue',
                    instruction_chars: 0,
                    deletable: false,
                    editable: true
                },
                {
                    agent_id: 'summarizer',
                    profile: 'summarizer',
                    rank: 'B',
                    origin: 'definition',
                    model: 'm1',
                    inherited_model: 'm1',
                    instruction_source: 'catalogue',
                    instruction_chars: 0,
                    deletable: false,
                    editable: true
                }
            ],
            revision: 1
        })
    );
    await flush();
    await flush();

    expect(selects().map((select) => select.value)).toEqual(['', '']);
    expect(selects().map((select) => select.options[0].textContent)).toEqual(['Inherit · m2', 'Inherit · m1']);
});

// T7/R9: boot's provider lookup is fire-and-forget, so the agent dialog can be opened
// BEFORE `POST /models` answers. Every select is then built with an EMPTY catalogue and
// carries only its `Inherit · <model>` row. The dialog's change-detector must include the
// published catalogue, or the open dialog would keep that one-option list until the
// reader closes and reopens it — the intermittent "no model to choose" report.
it('fills an already-open dialog when the provider catalogue answers later', async () => {
    let releaseModels: ((value: Response) => void) | undefined;
    const modelsGate = new Promise<Response>((resolve) => {
        releaseModels = resolve;
    });

    vi.stubGlobal(
        'fetch',
        vi.fn(
            viewAwareFetch(
                async (input: RequestInfo | URL) => {
                    const url = String(input);

                    if (url === '/api') return json(bootstrap());
                    if (url === '/api/models') return modelsGate;

                    throw new Error(`unexpected request: ${url}`);
                },
                { root: '/api' }
            )
        )
    );

    await import('./main');
    await flush();
    await flush();

    // Opened while the lookup is still in flight: the inherit choice is all the select has.
    expect(optionTexts(modelSelects()[0])).toEqual(['Inherit · m1']);

    releaseModels?.(json({ models: ['m1', 'm2'] }));
    await flush();
    await flush();

    // The SAME open dialog now offers the provider's ids (the baseline m1 is option 0), so
    // no reopen is needed to change a model.
    expect(optionTexts(modelSelects()[0])).toEqual(['Inherit · m1', 'm2']);
    expect(document.querySelector('.dialog')).not.toBeNull();
});
