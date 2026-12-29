// Deterministic TypeScript emitters for the Rust-owned manifest blocks.

import type { Manifest, ManifestRoute } from './typescript-parity.ts';

const literal = (value: unknown): string => JSON.stringify(value, null, 4);

// Typecrate's native knowledge control plane is mounted by Rust but intentionally is not part of
// the public Loadscript route/operation contract. Keep this boundary in the emitter so generation
// and every direct emitter call use the same public route set.
export const NATIVE_KNOWLEDGE_ROUTE_IDS: ReadonlySet<string> = new Set([
    'knowledgeCall',
    'knowledgeSnapshot',
    'knowledgeFlush',
    'knowledgeDispose',
]);

/** Return only the public routes; native knowledge remains a separate Rust-owned surface. */
export const publicManifestRoutes = (manifest: Manifest): ManifestRoute[] =>
    manifest.routes.filter((route) => !NATIVE_KNOWLEDGE_ROUTE_IDS.has(route.id));

// Trim only trailing spaces/tabs, preserving indentation, content, and every original line terminator.
// The lookahead covers LF, CRLF, CR, and a final line without a terminator, so normalization is idempotent.
export const normalizeGeneratedSource = (source: string): string =>
    source.replace(/[ \t]+(?=\r\n|\n|\r|$)/g, '');

const camel = (value: string): string => value.replace(/_([a-zA-Z0-9])/g, (_, character: string) => character.toUpperCase());

const parameters = (template: string): string[] =>
    [...template.matchAll(/\{([^}]+)\}/g)].map((match) => camel(match[1]));

const routeBuilder = (id: string, root: string, template: string): string => {
    const params = parameters(template);
    const args = params.map((name) => `${name}: string`).join(', ');
    if (template === root) return `    ${JSON.stringify(id)}: () => \`\${HARNESS_API_ROOT}\`,`;
    const suffix = template.slice(root.length).replace(/\{([^}]+)\}/g, (_, name: string) => `\${${camel(name)}}`);
    return `    ${JSON.stringify(id)}: (${args}) => \`\${HARNESS_API_ROOT}${suffix}\`,`;
};

/** Route id -> route id is already the manifest's key; emit the public template map. */
export const emitPathTemplates = (manifest: Manifest): string => {
    const templates = Object.fromEntries(
        publicManifestRoutes(manifest).map((route) => [route.id, route.template]),
    );
    return `export const HARNESS_PATH_TEMPLATES = ${literal(templates)} as const;\n`;
};

/** Emit one URL builder per public route, preserving path-parameter order. */
export const emitRoutes = (manifest: Manifest): string => {
    const root = manifest.api_root as string;
    const builders = publicManifestRoutes(manifest)
        .map((route) => routeBuilder(route.id, root, route.template))
        .join('\n');
    return `export const HARNESS_ROUTES = {\n${builders}\n} as const;\n`;
};

/** Merge Rust operation identity with the checked request/response schema annotations. */
export const emitOperations = (manifest: Manifest, existing: readonly any[]): string => {
    const annotations = new Map(existing.map((operation) => [operation.operation, operation]));
    const rows: any[] = [];
    for (const route of publicManifestRoutes(manifest)) {
        for (const operation of route.operations) {
            const previous = annotations.get(operation.operation) ?? {};
            // New Rust manifests carry explicit null mappings. Older self-contained fixtures may omit
            // the fields, in which case the existing annotations remain the compatibility fallback.
            const request = Object.prototype.hasOwnProperty.call(operation, 'request')
                ? operation.request ?? null
                : previous.request ?? null;
            const response = Object.prototype.hasOwnProperty.call(operation, 'response')
                ? operation.response ?? null
                : previous.response ?? null;
            rows.push({
                route: route.id,
                method: operation.method,
                operation: operation.operation,
                ...(request ? { request } : {}),
                ...(response ? { response } : {}),
                ...(previous.transport ? { transport: previous.transport } : {}),
            });
        }
    }
    return `export const HARNESS_OPERATIONS = ${literal(rows)} as const satisfies readonly HarnessOperationContract[];\n`;
};

export const emitHeaders = (manifest: Manifest): string => {
    const page = manifest.paging;
    return [
        `export const HARNESS_API_ROOT = ${JSON.stringify(manifest.api_root)};`,
        `export const HARNESS_WS_SUBPROTOCOL = ${JSON.stringify(manifest.websocket.subprotocol)};`,
        `export const HARNESS_WS_STREAM_PATH = ${JSON.stringify(manifest.websocket.path)};`,
        `export const HARNESS_EPOCH_HEADER = ${JSON.stringify(manifest.headers.epoch)};`,
        `export const HARNESS_REVISION_HEADER = ${JSON.stringify(manifest.headers.revision)};`,
        `export const HARNESS_PAGE_LIMIT = ${literal({ min: page.min, default: page.default, max: page.max })} as const;`,
        '',
    ].join('\n');
};

export const emitServiceLimits = (manifest: Manifest): string =>
    `export const HARNESS_SERVICE_LIMITS = ${literal(manifest.service_limits)} satisfies ServiceLimits;\n`;

export const emitServiceCapabilities = (manifest: Manifest): string =>
    `export const HARNESS_SERVICE_CAPABILITIES = ${literal(manifest.service_capabilities)} satisfies ServiceCapabilities;\n`;

export const emitWsBasic = (manifest: Manifest): string => {
    const ws = manifest.websocket;
    return [
        `export const HARNESS_WS_STREAM_LIMITS = ${literal(ws.limits)} satisfies WsStreamLimits;`,
        `export const HARNESS_WS_SCOPES = ${literal(ws.scopes)} as const satisfies readonly WsSubscriptionScope[];`,
        `export const HARNESS_STREAM_RESOURCE_KINDS = ${literal(ws.resource_kinds)} as const satisfies readonly StreamResourceKind[];`,
        `export const HARNESS_WS_CLIENT_MESSAGE_TYPES = ${literal(ws.client_message_types)} as const satisfies readonly WsClientMessage['type'][];`,
        `export const HARNESS_WS_SERVER_MESSAGE_TYPES = ${literal(ws.server_message_types)} as const satisfies readonly WsServerMessage['type'][];`,
        `export const HARNESS_WS_UPDATE_KINDS = ${literal(ws.update_kinds)} as const satisfies readonly WsUpdate['kind'][];`,
        `export const HARNESS_WS_PROTOCOL_CODES = ${literal(ws.protocol_codes)} as const satisfies readonly WsProtocolError['code'][];`,
        '',
    ].join('\n');
};

export const emitWsMetadata = (manifest: Manifest): string => {
    const ws = manifest.websocket;
    const frames = ws.frames;
    const closeCodes = Object.fromEntries(
        frames.close_codes.map((entry: any) => [entry.name.toUpperCase(), entry.code]),
    );
    const publishes = Object.fromEntries(
        frames.scopes.map((scope: any) => [scope.scope, scope.publishes]),
    );
    const requiredIds = Object.fromEntries(
        frames.scopes.map((scope: any) => [scope.scope, scope.required_ids]),
    );
    const forbiddenIds = Object.fromEntries(
        frames.scopes.map((scope: any) => [scope.scope, scope.forbidden_ids]),
    );
    const filters = Object.fromEntries(frames.scopes.map((scope: any) => [scope.scope, scope.filters]));
    const baselines = Object.fromEntries(frames.scopes.map((scope: any) => [scope.scope, scope.baselines]));
    const bounds = Object.fromEntries(
        ws.tunable_bounds.map((bound: any) => [bound.name, { min: bound.min, max: bound.max }]),
    );
    const cursor = frames.cursor;

    return [
        `export { HARNESS_WS_STREAM_PATH } from './harness-api';`,
        `export const HARNESS_WS_CLOSE_CODES = ${literal(closeCodes)} as const;`,
        `export const HARNESS_WS_SCOPE_PUBLISHES = ${literal(publishes)} as const satisfies Record<WsSubscriptionScope, readonly WsUpdateKind[]>;`,
        `export const HARNESS_WS_SCOPE_IDS_REQUIRED = ${literal(requiredIds)} as const satisfies Record<WsSubscriptionScope, readonly string[]>;`,
        `export const HARNESS_WS_SCOPE_IDS_FORBIDDEN = ${literal(forbiddenIds)} as const satisfies Record<WsSubscriptionScope, readonly string[]>;`,
        `export const HARNESS_WS_SCOPE_FILTERS = ${literal(filters)} as const satisfies Record<WsSubscriptionScope, readonly (keyof WsSubscriptionFilters)[]>;`,
        `export const HARNESS_WS_SCOPE_BASELINES = ${literal(baselines)} as const satisfies Record<WsSubscriptionScope, readonly StreamResourceKind[]>;`,
        `export const HARNESS_WS_TUNABLE_BOUNDS = ${literal(bounds)} as const;`,
        `export const HARNESS_WS_CURSOR = ${literal({
            encoding: 'base64url',
            padding: cursor.padding,
            separator: cursor.separator === 'last-colon' ? ':' : cursor.separator,
            split: 'last',
            sequence: 'unsigned-integer',
        })} as const;`,
        '',
    ].join('\n');
};

export const emitDisplayOps = (manifest: Manifest): string => {
    const kinds = manifest.display.op_kinds as string[];
    const union = kinds.map((kind) => `    | '${kind}'`).join('\n');
    return `export type DisplayOpKind =\n${union};\n\nexport const HARNESS_DISPLAY_OP_KINDS = ${literal(kinds)} as const satisfies readonly DisplayOpKind[];\n`;
};

/** Replace one marked generated block while preserving its sentinel comments. */
export const replaceMarkedBlock = (source: string, marker: string, content: string): string => {
    const start = `/* RUST-CONTRACT:${marker}:START */`;
    const end = `/* RUST-CONTRACT:${marker}:END */`;
    const startIndex = source.indexOf(start);
    const endIndex = source.indexOf(end);
    if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) {
        throw new Error(`Missing or reversed RUST-CONTRACT:${marker} markers`);
    }
    if (source.indexOf(start, startIndex + start.length) >= 0 || source.indexOf(end, endIndex + end.length) >= 0) {
        throw new Error(`Duplicate RUST-CONTRACT:${marker} markers`);
    }
    // generate-harness-contract.ts uses this replacement for every marked block. Normalize the complete
    // generated source so descriptions and type declarations outside the block get the same hygiene.
    return normalizeGeneratedSource(
        `${source.slice(0, startIndex)}${start}\n${content}${source.slice(endIndex)}`,
    );
};
