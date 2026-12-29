// Focused WP-01 parity tests. Expectations are read from the Rust contract sources, never from the
// stale TypeScript Swagger document.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
    emitDisplayOps,
    emitOperations,
    emitPathTemplates,
    emitRoutes,
    normalizeGeneratedSource,
    replaceMarkedBlock,
} from './contract-emit.ts';
import { parseRustContract } from './rust-contract.ts';
import { compareRustDtos, compareWsFrames, type Manifest } from './typescript-parity.ts';
import {
    displayChars,
    pageOf,
    turnDisplayWithRevision,
    turnSummaryToDomain,
} from '../src/shared/wire-adapters.ts';
import {
    HARNESS_WS_CLOSE_CODES,
    HARNESS_WS_SCOPE_BASELINES,
    HARNESS_WS_SCOPE_FILTERS,
    HARNESS_WS_SCOPE_IDS_REQUIRED,
} from '../src/shared/harness-stream.ts';
import {
    HARNESS_OPERATIONS,
    HARNESS_PATH_TEMPLATES,
    HARNESS_ROUTES,
    HARNESS_SERVICE_LIMITS,
    HARNESS_WS_STREAM_PATH,
    HARNESS_WS_SUBPROTOCOL,
} from '../src/shared/harness-api.ts';
import type { RunOptions, SubmitTaskRequest } from '../src/shared/harness-api.ts';
import type { HarnessStreamTool } from '../src/types/index.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(SCRIPT_DIR, '..');
const REPO_ROOT = resolve(PACKAGE_ROOT, '../../..');
const RUST_SRC = resolve(REPO_ROOT, 'packages/typecrate/harness/src');
const restSource = readFileSync(resolve(RUST_SRC, 'contract.rs'), 'utf8');
const streamSource = readFileSync(resolve(RUST_SRC, 'stream/protocol.rs'), 'utf8');
const rust = parseRustContract(restSource);

// The committed fixture embeds the captured final-Rust manifest and its Rust sources, so full-graph
// checks are offline; `_fixture` records the generating command, source paths, and Rust version.
const fullGraphFixturePath = resolve(SCRIPT_DIR, 'fixtures/full-graph-manifest.json');
const negativeMappingFixturePath = resolve(SCRIPT_DIR, 'fixtures/operation-mapping-mismatch.json');
const fullGraphManifest = JSON.parse(readFileSync(fullGraphFixturePath, 'utf8')) as Manifest;
const negativeMappingManifest = JSON.parse(readFileSync(negativeMappingFixturePath, 'utf8')) as Manifest;
const fullGraphRust = parseRustContract(fullGraphManifest.contract_sources.rest as string);

// Rust mounts these four routes for its native knowledge engine, but they are deliberately absent
// from the public Loadscript contract. The same route objects are used by emitter and checker tests.
const nativeKnowledgeRoutes: Manifest['routes'] = [
    {
        id: 'knowledgeCall',
        template: '/v1/harness/knowledge/call',
        operations: [
            {
                method: 'POST',
                operation: 'PostKnowledgeCall',
                request: 'KnowledgeCallRequest',
                response: 'KnowledgeCallResponse',
            },
        ],
    },
    {
        id: 'knowledgeSnapshot',
        template: '/v1/harness/knowledge/snapshot',
        operations: [
            { method: 'GET', operation: 'GetKnowledgeSnapshot', request: null, response: 'KnowledgeSnapshotResponse' },
        ],
    },
    {
        id: 'knowledgeFlush',
        template: '/v1/harness/knowledge/flush',
        operations: [
            {
                method: 'POST',
                operation: 'PostKnowledgeFlush',
                request: 'KnowledgeLifecycleRequest',
                response: 'KnowledgeFlushResponse',
            },
        ],
    },
    {
        id: 'knowledgeDispose',
        template: '/v1/harness/knowledge/dispose',
        operations: [
            {
                method: 'POST',
                operation: 'PostKnowledgeDispose',
                request: 'KnowledgeLifecycleRequest',
                response: 'KnowledgeDisposeResponse',
            },
        ],
    },
];

// Run the canonical checker against either captured fixture with all child temp files in root Temp.
const runManifestCheck = (fixturePath: string) => {
    const tempRoot = resolve(PACKAGE_ROOT, '../../../Temp/A69');
    mkdirSync(tempRoot, { recursive: true });
    return spawnSync(
        'yarn',
        [
            'vite-node',
            'scripts/generate-harness-contract.ts',
            '--manifest',
            fixturePath,
            '--check',
        ],
        {
            cwd: PACKAGE_ROOT,
            encoding: 'utf8',
            env: { ...process.env, TEMP: tempRoot, TMP: tempRoot, TMPDIR: tempRoot },
        },
    );
};

// Materialize a captured manifest with the native routes inserted at the real models/sessions
// boundary, then run the same direct contract command against that scratch fixture.
const runNativeKnowledgeManifestCheck = () => {
    // The added native-route fixture uses the generic repo-root Temp directory; no session-specific
    // scratch path is part of the contract under test.
    const tempRoot = resolve(PACKAGE_ROOT, '../../../Temp');
    mkdirSync(tempRoot, { recursive: true });
    const fixturePath = resolve(tempRoot, 'native-knowledge-manifest.json');
    const modelsIndex = fullGraphManifest.routes.findIndex((route) => route.id === 'models');
    const nativeManifest: Manifest = {
        ...fullGraphManifest,
        routes: [
            ...fullGraphManifest.routes.slice(0, modelsIndex + 1),
            ...nativeKnowledgeRoutes,
            ...fullGraphManifest.routes.slice(modelsIndex + 1),
        ],
    };
    writeFileSync(fixturePath, JSON.stringify(nativeManifest));
    return runManifestCheck(fixturePath);
};

const manifest = {
    contract_sources: { rest: restSource, stream: streamSource, persistence: '' },
    display: {
        op_kinds: rust.enums.get('DisplayOpKind')?.variants.map((variant) => variant.wireName) ?? [],
    },
    websocket: {
        frames: {
            scopes: [
                { scope: 'global', required_ids: [], forbidden_ids: ['session_id', 'thread_id', 'turn_id'] },
                {
                    scope: 'session',
                    required_ids: ['session_id'],
                    forbidden_ids: ['thread_id', 'turn_id'],
                },
                {
                    scope: 'thread',
                    required_ids: ['session_id', 'thread_id'],
                    forbidden_ids: ['turn_id'],
                },
                {
                    scope: 'turn',
                    required_ids: ['session_id', 'turn_id'],
                    forbidden_ids: ['thread_id'],
                },
            ],
            client_frames: [
                { type: 'hello', required: [], optional: ['protocol', 'epoch', 'cursor'] },
                {
                    type: 'subscribe',
                    required: ['subscription_id', 'scope'],
                    optional: ['session_id', 'thread_id', 'turn_id', 'filters', 'pace', 'cursor'],
                },
                { type: 'unsubscribe', required: ['subscription_id'], optional: [] },
                { type: 'ack', required: ['subscription_id', 'sequence'], optional: [] },
                { type: 'ping', required: [], optional: ['at'] },
                { type: 'bye', required: [], optional: ['reason'] },
            ],
            server_frames: [
                {
                    type: 'welcome',
                    required: ['type', 'protocol', 'epoch', 'at', 'limits'],
                    optional: [],
                },
                {
                    type: 'subscription_state',
                    required: [
                        'type',
                        'subscription_id',
                        'scope',
                        'epoch',
                        'sequence',
                        'cursor',
                        'revisions',
                        'publishes',
                    ],
                    optional: ['filters_applied', 'replayed_frames'],
                },
                {
                    type: 'update',
                    required: ['type', 'subscription_id', 'sequence', 'cursor', 'kind', 'at'],
                    optional: [],
                },
                {
                    type: 'resync_required',
                    required: ['type', 'subscription_id', 'reason', 'epoch', 'cursor', 'resources'],
                    optional: ['lost_frames'],
                },
                {
                    type: 'error',
                    required: ['type', 'code', 'message', 'retryable'],
                    optional: ['subscription_id', 'close_code'],
                },
                { type: 'heartbeat', required: ['type', 'at'], optional: [] },
                { type: 'pong', required: ['type', 'at'], optional: [] },
            ],
            update_envelope: {
                required: ['type', 'subscription_id', 'sequence', 'cursor', 'kind', 'at'],
                optional: [],
            },
            update_payloads: [
                { kind: 'session.updated', required: ['session'], optional: [] },
                { kind: 'turn.upsert', required: ['turn'], optional: [] },
                { kind: 'turn.removed', required: ['turn_id'], optional: [] },
                { kind: 'display.ops', required: ['turn_id', 'ops'], optional: [] },
                { kind: 'usage.updated', required: ['usage_patch'], optional: ['turn_id'] },
                { kind: 'action.opened', required: ['action'], optional: [] },
                { kind: 'action.closed', required: ['action_closed'], optional: [] },
                { kind: 'thread.upsert', required: ['thread'], optional: [] },
                { kind: 'thread.removed', required: ['thread_id'], optional: [] },
                { kind: 'transcript.updated', required: ['transcript'], optional: [] },
                { kind: 'records.updated', required: ['records'], optional: [] },
                { kind: 'tool.registry_updated', required: ['ids'], optional: [] },
                { kind: 'agent.registry_updated', required: ['ids'], optional: [] },
                { kind: 'run.event', required: ['turn_id', 'events'], optional: [] },
                { kind: 'catalogue.updated', required: ['catalogue', 'ids'], optional: [] },
                { kind: 'config.updated', required: [], optional: [] },
            ],
        },
    },
} as unknown as Manifest;

describe('Rust contract reader', () => {
    it('reads the turn preview and request-body limits from Rust serde fields', () => {
        const summary = rust.structs.get('TurnSummary');
        const limits = rust.structs.get('ServiceLimits');

        expect(summary?.fields.map((field) => [field.wireName, field.optional])).toEqual(
            expect.arrayContaining([
                ['promptPreview', false],
                ['promptChars', false],
            ]),
        );
        expect(limits?.fields.map((field) => field.wireName)).toEqual(
            expect.arrayContaining(['body_bytes', 'submit_body_bytes']),
        );
    });

    it('reads regenerate/sample DTOs and their exact terminal tags', () => {
        expect(rust.structs.get('RegenerateThreadMessageRequest')?.fields.map((field) => field.wireName)).toEqual([
            'message_id',
            'model',
        ]);
        expect(rust.structs.get('SampleThreadRequest')?.fields.map((field) => field.wireName)).toEqual([
            'thread_id',
            'model',
            'messages',
        ]);
        expect(rust.enums.get('RegenerateStreamFrame')?.variants.map((variant) => variant.wireName)).toEqual([
            'delta',
            'reset',
            'done',
            'error',
        ]);
        expect(rust.enums.get('SampleStreamFrame')?.variants.map((variant) => variant.wireName)).toEqual([
            'delta',
            'reset',
            'done',
            'error',
        ]);
    });

    it('reads progress and the executable display summary payload', () => {
        const progress = rust.enums.get('HarnessEvent')?.variants.find((variant) => variant.wireName === 'progress');
        const op = rust.structs.get('TurnDisplayOp');

        expect(progress?.fields.map((field) => field.wireName)).toEqual([
            'agent',
            'phase',
            'toolCallSlots',
            'argumentChars',
            'thread',
        ]);
        expect(op?.fields.find((field) => field.wireName === 'summary')?.optional).toBe(true);
        expect(op?.fields.some((field) => field.wireName === 'turn')).toBe(false);
        expect(rust.enums.get('DisplayOpKind')?.variants).toHaveLength(18);
    });
});

describe('TypeScript parity against Rust DTOs', () => {
    it('accepts the focused regenerate/sample/session-plugin/display DTO graph', () => {
        const errors = compareRustDtos(manifest, PACKAGE_ROOT, [], [
            'ServiceLimits',
            'TurnSummary',
            'TurnDisplay',
            'ContextBlock',
            'TurnDisplayOp',
            'DisplayOpKind',
            'RegenerateThreadMessageRequest',
            'RegenerateStreamFrame',
            'SampleThreadRequest',
            'SampleThreadResponse',
            'SampleStreamFrame',
            'HarnessEvent',
            'HarnessEventType',
        ]);
        expect(errors).toEqual([]);
    });

    it('pins the native RunOptions DTO and optional submit run_options wire shape', () => {
        const fields = (name: string) =>
            rust.structs.get(name)?.fields.map((field) => [
                field.wireName,
                field.rustType,
                field.optional,
                field.nullable,
            ]);

        expect({
            submit: fields('SubmitTaskRequest'),
            options: fields('RunOptions'),
        }).toEqual({
            submit: [
                ['input', 'String', false, false],
                ['attachments', 'Vec<HarnessAttachment>', true, false],
                ['references', 'Vec<AgentResultReference>', true, false],
                ['thread_id', 'Option<String>', true, false],
                ['run_options', 'Option<RunOptions>', true, false],
            ],
            options: [
                ['run', 'Option<String>', true, false],
                ['lease', 'Option<String>', true, false],
                ['story', 'Option<String>', true, false],
                ['phase', 'Option<String>', true, false],
                ['brief', 'Option<String>', true, false],
                ['role', 'Option<String>', true, false],
                ['parent_lease', 'Option<String>', true, false],
                ['remote_tools', 'Vec<ToolDecl>', true, false],
                ['allowed_tools', 'Option<Vec<String>>', true, false],
                ['allow_native_controls', 'bool', true, false],
                ['suppress_tool_request', 'bool', true, false],
                ['knowledge_owner', 'Option<String>', true, false],
            ],
        });
        expect(compareRustDtos(manifest, PACKAGE_ROOT, [], ['SubmitTaskRequest', 'RunOptions'])).toEqual([]);
        expectTypeOf<RunOptions>().toEqualTypeOf<{
            run?: string;
            lease?: string;
            story?: string;
            phase?: string;
            brief?: string;
            role?: string;
            parent_lease?: string;
            remote_tools?: HarnessStreamTool[];
            allowed_tools?: string[];
            allow_native_controls?: boolean;
            suppress_tool_request?: boolean;
            knowledge_owner?: string;
        }>();
        expectTypeOf<SubmitTaskRequest['run_options']>().toEqualTypeOf<RunOptions | undefined>();
    });

    it('captures the final-Rust graph identity, terminal route, and optional event fields', () => {
        const operations = fullGraphManifest.routes.flatMap((route) => route.operations);
        const event = fullGraphRust.enums.get('HarnessEvent');
        const pending = (variant: string) =>
            event?.variants.find((candidate) => candidate.name === variant)?.fields.find((field) => field.wireName === 'pending')?.optional;

        expect({
            captured: fullGraphManifest._fixture.capturedFromFinalRustManifest,
            service: fullGraphManifest.service,
            version: fullGraphManifest.version,
            manifestPath: fullGraphManifest._fixture.manifestPath,
            rustPackage: fullGraphManifest._fixture.rustPackage,
            routes: fullGraphManifest.routes.length,
            operations: operations.length,
            route57: fullGraphManifest.routes[56].id,
            operation79: operations[78].operation,
            qualityReduced: fullGraphRust.structs.get('ToolMediaDescriptor')?.fields.find((field) => field.wireName === 'qualityReduced')?.optional,
            toolResultPending: pending('ToolResult'),
            donePending: pending('Done'),
        }).toEqual({
            captured: true,
            service: 'noobscript-harness',
            version: '1.0.2',
            manifestPath: 'Temp/A55/final-rust-manifest.json',
            rustPackage: 'packages/typecrate/harness',
            routes: 57,
            operations: 79,
            route57: 'stream',
            operation79: 'StreamRoute',
            qualityReduced: true,
            toolResultPending: true,
            donePending: true,
        });
    });

    it('accepts every public DTO, including newtype and untagged unions, from the committed fixture', () => {
        // Native callback/run types and the four knowledge routes are not public Loadscript DTOs.
        // The knowledge routes are excluded from this fixture by the canonical public-route filter.
        const internalTypes = new Set([
            'ToolDecl',
            'ToolCall',
            'TurnOutcome',
            'ProviderConfig',
            'AgentRole',
            'RunCorrelation',
            'RemoteRunContext',
            'KnowledgeCallContext',
            'KnowledgeCallRequest',
            'KnowledgeLifecycleRequest',
            'KnowledgeControlStatus',
            'KnowledgeCallResponse',
            'KnowledgeSnapshotResponse',
            'KnowledgeFlushResponse',
            'KnowledgeDisposeResponse',
        ]);
        const dtoNames = [
            ...fullGraphRust.structs.keys(),
            ...fullGraphRust.enums.keys(),
        ].filter((name) => !internalTypes.has(name));
        const toolCallResult = fullGraphRust.enums.get('ToolCallResult');

        expect(dtoNames).toHaveLength(221);
        expect({
            untagged: toolCallResult?.untagged,
            payloads: toolCallResult?.variants.map((variant) => variant.payload),
        }).toEqual({
            untagged: true,
            payloads: ['ToolCallFailure', 'ToolCallSuccess'],
        });
        expect(compareRustDtos(fullGraphManifest, PACKAGE_ROOT, [], dtoNames)).toEqual([]);
    });

    it('accepts the complete self-contained harness.v1 frame fixture', () => {
        expect(compareWsFrames(fullGraphManifest, PACKAGE_ROOT)).toEqual([]);
    });

    it('accepts the captured final-Rust fixture through the canonical --check', () => {
        const result = runManifestCheck(fullGraphFixturePath);

        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
    }, 30000);

    it('excludes the four native knowledge routes from the canonical public check', () => {
        const result = runNativeKnowledgeManifestCheck();

        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
    }, 30000);

    it('rejects a negative fixture when only the operation mapping flips', () => {
        expect({
            positive: fullGraphManifest.routes[42].operations[0],
            negative: negativeMappingManifest.routes[42].operations[0],
        }).toEqual({
            positive: {
                method: 'POST',
                operation: 'PostThreadResume',
                request: null,
                response: 'TaskReceipt',
            },
            negative: {
                method: 'POST',
                operation: 'PostThreadResume',
                request: null,
                response: 'ThreadResponse',
            },
        });

        const result = runManifestCheck(negativeMappingFixturePath);
        expect(result.status).toBe(1);
        expect(`${result.stdout}${result.stderr}`).toContain('HARNESS_OPERATIONS');
    }, 30000);

    it('accepts the Rust harness.v1 upgrade and update frame schemas', () => {
        expect(compareWsFrames(manifest, PACKAGE_ROOT)).toEqual([]);
    });
});

describe('deterministic manifest emitters', () => {
    const fixture = {
        api_root: '/v1/harness',
        routes: [
            {
                id: 'sessionsBySessionIdSample',
                template: '/v1/harness/sessions/{session_id}/sample',
                operations: [{ method: 'POST', operation: 'PostSessionSample' }],
            },
            {
                id: 'sessionsBySessionIdSampleStream',
                template: '/v1/harness/sessions/{session_id}/sample/stream',
                operations: [{ method: 'POST', operation: 'PostSessionSampleStream' }],
            },
            ...nativeKnowledgeRoutes,
        ],
        display: { op_kinds: ['turn', 'pending:set'] },
    } as unknown as Manifest;

    it('emits route templates and ordered path builders', () => {
        expect(emitPathTemplates(fixture)).toBe(
            'export const HARNESS_PATH_TEMPLATES = ' +
                JSON.stringify(
                    {
                        sessionsBySessionIdSample: '/v1/harness/sessions/{session_id}/sample',
                        sessionsBySessionIdSampleStream: '/v1/harness/sessions/{session_id}/sample/stream',
                    },
                    null,
                    4,
                ) +
                ' as const;\n',
        );
        expect(emitRoutes(fixture)).toBe(
            'export const HARNESS_ROUTES = {\n' +
                '    "sessionsBySessionIdSample": (sessionId: string) => `${HARNESS_API_ROOT}/sessions/${sessionId}/sample`,\n' +
                '    "sessionsBySessionIdSampleStream": (sessionId: string) => `${HARNESS_API_ROOT}/sessions/${sessionId}/sample/stream`,\n' +
                '} as const;\n',
        );
    });

    it('merges Rust operation ids with DTO annotations', () => {
        expect(
            emitOperations(fixture, [
                { operation: 'PostSessionSample', request: 'SampleThreadRequest', response: 'SampleThreadResponse' },
            ]),
        ).toBe(
            'export const HARNESS_OPERATIONS = ' +
                JSON.stringify(
                    [
                        {
                            route: 'sessionsBySessionIdSample',
                            method: 'POST',
                            operation: 'PostSessionSample',
                            request: 'SampleThreadRequest',
                            response: 'SampleThreadResponse',
                        },
                        {
                            route: 'sessionsBySessionIdSampleStream',
                            method: 'POST',
                            operation: 'PostSessionSampleStream',
                        },
                    ],
                    null,
                    4,
                ) +
                ' as const satisfies readonly HarnessOperationContract[];\n',
        );
    });

    it('emits the closed display-op vocabulary exactly', () => {
        expect(emitDisplayOps(fixture)).toBe(
            "export type DisplayOpKind =\n    | 'turn'\n    | 'pending:set';\n\n" +
                'export const HARNESS_DISPLAY_OP_KINDS = ' +
                JSON.stringify(['turn', 'pending:set'], null, 4) +
                ' as const satisfies readonly DisplayOpKind[];\n',
        );
    });

    it('replaces only the marked generated block', () => {
        const source = 'before\n/* RUST-CONTRACT:X:START */\nold\n/* RUST-CONTRACT:X:END */\nafter\n';
        expect(replaceMarkedBlock(source, 'X', 'new\n')).toBe(
            'before\n/* RUST-CONTRACT:X:START */\nnew\n/* RUST-CONTRACT:X:END */\nafter\n',
        );
    });

    it('normalizes trailing horizontal whitespace in generated descriptions and types', () => {
        const source = [
            'prefix  ',
            '/* RUST-CONTRACT:X:START */',
            '/** Description with trailing spaces   ',
            '    ',
            ' */',
            'export type Example = \t',
            '    | "value"\t',
            '/* RUST-CONTRACT:X:END */',
            'export interface Example {',
            '    /** Type description */   ',
            '    value: string;\t',
            '}',
            '    ',
            'suffix\t',
        ].join('\n');
        const content = [
            '/** Generated description   ',
            '    ',
            ' */',
            'export type Generated = \t',
            '',
        ].join('\n');
        const expected = [
            'prefix',
            '/* RUST-CONTRACT:X:START */',
            '/** Generated description',
            '',
            ' */',
            'export type Generated =',
            '/* RUST-CONTRACT:X:END */',
            'export interface Example {',
            '    /** Type description */',
            '    value: string;',
            '}',
            '',
            'suffix',
        ].join('\n');

        const generated = replaceMarkedBlock(source, 'X', content);
        expect(generated).toBe(expected);
        expect(replaceMarkedBlock(generated, 'X', content)).toBe(expected);
        expect(normalizeGeneratedSource('export type Example = \t\r\n    \r\n')).toBe(
            'export type Example =\r\n\r\n',
        );
    });
});

describe('wire adapters and upgrade vocabulary', () => {
    it('adapts page metadata without dropping revision or observation time', () => {
        expect(
            pageOf({ items: ['row'], limit: 1, next_cursor: 'next', observed_at: 123, revision: 9 }),
        ).toEqual({ items: ['row'], nextCursor: 'next', observedAt: 123, revision: 9, limit: 1 });
    });

    it('adapts prompt preview rows and stamps display revisions', () => {
        const row = {
            id: 'turn-1',
            index: 0,
            promptPreview: 'preview',
            promptChars: 7,
            status: 'done',
            state: 'done',
            updatedAt: 10,
            sectionCount: 1,
            stepCount: 0,
            activeAgents: [],
            blocks: [],
            steers: [{ at: 2, promptPreview: 'steer', promptChars: 5 }],
        } as const;
        const domain = turnSummaryToDomain(row);
        expect(domain.prompt).toBe('preview');
        expect(domain.steers?.[0]?.prompt).toBe('steer');
        expect(displayChars('a😀')).toBe(3);
        expect(turnDisplayWithRevision({ turnId: 'turn-1', sections: [] }, 12)).toEqual({
            turnId: 'turn-1',
            sections: [],
            revision: 12,
        });
    });

    it('pins regenerate, sample, session-plugin and display-read operations', () => {
        expect(Object.keys(HARNESS_PATH_TEMPLATES)).toHaveLength(57);
        expect(HARNESS_OPERATIONS).toHaveLength(79);
        expect(HARNESS_PATH_TEMPLATES.stream).toBe('/v1/harness/stream');
        expect(HARNESS_OPERATIONS[78]).toEqual({
            route: 'stream',
            method: 'GET',
            operation: 'StreamRoute',
            transport: 'websocket',
        });
        const selected = HARNESS_OPERATIONS.filter((operation) =>
            [
                'PostThreadRegenerate',
                'PostSessionSample',
                'PostSessionSampleStream',
                'GetSessionPlugins',
                'GetSessionPlugin',
                'PatchSessionPlugin',
                'GetSessionTurnDisplay',
                'GetSessionTurnStep',
                'GetSessionTurnBlock',
            ].includes(operation.operation),
        ).map(({ route, method, operation }) => ({ route, method, operation }));

        expect(selected).toEqual([
            { route: 'sessionsBySessionIdPlugins', method: 'GET', operation: 'GetSessionPlugins' },
            { route: 'sessionsBySessionIdPluginsByPluginId', method: 'GET', operation: 'GetSessionPlugin' },
            {
                route: 'sessionsBySessionIdPluginsByPluginId',
                method: 'PATCH',
                operation: 'PatchSessionPlugin',
            },
            {
                route: 'sessionsBySessionIdThreadsByThreadIdRegenerate',
                method: 'POST',
                operation: 'PostThreadRegenerate',
            },
            { route: 'sessionsBySessionIdSample', method: 'POST', operation: 'PostSessionSample' },
            {
                route: 'sessionsBySessionIdSampleStream',
                method: 'POST',
                operation: 'PostSessionSampleStream',
            },
            {
                route: 'sessionsBySessionIdTurnsByTurnIdDisplay',
                method: 'GET',
                operation: 'GetSessionTurnDisplay',
            },
            {
                route: 'sessionsBySessionIdTurnsByTurnIdStepsByStepId',
                method: 'GET',
                operation: 'GetSessionTurnStep',
            },
            {
                route: 'sessionsBySessionIdTurnsByTurnIdBlocksByBlockId',
                method: 'GET',
                operation: 'GetSessionTurnBlock',
            },
        ]);
        expect(HARNESS_ROUTES.sessionsBySessionIdThreadsByThreadIdRegenerate('s1', 't1')).toBe(
            '/v1/harness/sessions/s1/threads/t1/regenerate',
        );
        expect(HARNESS_ROUTES.sessionsBySessionIdSampleStream('s1')).toBe(
            '/v1/harness/sessions/s1/sample/stream',
        );
        expect(HARNESS_SERVICE_LIMITS.body_bytes).toBe(9007199254740991);
        expect(HARNESS_SERVICE_LIMITS.submit_body_bytes).toBe(9007199254740991);
    });

    it('pins the corrected instruction, resume, and bare block-receipt metadata', () => {
        expect(HARNESS_OPERATIONS.find((operation) => operation.operation === 'PatchSessionAgentInstruction')).toEqual({
            route: 'sessionsBySessionIdAgentsByAgentIdInstruction',
            method: 'PATCH',
            operation: 'PatchSessionAgentInstruction',
            request: 'UpdateSessionAgentInstructionRequest',
            response: 'SessionInstructionTextResponse',
        });
        expect(HARNESS_OPERATIONS.find((operation) => operation.operation === 'PostThreadResume')).toEqual({
            route: 'sessionsBySessionIdThreadsByThreadIdResume',
            method: 'POST',
            operation: 'PostThreadResume',
            response: 'TaskReceipt',
        });
        // Rust `patch_block` serializes TurnBlockWriteReceipt directly, without the response envelope.
        expect(HARNESS_OPERATIONS.find((operation) => operation.operation === 'PatchSessionTurnBlock')).toEqual({
            route: 'sessionsBySessionIdTurnsByTurnIdBlocksByBlockId',
            method: 'PATCH',
            operation: 'PatchSessionTurnBlock',
            request: 'PatchTurnBlockRequest',
            response: 'TurnBlockWriteReceipt',
        });
    });

    it('pins the WebSocket upgrade and scope vocabulary to Rust', () => {
        expect(HARNESS_WS_STREAM_PATH).toBe('/v1/harness/stream');
        expect(HARNESS_WS_SUBPROTOCOL).toBe('harness.v1');
        expect(HARNESS_WS_CLOSE_CODES.HEARTBEAT_TIMEOUT).toBe(4408);
        expect(HARNESS_WS_SCOPE_IDS_REQUIRED).toEqual({
            global: [],
            session: ['session_id'],
            thread: ['session_id', 'thread_id'],
            turn: ['session_id', 'turn_id'],
        });
        expect(HARNESS_WS_SCOPE_FILTERS).toEqual({
            global: [],
            session: ['status', 'thread_id', 'events'],
            thread: [],
            turn: ['sections', 'context'],
        });
        expect(HARNESS_WS_SCOPE_BASELINES.turn).toEqual(['turn', 'turn_display', 'turn_events']);
        expect(streamSource).toContain('pub fn stream_frame_schema');
    });
});
