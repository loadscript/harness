// The realtime plane: ONE centralized `harness.v1` WebSocket (T14).
//
// Why one socket: the contract prices a connection, not a subscription, and its
// default admission budgets are unbounded (`subscriptions_per_connection` and
// `client_messages_per_second` are the largest exact integer; a deployment may
// retune lower). One shared connection per page therefore costs
// a single handshake, a single heartbeat pair and a single resume, and every pane
// (session rail, focused conversation, a focused turn, the global catalogues) is a
// SCOPED SUBSCRIPTION on it. The SSE observer it replaces opened one long-lived
// HTTP stream per session and started each with a full document; this one starts
// with a `welcome` (epoch + limits) and then `subscription_state` baselines.
//
// THE RULES THIS MODULE ENFORCES (each one is a line of the spec's `x-websocket`
// section, and each is a bug the UI had before):
//   1. URL is `${API_ROOT}/stream` from `HARNESS_ROUTES.stream()`, scheme `ws:`/
//      `wss:` matched to the page, and the negotiated subprotocol is
//      `HARNESS_WS_SUBPROTOCOL` (`harness.v1`). There is no other realtime path:
//      NO SSE, no fallback transport, and NO reconnect-to-HTTP-snapshot.
//   2. Resume input is `hello` ONLY, and only as the FIRST frame of a connection
//      (a late `hello` is refused with `late_hello`). A reconnect therefore sends
//      the known `epoch` and, while valid, the cursor from the highest frame it
//      APPLIED, then re-opens its subscriptions; a subscription's own `cursor`
//      overrides the hello cursor.
//   3. A first connection has no epoch and sends no `hello`. After a dead cursor
//      is cleared, the hello carries only the epoch; the server starts each
//      subscription fresh at its own current position.
//   4. `subscription_state` is the reconciliation anchor: its `revisions` + `seq`
//      tell the caller which later frames a REST read already covers, and
//      `replayed_frames > 0` tells a resuming client it received history.
//   5. GAP = `sequence > expected` on a subscription. The client says so
//      (re-subscribes that subscription with its last APPLIED cursor and reports
//      a `frames_dropped` resync). The gap-revealing frame is withheld until
//      replay; duplicate/older sequences and stale epochs/revisions are ignored.
//   6. `resync_required` re-reads ONLY the resources the frame names, as bounded
//      pages (`link` already carries its page size). Never a snapshot boot.
//   7. A dropped connection NEVER cancels a task. Execution is server-owned; this
//      module closes and re-opens an OBSERVATION and nothing else, and it keeps
//      working without a socket at all (the caller falls back to bounded reads).
//   8. `ack` is sent only for a subscription that asked for `pace: 'ack'`, and it
//      names the highest sequence APPLIED (an ack on an unpaced subscription is a
//      legal no-op, so this client never needs to know whether it is paced).
//
// Test environment note: `WebSocket` may not exist (happy-dom / bare node). That is
// NOT an error condition here and NOT a reason to fall back to SSE: the host passes
// an explicit `socketFactory` double, and `createHarnessStream` reports a missing
// global only when no factory was given.

import { HARNESS_WS_SUBPROTOCOL } from '@loadscript/harness/shared/harness-api';
import {
    HARNESS_WS_CLOSE_CODES,
    HARNESS_WS_STREAM_LIMITS,
    isHarnessServerFrame
} from '@loadscript/harness/shared/harness-stream';
import type {
    WsClientMessage,
    WsProtocolError,
    WsResyncRequired,
    WsRevisionRecord,
    WsServerMessage,
    WsStreamLimits,
    WsSubscribe,
    WsSubscriptionFilters,
    WsSubscriptionScope,
    WsSubscriptionState,
    WsUpdate,
    WsWelcome
} from '@loadscript/harness/shared/harness-stream';
import { streamSocketUrl } from './api';

// The minimum socket surface this client drives. Declared structurally (not as
// `globalThis.WebSocket`) so a test double can satisfy it without pretending to be
// a browser, and so the real `WebSocket` satisfies it unchanged.
export type StreamSocket = {
    send(data: string): void;
    close(code?: number, reason?: string): void;
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    onclose: ((event: { code?: number; reason?: string }) => void) | null;
};

export type StreamSocketFactory = (url: string, protocol: string) => StreamSocket;

export type StreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

// One subscription's identity plus the callbacks that pane needs. `onUpdate` is
// called ONLY for a frame that arrived on THIS subscription, which is what makes
// "a frame that names a resource I am not showing is ignored" a property of the
// client and not of each pane.
export type StreamSubscriptionSpec = {
    scope: WsSubscriptionScope;
    sessionId?: string;
    threadId?: string;
    turnId?: string;
    // Narrowing may only REMOVE frames. A filter change is an unsubscribe plus a
    // subscribe with a NEW id, so this object is immutable for its lifetime.
    filters?: WsSubscriptionFilters;
    pace?: 'ordered' | 'ack';
    // Resume position for THIS subscription; overrides the connection `hello`.
    cursor?: string;
    onState?: (state: WsSubscriptionState) => void;
    onUpdate?: (update: WsUpdate) => void;
    onResync?: (frame: WsResyncRequired) => void;
    // A protocol error naming THIS subscription (unknown_resource,
    // unsupported_filter, ...): the pane reports it and stops waiting.
    onError?: (error: WsProtocolError) => void;
};

export type StreamSubscription = {
    id: string;
    spec: StreamSubscriptionSpec;
    // The last cursor this subscription applied — the resume token for a
    // re-subscribe, and the figure `resync_required` compares against.
    cursor: string | null;
    sequence: number;
    unsubscribe(): void;
};

export type StreamHandlers = {
    onStatus?: (status: StreamStatus) => void;
    onWelcome?: (welcome: WsWelcome) => void;
    // Every inbound frame, before routing. Used by the connection-state pill and
    // by tests that assert the protocol rather than a projection.
    onFrame?: (frame: WsServerMessage) => void;
    // A frame this client could not even tag (`type` outside the closed union).
    onUnknownFrame?: (value: unknown) => void;
};

export type StreamClientOptions = {
    handlers?: StreamHandlers;
    socketFactory?: StreamSocketFactory;
    limits?: Partial<WsStreamLimits>;
    // Injectable clock so a test can drive reconnect/heartbeat timing exactly.
    schedule?: (fn: () => void, ms: number) => () => void;
};

export type HarnessStreamClient = {
    status(): StreamStatus;
    // Opens the connection (idempotent while connecting/open).
    connect(): void;
    // Registers one subscription; sends it immediately when the socket is open,
    // otherwise queues it for the next `welcome` (a subscription made while
    // reconnecting is NOT lost).
    subscribe(spec: StreamSubscriptionSpec): StreamSubscription;
    // Clean goodbye: `bye`, then close 1000. Subscriptions are released, work is not.
    close(reason?: string): void;
    // Forces an immediate reconnect (the "Retry" affordance), keeping resume state.
    refresh(): void;
    // T3b: the RATE-LIMITED form of `refresh`, for callers that react to live data rather
    // than to a human pressing Retry. The board calls it when a thread watch is NEWLY
    // added while the plane is down (R2: expanding must promptly re-establish), and that
    // sync runs on every roster frame — an unthrottled force would cancel the pending
    // backoff and dial again per frame, which is the reconnect storm this client exists to
    // avoid (and would spend a deployment-retuned `client_messages_per_second` budget,
    // close 4429). One forced dial per down
    // period; the allowance returns when the plane reports `open` again.
    forceReconnectOnce(): void;
    // The last epoch and cursor this client APPLIED, for diagnostics and for a host
    // that persists them across reloads.
    resumeState(): { epoch: string | null; cursor: string | null };
    subscriptions(): StreamSubscription[];
};

// The defaults come from the contract constant, not from a local guess; `welcome`
// re-states them for the connection in force and this client re-adopts them, so a
// deployment that tunes a value inside the declared bounds is followed without a
// rebuild.
type Tunables = {
    heartbeatIntervalMs: number;
    heartbeatTimeoutIntervals: number;
    heartbeatTimeoutCloseCode: number;
    ackTimeoutMs: number;
    maxServerFrameBytes: number;
};

const tunablesOf = (override: Partial<WsStreamLimits> | undefined): Tunables => ({
    heartbeatIntervalMs: override?.heartbeat_interval_ms ?? HARNESS_WS_STREAM_LIMITS.heartbeat_interval_ms,
    heartbeatTimeoutIntervals:
        override?.heartbeat_timeout_intervals ?? HARNESS_WS_STREAM_LIMITS.heartbeat_timeout_intervals,
    heartbeatTimeoutCloseCode:
        override?.heartbeat_timeout_close_code ?? HARNESS_WS_STREAM_LIMITS.heartbeat_timeout_close_code,
    ackTimeoutMs: override?.ack_timeout_ms ?? HARNESS_WS_STREAM_LIMITS.ack_timeout_ms,
    maxServerFrameBytes: override?.max_server_frame_bytes ?? HARNESS_WS_STREAM_LIMITS.max_server_frame_bytes
});

// Reconnect backoff: capped exponential with jitter, so a server restart is
// survived without a thundering herd of tabs redialing the same instant.
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 10_000;

export const createHarnessStream = (options: StreamClientOptions = {}): HarnessStreamClient => {
    const handlers = options.handlers ?? {};
    // Welcome is authoritative for the connection in force; a deployment may
    // tune heartbeat/backpressure values inside the canonical declared bounds.
    let limits = tunablesOf(options.limits);

    // Timers are injectable so a test can fire a heartbeat deadline or a reconnect
    // backoff on demand instead of sleeping.
    const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
        const timer = globalThis.setTimeout(fn, ms);

        return () => globalThis.clearTimeout(timer);
    };

    // A host without a WebSocket implementation must say so explicitly (a test
    // double) rather than have this client invent an SSE path the contract removed.
    const socketConstructor = (globalThis as unknown as { WebSocket?: new (url: string, protocols: readonly string[]) => StreamSocket })
        .WebSocket;
    const factory: StreamSocketFactory | undefined =
        options.socketFactory ??
        (typeof socketConstructor === 'function'
            ? (url, protocol) => new socketConstructor(url, [protocol])
            : undefined);

    let socket: StreamSocket | undefined;
    let current: StreamStatus = 'idle';
    let manualClose = false;
    let attempts = 0;
    let reconnectCancel: (() => void) | undefined;
    let heartbeatCancel: (() => void) | undefined;

    // T3b: whether the CURRENT down period has already spent its forced dial (see
    // `forceReconnectOnce`). `setStatus` clears the allowance when the plane reaches
    // `open` (the outage is over) or `closed` (a deliberate full stop); nothing here
    // replaces the backoff schedule itself.
    let forcedWhileDown = false;

    // Resume state for the NEXT `hello`: the epoch this client last spoke to, and
    // the highest cursor it APPLIED on any subscription. A cursor from a previous
    // epoch is refused with `epoch_mismatch`, which is the honest answer rather
    // than a silently wrong replay.
    let epoch: string | null = null;
    let negotiatedEpoch: string | null = null;
    let cursor: string | null = null;

    // Subscriptions live here, keyed by the id THIS client chose (unique per
    // connection), so a pane correlates frames without a round trip.
    const subs = new Map<string, StreamSubscription>();
    let nextSubId = 0;

    // Per-subscription bookkeeping the spec requires for gap detection: the next
    // sequence this subscription must see. `null` = nothing seen yet, so the first
    // frame of a fresh subscription cannot "gap".
    const expected = new Map<string, number | null>();

    // Epoch of the last accepted baseline for each subscription. Update frames
    // do not repeat it, so this is the only way to reject a late frame from an
    // older server lifetime without confusing it with a new connection.
    const subscriptionEpochs = new Map<string, string>();

    // Revision records are keyed by epoch + resource + instance. A late REST
    // baseline or payload with a smaller revision is stale and is not delivered
    // to the pane; sequence/cursor bookkeeping still advances on the wire.
    const revisionRecords = new Map<string, WsRevisionRecord>();
    const revisionKey = (resource: string, id: string | null, recordEpoch: string): string =>
        `${recordEpoch}\u0000${resource}\u0000${id ?? ''}`;
    const isStaleRevision = (record: WsRevisionRecord): boolean => {
        const current = revisionRecords.get(revisionKey(record.resource, record.id, record.epoch));
        return current !== undefined && record.revision < current.revision;
    };
    const rememberRevision = (record: WsRevisionRecord): void => {
        if (!isStaleRevision(record)) revisionRecords.set(revisionKey(record.resource, record.id, record.epoch), record);
    };
    const rememberRevisionBaseline = (records: readonly WsRevisionRecord[]): void => {
        for (const record of records) rememberRevision(record);
    };

    // Registrations the server has ACKNOWLEDGED with a `subscription_state` frame (T3).
    // This is what tells a re-registration from an initial one: a `resync_required` that
    // ANSWERS a subscribe never registered the id at all
    // (../server/stream/broker.ts:742-762 returns before `session.subscriptions.set`), and
    // an `unsubscribe` naming an id the server does not hold is a protocol error
    // (`unknown_subscription`, broker.ts:810). T3b precision on the cost: that error frame
    // alone does NOT close the socket — only three consecutive frames that fail the CLIENT
    // UNION parse do, with 1007 (../server/stream/connection.ts:283) — so a stray goodbye
    // is harmless noise, and this set is what keeps the client from sending one.
    const registered = new Set<string>();

    // A resumed subscription receives its state first, then retained update
    // frames whose original subscription ids may differ from the new id. Track
    // each state->replay burst separately so those frames are routed to the
    // subscription named by the state, not to the original id's scope.
    type ReplayBurst = {
        targetId: string;
        remaining: number;
        stateSequence: number;
        stateCursor: string;
        // Rust's state sequence is the LAST replayed sequence. The retained
        // window is contiguous, so the count also gives the first sequence that
        // this burst must consume; this is what makes seq == state.sequence valid.
        nextSequence: number;
    };
    const replayBursts = new Map<string, ReplayBurst>();
    const replayAliases = new Map<string, string>();

    const clearReplay = (subId: string): void => {
        replayBursts.delete(subId);
        for (const [alias, target] of replayAliases) {
            // An alias belongs to one target only. Do not remove an alias that
            // has since been rebound to another replay burst.
            if (target === subId) replayAliases.delete(alias);
        }
    };
    const clearAllReplays = (): void => {
        replayBursts.clear();
        replayAliases.clear();
    };

    // Replay windows are scoped by resource, never merely by subscription id.
    // An original id that names another scope/resource must not be aliased to
    // the state frame's subscription.
    const sameScope = (left: StreamSubscriptionSpec, right: StreamSubscriptionSpec): boolean => {
        if (left.scope !== right.scope) return false;
        if (left.scope === 'global') return true;
        if (left.sessionId !== right.sessionId) return false;
        if (left.scope === 'thread') return left.threadId === right.threadId;
        if (left.scope === 'turn') return left.turnId === right.turnId;
        return true;
    };

    const setStatus = (next: StreamStatus): void => {
        if (current === next) return;
        current = next;

        // T3b: reaching `open` ends the down period, and reaching `closed` is a deliberate
        // full stop (both clear the forced-dial allowance, so the next drop or a later
        // expand after a close may force again — see `forcedWhileDown`).
        if (next === 'open' || next === 'closed') forcedWhileDown = false;

        handlers.onStatus?.(next);
    };

    // A new server epoch invalidates every retained cursor. The current socket
    // may already have sent its hello/subscribes; the server's resync frame is
    // the recovery signal, while this reset prevents a late old-epoch baseline
    // from becoming the next resume position.
    const acceptEpoch = (next: string): void => {
        if (epoch !== null && epoch !== next) {
            cursor = null;
            registered.clear();
            clearAllReplays();
            subscriptionEpochs.clear();
            for (const sub of subs.values()) {
                sub.cursor = null;
                sub.sequence = 0;
                expected.set(sub.id, null);
            }
        }
        epoch = next;
    };

    const send = (message: WsClientMessage): boolean => {
        if (socket === undefined || current !== 'open') return false;

        // NO client-side frame-size guard. The contract's shipped
        // `max_client_frame_bytes` is the largest exact integer and the server does
        // not refuse a client frame for size, so the browser may send any frame the
        // JS runtime can serialize and the transport can carry. The only failures
        // reported here are serialization and transport exceptions; both return
        // false and leave recovery to the close handler and reconnect path.
        try {
            socket.send(JSON.stringify(message));

            return true;
        } catch {
            return false;
        }
    };

    // Subscribe/re-subscribe one entry. `cursor` is sent when the subscription has
    // one (a resume), which is also how a gap is recovered without a new pane.
    const sendSubscribe = (sub: StreamSubscription): void => {
        const { spec } = sub;

        // The per-scope id contract is machine-checked by the schema, so building
        // the wrong shape here is a protocol error on the wire: `global` takes no
        // ids, `session` takes `session_id`, `thread` and `turn` take both of their
        // ids and never the other scope's.
        let frame: WsSubscribe;

        if (spec.scope === 'global') {
            frame = {
                type: 'subscribe',
                subscription_id: sub.id,
                scope: 'global',
                pace: spec.pace ?? 'ordered',
                ...(sub.cursor === null || sub.cursor === '' ? {} : { cursor: sub.cursor })
            };
        } else if (spec.scope === 'thread' && spec.sessionId !== undefined && spec.threadId !== undefined) {
            // T3: the thread scope carries its OWN cursor, exactly like `session` and
            // `turn`. The broker accepts one for every scope (../server/stream/broker.ts:720
            // `const cursor = request.cursor ?? session.resumeCursor`) and parks a replay
            // window when a thread subscription ends (:348-369), so a re-subscribe after a
            // drop resumes inside that window instead of restarting the subscription from
            // the server's current position — which is what lets `observeThread` tell a
            // RESUMED baseline (replayed frames: nothing to reconcile) from a FRESH one
            // (the window expired: the pane must re-read). Filters are deliberately absent:
            // the thread scope publishes no filterable field (../shared/harness-stream.ts
            // `HARNESS_WS_SCOPE_FILTERS`, and ../server/stream/protocol.ts:111-116 refuses
            // any other with `unsupported_filter`).
            frame = {
                type: 'subscribe',
                subscription_id: sub.id,
                scope: 'thread',
                session_id: spec.sessionId,
                thread_id: spec.threadId,
                pace: spec.pace ?? 'ordered',
                ...(sub.cursor === null || sub.cursor === '' ? {} : { cursor: sub.cursor })
            };
        } else if (spec.scope === 'turn' && spec.sessionId !== undefined && spec.turnId !== undefined) {
            frame = {
                type: 'subscribe',
                subscription_id: sub.id,
                scope: 'turn',
                session_id: spec.sessionId,
                turn_id: spec.turnId,
                ...(spec.filters === undefined ? {} : { filters: spec.filters }),
                pace: spec.pace ?? 'ordered',
                ...(sub.cursor === null || sub.cursor === '' ? {} : { cursor: sub.cursor })
            };
        } else if (spec.scope === 'session' && spec.sessionId !== undefined) {
            frame = {
                type: 'subscribe',
                subscription_id: sub.id,
                scope: 'session',
                session_id: spec.sessionId,
                ...(spec.filters === undefined ? {} : { filters: spec.filters }),
                pace: spec.pace ?? 'ordered',
                ...(sub.cursor === null || sub.cursor === '' ? {} : { cursor: sub.cursor })
            };
        } else {
            // A scope with no ids cannot be addressed; report rather than guess.
            spec.onError?.({
                type: 'error',
                code: 'unknown_resource',
                message: `A ${spec.scope} subscription needs its resource id.`,
                subscription_id: sub.id,
                retryable: false
            });

            return;
        }

        send(frame);
    };

    const clearHeartbeatWatch = (): void => {
        if (heartbeatCancel !== undefined) {
            heartbeatCancel();
            heartbeatCancel = undefined;
        }
    };

    // (Re)arm the heartbeat deadline. Every inbound frame counts as liveness — a
    // server that is busy publishing is by definition alive — but the deadline is
    // always `interval * timeout_intervals`, so a stalled publisher is still caught.
    const armHeartbeatWatch = (): void => {
        clearHeartbeatWatch();

        const schedule = options.schedule ?? defaultSchedule;
        const timeoutMs = limits.heartbeatIntervalMs * limits.heartbeatTimeoutIntervals;

        heartbeatCancel = schedule(() => {
            if (current === 'open') {
                // Silent peer: close from THIS side with the contract's own code and let
                // the reconnect path resume from the last cursor.
                socket?.close(limits.heartbeatTimeoutCloseCode, 'heartbeat timeout');

                return;
            }

            // THE STUCK DIAL (T3). This watchdog used to no-op unless the state was
            // `open`, while `open()` arms it BEFORE the upgrade completes — so a socket
            // that is `connecting` forever (a proxy that holds the handshake, a server
            // that accepts TCP and dies before the 101, a half-open resume) could never
            // recover: nothing closes it, `open()` refuses to re-dial while connecting,
            // and a pane that subscribes in that state now queues instead of dialing
            // (see `subscribe` below). The deadline is the only clock this client has for
            // "the attempt itself is dead", so it ends the attempt and re-dials with
            // backoff instead of pretending the plane is alive.
            if (current === 'connecting' || current === 'reconnecting') {
                dropConnection(limits.heartbeatTimeoutCloseCode, 'connect timeout');
            }
        }, timeoutMs);
    };

    const scheduleReconnect = (): void => {
        if (manualClose || reconnectCancel !== undefined) return;

        const schedule = options.schedule ?? defaultSchedule;
        const backoff = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempts);
        const jitter = Math.floor(backoff * 0.25 * Math.random());

        attempts += 1;

        reconnectCancel = schedule(() => {
            reconnectCancel = undefined;
            open();
        }, backoff + jitter);
    };

    // The contract's recovery frame, minted CLIENT-SIDE for the one loss the server
    // cannot report by itself: the connection carrying this subscription just ended.
    // `reason: 'frames_dropped'` is the only value of that closed union
    // (../shared/harness-stream.ts `WsResyncRequired`) that says "everything after your
    // last cursor is missing", which is exactly what a drop means.
    const droppedFrameFor = (sub: StreamSubscription): WsResyncRequired => ({
        type: 'resync_required',
        subscription_id: sub.id,
        reason: 'frames_dropped',
        epoch: epoch ?? '',
        // The resume position THIS subscription holds; with none, the server starts it
        // fresh at its own current position, which is the honest answer after an outage.
        cursor: sub.cursor ?? '',
        resources: []
    });

    // The whole drop path, in ONE place (T3). It used to be the body of `onclose`, which
    // meant the ONLY thing that could reach a pane was an inbound frame — and a dropped
    // socket sends none. Every live subscription is now told to reconcile, the sequence
    // bookkeeping restarts for the fresh `subscription_state` baseline, and the reconnect
    // loop resumes with backoff.
    const handleDrop = (): void => {
        clearHeartbeatWatch();
        socket = undefined;

        if (manualClose) {
            setStatus('closed');

            return;
        }

        // The bookkeeping starts over so a fresh baseline is not compared against the
        // old sequence space (the next connection restarts its counters at 0), and no
        // registration is considered acknowledged any more: the server dropped all of
        // them with the connection.
        for (const id of expected.keys()) expected.set(id, null);
        for (const sub of subs.values()) sub.sequence = 0;
        subscriptionEpochs.clear();
        clearAllReplays();
        registered.clear();

        // A snapshot of the registrations: a pane's `onResync` may unsubscribe or
        // subscribe from inside this callback, and mutating `subs` mid-iteration would
        // otherwise decide which panes hear about the drop.
        for (const sub of [...subs.values()]) sub.spec.onResync?.(droppedFrameFor(sub));

        setStatus('reconnecting');
        scheduleReconnect();
    };

    // Ends the connection from THIS side (a heartbeat loss, a stuck dial) and runs the
    // drop path exactly once: the socket is detached BEFORE `close`, so the transport's
    // own `onclose` is refused by the `socket !== created` guards and cannot double-run
    // the reconnect or re-notify the panes.
    const dropConnection = (code: number, reason: string): void => {
        const dead = socket;

        socket = undefined;

        if (dead !== undefined) {
            try {
                dead.close(code, reason);
            } catch {
                // A socket that throws on close is by definition gone; the state below is
                // what the caller observes either way.
            }
        }

        handleDrop();
    };

    // Re-opens ONE registration from scratch (T3). Every recovery path (a client-detected
    // sequence gap, a server `resync_required`, a drop) ends the same way: the id is
    // released on the server when it is held there, the cursor is dropped when the caller
    // says the position is dead, and the subscription is dialled again so its
    // `subscription_state` baseline re-anchors the pane. `keepCursor` is the difference
    // between "resume inside the replay window" (a gap: the frames after the last applied
    // one are still retained) and "start at the server's current position" (a refused
    // cursor: retaining it would just be refused again).
    const reregister = (sub: StreamSubscription, keepCursor: boolean): void => {
        clearReplay(sub.id);

        if (keepCursor) {
            // A client-detected gap must keep its last APPLIED position until
            // the resumed state/replay arrives. Resetting expected to null here
            // would let the gap-revealing frame apply again outside that replay.
            expected.set(sub.id, sub.sequence + 1);
        } else {
            // A refused cursor starts a fresh registration at the server's
            // current position; its next state frame is the new anchor.
            expected.set(sub.id, null);
            sub.sequence = 0;
            subscriptionEpochs.delete(sub.id);
            sub.cursor = null;
        }

        // T3b: the goodbye is sent only when THIS client believes the server holds the
        // id. An `unsubscribe` naming an id the server does not hold is answered with a
        // single `unknown_subscription` error frame and no close
        // (../server/stream/broker.ts:810-813) — harmless, but pointless traffic on a
        // socket that is recovering, and the client's only knowledge of what the server
        // holds is this set (`registered`, which `handleDrop` clears on every drop).
        if (registered.has(sub.id)) {
            registered.delete(sub.id);
            send({ type: 'unsubscribe', subscription_id: sub.id });
        }

        sendSubscribe(sub);
    };

    // Payloads that carry a canonical revision can be checked against the
    // subscription baseline. Other update kinds are invalidations or display
    // folds and deliberately have no per-frame revision to compare.
    const revisionOfUpdate = (raw: WsUpdate, sub: StreamSubscription): WsRevisionRecord | undefined => {
        const recordEpoch = epoch ?? subscriptionEpochs.get(sub.id) ?? '';

        if (raw.kind === 'session.updated') {
            return { resource: 'session', id: raw.session.id, revision: raw.session.revision, epoch: recordEpoch };
        }

        if (raw.kind === 'usage.updated') {
            const id = raw.usage_patch.turn_id ?? raw.turn_id ?? sub.spec.sessionId ?? null;
            return id === null
                ? undefined
                : { resource: 'usage', id, revision: raw.usage_patch.revision, epoch: recordEpoch };
        }

        if (raw.kind === 'transcript.updated') {
            return {
                resource: 'transcript',
                id: raw.transcript.thread_id,
                revision: raw.transcript.revision,
                epoch: recordEpoch
            };
        }

        return undefined;
    };

    // The state cursor is the reconciliation anchor for the whole replay
    // burst. Finishing a burst restores normal next-sequence/duplicate rules
    // at state.sequence + 1, even when the last replay frame used an old id.
    const finishReplay = (sub: StreamSubscription, burst: ReplayBurst): void => {
        expected.set(sub.id, burst.stateSequence + 1);
        cursor = burst.stateCursor;
        sub.cursor = burst.stateCursor;
        sub.sequence = burst.stateSequence;
        clearReplay(sub.id);
    };

    const replayCandidate = (
        raw: WsUpdate,
        burst: ReplayBurst
    ): { sub: StreamSubscription; burst: ReplayBurst } | undefined => {
        if (burst.remaining <= 0) return undefined;

        const sub = subs.get(burst.targetId);
        if (sub === undefined) return undefined;

        const isTarget = raw.subscription_id === sub.id;
        // If the id belongs to another live subscription, its resource scope is
        // the guard against aliasing a frame to the wrong pane. Unknown ids are
        // retained-frame ids from the subscription named by the state frame.
        const original = subs.get(raw.subscription_id);
        if (original !== undefined && original.id !== sub.id && !sameScope(original.spec, sub.spec)) {
            return undefined;
        }

        // Retained frames cannot be above the state anchor. A target-id frame
        // above it is returned so applyUpdate can recover instead of applying
        // an out-of-order live frame in the middle of a replay.
        if (raw.sequence > burst.stateSequence && !isTarget) return undefined;

        return { sub, burst };
    };

    // Resolve an update through an active replay alias first. Once the burst
    // is complete the alias is gone, so a later frame with the original id is
    // handled only by its own still-registered subscription (or ignored).
    const replayFor = (raw: WsUpdate): { sub: StreamSubscription; burst: ReplayBurst } | undefined => {
        const aliasTarget = replayAliases.get(raw.subscription_id);
        if (aliasTarget !== undefined) {
            const burst = replayBursts.get(aliasTarget);
            if (burst !== undefined) return replayCandidate(raw, burst);
            replayAliases.delete(raw.subscription_id);
        }

        const candidates = [...replayBursts.values()]
            .map((burst) => replayCandidate(raw, burst))
            .filter((candidate): candidate is { sub: StreamSubscription; burst: ReplayBurst } => candidate !== undefined);

        // A target id disambiguates simultaneous bursts. Otherwise an unknown
        // id with more than one possible burst is ambiguous and must not be
        // guessed; the ordinary direct subscription lookup remains available.
        if (candidates.length > 1) {
            const directTarget = candidates.find((candidate) => candidate.sub.id === raw.subscription_id);
            return directTarget;
        }

        return candidates[0];
    };

    const applyUpdate = (sub: StreamSubscription, raw: WsUpdate, replay?: ReplayBurst): void => {
        const subEpoch = subscriptionEpochs.get(sub.id);

        // Replay frames inherit the NEW subscription's epoch, not the epoch
        // of the original id that happens to be spelled on the wire.
        if (subEpoch !== undefined && epoch !== null && subEpoch !== epoch) {
            recover(sub);
            return;
        }

        if (replay === undefined) {
            const want = expected.get(sub.id);

            // Normal traffic suppresses duplicates and withholds a
            // gap-revealing frame until its cursor replay arrives.
            if (want !== null && want !== undefined && raw.sequence < want) return;
            if (want !== null && want !== undefined && raw.sequence > want) {
                recover(sub);
                return;
            }
        } else {
            if (replay.remaining <= 0) return;

            // Retained frames name the ORIGINAL subscription(s). Alias each
            // such id to the state frame's new id for this burst; live frames
            // after the burst use the new id again.
            if (raw.subscription_id !== sub.id) replayAliases.set(raw.subscription_id, sub.id);

            // A replay burst has its own wire-order cursor. In particular the
            // first frame may equal state.sequence; normal `state.sequence + 1`
            // duplicate suppression must not discard it.
            if (raw.sequence < replay.nextSequence) return;
            if (raw.sequence > replay.nextSequence) {
                // The gap-revealing frame is withheld. Recovery uses the last
                // APPLIED replay cursor, so the missing sequence and this frame
                // are both delivered by the next valid replay.
                recover(sub);
                return;
            }
        }

        const revision = revisionOfUpdate(raw, sub);
        const stale = revision === undefined ? false : isStaleRevision(revision);
        if (revision !== undefined && !stale) rememberRevision(revision);

        expected.set(sub.id, raw.sequence + 1);
        cursor = raw.cursor;
        sub.cursor = raw.cursor;
        sub.sequence = raw.sequence;

        if (replay !== undefined) {
            replay.nextSequence += 1;
            replay.remaining -= 1;
            if (replay.remaining === 0) finishReplay(sub, replay);
        }

        // A stale payload is still a consumed sequence position, but it is
        // not new evidence and must not repaint the caller's view model.
        if (!stale) sub.spec.onUpdate?.(raw);

        // Acking is optional everywhere else, and an ack on an unpaced
        // subscription is ignored rather than an error, so this client acks
        // whenever it was asked to pace and never otherwise. Replay acks use
        // the NEW subscription id, never the original retained-frame id.
        if (sub.spec.pace === 'ack') send({ type: 'ack', subscription_id: sub.id, sequence: raw.sequence });
    };

    const handleFrame = (raw: unknown): void => {
        // The union is discriminated on `type`; anything else is data to tolerate,
        // never a reason to drop the connection.
        if (!isHarnessServerFrame(raw)) {
            handlers.onUnknownFrame?.(raw);

            return;
        }

        handlers.onFrame?.(raw);

        if (raw.type === 'welcome') {
            if (raw.protocol !== HARNESS_WS_SUBPROTOCOL) {
                handlers.onUnknownFrame?.(raw);
                return;
            }

            attempts = 0;
            negotiatedEpoch = raw.epoch;
            acceptEpoch(raw.epoch);
            if (raw.limits !== undefined) limits = tunablesOf(raw.limits);
            handlers.onWelcome?.(raw);
            armHeartbeatWatch();

            return;
        }

        if (raw.type === 'subscription_state') {
            // A state frame for a subscription this client already released is
            // ignored: the id is ours, so an unknown id means "no pane wants this".
            const sub = subs.get(raw.subscription_id);
            if (sub === undefined) return;

            // The welcome on THIS socket is the epoch authority. A late baseline
            // from another epoch is stale evidence, not a new resume position.
            if (negotiatedEpoch !== null && raw.epoch !== negotiatedEpoch) {
                sub.spec.onResync?.({
                    type: 'resync_required',
                    subscription_id: sub.id,
                    reason: 'epoch_mismatch',
                    epoch: negotiatedEpoch,
                    cursor: sub.cursor ?? '',
                    resources: []
                });
                reregister(sub, false);
                return;
            }

            // While the server holds this registration, an older or equal
            // baseline is stale/duplicate evidence. Re-registration deliberately
            // clears `registered` first, so a fresh seq0 baseline is accepted
            // instead of being compared with the old sequence space.
            if (registered.has(raw.subscription_id)) {
                if (raw.sequence <= sub.sequence) return;
            }

            if (epoch !== null && raw.epoch !== epoch) acceptEpoch(raw.epoch);
            clearReplay(sub.id);
            epoch = raw.epoch;
            cursor = raw.cursor;
            sub.cursor = raw.cursor;
            sub.sequence = raw.sequence;
            expected.set(raw.subscription_id, raw.sequence + 1);
            subscriptionEpochs.set(raw.subscription_id, raw.epoch);
            if (Array.isArray(raw.revisions)) rememberRevisionBaseline(raw.revisions);

            // Rust sends state(last replay sequence) and then the retained
            // burst, including a frame whose sequence equals state.sequence.
            // Keep the burst explicit instead of treating that first replay
            // frame as an ordinary duplicate of the state baseline.
            const replayedFrames =
                typeof raw.replayed_frames === 'number' && Number.isFinite(raw.replayed_frames)
                    ? Math.max(0, Math.trunc(raw.replayed_frames))
                    : 0;
            if (replayedFrames > 0) {
                replayBursts.set(sub.id, {
                    targetId: sub.id,
                    remaining: replayedFrames,
                    stateSequence: raw.sequence,
                    stateCursor: raw.cursor,
                    nextSequence: raw.sequence - replayedFrames + 1
                });
            }

            // The server holds this registration from here on (see `registered` above).
            registered.add(raw.subscription_id);
            sub.spec.onState?.(raw);

            return;
        }

        if (raw.type === 'update') {
            // A replayed update retains its ORIGINAL subscription id. Resolve
            // it through the active state->replay burst before doing a normal
            // id lookup; after the burst, normal duplicate/gap rules resume.
            const replay = replayFor(raw);
            if (replay !== undefined) {
                applyUpdate(replay.sub, raw, replay.burst);
                return;
            }

            const sub = subs.get(raw.subscription_id);
            if (sub !== undefined) applyUpdate(sub, raw);

            return;
        }

        if (raw.type === 'resync_required') {
            const deadCursor = raw.reason === 'cursor_expired' || raw.reason === 'epoch_mismatch';
            // Invalidate the connection cursor even if the named subscription
            // was released while this response was in flight. A later hello must
            // never request the position the server just declared dead.
            if (deadCursor) cursor = null;

            const sub = subs.get(raw.subscription_id);
            if (sub === undefined) return;

            // This frame is the server's recovery authority, including an
            // epoch_mismatch answer to the hello sent on this connection.
            negotiatedEpoch = raw.epoch;
            acceptEpoch(raw.epoch);
            epoch = raw.epoch;
            cursor = raw.cursor;
            // cursor_expired and epoch_mismatch declare the connection-level
            // resume position dead too. Leaving raw.cursor here would make the
            // next hello request the same dead position forever.
            if (deadCursor) cursor = null;
            sub.cursor = raw.cursor;
            sub.spec.onResync?.(raw);

            // THE RE-REGISTRATION (T3). The server answers a SUBSCRIBE with this frame
            // when the cursor is dead (`cursor_expired`) or names another epoch, and in
            // that branch it never registers the subscription at all. A fresh
            // registration (no cursor) is the contract's answer. A mid-life
            // `frames_dropped` resync DOES hold the id, so `reregister` releases it first.
            reregister(sub, false);

            return;
        }

        if (raw.type === 'error') {
            const sub = subs.get(raw.subscription_id ?? '');
            if (sub !== undefined) sub.spec.onError?.(raw);

            // A close code means the server closes right after this frame; the
            // `close` handler owns the reconnect, so nothing is scheduled here.
            return;
        }

        // `heartbeat` / `pong`: the peer is alive, so the deadline moves.
        armHeartbeatWatch();
    };

    // Recovery for ONE subscription: re-subscribe with its last applied cursor. The
    // server either replays (bounded by `replay_frames`/`replay_seconds`) or answers
    // `resync_required` with the resource links to re-read, so a gap converges to
    // REST reads and never to a history snapshot.
    const recover = (sub: StreamSubscription): void => {
        sub.spec.onResync?.(droppedFrameFor(sub));
        reregister(sub, true);
    };

    const open = (): void => {
        if (factory === undefined) {
            // No transport at all (a bare-node test, a browser with sockets blocked).
            // Stay `idle` and let the caller use bounded reads: this is a degraded
            // observation path, never a failed task.
            setStatus('closed');

            return;
        }

        if (current === 'connecting' || current === 'open') return;

        setStatus(attempts === 0 ? 'connecting' : 'reconnecting');
        manualClose = false;

        let created: StreamSocket;

        try {
            created = factory(streamSocketUrl(), HARNESS_WS_SUBPROTOCOL);
        } catch {
            // A failed upgrade is a transport problem, not a task failure: keep the
            // resume state and dial again with backoff.
            scheduleReconnect();

            return;
        }

        socket = created;
        negotiatedEpoch = null;
        armHeartbeatWatch();

        created.onopen = () => {
            if (socket !== created) return;

            setStatus('open');
            armHeartbeatWatch();

            // `hello` is the ONLY resume input in the contract, and it is honoured
            // only as the first frame. Once an epoch is known, send the hello even
            // after a dead cursor was cleared; the omitted cursor makes this a
            // fresh resume instead of repeatedly requesting the expired position.
            if (epoch !== null) {
                send({
                    type: 'hello',
                    protocol: HARNESS_WS_SUBPROTOCOL,
                    epoch,
                    ...(cursor === null || cursor === '' ? {} : { cursor })
                });
            }

            for (const sub of subs.values()) sendSubscribe(sub);
        };

        created.onmessage = (event) => {
            if (socket !== created) return;

            armHeartbeatWatch();

            let parsed: unknown;
            try {
                parsed = JSON.parse(String(event.data));
            } catch {
                return;
            }

            handleFrame(parsed);
        };

        created.onerror = () => {
            if (socket !== created) return;

            // The transport problem is reported by the close that follows; a task
            // keeps running regardless (rule 7).
            armHeartbeatWatch();
        };

        created.onclose = () => {
            if (socket !== created) return;

            // THE DROP PATH, in one place (see `handleDrop`): notify every subscription,
            // reset the sequence bookkeeping, and re-dial with backoff. A pane that used
            // to keep its pre-drop document forever is now told to reconcile.
            handleDrop();
        };
    };

    // The shared body of `refresh` and `forceReconnectOnce` (T3b): release the heartbeat
    // watchdog, cancel any pending backoff, drop the socket with the resume state (epoch +
    // cursor) intact so the next connection replays inside the retention window, and dial
    // immediately.
    const reconnectNow = (): void => {
        clearHeartbeatWatch();

        if (reconnectCancel !== undefined) {
            reconnectCancel();
            reconnectCancel = undefined;
        }

        if (socket !== undefined) socket.close(1011, 'client refresh');

        open();
    };

    return {
        status: () => current,

        connect: () => {
            open();
        },

        subscribe: (spec) => {
            nextSubId += 1;

            const id = `s${nextSubId}`;
            const sub: StreamSubscription = {
                id,
                spec,
                cursor: spec.cursor ?? null,
                sequence: 0,
                unsubscribe: () => {
                    if (!subs.has(id)) return;

                    subs.delete(id);
                    expected.delete(id);
                    clearReplay(id);
                    subscriptionEpochs.delete(id);

                    // T3b: the goodbye goes only when the server actually holds this id,
                    // mirroring `reregister` above. Two corrections to the previous
                    // comment, which claimed this "stops the server queueing frames for
                    // the pane even mid-drop":
                    //   - mid-drop, `send` is a no-op on a non-open socket, so nothing
                    //     reached the server anyway; on a drop this client discards the
                    //     whole registration set (`handleDrop` clears `registered`) and
                    //     re-registers from `subs` on the next `welcome`, and the SERVER
                    //     drops every registration with the socket at itself
                    //     (../server/stream/connection.ts:356).
                    //   - an id the server never held (or no longer holds) would buy one
                    //     `unknown_subscription` error frame per farewell
                    //     (../server/stream/broker.ts:810-813) — tolerated, but pointless.
                    if (registered.delete(id)) send({ type: 'unsubscribe', subscription_id: id });
                }
            };

            subs.set(id, sub);
            expected.set(id, null);

            // Queued while not open: `onopen` flushes every subscription, so a pane
            // that mounted during a reconnect still gets its frames.
            if (current === 'open') sendSubscribe(sub);
            else if (current === 'connecting' || current === 'reconnecting') {
                // T3: a subscribe during an outage used to call `open()`, whose only
                // guard is `connecting`/`open` — so in `reconnecting` it DIALED IMMEDI-
                // ATELY, in front of the backoff timer that is already pending, and each
                // pane that mounted (or re-expanded) during the outage started another
                // connection attempt. That is the reconnect storm this client's own
                // comment says it exists to avoid, and a burst a deployment-retuned
                // `client_messages_per_second` budget would price (close 4429; the
                // shipped default is unbounded). The registration is queued instead;
                // `scheduleReconnect` is a no-op while the timer is pending and is the
                // safety net when it is not.
                scheduleReconnect();
            } else open();

            return sub;
        },

        close: (reason) => {
            manualClose = true;
            clearHeartbeatWatch();

            if (reconnectCancel !== undefined) {
                reconnectCancel();
                reconnectCancel = undefined;
            }

            if (current === 'open') {
                // A clean goodbye: the server closes with 1000, which is how this
                // connection does not look like a drop in the server's diagnostics.
                send({ type: 'bye', ...(reason === undefined ? {} : { reason }) });
                socket?.close(HARNESS_WS_CLOSE_CODES.NORMAL, reason ?? 'client bye');
            } else {
                socket?.close(HARNESS_WS_CLOSE_CODES.NORMAL, reason ?? 'client bye');
            }

            socket = undefined;
            subs.clear();
            expected.clear();
            subscriptionEpochs.clear();
            revisionRecords.clear();
            clearAllReplays();
            registered.clear();
            setStatus('closed');
        },

        refresh: () => reconnectNow(),

        // T3b: the rate-limited form, for patch-driven callers (the board's follow sync
        // runs on every `thread.upsert`). One forced dial per down period: the first
        // expand while the plane is down re-dials immediately, later ones leave the
        // backoff clock alone. `open` means there is nothing to force, and re-arms the
        // allowance for the next drop.
        forceReconnectOnce: () => {
            if (current === 'open') {
                forcedWhileDown = false;

                return;
            }

            if (forcedWhileDown) return;

            forcedWhileDown = true;
            reconnectNow();
        },

        resumeState: () => ({ epoch, cursor }),

        subscriptions: () => [...subs.values()]
    };
};

// The application-level singleton. The shell owns exactly one of these per page and
// registers scoped subscriptions per pane, which is what keeps the connection count
// constant however many sessions and turns are open.
let shared: HarnessStreamClient | undefined;

// Options the FIRST `harnessStream()` call gets. The shell calls it with no argument
// (it wants the real socket), and a test host installs a socket double here before
// any module asks for the client — without this seam the singleton would capture the
// real `globalThis.WebSocket` and a suite could never drive a frame on purpose.
let defaults: StreamClientOptions | undefined;

export const configureHarnessStream = (options?: StreamClientOptions): void => {
    defaults = options;
};

export const harnessStream = (options?: StreamClientOptions): HarnessStreamClient => {
    if (shared === undefined) shared = createHarnessStream(options ?? defaults ?? {});

    return shared;
};

export const resetHarnessStream = (): void => {
    if (shared !== undefined) shared.close('page unload');
    shared = undefined;
};
