// The harness agent row: one tile per configured agent, a trailing add tile and
// the trusted agent picker.
//
// Product rules this component encodes (R2):
//   - the row replaces the old description wall; each tile shows exactly ONE
//     human-readable name (the display title, e.g. "Summarizer") instead of a
//     duplicated slug + title pair, and no rank badge word. Authority is conveyed by
//     the name colour (Rank A green, every other rank neutral, styles.css), by the
//     `data-rank` hook below, and by the rank readout the stepper carries, so the
//     control stays compact;
//   - the tiles form an OVERLAPPING CARD DECK: `[entry] ] ] ]`. One card is
//     "front" (fully visible, leftmost in the fan) and every other card shows only
//     its right-hand `--agent-deck-peek` strip, which is a dedicated
//     `.agent-handle` button carrying the agent's name vertically. CSS does the
//     geometry (`order: -1` + a negative left margin on the non-front tiles,
//     styles.css `.agent-tile`), so DOM order — and therefore the listitem order
//     `membersOf` returns — is untouched;
//   - the FRONT card only controls what is VIEWED. Clicking an exposed
//     strip fronts that card; it does NOT change any rank and never sends a team
//     PATCH (the caller's `onFront` is local UI state only). The front choice is
//     seeded from `front` and reported back so a rebuild (activity frame, model
//     PATCH) keeps the same card in front; a remembered name that is no longer a
//     member falls back to the entry agent. Fronting stays available while the team is
//     locked, because viewing a frozen agent's model is exactly when it is needed;
//   - RANK IS ASSIGNED PER MEMBER (R20). Each tile owns its own `.agent-rank`
//     stepper: `−`/`+` move THAT member one step of authority (`−` raises it toward
//     Rank A, `+` lowers it toward Rank Z) and call `onAssignRank(name, rank)` — no
//     global "make primary" press exists any more, because ANY number of members may
//     hold a rank, so two tiles can read Rank A at the same time and the row must
//     never imply a unique top agent. A member whose rank the definition does not
//     state shows the honest "rank not stated" readout and no stepper effect;
//   - ENTRY IS A SEPARATE, CLEARLY DISTINCT ACTION (R20). The `.agent-entry` press
//     makes THAT member the routing/seed agent for a new conversation — it is not an
//     authority claim and does not touch any rank — and the tile carries
//     `data-entry="true"` while it holds the role. Exactly one member is the entry
//     agent; any number may be Rank A. Promotion of the old primary is therefore gone:
//     the caller sends the complete `entry` + `ranks` pair it wants, and no demotion
//     of a former leader is implied. A hidden card's controls are out of the tab
//     order and covered by the deck, so operating one is deliberately two steps: front
//     the card, then press its control;
//   - the trailing `+` opens a picker of agents the SERVER advertises. Adding from the
//     row means choosing an existing agent: its default instruction is shown read-only
//     here as a preview, and the shared agent dialog (ui/agent-dialog.ts) is where the
//     instruction itself is edited (R4/R5);
//   - a member already in the team is visibly disabled in the picker, so a
//     duplicate cannot be added;
//   - removing a member is offered on every tile except the last one;
//   - every tile carries its own model dropdown (R9/R18) placed outside the name
//     button and the rank stepper. It is a bare select with no visible "model" label;
//     its accessible name still carries the agent. T7: option 0 is the INHERIT choice,
//     labelled `Inherit · <resolved model>` (the harness default draft, the session
//     binding baseline, or the settings model), and the provider catalogue follows
//     alphabetically. R2: a saved session's models are LIVE (main.ts PATCHes
//     /sessions/:id), so the control stays enabled there even though the team is frozen;
//     only a caller with no model data disables it.
//   - an active agent's tile carries `data-activity='active'` / `aria-busy` for the
//     rotating ring (ui/activity.ts, styles.css).
//
// R7: a locked team renders NO explanation and NO "New session" link. The frozen
// team is expressed by the disabled controls alone; starting a new conversation
// is the Sessions rail's own New session button (main.ts `newSession`), which is
// independent of this component. The former `.agent-lock` block, `lockReason` and
// `onNewSession` options are gone, so no caller can reintroduce the notice.
//
// The component is intentionally stateless about the TEAM: `main.ts` re-renders it
// from the descriptor after every server-confirmed change. Only the picker's open
// state, the R1 phone summary's open state (seeded from `expanded`, reported back
// through `onToggle`) and the deck's FRONT card (seeded from `front`, reported back
// through `onFront`) are local, and the two remembered states are owned by the
// caller so a rebuild cannot reset them mid-interaction.
//
// Cross-references:
//   - src/frontend/contract.ts — entry/ranks accessors and the rank ladder helpers
//   - src/frontend/main.ts — PATCH handling and the session lock (renderAgents)
//   - src/frontend/styles.css — `.agent-row`, `.agent-tile`, `.agent-picker`,
//     `.agent-rank*`, `.agent-entry`

import type { AgentRank } from '../../types';
import type { AgentDescriptor } from '../../server/protocol';
// Rank wording and stepping come from the one place that owns them, so a tile, a
// dialog tab and the create form can never spell a rank differently.
import { HIGHEST_RANK, LOWEST_RANK, isAgentRank, rankLabelOf, stepRank } from '../contract';
// Per-agent dropdowns show the catalogue alphabetically; the global dropdown in
// main.ts keeps provider order, so the helper is intentionally only used here.
import { sortModelIds } from './model-order';
// One reusable fixed-mask/rotor DOM pair for every agent card. The host's
// `data-activity` remains the only state written by activity repaints.
import { mountActivityRing } from './activity-ring';
// The row's drawn figures: @rightless/icons via the SVG STRING layer (`src/components/svg`),
// deep-imported so the package barrel's React layer never enters this framework-free
// bundle. Each constant is pure inner-SVG markup mounted with innerHTML into the decorative
// shell `createGlyphMark` builds (same construction as ./dialog.ts): `close` on the tile
// remove, `plus`/`minus` on the rank stepper, `chevronDown` on the summary disclosure.
import { ICON_CHEVRON_DOWN, ICON_CLOSE, ICON_MINUS, ICON_PLUS } from '@rightless/icons';

export type AgentRowOptions = {
    // Member names in display order (entry agent first); the entry agent is also
    // present in this list.
    members: readonly string[];
    // The ROUTING/seed agent of a new conversation. Separate from rank: it says
    // which member an unfocused submit opens, and it is not an authority claim.
    entry: string;
    // R20: the rank configured per member. A member this map omits states NO rank,
    // and the tile says so instead of inventing one.
    ranks: Readonly<Record<string, AgentRank>>;
    // Trusted agent library from GET /agents (or the boot fallback).
    agents: readonly AgentDescriptor[];
    // False while a run is in flight or while a saved session's frozen team is on
    // screen. The reason is conveyed by the disabled controls only: R7 removed the
    // visible lock notice and its New session link (the rail owns that action).
    editable: boolean;
    // Per-agent model dropdowns (R9). Every tile gets one, labelled for its own
    // agent and kept OUTSIDE the name button and the rank stepper, so choosing a
    // model can never also change a rank. Omitted only by callers that do not know
    // models.
    models?: AgentModelSelect;
    // Agent names whose tile should show the rotating activity ring. Read from the
    // live per-instance set, so a rebuild never loses a running agent.
    activity?: readonly string[];
    // R1 mobile disclosure: whether the card strip starts open inside the phone
    // summary. Omitted means collapsed, which is the phone default; the value is
    // re-applied on every rebuild the caller triggers.
    expanded?: boolean;
    // R1 mobile disclosure: reports the new open state so the caller can remember it
    // across rebuilds (main.ts keeps it in `agentsExpanded`). Optional for callers
    // that do not re-render.
    onToggle?: (open: boolean) => void;
    // The member whose card is FRONT (fully visible). Omitted means the entry agent.
    // This is view-only state: it changes no rank, moves no entry agent, and never
    // sends a PATCH. The caller re-applies it on every rebuild (main.ts `agentFront`)
    // so an activity repaint or a model PATCH cannot yank a viewed card back.
    front?: string;
    // Reports the newly fronted member so the caller can remember it. Fronting a
    // card always fires it, even while the team is locked (`editable: false`).
    onFront?: (name: string) => void;
    // R20: assigns ONE member's rank. Per member, never "the" top slot: the caller
    // receives the letter the reader moved THAT tile to.
    onAssignRank?: (name: string, rank: AgentRank) => void;
    // R20: makes ONE member the entry agent. Deliberately a different callback from
    // `onAssignRank`, because the two facts are independent.
    onSetEntry?: (name: string) => void;
    // Opens the configuration surface for a member (the shared agent dialog in the
    // app shell). Absent for a host with no dialog: the name press then only fronts
    // the card, which is still the correct focus hand-over.
    onConfigure?: (name: string) => void;
    onAdd: (name: string) => void;
    onRemove: (name: string) => void;
};

// Data for the model dropdown on each tile.
export type AgentModelSelect = {
    // Known model id per member. For an editable harness this is the override map
    // only (a missing member uses fallbackModel); for a frozen session it is the
    // server's effective map, so the id shown is the one the chat is running.
    models: Readonly<Record<string, string>>;
    // Provider catalogue ids, in the server's order. The per-agent dropdown sorts
    // a copy alphabetically (ui/model-order.ts); an override absent from the
    // catalogue is sorted in too, so a provider that stopped advertising it still
    // renders without changing the caller's array.
    catalogue: readonly string[];
    // The model a member uses when it has no override: the session/global model
    // for an editable harness, the frozen session model for a saved chat. T7: this is
    // the FALLBACK half of an inherit label — `defaultModel` (harness scope) or
    // `inheritedModels` (session scope) win when they are known.
    fallbackModel?: string;
    // T7 (harness scope): the harness-level `default_model` the dialog is currently
    // DRAFTING. A member with no explicit override resolves to this value (then to
    // `fallbackModel` when it is unset), and the inherit option is labelled with the
    // result. The dialog replaces this on every top-control change and rebuilds the
    // body, so all per-agent labels move immediately; the deck passes the stored value.
    //
    // T7b: a SAVED conversation also carries it, and there it is ONLY the DEFAULT MODEL
    // row's value (the model this conversation runs by default). It never feeds a per-agent
    // inherit label in session scope, because `session: true` makes every member resolve
    // against `inheritedModels` instead (see `createAgentModelSelect`).
    defaultModel?: string;
    // T7 (session scope): agent id -> the server's `SessionAgentBinding.inherited_model`.
    // This is the creation-time baseline a `model: null` patch restores (an explicit
    // frozen `agent_models` entry, otherwise the frozen harness default, otherwise the
    // session model). A member this map omits falls back to `defaultModel`/`fallbackModel`.
    inheritedModels?: Readonly<Record<string, string>>;
    // False when the team is locked: the select shows the effective frozen model
    // and cannot change it. R7: the lock is not explained in this component; the
    // Sessions rail's New session is the only route to an editable team.
    editable: boolean;
    // R2: true when this dropdown edits a SAVED session's live model map. It only
    // changes the tooltip's promise ("next request in this session" instead of
    // "future sessions"); the control's enabled state still comes from `editable`.
    session?: boolean;
    onChange?: (name: string, model: string) => void;
};

// T7: the prefix every no-override option carries. The internal value stays '' — a
// harness save DELETES that member's key, and a session save sends `model: null` —
// while the visible label names the concrete model the choice resolves to. The word
// "Inherit" is now the honest description of the action, and the model id after the
// separator is what a reader needs to decide whether the default is right.
const INHERIT_MODEL_PREFIX = 'Inherit · ';

// T7: the label of the DEFAULT MODEL row's unset option, per scope. Harness scope names the
// one model an unset default resolves to (the session/global model). A saved conversation has
// no writable session model, so clearing its default restores EACH agent's own
// `inherited_model` baseline, and the label says that rather than naming one model; the
// baseline is appended after the separator only when every member states the same one.
const USE_SESSION_MODEL_PREFIX = 'Use session model · ';
const EACH_AGENT_MODEL_LABEL = "Each agent's own model";

// Shown when no effective model is known (a blank setting before the server
// default arrives). The label still leads with "Inherit" (T7) so the choice is
// identifiable; the second half says the browser cannot name a model.
export const UNKNOWN_MODEL_LABEL = 'model not specified';

const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (className !== undefined) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
};

// The one drawing routine for this file's decorated figures: @rightless/icons markup in an
// SVG-namespace shell — aria-hidden and focusable=false keep every mark out of its
// control's accessible name and the tab order. One fresh node per use: every control owns
// its own button/summary. Sized by the `*-glyph` rules in styles.css (the characters they
// replaced were font-sized).
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const createGlyphMark = (content: string, className: string): SVGSVGElement => {
    const icon = document.createElementNS(SVG_NAMESPACE, 'svg');

    icon.setAttribute('class', className);
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    icon.innerHTML = content;

    return icon;
};

// Unique ids for `aria-controls`; a module counter is enough for one document.
let nextId = 0;

// Resolve agent metadata for a name. A descriptor can name an agent the picker
// does not know (an old saved session); the tile still renders instead of
// disappearing. The fallback title is a neutral word, NOT the slug: R3 keeps every
// raw agent id out of visible text, and `data-agent` still carries the id.
// Exported so the shared agent dialog (ui/agent-dialog.ts) renders instructions for
// the exact same descriptor set, with the same fallback for a member the catalogue
// no longer advertises (a saved session can name an agent the server dropped).
export const agentDetailsOf = (agents: readonly AgentDescriptor[], name: string): AgentDescriptor =>
    agents.find((agent) => agent.name === name) ?? {
        name,
        title: 'Agent',
        description: 'No details are available for this agent.',
        instruction: '',
        guidelines: []
    };

// The instruction an agent runs when NOTHING has been saved for it: the default
// composition the server itself sends (../agents/index.ts `agentInstruction`), which
// is the identity sentence plus one `Guidelines:` block of `- ` bullets in profile
// order, separated by a blank line. An agent with no guidelines is that sentence
// alone, and an agent the catalogue no longer advertises is the empty string.
//
// R4/R5: the shared agent dialog seeds its ONE editable instruction box with this, so
// the reader always edits the full prompt the agent actually runs — never a stripped
// "identity only" view that silently drops the shipped rules. It is a DEFAULT, not a
// locked reference: saving what the reader typed replaces it for that scope.
export const agentDefaultInstructionOf = (agent: AgentDescriptor | undefined): string => {
    // Blank bullets would render as stray `- ` lines inside the joined prompt, so an
    // empty guideline never survives — exactly the server's rule.
    const identity = (agent?.instruction ?? '').trim();
    const guidelines = (agent?.guidelines ?? [])
        .map((guideline) => guideline.trim())
        .filter((guideline) => guideline.length > 0);

    if (guidelines.length === 0) return identity;

    return `${identity}\n\nGuidelines:\n${guidelines.map((line) => `- ${line}`).join('\n')}`;
};

// The ONE visible label used by the agent picker: the server's display title.
// R3: the slug is an internal id, so a descriptor without a title (never one of the
// built-in profiles) falls back to a neutral word instead of exposing the id.
export const displayTitleOf = (agent: AgentDescriptor): string =>
    agent.title.trim().length > 0 ? agent.title : 'Agent';

// Read-only agent instruction reference (details/summary + instruction + guidelines).
//
// R4: this is INFORMATIONAL only — what the server advertises for this agent — and it
// is no longer rendered inside the agent dialog (which now has ONE editable box holding
// the full effective instruction). It stays here because the deck's pre-add picker uses
// it to answer "what would this agent do?" before anyone commits to adding it.
//
// `summary` defaults to the picker's neutral wording; a caller passes its own label so
// a collapsed entry is identifiable in a list of many agents. Keeping ONE builder means
// the picker markup/classes cannot drift, and `styles.css` already paints `.agent-detail*`.
export const createAgentPresetDetail = (agent: AgentDescriptor, summary = 'default instruction'): HTMLElement => {
    const detail = el('details', 'agent-detail');
    detail.append(el('summary', 'agent-detail-summary', summary));

    const body = el('div', 'agent-detail-body');
    body.append(
        el(
            'p',
            'agent-instruction',
            agent.instruction.length > 0
                ? agent.instruction
                : 'This server does not advertise a default instruction for this agent.'
        )
    );

    if (agent.guidelines.length > 0) {
        body.append(el('p', 'agent-detail-label', 'guidelines'));
        const list = el('ul', 'agent-guidelines');
        for (const guideline of agent.guidelines) list.append(el('li', 'agent-guideline', guideline));
        body.append(list);
    }

    detail.append(body);
    return detail;
};

// One tile's model dropdown. T7: the first option (value '') is the INHERIT choice
// and is labelled `Inherit · <resolved model>`:
//
//   1. the baseline the choice really resolves to — for a saved session that is the
//      server's `inherited_model` for THIS member, or the frozen definition's explicit
//      override/default before that read answers; the session settings model is NOT
//      recoverable from `SessionSnapshot.model` (the entry agent's live model), so it is
//      only ever reflected through `inherited_model`. For a harness it is the current
//      top-default DRAFT, falling back to the session/global model. An unknown baseline
//      reads `Inherit · model not specified` rather than inventing an id;
//   2. every id the provider advertises, alphabetically (ui/model-order.ts), so
//      the same model sits in the same place on every tile. The baseline's own id is
//      DEDUPED from the catalogue because option 0 already names it; an explicit pin
//      at that id is re-added below when the member's stored override is that id;
//   3. the member's current id when it is not in the catalogue (a stale override or a
//      frozen session's effective model), sorted into place like any other id.
//
// The internal value is always '' for inherit. For a harness the save deletes that
// agent's `agent_models` key; for a session it sends `{ model: null }` through the
// single-agent route, which restores the baseline. Never send the literal "inherit".
//
// The visible control is just the select; its accessible name carries the agent,
// so a screen reader announces "Model for Summarizer" without adding a visible
// MODEL label above it.
// The select itself is exported so the compact composer control can reuse the
// EXACT option rules instead of maintaining a second copy.
export const createAgentModelSelect = (name: string, title: string, models: AgentModelSelect): HTMLSelectElement => {
    const select = el('select', 'agent-model-select field-select');
    select.setAttribute('aria-label', `Model for ${title}`);

    // The resolved baseline for THIS member. Session scope prefers the binding's own
    // `inherited_model` (the exact value a null patch restores), then the frozen
    // default; harness scope prefers the top-default draft. A blank answer falls to the
    // caller's fallback and finally to the honest unknown wording.
    const fallback = models.fallbackModel?.trim() ?? '';
    const inherited = models.session === true ? (models.inheritedModels?.[name]?.trim() ?? '') : '';
    const drafted = models.session === true ? '' : (models.defaultModel?.trim() ?? '');
    const baseline = inherited.length > 0 ? inherited : drafted.length > 0 ? drafted : fallback;

    // The inherit option. Its value is '' (main.ts maps that to "delete the override"
    // / "send model:null"); its LABEL names the concrete model it resolves to.
    const inheritOption = el(
        'option',
        undefined,
        `${INHERIT_MODEL_PREFIX}${baseline.length > 0 ? baseline : UNKNOWN_MODEL_LABEL}`
    );
    inheritOption.value = '';
    select.append(inheritOption);

    const current = (models.models[name] ?? '').trim();
    // Session scope: the live snapshot map is EFFECTIVE, so a value equal to this member's
    // inherited baseline is not an override and must read as the inherit option. The
    // session routes cannot distinguish "pin the baseline" from "inherit" afterwards, so
    // that duplicate is left to option 0. Harness scope keeps an explicit id equal to the
    // current default as a real pin (the default can move), and it is re-added below if
    // the catalogue's copy was filtered out.
    const sessionBaseline = models.session === true ? baseline : '';
    const explicit = models.session === true ? current.length > 0 && current !== sessionBaseline : current.length > 0;
    // Catalogue entries; exact equality keeps ids that differ only by case (providers
    // can list both) as distinct choices. The BASELINE id is represented by option 0, so
    // the catalogue's copy is skipped: two options resolving to the same model would make
    // the inherit label ambiguous. An explicit pin at that id is re-added by `needsCurrent`.
    const catalogue = models.catalogue.filter(
        (id) => id.length > 0 && id !== baseline && !(models.session === true && id === sessionBaseline)
    );
    // Add the current override only when the catalogue omits it.
    const needsCurrent = explicit && !catalogue.includes(current);
    const ids = sortModelIds(needsCurrent ? [...catalogue, current] : catalogue);

    for (const id of ids) {
        const option = el('option', undefined, id);
        option.value = id;
        select.append(option);
    }

    // Select the explicit stored override when it is a real override; otherwise the
    // inherit option. Session scope treats an effective value equal to the binding
    // baseline as inherit (the bulk route cannot clear it anyway).
    select.value = explicit ? current : '';
    select.disabled = !models.editable || models.onChange === undefined;
    select.title = models.editable
        ? models.onChange === undefined
            ? 'Model editing is unavailable.'
            : models.session === true
              ? `Model for ${title}. Applies to the next request in this session.`
              : `Model for ${title}. Applies to future sessions.`
        : 'This chat keeps the models it started with; start a new session to change them.';

    select.addEventListener('change', () => {
        if (!models.editable) return;
        models.onChange?.(name, select.value);
    });

    return select;
};

// T7: the DEFAULT MODEL control that sits above the tab strip. Harness scope edits the
// harness-level `default_model` as a DRAFT (main.ts writes it in the same harness PATCH as
// the agent overrides). T7b: a SAVED CONVERSATION gets the same control, and there it edits
// the model every agent WITHOUT its own choice runs in this conversation — main.ts writes it
// as that agent's model for exactly the members following the default, because no session
// route can move the frozen template's baseline. The unset option is option 0 with value ''
// — clearing is a real, explicit choice; `null` is what reaches the harness wire, and a
// `model: null` per member reaches the session one. Every catalogue id is listed (including
// the fallback's own id), because pinning the default is different from following it.
export type AgentDefaultModelSelect = {
    value: string;
    catalogue: readonly string[];
    // The model the unset choice resolves to; '' means unknown. Harness scope: the
    // session/global model. Session scope: the ONE baseline every member's binding states,
    // which is what a clear restores; '' when the members' baselines differ, and the label
    // then names the action instead of a model.
    fallbackModel?: string;
    // True when the control edits a SAVED conversation rather than the harness template.
    // It changes the wording of the unset choice and of the tooltip; the enabled state
    // still comes from `editable`.
    session?: boolean;
    editable: boolean;
    onChange?: (value: string) => void;
};

export const createDefaultModelSelect = (options: AgentDefaultModelSelect): HTMLSelectElement => {
    // `field-input` is the shared frame (background, border, mono text) the app's fields and
    // selects carry, the dialog's prefix-role select among them: `field-select` alone only
    // sets the cursor, and an unframed native select paints its own light box inside this dark
    // sheet. (The per-agent chip select is the deliberate exception — `.agent-model-select`
    // paints its own compact frame in styles.css.)
    const select = el('select', 'agent-dialog-default-model-select field-input field-select');
    select.setAttribute('aria-label', 'Default model');

    const fallback = options.fallbackModel?.trim() ?? '';
    const isSession = options.session === true;
    // Harness scope always names a model (the honest "not specified" when it cannot); a
    // saved conversation whose members' baselines differ states the action alone.
    const unsetLabel = isSession
        ? fallback.length > 0
            ? `${EACH_AGENT_MODEL_LABEL} · ${fallback}`
            : EACH_AGENT_MODEL_LABEL
        : `${USE_SESSION_MODEL_PREFIX}${fallback.length > 0 ? fallback : UNKNOWN_MODEL_LABEL}`;
    const unset = el('option', undefined, unsetLabel);
    unset.value = '';
    select.append(unset);

    const current = options.value.trim();
    const catalogue = options.catalogue.filter((id) => id.length > 0);
    const needsCurrent = current.length > 0 && !catalogue.includes(current);
    const ids = sortModelIds(needsCurrent ? [...catalogue, current] : catalogue);

    for (const id of ids) {
        const option = el('option', undefined, id);
        option.value = id;
        select.append(option);
    }

    // The stored default wins when it names a model; an unset definition selects the
    // explicit "Use session model" choice rather than inventing an id.
    select.value = current;
    select.disabled = !options.editable || options.onChange === undefined;
    select.title = options.editable
        ? options.onChange === undefined
            ? 'Default model editing is unavailable.'
            : isSession
              ? 'The model every agent without its own choice runs. Saving sets it for each agent that follows this default in this conversation.'
              : 'The model every agent without an explicit model inherits. Saved on this harness template for new sessions.'
        : 'Default model cannot be changed here.';

    select.addEventListener('change', () => {
        if (!options.editable) return;
        options.onChange?.(select.value);
    });

    return select;
};

// The deck's per-tile wrapper. A plain container, not a <label>: there is no
// visible label text to click, and the select carries the agent in its aria-label.
const modelSelectFor = (name: string, title: string, models: AgentModelSelect): HTMLElement => {
    const row = el('div', 'agent-model');
    row.append(createAgentModelSelect(name, title, models));
    return row;
};

export const createAgentRow = (options: AgentRowOptions): HTMLElement => {
    // `ranks` is required by the type — the shell always passes the map it read from the card, empty
    // when the definition states no rank — but it is normalised ONCE here so a caller that knows no
    // ranks renders honest "rank not stated" tiles instead of throwing on `undefined[...]` inside the
    // tile body. This is not a default rank: nothing is inferred, the letter simply stays unstated.
    if (options.ranks === undefined) options.ranks = {};
    const wrapper = el('div', 'agent-row-wrap');

    const row = el('div', 'agent-row');
    row.setAttribute('role', 'list');
    row.setAttribute('aria-label', 'Agent team');

    const pickerId = `agent-picker-${++nextId}`;

    // R1: one-line summary that owns the phone disclosure. The card strip is tall
    // (name row + model select per agent) and scrolls horizontally, which costs a
    // large slice of a 375px screen; on a phone it therefore starts behind this
    // summary. The control is display:none outside the 860px block (styles.css), so
    // desktop/tablet keep the always-visible cards and the add tile.
    //
    // The summary is a real button: its text ("Instruct · 2 agents") is the
    // accessible name, `aria-expanded` reports the state, and `aria-controls` points
    // at the card row it reveals.
    const teamId = `agent-team-${++nextId}`;
    row.id = teamId;

    const teamLabel = displayTitleOf(agentDetailsOf(options.agents, options.entry));
    const summary = el('button', 'agent-summary');
    summary.type = 'button';
    summary.setAttribute('aria-controls', teamId);
    summary.setAttribute('aria-expanded', options.expanded === true ? 'true' : 'false');
    // T5d: the `▾` character became the @rightless/icons `chevronDown` glyph. The class
    // stays on the drawn svg so the open-state rotate rule in styles.css keeps working on
    // it; aria-hidden comes from the factory (the span carried it by hand).
    const summaryChevron = createGlyphMark(ICON_CHEVRON_DOWN, 'agent-summary-icon');
    summary.append(
        el('span', 'agent-summary-label', teamLabel),
        el('span', 'agent-summary-meta', `${options.members.length} agent${options.members.length === 1 ? '' : 's'}`),
        summaryChevron
    );

    // The wrapper carries `data-open` only while expanded; the phone stylesheet hides
    // `.agent-row` without it. Deleting the attribute (rather than writing 'false')
    // keeps the collapsed default free of a styleable state.
    let expanded = options.expanded === true;
    const paintExpanded = (): void => {
        if (expanded) wrapper.dataset.open = 'true';
        else delete wrapper.dataset.open;
        summary.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    };
    paintExpanded();

    summary.addEventListener('click', () => {
        expanded = !expanded;
        paintExpanded();
        options.onToggle?.(expanded);
    });

    const picker = el('div', 'agent-picker');
    picker.id = pickerId;
    picker.hidden = true;
    // A disclosure, not a modal: the rest of the page stays operable.
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', 'Add an existing agent');
    picker.append(el('p', 'agent-picker-hint', 'Choose an existing agent. You can edit its instruction after adding.'));

    const addButton = el('button', 'agent-add');
    addButton.type = 'button';
    // T5d: the `+` character became the @rightless/icons `plus` glyph; the accessible
    // name stays the button's own `aria-label` (set below).
    addButton.append(createGlyphMark(ICON_PLUS, 'agent-add-glyph'));
    addButton.setAttribute('aria-label', 'Add an agent');
    addButton.setAttribute('aria-expanded', 'false');
    addButton.setAttribute('aria-controls', pickerId);
    addButton.title = options.editable ? 'Add an agent' : 'The agent team is locked.';
    addButton.disabled = !options.editable;

    const setPickerOpen = (open: boolean): void => {
        picker.hidden = !open;
        addButton.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) picker.querySelector<HTMLButtonElement>('.agent-option-add:not(:disabled)')?.focus();
    };

    addButton.addEventListener('click', () => {
        if (!options.editable) return;
        setPickerOpen(picker.hidden === true);
    });

    // One button per advertised agent. Already-added agents stay visible (so the
    // team is understandable) but cannot be added twice.
    for (const agent of options.agents) {
        const member = options.members.includes(agent.name);
        const option = el('div', 'agent-option');
        option.dataset.agent = agent.name;
        if (member) option.dataset.state = 'member';

        const choose = el('button', 'agent-option-add');
        choose.type = 'button';
        choose.disabled = !options.editable || member;
        // R3/R5: ONE visible line per agent — the server's single-word display
        // title. The slug (`agent.name`) is an INTERNAL id: it stays on the option's
        // `data-agent` for the add callback/tests but is never rendered. A descriptor
        // with no title (the built-in profiles always send one) falls back to a
        // neutral word rather than leaking the id into the picker.
        choose.append(
            el('span', 'agent-option-title', displayTitleOf(agent)),
            el('span', 'agent-option-description', agent.description),
            el('span', 'agent-option-state', member ? 'already in team' : 'add')
        );
        choose.addEventListener('click', () => {
            if (!options.editable || member) return;
            options.onAdd(agent.name);
            setPickerOpen(false);
        });

        option.append(choose, createAgentPresetDetail(agent));
        picker.append(option);
    }

    if (options.agents.length === 0) {
        picker.append(el('p', 'agent-picker-hint', 'The server did not advertise any agents.'));
    }

    // Member tiles. The whole card is not a button (a remove control and a model
    // dropdown live inside it), so the button that picks the agent to talk to and the remove
    // button are siblings inside the top row.
    const active = new Set(options.activity ?? []);

    // Everything the front paint needs per tile, collected while building so the
    // paint never has to query the DOM again. `controls` is every focusable control
    // the card owns (name press, entry press, the two rank steps, remove, model
    // select) — a hidden card has to take ALL of them out of the tab order, not only
    // the ones it had before ranks existed.
    type DeckEntry = {
        name: string;
        tile: HTMLElement;
        main: HTMLButtonElement;
        remove: HTMLButtonElement;
        select: HTMLSelectElement | null;
        handle: HTMLButtonElement;
        controls: HTMLElement[];
    };
    const deck: DeckEntry[] = [];

    // -----------------------------------------------------------------------
    // Deck front card (declared before the loop so the handle handlers close over
    // already-initialised bindings)
    // -----------------------------------------------------------------------
    // Conservative resolution: an omitted (or remembered-but-removed) name falls
    // back to the entry agent, so the deck always has exactly one fully visible card.
    // This is the graceful fallback for R2's "selected member was removed" case;
    // the caller's stale name is simply ignored and can never blank the deck.
    let frontName =
        options.front !== undefined && options.members.includes(options.front) ? options.front : options.entry;

    // Paint the whole deck from `frontName`. CSS does the geometry purely from
    // `data-front` (styles.css `.agent-tile[data-front='true']` gets `order: -1`
    // plus the top z-index, the others get the negative left margin), which keeps
    // DOM order — and therefore the listitem order membersOf returns — unchanged.
    //
    // `focusCard` is used after a handle press: that handle becomes hidden, so
    // focus is moved INSIDE the newly fronted card instead of being dropped to
    // <body> (which would restart the Tab sequence at the top of the page). The
    // target has to be focusable, and not every card has an enabled control: a
    // frozen session keeps models live but disables promotion, and a run in flight
    // disables every card control. See the focus branch at the end for the order.
    const paintFront = (focusCard = false): void => {
        // Visual order = the front card first, then the rest in list order (this is
        // exactly what `order: -1` gives the browser). Each card must paint ABOVE
        // the card to its right, because that neighbour's body overlaps the strip
        // this card exposes; without the rank, a later sibling would cover an
        // earlier card's strip and clicks there would land on the neighbour's
        // promotion button. `--agent-deck-z` carries that rank into styles.css (the
        // only dynamic value the component styles inline).
        const visual = [frontName, ...deck.map((entry) => entry.name).filter((name) => name !== frontName)];
        const rank = new Map(visual.map((name, index) => [name, deck.length - index]));

        for (const entry of deck) {
            const isFront = entry.name === frontName;
            if (isFront) entry.tile.dataset.front = 'true';
            else delete entry.tile.dataset.front;
            // The tile only ever carries a tabindex while it serves as the
            // programmatic-only focus target of the front card (run in flight). Once
            // another card is front, drop the marker so no stale focusable tile is
            // left behind in the deck.
            if (!isFront) entry.tile.removeAttribute('tabindex');
            entry.tile.style.setProperty('--agent-deck-z', String(rank.get(entry.name) ?? 1));

            // A card in front offers no handle (it is fully visible, so there is
            // nothing to reveal) and owns the only tabbable controls. A hidden
            // card keeps its controls in the DOM so the rank/entry/remove/model
            // handlers are unchanged, but takes them out of the tab order: they are
            // covered by the front card and its strip. They are deliberately NOT
            // `aria-hidden`: hiding them would also remove the only description of
            // a member's rank, model or remove control from a screen reader, and the
            // strips already give AT a way to bring that card forward.
            entry.handle.hidden = isFront;
            for (const control of entry.controls) {
                if (isFront) control.removeAttribute('tabindex');
                else control.tabIndex = -1;
            }
        }

        // Focus hand-over after fronting, in preference order, always landing INSIDE
        // the fronted card and never on <body>:
        //   1. the name press — the normal case (editable team); it is the
        //      card's main control, so Enter/Space works from there;
        //   2. else the model select, when it is live — a frozen session disables the
        //      team controls but NOT the model map (R2), so the card still has a real
        //      enabled control to receive focus;
        //   3. else the tile itself at tabindex=-1 — a run in flight disables every
        //      card control. -1 is programmatic focus only, so it adds NO tab stop
        //      (R3) and the tab order of the row is unchanged.
        if (focusCard) {
            const front = deck.find((entry) => entry.name === frontName);
            if (front !== undefined) {
                const liveSelect = front.select !== null && !front.select.disabled ? front.select : null;

                if (!front.main.disabled) {
                    front.tile.removeAttribute('tabindex');
                    front.main.focus();
                } else if (liveSelect !== null) {
                    front.tile.removeAttribute('tabindex');
                    liveSelect.focus();
                } else {
                    front.tile.tabIndex = -1;
                    front.tile.focus();
                }
            }
        }
    };

    // The rank readout + stepper for ONE member (R20). This is the whole rank UI:
    // per member, independent of every other tile, so two tiles can read Rank A at
    // once and neither one is "the" top agent.
    //   - `−` moves the member one step HIGHER in authority (Rank D → Rank C);
    //   - `+` moves it one step LOWER (Rank C → Rank D);
    //   - the readout states the rank the member actually holds, or the honest
    //     "rank not stated" when the definition gives it none. A member with no
    //     stated rank still gets the stepper, because assigning one is exactly how
    //     that gap is closed (`stepRank` starts from Rank A for an unknown rank).
    const rankRowFor = (name: string, label: string): HTMLElement => {
        const stated = isAgentRank(options.ranks[name]) ? options.ranks[name] : undefined;
        const row = el('div', 'agent-rank');
        // The hook a test/inspector reads for THIS member's rank. Absent, not
        // guessed, when the definition states none (styles.css `[data-rank='A']`
        // paints the Rank A identity colour).
        if (stated !== undefined) row.dataset.rank = stated;

        // T5d: the `−`/`+` characters became the @rightless/icons `minus`/`plus` glyphs —
        // same visual mapping as before (raise steps toward A with the minus figure, lower
        // steps toward the bottom with the plus), and the accessible names below still say
        // exactly what each press does.
        const raise = el('button', 'agent-rank-step agent-rank-raise');
        raise.type = 'button';
        raise.append(createGlyphMark(ICON_MINUS, 'agent-rank-step-glyph'));
        const lower = el('button', 'agent-rank-step agent-rank-lower');
        lower.type = 'button';
        lower.append(createGlyphMark(ICON_PLUS, 'agent-rank-step-glyph'));

        // `stepRank(rank, -1)` = one step up in authority, `+1` = one step down. The
        // target is named in the accessible name so the press states its effect
        // before it is taken, and a clamp at either end of the ladder is stated too.
        const nextRaise = stepRank(stated, -1);
        const nextLower = stepRank(stated, 1);
        // The clamp reads the canonical ladder ends (./contract.ts `HIGHEST_RANK`/
        // `LOWEST_RANK`), so this surface cannot disagree with the kernel about where the
        // ladder stops.
        const atTop = stated === undefined ? false : stated === HIGHEST_RANK;
        const atBottom = stated === undefined ? false : stated === LOWEST_RANK;

        raise.setAttribute('aria-label', `Raise ${label} to ${rankLabelOf(nextRaise)}`);
        lower.setAttribute('aria-label', `Lower ${label} to ${rankLabelOf(nextLower)}`);
        raise.title = atTop
            ? `${rankLabelOf(HIGHEST_RANK)} is the highest rank.`
            : `Move ${label} one step up in authority, to ${rankLabelOf(nextRaise)}.`;
        lower.title = atBottom
            ? `${rankLabelOf(LOWEST_RANK)} is the lowest rank.`
            : `Move ${label} one step down in authority, to ${rankLabelOf(nextLower)}.`;
        // A member already at the top cannot be raised further, and the disabled
        // control says so rather than pressing into a no-op.
        raise.disabled = !options.editable || options.onAssignRank === undefined || atTop;
        lower.disabled = !options.editable || options.onAssignRank === undefined || atBottom;

        raise.addEventListener('click', () => {
            if (raise.disabled) return;
            options.onAssignRank?.(name, nextRaise);
        });
        lower.addEventListener('click', () => {
            if (lower.disabled) return;
            options.onAssignRank?.(name, nextLower);
        });

        // The readout is a labelled control group, not a decoration: a screen reader
        // gets the agent plus its rank in one stop. The RANK hook lives on the row
        // (`row.dataset.rank` above), so the readout itself carries no state.
        //
        // WHY THE UNSHORTENED HONESTY MATTERS: an unranked member is not "unsorted" — the
        // definition states no letter for it, and the runtime follows from that: nobody can
        // reach it with `delegate`, and it cannot delegate either (../shared/harness-api.ts
        // `HarnessCard.ranks`). The tooltip says so, because the stepper invites a press and
        // the reader should know what assigning a letter actually unlocks.
        const value = el('span', 'agent-rank-value', stated === undefined ? 'rank not stated' : rankLabelOf(stated));

        value.title =
            stated === undefined
                ? 'This member has no rank, so no agent can delegate to it and it cannot delegate either. Assign a letter to change that.'
                : `${displayTitleOf(agentDetailsOf(options.agents, name))} may delegate only to a member at a strictly lower rank.`;

        row.append(raise, value, lower);

        return row;
    };

    // The separate ENTRY control (R20). Distinct from the rank stepper on purpose:
    // the entry agent is the one a new conversation opens with, and making a member
    // the entry agent changes NO rank and no authority.
    const entryActionFor = (name: string, label: string): HTMLElement => {
        const isEntry = name === options.entry;
        const button = el('button', 'agent-entry', isEntry ? 'entry' : 'set entry');
        button.type = 'button';
        button.dataset.agent = name;
        // The tile-level hook is set by the caller's loop (styles.css keys the entry
        // outline off `.agent-tile[data-entry='true']`); the button only states the
        // toggle itself.
        button.setAttribute('aria-pressed', isEntry ? 'true' : 'false');
        button.setAttribute('aria-label', `${isEntry ? 'Entry agent' : `Make ${label} the entry agent`}`);
        button.title = isEntry
            ? // Naming what the entry role DOES (and does not) claim is the whole
              // point: it is routing, not authority, and it says nothing about rank.
              `${label} is the entry agent: a new conversation starts with it. This is routing, not rank.`
            : options.onSetEntry === undefined
              ? 'Choosing the entry agent is not available here.'
              : `Make ${label} the entry agent, so a new conversation starts with it. Its rank does not change.`;
        button.disabled = !options.editable || options.onSetEntry === undefined || isEntry;
        button.addEventListener('click', () => {
            if (button.disabled) return;
            options.onSetEntry?.(name);
        });

        return button;
    };

    for (const name of options.members) {
        const agent = agentDetailsOf(options.agents, name);
        const tile = el('article', 'agent-tile');
        tile.dataset.agent = name;
        // R20 hooks, both per member: `data-rank` is the authority ladder letter
        // (absent when the definition states none) and `data-entry` marks the one
        // routing agent. Neither is a "primary"/"secondary" state. styles.css colours the
        // ENTRY tile (`.agent-tile[data-entry='true']`, the one member a conversation
        // starts from — a UNIQUE member, so a single-highlight rule is honest); it does
        // NOT colour by rank, because any number of members share a letter and a shared
        // colour would read as "the top agent" all over again.
        const tileRank = isAgentRank(options.ranks[name]) ? options.ranks[name] : undefined;
        if (tileRank !== undefined) tile.dataset.rank = tileRank;
        if (name === options.entry) tile.dataset.entry = 'true';
        tile.setAttribute('role', 'listitem');

        // Activity is per agent and read from the live set passed by main.ts.
        // `aria-busy` is the assistive signal; the ring is decoration on top.
        if (active.has(name)) {
            tile.dataset.activity = 'active';
            tile.setAttribute('aria-busy', 'true');
        }

        const main = el('button', 'agent-main');
        main.type = 'button';
        main.disabled = !options.editable;
        // Exactly one human-readable name (the display title). The slug is kept in
        // `data-agent` for the callbacks and tests but is never displayed, so a
        // tile reads "Summarizer", not "summarizer" + "Summarizer". An unknown
        // descriptor (see agentDetailsOf) or an empty title reads a neutral word (R3).
        const label = displayTitleOf(agent);

        // The press is a VIEW/inspection action, never a promotion: R20 removed the
        // single "make primary" press, so the name button opens that member's
        // configuration when the host has one and otherwise just fronts the card.
        main.setAttribute(
            'aria-label',
            `Configure ${label} · ${tileRank === undefined ? 'rank not stated' : rankLabelOf(tileRank)}`
        );
        main.title =
            options.onConfigure === undefined
                ? `View ${label}. Rank and entry are set with the controls on this card.`
                : `Open ${label}’s configuration. Rank and entry are set with the controls on this card.`;

        main.append(el('span', 'agent-tile-name', label));
        main.addEventListener('click', () => {
            if (!options.editable) return;
            if (options.onConfigure !== undefined) {
                options.onConfigure(name);
                return;
            }

            // No dialog in this host: pressing the name brings the card fully into
            // view, which is the only promise the control can keep here.
            if (frontName !== name) {
                frontName = name;
                paintFront(true);
                options.onFront?.(name);
            }
        });

        const remove = el('button', 'agent-remove');
        remove.type = 'button';
        // The @rightless/icons `close` glyph (two diagonal strokes) replaces the `×` text
        // glyph: DISMISS/CLEAR semantics on a per-tile remove, same shell-plus-innerHTML
        // construction as ./dialog.ts. The accessible name stays on the button's
        // `aria-label`; the mark is decoration (aria-hidden, out of the tab order). Sized
        // by the `.agent-remove-glyph` rule in styles.css.
        remove.append(createGlyphMark(ICON_CLOSE, 'agent-remove-glyph'));
        remove.setAttribute('aria-label', `Remove ${label}`);
        // The last agent is the entry point: removing it would leave nothing to
        // run, so it is disabled rather than silently rejected.
        remove.disabled = !options.editable || options.members.length <= 1;
        remove.title = options.members.length <= 1 ? 'A harness needs at least one agent.' : `Remove ${label}`;
        remove.addEventListener('click', () => {
            if (!options.editable || options.members.length <= 1) return;
            options.onRemove(name);
        });

        const top = el('div', 'agent-tile-top');
        const rankRow = rankRowFor(name, label);
        const entryButton = entryActionFor(name, label);
        top.append(main, entryButton, remove);

        // The model dropdown is a sibling of the rank stepper, never inside
        // it: changing a model must not also move the member's rank.
        const model = modelSelectFor(
            name,
            label,
            options.models ?? {
                models: {},
                catalogue: [],
                editable: false
            }
        );

        // The deck's exposed right edge: the ONLY interactive part of a hidden
        // card, so it is a dedicated button. It deliberately contains neither the
        // remove control nor the model select (a mis-click must not delete an agent
        // or open a native select), and it is never disabled by the team lock
        // because viewing a frozen agent's model is exactly when it is needed (R2).
        // styles.css positions it over the card's right `--agent-deck-peek` strip.
        const handle = el('button', 'agent-handle');
        handle.type = 'button';
        handle.dataset.agent = name;
        handle.setAttribute('aria-label', `View ${label}`);
        handle.title = `View ${label}`;
        handle.append(el('span', 'agent-handle-name', label));
        handle.addEventListener('click', () => {
            if (frontName === name) return;
            frontName = name;
            paintFront(true);
            // Local UI state only: the caller remembers it for the next rebuild and
            // must NOT turn this into a team PATCH (R2).
            options.onFront?.(name);
        });

        tile.append(top, rankRow, model, handle);
        // The activity ring is host-mounted decoration, not imperative state:
        // CSS reveals/grades it from the tile's existing `data-activity`.
        mountActivityRing(tile);
        row.append(tile);

        // The select is the only control whose tab stop matters inside the model
        // row; the wrapper carries no focusable element. The rank row's two steps
        // and the entry press ARE focusable, so they join the list the front paint
        // parks out of the tab order on a hidden card.
        const select = model.querySelector<HTMLSelectElement>('select');

        deck.push({
            name,
            tile,
            main,
            remove,
            select,
            handle,
            controls: [
                main,
                entryButton,
                remove,
                ...Array.from(rankRow.querySelectorAll('button')),
                ...(select === null ? [] : [select])
            ]
        });
    }

    // Initial paint: the entry agent's card is front unless the caller remembered
    // another card, and no focus is stolen on page paint.
    paintFront();

    row.append(addButton);
    wrapper.append(summary, row, picker);

    // R7: no lock notice and no "New session" link here. A frozen team is only
    // visible through its disabled controls; the rail's own New session button
    // (independent of this row) is what starts an editable conversation.
    return wrapper;
};
