// The reusable browser client of @loadscript/harness.
//
// Public as the package root and as `@loadscript/harness/frontend`.
//
// Import safety — this barrel is the ordinary import path for a client, so it
// must stay inert at module scope:
//   - NO stylesheet import. The stylesheet belongs to `./main.ts` (the app
//     shell), which is intentionally not exported here.
//   - No element is created by any exported module at import time. The `ui/*`
//     modules build DOM only when their `create*`/`apply*` functions are called.
//   - The module-scope computations are `API_ROOT` in `./api.ts` (the resolved API
//     root) and the chain it may later probe (./deployment.ts). Both read
//     `globalThis.location`/`globalThis.document` and the saved server URL in
//     `globalThis.localStorage` defensively through optional chaining or a `try`, so
//     evaluating them in Node does not touch the DOM. Neither issues
//     a request: the static-host probe runs only when `loadBootstrap` (or
//     `ensureApiRoot`) is called, and `API_ROOT` is a live binding that moves to
//     the gateway that answered.
//
// The wire types come from `../server/protocol` **type-only**, which is erased at
// build time; only `origin.ts` is a runtime dependency on the other tree, and it
// lives in `../shared` so this folder never imports server code at runtime.
//
// Cross-references:
//   - ./api.ts       — API root resolution, fetch client, preview REST clients
//   - ./sse.ts       — incremental regenerate/sample SSE parser and terminal consumer
//   - ./stream.ts    — public `harness.v1` WebSocket observation client
//   - ./deployment.ts — the local/LAN server chain a GitHub Pages host probes
//   - ./contract.ts  — wire validation/presentation helpers
//   - ./extensions/  — the plug-and-play panel seam: panel KINDS and shell panels a
//                      host registers, plus the runtime the app shell paints through
//   - ./ui/*.ts      — turn board, agent row, create form, markdown, panels, tools,
//                      dialog shell, attachment/file/image previews
//   - ./main.ts      — the app shell (NOT exported: it boots on import)
//   - ../../package.json — "exports[./frontend]"
export * from './api';
export * from './sse';
export * from './stream';
export * from './contract';
export * from './extensions';
export * from './ui/activity';
export * from './ui/agents';
export * from './ui/create-harness';
export * from './ui/dialog';
export * from './ui/file-links';
export * from './ui/file-preview';
export * from './ui/markdown';
export * from './ui/model-order';
export * from './ui/panels';
export * from './ui/preview';
export * from './ui/time';
export * from './ui/tokens';
export * from './ui/tools';
export * from './ui/turns';
// NOT exported: `./ui/usage-summary`, `./ui/threads`, `./ui/composer` and the other
// shell-only modules. The REST/SSE/WebSocket transport exports above are the public
// client surface; the dialog's remaining helpers are imported directly by `main.ts`.
