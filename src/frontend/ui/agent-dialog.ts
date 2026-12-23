// The agent configuration dialog (T3/R3: one tab strip, editable configuration).
//
// PRODUCT RULE
// ------------
// ONE strip of clickable tabs lists the agents THIS conversation/harness actually has
// — the team members, ENTRY agent first, exactly as the server reports them. Each tab
// is the compact configuration row: the rank badge at the front (click it to cycle
// A -> B -> C -> D -> A), the agent name, and that agent's model select at the right
// edge. Every chip's model select is live, so a model can be changed without viewing
// that agent first. Selecting a tab shows the rest of THAT agent's configuration: ONE
// editable instruction box holding the FULL effective instruction (R4: no read-only
// "preset instruction" block and no revert control — the box is the whole truth), and —
// only when the host supplies `options.prefixes` — one EDITABLE list of the agent's PRESET
// TURNS under it. That list is the underload agent's `prefix`: the ordered system/user/
// assistant history a NEW conversation is seeded with after the instruction. It is not a
// second copy of the instruction and it has no revert control either; R4's deleted block
// stays deleted, and a host that passes no `prefixes` renders no such section at all.
// Nothing else is listed: an agent the team does not select has no configuration here yet,
// so it gets
// its own tab through the header `[+]` control instead — and in a session
// (`allowCustom`) the reader can also type a brand-new agent name (R7) and get a tab
// the same way.
//
// Selecting a tab is a VIEW change: it never writes and changes neither the team nor
// any rank. R20's two independent facts — rank (authority) and entry (routing) — are
// touched only by their own controls: the chip's rank badge and the panel's
// `Set as entry`. Reading a teammate's prompt therefore cannot arm a rank change or
// move the entry role onto somebody else.
//
// The bottom-right action is the only thing that writes to the server, and it is
// ALWAYS pressable: a press that has a delta to write sends it, and a press with an
// empty delta just dismisses the dialog (the same close path as the backdrop and
// Escape, which discard everything by construction — nothing was ever sent). There is
// no X: the header carries the `[+]` action where the close button used to be.
// Backdrop / Escape / a programmatic `close()` behave exactly as before. That is the
// whole purpose of the draft layer below: selection, editing, adding and removing are
// LOCAL until the explicit action.
//
// DRAFTS
// ------
// `state.drafts` is a per-agent map of what the reader actually changed,
// `state.selected` is the active tab and `state.entry` is the armed entry-agent
// change. All three live in this closure, so:
//   - a live refresh (`update()` from a chrome rebuild) repaints from the newest
//     server answer WITHOUT clobbering a touched field: an untouched agent follows
//     the server, a touched one keeps its draft;
//   - switching tabs keeps every other agent's draft, so configuring three agents and
//     then saving writes all three at once;
//   - dismissal drops them (the next open starts from the server's truth).
//
// The baseline maps (`options.models.models`, `options.instructions`, `options.prefixes`)
// are the server's answer, so an editor always opens on the TRUTH, and the diff against it
// is what `changesOf()` reports to `onApply`. An explicit '' in a draft means "clear
// it" (use the resolved default model / drop the stored instruction so the agent runs
// its default instruction again), which is how a saved value is reverted — by the
// box's own text, not by a dedicated control. An explicit `[]` in a draft's preset list
// is the same fact for the seeded history: the agent starts a new conversation with its
// instruction alone.
//
// The DEFAULT text a baseline falls back to is the FULL composed prompt
// (./agents.ts `agentDefaultInstructionOf`), whose identity sentence comes from the
// library row. That row is a second source and it is NOT in the boot page: `GET
// /agents` rows are summaries with no prompt (../shared/harness-api.ts:552-563), so
// main.ts folds the identified profile read (`GET /agents/:id`, ./api.ts `getAgent`)
// into `options.agents` before this dialog ever renders a fallback (./main.ts
// `loadAgentPresetTexts`). A tab that shows an agent that walk never covered — an
// agent added through `[+]` — asks for its text through `onRequestPreset`, so the read
// rides an explicit selection and never a render. A row still empty after that means
// the server genuinely has no prompt to show (a retired profile 404s), which is the
// honest blank, not a silent one. A name the reader typed (R7) never asks at all: the
// server has nothing to say about an agent it has never heard of, so its box starts
// empty by design.
//
// THE ROSTER (who has a tab)
// --------------------------
// `rosterOf()` is the saved team PLUS the drafted adds MINUS the drafted removals.
// It is the only listing in the dialog. `[+]` offers the catalogue agents missing from
// it, and in a session (`allowCustom`) also a form that turns a typed name into a tab
// (R7); a catalogue-only host (a harness template) still lists only agents the server
// advertises. Removing a member drops its tab immediately (the roster shown is the
// roster the save would produce); the draft still carries `member: false` so the delta
// is honest, and re-adding it through `[+]` cancels the removal.
//
// TRANSACTIONAL APPLY
// -------------------
// `onApply` is async and must report `{ applied, message? }`. Only an applied write
// clears the drafts; a refused or dropped write keeps the dialog open, keeps every
// draft, and paints the reason in `.agent-dialog-error` beside the action. The
// dialog deliberately stays open after a success (the footer reports it), because a
// confident close is exactly the claim a failed save must not make.
//
// HONEST RESTRICTIONS
// -------------------
// `editable` is the TEAM lock (an in-flight run, a session being created). It gates
// `[+]`, the rank badges, `Set as entry`, `Remove from team`, the instruction editor and
// the preset-turn editor. Models keep their own flag inside `models` (a saved session
// edits its live model map), so the dialog offers model editing exactly where the server
// does.
//
// `scope` says WHERE a save lands — 'session' edits this conversation's own agents and
// instructions, 'harness' edits the template new sessions start from (R5). It changes
// the copy only: the shell owns which route a save takes. Two capability flags state
// what the two NEWER controls may do at all, because the server's answer differs per
// scope: `canSetEntry: false` (a saved conversation's ENTRY agent is fixed) disables
// `Set as entry` and makes an armed entry change impossible, and `canAssignRanks:
// false` (a STARTED saved conversation inherits the ranks its harness template defines;
// the roster route states a rank only for a member the conversation adds) disables the
// badge. A FRESH session — no host thread and no recorded turn — passes true, because
// the server accepts a rank write until the conversation starts. The
// action label is derived from the SAME flags, so it can never promise "Save & set
// entry" somewhere that cannot set it. `threadAgents` names the agents a conversation
// in this session already runs, and one of those cannot be removed (R6): its control
// is disabled WITH the reason, and the reason is repeated as a visible note under the
// actions because a tooltip on a disabled control is not reachable.
//
// R3 removed the lock EXPLANATION paragraph: the restriction is stated where it
// bites — the footer's short line states a lock or an armed entry change and stays
// empty otherwise (an idle editable dialog states nothing), and every locked control
// carries the real reason (`hint` from main.ts) as its accessible description. A
// disabled control that cannot say why is the failure mode.
//
// LIVE ACTIVITY WITHOUT LOSING FOCUS
// ----------------------------------
// `update(next)` rebuilds the body in place and restores focus to the SAME logical
// control (tab, `[+]`, add option, instruction textarea including its caret, model
// select, action button, and the preset-turn editor's role select, content textarea
// (caret included) and row controls — each addressed by agent id + row index). Activity
// frames go through `paintActivity()` instead, which only touches the tabs' ring
// attributes — it never rebuilds, so typing is never interrupted mid-frame.
//
// The modal itself is ui/dialog.ts: Escape/backdrop/close-button, focus trapping and
// focus restoration live there. `onClose` lets main.ts forget its handle.
//
// Cross-references:
//   - src/frontend/main.ts             open/refresh/close lifecycle + onApply PATCH
//   - src/frontend/ui/agent-control.ts the composer button that opens this dialog
//   - src/frontend/ui/agents.ts        createAgentModelSelect/agentDefaultInstructionOf
//   - src/frontend/ui/agent-color.ts   paintAgentColor — R4 paints every roster badge
//                                      and every `[+]` option with that agent's tone, so
//                                      a badge, the composer button and the transcript
//                                      blocks of one agent always share one colour
//   - src/frontend/ui/activity.ts      paintActivity (the dialog's tabs keep the
//                                      `.agent-dialog-agent[data-agent]` host it paints)
//   - src/frontend/ui/dialog.ts        modal stack/focus/scroll lock
//   - src/frontend/ui/agent-dialog.css `.agent-dialog*`

import type { AgentRank } from '../../types';
// `HarnessMessage` comes from the wire mirror (./server/protocol re-exports ../types), so
// the preset-turn type below is the SAME union the server sends — never a restated copy.
import type { AgentDescriptor, HarnessMessage } from '../../server/protocol';
// One source for rank wording, validation and stepping (R20) — see contract.ts.
import { AGENT_RANKS, isAgentRank, rankLabelOf } from '../contract';
import {
    agentDefaultInstructionOf,
    agentDetailsOf,
    createAgentModelSelect,
    createDefaultModelSelect,
    displayTitleOf
} from './agents';
import type { AgentModelSelect } from './agents';
import { paintActivity as paintAgentActivity } from './activity';
import { paintAgentColor } from './agent-color';
import { openDialog } from './dialog';
import type { DialogHandle } from './dialog';
// The preset-row controls' figures: @rightless/icons via the SVG STRING layer
// (`src/components/svg`), deep-imported so the package barrel's React layer never enters
// this framework-free bundle. Each constant is pure inner-SVG markup mounted with innerHTML
// into the decorative shell `createPrefixGlyph` builds (see it below).
import { ICON_CHEVRON_DOWN, ICON_CHEVRON_UP, ICON_CLOSE, ICON_PLUS } from '@rightless/icons';

// ONE PRESET TURN — the underload agent's `prefix` field: the seeded HISTORY a NEW
// conversation starts with, injected after every instruction system message and before the
// ordinary conversation (packages/underload/harness/src/engine/core/agent.ts `seed`, and the
// field's own contract at packages/underload/harness/src/engine/types/index.ts:711-735).
//
// It is the NON-TOOL slice of the transcript union, taken from the mirrored wire type with
// `Extract` rather than restated by hand, so every optional field those turns carry
// (`attachments`, `reasoning`, `included`, `reasoningIncluded`, `messageId`) stays exactly as
// the server describes it and the dialog can round-trip a turn it never renders. A `tool`
// result is excluded because it answers an assistant `tool_calls` block `prefix` never
// carries — the library type refuses it, and the role select below offers exactly the three
// roles that type admits.
export type AgentDialogPrefixTurn = Extract<HarnessMessage, { role: 'system' | 'user' | 'assistant' }>;

// What ONE explicit apply sends to main.ts. Everything is a DELTA plus the entry-agent
// change and the rank assignments it represents; main.ts is the only module that knows
// whether a write goes to PATCH /harnesses/:name or PATCH /sessions/:id, and it owns
// merging these deltas onto the server's current state (the effective-vs-override
// distinction).
//
// R20 replaced the single lead-agent field with the two independent facts the wire now
// carries: `entry` (routing) is present ONLY when the action moves the entry role, and
// `ranks` (one letter per member) carries ONLY the ranks the reader actually touched.
// The two are never derived from each other.
export type AgentConfigurationApply = {
    // The agent the reader was configuring (the active tab).
    agent: string;
    // Present ONLY when the action also moves the entry role: the agent to make the
    // entry agent for a new conversation.
    entry?: string;
    // R20: rank assignments the reader touched, agent id → letter. A member absent
    // here keeps the rank the server reports.
    ranks?: Record<string, AgentRank>;
    // Model choices the reader touched: agent id → model id, or '' for "inherit"
    // (harness: delete the override; session: PATCH this one agent with `model:null`).
    models: Record<string, string>;
    // T7: the DEFAULT MODEL draft, present ONLY when the reader changed it. Value '' means
    // "unset" — a harness save sends `default_model:null`, a session save clears every member
    // that follows the default; a non-blank string is the new default (a harness stores it, a
    // session gives it to every agent without its own choice). Both scopes can produce it;
    // only the write differs, and main.ts owns which route a save takes.
    defaultModel?: string;
    // Instruction choices the reader touched: agent id → the full text the agent
    // should run, or '' for "no stored instruction", which lets the agent fall back to
    // the default instruction its library row describes (R4: one box, cleared by hand).
    instructions: Record<string, string>;
    // Explicit membership changes. `add` comes from `[+]` (a catalogue pick or a name
    // typed in a session), `remove` from `Remove from team`; `add` never removes
    // anyone, and an agent becoming the entry agent is never in `remove`.
    add: string[];
    remove: string[];
    // PRESET TURNS (the underload agent `prefix`): the agent id → the COMPLETE ordered
    // list it should seed after its instructions, for every agent whose list the reader
    // touched. It is a whole-list replacement, never a per-row patch, and an explicit []
    // means "clear it" (a new conversation starts with the instruction alone).
    // OPTIONAL BY CONTRACT: the key is present only when at least one ROSTERED agent has a
    // touched list, so a configuration save with no prefix edit — and every host that never
    // passed `options.prefixes` — keeps the exact pre-prefix payload.
    prefixes?: Record<string, AgentDialogPrefixTurn[]>;
};

// How main.ts reports the write back. `applied: false` keeps the dialog open with
// its drafts; `message` is the honest outcome shown beside the action.
export type AgentApplyResult = {
    applied: boolean;
    message?: string;
};

// Everything the dialog paints. main.ts derives it once per chrome paint.
export type AgentDialogOptions = {
    members: readonly string[];
    // R20: the routing/seed agent for a new conversation. Independent of rank.
    entry: string;
    // R20: the rank configured per member (a member the map omits states none). The
    // chip's rank badge paints from this and from its own draft, never from tab order.
    ranks: Readonly<Record<string, AgentRank>>;
    // The trusted agent library from GET /agents (or the boot fallback), with each
    // row's default-instruction text filled in by the identified profile read — see
    // the header note for why the page alone is not enough.
    agents: readonly AgentDescriptor[];
    // TEAM + instruction editing. Models carry their own flag inside `models`.
    editable: boolean;
    models: AgentModelSelect;
    // The stored per-agent INSTRUCTION text (the textarea's baseline). A member
    // absent here is seeded with its default instruction — the full prompt the server
    // composes, identity sentence plus guidelines (./agents.ts
    // `agentDefaultInstructionOf`).
    instructions: Readonly<Record<string, string>>;
    // The stored per-agent PRESET TURNS (the underload agent `prefix`): the ordered
    // system/user/assistant history each agent seeds after its instruction. PRESENCE IS
    // THE CAPABILITY FLAG — a host that passes this map (even an empty one) gets the
    // editable `Preset turns` editor under the instruction for every rostered agent; a
    // host that omits it renders no prefix UI at all, edits nothing, and keeps the old
    // apply payload byte-for-byte, which is why no existing caller or fixture changes.
    // A member absent from the map honestly has NO preset turns (an empty editor with an
    // Add control), never an unknown one. The dialog never mutates these arrays or their
    // entries: the first edit clones the list.
    prefixes?: Readonly<Record<string, readonly AgentDialogPrefixTurn[]>>;
    // R5: WHERE a save lands, which decides only the copy the reader is shown.
    // 'session' edits this conversation's own agents and instructions; 'harness' (the
    // default, so every existing caller keeps its old wording) edits the template.
    scope?: 'session' | 'harness';
    // R7: offer a "New agent" name field in the `[+]` picker, so a session can gain an
    // agent the catalogue never advertised. False (the default) keeps the picker
    // catalogue-only, which is what a harness template needs.
    allowCustom?: boolean;
    // Whether `Set as entry` may be armed at all. A saved conversation's ENTRY agent is
    // fixed, so its shell passes false and the action can never offer a move the
    // session cannot perform. Defaults to true.
    canSetEntry?: boolean;
    // R20: whether the rank badge may be armed at all. A STARTED conversation runs the
    // ranks its harness template defines, so its shell passes false; a harness template
    // owns them, and a FRESH session can still change them until its first thread runs.
    // Defaults to true.
    canAssignRanks?: boolean;
    // R6: agents a conversation in this session already runs. Each of those keeps its
    // tab but cannot be removed, and the control says why. Defaults to empty, so a
    // harness (which has no threads) is unaffected.
    threadAgents?: readonly string[];
    // Asks main.ts for the trusted instruction text of an agent this dialog is about to
    // show (see the header note). Optional: a caller that has no such read (a test, a
    // host without the agent route) simply keeps the library text it was given. The
    // answer arrives through `update()`, so this never writes anything. Never called
    // for a name the reader typed, because the server has no row for it.
    onRequestPreset?: (agent: string) => void;
    activity?: readonly string[];
    // The real reason the team/instructions are locked. Used as the accessible
    // description of every locked control; never invented.
    hint?: string;
    // The one write path. See `AgentConfigurationApply`.
    onApply: (changes: AgentConfigurationApply) => Promise<AgentApplyResult>;
    // After the dialog layer is gone (main.ts clears its handle here).
    onClose?: () => void;
};

export type AgentDialog = {
    readonly isOpen: boolean;
    close(): void;
    // Replace the content from fresh state; a no-op after close.
    update(next: AgentDialogOptions): void;
    // Repaint ONLY the activity state on the existing tabs. Used for live event
    // frames: rebuilding the whole dialog for every `start`/`done` would throw away
    // the caret and close an add picker the reader is typing in mid-interaction.
    paintActivity(active: ReadonlySet<string>): void;
};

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

// One agent's local edits. Every field is "untouched" when absent, which is what
// lets a refresh follow the server for agents the reader never edited.
type AgentDraft = {
    // Model id, or '' for the resolved default (clear the override).
    model?: string;
    // Instruction text exactly as typed, or '' for "no stored instruction", which lets
    // the agent fall back to the default instruction its library row describes.
    instruction?: string;
    // PRESET TURNS, in the order the reader left them. ABSENT means untouched (follow the
    // server's `options.prefixes` on every paint); present means "this exact ordered list",
    // including `[]` = the reader cleared every turn. The array and its entries are always
    // THIS dialog's own clones, so an edit can never write through to `options`.
    prefix?: AgentDialogPrefixTurn[];
    // Explicit membership: true adds the agent, false removes it.
    member?: boolean;
    // R20: the RANK the reader assigned to THIS member. Independent of every other
    // member's rank, so a team can hold several Rank A agents at once.
    rank?: AgentRank;
};

// The dialog's local layer, owned by `openAgentDialog` and read by every paint.
// `paint` is assigned once the modal handle exists, so the body's own handlers
// (tab click/arrow, add picker, rank/entry/membership, apply) can rebuild in place.
type DialogState = {
    drafts: Map<string, AgentDraft>;
    // T7: the harness-level DEFAULT MODEL draft. ABSENT means untouched (follow
    // `options.models.defaultModel` on every paint); PRESENT means the reader chose
    // this value, and '' is the explicit "Use session model" clear that becomes
    // `default_model:null` on the wire. Lives beside the per-agent drafts because it
    // participates in the same pending/no-op calculation and is discarded on a
    // successful save or a dismissal.
    defaultModel?: string;
    selected: string;
    // R20: the agent armed as the next ENTRY agent by `Set as entry`. Cleared when
    // that agent leaves the roster, when the change is re-armed onto another agent, on
    // a successful save and on dismissal. Ranks are NOT here: each one lives on its
    // own member's draft, because ranks are per-member assignments, not a race for one
    // slot.
    entry?: string;
    // Is the `[+]` picker open? Local view state only: opening it sends nothing and
    // adds nobody.
    adding: boolean;
    applying: boolean;
    // Outcome of the last apply attempt; undefined while nothing was attempted or
    // after any further edit (a stale verdict must not describe new work).
    result?: { applied: boolean; message: string };
    // The live body, so a keystroke can re-sync the action and a frame can paint
    // activity WITHOUT a rebuild.
    root: HTMLElement;
    paint(focusKey?: string): void;
    // Assigned by `openAgentDialog` once the modal handle exists: the apply press
    // routes its empty-delta dismissal through this (the modal layer's own close,
    // which fires the dismissal handler that drops the drafts). A no-op until then —
    // a click cannot happen before the dialog is mounted.
    dismiss(): void;
};

// Same neutral fallback as ui/agent-control.ts and ui/agents.ts `displayTitleOf`.
const titleOf = (agents: readonly AgentDescriptor[], name: string): string => {
    const found = agents.find((agent) => agent.name === name);
    const title = found?.title.trim() ?? '';

    return title.length > 0 ? title : 'Agent';
};

// T7b (R7): the label for an agent ON THIS TEAM.
//
// A session's roster can name an agent the catalogue has never advertised — the reader typed
// that name into the `[+]` form, and the conversation now runs it. `agentDetailsOf`'s neutral
// fallback ('Agent', ./agents.ts:161-171) exists to keep an UNKNOWN id out of visible text (R3),
// and for a member it points at nothing: the id IS the identity the reader chose, and rendering
// 'Agent' makes a real teammate read like a failed lookup (two of them are indistinguishable).
// So a rostered name with no library row is displayed as written, and a name that is NOT on the
// roster keeps the neutral fallback exactly as before — `[+]` options, a promotion target, or a
// stale `selected` after a refresh have no team entry to justify showing their id.
const memberTitleOf = (options: AgentDialogOptions, state: DialogState, name: string): string =>
    options.agents.some((agent) => agent.name === name) || !rosterOf(options, state).includes(name)
        ? titleOf(options.agents, name)
        : name;

// ---------------------------------------------------------------------------
// Optional capability flags (R5/R6/R7). Each defaults to the behaviour a caller
// written before that rule expects — a harness template, an in-flight run, an older
// test fixture — so adding the flags changed no existing call site. Reading them
// through these helpers keeps every rule below a plain boolean instead of a repeated
// `options.x === undefined ? … : …` chain.
// ---------------------------------------------------------------------------
// R5: 'session' edits this conversation, 'harness' (default) edits the template.
const isSessionScope = (options: AgentDialogOptions): boolean => options.scope === 'session';

// R7: a session may gain an agent the catalogue never advertised.
const allowsCustomAgent = (options: AgentDialogOptions): boolean => options.allowCustom === true;

// R6/R5: a saved conversation's ENTRY agent is fixed; a harness template may move it.
const maySetEntry = (options: AgentDialogOptions): boolean => options.canSetEntry !== false;

// R20: a saved conversation inherits the ranks its harness template defines (the
// roster route states no rank write for an existing member), so its badge is inert.
const mayAssignRanks = (options: AgentDialogOptions): boolean => options.canAssignRanks !== false;

// R6: an agent some conversation in this session already runs. Ids compare exactly,
// because the roster, `entry` and `threadAgents` are all server-side agent ids.
const usedByThread = (options: AgentDialogOptions, name: string): boolean =>
    (options.threadAgents ?? []).includes(name);

// The modal header names the agent being configured, because that is what the tab
// strip — and therefore the whole dialog — is about.
const dialogTitle = (options: AgentDialogOptions, state: DialogState): string =>
    `Agents · ${memberTitleOf(options, state, state.selected)}`;

// The roster: the agents with a badge. Saved members first, in the exact order the
// server reports them (a saved conversation can name an agent the catalogue no longer
// advertises, so members come from `options.members`, never from the library), then
// the drafted additions in the order they were added. A catalogue-only dialog (a
// harness template) drops an addition the server stopped offering, because such an
// agent cannot be joined and `[+]` would not offer it again; a session
// (`allowCustom`) keeps it, because the reader typed that name and the session accepts
// agents the catalogue has never heard of (R7). A drafted removal drops the badge now,
// because the list on screen is the list a save would produce.
const rosterOf = (options: AgentDialogOptions, state: DialogState): string[] => {
    const roster: string[] = [];

    for (const name of options.members) {
        if (state.drafts.get(name)?.member === false) continue;
        if (!roster.includes(name)) roster.push(name);
    }

    for (const [name, draft] of state.drafts) {
        if (draft.member !== true) continue;
        if (options.members.includes(name)) continue;
        if (!allowsCustomAgent(options) && !options.agents.some((agent) => agent.name === name)) {
            continue;
        }
        if (!roster.includes(name)) roster.push(name);
    }

    return roster;
};

// Is this agent on the roster the save would produce? A drafted removal takes a member
// off it, and cancelling a drafted addition takes the added agent off it again — in
// both cases the agent has no team entry to hold a model or instruction key, so its
// edits must not be part of the request (the server validates every map key against
// the FINAL member set).
const onRoster = (options: AgentDialogOptions, state: DialogState, name: string): boolean =>
    rosterOf(options, state).includes(name);

// Who the `[+]` picker offers: every trusted catalogue agent WITHOUT a tab. Current
// members and already-drafted additions never appear twice, and a drafted removal is
// offered again (picking it cancels the removal).
const addableOf = (options: AgentDialogOptions, state: DialogState): string[] => {
    const roster = rosterOf(options, state);

    return options.agents.map((agent) => agent.name).filter((name) => !roster.includes(name));
};

// Is this agent on the roster only because of a draft? Its tab and its edits are not
// saved yet, so the panel must not describe it as if it were.
const isDraftedAddition = (options: AgentDialogOptions, state: DialogState, name: string): boolean =>
    !options.members.includes(name) && state.drafts.get(name)?.member === true;

// The instruction the textarea starts from: the text this scope saved for the agent,
// otherwise that agent's DEFAULT instruction — the full prompt the server composes
// (identity sentence plus its `Guidelines:` block), not the identity alone (R4). The
// default side of that pair is the library row main.ts filled from `GET /agents/:id`
// (./main.ts `loadAgentPresetTexts`); a row that is still empty after that read names a
// profile this server no longer publishes, and the blank is the truth. A name the
// reader typed has no row at all, so its box honestly starts empty.
const baselineInstructionOf = (options: AgentDialogOptions, name: string): string => {
    // A stored value that is only whitespace is "nothing saved": falling through keeps
    // the box showing the words the agent actually runs instead of an empty one. The
    // saved text is used VERBATIM (never trimmed) so a save round-trips byte-identical.
    const stored = options.instructions[name] ?? '';

    return stored.trim().length > 0 ? stored : agentDefaultInstructionOf(agentDetailsOf(options.agents, name));
};

// ---------------------------------------------------------------------------
// PRESET TURNS — the ordered `prefix` history a NEW conversation seeds after the
// instruction block (underload `AgentConfiguration.prefix`). The editor lives under the
// instruction and behaves EXACTLY like the instruction editor: a local draft, verbatim
// text, the server's answer only while nothing was touched.
// ---------------------------------------------------------------------------

// Is prefix editing offered at all? PRESENCE of the map is the whole test: a host without
// the route renders no prefix UI and can never produce a `prefixes` delta, which is what
// keeps the pre-prefix dialog and its fixtures byte-compatible.
const editsPrefixTurns = (options: AgentDialogOptions): boolean => options.prefixes !== undefined;

// The roles the select offers — exactly the ones the library type admits, in the order a
// reader reaches for them. A `tool` turn is never offered: it answers an assistant
// `tool_calls` block `prefix` cannot carry (see `AgentDialogPrefixTurn`).
const PREFIX_TURN_ROLES: readonly AgentDialogPrefixTurn['role'][] = ['system', 'user', 'assistant'];

// The role a `<select>` produced, or `undefined` for anything outside that contract, so a
// stray value (an injected option, a future role) can never reach the wire through here.
const prefixRoleOf = (value: string): AgentDialogPrefixTurn['role'] | undefined =>
    (PREFIX_TURN_ROLES as readonly string[]).includes(value) ? (value as AgentDialogPrefixTurn['role']) : undefined;

// A detached copy of a preset list: a NEW array of NEW entries. Everything that can be
// edited goes through this, so no edit ever writes through to `options.prefixes` (the
// server's answer) and a live `update()` cannot reshape a list mid-keystroke.
const clonePrefixTurns = (turns: readonly AgentDialogPrefixTurn[]): AgentDialogPrefixTurn[] =>
    turns.map((turn) => ({ ...turn }));

// The list ONE agent's editor shows: the reader's draft while it exists, otherwise the
// baseline. A member the map omits honestly has NO turns (an empty editor with an Add
// control), which is the same "no stored value" fact an empty instruction box states.
const shownPrefixTurnsOf = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string
): readonly AgentDialogPrefixTurn[] => state.drafts.get(name)?.prefix ?? options.prefixes?.[name] ?? [];

// The one writer for the preset editor: materialise a private clone on the FIRST edit,
// let `edit` reshape it, and store it as the draft. `editDraft` also clears the last apply
// verdict, so a stale "Saved." line never describes new work.
const editPrefixTurns = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    edit: (turns: AgentDialogPrefixTurn[]) => void
): void => {
    editDraft(state, name, (draft) => {
        const turns = draft.prefix ?? clonePrefixTurns(options.prefixes?.[name] ?? []);
        edit(turns);
        draft.prefix = turns;
    });
};

// A row index the reader pressed, or a live refresh that shortened the list between the
// paint and the event, can land on a missing entry. Every mutator below says so by writing
// NOTHING rather than inventing a turn.
const setPrefixTurnRole = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    index: number,
    role: AgentDialogPrefixTurn['role']
): void => {
    editPrefixTurns(options, state, name, (turns) => {
        const turn = turns[index];
        if (turn === undefined) return;

        // SPREAD, then change the role and nothing else: `attachments`, `reasoning`,
        // `included` and `messageId` are fields this editor never shows, and replacing the
        // entry with a rebuilt object would silently discard them.
        turns[index] = { ...turn, role };
    });
};

const setPrefixTurnContent = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    index: number,
    content: string
): void => {
    editPrefixTurns(options, state, name, (turns) => {
        const turn = turns[index];
        if (turn === undefined) return;

        // Verbatim, never trimmed — the same rule the instruction box follows, so a save
        // round-trips byte-identical.
        turns[index] = { ...turn, content };
    });
};

// Reorder: move one entry to a new position and keep every other entry's order and fields.
// The bounds check is the press that arrives after a repaint already moved the row.
const movePrefixTurn = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    index: number,
    delta: number
): boolean => {
    const target = index + delta;
    const turns = shownPrefixTurnsOf(options, state, name);

    if (target < 0 || target >= turns.length) return false;

    editPrefixTurns(options, state, name, (list) => {
        const [moved] = list.splice(index, 1);
        if (moved === undefined) return;
        list.splice(target, 0, moved);
    });

    return true;
};

// Remove one entry. Removing the LAST one leaves `[]`, which the delta reports as an
// explicit clear — the preset equivalent of clearing the instruction box by hand.
const removePrefixTurn = (options: AgentDialogOptions, state: DialogState, name: string, index: number): void => {
    editPrefixTurns(options, state, name, (turns) => {
        turns.splice(index, 1);
    });
};

// Add one entry at the END: the order is the seeded order, so a new turn joins the newest
// memory, never the oldest. The new turn is exactly `{ role: 'user', content: '' }` — an
// empty box the reader fills in, with no invented metadata.
const addPrefixTurn = (options: AgentDialogOptions, state: DialogState, name: string): number => {
    editPrefixTurns(options, state, name, (turns) => {
        turns.push({ role: 'user', content: '' });
    });

    return (state.drafts.get(name)?.prefix ?? []).length - 1;
};

// The rank THIS dialog shows for one member (R20): the reader's drafted assignment
// wins while it exists, otherwise the rank the server reports. `undefined` means no
// rank is stated anywhere, and the UI says "rank not stated" rather than inventing one.
const shownRankOf = (options: AgentDialogOptions, state: DialogState, name: string): AgentRank | undefined => {
    const drafted = state.drafts.get(name)?.rank;
    if (isAgentRank(drafted)) return drafted;

    return isAgentRank(options.ranks[name]) ? options.ranks[name] : undefined;
};

// R20's quick rank control (2026-11-20): the badge is the rapid path, not a second
// rank selector. A press walks the practical ladder A -> B -> C -> D and wraps to A,
// so the common four-rank rosters need one click per step and no panel row. A member
// with no stated rank starts at A (its first click assigns one); a rank outside this
// practical band also re-enters at A rather than inventing an intermediate letter.
const QUICK_RANK_CYCLE: readonly AgentRank[] = AGENT_RANKS.slice(0, 4);

const nextQuickRankOf = (current: AgentRank | undefined): AgentRank => {
    const at = current === undefined ? -1 : QUICK_RANK_CYCLE.indexOf(current);

    return at < 0 ? (QUICK_RANK_CYCLE[0] ?? 'A') : (QUICK_RANK_CYCLE[(at + 1) % QUICK_RANK_CYCLE.length] ?? 'A');
};

// The entry change this dialog's action represents: the agent armed by `Set as entry`,
// and only while the team is editable AND the scope can move the entry role at all
// (R5/R6: a saved conversation's entry agent is fixed). `undefined` means "no move" —
// the tab selection itself never moves it (R3).
const entryTargetOf = (options: AgentDialogOptions, state: DialogState): string | undefined =>
    options.editable && maySetEntry(options) ? state.entry : undefined;

// The rank deltas the action would write (R20): ONLY the members whose rank the reader
// actually moved, and ONLY while they are on the roster the save would produce (the
// server validates every rank key against the FINAL member set, so a leaving agent's
// rank would be a 400).
const rankDeltasOf = (options: AgentDialogOptions, state: DialogState): Record<string, AgentRank> => {
    const ranks: Record<string, AgentRank> = {};

    for (const [name, draft] of state.drafts) {
        if (!isAgentRank(draft.rank)) continue;
        if (!onRoster(options, state, name)) continue;
        if (draft.member === false) continue;
        ranks[name] = draft.rank;
    }

    return ranks;
};

// T7: the harness-level default model this dialog SHOWS. The reader's draft wins
// while it exists; otherwise the stored value main.ts delivered through `options`.
// The control and every per-agent inherit label read this ONE function, so a top
// change cannot move one label without the others (the body is rebuilt on change).
// Session scope reaches here too (T7b): main.ts delivers the model this CONVERSATION
// runs by default — the one model every member actually runs — and the per-agent labels
// stay on each member's own `inherited_model` baseline.
const shownDefaultModelOf = (options: AgentDialogOptions, state: DialogState): string =>
    state.defaultModel ?? options.models.defaultModel ?? '';

// T7b: the label of the session scope's unset choice. Clearing a conversation's default
// restores each member's OWN baseline, so the option can name a model only when every
// member's binding states the SAME one; otherwise it states the action alone. Derived from
// `inheritedModels` — never from `SessionSnapshot.model`, which is the entry agent's live
// model and not the baseline (the T14 rule).
const sessionDefaultFallbackOf = (options: AgentDialogOptions): string => {
    const known = Object.values(options.models.inheritedModels ?? {})
        .map((model) => model.trim())
        .filter((model) => model.length > 0);

    return known.every((model) => model === known[0]) ? (known[0] ?? '') : '';
};

// Is the top default a REAL change? An untouched field never is (the draft key is
// absent), and re-picking the stored value is not either. A stored default cleared by
// hand differs from it and must reach the save, including the last remaining default.
const defaultModelChangedOf = (options: AgentDialogOptions, state: DialogState): boolean =>
    state.defaultModel !== undefined && state.defaultModel.trim() !== (options.models.defaultModel ?? '').trim();

// The delta the apply carries: absent when untouched OR equal to the stored value,
// otherwise the draft verbatim (with '' meaning clear). Session scope produces the same
// delta shape; only the WRITE differs (main.ts fans it out onto the members that follow
// the default, because a conversation has no default_model field of its own).
const defaultModelDeltaOf = (options: AgentDialogOptions, state: DialogState): string | undefined =>
    defaultModelChangedOf(options, state) ? (state.defaultModel ?? '') : undefined;

// Is there anything worth sending? Computed from the DELTA the action would actually
// produce (plus an armed entry change and any rank assignment), so the action's
// tooltip can never promise a save the press would not make: a cancelled add or a
// re-armed entry change leaves an empty delta, and an empty delta is a dismissal,
// never a write.
const changesPending = (options: AgentDialogOptions, state: DialogState): boolean => {
    if (entryTargetOf(options, state) !== undefined) return true;
    if (Object.keys(rankDeltasOf(options, state)).length > 0) return true;
    if (defaultModelDeltaOf(options, state) !== undefined) return true;

    const changes = changesOf(options, state);

    return (
        Object.keys(changes.models).length > 0 ||
        Object.keys(changes.instructions).length > 0 ||
        // A prefix-only edit counts: the key exists exactly when a rostered agent has a
        // touched list, so the action can never read "Nothing to save" over preset edits.
        changes.prefixes !== undefined ||
        changes.add.length > 0 ||
        changes.remove.length > 0
    );
};

// Build the request the action represents: only the deltas the reader made. A drafted
// removal carries no model/instruction/preset/rank delta (the server validates map keys
// against the FINAL member set, so a leaving agent's edit would be a 400), and an agent
// armed as the next entry agent is never listed as removed.
const changesOf = (options: AgentDialogOptions, state: DialogState): AgentConfigurationApply => {
    const models: Record<string, string> = {};
    const instructions: Record<string, string> = {};
    const prefixes: Record<string, AgentDialogPrefixTurn[]> = {};
    const add: string[] = [];
    const remove: string[] = [];

    const entry = entryTargetOf(options, state);

    for (const [name, draft] of state.drafts) {
        // Only a rostered agent can carry a model or instruction key.
        if (onRoster(options, state, name)) {
            if (draft.model !== undefined) models[name] = draft.model;
            if (draft.instruction !== undefined) instructions[name] = draft.instruction;
            // The preset list is the WHOLE ordered replacement the reader left behind
            // (never a per-row patch), copied out so main.ts can merge or mutate it without
            // reaching back into a draft the dialog still shows after a refused save.
            if (draft.prefix !== undefined) prefixes[name] = clonePrefixTurns(draft.prefix);
        }

        if (draft.member === true && !options.members.includes(name)) add.push(name);
        if (draft.member === false && options.members.includes(name) && name !== entry) {
            remove.push(name);
        }
    }

    // The next entry agent is a member by definition, so `[+]`-adding it is implied and
    // recorded exactly once.
    if (entry !== undefined && !options.members.includes(entry) && !add.includes(entry)) {
        add.push(entry);
    }

    const changes: AgentConfigurationApply = {
        agent: state.selected,
        models,
        instructions,
        add,
        remove
    };

    if (entry !== undefined) changes.entry = entry;

    // R20: the rank map goes out only when it names something, so a plain instruction
    // save never restates ranks the reader never touched.
    const ranks = rankDeltasOf(options, state);
    if (Object.keys(ranks).length > 0) changes.ranks = ranks;

    // T7: the top-default draft is a DELTA like every agent edit. Only a real change
    // (including a clear) reaches main.ts, so an untouched field can never send a
    // spurious `default_model` and overwrite a value this browser never read.
    const defaultModel = defaultModelDeltaOf(options, state);
    if (defaultModel !== undefined) changes.defaultModel = defaultModel;

    // Same rule for the preset lists: the key exists ONLY when at least one rostered agent
    // has a touched list. An untouched agent keeps what the server has, an agent whose list
    // was emptied sends `[]` (an explicit clear), and a host that never offered prefix
    // editing keeps the exact pre-prefix payload.
    if (Object.keys(prefixes).length > 0) changes.prefixes = prefixes;

    return changes;
};

// The draft accessor: edits are local, and any edit clears the last apply verdict so
// a stale "saved"/"failed" line cannot describe work in progress.
const editDraft = (state: DialogState, name: string, edit: (draft: AgentDraft) => void): void => {
    const draft = state.drafts.get(name) ?? {};
    edit(draft);
    state.drafts.set(name, draft);
    state.result = undefined;
};

// The single line that states what this dialog can do right now. R3: it is the ONLY
// explanation of a lock — the paragraph above the editors is gone, and a locked
// control carries its own reason. The line is STATE, never a standing description:
// an idle editable dialog prints nothing here, and the line appears only while a
// lock holds or an entry change is armed (after a save the element carries the
// apply result instead). A rank assignment prints nothing: the action's own label
// (`Save & set rank`) and the chip's badge already state that change, so a sentence
// repeating it is noise under the form.
const footerNoteOf = (options: AgentDialogOptions, state: DialogState): string => {
    if (!options.editable) {
        return options.models.editable
            ? 'Models only here · this conversation keeps the team and instructions it started with.'
            : 'Nothing can be changed in this conversation right now.';
    }

    const armedEntry = entryTargetOf(options, state);

    if (armedEntry !== undefined) {
        // Sessions normally cannot arm an entry move (`canSetEntry: false`), so the
        // session wording is the honest fallback for a host that does allow one — it
        // must never claim a harness write the reader did not make.
        return `Saves ${isSessionScope(options) ? 'on this conversation' : 'this harness'} and makes ${memberTitleOf(
            options,
            state,
            armedEntry
        )} the entry agent.`;
    }

    return '';
};

// Re-arm the action after a draft edit WITHOUT rebuilding the body: a rebuild on
// every keystroke would drop the caret. The action is never disabled for an empty
// delta — an idle press dismisses the dialog — so only an in-flight write disables
// it, and the tooltip is what states which outcome the next press has.
const syncAction = (options: AgentDialogOptions, state: DialogState): void => {
    const apply = state.root.querySelector<HTMLButtonElement>('.agent-dialog-apply');
    if (apply === null) return;

    apply.disabled = state.applying;
    apply.title = applyTitleOf(options, state);
};

// The apply button's tooltip: what the NEXT press does. With a delta it names the
// write (and the cost of closing instead); with an empty delta it names the
// dismissal, so an always-pressable button never reads as one that would save
// nothing and do nothing.
const applyTitleOf = (options: AgentDialogOptions, state: DialogState): string =>
    state.applying
        ? 'Saving…'
        : changesPending(options, state)
          ? `Save this configuration${applySuffix(options, state)}. Closing the dialog saves nothing.`
          : 'Nothing to save · this closes the dialog.';

// The clause the apply button's tooltip adds for what the draft also writes. ONE
// writer, so the label above and the tooltip beside it cannot disagree, and R20's two
// independent effects (entry move / rank assignment) each state their own.
const applySuffix = (options: AgentDialogOptions, state: DialogState): string => {
    const armedEntry = entryTargetOf(options, state);

    if (armedEntry !== undefined) {
        return ` and make ${memberTitleOf(options, state, armedEntry)} the entry agent`;
    }

    const ranks = rankDeltasOf(options, state);
    const rankKeys = Object.keys(ranks);

    if (rankKeys.length === 0) return '';

    const [first] = rankKeys;

    return ` and set ${memberTitleOf(options, state, first)} to ${rankLabelOf(ranks[first])}`;
};

// The apply button's label: the base wording, or the entry/rank variant that names what
// the press will write. R20: `Save & set entry` is about ROUTING, and a rank assignment
// reads `Save & set rank` — two different promises, never blended.
const applyLabelOf = (options: AgentDialogOptions, state: DialogState): string => {
    if (entryTargetOf(options, state) !== undefined) return 'Save & set entry';

    return Object.keys(rankDeltasOf(options, state)).length > 0 ? 'Save & set rank' : 'Save configuration';
};

// Focus the tab the reader is on: after a rebuild the old node is gone, and a
// keyboard user must not be thrown back to the start of the strip. With no name to
// match, the ACTIVE tab is the control that re-orients the form (the role the old
// dropdown had), and the first tab covers the case of an empty selection.
const focusTab = (root: HTMLElement, name = ''): void => {
    const tabs = Array.from(root.querySelectorAll<HTMLElement>('.agent-dialog-tab'));
    const tab =
        tabs.find((element) => element.dataset.agent === name) ??
        root.querySelector<HTMLElement>('.agent-dialog-tab[aria-selected="true"]') ??
        tabs[0];

    tab?.focus();
};

// Move the view onto one agent. Selection is a VIEW change: nothing is sent, no rank
// moves and the entry role does not either (R3), which is also what makes it the right
// moment to ask for that
// agent's default instruction text — the reader chose it explicitly, so the read is paid
// for by a click or an arrow key, never by a render. `onRequestPreset` is a no-op for an
// agent whose library row already carries text, so re-selecting a tab is free.
const selectMemberTab = (options: AgentDialogOptions, state: DialogState, member: string): void => {
    if (member === '' || state.selected === member) return;

    state.selected = member;
    state.result = undefined;
    state.adding = false;
    options.onRequestPreset?.(member);
    state.paint(`tab:${member}`);
};

// The `[+]` HEADER control and its accessible reason. It sits in the dialog's header
// where the close button used to be, so the team's one add affordance is on the frame
// rather than in the body. Disabled rather than hidden when the team is locked, so the
// affordance does not vanish on a saved conversation and the tooltip states the real
// cause (`hint` from main.ts, never invented).
const createAddControl = (options: AgentDialogOptions, state: DialogState): HTMLElement => {
    const addable = addableOf(options, state);
    const add = el('button', 'agent-dialog-add');
    add.type = 'button';
    // T5d: the `+` character became the @rightless/icons `plus` glyph; the accessible name
    // stays the button's own `aria-label` (set below).
    add.append(createGlyphMark(ICON_PLUS, 'agent-dialog-add-glyph'));
    add.setAttribute('aria-label', 'Add an agent to the team');
    add.setAttribute('aria-haspopup', 'true');
    add.setAttribute('aria-expanded', state.adding ? 'true' : 'false');

    if (!options.editable) {
        add.disabled = true;
        add.title = options.hint ?? 'The agent team is locked here.';
        add.setAttribute('aria-describedby', 'agent-dialog-footer-note');
        return add;
    }

    // An exhausted catalogue would normally close the picker, but in a session the
    // reader can still gain an agent the server never advertised (R7), so `[+]` stays
    // live and the picker opens on the name form alone.
    if (addable.length === 0 && !allowsCustomAgent(options)) {
        add.disabled = true;
        add.title = 'Every agent the server offers is already on this team.';
        return add;
    }

    add.title = allowsCustomAgent(options)
        ? 'Add an agent to the team, or name a new one.'
        : 'Add an agent to the team.';
    add.addEventListener('click', () => {
        state.adding = !state.adding;
        state.paint(state.adding ? 'add-first' : 'add');
    });

    return add;
};

// ---------------------------------------------------------------------------
// R7: a session can run agents the catalogue never advertised, so its `[+]` panel also
// takes a typed name. The id contract is the server's own: every agent-name field in
// ../server/harness.swagger.yaml (lines 816/1735/2885/2896/3461/4401) is
// `pattern: '^[a-z][a-z0-9_-]*$'`, so the form validates exactly that client-side and a
// typo is caught before a save round-trip instead of coming back as a 400.
// ---------------------------------------------------------------------------
const CUSTOM_AGENT_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;

// The one reserved id. `unknown` is what the transcript, the event stream and
// ./ui/agent-control.ts print for an agent nobody can identify, so a reader-created
// agent with that name would make two different facts share one label.
const RESERVED_AGENT_NAME = 'unknown';

// The typed name's verdict, or '' when the name is usable. An empty field is also '' —
// the panel must not scold a form the reader has not filled in yet. Agent ids are
// case-sensitive on the server, but a name that differs from an existing one only by
// case would still read as the same word (and the pattern already rejects capitals), so
// the collision check folds case against the roster AND the entry agent, which a
// drafted removal may have just taken off the strip.
const customAgentNameError = (options: AgentDialogOptions, state: DialogState, typed: string): string => {
    const name = typed.trim();

    if (name === '') return '';

    if (!CUSTOM_AGENT_NAME_PATTERN.test(name)) {
        return 'Use a lowercase name that starts with a letter and continues with letters, digits, "-" or "_".';
    }

    if (name.toLowerCase() === RESERVED_AGENT_NAME) {
        return '"unknown" is the reserved name for an agent the server cannot identify.';
    }

    const taken = [...rosterOf(options, state), options.entry].some(
        (member) => member.toLowerCase() === name.toLowerCase()
    );

    if (taken) return `An agent named ${name} is already on this team.`;

    return '';
};

// The "New agent" half of the `[+]` panel. Like a catalogue pick it only DRAFTS the
// membership and moves the view: nothing is sent until the action, and dismissal drops
// it. It never calls `onRequestPreset`, because the server has no row to read for a name
// nobody published — that agent's instruction box honestly starts empty.
const createCustomAgentForm = (options: AgentDialogOptions, state: DialogState): HTMLElement => {
    const form = el('div', 'agent-dialog-add-custom');

    const name = el('input', 'agent-dialog-add-input field-input');
    name.type = 'text';
    name.setAttribute('aria-label', 'New agent name');
    name.placeholder = 'New agent name';
    // The server caps an agent name at 64 characters; the attribute stops the reader
    // where the contract does instead of rejecting a long word on save.
    name.maxLength = 64;
    name.title = 'Lowercase letters, digits, "-" and "_", starting with a letter.';

    // Announced, not a paragraph the reader has to hunt for, and only ever filled when
    // the typed name is actually unusable.
    const error = el('p', 'agent-dialog-add-error', '');
    error.setAttribute('role', 'status');

    const create = el('button', 'agent-dialog-add-create', 'Create agent');
    create.type = 'button';
    create.title = 'Add this agent to the team. Its instruction is empty until you write one.';

    // Stays ENABLED even when the name is unusable: a press is what shows the reason,
    // and a disabled button would swallow it (a tooltip on a disabled control is not
    // reachable). The verdict is written straight into the live nodes, so no repaint
    // moves the caret mid-word.
    const show = (message: string): void => {
        error.textContent = message;
        create.setAttribute('aria-disabled', message.length > 0 ? 'true' : 'false');
    };

    name.addEventListener('input', () => {
        show(customAgentNameError(options, state, name.value));
    });

    const submitName = (): void => {
        const trimmed = name.value.trim();
        const message = customAgentNameError(options, state, trimmed);

        show(message);

        // Nothing typed, or an unusable name: the panel keeps the reason and drafts
        // nobody.
        if (trimmed === '' || message !== '') return;

        editDraft(state, trimmed, (draft) => {
            draft.member = true;
        });
        state.selected = trimmed;
        state.adding = false;
        state.paint(`tab:${trimmed}`);
    };

    create.addEventListener('click', submitName);

    // Enter in the field is the same press. The dialog body is a plain <div>, so this
    // is a keydown handler rather than a form submit, and `preventDefault` stops Enter
    // reaching the dialog's own key handling (Escape/Tab trapping, ui/dialog.ts).
    name.addEventListener('keydown', (event: Event) => {
        const keyboard = event as KeyboardEvent;
        if (keyboard.key !== 'Enter') return;

        keyboard.preventDefault();
        submitName();
    });

    form.append(el('p', 'agent-dialog-add-custom-label', 'New agent'), name, create, error);

    return form;
};

// The picker: the agents WITHOUT a tab, one button each, and in a session the "New
// agent" form after them. Picking one only DRAFTS the membership and moves the view to
// it — nothing is sent until the action.
const createAddPicker = (options: AgentDialogOptions, state: DialogState): HTMLElement | undefined => {
    if (!state.adding) return undefined;

    const list = el('div', 'agent-dialog-add-list');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Agents to add');

    for (const name of addableOf(options, state)) {
        const label = displayTitleOf(agentDetailsOf(options.agents, name));
        const option = el('button', 'agent-dialog-add-option', label);
        option.type = 'button';
        // R4 (T5): a picker option is an agent the roster is about to gain, so it is
        // painted with the tone that badge will keep — the colour is already the reader's
        // pointer to "who am I about to add". Same canonical id, same page-lifetime slot,
        // so the option and the badge it produces cannot disagree.
        paintAgentColor(option, name);
        option.title = `Add ${label} to the team and configure it.`;
        option.addEventListener('click', () => {
            editDraft(state, name, (draft) => {
                draft.member = true;
            });
            // The new tab is the configuration the reader is here to fill in.
            state.selected = name;
            state.adding = false;
            // An agent added here was never part of the definition the dialog-open walk
            // covered, so its trusted instruction text is asked for by this same press
            // (see `selectMemberTab` for why a selection is the right moment).
            options.onRequestPreset?.(name);
            state.paint(`tab:${name}`);
        });

        list.append(option);
    }

    // R7: the name form comes last, so the agents the server already offers stay the
    // first thing a reader sees. A locked team cannot gain an agent at all, and a
    // harness template only accepts catalogue agents, so neither gets the form.
    if (allowsCustomAgent(options) && options.editable) {
        list.append(createCustomAgentForm(options, state));
    }

    return list;
};

// R6: an agent some conversation in this session already runs cannot be taken off the
// team (its transcript names it). The ENTRY agent is exempt because its own, stronger
// reason already disables the control (R20: the entry agent is the one member a session
// can never detach), and a locked team is already fully explained by the lock hint — so
// this says exactly when the THREAD reason is the reason, and the disabled control's
// tooltip and the visible note below can never disagree.
const isRemovalBlockedByThread = (options: AgentDialogOptions, name: string, isEntry: boolean): boolean =>
    options.editable && !isEntry && usedByThread(options, name);

// R20's rank badge, now the QUICK control at the FRONT of the chip (2026-11-20).
// It states one member's rank and cycles that member through A -> B -> C -> D -> A on
// a click; it never selects a different tab and never becomes "the" leader. The badge
// is deliberately a real button: the quick path has to work for the pointer AND for
// the keyboard, and its accessible name states the exact step before it is taken.
const createRankBadge = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    label: string
): HTMLButtonElement => {
    const current = shownRankOf(options, state, name);
    const badge = el('button', 'agent-dialog-agent-rank');
    badge.type = 'button';
    badge.dataset.action = 'rank-cycle';
    badge.dataset.agent = name;
    if (current !== undefined) badge.dataset.rank = current;

    // `rank not stated` is shown as a dash rather than a guessed letter. It is still a
    // press target: the first click assigns A, which is the only way an unranked added
    // member can gain a rank now that the panel stepper is gone.
    badge.textContent = current ?? '–';

    const assignable = options.editable && mayAssignRanks(options);
    const next = nextQuickRankOf(current);

    badge.setAttribute(
        'aria-label',
        current === undefined
            ? `Set ${label} to ${rankLabelOf(next)}`
            : `Change ${label} from ${rankLabelOf(current)} to ${rankLabelOf(next)}`
    );
    badge.title = !options.editable
        ? (options.hint ?? 'The agent team is locked here.')
        : !assignable
          ? 'A saved conversation keeps the ranks its harness template defines.'
          : current === undefined
            ? `No rank stated. Click to assign ${rankLabelOf(next)}.`
            : `${rankLabelOf(current)} · click to cycle to ${rankLabelOf(next)}.`;
    // Not the native `disabled` attribute: a disabled button swallows the click, and a
    // rank badge that silently ignores a press is the bug this control fixes. It stays
    // focusable and announces its state, and a press states the real reason when the
    // scope cannot write ranks.
    badge.setAttribute('aria-disabled', assignable ? 'false' : 'true');

    badge.addEventListener('click', (event) => {
        event.stopPropagation();

        if (!assignable) {
            state.result = {
                applied: false,
                message: !options.editable
                    ? (options.hint ?? 'The agent team is locked here.')
                    : 'A saved conversation keeps the ranks its harness template defines; start a new session to change them.'
            };
            state.paint(`rank:${name}`);
            return;
        }

        editDraft(state, name, (draft) => {
            draft.rank = next;
        });
        syncAction(options, state);
        state.paint(`rank:${name}`);
    });

    return badge;
};

// The two explicit membership controls inside the selected agent's panel. R3: the
// tab strip selects WHAT you view; these change WHO is on the team, and each one
// states its effect instead of leaving a disabled control unexplained.
//
// R5/R6 add two more reasons the reader must be told about, in the order the reason
// actually applies: a saved conversation's entry agent is fixed (`canSetEntry: false`),
// and an agent some conversation already runs cannot be removed at all (`threadAgents`).
const createMembershipActions = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    label: string,
    isEntry: boolean,
    isMember: boolean
): HTMLElement => {
    const row = el('div', 'agent-dialog-membership');

    const entry = el('button', 'agent-dialog-action agent-dialog-entry');
    entry.type = 'button';
    entry.dataset.action = 'entry';
    entry.dataset.agent = name;

    const armed = entryTargetOf(options, state) === name;
    const movable = options.editable && maySetEntry(options) && !isEntry;

    // A toggle keeps ONE name and changes state: screen readers announce
    // "Set as entry, pressed", the accent paints the same fact, and the action's label
    // (`Save & set entry`) states what the press will write.
    entry.textContent = 'Set as entry';
    entry.disabled = !movable;
    // `aria-pressed` is the honest state of a toggle, so the pending entry move is
    // visible without a sentence about it.
    entry.setAttribute('aria-pressed', armed ? 'true' : 'false');
    entry.title = !options.editable
        ? (options.hint ?? 'The agent team is locked here.')
        : !maySetEntry(options)
          ? // R5: a saved conversation keeps the entry agent it started with, so the
            // control is not merely busy — it has nothing to do here.
            'The entry agent is fixed for a saved conversation.'
          : isEntry
            ? `${label} is already the entry agent.`
            : armed
              ? // Cancelling must say what the reader gets back: the previous entry
                // agent stays where it was, and nobody's rank moved.
                `Cancel the entry-agent change, so ${label} stays a team member without starting new conversations.`
              : `Make ${label} the entry agent when you save, so a new conversation starts with it. No rank changes, and this does not make it the highest-ranked agent.`;
    entry.addEventListener('click', () => {
        if (!movable) return;

        state.entry = armed ? undefined : name;
        state.result = undefined;
        state.paint('action:entry');
    });

    const remove = el('button', 'agent-dialog-action agent-dialog-remove');
    remove.type = 'button';
    remove.dataset.action = 'remove';
    remove.dataset.agent = name;
    remove.textContent = 'Remove from team';

    // R6: the exact condition the note below repeats (see `isRemovalBlockedByThread`).
    const blockedByThread = isRemovalBlockedByThread(options, name, isEntry);

    // R20: the ENTRY agent always stays (the one member a session cannot detach), so
    // its control is disabled WITH the reason instead of silently missing. For a
    // drafted addition the label is the same and the effect cancels the add. Note that
    // this is a ROUTING rule: a Rank A agent that is not the entry agent is removable.
    remove.disabled = !options.editable || isEntry || blockedByThread;
    remove.title = !options.editable
        ? (options.hint ?? 'The agent team is locked here.')
        : isEntry
          ? 'The entry agent is always part of the team: every harness needs an entry point.'
          : blockedByThread
            ? // The action the reader has to take lives outside this dialog, and it is NOT
              // "delete the conversation": a delete is only a MARK (server
              // `SessionStore.deleteThread`, src/server/sessions.ts:10389 — the row keeps its
              // full transcript and gains `inactive`/`inactiveAt`), so the conversation can
              // never be un-owned that way. The reason names the one action that does release
              // it — deleting the session, which is what the server's own refusal says
              // ("A deleted thread is retained, so removing this agent needs the session
              // deleted.", src/server/sessions.ts:6380).
              'This agent is used by a conversation in this session; deleting that conversation does not release it, so removing the agent needs the session deleted.'
            : isMember
              ? `Take ${label} off the team when you save.`
              : `Cancel the add, so ${label} never joins this team.`;
    remove.addEventListener('click', () => {
        if (remove.disabled) return;

        editDraft(state, name, (draft) => {
            draft.member = false;
        });

        // The agent no longer has a tab, so the view moves to a rostered agent rather
        // than configuring an agent the save would drop.
        if (state.entry === name) state.entry = undefined;
        state.selected = options.entry;
        state.paint('roster');
    });

    row.append(entry, remove);

    return row;
};

// ---------------------------------------------------------------------------
// THE PRESET TURNS EDITOR — the ordered `prefix` history a NEW conversation seeds after
// the instruction block, listed one row per turn in the exact seeded order.
//
// This is NOT the read-only "preset instruction" block R4 deleted, and it revives nothing
// of it: nothing here is a second copy of the instruction text, and there is no revert
// control. Each row edits ONE turn the agent is seeded WITH (role + verbatim content), and
// the action replaces the WHOLE list of an agent it touched. The section exists only when
// the host supplied `options.prefixes`, so a host without the route sees the old dialog.
//
// A band is a SEED with more than one life, and the copy below says which one an edit moves:
// on a harness TEMPLATE it is the history NEW sessions start with, while in a SAVED
// CONVERSATION the accepted write also replaces the band this conversation's own NEXT turn
// runs (`prefixEditorTitleOf` states the full rule, with the engine cross-references).
// ---------------------------------------------------------------------------

// The lock wording mirrors the instruction editor's exactly: the reason lives ON the
// control (R3: no explanation paragraph), and the unlocked sentence names where a save
// lands, because `scope` decides that (R5).
//
// F3 — WHAT AN ACCEPTED BAND WRITE ACTUALLY DOES, per scope, in the reader's words. The
// template sentence below is the one the copy used to state for BOTH scopes, and for a saved
// conversation it understated the write:
//   - A HARNESS TEMPLATE (`scope: 'harness'`): the band is the factory the NEXT session seeds
//     from (`../api.ts updateHarness` → the registry's preset copy → `agent({ prefix })`), and
//     nothing already running moves — "a new conversation" is the honest sentence.
//   - A SAVED CONVERSATION (`scope: 'session'`): the accepted write goes through
//     `../api.ts updateSessionAgent` → `../server/sessions.ts setSessionAgentPrefix` →
//     the engine's `setAgentPrefix` → `core/agent.ts writePrefix`, which moves THREE things at
//     once — this agent's LIVE transcript band, so its DEFAULT conversation runs the new history
//     on its NEXT turn; the `reset()` baseline; and the band a NEW host thread seeds. What it
//     does NOT rewrite is a separate host thread that already exists: each one keeps the
//     transcript it was created with, the same limitation an instruction edit states.
// The sentences stay on the controls (R3) and stay one line each.
const prefixEditorTitleOf = (options: AgentDialogOptions, locked: boolean): string =>
    locked
        ? 'Wait for the current run to finish before changing these preset turns.'
        : isSessionScope(options)
          ? 'A preset turn this agent runs behind in this conversation, from its next turn · a separate conversation it already has keeps its own history.'
          : 'A preset turn this agent starts a new conversation with. Saved on this harness template for new sessions.';

// The visible note under the section label: the SAME two facts as the tooltip above, in the
// shortest form that is still true per scope, because an empty history and a seeded one get the
// same sentence and the reader has to learn from it WHERE their edit lands.
const prefixSectionNoteOf = (options: AgentDialogOptions): string =>
    isSessionScope(options)
        ? 'Turns this agent already has behind it. This conversation is seeded with them from its next turn, and every new or reset conversation of this agent starts from them.'
        : 'Turns this agent already has behind it. A new conversation is seeded with them after its instruction, in this order.';

// The empty state, stated with the same scope rule: clearing the last band is a real change to
// what runs NEXT, not only to whatever the reader opens afterwards.
const prefixEmptyNoteOf = (options: AgentDialogOptions): string =>
    isSessionScope(options)
        ? 'No preset turns · this conversation starts with the instruction alone from its next turn.'
        : 'No preset turns · a new conversation starts with the instruction alone.';

// Removing the LAST turn is the preset editor's version of clearing the instruction box, so the
// control says what that means — per scope, for the same reason as the two sentences above.
const prefixClearTitleOf = (options: AgentDialogOptions): string =>
    isSessionScope(options)
        ? 'Remove this preset turn, so this conversation starts with its instruction alone from its next turn.'
        : 'Remove this preset turn, so a new conversation starts with its instruction alone.';

// The reason a locked control states — the SAME `hint` main.ts supplies that `[+]`,
// `Set as entry` and `Remove from team` carry. Never invented.
const prefixLockReasonOf = (options: AgentDialogOptions): string => options.hint ?? 'The agent team is locked here.';

// Where focus goes after a repaint that changed the list: the CONTENT box of the row the
// reader was working on, which stays enabled wherever the rows moved (a row's own arrow
// button can become disabled by the move). `-1` means the list is empty, and then the Add
// control is the only thing worth holding onto.
const prefixRowFocusOf = (name: string, index: number): string =>
    index < 0 ? `prefix:add:${name}` : `prefix:content:${name}:${index}:0`;

// One row: the role, the verbatim content, and the three controls that reshape the list.
// `data-agent`/`data-index` on every control is what lets the focus layer hand focus back
// to the SAME row after a rebuild (the key carries the agent id and the row's position).
const createPrefixTurnRow = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    label: string,
    turn: AgentDialogPrefixTurn,
    index: number,
    count: number
): HTMLElement => {
    const locked = !options.editable;

    const row = el('div', 'agent-dialog-prefix-row');
    // The order IS the product contract, so a test/inspector can read the seeded order —
    // and a role the dialog did not offer — straight off the DOM.
    row.dataset.agent = name;
    row.dataset.index = String(index);
    row.dataset.role = turn.role;

    const role = el('select', 'agent-dialog-prefix-role field-input field-select');
    role.setAttribute('aria-label', `Role for preset turn ${index + 1} for ${label}`);
    role.dataset.agent = name;
    role.dataset.index = String(index);
    role.title = prefixEditorTitleOf(options, locked);
    role.disabled = locked;
    // THREE options, in the order a reader reaches for them, and no fourth: a `tool` turn
    // answers a `tool_calls` block this field never carries.
    for (const value of PREFIX_TURN_ROLES) {
        const choice = el('option', undefined, value);
        choice.value = value;
        role.append(choice);
    }
    role.value = turn.role;

    // A role change writes the draft and re-arms the action WITHOUT a repaint: the select
    // is the only thing it changes, and a rebuild would move the caret out of a content box
    // the reader may be typing in — the same reason instruction typing never repaints. The
    // row's own `data-role` is updated in place, because the machine fact the DOM exposes
    // must never disagree with the select the reader just changed.
    role.addEventListener('change', () => {
        const next = prefixRoleOf(role.value);
        if (next === undefined) return;

        row.dataset.role = next;
        setPrefixTurnRole(options, state, name, index, next);
        syncAction(options, state);
    });

    const content = el('textarea', 'agent-dialog-prefix-content field-input');
    content.setAttribute('aria-label', `Content for preset turn ${index + 1} for ${label}`);
    content.dataset.agent = name;
    content.dataset.index = String(index);
    content.rows = 3;
    content.spellcheck = false;
    content.placeholder = 'Describe a turn this agent already has behind it.';
    // VERBATIM, never trimmed: the box holds the text the agent is seeded with.
    content.value = turn.content;
    content.title = prefixEditorTitleOf(options, locked);
    content.disabled = locked;

    content.addEventListener('input', () => {
        setPrefixTurnContent(options, state, name, index, content.value);
        syncAction(options, state);
    });

    const tools = el('div', 'agent-dialog-prefix-tools');
    tools.append(
        createPrefixTurnAction(options, state, name, label, index, count, 'up'),
        createPrefixTurnAction(options, state, name, label, index, count, 'down'),
        createPrefixTurnAction(options, state, name, label, index, count, 'remove')
    );

    row.append(role, content, tools);

    return row;
};

// The row-creating press. Like `[+]` for the team, it is a LOCAL draft until the action:
// it appends one empty `user` turn at the END of the list (a new turn is the newest memory,
// and the reader types it in immediately), moves the view to that row and sends nothing.
const createPrefixAddControl = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    label: string
): HTMLButtonElement => {
    const locked = !options.editable;

    const add = el('button', 'agent-dialog-prefix-add');
    add.type = 'button';
    add.dataset.agent = name;
    // T5d: the `+` prefix of the old '+ Add turn' label became the @rightless/icons
    // `plus` glyph; the WORD stays text ('Add turn'), and the accessible name is the
    // button's own `aria-label` (set below), which already said "Add a preset turn …".
    add.append(createGlyphMark(ICON_PLUS, 'agent-dialog-prefix-add-glyph'));
    add.append(document.createTextNode('Add turn'));
    add.setAttribute('aria-label', `Add a preset turn for ${label}`);
    add.disabled = locked;
    add.title = locked
        ? prefixLockReasonOf(options)
        : 'Add an empty preset turn at the end of this history. Saved with the rest when you save.';

    add.addEventListener('click', () => {
        if (add.disabled) return;

        const at = addPrefixTurn(options, state, name);
        state.paint(prefixRowFocusOf(name, Math.max(at, 0)));
    });

    return add;
};

// The whole section, under the instruction: one row per seeded turn, in the order the agent
// is seeded with them, then the Add control. Presence of the section is decided by the
// caller (the host supplied `options.prefixes`), never by the list being empty — an empty
// history is a fact the reader can change, so the section shows its state AND its affordance.
const createPrefixTurnsSection = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    label: string
): HTMLElement => {
    const turns = shownPrefixTurnsOf(options, state, name);

    const group = el('div', 'agent-dialog-prefixes');
    group.dataset.agent = name;
    // `data-count` is the machine-readable length of the list the reader is editing, so a
    // test pins an add/remove/clear without walking the rows.
    group.dataset.count = String(turns.length);
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Preset turns for ${label}`);

    group.append(el('p', 'agent-dialog-label', 'Preset turns'));
    // F3: the sentence is scope-aware, because "a new conversation" is only true of a template
    // write — a conversation's own band is what ITS next turn runs (see `prefixSectionNoteOf`).
    group.append(el('p', 'agent-dialog-field-note agent-dialog-prefix-note', prefixSectionNoteOf(options)));

    if (turns.length === 0) {
        group.append(el('p', 'agent-dialog-prefix-empty', prefixEmptyNoteOf(options)));
    }

    turns.forEach((turn, index) => {
        group.append(createPrefixTurnRow(options, state, name, label, turn, index, turns.length));
    });

    group.append(createPrefixAddControl(options, state, name, label));

    return group;
};

// The three per-row figures come from @rightless/icons — the repo's single icon source —
// through its SVG STRING layer, in the shell-plus-innerHTML construction ./dialog.ts uses.
// 'up'/'down' MOVE a turn earlier/later in the seed order: they are directional moves, not
// expand/collapse affordances, and the repo normalises every directional move onto the
// chevron pair; 'remove' is the close cross. Sized by the `.agent-dialog-prefix-glyph`
// rule in ./agent-dialog.css (the `↑`/`↓`/`×` characters they replaced were sized by the
// button's font-size). The button keeps its accessible name (`aria-label` set in the
// builder below); the mark is decoration — aria-hidden and out of the tab order.
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const PREFIX_GLYPHS: Record<'up' | 'down' | 'remove', string> = {
    up: ICON_CHEVRON_UP,
    down: ICON_CHEVRON_DOWN,
    remove: ICON_CLOSE
};

const createPrefixGlyph = (action: 'up' | 'down' | 'remove'): SVGSVGElement =>
    createGlyphMark(PREFIX_GLYPHS[action], 'agent-dialog-prefix-glyph');

// The one drawing routine for this file's decorated figures (the prefix-row three above
// and the two `plus` buttons below): @rightless/icons markup in an SVG-namespace shell —
// aria-hidden and focusable=false keep every mark out of its control's accessible name
// and the tab order. Sized by the `*-glyph` rules in ./agent-dialog.css and styles.css.
const createGlyphMark = (content: string, className: string): SVGSVGElement => {
    const icon = document.createElementNS(SVG_NAMESPACE, 'svg');

    icon.setAttribute('class', className);
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    icon.innerHTML = content;

    return icon;
};

// The three per-row controls. They deliberately do NOT carry `.agent-dialog-action`: that
// class is the focus layer's key for the MEMBERSHIP pair, whose key is `action:<action>`
// alone. A preset row needs its INDEX as well, so it has its own class and its own
// `prefix:` keys, and neither key can be mistaken for the other.
const createPrefixTurnAction = (
    options: AgentDialogOptions,
    state: DialogState,
    name: string,
    label: string,
    index: number,
    count: number,
    action: 'up' | 'down' | 'remove'
): HTMLButtonElement => {
    const locked = !options.editable;
    // The ends of the list have nowhere to go, and saying so beats a press that does
    // nothing (a disabled control that names its reason is this dialog's convention).
    const atBoundary = (action === 'up' && index === 0) || (action === 'down' && index === count - 1);

    const button = el('button', `agent-dialog-prefix-action agent-dialog-prefix-${action}`);
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.agent = name;
    button.dataset.index = String(index);
    button.append(createPrefixGlyph(action));
    button.setAttribute(
        'aria-label',
        action === 'remove'
            ? `Remove preset turn ${index + 1} from ${label}`
            : `Move preset turn ${index + 1} of ${label} ${action === 'up' ? 'earlier' : 'later'}`
    );
    button.disabled = locked || atBoundary;
    button.title = locked
        ? prefixLockReasonOf(options)
        : atBoundary
          ? action === 'up'
              ? 'This is the first preset turn: it is seeded straight after the instruction.'
              : 'This is the last preset turn: it is the newest memory a new conversation starts with.'
          : action === 'remove'
            ? count === 1
                ? // The last turn of the list: removing it clears the whole preset history,
                  // and the delta reports that as an explicit []. F3: the sentence names the
                  // scope the clear lands on, so a conversation's reader is not told the
                  // current chat keeps running the old band.
                  prefixClearTitleOf(options)
                : 'Remove this preset turn when you save.'
            : `Move this preset turn one place ${action === 'up' ? 'earlier' : 'later'} in the order a new conversation is seeded with.`;

    button.addEventListener('click', () => {
        if (button.disabled) return;

        if (action === 'remove') {
            removePrefixTurn(options, state, name, index);

            const left = shownPrefixTurnsOf(options, state, name).length;
            state.paint(prefixRowFocusOf(name, left === 0 ? -1 : Math.min(index, left - 1)));
            return;
        }

        const delta = action === 'up' ? -1 : 1;
        if (!movePrefixTurn(options, state, name, index, delta)) return;

        // Focus follows the row the reader moved, not the position it came from.
        state.paint(prefixRowFocusOf(name, index + delta));
    });

    return button;
};

// The full body, built off-document so the module stays testable without the app
// shell. `state` is the local draft layer: a paint reads it and never writes the
// server.
const buildContent = (options: AgentDialogOptions, state: DialogState): HTMLElement => {
    const root = el('div', 'agent-dialog');

    const roster = rosterOf(options, state);

    // A drafted removal (or a server refresh) can leave the viewed agent with no tab.
    // Fall back to the entry agent, then to whatever the roster does hold.
    const selected = roster.includes(state.selected)
        ? state.selected
        : roster.includes(options.entry)
          ? options.entry
          : (roster[0] ?? options.entry);
    state.selected = selected;

    // R20: an armed entry move onto an agent that just left the roster is dropped, and
    // so is a rank draft on a leaving agent (`rankDeltasOf` filters to the roster, so
    // the request can never name a non-member).
    if (state.entry !== undefined && !roster.includes(state.entry)) state.entry = undefined;

    // The viewed agent's visible name: the library title when the catalogue describes it, and the
    // name the reader typed for a member this conversation invented (T7b, `memberTitleOf`). The
    // SAME string feeds the panel's aria-labels and the model select, so the header, the tab and
    // the editor can never name two different owners for one configuration.
    const label = memberTitleOf(options, state, selected);
    const isMember = options.members.includes(selected);
    // R20: ENTRY is routing (which agent a new conversation starts with) and says
    // nothing about authority.
    const isEntry = selected === options.entry;
    const isAdded = isDraftedAddition(options, state, selected);
    const draft = state.drafts.get(selected) ?? {};

    // --- the team tabs (the only listing) ----------------------------------
    const chooser = el('section', 'agent-dialog-section agent-dialog-chooser');

    // T7: THE DEFAULT MODEL. Both scopes get it, because both have a model the inherited
    // members run — what differs is the write. A harness template moves its stored
    // `default_model`; a saved conversation (T7b) has no such field and no route that could
    // move the frozen template's baseline, so main.ts writes the choice as the model of every
    // member that follows this default (see `applySessionConfiguration`). The control sits
    // ABOVE the tab strip because it governs every inherited member; its draft is read by
    // every per-agent select below, and a change rebuilds the body so all `Inherit · <model>`
    // labels move at once.
    const isSession = isSessionScope(options);
    const defaultRow = el('label', 'agent-dialog-default-model');
    defaultRow.append(el('span', 'agent-dialog-label', 'Default model'));
    defaultRow.append(
        createDefaultModelSelect({
            value: shownDefaultModelOf(options, state),
            catalogue: options.models.catalogue,
            ...(isSession
                ? { session: true, fallbackModel: sessionDefaultFallbackOf(options) }
                : options.models.fallbackModel === undefined
                  ? {}
                  : { fallbackModel: options.models.fallbackModel }),
            editable: options.editable && options.models.editable,
            onChange: (choice: string) => {
                state.defaultModel = choice;
                state.result = undefined;
                // A full rebuild, not an in-place label swap: every tab's inherit
                // option and the top select itself must agree, and drafts (including
                // instruction text) live in `state`, so nothing the reader typed is
                // lost. The focus key puts the caret back on this select.
                state.paint('default-model');
            }
        })
    );
    chooser.append(defaultRow);

    const tabs = el('div', 'agent-dialog-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Agent team');
    tabs.setAttribute('aria-orientation', 'horizontal');

    const addable = addableOf(options, state);
    // The live set, seeded onto every tab so a rebuild cannot drop a working agent's
    // ring (later frames go through `paintActivity`, which never rebuilds).
    const activity = new Set(options.activity ?? []);

    for (const member of roster) {
        const title = memberTitleOf(options, state, member);
        const active = member === selected;

        const tab = el('div', 'agent-dialog-tab agent-dialog-agent');
        tab.setAttribute('role', 'tab');
        tab.id = `agent-dialog-tab-${member}`;
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        tab.setAttribute('aria-controls', 'agent-dialog-config');
        // Roving tabindex: one tab stop for the whole strip, arrows move inside it.
        tab.tabIndex = active ? 0 : -1;
        // R4 (T5): the badge is painted with its agent's tone, so the roster answers
        // "which badge is which agent" with the SAME colour the transcript tiles and the
        // composer button already use. Painting the badge (not the inner name span) is
        // what makes that possible in one call: `--agent-color` inherits down to
        // `.agent-dialog-agent-name`, and the rebuild in `paint()` re-reads the same
        // page-lifetime assignment, so switching tabs or a live refresh never recolours
        // a badge. The badge's own border stays `--border`/`--accent` because that is the
        // channel for selection and ACTIVITY — identity colour and state colour must stay
        // readable as two different facts.
        //
        // `data-agent`/`data-rank`/`data-entry` are the same team facts the deck's tiles
        // and the create form expose, so a test/inspector reads the roster the same way
        // from any host, and ui/activity.ts keeps painting these nodes
        // (`paintAgentColor` writes the same canonical id). R20: `data-rank` carries the
        // letter (absent when no rank is stated) and `data-entry` marks the one routing
        // agent — several tabs may read `data-rank="A"` at the same time.

        // The rank data is untouched (R3): the letter for the pill and the machine hook, and
        // the FULL sentence for the accessible name below. `rankLabelOf` (contract.ts:163)
        // still owns the `Rank A` wording, so nothing about the rank's MEANING moved — only
        // where the letter is drawn.
        const memberRank = shownRankOf(options, state, member);
        const memberRankText = memberRank === undefined ? 'rank not stated' : rankLabelOf(memberRank);

        paintAgentColor(tab, member);
        if (memberRank !== undefined) tab.dataset.rank = memberRank;
        if (member === options.entry) tab.dataset.entry = 'true';
        if (isDraftedAddition(options, state, member)) tab.dataset.added = 'true';
        tab.setAttribute(
            'aria-label',
            `Configure ${title} · ${memberRankText}${member === options.entry ? ' · entry agent' : ''}`
        );
        tab.title = `View and edit ${title}’s model and instruction.`;

        // `data-activity`/`aria-busy` are what ui/activity.ts `paintActivity` writes on
        // the next frame; seeding them here keeps a rebuild truthful for EVERY member,
        // not only the viewed one.
        if (activity.has(member)) {
            tab.dataset.activity = 'active';
            tab.setAttribute('aria-busy', 'true');
        }

        // The model line reads the same map the select is built from, so every chip
        // states the model its agent would run. A draft model wins for THAT member, so
        // switching tabs keeps every edit visible where it was made.
        // The chip's text row (2026-11-20): `(A) Name        merge/ds4-flash`. The rank
        // is the FIRST control, the name follows it, and the model sits at the right
        // edge. EVERY chip carries the model select, so picking a model never requires
        // viewing that agent first.
        tab.append(createRankBadge(options, state, member, title));
        tab.append(el('span', 'agent-dialog-agent-name', title));

        const memberDraft = state.drafts.get(member) ?? {};
        const modelCell = el('span', 'agent-dialog-agent-model');
        modelCell.append(
            createAgentModelSelect(member, title, {
                ...options.models,
                // T7: the CURRENT top-default draft wins for every tab, so choosing a
                // harness default updates every `Inherit · <model>` label on this same
                // paint. Session scope ignores it when a binding baseline is known
                // (`inheritedModels` wins inside the select).
                defaultModel: shownDefaultModelOf(options, state),
                models: {
                    ...options.models.models,
                    ...(memberDraft.model === undefined ? {} : { [member]: memberDraft.model })
                },
                onChange: (name: string, choice: string) => {
                    editDraft(state, name, (entry) => {
                        entry.model = choice;
                    });
                    syncAction(options, state);
                }
            })
        );
        tab.append(modelCell);

        tab.addEventListener('click', (event) => {
            // The rank badge and the model select are their own controls. A press on
            // either must not also move the view (the select would be rebuilt away
            // mid-choice); every other point of the chip is the tab's select target.
            const target = event.target;
            if (
                target instanceof Element &&
                target.closest('.agent-dialog-agent-rank, .agent-dialog-agent-model') !== null
            ) {
                return;
            }

            // A tab switch is a VIEW change: nothing is sent, no rank moves, no entry move.
            selectMemberTab(options, state, member);
        });

        // A role="tab" div has no native Enter/Space activation, so it gets the same
        // press a pointer has. Only the chip itself handles this: the rank badge and
        // model select inside it keep their own keys.
        tab.addEventListener('keydown', (event) => {
            if (event.target !== tab) return;

            const keyboard = event as KeyboardEvent;
            if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return;

            keyboard.preventDefault();
            selectMemberTab(options, state, member);
        });

        tabs.append(tab);
    }

    // Arrow keys move the selection inside the strip (automatic activation: switching
    // a view has no side effect, so there is nothing to confirm with Enter). A key
    // press inside the rank badge or the model select belongs to THOSE controls: the
    // strip must not swallow their arrows or activation keys.
    tabs.addEventListener('keydown', (event: Event) => {
        const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
        const keyboard = event as KeyboardEvent;
        if (!keys.includes(keyboard.key)) return;

        const target = event.target;
        if (
            target instanceof Element &&
            target.closest('.agent-dialog-agent-rank, .agent-dialog-agent-model') !== null
        ) {
            return;
        }

        const nodes = Array.from(tabs.querySelectorAll<HTMLElement>('.agent-dialog-tab'));
        if (nodes.length === 0) return;

        const at = nodes.findIndex((node) => node.dataset.agent === state.selected);
        const next =
            keyboard.key === 'Home'
                ? 0
                : keyboard.key === 'End'
                  ? nodes.length - 1
                  : keyboard.key === 'ArrowRight'
                    ? (Math.max(at, 0) + 1) % nodes.length
                    : (Math.max(at, 0) - 1 + nodes.length) % nodes.length;

        const moved = nodes[next]?.dataset.agent ?? '';
        if (moved === '' || moved === state.selected) return;

        keyboard.preventDefault();
        selectMemberTab(options, state, moved);
    });

    // `[+]` is a HEADER action now (see `buildHeaderAction`): it sits exactly where
    // the close button used to, and the strip below holds only the roster.
    chooser.append(tabs);

    // A session's picker also opens when the catalogue is exhausted, because the
    // "New agent" form is still something to offer there (R7). A catalogue-only host has
    // nothing left to add, so it renders no empty group.
    if (state.adding && options.editable && (addable.length > 0 || allowsCustomAgent(options))) {
        const picker = createAddPicker(options, state);
        if (picker !== undefined) chooser.append(picker);
    }

    root.append(chooser);

    // --- the selected agent's configuration --------------------------------
    const config = el('section', 'agent-dialog-section agent-dialog-config');
    config.id = 'agent-dialog-config';
    config.setAttribute('role', 'tabpanel');
    config.setAttribute('aria-labelledby', `agent-dialog-tab-${selected}`);
    config.dataset.agent = selected;

    // Model + rank ----------------------------------------------------------
    // Both facts live in the chip above (2026-11-20): the rank badge is the quick
    // cycler at the name's front, and the viewed member's model is the select at the
    // chip's right edge. The config panel therefore starts with the instruction and
    // keeps only the membership actions below it.

    // Instruction -----------------------------------------------------------
    // R4: exactly ONE instruction control, holding the FULL instruction the agent runs
    // (identity plus its guidelines when nothing has been saved). The read-only "preset"
    // block and the revert control are gone: the box's own text is the whole truth, and
    // clearing it is how the default comes back.
    const instructionLocked = !options.editable;

    config.append(el('p', 'agent-dialog-label', 'Instruction'));

    const instruction = el('textarea', 'agent-dialog-instruction field-input');
    instruction.setAttribute('aria-label', `Instruction for ${label}`);
    instruction.rows = 8;
    instruction.spellcheck = false;
    instruction.placeholder = 'Describe what this agent should do.';
    instruction.value = draft.instruction ?? baselineInstructionOf(options, selected);
    // A locked instruction is shown as disabled text, never as an editable box whose
    // typing would be silently thrown away. The reason lives on the control (R3: no
    // explanation paragraph), and the text stays readable.
    instruction.disabled = instructionLocked;
    // R3: the reason lives ON the control (no explanation paragraph), and R5: the
    // unlocked sentence names the scope a save actually writes, because "saved" alone no
    // longer says where. The locked branch is only ever a run/submit in flight — a saved
    // conversation edits its own instructions now, so it never reaches here.
    instruction.title = instructionLocked
        ? 'Wait for the current run to finish before changing this instruction.'
        : isSessionScope(options)
          ? 'The instruction this agent runs in this conversation.'
          : 'The instruction this agent runs. Saved on this harness template for new sessions.';

    // Typing only updates the draft and re-arms the action: a full repaint here would
    // move the caret and interrupt the reader.
    instruction.addEventListener('input', () => {
        editDraft(state, selected, (entry) => {
            entry.instruction = instruction.value;
        });
        syncAction(options, state);
    });

    config.append(instruction);

    // Preset turns (the underload agent `prefix`) ----------------------------
    // The section sits DIRECTLY under the instruction, because that is where the seeded
    // order continues: instruction, then these turns, then the conversation. Presence of
    // the map is the only capability test — a host without the route renders nothing here,
    // which is what keeps the old dialog byte-identical.
    if (editsPrefixTurns(options)) {
        config.append(createPrefixTurnsSection(options, state, selected, label));
    }

    // Membership ------------------------------------------------------------
    // R3: no checkbox and no prose. `[+]` adds, this row removes.
    //
    // R20's other rank-era control — the badge — lives at the front of the chip above;
    // this row holds the membership pair, each scoped to THIS member: `Set as entry`
    // moves the routing role, which is a separate fact from rank.
    // Conservative by construction: viewing a tab never changes the team, and the ENTRY
    // agent (the routing agent, whatever its rank) can never be removed.
    config.append(createMembershipActions(options, state, selected, label, isEntry, isMember));

    // R6: the thread reason repeated where it is visible. A disabled button's `title` is
    // not reachable by keyboard or by a screen reader in reading order, so the panel
    // states the block itself — and names the action that lifts it.
    if (isRemovalBlockedByThread(options, selected, isEntry)) {
        config.append(
            el(
                'p',
                'agent-dialog-field-note agent-dialog-inuse',
                'This agent is in use by a conversation and cannot be removed.'
            )
        );
    }

    // An added agent is not on the team until the action runs, so the panel says so
    // rather than reading as saved state.
    if (isAdded) {
        config.append(
            el('p', 'agent-dialog-field-note', `${label} joins the team when you save · nothing is sent yet.`)
        );
    }

    root.append(config);

    // --- the footer: verdict + the one action (bottom right) ----------------
    const footer = el('div', 'agent-dialog-footer');

    const note = el('p', 'agent-dialog-footer-note', '');
    note.id = 'agent-dialog-footer-note';
    note.textContent = state.result === undefined ? footerNoteOf(options, state) : state.result.message;

    // A failed save gets its own status line (role=status), so the reader who pressed
    // the action hears the refusal even though the dialog stayed open.
    const error = el('p', 'agent-dialog-error', '');
    error.setAttribute('role', 'status');

    if (state.result !== undefined && !state.result.applied) {
        error.textContent = state.result.message;
        note.textContent = footerNoteOf(options, state);
    }

    const apply = el('button', 'agent-dialog-apply button primary');
    apply.type = 'button';
    apply.dataset.agent = selected;
    // R20: the label names which of the two independent effects the press writes
    // (an entry move, a rank assignment, or neither), so no wording ever claims a
    // promotion of a single lead agent.
    apply.textContent = applyLabelOf(options, state);
    // The action is always pressable (only an in-flight write disables it): a press
    // with a delta writes it, a press without one dismisses the dialog — the tooltip
    // states which outcome the next press has.
    apply.disabled = state.applying;
    apply.title = applyTitleOf(options, state);

    apply.addEventListener('click', () => {
        if (state.applying) return;

        if (changesPending(options, state)) {
            void submit(options, state);
            return;
        }

        // Nothing to write: the press dismisses the dialog through the same close
        // path as the backdrop and Escape, which drops the drafts — an empty delta is
        // exactly the case where dropping them loses nothing a save would have carried.
        state.dismiss();
    });

    footer.append(note, error, apply);
    root.append(footer);

    // Every handler above closes over `state`, and the shared helpers (syncAction,
    // paintActivity) query the LIVE body — so the root just built is the state's
    // root from here on. Assigning it inside the builder is what keeps the initial
    // open (which has no modal handle yet) and every later repaint identical.
    state.root = root;

    return root;
};

// The single write path. Kept here (not in the JSX closure) so the apply/reject
// rules are readable in one place.
const submit = async (options: AgentDialogOptions, state: DialogState): Promise<void> => {
    // A second press while one PATCH is in flight is ignored, not queued: the first
    // request already carries every current draft.
    if (state.applying) return;

    const changes = changesOf(options, state);

    state.applying = true;
    state.result = undefined;

    // The busy state is painted by mutating the live action, NOT by rebuilding: a
    // rebuild would replace the button the reader just pressed and drop the focus.
    const busy = state.root.querySelector<HTMLButtonElement>('.agent-dialog-apply');
    if (busy !== null) {
        busy.disabled = true;
        busy.title = 'Saving…';
        busy.setAttribute('aria-busy', 'true');
    }

    try {
        const result = await options.onApply(changes);

        state.applying = false;

        if (result.applied) {
            // Confirmed: the drafts fold into the baseline main.ts delivers through
            // `update()`, so clearing them here leaves the truthful text on screen.
            state.drafts.clear();
            state.entry = undefined;
            state.adding = false;
            // T7: the top default was written too (or was untouched); either way the
            // confirmed baseline arrives through `update()`, so the draft must go.
            state.defaultModel = undefined;
            state.result = { applied: true, message: result.message ?? 'Saved.' };
        } else {
            // Refused or dropped: keep EVERY draft, stay open, and say why.
            state.result = {
                applied: false,
                message: result.message ?? 'The change was not saved. Your edits are still here.'
            };
        }
    } catch (error: unknown) {
        state.applying = false;
        state.result = {
            applied: false,
            message:
                error instanceof Error && error.message.trim().length > 0
                    ? error.message
                    : 'The change was not saved. Your edits are still here.'
        };
    }

    state.paint('apply');
};

// A stable description of the focused control, so a content rebuild can put focus
// back on the SAME logical control. Values are agent ids / aria-labels, not DOM
// references: the old nodes are discarded when the body is replaced.
const focusKeyOf = (root: HTMLElement): string | undefined => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !root.contains(active)) return undefined;

    if (active.classList.contains('agent-dialog-add')) return 'add';

    // The chip's two quick controls are checked BEFORE the chip: both live inside the
    // tab, and a rebuild must not hand their focus back to the whole badge.
    const rank = active.closest<HTMLElement>('.agent-dialog-agent-rank');
    if (rank !== null) return `rank:${rank.dataset.agent ?? ''}`;

    // T7: the harness default select. A top change rebuilds the whole body, so this
    // key is what keeps focus on the control the reader just used.
    if (active.closest<HTMLElement>('.agent-dialog-default-model-select') !== null) return 'default-model';

    const model = active.closest<HTMLSelectElement>('.agent-model-select');
    if (model !== null) return `model:${model.getAttribute('aria-label') ?? ''}`;

    const tab = active.closest<HTMLElement>('.agent-dialog-tab');
    if (tab !== null) return `tab:${tab.dataset.agent ?? ''}`;

    const option = active.closest<HTMLElement>('.agent-dialog-add-option');
    if (option !== null) return `add:${option.dataset.agent ?? ''}`;

    // R7: the custom-name field. The typed value lives on the node itself, so the key
    // only has to land the caret back inside that field (no per-character state).
    if (active.closest<HTMLElement>('.agent-dialog-add-input') !== null) return 'add-input';

    // The preset-turn editor (the agent `prefix`). Rows have no stable node and no
    // aria-label identity worth keying on — the ROW POSITION is the identity — so every key
    // here carries the agent id AND the index (see `prefixTargetOf`).
    const prefixAdd = active.closest<HTMLElement>('.agent-dialog-prefix-add');
    if (prefixAdd !== null) return `prefix:add:${prefixAdd.dataset.agent ?? ''}`;

    const prefixRole = active.closest<HTMLSelectElement>('.agent-dialog-prefix-role');
    if (prefixRole !== null) {
        return `prefix:role:${prefixRole.dataset.agent ?? ''}:${prefixRole.dataset.index ?? ''}`;
    }

    const prefixContent = active.closest<HTMLTextAreaElement>('.agent-dialog-prefix-content');
    if (prefixContent !== null) {
        // The caret is part of the box, exactly as it is for the instruction editor.
        return `prefix:content:${prefixContent.dataset.agent ?? ''}:${prefixContent.dataset.index ?? ''}:${
            prefixContent.selectionStart ?? 0
        }`;
    }

    const prefixAction = active.closest<HTMLElement>('.agent-dialog-prefix-action');
    if (prefixAction !== null) {
        return `prefix:action:${prefixAction.dataset.action ?? ''}:${prefixAction.dataset.agent ?? ''}:${
            prefixAction.dataset.index ?? ''
        }`;
    }

    const action = active.closest<HTMLElement>('.agent-dialog-action');
    if (action !== null) return `action:${action.dataset.action ?? ''}`;

    const instruction = active.closest<HTMLTextAreaElement>('.agent-dialog-instruction');
    if (instruction !== null) {
        // The caret travels with the key, so a rebuild cannot restart the reader at
        // the beginning of a long instruction.
        return `instruction:${instruction.getAttribute('aria-label') ?? ''}:${instruction.selectionStart ?? 0}`;
    }

    const apply = active.closest<HTMLButtonElement>('.agent-dialog-apply');
    if (apply !== null) return `apply:${apply.dataset.agent ?? ''}`;

    // R4: no `revert` and no read-only `preset` details any more — the instruction box
    // above is still the only INSTRUCTION control, so those keys can never be produced. The
    // `prefix:` keys above belong to the editable preset-HISTORY editor, a different thing
    // that has no revert control of its own (its list is edited row by row).
    return undefined;
};

// The preset editor's rows are addressed by AGENT + POSITION: a rebuild replaces every row
// node, and the only stable description of one is where it sits in the seeded order. The
// key layouts are `add:<agent>`, `role:<agent>:<index>`, `content:<agent>:<index>[:<caret>]`
// and `action:<action>:<agent>:<index>`. Agent ids cannot contain a `:` (the server's
// `^[a-z][a-z0-9_-]*$` name pattern, which the `[+]` name form validates too), so splitting
// on `:` is unambiguous.
const prefixTargetOf = (root: HTMLElement, rest: string): HTMLElement | null => {
    const cut = rest.indexOf(':');
    const kind = cut < 0 ? rest : rest.slice(0, cut);
    const tail = cut < 0 ? '' : rest.slice(cut + 1);

    if (kind === 'add') {
        return root.querySelector<HTMLElement>(`.agent-dialog-prefix-add[data-agent="${tail}"]`);
    }

    if (kind === 'action') {
        const [action = '', agent = '', index = ''] = tail.split(':');

        return root.querySelector<HTMLElement>(
            `.agent-dialog-prefix-action[data-action="${action}"][data-agent="${agent}"][data-index="${index}"]`
        );
    }

    // `role` and `content` share the `<agent>:<index>` tail (a content key carries the
    // caret after it, which `focusByKey` reads off the key itself).
    const [agent = '', index = ''] = tail.split(':');
    const selector = kind === 'role' ? '.agent-dialog-prefix-role' : '.agent-dialog-prefix-content';

    return (
        Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
            (element) => element.dataset.agent === agent && element.dataset.index === index
        ) ?? null
    );
};

// Find the equivalent control in the rebuilt body and focus it. A control that is
// missing or disabled is NOT focused (a model select can become disabled while a run
// starts, and claiming it would be a lie); the reader is then handed the active tab,
// which is the control that re-orients the whole form. The rule exists so a rebuild
// can never drop focus onto <body> while the dialog is open — the case that happens
// after a save or a removal, when the control that held focus may be gone.
const targetOf = (root: HTMLElement, key: string): HTMLElement | null => {
    if (key === 'add') return root.querySelector<HTMLElement>('.agent-dialog-add');
    if (key === 'add-first') return root.querySelector<HTMLElement>('.agent-dialog-add');
    // T7: the harness default select, restored after the top-change rebuild.
    if (key === 'default-model') return root.querySelector<HTMLElement>('.agent-dialog-default-model-select');

    // R7: the custom-name field, so a live refresh while the picker is open keeps the
    // reader in the box they are typing in.
    if (key === 'add-input') return root.querySelector<HTMLElement>('.agent-dialog-add-input');
    if (key === 'roster') return root.querySelector<HTMLElement>('.agent-dialog-tab[aria-selected="true"]');

    const separator = key.indexOf(':');
    const kind = key.slice(0, separator);
    const rest = key.slice(separator + 1);

    // The preset editor has its own addressing (agent + row position), so it resolves in
    // one helper instead of adding three more branches here.
    if (kind === 'prefix') return prefixTargetOf(root, rest);

    if (kind === 'action') {
        return root.querySelector<HTMLElement>(`.agent-dialog-action[data-action="${rest}"]`);
    }

    if (kind === 'rank') {
        return root.querySelector<HTMLElement>(`.agent-dialog-agent-rank[data-agent="${rest}"]`);
    }

    if (kind === 'tab') {
        return (
            Array.from(root.querySelectorAll<HTMLElement>('.agent-dialog-tab')).find(
                (element) => element.dataset.agent === rest
            ) ?? null
        );
    }

    if (kind === 'add') {
        const option = Array.from(root.querySelectorAll<HTMLElement>('.agent-dialog-add-option')).find(
            (element) => element.dataset.agent === rest
        );

        // The picker closes as the add is drafted, so the new tab is the control that
        // keeps the reader's place.
        return option ?? root.querySelector<HTMLElement>(`.agent-dialog-tab[data-agent="${rest}"]`);
    }

    if (kind === 'instruction') {
        // `instruction:<aria-label>:<caret>` — split on the LAST colon so an
        // aria-label containing a colon still resolves.
        const cut = rest.lastIndexOf(':');
        const name = cut < 0 ? rest : rest.slice(0, cut);

        return (
            Array.from(root.querySelectorAll<HTMLTextAreaElement>('.agent-dialog-instruction')).find(
                (element) => element.getAttribute('aria-label') === name
            ) ?? null
        );
    }

    if (kind === 'model') {
        return (
            Array.from(root.querySelectorAll<HTMLElement>('.agent-model-select')).find(
                (element) => element.getAttribute('aria-label') === rest
            ) ?? null
        );
    }

    if (kind === 'apply') {
        return (
            Array.from(root.querySelectorAll<HTMLElement>('.agent-dialog-apply')).find(
                (element) => element.dataset.agent === rest
            ) ?? null
        );
    }

    return null;
};

const focusByKey = (root: HTMLElement, key: string): void => {
    // The picker's first option is where `[+]` focus goes when the list opens. A session
    // whose catalogue is already exhausted has no option, so its name field is the
    // control the reader came for (R7).
    if (key === 'add-first') {
        (
            root.querySelector<HTMLElement>('.agent-dialog-add-option') ??
            root.querySelector<HTMLElement>('.agent-dialog-add-input')
        )?.focus();
        return;
    }

    const target = targetOf(root, key);

    if (target !== null && !(target as HTMLButtonElement | HTMLSelectElement).disabled) {
        target.focus();

        // The caret is part of the instruction control's identity: a rebuild must not
        // restart the reader at the beginning of a long prompt.
        if (target instanceof HTMLTextAreaElement) {
            const cut = key.lastIndexOf(':');
            const caret = Number(cut < 0 ? '' : key.slice(cut + 1));
            if (Number.isFinite(caret)) target.setSelectionRange(caret, caret);
        }

        return;
    }

    focusTab(root, '');
};

// Open one agent dialog. main.ts keeps the returned handle, updates it on chrome
// rebuilds (`update`) and closes it on a lifecycle change (`close`).
// `AgentDialogOptions.ranks` is required — the shell always passes the map it read from the card,
// empty when the definition states no rank — and the dialog reads it on EVERY paint. Normalising it
// once per options object (at open and on each `update`) means a caller that states no ranks still
// gets an honest dialog: each rank badge says "rank not stated" instead of the body throwing on
// `undefined[name]`. No rank is inferred — an unstated letter stays unstated.
const optionsWithRanks = (options: AgentDialogOptions): AgentDialogOptions =>
    options.ranks === undefined ? { ...options, ranks: {} } : options;

export const openAgentDialog = (initial: AgentDialogOptions): AgentDialog => {
    // The live options: `update()` replaces them, and the body's own handlers always
    // read the newest server state.
    let options = optionsWithRanks(initial);

    const state: DialogState = {
        drafts: new Map<string, AgentDraft>(),
        // The entry agent is the agent the reader is most likely here to look at.
        selected: initial.entry,
        entry: undefined,
        adding: false,
        applying: false,
        // Replaced by the first paint below.
        root: el('div', 'agent-dialog'),
        paint: () => undefined,
        dismiss: () => undefined
    };

    let open = true;
    let handle: DialogHandle | undefined;

    // The lifecycle callback is OPEN-time wiring: `update()` replaces the paint
    // options (members/entry/ranks/models/instructions/onApply) with a fresh object from
    // main.ts that carries no `onClose`, so the dismissal handler must be captured
    // here or a refresh while the dialog is open would silently drop the host's
    // handle-clearing and focus-return logic.
    const onClose = initial.onClose;

    // Rebuild the body and the header action in place. `focusKey` overrides the
    // derived key only for a handler that knows which control it belongs to;
    // otherwise the live focus is captured first, from the whole panel (the `[+]` now
    // lives in the header), so an update never drops the reader on the backdrop.
    const paint = (focusKey?: string): void => {
        const scope = handle?.element ?? state.root;
        const key = focusKey ?? focusKeyOf(scope);
        const content = buildContent(options, state);

        if (handle === undefined) return;
        handle.update({
            title: dialogTitle(options, state),
            content,
            headerAction: createAddControl(options, state)
        });
        if (key !== undefined) focusByKey(handle.element, key);
    };

    state.paint = paint;
    // The apply press's dismissal path: the modal layer's own close, which fires the
    // open-time dismissal handler (the drafts are dropped there). Reads the live
    // `handle`, so it works from the very first click after mount.
    state.dismiss = (): void => {
        handle?.close();
    };

    // `buildContent` seeds `state.root`, so activity and the action re-sync work from
    // the very first paint.
    const content = buildContent(options, state);

    handle = openDialog({
        title: dialogTitle(options, state),
        content,
        // R3 (2026-11-20): the header carries the `[+]` where the close X used to be.
        // Dismissal is the backdrop, Escape, or the Save press with nothing to write —
        // all three still drop the drafts through `onClose`.
        headerAction: createAddControl(options, state),
        showClose: false,
        onClose: () => {
            open = false;
            // Dismissal discards every draft: nothing was ever sent, so there is
            // nothing to roll back.
            state.drafts.clear();
            state.entry = undefined;
            state.adding = false;
            state.applying = false;
            state.result = undefined;
            onClose?.();
        }
    });

    return {
        get isOpen(): boolean {
            return open;
        },
        close(): void {
            if (!open) return;
            open = false;
            handle?.close();
        },
        update(next: AgentDialogOptions): void {
            if (!open) return;

            options = optionsWithRanks(next);

            // The selected agent may have left the roster or the catalogue. Fall back
            // to the entry agent rather than configuring an agent the server can no
            // longer reach.
            if (!rosterOf(next, state).includes(state.selected)) state.selected = next.entry;
            if (state.entry !== undefined && !rosterOf(next, state).includes(state.entry)) {
                state.entry = undefined;
            }

            // An open picker with nothing left to add would render an empty group — but
            // a session's picker still has the name form, so it stays open (R7).
            if (state.adding && !allowsCustomAgent(next) && addableOf(next, state).length === 0) {
                state.adding = false;
            }

            paint();
        },
        paintActivity(active: ReadonlySet<string>): void {
            if (!open) return;
            paintAgentActivity(state.root, active);
        }
    };
};
