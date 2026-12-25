// Shared, isomorphic modules used by BOTH the server and the browser client.
//
// Only code that is safe to evaluate in either runtime belongs here: origin rules,
// attachment helpers, result labels, and the pure REST/page/display adapters in
// `wire-adapters.ts`. There is NO inbound Origin gate:
// the harness transport accepts every Origin with wildcard CORS, so no shared
// server predicate exists or is needed.
//
// Cross-references:
//   - ./origin.ts            — LOOPBACK_HOSTNAMES, isLoopbackHostname, isTrustedRuntimeOrigin,
//                              isPagesHostname/isPagesOrigin (outbound trust only)
//   - ./attachments.ts       — the one attachment validator, its size constants,
//                              and the marker helper shared by composer + server
//   - ./agent-results.ts     — block labels, result-block projection, reference
//                              parsing/validation, and delimited prompt composition
//   - ./harness-api.ts       — Rust-backed REST DTOs, 55 route templates, 77 operation ids and limits.
//                              Exported as the `HarnessApi` namespace: wire and domain names overlap.
//                              The explicit `@loadscript/harness/shared/harness-api` subpath remains available.
//   - ./harness-stream.ts    — Rust-backed `harness.v1` frames, scopes, limits and display ops.
//                              Exported as the `HarnessStream` namespace without flattening its types.
//   - ./turn-display.ts      — In-process display/domain projection; import by subpath as well.
//   - ./wire-adapters.ts     — Pure page/turn/display translation at the REST boundary.
//   - ../shared             — reachable as `@loadscript/harness/shared`
export * from './origin';
export * from './attachments';
export * from './agent-results';
// Pure REST/page/display adapters. The larger contract modules stay on their own subpaths because
// their wire and domain names intentionally overlap (`TurnSummary`, `ContextBlock`, ...).
export * from './wire-adapters';

// Keep the canonical contract modules behind explicit namespaces. Their wire/domain names
// intentionally collide with other shared exports, so neither module is flattened into this barrel.
export * as HarnessApi from './harness-api';
export * as HarnessStream from './harness-stream';
