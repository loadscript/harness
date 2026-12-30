// The browser client for the harness control plane — CANONICAL CONTRACT ONLY (T14).
//
// One root, one vocabulary: every request this module makes is built from
// `HARNESS_ROUTES` (@loadscript/harness/shared/harness-api, generated from the
// Rust contract manifest) against `HARNESS_API_ROOT` = `/v1/harness`.
// The legacy `/api` mount, the `/views` mirror, and the `text/event-stream`
// observer are GONE from this file: realtime lives in ./stream.ts (the
// `harness.v1` WebSocket). The regenerate/sample preview SSE clients are the
// exception and are implemented by ./sse.ts below.
//
// WHY THE SHAPE OF EVERY FUNCTION HERE IS "SMALL + NAMED":
// the payload rule of the contract is that a client never receives a document it
// did not ask for. `GET /sessions/{id}` answers a metadata row (no turns, no
// threads, no definition); the turn rows, thread roster, queue, actions, usage,
// definition, toolbox, agents, and commands are each their OWN bounded page. So
// the boot cost of this UI is a constant, and a 6-session catalogue costs
// `limit` rows instead of ~50 MB of recorded events.
//
// Paging: every collection read takes an explicit `cursor`/`limit` and returns
// the generated page DTO (`PageMeta` + `items`). `pageParams` clamps `limit` into
// `HARNESS_PAGE_LIMIT` (default 25, unbounded maximum) so a caller cannot ask for an
// unbounded page by accident. Nothing in this module loops pages implicitly —
// the caller (./view-api.ts, ./main.ts) decides when the user asked for more. The ONE
// exception is `listAllTools`, the tools-catalogue collector: the Tools view is a
// catalogue the reader expects complete, so that read asks for the contract's largest
// page and walks `next_cursor` itself, under a pass guard (see its header).
//
// Revisions/epochs: `requestResource` returns the parsed body PLUS the
// `X-Harness-Epoch` / `X-Harness-Revision` headers, which is how a caller learns
// the counter it is comparing a stream frame against. `request` stays the
// body-only path used by every read that does not reconcile a revision.
//
// ROOT RESOLUTION (the UI is server-agnostic: the same bundle dials whatever root
// this browser was told to dial):
//   1. `?apiRoot=` on the page URL (validated, runtime → trust-gated);
//   2. the "Harness server URL" saved in this browser by the Endpoint & model dialog
//      (`API_ROOT_STORAGE_KEY`, validated on write — see `saveApiRootSetting`);
//   3. server-injected config (`window.__HARNESS_CONFIG__.apiRoot` or
//      `<meta name="harness-api-root">`), also runtime → trust-gated;
//   4. build-time `VITE_HARNESS_API` (operator data → trusted);
//   5. on a GitHub Pages host: the local/LAN gateway chain in ./deployment.ts
//      (every entry already names `/v1/harness`), probed by `ensureApiRoot`;
//   6. `HARNESS_API_ROOT` (`/v1/harness`) — the standalone and the gateway mount
//      answer the same path, so there is no per-mount root any more. A UI served at
//      `http://localhost:8180` therefore talks to `http://localhost:8180/v1/harness`
//      with no configuration at all, which is the default the dialog shows.
//
// The ladder above is the DEFAULT resolution. A host app that owns its own root
// resolution (the standalone Chat app) may call `pinApiRoot` BEFORE its first
// request; the pin outranks every source above, drops the static chain, and writes
// no setting (see the pin's block below `apiRootCandidates`). Without that call the
// ladder and the static-host behavior are exactly what they have always been.
//
// TRUST: sources 1 and 3 are RUNTIME and therefore untrusted. The UI posts the
// provider key saved in this browser to whatever root it resolves, so an absolute
// root from a query string or injected config must be same-origin with the page,
// a loopback host, or one of the compiled chain entries (../shared/origin.ts).
// Source 2 is typed by this browser's own user into the in-app dialog (it can never
// arrive through a link) and source 4 is compiled in by the operator, so both may
// name another origin — the harness transport's wildcard CORS, the network path
// and the browser's mixed-content rule are what decide whether that host
// actually answers (there is no inbound Origin gate). A SAVED value outranks
// source 4 on purpose: an operator-built bundle with a baked-in `VITE_HARNESS_API`
// must still be re-pointable from the UI without a rebuild.

import {
    HARNESS_API_ROOT,
    HARNESS_EPOCH_HEADER,
    HARNESS_PAGE_LIMIT,
    HARNESS_REVISION_HEADER,
    HARNESS_ROUTES
} from '@loadscript/harness/shared/harness-api';
import { isTrustedRuntimeOrigin } from '../shared';
import {
    pageOf as adaptHarnessPage,
    turnDisplayWithRevision
} from '@loadscript/harness/shared/wire-adapters';
import type { HarnessPage, WirePage } from '@loadscript/harness/shared/wire-adapters';
import {
    consumeHarnessSse,
    isHarnessAbortError
} from './sse';
import type {
    HarnessSseConsumeOptions,
    HarnessSseConsumption
} from './sse';
import { projectDisplay } from './display-project';
import { providerTimeoutsOf } from './provider-diagnostics';
import type { ProviderTimeouts } from './provider-diagnostics';
// The browser's own rank vocabulary. Only the roster/authority-map rule is needed at this
// boundary; every other rank read goes through ./contract.ts accessors downstream.
// U6's exception: `statedPrefixesOf` is used HERE, at the card/definition boundary, because a
// preset band is a STRUCTURED value (an array of closed turns) rather than a string — the same
// reason `rosterRanksOf` is the one contract helper this module already calls. Every other
// consumer still reads bands through ./contract.ts.
import { rosterRanksOf, statedPrefixesOf } from './contract';
import { STATIC_API_CANDIDATES, isStaticPagesHost } from './deployment';
import type {
    ActionChoiceInput,
    AgentRank,
    HarnessPrefixTurn,
    HarnessUsage,
    AnswerActionRequest,
    AnswerActionResult,
    AgentProfile,
    AgentProfileResponse,
    AgentSummary,
    HarnessInstructionSummaryEntry,
    AgentSummaryPage,
    AttachmentResponse,
    BackgroundInstanceKind,
    BackgroundInstanceListResponse,
    CancelSessionRequest,
    CancelSessionResult,
    CancelThreadResult,
    CommandPage,
    CreateHarnessRequest as HarnessCreateRequest,
    CreateSessionAgentRequest,
    CreateSessionRequest,
    CreateSessionThreadRequest,
    CreateSessionToolRequest,
    DeleteAgentResult,
    DeleteBackgroundInstanceResult,
    DeleteHarnessResult,
    DeleteSessionAgentResult,
    DeleteSessionResult,
    DeleteSessionToolResult,
    DeleteThreadResult,
    GlobalConfigDocument,
    GlobalConfigUpdateRequest,
    GlobalToolExecutionRequest,
    HarnessCard,
    HarnessCardPage,
    HarnessDefinition,
    HarnessDefinitionResponse,
    HarnessInstructionIndexResponse,
    HarnessInstructionTextResponse,
    HealthResponse,
    ModelDiscoveryRequest,
    ModelIndex,
    PatchHarnessToolRequest,
    PendingActionListResponse,
    PluginDetailResponse,
    PluginSettingsUpdate,
    PluginSummary,
    PluginSummaryPage,
    ProviderDefaults,
    QueuedTask,
    QueuedTaskPage,
    // T6/R2-R4: the record store reads (the live tasks + records panels).
    RecordsDeltaResponse,
    RecordsSnapshotResponse,
    RegenerateStreamFrame,
    RegenerateThreadMessageRequest,
    ResetSessionResult,
    RunnerSettingsInput,
    SessionAgentBinding,
    SessionAgentListResponse,
    SessionAgentResponse,
    SessionDefinitionResponse,
    SessionInstructionTextResponse,
    SessionResource,
    SessionResponse,
    SessionSummary,
    SessionSummaryPage,
    SessionToolDetail,
    SessionToolPage,
    SessionToolRegistrationResponse,
    SessionToolResponse,
    SessionToolSourceResponse,
    SessionToolExecutionRequest,
    SessionUsageResponse,
    SampleStreamFrame,
    SampleThreadAnswer,
    SampleThreadRequest,
    SampleThreadResponse,
    // U6: the ONE member's effective preset-history band (the read the session dialog seeds
    // the preset-turns editor from), and the closed turn shape it carries.
    SessionPrefixTurnsResponse,
    SubmitTaskRequest,
    TaskReceipt,
    TurnBlockDetailResponse,
    TurnDisplayResponse,
    TurnEventPage,
    TurnEventRow,
    TurnResource,
    TurnResponse,
    TurnStepDetailResponse,
    TurnSummaryPage,
    ThreadResource,
    ThreadResponse,
    ThreadSummary,
    ThreadSummaryPage,
    ToolCallResult,
    ToolDetail,
    ToolDetailResponse,
    ToolSummary,
    ToolSummaryPage,
    TranscriptDocumentResponse,
    TranscriptMessagePage,
    TranscriptMetadata,
    TranscriptMetadataResponse,
    TranscriptWriteReceipt,
    UpdateAgentRequest,
    UpdateHarnessRequest,
    UpdateSessionAgentInstructionRequest,
    UpdateSessionAgentRequest,
    UpdateSessionRequest,
    UpdateSessionToolRequest,
    UpdateThreadTranscriptRequest,
    // T7: the context segment's one writable field, and the receipt that write answers with.
    PatchTurnBlockRequest,
    TurnBlockWriteReceipt
} from '@loadscript/harness/shared/harness-api';
// The display subtree uses the GENERATED aliases in ../shared/harness-api (they ARE
// ../shared/turn-display.ts's models). Naming them here is what makes this module's
// returns "the wire contract", and ./display-project.ts is the single place that
// narrows them into the projector's union for the renderers.
import type {
    ServiceCapabilities,
    ServiceInfo,
    TurnBlockDetail,
    TurnDisplay,
    TurnStepDetail,
    TurnSummary
} from '@loadscript/harness/shared/harness-api';
import type { TurnDisplay as DomainTurnDisplay } from '@loadscript/harness/shared/turn-display';

// ---------------------------------------------------------------------------
// The boot document the shell renders
// ---------------------------------------------------------------------------

// What the shell needs before it can draw a first frame, assembled from four
// bounded reads (see `loadBootstrap`): the service document, the FIRST page of
// harness cards, the FIRST page of tool rows, and the FIRST page of session rows.
// It deliberately carries NO display data and no per-agent instruction text: a
// card page is metadata, and the definition read (with `agent_models` and the
// instruction summary) is one identified read away.
export type HarnessBootstrap = {
    // `ServiceInfo.api_root` verbatim — what the server itself says it is mounted at.
    rootPath: string;
    // Identity, capability advertisement and limits. The UI uses `capabilities` to
    // hide an affordance instead of discovering a 403 by clicking it, and `limits`
    // to validate a submit before sending it.
    info: ServiceInfo;
    // Definition cards, first page only, in the shape the rail renders.
    presets: HarnessCardView[];
    // Catalogue rows, the WHOLE catalogue (R4: `listAllTools` walks every page), in the shape
    // the tools view renders.
    tools: ToolRowView[];
    // Trusted profile rows, first page only (no instruction TEXT on a row).
    agents: AgentRowView[];
    // Key-free provider defaults from GET /config (`base_url`, `model`, `has_api_key`).
    defaults: ProviderDefaults;
    // The provider bounds GET /config reports alongside those defaults
    // (`providerTimeouts`). OPTIONAL on purpose: a server without the field answers
    // without the key at all — the key is absent, never `undefined` — so a `toEqual` on a
    // bootstrap from an older server keeps the shape it always had, and the settings pane
    // prints no timeouts line (./provider-diagnostics.ts `providerTimeoutsOf`).
    providerTimeouts?: ProviderTimeouts;
    // Session rows, first page only: metadata + counters, never turns or threads.
    sessions: SessionSummary[];
    // Paging cursors of the four seed pages, so the shell can extend a directory
    // without re-reading it (`null` = that page was the whole collection). The tools
    // cursor is `null` by construction: R4 reads that catalogue to its end, so what is
    // in `tools` is everything the server has.
    cursors: { harnesses: string | null; tools: string | null; agents: string | null; sessions: string | null };
};

// The default root when nothing is pinned. The legacy `/api` is gone: standalone
// and gateway-mounted deployments answer `HARNESS_API_ROOT` (spec: "the one API
// root"), so a relative default is correct on every host that serves an API.
const FALLBACK_ROOT = HARNESS_API_ROOT;

// A root is a path prefix (`/v1/harness`) or an absolute http(s) URL origin+path.
// Anything else (a scheme like `javascript:`, a protocol-relative `//host`, a
// query, a hash, or embedded userinfo) is rejected: this value ends up in every
// request URL, so it must not be able to carry credentials or change meaning
// when concatenated.
//
// This function is SYNTAX only. Whether an absolute origin may be used depends
// on the source: `resolveRoot` applies the same-origin/loopback rule to runtime
// sources, and trusts the build-time value (see the header).
export const normalizeApiRoot = (value: string | null | undefined, fallback: string): string => {
    const raw = (value ?? '').trim();
    if (raw.length === 0) return fallback;

    // Absolute URL: require http(s), no search/hash/userinfo.
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
        let parsed: URL;
        try {
            parsed = new URL(raw);
        } catch {
            throw new Error(`"${raw}" is not a valid API root URL.`);
        }

        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('The API root must be an http(s) URL.');
        }

        if (parsed.search.length > 0 || parsed.hash.length > 0) {
            throw new Error('The API root cannot carry a query string or a fragment.');
        }

        if (parsed.username.length > 0 || parsed.password.length > 0) {
            throw new Error('The API root cannot carry credentials.');
        }

        return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') || parsed.origin;
    }

    // Relative roots must be rooted paths. `//host` would be protocol-relative
    // and silently point at another origin; a bare segment would resolve under
    // whatever page URL this bundle happened to be served from.
    if (!raw.startsWith('/') || raw.startsWith('//')) {
        throw new Error('A relative API root must start with a single "/".');
    }

    if (raw.includes('?') || raw.includes('#')) {
        throw new Error('The API root cannot carry a query string or a fragment.');
    }

    // A backslash is a path separator for a browser's special-scheme URL parser:
    // fetch("/\evil.example/x") resolves to a DIFFERENT origin, even though the
    // value looks like a rooted path here. Reject it (and control characters,
    // which the parser strips) so a relative root cannot escape this origin.
    if (raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) {
        throw new Error('A relative API root cannot contain backslashes or control characters.');
    }

    // A trailing slash would produce `//sessions`; strip every one. A root of
    // just "/" becomes "" so `${root}${path}` stays correct.
    return raw.replace(/\/+$/, '');
};

// The key the Endpoint & model dialog writes the user's harness server URL to.
//
// It is deliberately a SEPARATE key from `underload-harness-app:settings`
// (./main.ts:431, the PROVIDER triple): this value decides WHERE every request goes
// — including the one that carries the saved provider key — so it must survive a
// provider-settings reset, and it is never part of a request body.
export const API_ROOT_STORAGE_KEY = 'underload-harness-app:api-root';

// The saved value exactly as it was written (already normalized by
// `saveApiRootSetting`), or `undefined` when nothing is saved.
//
// Read defensively: storage can throw (private mode, blocked cookies, disabled
// origin), and a blank entry means "automatic", never the fallback string — an
// empty value here must not stop the later sources from being consulted.
// `globalThis.` is required, not `localStorage`: this module is also importable from
// Node (./index.ts is the published browser barrel), where the global is absent, and
// some engines THROW on the access itself (an experimental or blocked storage
// implementation) — hence the whole read sits inside the `try`.
export const storedApiRoot = (): string | undefined => {
    try {
        const raw = globalThis.localStorage?.getItem(API_ROOT_STORAGE_KEY);
        if (raw === null || raw === undefined) return undefined;

        const trimmed = raw.trim();

        return trimmed.length > 0 ? trimmed : undefined;
    } catch {
        // An unreadable store is an absent setting: `saveApiRootSetting` reports the
        // failure when the user actually tries to change it.
        return undefined;
    }
};

// The refusal sentences this module raises for the write path. The dialog prints them
// verbatim through `messageOf` (./main.ts `applyServerRootSetting`), so they are pinned
// by ./api.test.ts and changing one means changing the test.
const STORAGE_UNAVAILABLE =
    'This browser does not expose local storage, so the harness server URL cannot be saved.';

// `/` is the one syntactically valid root that normalizes away to nothing: the trailing
// slashes are stripped (because `${root}${path}` must stay correct) and it collapses to
// `''`. A saved `''` is what `storedApiRoot` already reports for "nothing saved", so
// persisting one would ACCEPT a value on Apply and silently hand the next load back to
// automatic resolution. (`//` and `///` never get here — the protocol-relative rule in
// `normalizeApiRoot` refuses them first.) Refusing `/` is cheaper than teaching the
// reader that "/" means the origin.
const ROOT_NORMALIZES_AWAY =
    'The API root cannot be just "/"; use an absolute origin or a path such as /v1/harness.';

// The store this browser exposes, or nothing when it exposes none.
//
// Read through `globalThis.` and inside a `try`: this module is also importable from
// Node (./index.ts is the published browser barrel) where the global is absent, and
// some engines THROW on the access itself (a blocked or experimental storage
// implementation). `storedApiRoot` reads every one of those as "no setting" — that is
// correct for resolution. A write must not: see `saveApiRootSetting`.
const apiRootStore = (): Storage | null | undefined => {
    try {
        return globalThis.localStorage;
    } catch {
        return undefined;
    }
};

// Persist (or clear) the harness server URL this browser dials.
//
//   - `null`/blank clears the setting, so the next load resolves automatically again
//     (page origin `/v1/harness`, then the compiled Pages chain). A store that refuses
//     the `remove` is an ERROR, not a shrug: a browser that can read but not remove
//     would otherwise make Reset a silent no-op, and the reload would land on exactly
//     the root the reader just asked to leave. A browser with NO store is the opposite
//     case and returns `undefined`: there is nothing to clear, and automatic resolution
//     is what such a browser already gets, so Reset is genuinely a success there.
//   - anything else is validated by `normalizeApiRoot` and stored in NORMALIZED
//     form (trailing slash stripped, absolute origin + path), so a reload cannot
//     drift from what this call accepted. A value that normalizes away to `''`
//     (`/`) is refused for the same reason — it would drift.
//
// Unlike `resolveRoot` — which ignores a bad value so a hand-edited URL never stops
// the UI from booting — this rejects LOUDLY: the dialog has to say why the typed URL
// was refused instead of silently going somewhere else. Every storage failure is
// rethrown with the reason, because the caller is about to reload and a quietly-dropped
// setting would look like a successful Apply (or a successful Reset) that did nothing.
// The one case that is NOT a failure is a blank value in a browser that exposes no
// store at all: no setting was dropped there, because there never was one.
export const saveApiRootSetting = (value: string | null | undefined): string | undefined => {
    const trimmed = (value ?? '').trim();

    // Read once, up front: both branches need to know whether this engine exposes a
    // store, and the access itself can throw (see `apiRootStore`).
    const store = apiRootStore();

    if (trimmed.length === 0) {
        // Blank/null handled FIRST, and a missing store is a SUCCESS here. Clearing is
        // what Reset and an empty Apply ask for; with no store the setting is already
        // absent, the caller's reload lands on automatic resolution (the same answer a
        // store-less `storedApiRoot` gives), and throwing would turn Reset into an
        // error the reader cannot act on.
        if (!store) return undefined;

        try {
            store.removeItem(API_ROOT_STORAGE_KEY);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);

            throw new Error(`Could not clear the saved harness server URL in this browser: ${reason}`);
        }

        return undefined;
    }

    // Only a value that is meant to be KEPT needs a store: without one the typed URL
    // silently disappears on the next load, which is the silent-revert bug this guard
    // exists for. Checked after the blank branch, so it never fires on a clear.
    if (!store) throw new Error(STORAGE_UNAVAILABLE);

    // `''` as the fallback: a blank value never reaches this line, so a fallback
    // string would only mask a validation bug as the canonical root.
    const root = normalizeApiRoot(trimmed, '');

    // See `ROOT_NORMALIZES_AWAY`: this is the only accepted value that cannot be
    // stored meaningfully, and the check belongs after normalization because the
    // stored bytes are whatever normalization produced.
    if (root.length === 0) throw new Error(ROOT_NORMALIZES_AWAY);

    try {
        store.setItem(API_ROOT_STORAGE_KEY, root);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);

        throw new Error(`Could not save the harness server URL in this browser: ${reason}`);
    }

    return root;
};

// Server-injected config, for a host that renders this bundle itself. Read
// defensively: the global is not typed and may be absent, partial, or hostile.
const injectedRoot = (): string | undefined => {
    const config = (globalThis as { __HARNESS_CONFIG__?: { apiRoot?: unknown } }).__HARNESS_CONFIG__;
    if (typeof config?.apiRoot === 'string') return config.apiRoot;

    const meta = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="harness-api-root"]');
    return meta?.content;
};

// Resolve once at module load: every later request uses the same root, and neither
// the query parameter nor the saved setting is consulted per request (a change means
// a reload — which is exactly what the Endpoint & model dialog's Apply/Reset do,
// ./main.ts:2848 `applyServerRootSetting`).
//
// The one exception is the STATIC-HOST chain (./deployment.ts): on a GitHub Pages
// host the documented sources name nothing, and the answer is not knowable
// synchronously — it is whichever local/LAN gateway actually answers. `resolveRoot`
// therefore returns the chain to probe, `ensureApiRoot` walks it, and `API_ROOT`
// moves to the winner before the first catalogue request. A saved server URL makes
// the root explicit, so it also disables the probe (see `ResolvedRoot.candidates`).
type ResolvedRoot = {
    root: string;
    // The ordered roots to probe, or `undefined` when the root is explicit (a
    // query/injected/build-time value) or same-origin: those are pinned by the
    // operator or the URL, so probing somewhere else would silently replace a
    // deliberate choice with a guess.
    candidates: readonly string[] | undefined;
};

const resolveRoot = (): ResolvedRoot => {
    const query = new URLSearchParams(globalThis.location?.search ?? '').get('apiRoot') ?? undefined;

    // An absolute (origin+path) root is the only kind that can point somewhere
    // else; a rooted path stays on the page's origin by construction.
    const isAbsolute = (root: string): boolean => /^https?:\/\//i.test(root);

    // An invalid *query* value is ignored rather than fatal: a hand-edited URL must
    // not stop the UI from booting against its documented default. An ABSENT/blank
    // value must return undefined, not the fallback, or the later sources would
    // never be consulted.
    //
    // `trusted` is false for the two sources a link or a hosting page can supply (the
    // query string and the injected config): they may only name the page's own origin
    // or a loopback host, because the saved provider key travels here. The value this
    // browser SAVED and the build-time value are trusted and may be cross-origin.
    const attempt = (value: string | undefined, trusted: boolean): string | undefined => {
        if (value === undefined || value.trim().length === 0) return undefined;

        try {
            const root = normalizeApiRoot(value, FALLBACK_ROOT);

            // A root that names one of the compiled static candidates exactly is
            // operator data too — it is baked into this bundle by the build, so a
            // link cannot point the saved key at a host the deployment does not
            // already dial.
            const compiled = STATIC_API_CANDIDATES.includes(root);

            if (
                !trusted &&
                !compiled &&
                isAbsolute(root) &&
                !isTrustedRuntimeOrigin(root, globalThis.location?.origin)
            ) {
                return undefined;
            }

            return root;
        } catch {
            return undefined;
        }
    };

    const explicit =
        attempt(query, false) ??
        // The URL the reader typed into the Endpoint & model dialog and saved in THIS
        // browser. It is trusted like the build-time value: it can only have come from
        // someone using this app (never from a link), it was normalized on write, and
        // an operator bundle with a baked-in `VITE_HARNESS_API` must be re-pointable
        // from the UI without a rebuild.
        attempt(storedApiRoot(), true) ??
        attempt(injectedRoot(), false) ??
        attempt(import.meta.env.VITE_HARNESS_API, true);

    if (explicit !== undefined) return { root: explicit, candidates: undefined };

    // Nothing was pinned. A Pages host has no API of its own, so the canonical
    // relative root is a guaranteed 404 there; the local/LAN chain is the honest
    // default and its first entry is the host the offline pane names while the
    // probe runs. Every other host (the harness server itself, the Vite dev/preview
    // proxy, the service gateway) serves `/v1/harness` on its own origin.
    if (isStaticPagesHost()) return { root: STATIC_API_CANDIDATES[0], candidates: STATIC_API_CANDIDATES };

    return { root: FALLBACK_ROOT, candidates: undefined };
};

// The public resolution surface: the root this page would use before the static
// probe moves it. Kept as a function so a caller (or a test) can re-resolve
// without re-importing the module graph.
export const resolveApiRoot = (): string => resolveRoot().root;

const initialRoot = resolveRoot();

// `let`, not `const`: `ensureApiRoot` moves the live binding to the candidate that
// answered. Every request URL is built through `url` below, which reads the current
// value, and an ESM live binding means importers observe the move too.
export let API_ROOT = initialRoot.root;

// `let`, not `const`: `pinApiRoot` clears the chain when a host app pins an
// already-resolved root. Everything else only reads it.
let staticCandidates = initialRoot.candidates;

// The chain this page probes, in order, or `[]` when its root is pinned and
// nothing is probed. The startup/offline panes render it so a failure names every
// host that was tried, not just the one the last request went to.
export const apiRootCandidates = (): readonly string[] => staticCandidates ?? [];

// ---------------------------------------------------------------------------
// The explicit in-memory pin — the seam a host app uses for its OWN root
// ---------------------------------------------------------------------------
//
// WHY THIS EXISTS (and why it is additive): the generic ladder above is a browser
// setting, not a host-app API. A standalone app (the Chat UI) resolves its own
// server root — a different port, a LAN host, its own storage key — and only then
// needs THIS module's shared transport to dial that root. Without a seam its only
// choices were `?apiRoot=`/storage/env, i.e. changing the generic behavior for
// every consumer of the bundle. `pinApiRoot` is the opt-in alternative: it moves
// the already-live binding, exactly as `ensureApiRoot` does when a probe wins.
//
// WHAT IT TOUCHES: only this module's in-memory transport state.
//   - `API_ROOT` is set to the NORMALIZED root, so `request`/`requestResource`,
//     `apiUrl`, the socket URL `./stream.ts` derives through `streamSocketUrl`,
//     and the REST root every other exported read uses move together (ESM live
//     binding).
//   - the static-host chain is CLEARED, so a later `ensureApiRoot` /
//     `loadBootstrap` on a Pages host returns immediately instead of probing the
//     generic local/LAN :8000 candidates and replacing the pin. `ensureApiRoot`
//     treats `undefined` candidates as "this root is explicit" (see its guard).
//     No request is made by the pin itself or by that later call.
//   - NOTHING is persisted: neither the generic `API_ROOT_STORAGE_KEY` nor any
//     host-app storage key is read or written. A reload goes through the ordinary
//     ladder again unless the host app persists its own root and pins again.
//
// NORMALIZATION: `normalizeApiRoot` with `FALLBACK_ROOT` — the same syntax-only
// rule `?apiRoot=` and the saved setting pass (trailing slashes stripped, absolute
// http(s) origins canonicalized). A blank value pins the canonical `/v1/harness`
// fallback (the helper's documented blank-value convention), never "leave the
// current root". An INVALID value throws before any state changes, so a failed pin
// leaves the ladder's root and the probe chain untouched.
//
// LIMITATION — ONE PAGE, ONE ROOT: this transport is module-global; every REST
// helper and `streamSocketUrl` read the same `API_ROOT`, and there is no per-client
// instance. Pinning is therefore intended for ONE app that owns root resolution
// and pins before its requests start (the standalone Chat app). It is NOT a client
// factory: two independently rooted embedded clients cannot coexist in one module
// graph — a second pin moves the first client too. That limitation is pre-existing
// (the browser's transport was always a singleton); do not solve it here.
//
// Pinned by ./api.test.ts (override/normalization/storage) and
// ./api-static-host.test.ts (Pages probe suppression). The next worker (Chat) is
// the caller; the generic Harness UI never calls this.
export const pinApiRoot = (value: string): string => {
    // Normalize FIRST: a throwing value must not leave the module half-pinned.
    const root = normalizeApiRoot(value, FALLBACK_ROOT);

    // The live binding every URL builder already reads (see `url` above).
    API_ROOT = root;

    // Clearing the chain is what makes the pin final for the static-host path:
    // `ensureApiRoot` returns `API_ROOT` without a probe when candidates are
    // `undefined`, and `apiRootCandidates()` stops advertising the replaced :8000
    // chain to the offline pane. The exported `STATIC_API_CANDIDATES` constant in
    // ./deployment.ts is deliberately untouched.
    staticCandidates = undefined;

    return root;
};

// One path segment per call: every route in this module comes from
// `HARNESS_ROUTES`, whose builders already include the canonical root. The
// client therefore prefixes the CURRENT (possibly probed/moved) root and strips
// the contract's own root off the builder output, which keeps the two in
// lockstep with one rule instead of two.
const pathOf = (route: string): string => {
    const stripped = route.startsWith(HARNESS_API_ROOT) ? route.slice(HARNESS_API_ROOT.length) : route;

    return stripped.length === 0 ? '' : stripped;
};

const url = (route: string): string => `${API_ROOT}${pathOf(route)}`;

// Shared with ./view-api.ts and ./stream.ts so every surface builds its URLs from
// the SAME (possibly probed/moved) root. A live-binding getter rather than a
// value, because `ensureApiRoot` moves the root after module load on a static host.
export const apiUrl = (route: string): string => url(route);

// The WebSocket endpoint for the realtime plane, derived from the SAME root so a
// deployment that mounts the API under an absolute origin gets a socket to that
// origin. `https:` must dial `wss:` or the browser refuses the upgrade.
export const streamSocketUrl = (): string => {
    // The endpoint every REST call already uses, as an absolute-or-root-relative
    // http(s) URL: `https://host/v1/harness/stream` or `/v1/harness/stream`.
    const endpoint = apiUrl(HARNESS_ROUTES.stream());

    // A root that names another origin carries its own host; the scheme swap is the
    // only difference, so an absolute `VITE_HARNESS_API` dials the socket there.
    if (/^https:\/\//i.test(endpoint)) return `wss://${endpoint.slice('https://'.length)}`;
    if (/^http:\/\//i.test(endpoint)) return `ws://${endpoint.slice('http://'.length)}`;

    // A root-relative path upgrades on THIS page's origin, matching its scheme.
    const origin = globalThis.location?.origin ?? 'http://localhost';
    const scheme = origin.startsWith('https:') ? 'wss:' : 'ws:';

    return `${scheme}//${origin.slice(origin.indexOf('//') + 2)}${endpoint}`;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// The single error envelope of the contract (`ErrorBody`), flattened to the
// server's own sentence so a failure stays actionable. A non-JSON error body
// (a proxy's HTML page) degrades to the status line.
const readError = async (response: Response): Promise<string> => {
    try {
        const body = (await response.json()) as { error?: { message?: string } };
        if (typeof body.error?.message === 'string') return body.error.message;
    } catch {
        // Not JSON, or the body was already consumed.
    }

    return `HTTP ${response.status} ${response.statusText}`.trim();
};

// The transport every request in this package goes through. `accept` lists extra
// statuses that are NOT failures: their body is parsed like a success (a DELETE
// whose 404 means "already gone"). A successful status is not proof of the wire
// contract either — a proxy with no upstream answers 200 with HTML — so a parse
// failure becomes a sentence naming the route, which the offline pane renders.
export const request = async <T>(
    path: string,
    init?: RequestInit,
    accept?: readonly number[]
): Promise<T> => (await requestResource<T>(path, init, accept)).data;

// The same transport, plus the two headers the contract stamps on every response:
// the server epoch (`HARNESS_EPOCH_HEADER`, changes on every restart and
// invalidates stream cursors) and the revision the read landed at
// (`HARNESS_REVISION_HEADER`). A caller that reconciles a live frame against a
// REST read needs both; a caller that only paints a body uses `request`.
export type ResourceRead<T> = {
    data: T;
    // Absent when the server (or a proxy in front of it) did not stamp the header.
    epoch?: string;
    revision?: number;
};

export const requestResource = async <T>(
    path: string,
    init?: RequestInit,
    accept?: readonly number[]
): Promise<ResourceRead<T>> => {
    let response: Response;

    try {
        response = await fetch(url(path), {
            ...init,
            headers: {
                'Content-Type': 'application/json',
                'X-Harness-Client': 'ui',
                ...(init?.headers ?? {})
            }
        });
    } catch (error) {
        // An aborted request is a deliberate cancellation (a superseded model
        // lookup), not an unreachable server; keep the original reason.
        if (init?.signal?.aborted) throw error;
        throw new Error(`The harness server is unreachable: ${messageOf(error)}`);
    }

    if (!response.ok && !(accept !== undefined && accept.includes(response.status))) {
        throw new Error(await readError(response));
    }

    const meta = (value: string | null): string | undefined => (value === null ? undefined : value);
    const epoch = meta(response.headers.get(HARNESS_EPOCH_HEADER));
    const revisionRaw = meta(response.headers.get(HARNESS_REVISION_HEADER));
    const revision = revisionRaw === undefined ? undefined : Number(revisionRaw);

    try {
        return {
            data: (await response.json()) as T,
            ...(epoch === undefined ? {} : { epoch }),
            ...(revision === undefined || Number.isNaN(revision) ? {} : { revision })
        };
    } catch {
        // An ACCEPTED status (a 404 whose body is a proxy's HTML page) is not a
        // parse failure worth reporting: the caller already knows the answer.
        if (accept !== undefined && accept.includes(response.status)) {
            return { data: undefined as unknown as T, ...(epoch === undefined ? {} : { epoch }) };
        }

        throw new Error(
            `The harness server returned a non-JSON response for ${pathOf(path).length > 0 ? pathOf(path) : '/'} (HTTP ${response.status}).`
        );
    }
};

// ---------------------------------------------------------------------------
// Paging
// ---------------------------------------------------------------------------

// Query string for one collection read. `limit` is clamped into the contract's
// bounds so a client cannot request an unbounded page; `cursor` is sent verbatim
// (it is opaque, base64url of `epoch:sequence`) and omitted on the first page.
// Filters are passed as a partial record and every `undefined` is dropped, so a
// caller never sends `?status=undefined` and never invents a filter spelling: the
// keys come from the spec's query parameters (`limit`, `cursor`, `order`,
// `thread_id`, `status`, `agent`, `origin`, `enabled`, `role`, `q`, `group`,
// `availability`, `harness`, `include_inactive`).
export type PageQuery = {
    limit?: number;
    cursor?: string | null;
    order?: 'asc' | 'desc';
    status?: string;
    thread_id?: string;
    agent?: string;
    role?: string;
    origin?: string;
    enabled?: boolean;
    q?: string;
    group?: string;
    harness?: string;
    availability?: string;
    /** Recorded-event `type` filter accepted by the turn events route. */
    type?: string;
    /** Raw/export reads include soft-deleted threads and their retained turns; canonical pages omit them. */
    include_inactive?: boolean;
};

export const pageParams = (query: PageQuery = {}): string => {
    const params = new URLSearchParams();
    const limit = query.limit === undefined ? HARNESS_PAGE_LIMIT.default : query.limit;

    // Clamp rather than throw: the contract has no practical page ceiling, so a caller
    // that asks for 500 sends 500; only 0 (the minimum) and a non-finite value (the
    // default) are adjusted.
    const bounded = Math.max(
        HARNESS_PAGE_LIMIT.min,
        Math.min(HARNESS_PAGE_LIMIT.max, Math.trunc(Number.isFinite(limit) ? limit : HARNESS_PAGE_LIMIT.default))
    );

    params.set('limit', String(bounded));

    if (typeof query.cursor === 'string' && query.cursor.length > 0) params.set('cursor', query.cursor);
    if (query.order !== undefined) params.set('order', query.order);
    if (query.status !== undefined) params.set('status', query.status);
    if (query.thread_id !== undefined) params.set('thread_id', query.thread_id);
    if (query.agent !== undefined) params.set('agent', query.agent);
    if (query.role !== undefined) params.set('role', query.role);
    if (query.origin !== undefined) params.set('origin', query.origin);
    if (query.enabled !== undefined) params.set('enabled', String(query.enabled));
    if (query.q !== undefined) params.set('q', query.q);
    if (query.group !== undefined) params.set('group', query.group);
    if (query.harness !== undefined) params.set('harness', query.harness);
    if (query.availability !== undefined) params.set('availability', query.availability);
    if (query.type !== undefined) params.set('type', query.type);
    if (query.include_inactive !== undefined) params.set('include_inactive', String(query.include_inactive));

    // `?` only when there is something to send: the root and health reads carry
    // no query, and an empty `?` would be a different cache key for no reason.
    const text = params.toString();

    return text.length === 0 ? '' : `?${text}`;
};

// One page boundary a client can hand back to `pageParams`: the items plus the
// cursor to continue from (`null` = end of collection) and the collection
// revision the page was assembled at, which is the figure a stream frame is
// compared against within one epoch. `observedAt` is optional for compatibility
// with hand-built pages; every Rust response is adapted with its observation time.
export type Page<T> = Omit<HarnessPage<T>, 'observedAt'> & { observedAt?: number };

// The canonical adapter owns `next_cursor`/`observed_at` translation. Keep the
// local name as a thin typed facade so every collection uses the same boundary.
const pageOf = <T>(body: WirePage<T>): Page<T> => {
    const page = adaptHarnessPage(body);

    // Keep the old defensive boundary for proxies: malformed rows become an
    // empty page and a missing cursor means the collection is exhausted.
    return {
        ...page,
        items: Array.isArray(body.items) ? body.items : [],
        nextCursor: page.nextCursor ?? null
    };
};

// ---------------------------------------------------------------------------
// Static-host failover
// ---------------------------------------------------------------------------

// One bounded `GET {root}/health` per candidate. A dead loopback port refuses
// instantly, but a dead LAN address can hang on an unanswered SYN, so the probe is
// capped — otherwise a Pages page waits for a TCP timeout before reaching the next
// candidate. `AbortSignal.timeout` is used when the engine has it; without it the
// probe is still correct, just uncapped.
const PROBE_TIMEOUT_MS = 2500;

const probeRoot = async (root: string): Promise<boolean> => {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(PROBE_TIMEOUT_MS) : undefined;

    try {
        const response = await fetch(`${root}${pathOf(HARNESS_ROUTES.health())}`, {
            headers: { 'Content-Type': 'application/json', 'X-Harness-Client': 'ui' },
            ...(signal === undefined ? {} : { signal })
        });

        if (!response.ok) return false;

        // A 200 is not proof of the contract: a captive portal or a proxy error page
        // answers HTML with a success status. `HealthResponse` is
        // `{ ok: true, sessions: n, epoch: s }`, so require the marker.
        const body = (await response.json()) as { ok?: unknown };

        return body.ok === true;
    } catch {
        // Refused, blocked (mixed content / CORS / PNA), timed out, or not JSON.
        return false;
    }
};

// Walk the static-host chain and pin the root to the first gateway that answers.
// Returns the root every later request uses (including the socket URL ./stream.ts
// derives, because both read `API_ROOT`). When the root is pinned this performs NO
// request: a deliberate root is never replaced by a guess.
export const ensureApiRoot = async (): Promise<string> => {
    if (staticCandidates === undefined) return API_ROOT;

    for (const candidate of staticCandidates) {
        if (await probeRoot(candidate)) {
            API_ROOT = candidate;

            return candidate;
        }
    }

    // Nothing answered. Stay on the FIRST candidate (this machine's gateway): it is
    // the host the offline pane should name, because starting a server locally is
    // the action that fixes it. Retry is a full reload, which re-probes.
    API_ROOT = staticCandidates[0];

    return API_ROOT;
};

// ---------------------------------------------------------------------------
// Root, health, configuration
// ---------------------------------------------------------------------------

// `GET /v1/harness` — the boot document: identity, capabilities, limits, links.
// Constant size, no catalogues, no sessions (spec: "Nothing else.").
export const getServiceInfo = (): Promise<ServiceInfo> =>
    request<ServiceInfo>(HARNESS_ROUTES.root());

// `GET /v1/harness/health` — liveness plus the epoch. Also the static-host probe.
export const getHealth = (): Promise<HealthResponse> =>
    request<HealthResponse>(HARNESS_ROUTES.health());

// `GET /v1/harness/config` — global defaults (key-free) + read-only runtime facts.
// The session's own merged settings are per-session state, reported on the session.
//
// `HarnessConfigDocument` is that document PLUS the OPTIONAL `providerTimeouts` block
// (../shared/harness-api.ts `GlobalConfigDocument.providerTimeouts`: the three provider
// bounds, each `0` = that leg is DISABLED). It is declared here as an intersection rather
// than read off the generated name so the reader below can stay DEFENSIVE: the contract
// requires all three members inside the block, while a gateway or an older service may
// answer a partial one, and `providerTimeoutsOf` (./provider-diagnostics.ts) turns any
// unusable member into absence instead of a fake `0` (which the contract reserves for
// "disabled"). Nothing in this UI may require the field (AC4).
export type HarnessConfigDocument = GlobalConfigDocument & { providerTimeouts?: ProviderTimeouts };

export const getGlobalConfig = (): Promise<HarnessConfigDocument> =>
    request<HarnessConfigDocument>(HARNESS_ROUTES.config());

// `PATCH /v1/harness/config` — patch the provider defaults. `api_key` is
// write-only: it travels in this body and never appears in any response.
export const updateGlobalConfig = (settings: GlobalConfigUpdateRequest['settings']): Promise<GlobalConfigDocument> =>
    request<GlobalConfigDocument>(HARNESS_ROUTES.config(), { method: 'PATCH', body: JSON.stringify({ settings }) });

// ---------------------------------------------------------------------------
// Harness definitions (cards → identified read → lazy instruction text)
// ---------------------------------------------------------------------------

// `GET /harnesses` — one page of definition CARDS. A card omits the per-agent
// instruction text, the per-agent model map, and the resolved core-tool set.
export const listHarnesses = (query: PageQuery = {}): Promise<Page<HarnessCard>> =>
    request<HarnessCardPage>(`${HARNESS_ROUTES.harnesses()}${pageParams(query)}`).then(pageOf);

// `GET /harnesses/{name}` — one definition in full (core tools, `agent_models`,
// instruction SUMMARY without text). The configuration dialog reads this once, on
// an explicit open, instead of every view frame carrying every member's prompt.
export const getHarness = async (name: string): Promise<HarnessDefinition | undefined> => {
    const body = await request<HarnessDefinitionResponse | undefined>(
        HARNESS_ROUTES.harnessesByHarnessName(encodeURIComponent(name)),
        {},
        [404]
    );

    return body?.harness;
};

export const createHarness = (input: HarnessCreateRequest): Promise<HarnessDefinition> =>
    request<HarnessDefinitionResponse>(HARNESS_ROUTES.harnesses(), {
        method: 'POST',
        body: JSON.stringify(input)
    }).then((body) => body.harness);

export const updateHarness = (name: string, input: UpdateHarnessRequest): Promise<HarnessDefinition> =>
    request<HarnessDefinitionResponse>(HARNESS_ROUTES.harnessesByHarnessName(encodeURIComponent(name)), {
        method: 'PATCH',
        body: JSON.stringify(input)
    }).then((body) => body.harness);

// `DELETE /harnesses/{name}` — removal receipt. A built-in's or native-manifest descriptor's name is
// tombstoned so a restart does not re-seed it (`tombstoned` / `restored_by_restart` state that).
// An unknown name is a 404, which for a delete IS the desired end state, so it is
// accepted at the transport and reported as `undefined` rather than thrown.
// An ACCEPTED 404 is not a receipt: its body is the contract's `ErrorBody`
// (`{ error: { message } }`), which satisfies NO field of `DeleteHarnessResult`.
// `requestResource` only substitutes `undefined` for an accepted status whose body
// cannot be parsed (./api.ts:461), so the accepted-status body is dropped HERE —
// the same rule `getHarness` follows by unwrapping `.harness`. Discriminated on the
// receipt's required literal, so a real answer always survives.
export const deleteHarness = async (name: string): Promise<DeleteHarnessResult | undefined> => {
    const body = await request<DeleteHarnessResult | undefined>(
        HARNESS_ROUTES.harnessesByHarnessName(encodeURIComponent(name)),
        { method: 'DELETE' },
        [404]
    );

    return body !== undefined && body.deleted === true ? body : undefined;
};

// `GET /harnesses/{name}/instructions` — one row per member with provenance and
// length, NO text, not paged (the member set is bounded by the definition).
export const getHarnessInstructionIndex = (name: string): Promise<HarnessInstructionIndexResponse> =>
    request<HarnessInstructionIndexResponse>(
        HARNESS_ROUTES.harnessesByHarnessNameInstructions(encodeURIComponent(name))
    );

// `GET /harnesses/{name}/instructions/{agent}` — ONE member's effective text.
export const getHarnessInstructionText = (name: string, agent: string): Promise<HarnessInstructionTextResponse> =>
    request<HarnessInstructionTextResponse>(
        HARNESS_ROUTES.harnessesByHarnessNameInstructionsByAgentId(encodeURIComponent(name), encodeURIComponent(agent))
    );

// ---------------------------------------------------------------------------
// Agents (trusted profiles)
// ---------------------------------------------------------------------------

export const listAgents = (query: PageQuery = {}): Promise<Page<AgentSummary>> =>
    request<AgentSummaryPage>(`${HARNESS_ROUTES.agents()}${pageParams(query)}`).then(pageOf);

export const getAgent = (agentId: string): Promise<AgentProfile> =>
    request<AgentProfileResponse>(HARNESS_ROUTES.agentsByAgentId(encodeURIComponent(agentId))).then((body) => body.agent);

export const updateAgent = (agentId: string, input: UpdateAgentRequest): Promise<AgentProfile> =>
    request<AgentProfileResponse>(HARNESS_ROUTES.agentsByAgentId(encodeURIComponent(agentId)), {
        method: 'PATCH',
        body: JSON.stringify(input)
    }).then((body) => body.agent);

export const deleteAgent = (agentId: string): Promise<DeleteAgentResult> =>
    request<DeleteAgentResult>(HARNESS_ROUTES.agentsByAgentId(encodeURIComponent(agentId)), { method: 'DELETE' });

// ---------------------------------------------------------------------------
// Tools (catalogue + playground)
// ---------------------------------------------------------------------------

export const listTools = (query: PageQuery = {}): Promise<Page<ToolSummary>> =>
    request<ToolSummaryPage>(`${HARNESS_ROUTES.tools()}${pageParams(query)}`).then(pageOf);

// ---------------------------------------------------------------------------
// The WHOLE tool catalogue in one read (R4 of the Tools Catalogue pass)
// ---------------------------------------------------------------------------

// The Tools view is a CATALOGUE, not a page: the reader expects every tool the server
// lists, whichever group it belongs to. Boot used to dial `GET /tools` at the contract's
// DEFAULT page size (`HARNESS_PAGE_LIMIT.default` = 25, injected by `pageParams`,
// api.ts:668-699), and the stock build registers 32 rows (15 core + 10 package presets +
// 5 harness tools from src/server/tools/shared/ + `search` + `fetch`). Those last 7 sat on
// page 2 and simply vanished, because nothing in the frontend ever consumed
// `cursors.tools` — the truncation was invisible, not intentional.
//
// The fix is frontend-only (the server's paging semantics are untouched): ask for the
// largest page the contract allows and keep following `next_cursor` until the server stops
// handing one back, so `buildTools` receives the complete array and the head count it
// prints is the number of rows it renders.
const CATALOGUE_PAGE_SIZE = HARNESS_PAGE_LIMIT.max;

// Hard iteration guard. A malformed or self-referential cursor would otherwise spin
// forever inside BOOT (the catalogue read is on the boot critical path, so an infinite loop
// is a white screen, not a slow pane). The request now asks for the contract's unbounded
// maximum page, so normally ONE page completes the walk; the pass guard still bounds a
// server that keeps inventing cursors, and a page whose cursor was already SEEN stops at once.
const CATALOGUE_PAGE_LIMIT_PASSES = 20;

// Every page of one catalogue, concatenated, in the server's own order (core tools first,
// then catalogue registration order — the frontend renderer sorts for display, the wire
// order is left alone). The result keeps the `Page` shape so every existing consumer
// (`loadBootstrap`'s `.items` and `cursors.tools`) keeps compiling and reading the same
// fields; `nextCursor` is `null` because the walk ran to the end of the collection.
//
// Two independent exits from the loop, so neither a malformed cursor NOR a server that
// keeps answering can hang boot:
//   1. the cursor repeats (a page that names a page already read) → stop;
//   2. the pass guard above is exhausted → stop with what was collected.
export const listAllTools = async (query: PageQuery = {}): Promise<Page<ToolSummary>> => {
    const items: ToolSummary[] = [];
    const seen = new Set<string>();

    let cursor: string | null | undefined;
    let revision = 0;
    let observedAt: number | undefined;
    // `number`, not the literal 100: the figure the collector reports back is the LAST
    // page's declared limit, which is whatever that page said.
    let limit: number = CATALOGUE_PAGE_SIZE;

    for (let pass = 0; pass < CATALOGUE_PAGE_LIMIT_PASSES; pass += 1) {
        const page = await listTools({
            ...query,
            limit: CATALOGUE_PAGE_SIZE,
            ...(cursor === undefined || cursor === null ? {} : { cursor })
        });

        items.push(...page.items);
        revision = page.revision;
        limit = page.limit;
        observedAt = page.observedAt;

        const next = page.nextCursor;
        if (next === null || next === undefined || next.length === 0) {
            return { items, nextCursor: null, revision, limit, ...(observedAt === undefined ? {} : { observedAt }) };
        }

        // A cursor naming a page already collected from is a broken server, not more data.
        if (seen.has(next)) break;
        seen.add(next);
        cursor = next;
    }

    return { items, nextCursor: null, revision, limit, ...(observedAt === undefined ? {} : { observedAt }) };
};

export const getTool = (name: string): Promise<ToolDetail> =>
    request<ToolDetailResponse>(HARNESS_ROUTES.toolsByToolId(encodeURIComponent(name))).then((body) => body.tool);

// `PATCH /tools/{id}` — R3's ONE global switch for one catalogue entry: on or off for
// EVERY session. The body is exactly `{ enabled: boolean }` (../shared/harness-api.ts
// `ToolSettingsUpdate`), and the answer is the whole updated `ToolDetail` row, so the
// caller repaints from the server's figure rather than from an optimistic guess.
//
// Write-anytime: the route has no idle gate (a run in flight keeps the tool list it was
// given, and the next request rebuilds it), so the Tools pane can offer this control
// while a thread streams. Every catalogue entry accepts it — the harness-owned core set
// is switchable too — and an unknown name is a 404; `request` flattens either into an
// `ErrorBody.message` throw, which is the sentence the pane prints.
export const updateToolEnabled = (name: string, enabled: boolean): Promise<ToolDetail> =>
    request<ToolDetailResponse>(HARNESS_ROUTES.toolsByToolId(encodeURIComponent(name)), {
        method: 'PATCH',
        body: JSON.stringify({ enabled } satisfies PatchHarnessToolRequest)
    }).then((body) => body.tool);

// `POST /tools/{id}/executions` — the manual playground call. Both outcomes are a
// 200; the caller branches on `ok`, never on the status code.
export const executeGlobalTool = (name: string, parameters?: unknown): Promise<ToolCallResult> =>
    request<ToolCallResult>(HARNESS_ROUTES.toolsByToolIdExecutions(encodeURIComponent(name)), {
        method: 'POST',
        body: JSON.stringify({ parameters } satisfies GlobalToolExecutionRequest)
    });

// `POST /sessions/{id}/tools/{id}/executions` — the same untyped argument value
// resolved inside a session's registry, so a session-bound core tool
// (toolRequest/toolCreate/task/delegate) changes THAT conversation.
export const executeSessionTool = (
    sessionId: string,
    name: string,
    parameters?: unknown
): Promise<ToolCallResult> =>
    request<ToolCallResult>(
        HARNESS_ROUTES.sessionsBySessionIdToolsByToolIdExecutions(
            encodeURIComponent(sessionId),
            encodeURIComponent(name)
        ),
        {
            method: 'POST',
            body: JSON.stringify({ parameters } satisfies SessionToolExecutionRequest)
        }
    );

// Kept for the tool runner (./ui/tools.ts): a session id selects the session
// registry, its absence the deployment catalogue. One name, one call site.
export const callTool = (
    name: string,
    parameters: unknown,
    sessionId?: string
): Promise<ToolCallResult> =>
    sessionId === undefined || sessionId.length === 0
        ? executeGlobalTool(name, parameters)
        : executeSessionTool(sessionId, name, parameters);

// ---------------------------------------------------------------------------
// Plugins (T5 / R2-R3: the built-in catalogue + the settings an operator edits)
// ---------------------------------------------------------------------------

// `GET /plugins` — every auto-scanned built-in, its declared settings, and the
// effective values in force right now. One row carries the descriptor AND the
// current value, so the Plugins pane renders an editable form from a single
// read: `settings[].default` is the reset target beside `values[key]`.
export const listPlugins = (query: PageQuery = {}): Promise<Page<PluginSummary>> =>
    request<PluginSummaryPage>(`${HARNESS_ROUTES.plugins()}${pageParams(query)}`).then(pageOf);

// `PATCH /plugins/{id}` — change one plugin's settings and get the row back.
// `settings` is the map the pane edited: a value REPLACES that key's override,
// an explicit `null` resets it to the plugin's declared default, and an omitted
// key is untouched. The server validates every key against the plugin's own
// descriptor (400 for an unknown key, a wrong type, or a value outside
// `min`/`max`; 404 for a plugin this build does not ship), and an accepted
// change is visible to an EXISTING session on its next turn — no reload.
export const updatePluginSettings = (
    pluginId: string,
    settings: Record<string, number | string | boolean | null>
): Promise<PluginSummary> =>
    request<PluginDetailResponse>(HARNESS_ROUTES.pluginsByPluginId(encodeURIComponent(pluginId)), {
        method: 'PATCH',
        body: JSON.stringify({ settings } satisfies PluginSettingsUpdate)
    }).then((body) => body.plugin);

// ---------------------------------------------------------------------------
// Session plugins (R4: one session's OWN plugin settings)
// ---------------------------------------------------------------------------
//
// The session-scoped twin of the two calls above, for a pane that owns ONE
// conversation. A session copies the template's plugin settings at creation and owns
// that copy afterwards, so these reads answer "what does THIS conversation run with"
// and the global pair answers "what does the next session here start with". The rows
// are the same `PluginSummary` schema and the PATCH body is the same
// `PluginSettingsUpdate`, so one form component serves either scope — only the route
// (and therefore the scope) differs. An accepted PATCH is live for that session on
// its next turn with no rebuild, durable before the response, and reaches no other
// session and not the template.

// `GET /sessions/{id}/plugins` — every built-in, with THIS session's `enabled` and
// `values`. `revision` on the page is that session's own settings counter.
export const listSessionPlugins = (id: string, query: PageQuery = {}): Promise<Page<PluginSummary>> =>
    request<PluginSummaryPage>(
        `${HARNESS_ROUTES.sessionsBySessionIdPlugins(encodeURIComponent(id))}${pageParams(query)}`
    ).then(pageOf);

// `GET /sessions/{id}/plugins/{pluginId}` — one row, this session's values. 404 for an
// unknown session or a plugin this build does not ship.
export const getSessionPlugin = (id: string, pluginId: string): Promise<PluginSummary> =>
    request<PluginDetailResponse>(
        HARNESS_ROUTES.sessionsBySessionIdPluginsByPluginId(encodeURIComponent(id), encodeURIComponent(pluginId))
    ).then((body) => body.plugin);

// `PATCH /sessions/{id}/plugins/{pluginId}` — edit one plugin FOR THIS SESSION and get
// the row back: a value replaces this session's override, `null` clears it back to the
// plugin's declared default, an omitted key is untouched, and `enabled` is the reserved
// switch. Write-anytime (no idle window), and the next turn of THIS session is the one
// that changes.
export const updateSessionPluginSettings = (
    id: string,
    pluginId: string,
    settings: Record<string, number | string | boolean | null>
): Promise<PluginSummary> =>
    request<PluginDetailResponse>(
        HARNESS_ROUTES.sessionsBySessionIdPluginsByPluginId(encodeURIComponent(id), encodeURIComponent(pluginId)),
        { method: 'PATCH', body: JSON.stringify({ settings } satisfies PluginSettingsUpdate) }
    ).then((body) => body.plugin);

// Compact, deterministic description of a parsed JSON body, for the discovery
// failure below. Only the SHAPE is reported: a proxy body can be megabytes of
// provider HTML that happens to parse, and the operator needs "an object with
// fields ok", not a dump.
const describeShape = (value: unknown): string => {
    if (value === null) return 'null';
    if (value === undefined) return 'no body';
    if (Array.isArray(value)) return `an array of ${value.length} item(s)`;

    if (typeof value === 'object') {
        const keys = Object.keys(value as Record<string, unknown>);

        return keys.length === 0 ? 'an object with no fields' : `an object with fields ${keys.join(', ')}`;
    }

    // A primitive carries its own value, truncated: `"404 Not Found"` is the
    // sentence a mis-proxied mount answers with, and it is worth naming.
    const preview = typeof value === 'string' ? `"${value.slice(0, 40)}"` : String(value);

    return `a ${typeof value} (${preview})`;
};

// `POST /models` — provider discovery. `api_key` is write-only and travels in
// this body (never a query string), and `signal` abandons a superseded lookup.
//
// R2a: this is the one read whose success is a SHAPE rather than a status, so a
// 200 is not enough. The contract answer is `ModelIndex` = `{ models: string[],
// observed_at: number }` (../shared/harness-api.ts:889-897); anything else throws
// with the route and what actually arrived, in the same voice as the transport's
// non-JSON failure (:627-629). Silently answering `[]` for a malformed body — the
// previous behavior — is what made a stale server in front of the API look like "no
// models exist": the caller's catalogue went empty with no error to report and the
// picker kept only the remembered model (distribution/chat-assistant
// src/dashboard/plugins/source.ts:854-887, `refreshModels`).
//
// A legitimately EMPTY catalogue still resolves to `[]` (the contract's "the
// provider answered and served nothing usable"), so the empty case stays a value,
// never a failure.
export const listProviderModels = async (
    settings: RunnerSettingsInput,
    signal?: AbortSignal
): Promise<string[]> => {
    const route = pathOf(HARNESS_ROUTES.models());
    // `request` types the parsed body from the caller's declaration, so the value
    // is validated as `unknown` before it is trusted as a `ModelIndex`.
    const body: unknown = await request<ModelIndex>(HARNESS_ROUTES.models(), {
        method: 'POST',
        body: JSON.stringify({ settings } satisfies ModelDiscoveryRequest),
        ...(signal === undefined ? {} : { signal })
    });

    const models = (body as Partial<ModelIndex> | null | undefined)?.models;

    if (!Array.isArray(models)) {
        throw new Error(
            `The harness server returned an unexpected response for ${route} (expected the contract's {models: string[]} object, received ${describeShape(body)}).`
        );
    }

    return models as string[];
};

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

// `GET /sessions` — one page of session ROWS (metadata + counters). A rail of a
// hundred long conversations is therefore a constant-size response.
export const listSessions = (query: PageQuery = {}): Promise<Page<SessionSummary>> =>
    request<SessionSummaryPage>(`${HARNESS_ROUTES.sessions()}${pageParams(query)}`).then(pageOf);

// `GET /sessions/{id}` — the identified read: a row plus the live model map, the
// key-free endpoint view, the tool/action counts, and where turns run. Still no
// turns, threads, transcripts, display trees, or the frozen definition.
export const getSession = (id: string): Promise<SessionResource> =>
    request<SessionResponse>(HARNESS_ROUTES.sessionsBySessionId(encodeURIComponent(id))).then((body) => body.session);

export const createSession = (input: CreateSessionRequest): Promise<SessionResource> =>
    request<SessionResponse>(HARNESS_ROUTES.sessions(), {
        method: 'POST',
        body: JSON.stringify(input)
    }).then((body) => body.session);

// `PATCH /sessions/{id}` — `agent_models` MERGES, `title` replaces (null clears).
// History, definition and endpoint settings are immutable over HTTP.
export const updateSession = (id: string, input: UpdateSessionRequest): Promise<SessionResource> =>
    request<SessionResponse>(HARNESS_ROUTES.sessionsBySessionId(encodeURIComponent(id)), {
        method: 'PATCH',
        body: JSON.stringify(input)
    }).then((body) => body.session);

export const deleteSession = (id: string): Promise<DeleteSessionResult> =>
    request<DeleteSessionResult>(HARNESS_ROUTES.sessionsBySessionId(encodeURIComponent(id)), { method: 'DELETE' });

// Same DELETE with `keepalive` for the unload path: best effort, never depended
// upon (a plain fetch started from `pagehide` may be cancelled before it leaves).
export const deleteSessionOnUnload = (id: string): Promise<DeleteSessionResult> =>
    request<DeleteSessionResult>(HARNESS_ROUTES.sessionsBySessionId(encodeURIComponent(id)), {
        method: 'DELETE',
        keepalive: true
    });

// `POST /sessions/{id}/reset` — a receipt of what was discarded, never the emptied
// aggregate. The caller clears its window from the receipt instead of re-reading.
export const resetSession = (id: string): Promise<ResetSessionResult> =>
    request<ResetSessionResult>(HARNESS_ROUTES.sessionsBySessionIdReset(encodeURIComponent(id)), { method: 'POST' });

// `POST /sessions/{id}/cancel` — `{ all: true }` drains the queue as well; an
// absent body cancels the active run only and leaves queued tasks untouched.
export const cancelSession = (id: string, all = false): Promise<CancelSessionResult> =>
    request<CancelSessionResult>(HARNESS_ROUTES.sessionsBySessionIdCancel(encodeURIComponent(id)), {
        method: 'POST',
        ...(all ? { body: JSON.stringify({ all: true } satisfies CancelSessionRequest) } : {})
    });

// `GET /sessions/{id}/definition` — the frozen definition this session captured,
// read only when the configuration panel is opened.
export const getSessionDefinition = (id: string): Promise<SessionDefinitionResponse['definition']> =>
    request<SessionDefinitionResponse>(HARNESS_ROUTES.sessionsBySessionIdDefinition(encodeURIComponent(id))).then(
        (body) => body.definition
    );

// `GET /sessions/{id}/usage` — the server-computed fold, honest about unknowns.
// Lazy: opened from the details dialog, never on the transcript path.
export const getSessionUsage = (id: string): Promise<SessionUsageResponse> =>
    request<SessionUsageResponse>(HARNESS_ROUTES.sessionsBySessionIdUsage(encodeURIComponent(id)));

// `GET /sessions/{id}/commands` — the slash-command registry for the composer.
// Lazy: fetched when the composer sees its first `/`, not at session open.
export const listSessionCommands = (id: string, query: PageQuery = {}): Promise<Page<CommandPage['items'][number]>> =>
    request<CommandPage>(`${HARNESS_ROUTES.sessionsBySessionIdCommands(encodeURIComponent(id))}${pageParams(query)}`).then(pageOf);

// `GET /sessions/{id}/queue` — waiting tasks with a bounded PROMPT PREVIEW plus the
// exact recorded length, so a queue panel never becomes a multi-megabyte read.
export const listQueue = (id: string, query: PageQuery = {}): Promise<Page<QueuedTask>> =>
    request<QueuedTaskPage>(`${HARNESS_ROUTES.sessionsBySessionIdQueue(encodeURIComponent(id))}${pageParams(query)}`).then(pageOf);

// `GET /sessions/{id}/actions` — the owner questions still waiting (live only, at
// most the contract's `pending_actions` bound), with routing fields so a
// reconnected client answers the right conversation.
export const listPendingActions = (id: string): Promise<PendingActionListResponse> =>
    request<PendingActionListResponse>(HARNESS_ROUTES.sessionsBySessionIdActions(encodeURIComponent(id)));

// Browser + canvas registries are session-scoped and deliberately not paged: each
// registry is bounded by the server's instance cap. The read bypasses the session
// tool busy gate, so the transcript can show instances while a call is still running.
export const listSessionBackgroundInstances = (id: string): Promise<BackgroundInstanceListResponse> =>
    request<BackgroundInstanceListResponse>(
        HARNESS_ROUTES.sessionsBySessionIdBackgroundInstances(encodeURIComponent(id))
    );

// Kill exactly one registry entry. The route does not cancel the owning thread or
// tool call; the caller refreshes the inventory after the receipt arrives.
export const killSessionBackgroundInstance = (
    id: string,
    kind: BackgroundInstanceKind,
    instanceId: string
): Promise<DeleteBackgroundInstanceResult> =>
    request<DeleteBackgroundInstanceResult>(
        HARNESS_ROUTES.sessionsBySessionIdBackgroundInstancesByKindByInstanceId(
            encodeURIComponent(id),
            encodeURIComponent(kind),
            encodeURIComponent(instanceId)
        ),
        { method: 'DELETE' }
    );

// `GET /sessions/{id}/records` — the record store's BOOTSTRAP (T6/R2-R4). No paging
// parameters: the read is already bounded by the engine's own caps (200 entries per
// collection, the store-wide feed trimmed to 200 events), so a second client-side
// cursor would only duplicate the `store_rev` the response already states.
export const getSessionRecords = (id: string): Promise<RecordsSnapshotResponse> =>
    request<RecordsSnapshotResponse>(HARNESS_ROUTES.sessionsBySessionIdRecords(encodeURIComponent(id)));

// `GET /sessions/{id}/records?since=N` — the DELTA read: the feed rows after store
// position `N`. A `reset: true` answer is HTTP 200, not an error (the window trimmed
// past the cursor, or the store was replaced); the caller re-bootstraps with the
// snapshot form of the same path. `since` is validated HERE into the contract's
// spelling (a non-negative integer) so a caller cannot send a cursor the router
// refuses with a 400.
export const getSessionRecordsDelta = (id: string, since: number): Promise<RecordsDeltaResponse> =>
    request<RecordsDeltaResponse>(
        `${HARNESS_ROUTES.sessionsBySessionIdRecords(encodeURIComponent(id))}?since=${Math.max(0, Math.trunc(Number.isFinite(since) ? since : 0))}`
    );

// `POST /sessions/{id}/actions/{requestId}/answer` — one option id or free text.
// This resolves a question the running turn is paused on; it enqueues nothing.
export const answerAction = async (
    sessionId: string,
    requestId: string,
    choice: ActionChoiceInput
): Promise<boolean> => {
    const body = await request<AnswerActionResult>(
        HARNESS_ROUTES.sessionsBySessionIdActionsByRequestIdAnswer(
            encodeURIComponent(sessionId),
            encodeURIComponent(requestId)
        ),
        {
            method: 'POST',
            body: JSON.stringify({ choice } satisfies AnswerActionRequest)
        }
    );

    if (body.ok !== true) throw new Error('The harness server did not accept the answer.');

    return true;
};

// ---------------------------------------------------------------------------
// Session agents and toolbox
// ---------------------------------------------------------------------------

// `GET /sessions/{id}/agents` — the live roster. Not paged by contract: membership
// comes from the frozen definition plus the roster budget, so it is already bounded.
export const listSessionAgents = (id: string): Promise<SessionAgentListResponse> =>
    request<SessionAgentListResponse>(HARNESS_ROUTES.sessionsBySessionIdAgents(encodeURIComponent(id)));

// `GET .../agents/{id}` — one roster binding, including its inherited model and
// instruction provenance. The roster list remains the bounded collection read.
export const getSessionAgent = (id: string, agentId: string): Promise<SessionAgentBinding> =>
    request<SessionAgentResponse>(
        HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentId(encodeURIComponent(id), encodeURIComponent(agentId))
    ).then((body) => body.agent);

export const createSessionAgent = (id: string, input: CreateSessionAgentRequest): Promise<SessionAgentBinding> =>
    request<SessionAgentResponse>(HARNESS_ROUTES.sessionsBySessionIdAgents(encodeURIComponent(id)), {
        method: 'POST',
        body: JSON.stringify(input)
    }).then((body) => body.agent);

export const updateSessionAgent = (
    id: string,
    agentId: string,
    input: UpdateSessionAgentRequest
): Promise<SessionAgentBinding> =>
    request<SessionAgentResponse>(
        HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentId(encodeURIComponent(id), encodeURIComponent(agentId)),
        { method: 'PATCH', body: JSON.stringify(input) }
    ).then((body) => body.agent);

export const deleteSessionAgent = (id: string, agentId: string): Promise<DeleteSessionAgentResult> =>
    request<DeleteSessionAgentResult>(
        HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentId(encodeURIComponent(id), encodeURIComponent(agentId)),
        { method: 'DELETE' }
    );

// `GET .../agents/{id}/instruction` — the effective text ONE member runs with,
// plus provenance. The roster row carries only `instruction_chars`/`source`.
export const getSessionAgentInstruction = (id: string, agentId: string): Promise<SessionInstructionTextResponse> =>
    request<SessionInstructionTextResponse>(
        HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentIdInstruction(
            encodeURIComponent(id),
            encodeURIComponent(agentId)
        )
    );

// `PATCH .../agents/{id}/instruction` — replace the complete session override,
// or restore the inherited text with `null`. The canonical DTO exists even
// though the generated operation metadata currently omits its request name.
export const updateSessionAgentInstruction = (
    id: string,
    agentId: string,
    input: UpdateSessionAgentInstructionRequest
): Promise<SessionInstructionTextResponse> =>
    request<SessionInstructionTextResponse>(
        HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentIdInstruction(
            encodeURIComponent(id),
            encodeURIComponent(agentId)
        ),
        { method: 'PATCH', body: JSON.stringify(input) }
    );

// `GET .../agents/{id}/prefix` — the ordered PRESET HISTORY one member actually seeds
// (../shared/harness-api.ts `SessionPrefixTurnsResponse`, route
// `HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentIdPrefix`). WHY A ROUTE OF ITS OWN when the
// definition read inlines the harness's own map: a band is an ARRAY per member, so it stays out of
// the roster row the way instruction TEXT does, and this is the only read that states what THIS
// conversation seeds after the instruction block — a harness template's band plus whatever this
// session overrode, already resolved, in order. `source` names the layer that wrote it
// (`harness` | `session` | `none`); the shell renders `prefix` and never branches on the layer.
//
// A member that is not on this session's roster is a 404, and the transport throws: the caller
// reads it per member and skips the one that failed, exactly as `loadSessionConfiguration` does
// for the instruction read above.
export const getSessionAgentPrefix = (id: string, agentId: string): Promise<SessionPrefixTurnsResponse> =>
    request<SessionPrefixTurnsResponse>(
        HARNESS_ROUTES.sessionsBySessionIdAgentsByAgentIdPrefix(
            encodeURIComponent(id),
            encodeURIComponent(agentId)
        )
    );

// `GET /sessions/{id}/tools` — toolbox rows (catalogue projection + session facts),
// argument schema, source text and results deliberately absent from every row.
export const listSessionTools = (id: string, query: PageQuery = {}): Promise<Page<SessionToolPage['items'][number]> & { budget: SessionToolPage['budget'] }> =>
    request<SessionToolPage>(`${HARNESS_ROUTES.sessionsBySessionIdTools(encodeURIComponent(id))}${pageParams(query)}`).then(
        (body) => ({ ...pageOf(body), budget: body.budget })
    );

export const getSessionTool = (id: string, name: string): Promise<SessionToolDetail> =>
    request<SessionToolResponse>(
        HARNESS_ROUTES.sessionsBySessionIdToolsByToolId(encodeURIComponent(id), encodeURIComponent(name))
    ).then((body) => body.tool);

export const createSessionTool = (
    id: string,
    input: CreateSessionToolRequest
): Promise<SessionToolRegistrationResponse['registration']> =>
    request<SessionToolRegistrationResponse>(HARNESS_ROUTES.sessionsBySessionIdTools(encodeURIComponent(id)), {
        method: 'POST',
        body: JSON.stringify(input)
    }).then((body) => body.registration);

export const updateSessionTool = (
    id: string,
    name: string,
    input: UpdateSessionToolRequest
): Promise<SessionToolRegistrationResponse['registration']> =>
    request<SessionToolRegistrationResponse>(
        HARNESS_ROUTES.sessionsBySessionIdToolsByToolId(encodeURIComponent(id), encodeURIComponent(name)),
        { method: 'PATCH', body: JSON.stringify(input) }
    ).then((body) => body.registration);

export const deleteSessionTool = (id: string, name: string): Promise<DeleteSessionToolResult> =>
    request<DeleteSessionToolResult>(
        HARNESS_ROUTES.sessionsBySessionIdToolsByToolId(encodeURIComponent(id), encodeURIComponent(name)),
        { method: 'DELETE' }
    );

// `GET .../tools/{id}/source` — the installed source revision, read only when the
// editor opens the file.
export const getSessionToolSource = (id: string, name: string): Promise<SessionToolSourceResponse> =>
    request<SessionToolSourceResponse>(
        HARNESS_ROUTES.sessionsBySessionIdToolsByToolIdSource(
            encodeURIComponent(id),
            encodeURIComponent(name)
        )
    );

// ---------------------------------------------------------------------------
// Turns (rows → display → events → step/block/attachment detail)
// ---------------------------------------------------------------------------

// `GET /sessions/{id}/turns` — the compact ROWS. `order: 'desc'` answers newest
// first for a tail-following client, which is what a session open asks for; the
// cursor then walks OLDER rows, which is what "load older" is. Raw export alone
// passes `include_inactive: true` so retained deleted-family turns remain addressable.
export const listTurns = (id: string, query: PageQuery = {}): Promise<Page<TurnSummary>> =>
    request<TurnSummaryPage>(
        `${HARNESS_ROUTES.sessionsBySessionIdTurns(encodeURIComponent(id))}${pageParams(query)}`
    ).then(pageOf);

// `GET /sessions/{id}/turns/{turnId}` — the durable record as metadata + COUNTS,
// including the VERBATIM prompt (rows carry a preview). One identified read.
export const getTurn = (id: string, turnId: string): Promise<TurnResource & { updatedAt: number }> =>
    request<TurnResponse>(
        HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnId(encodeURIComponent(id), encodeURIComponent(turnId))
    ).then((body) => {
        const turn = body.turn as TurnResource & { updatedAt?: number };

        // Rust stamps `updated_at`; older in-process fixtures may already carry
        // the domain `updatedAt`. Preserve that equivalent spelling as a fallback.
        return { ...turn, updatedAt: turn.updated_at ?? turn.updatedAt ?? 0 };
    });

// `GET .../turns/{turnId}/display` — ONE turn's compiled display tree. The
// resource read is header-aware: the header revision wins when present, while
// the body revision remains the fallback for proxies that do not stamp it.
export const getTurnDisplayResource = async (
    id: string,
    turnId: string
): Promise<ResourceRead<TurnDisplay>> => {
    const read = await requestResource<TurnDisplayResponse>(
        HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnIdDisplay(encodeURIComponent(id), encodeURIComponent(turnId))
    );
    const revision = read.revision ?? read.data.display.revision;

    const display =
        revision === undefined
            ? read.data.display
            : (turnDisplayWithRevision(
                  read.data.display as unknown as DomainTurnDisplay,
                  revision
              ) as unknown as TurnDisplay);

    return {
        data: display,
        ...(read.epoch === undefined ? {} : { epoch: read.epoch }),
        ...(revision === undefined ? {} : { revision })
    };
};

// The legacy display facade keeps the wire-shaped tree used by ./view-api.ts.
// Epoch is stamped alongside revision so the next chat wrapper can reconcile a
// seed without losing the transport identity.
export const getTurnDisplay = async (
    id: string,
    turnId: string
): Promise<TurnDisplay & { epoch?: string }> => {
    const read = await getTurnDisplayResource(id, turnId);

    return { ...read.data, ...(read.epoch === undefined ? {} : { epoch: read.epoch }) };
};

// Domain/render-model counterpart for the chat stream fold. `projectDisplay`
// performs the wire-record -> discriminated-union narrowing; revision and epoch
// are then restored from the explicit resource read rather than inferred.
export const getTurnDisplayDomain = async (
    id: string,
    turnId: string
): Promise<DomainTurnDisplay & { epoch?: string }> => {
    const read = await getTurnDisplayResource(id, turnId);
    const display = projectDisplay(read.data) as DomainTurnDisplay;

    return {
        ...display,
        ...(read.revision === undefined ? {} : { revision: read.revision }),
        ...(read.epoch === undefined ? {} : { epoch: read.epoch })
    };
};

// `GET .../turns/{turnId}/events` — verbatim recorded events, paired with their
// recorded times, paged. Opt-in (raw transcript/export surfaces only).
export const listTurnEvents = (
    id: string,
    turnId: string,
    query: PageQuery = {}
): Promise<Page<TurnEventRow> & { totalEvents: number; partial: boolean }> =>
    request<TurnEventPage>(
        `${HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnIdEvents(encodeURIComponent(id), encodeURIComponent(turnId))}${pageParams(query)}`
    ).then((body) => ({ ...pageOf(body), totalEvents: body.total_events, partial: body.partial }));

// `GET .../turns/{t}/steps/{s}` — the recorded OPENING event and recorded RESULT of
// one step, verbatim, as one pair. Reached by one click and nothing else.
export const getStepDetail = (id: string, turnId: string, stepId: string): Promise<TurnStepDetail> =>
    request<TurnStepDetailResponse>(
        HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnIdStepsByStepId(
            encodeURIComponent(id),
            encodeURIComponent(turnId),
            encodeURIComponent(stepId)
        )
    ).then((body) => body.detail);

// `GET .../turns/{t}/blocks/{b}` — one context segment answered with its recorded
// bytes. This is the only way a segment's text reaches the browser.
export const getBlockDetail = (id: string, turnId: string, blockId: string): Promise<TurnBlockDetail> =>
    request<TurnBlockDetailResponse>(
        HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnIdBlocksByBlockId(
            encodeURIComponent(id),
            encodeURIComponent(turnId),
            encodeURIComponent(blockId)
        )
    ).then((body) => body.block);

// `PATCH .../turns/{t}/blocks/{b}` (T7) — the ONE write the segment dialog makes: switch
// this segment's transcript ENTRY into, or out of, the requests that follow. It is NOT the
// whole-document transcript PUT: a dialog holds a segment, not a document, and sending a
// document back would re-write every entry the conversation committed since the dialog was
// opened. The route reads the transcript itself, moves ONE flag on ONE ENTRY (R8 removed the
// unit cascade: a tool request entry and the results answering it are separate entries with
// separate flags, and provider pairing survives WITHOUT a fan-out because the projection
// answers every emitted `tool_calls[]` slot — a withheld request lets its results ride as an
// ownerless `tool` message, a withheld result comes back as a synthetic `withheld` one), and
// answers the state it PERSISTED, so the caller repaints from the server rather than from its
// click. The receipt's `included` is that ENTRY's verdict; the bar's live `context:set` frame
// carries the SEGMENT's figure (../server/api.ts `contextSegmentIncludedOf`), so a round whose
// request alone was switched off repaints opaque — see ../shared/turn-display.ts
// `ContextBlock.included` for the two granularities.
export const patchTurnBlock = (
    id: string,
    turnId: string,
    blockId: string,
    patch: PatchTurnBlockRequest
): Promise<TurnBlockWriteReceipt> =>
    // Rust's canonical PATCH response is the bare receipt, not an envelope.
    request<TurnBlockWriteReceipt>(
        HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnIdBlocksByBlockId(
            encodeURIComponent(id),
            encodeURIComponent(turnId),
            encodeURIComponent(blockId)
        ),
        { method: 'PATCH', body: JSON.stringify(patch) }
    );

// Preserve the original inclusion-only helper as a wrapper over the generic
// two-axis block write (included + reasoningIncluded).
export const patchBlockInclusion = (
    id: string,
    turnId: string,
    blockId: string,
    included: boolean
): Promise<TurnBlockWriteReceipt> => patchTurnBlock(id, turnId, blockId, { included });

// `GET .../turns/{t}/attachments/{a}` — ONE attachment's bytes, on demand. Rows and
// trees carry descriptors (identity, marker, size, `has_bytes`) only.
export const getAttachment = (id: string, turnId: string, attachmentId: string): Promise<AttachmentResponse['attachment']> =>
    request<AttachmentResponse>(
        HARNESS_ROUTES.sessionsBySessionIdTurnsByTurnIdAttachmentsByAttachmentId(
            encodeURIComponent(id),
            encodeURIComponent(turnId),
            encodeURIComponent(attachmentId)
        )
    ).then((body) => body.attachment);

// ---------------------------------------------------------------------------
// Threads + transcripts
// ---------------------------------------------------------------------------

// `GET /sessions/{id}/threads` — the roster as SIGNALS. The committed transcript
// (each entry bounded at 65,536 bytes) is deliberately absent, which is what makes
// a 256-conversation roster a bounded read. Canonical pages hide inactive rows;
// the lossless export explicitly opts into them with `include_inactive: true`.
export const listThreads = (id: string, query: PageQuery = {}): Promise<Page<ThreadSummary>> =>
    request<ThreadSummaryPage>(`${HARNESS_ROUTES.sessionsBySessionIdThreads(encodeURIComponent(id))}${pageParams(query)}`).then(pageOf);

export const getThread = (id: string, threadId: string): Promise<ThreadResource> =>
    request<ThreadResponse>(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadId(encodeURIComponent(id), encodeURIComponent(threadId))
    ).then((body) => body.thread);

export const createSessionThread = (id: string, input: CreateSessionThreadRequest): Promise<ThreadResource> =>
    request<ThreadResponse>(HARNESS_ROUTES.sessionsBySessionIdThreads(encodeURIComponent(id)), {
        method: 'POST',
        body: JSON.stringify(input)
    }).then((body) => body.thread);

// `POST .../threads/{id}/cancel` and `DELETE .../threads/{id}` answer receipts that
// name what moved (`revision`), not a post-mutation document: the stream is the
// document's update plane, so a stop no longer costs a full view round trip.
// R4 (T12): the receipt is the GENERATED contract type, not a hand-rolled mirror -
// the mirror pinned `status: 'stopped'`, which the honest wire value (the thread
// row's post-stop status) may widen. See `CancelThreadResult`, ../shared/harness-api.ts.
export const cancelSessionThread = (id: string, threadId: string): Promise<CancelThreadResult> =>
    request(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdCancel(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        ),
        { method: 'POST' }
    );

// `POST .../threads/{id}/resume` — a STOPPED conversation is not a finished one: as long
// as its answer has not been reached, the host can put the SAME thread back to work by
// re-running the input of its most recent unanswered turn. Empty body (the server re-
// submits the prompt/attachments it recorded on that turn row), and the answer is the SAME
// `TaskReceipt` shape as `submitTask` — at 200, because the caller asked for an
// already-recorded task rather than a new one — so the stream's `turn.upsert` frame paints
// the continuation and no document is re-read for it. 404 (unknown session/thread) and 409
// (not stopped, nothing recorded to replay, or the answer was already reached) throw with
// the server's own sentence via `request`; the caller reports it, it is never swallowed.
export const resumeSessionThread = (id: string, threadId: string): Promise<TaskReceipt> =>
    request<TaskReceipt>(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdResume(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        ),
        { method: 'POST' }
    );

export const deleteSessionThread = (id: string, threadId: string): Promise<DeleteThreadResult> =>
    request<DeleteThreadResult>(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadId(encodeURIComponent(id), encodeURIComponent(threadId)),
        { method: 'DELETE' }
    );

// `GET .../threads/{id}/transcript` — the cheap head: size, counts, revision,
// validity, role counts. Lets a client decide whether a paged read or a document
// read is the cheaper next step.
export const getTranscriptMetadata = (id: string, threadId: string): Promise<TranscriptMetadata> =>
    request<TranscriptMetadataResponse>(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdTranscript(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        )
    ).then((body) => body.transcript);

// `GET .../threads/{id}/transcript/messages` — paged entries, optional `role`
// filter. A tool entry's content is bounded at 65,536 bytes, which is exactly why
// this route is paged rather than embedded in a session read.
export const listTranscriptMessages = (
    id: string,
    threadId: string,
    query: PageQuery = {}
): Promise<Page<TranscriptMessagePage['items'][number]> & { total: number; agent: string; state: TranscriptMessagePage['transcript_state'] }> =>
    request<TranscriptMessagePage>(
        `${HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdTranscriptMessages(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        )}${pageParams(query)}`
    ).then((body) => ({
        ...pageOf(body),
        total: body.total,
        agent: body.agent,
        state: body.transcript_state
    }));

// `GET .../threads/{id}/transcript/document` — the whole transcript as one JSON
// TEXT document: the editor's and the export surface, and the counterpart of the
// whole-document PUT. Separate from the paged read on purpose, so "display" and
// "edit" stay differently sized operations.
export const getTranscriptDocument = (id: string, threadId: string): Promise<TranscriptDocumentResponse> =>
    request<TranscriptDocumentResponse>(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdTranscriptDocument(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        )
    );

// `PUT .../threads/{id}/transcript` — replace the whole document. `if_revision` is
// the optimistic-concurrency guard: a stale draft is refused rather than silently
// overwriting the other writer. `messages` is deliberately `unknown`: a
// structurally broken value is a SUCCESSFUL write reported in the receipt.
export const putTranscriptDocument = (
    id: string,
    threadId: string,
    messages: unknown,
    ifRevision?: number
): Promise<TranscriptWriteReceipt> => {
    const body: UpdateThreadTranscriptRequest = {
        messages,
        ...(ifRevision === undefined ? {} : { if_revision: ifRevision })
    };

    return request<TranscriptWriteReceipt>(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdTranscript(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        ),
        { method: 'PUT', body: JSON.stringify(body) }
    );
};

// ---------------------------------------------------------------------------
// Regenerate + sample previews (Rust SSE/JSON contracts)
// ---------------------------------------------------------------------------

/** Options shared by the two SSE preview clients. `fetch` is an optional transport seam for hosts and tests. */
export type HarnessPreviewTransport = {
    signal?: AbortSignal;
    fetch?: typeof fetch;
};

// Open one POST/SSE response through the same root, JSON markers, and error
// envelope as every other harness request. An abort before headers is a normal
// cancellation result, not an unreachable-server failure.
const openPreviewStream = async (
    route: string,
    body: unknown,
    options: HarnessPreviewTransport
): Promise<Response | undefined> => {
    const fetcher = options.fetch ?? globalThis.fetch;
    let response: Response;

    try {
        response = await fetcher(url(route), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                'X-Harness-Client': 'ui'
            },
            body: JSON.stringify(body),
            ...(options.signal === undefined ? {} : { signal: options.signal })
        });
    } catch (error) {
        if (options.signal?.aborted === true || isHarnessAbortError(error)) return undefined;
        throw new Error(`The harness server is unreachable: ${messageOf(error)}`);
    }

    if (!response.ok) throw new Error(await readError(response));

    return response;
};

/** The public regenerate result; abort retains partial text and revision zero. */
export type HarnessRegenerationResult = {
    content: string;
    aborted: boolean;
    revision: number;
    reasoning?: string;
    model?: string;
    usage?: HarnessUsage;
    epoch?: string;
};

export type HarnessRegenerationOptions = HarnessSseConsumeOptions<RegenerateStreamFrame> & HarnessPreviewTransport;

// `POST .../threads/{thread_id}/regenerate` — replace one durable assistant
// entry. The body uses the canonical `message_id`/`model` DTO directly; no
// chat-local path or projected transcript index is required.
export const regenerateThreadMessage = async (
    id: string,
    threadId: string,
    input: RegenerateThreadMessageRequest,
    options: HarnessRegenerationOptions = {}
): Promise<HarnessRegenerationResult> => {
    const body: RegenerateThreadMessageRequest = {
        message_id: input.message_id,
        // An empty override means inherit, matching the existing chat caller;
        // other values are sent verbatim for Rust's own validation.
        ...(input.model === undefined || input.model.length === 0 ? {} : { model: input.model })
    };
    const response = await openPreviewStream(
        HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdRegenerate(
            encodeURIComponent(id),
            encodeURIComponent(threadId)
        ),
        body,
        options
    );

    if (response === undefined) return { content: '', aborted: true, revision: 0 };

    const consumed: HarnessSseConsumption<RegenerateStreamFrame> = await consumeHarnessSse<RegenerateStreamFrame>(
        response,
        options
    );
    const metadata = consumed.epoch === undefined ? {} : { epoch: consumed.epoch };

    if (consumed.aborted) return { content: consumed.content, aborted: true, revision: 0, ...metadata };

    const frame = consumed.frame;
    if (frame === undefined) throw new Error('The regenerate stream ended without a terminal frame.');

    const message = frame.message;

    return {
        content: typeof message?.content === 'string' ? message.content : consumed.content,
        aborted: false,
        revision: frame.revision ?? consumed.revision ?? 0,
        ...(typeof message?.reasoning === 'string' ? { reasoning: message.reasoning } : {}),
        ...(typeof message?.model === 'string' ? { model: message.model } : {}),
        ...(message?.usage === undefined ? {} : { usage: message.usage }),
        ...metadata
    };
};

/** Non-writing JSON sample preview. */
export const sampleThread = (
    id: string,
    input: SampleThreadRequest,
    signal?: AbortSignal
): Promise<SampleThreadResponse> =>
    request<SampleThreadResponse>(HARNESS_ROUTES.sessionsBySessionIdSample(encodeURIComponent(id)), {
        method: 'POST',
        body: JSON.stringify(input),
        ...(signal === undefined ? {} : { signal })
    });

/** The sample-stream result carries the canonical done message, or partial text on abort. */
export type HarnessSampleStreamResult = {
    session_id: string;
    thread_id: string;
    message?: SampleThreadAnswer;
    content: string;
    aborted: boolean;
    epoch?: string;
    revision?: number;
};

export type HarnessSampleStreamOptions = HarnessSseConsumeOptions<SampleStreamFrame> & HarnessPreviewTransport;

// `POST .../sessions/{id}/sample/stream` — the same sample assembly as the JSON
// route, delivered as delta/reset/done/error SSE frames without a write.
export const sampleThreadStream = async (
    id: string,
    input: SampleThreadRequest,
    options: HarnessSampleStreamOptions = {}
): Promise<HarnessSampleStreamResult> => {
    const response = await openPreviewStream(
        HARNESS_ROUTES.sessionsBySessionIdSampleStream(encodeURIComponent(id)),
        input,
        options
    );

    if (response === undefined) {
        return { session_id: id, thread_id: input.thread_id, content: '', aborted: true };
    }

    const consumed = await consumeHarnessSse<SampleStreamFrame>(response, options);
    const metadata = {
        ...(consumed.epoch === undefined ? {} : { epoch: consumed.epoch }),
        ...(consumed.revision === undefined ? {} : { revision: consumed.revision })
    };

    if (consumed.aborted) {
        return { session_id: id, thread_id: input.thread_id, content: consumed.content, aborted: true, ...metadata };
    }

    const frame = consumed.frame;
    if (frame === undefined) throw new Error('The sample stream ended without a terminal frame.');

    return {
        session_id: frame.session_id,
        thread_id: frame.thread_id,
        message: frame.message,
        content: typeof frame.message?.content === 'string' ? frame.message.content : consumed.content,
        aborted: false,
        ...metadata
    };
};

// ---------------------------------------------------------------------------
// Submit (the only write on the transcript path)
// ---------------------------------------------------------------------------

// `POST /sessions/{id}/tasks` (202) — the durable submit. The answer is a
// RECEIPT: what was accepted, where it was put, and which resources moved. It
// never echoes the session or a turn record, because the receipt plus the
// stream's `turn.upsert` frame plus a bounded `/turns` page carry the same
// information at a fraction of the size. `thread_id` absent opens a new
// standalone conversation; a running target folds the input in as a STEER.
export type SubmitTaskInput = {
    input: string;
    attachments?: SubmitTaskRequest['attachments'];
    references?: SubmitTaskRequest['references'];
    threadId?: string;
};

export const submitTask = (id: string, submit: SubmitTaskInput): Promise<TaskReceipt> => {
    const body: SubmitTaskRequest = {
        input: submit.input,
        ...(submit.threadId === undefined || submit.threadId.length === 0
            ? {}
            : { thread_id: submit.threadId }),
        ...(submit.attachments === undefined || submit.attachments.length === 0
            ? {}
            : { attachments: submit.attachments }),
        ...(submit.references === undefined || submit.references.length === 0
            ? {}
            : { references: submit.references })
    };

    return request<TaskReceipt>(HARNESS_ROUTES.sessionsBySessionIdTasks(encodeURIComponent(id)), {
        method: 'POST',
        body: JSON.stringify(body)
    });
};

// ---------------------------------------------------------------------------
// Contract rows -> the descriptor shapes the panes render
// ---------------------------------------------------------------------------

// A definition card/definition as the rail and the configuration dialog render it.
// The contract spells these rows snake_case and splits "card" from "identified
// read"; the panes want ONE shape with camelCase conveniences, and they must not
// crash on the fields the card omits (`agent_models`, `agent_instructions`,
// `agent_colors` and the resolved core-tool set exist only on the identified read).
// Absent stays absent — `contract.ts` already reads each of these defensively.
export type HarnessCardView = {
    name: string;
    title: string;
    description: string;
    requiresEndpoint: boolean;
    // R20: the ENTRY agent — the member an unfocused submit opens a conversation for. A
    // ROUTING fact only: it holds no authority, may carry any rank, and the card has no
    // `primary` field any more (../shared/harness-api.ts `HarnessCard`).
    entry: string;
    // R20: the RANK of each member (agent name -> 'A'-'Z', A highest). Any number of members
    // may share one letter (../types/index.ts `AgentRank`). `descriptorOf` ALWAYS states a
    // map, reduced to the roster and its valid letters (`contract.ts#rosterRanksOf`); the
    // field stays optional so a hand-built row (a frozen view, a test fixture) can honestly
    // carry none, and ./contract.ts `ranksOf` reads an absent map as "no rank stated".
    ranks?: Partial<Record<string, AgentRank>>;
    agents: string[];
    tools: string[];
    // T7: THE HARNESS-WIDE DEFAULT MODEL (wire `default_model`, ../shared/harness-api.ts
    // `HarnessCard.default_model`). A BASELINE for members without an `agentModels` entry — the
    // resolution order is explicit override, then this value, then the session/global model.
    // Optional and copied only when the source states it, so a card that never configured a
    // default keeps its exact previous shape. Session scope freezes this value at creation.
    defaultModel?: string;
    builtin: boolean;
    definitionRevision: number;
    agentModels?: Record<string, string>;
    agentInstructions?: Record<string, string>;
    // T4/R2: the per-agent identity COLORS this definition configures (`agent_colors`).
    // Absent (not empty) when nothing is configured, exactly like the two maps above, so a
    // `HarnessCard` row that never carries the field maps to a row that omits it.
    agentColors?: Record<string, string>;
    // U6: the per-agent PRESET-HISTORY bands this definition seeds (`agent_prefixes`). The
    // identified read is the ONLY publisher (a LIST card never carries the map, and a band is an
    // array of turns rather than one string), and on a U6 server that read ALWAYS states the map —
    // `{}` when the definition seeds nothing — while a backend from before the feature names no map
    // at all. That presence is the capability the shell negotiates the preset editor from, so this
    // row keeps it exactly: a stated map (empty included) maps to a stated key, and an absent field
    // maps to an absent key rather than an invented empty map. A keyed `[]` is KEPT: "this member
    // seeds no history" is a stated decision, not an absence. ./contract.ts `statedPrefixesOf` is how
    // a caller tells the two apart, and ./main.ts `storedPrefixesOf` is where that answer decides
    // whether the dialog's preset-turns editor exists.
    agentPrefixes?: Record<string, HarnessPrefixTurn[]>;
    coreTools?: string[];
    instructionSummary?: HarnessInstructionSummaryEntry[];
};

export const descriptorOf = (card: HarnessCard | HarnessDefinition): HarnessCardView => ({
    name: card.name,
    title: card.title,
    description: card.description,
    requiresEndpoint: card.requires_endpoint,
    // R20: `entry` and `ranks` replace the old `primary`/`subagents` pair. The authority map
    // is reduced to what this browser may safely re-send — members' own keys, valid letters,
    // and the server's documented default when the row states nothing — see
    // `contract.ts#rosterRanksOf`. An empty echo would mean "a flat team that cannot
    // delegate" to the server and delete ranks this browser was never told about.
    //
    // `entry` is resolved here rather than passed through: the read shape states it, and the
    // documented client rule for a row that omits it is "the first member of `agents`, else the
    // card name" (../server/protocol.ts:384-388, ../shared/harness-api.ts:751). Resolving at this
    // boundary means the view NEVER carries an `entry: undefined` key for the shell to re-guard,
    // and `contract.ts#entryOf` keeps the same fallback for hand-built descriptors. Position
    // states routing only — it is not an authority claim, so this cannot promote a member.
    ...(() => {
        const entry = card.entry ?? card.agents[0] ?? card.name;
        const stated = 'ranks' in card ? card.ranks : undefined;

        return { entry, ranks: rosterRanksOf(entry, card.agents, stated) };
    })(),
    agents: [...card.agents],
    tools: [...card.tools],
    // T7: `default_model` -> `defaultModel`, with the same "stated only when set" rule as
    // the maps below. This is a scalar, so an empty string is not a stored default: the
    // contract stores "no default" as an absent field (../shared/harness-api.ts
    // `CreateHarnessRequest.default_model`), and inventing `''` here would turn the
    // dialog's untouched field into a touched clear on its first save.
    ...('default_model' in card && typeof card.default_model === 'string' && card.default_model.trim().length > 0
        ? { defaultModel: card.default_model.trim() }
        : {}),
    builtin: card.builtin,
    definitionRevision: card.definition_revision,
    ...('agent_models' in card && card.agent_models !== undefined ? { agentModels: { ...card.agent_models } } : {}),
    ...('agent_instructions' in card && card.agent_instructions !== undefined
        ? { agentInstructions: { ...card.agent_instructions } }
        : {}),
    // T4/R2: `agent_colors` -> `agentColors` (the contract's snake_case spelling of the same
    // optional map, ../shared/harness-api.ts:459). A CARD never states it (the identified
    // read is the only publisher), so the `in` guard above is what keeps an omitted field
    // omitted here rather than inventing an empty map on every row.
    ...('agent_colors' in card && card.agent_colors !== undefined
        ? { agentColors: { ...card.agent_colors } }
        : {}),
    // U6: `agent_prefixes` -> `agentPrefixes` (the contract's snake_case spelling of the same
    // optional map, ../shared/harness-api.ts `HarnessDefinition.agent_prefixes`). Two rules keep
    // this row honest:
    //   - only a real OBJECT map is published. Absent, `null`, an array or a scalar all mean "this
    //     document stated no band map", and the key stays off the view — ./contract.ts
    //     `statedPrefixesOf` is the one accessor that answers that question. For the two text maps
    //     above a fabricated `{}` costs only a repeated read; here it is the capability flag the
    //     preset editor shows, and a `{}` the shell later sends back is the contract's EXPLICIT
    //     clear of every stored band (`UpdateHarnessRequest.agent_prefixes`), so a malformed value
    //     must not be read as "asked, and nothing is seeded";
    //   - the value is projected turn by turn to the closed `system|user|assistant` + text shape and
    //     COPIED, so the view never aliases the response object a later edit could mutate. A keyed
    //     `[]` survives, because a band of no turns is a stated value on this contract.
    ...(() => {
        const stated =
            'agent_prefixes' in card ? statedPrefixesOf({ agentPrefixes: card.agent_prefixes }) : undefined;

        return stated === undefined ? {} : { agentPrefixes: stated };
    })(),
    ...('core_tools' in card && card.core_tools !== undefined ? { coreTools: [...card.core_tools] } : {}),
    ...('instruction_summary' in card && card.instruction_summary !== undefined
        ? { instructionSummary: card.instruction_summary }
        : {})
});

// A catalogue row as the tools view renders it. `session_bound` is the contract's
// spelling of "this entry only runs inside a conversation".
//
// R3 (the global enablement switch): `enabled` is NOT dropped — it is the figure the Tools pane
// paints its row toggle from (`aria-pressed` plus the green `data-enabled` edge on the tile;
// ./main.ts `paintToolRowEnablement`), and it rides every `GET /tools` row and
// the identified read (../shared/harness-api.ts `ToolSummary`). The row no longer
// carries a pinned-set flag: every catalogue entry is switchable now (the
// harness-owned core set included), so the frontend has no pinned-on branch to paint and
// reads no such figure.
export type ToolRowView = {
    name: string;
    group: string;
    description: string;
    tags: string[];
    visibility: 'core' | 'searchable';
    sessionBound: boolean;
    enabled: boolean;
    availability?: ToolSummary['availability'];
};

export const toolRowOf = (tool: ToolSummary | ToolDetail): ToolRowView => ({
    name: tool.name,
    group: tool.group,
    description: tool.description,
    tags: [...tool.tags],
    visibility: tool.visibility,
    sessionBound: tool.session_bound,
    enabled: tool.enabled,
    ...(tool.availability === undefined ? {} : { availability: tool.availability })
});

// A trusted-profile row as the picker renders it. A row carries no instruction TEXT
// (that is the identified read), so the picker's "preview" stays empty rather than
// claiming a prompt this read never published.
export type AgentRowView = {
    name: string;
    title: string;
    description: string;
    instruction: string;
    guidelines: string[];
    hasInstructionOverride: boolean;
    hasGlobalOverride: boolean;
};

export const agentRowOf = (agent: AgentSummary | AgentProfile): AgentRowView => ({
    name: agent.name,
    title: agent.title,
    description: agent.description,
    ...('instruction' in agent && typeof agent.instruction === 'string'
        ? { instruction: agent.instruction }
        : { instruction: '' }),
    ...('guidelines' in agent && Array.isArray(agent.guidelines) ? { guidelines: [...agent.guidelines] } : { guidelines: [] }),
    ...('has_instruction_override' in agent
        ? { hasInstructionOverride: agent.has_instruction_override === true }
        : { hasInstructionOverride: (agent as AgentProfile).instruction_source === 'global' }),
    ...('has_global_override' in agent
        ? { hasGlobalOverride: agent.has_global_override === true }
        : { hasGlobalOverride: (agent as AgentProfile).instruction_source === 'global' })
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

// The shell's first paint, in ONE round of concurrent bounded reads:
//
//   GET /                      -> ServiceInfo        (constant size: identity, capabilities, limits)
//   GET /config                -> GlobalConfigDocument (key-free defaults + runtime facts)
//   GET /harnesses?limit=25    -> first page of CARDS
//   GET /tools?limit=<max>     -> EVERY page of rows, until the cursor runs out (R4)
//   GET /agents?limit=25       -> first page of summaries (no instruction text)
//   GET /sessions?limit=25     -> first page of ROWS (metadata + counters only)
//
// Nothing here reads a turn, a thread, a transcript, or a display tree, and no
// read is unbounded: a deployment with 100 sessions and 40k recorded events boots
// with the same bytes as one with a single empty session. Catalogue pages beyond
// the first are pulled by the panes that list them (the harness rail's search, the
// tools view, the agent picker), which is where a larger page is actually justified.
//
// The TOOLS read is the one exception (R4): the Tools view is a catalogue the reader
// expects complete, and the stock build's 32 rows exceeded a default 25-row page, so the
// last 7 silently disappeared. `listAllTools` therefore asks for the contract's largest
// page and follows `next_cursor` to exhaustion, bounded by a pass guard — the tools
// catalogue is still a bounded read, it is just bounded by what the server actually has.
//
// The static-host chain is walked first (see `ensureApiRoot`), so on a Pages
// deployment every one of these requests already points at the live gateway.
export const loadBootstrap = async (): Promise<HarnessBootstrap> => {
    await ensureApiRoot();

    const [info, config, harnesses, tools, agents, sessions] = await Promise.all([
        getServiceInfo(),
        getGlobalConfig(),
        listHarnesses(),
        listAllTools(),
        listAgents(),
        listSessions()
    ]);

    const timeouts = providerTimeoutsOf(config);

    return {
        rootPath: info.api_root,
        info,
        presets: harnesses.items.map(descriptorOf),
        tools: tools.items.map(toolRowOf),
        agents: agents.items.map(agentRowOf),
        defaults: config.defaults,
        // Conditional spread: absence stays absence (see `HarnessBootstrap.providerTimeouts`).
        ...(timeouts === undefined ? {} : { providerTimeouts: timeouts }),
        sessions: sessions.items,
        cursors: {
            harnesses: harnesses.nextCursor,
            tools: tools.nextCursor,
            agents: agents.nextCursor,
            sessions: sessions.nextCursor
        }
    };
};

// Re-exported so the display facade (./view-api.ts) and the shell import the
// paging bounds from one place instead of restating them.
export { HARNESS_PAGE_LIMIT };

// The per-turn usage figure the details panel reads (a row on the turn, not on the
// session root any more), re-exported for the facade's mapping.
export type { HarnessUsage, SessionSummary, SessionResource, ThreadSummary, TurnSummary };
