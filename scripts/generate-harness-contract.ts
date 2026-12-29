// Generate and check the canonical Loadscript contract from the Rust parity manifest.
//
// Default input is produced by Rust `parity-manifest`; `--manifest <file>` accepts a captured fixture
// for deterministic tests. The script itself runs only through Vite's runners:
//   yarn vite-node scripts/generate-harness-contract.ts
//   yarn vite-node scripts/generate-harness-contract.ts --check

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { arrayEach } from '@presource/core';
import * as api from '../src/shared/harness-api.ts';
import * as stream from '../src/shared/harness-stream.ts';
import {
    emitDisplayOps,
    emitHeaders,
    emitOperations,
    emitPathTemplates,
    emitRoutes,
    emitServiceCapabilities,
    emitServiceLimits,
    emitWsBasic,
    emitWsMetadata,
    publicManifestRoutes,
    replaceMarkedBlock,
} from './contract-emit.ts';
import { parseRustContract } from './rust-contract.ts';
import { compareRustDtos, compareWsFrames, type Manifest } from './typescript-parity.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(SCRIPT_DIR, '..');
const REPO_ROOT = resolve(PACKAGE_ROOT, '../../..');
const RUST_ROOT = join(REPO_ROOT, 'packages/typecrate/harness');
const TEMP_ROOT = join(REPO_ROOT, 'Temp/loadscript-wp01');
const API_FILE = join(PACKAGE_ROOT, 'src/shared/harness-api.ts');
const STREAM_FILE = join(PACKAGE_ROOT, 'src/shared/harness-stream.ts');

const args = process.argv.slice(2);
const check = args.includes('--check');
const manifestFlag = args.indexOf('--manifest');
const manifestPath = manifestFlag >= 0 ? resolve(args[manifestFlag + 1] ?? '') : undefined;

const loadManifest = (): Manifest => {
    if (manifestPath) return JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;

    mkdirSync(TEMP_ROOT, { recursive: true });
    const result = spawnSync(
        'cargo',
        ['run', '--quiet', '--bin', 'typecrate-harness-server', '--', 'parity-manifest', '--out', '-'],
        {
            cwd: RUST_ROOT,
            encoding: 'utf8',
            env: { ...process.env, TEMP: TEMP_ROOT, TMP: TEMP_ROOT, TMPDIR: TEMP_ROOT },
        },
    );
    if (result.error || result.status !== 0) {
        throw new Error(`Rust parity-manifest failed: ${result.error?.message ?? result.stderr}`);
    }
    return JSON.parse(result.stdout) as Manifest;
};

const difference = (errors: string[], label: string, expected: unknown, actual: unknown): void => {
    if (!isDeepStrictEqual(expected, actual)) {
        errors.push(`${label}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
    }
};

const expectedTemplates = (manifest: Manifest): Record<string, string> =>
    Object.fromEntries(publicManifestRoutes(manifest).map((route) => [route.id, route.template]));

const expectedOperations = (manifest: Manifest): any[] => {
    const operations: any[] = [];
    arrayEach(publicManifestRoutes(manifest), ({ value: route }) => {
        arrayEach(route.operations, ({ value: operation }) => {
            operations.push({
                route: route.id,
                method: operation.method,
                operation: operation.operation,
                request: operation.request ?? null,
                response: operation.response ?? null,
            });
        });
    });
    return operations;
};

const checkRest = (manifest: Manifest, errors: string[]): void => {
    difference(errors, 'HARNESS_API_ROOT', manifest.api_root, api.HARNESS_API_ROOT);
    difference(errors, 'HARNESS_WS_SUBPROTOCOL', manifest.websocket.subprotocol, api.HARNESS_WS_SUBPROTOCOL);
    difference(errors, 'HARNESS_WS_STREAM_PATH', manifest.websocket.path, api.HARNESS_WS_STREAM_PATH);
    difference(errors, 'HARNESS_EPOCH_HEADER', manifest.headers.epoch, api.HARNESS_EPOCH_HEADER);
    difference(errors, 'HARNESS_REVISION_HEADER', manifest.headers.revision, api.HARNESS_REVISION_HEADER);
    difference(
        errors,
        'HARNESS_PAGE_LIMIT',
        { min: manifest.paging.min, default: manifest.paging.default, max: manifest.paging.max },
        api.HARNESS_PAGE_LIMIT,
    );
    difference(errors, 'HARNESS_PATH_TEMPLATES', expectedTemplates(manifest), api.HARNESS_PATH_TEMPLATES);
    difference(errors, 'HARNESS_SERVICE_LIMITS', manifest.service_limits, api.HARNESS_SERVICE_LIMITS);
    difference(
        errors,
        'HARNESS_SERVICE_CAPABILITIES',
        manifest.service_capabilities,
        api.HARNESS_SERVICE_CAPABILITIES,
    );

    arrayEach(publicManifestRoutes(manifest), ({ value: route }) => {
        const builder = api.HARNESS_ROUTES[route.id as keyof typeof api.HARNESS_ROUTES] as (
            ...values: string[]
        ) => string;
        if (typeof builder !== 'function') {
            errors.push(`HARNESS_ROUTES.${route.id}: missing builder`);
            return;
        }
        const names = [...route.template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
        const values = names.map((_, index) => `value${index}`);
        let parameterIndex = 0;
        const expected = route.template.replace(/\{([^}]+)\}/g, () => values[parameterIndex++]);
        difference(errors, `HARNESS_ROUTES.${route.id}`, expected, builder(...values));
    });

    const actualOperations = api.HARNESS_OPERATIONS.map((operation) => ({
        route: operation.route,
        method: operation.method,
        operation: operation.operation,
        request: 'request' in operation ? operation.request ?? null : null,
        response: 'response' in operation ? operation.response ?? null : null,
    }));
    difference(errors, 'HARNESS_OPERATIONS', expectedOperations(manifest), actualOperations);

    try {
        const contract = parseRustContract(manifest.contract_sources.rest as string);
        for (const operation of api.HARNESS_OPERATIONS) {
            for (const schema of [
                'request' in operation ? operation.request : undefined,
                'response' in operation ? operation.response : undefined,
            ]) {
                if (!schema) continue;
                if (!contract.structs.has(schema) && !contract.enums.has(schema) && !contract.aliases.has(schema)) {
                    errors.push(`${operation.operation}: ${schema} is not a Rust DTO`);
                }
            }
        }
    } catch (error) {
        errors.push(`Rust DTO parse: ${(error as Error).message}`);
    }
};

const scopeTable = (manifest: Manifest, key: 'publishes' | 'required_ids' | 'forbidden_ids' | 'filters' | 'baselines') =>
    Object.fromEntries(
        manifest.websocket.frames.scopes.map((scope: any) => [scope.scope, scope[key]]),
    );

const checkStream = (manifest: Manifest, errors: string[]): void => {
    const ws = manifest.websocket;
    difference(errors, 'HARNESS_WS_STREAM_LIMITS', ws.limits, stream.HARNESS_WS_STREAM_LIMITS);
    difference(errors, 'HARNESS_WS_SCOPES', ws.scopes, stream.HARNESS_WS_SCOPES);
    difference(errors, 'HARNESS_STREAM_RESOURCE_KINDS', ws.resource_kinds, stream.HARNESS_STREAM_RESOURCE_KINDS);
    difference(errors, 'HARNESS_WS_CLIENT_MESSAGE_TYPES', ws.client_message_types, stream.HARNESS_WS_CLIENT_MESSAGE_TYPES);
    difference(errors, 'HARNESS_WS_SERVER_MESSAGE_TYPES', ws.server_message_types, stream.HARNESS_WS_SERVER_MESSAGE_TYPES);
    difference(errors, 'HARNESS_WS_UPDATE_KINDS', ws.update_kinds, stream.HARNESS_WS_UPDATE_KINDS);
    difference(errors, 'HARNESS_WS_PROTOCOL_CODES', ws.protocol_codes, stream.HARNESS_WS_PROTOCOL_CODES);
    difference(errors, 'HARNESS_DISPLAY_OP_KINDS', manifest.display.op_kinds, stream.HARNESS_DISPLAY_OP_KINDS);

    const closeCodes = Object.fromEntries(
        ws.frames.close_codes.map((entry: any) => [entry.name.toUpperCase(), entry.code]),
    );
    difference(errors, 'HARNESS_WS_CLOSE_CODES', closeCodes, stream.HARNESS_WS_CLOSE_CODES);
    difference(errors, 'HARNESS_WS_SCOPE_PUBLISHES', scopeTable(manifest, 'publishes'), stream.HARNESS_WS_SCOPE_PUBLISHES);
    difference(errors, 'HARNESS_WS_SCOPE_IDS_REQUIRED', scopeTable(manifest, 'required_ids'), stream.HARNESS_WS_SCOPE_IDS_REQUIRED);
    difference(errors, 'HARNESS_WS_SCOPE_IDS_FORBIDDEN', scopeTable(manifest, 'forbidden_ids'), stream.HARNESS_WS_SCOPE_IDS_FORBIDDEN);
    difference(errors, 'HARNESS_WS_SCOPE_FILTERS', scopeTable(manifest, 'filters'), stream.HARNESS_WS_SCOPE_FILTERS);
    difference(errors, 'HARNESS_WS_SCOPE_BASELINES', scopeTable(manifest, 'baselines'), stream.HARNESS_WS_SCOPE_BASELINES);

    const bounds = Object.fromEntries(
        ws.tunable_bounds.map((bound: any) => [bound.name, { min: bound.min, max: bound.max }]),
    );
    difference(errors, 'HARNESS_WS_TUNABLE_BOUNDS', bounds, stream.HARNESS_WS_TUNABLE_BOUNDS);
    difference(
        errors,
        'HARNESS_WS_CURSOR',
        {
            encoding: 'base64url',
            padding: ws.frames.cursor.padding,
            separator: ':',
            split: 'last',
            sequence: 'unsigned-integer',
        },
        stream.HARNESS_WS_CURSOR,
    );
};

const sourceFiles = (directory: string): string[] => {
    if (!existsSync(directory)) return [];
    const files: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...sourceFiles(path));
        else if (/\.tsx?$/.test(entry.name)) files.push(path);
    }
    return files;
};

const checkBoundaries = (errors: string[]): void => {
    const underloadRoot = join(REPO_ROOT, 'packages/underload/harness');
    for (const directory of [join(PACKAGE_ROOT, 'src'), join(PACKAGE_ROOT, 'scripts')]) {
        for (const file of sourceFiles(directory)) {
            const source = readFileSync(file, 'utf8');
            const specifiers = [
                ...source.matchAll(/^[ \t]*(?:import|export)\b[^\n]*?from\s*['"]([^'"]+)['"]/gm),
                ...source.matchAll(/^[ \t]*import\s*['"]([^'"]+)['"]/gm),
                ...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
            ].map((match) => match[1]);
            for (const specifier of specifiers) {
                const resolved = specifier.startsWith('.')
                    ? resolve(dirname(file), specifier)
                    : specifier;
                if (
                    specifier.includes('underload/harness') ||
                    resolved.startsWith(`${underloadRoot}/`) ||
                    resolved === underloadRoot
                ) {
                    errors.push(`${file}: forbidden Underload harness import ${specifier}`);
                }
            }
        }
    }

    const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
        for (const name of Object.keys(manifest[section] ?? {})) {
            if (name.includes('underload/harness')) errors.push(`package.json: forbidden dependency ${name}`);
        }
    }
    const visitExports = (value: unknown, path: string): void => {
        if (typeof value === 'string') {
            if (/\/(dist|build|lib)\//.test(value) || /\.(mjs|cjs|d\.ts)$/.test(value)) {
                errors.push(`package.json export ${path}: non-source entrypoint ${value}`);
            }
            if (value.startsWith('./') && !value.includes('*') && !existsSync(join(PACKAGE_ROOT, value))) {
                errors.push(`package.json export ${path}: missing ${value}`);
            }
        } else if (Array.isArray(value)) {
            value.forEach((entry, index) => visitExports(entry, `${path}[${index}]`));
        } else if (value && typeof value === 'object') {
            Object.entries(value).forEach(([key, entry]) => visitExports(entry, `${path}.${key}`));
        }
    };
    visitExports(manifest.exports, 'exports');
};

const writeGenerated = (manifest: Manifest): void => {
    let apiSource = readFileSync(API_FILE, 'utf8');
    apiSource = replaceMarkedBlock(apiSource, 'HEADERS', emitHeaders(manifest));
    apiSource = replaceMarkedBlock(apiSource, 'PATH-TEMPLATES', emitPathTemplates(manifest));
    apiSource = replaceMarkedBlock(apiSource, 'ROUTES', emitRoutes(manifest));
    apiSource = replaceMarkedBlock(
        apiSource,
        'OPERATIONS',
        emitOperations(manifest, api.HARNESS_OPERATIONS),
    );
    apiSource = replaceMarkedBlock(apiSource, 'SERVICE-LIMITS', emitServiceLimits(manifest));
    apiSource = replaceMarkedBlock(
        apiSource,
        'SERVICE-CAPABILITIES',
        emitServiceCapabilities(manifest),
    );
    writeFileSync(API_FILE, apiSource);

    let streamSource = readFileSync(STREAM_FILE, 'utf8');
    streamSource = replaceMarkedBlock(streamSource, 'WS-BASIC', emitWsBasic(manifest));
    streamSource = replaceMarkedBlock(streamSource, 'WS-METADATA', emitWsMetadata(manifest));
    streamSource = replaceMarkedBlock(streamSource, 'DISPLAY-OPS', emitDisplayOps(manifest));
    writeFileSync(STREAM_FILE, streamSource);
};

const main = (): void => {
    const manifest = loadManifest();
    if (!check) {
        writeGenerated(manifest);
        console.log('Generated Rust-backed Loadscript contract blocks.');
        return;
    }

    const errors: string[] = [];
    checkRest(manifest, errors);
    checkStream(manifest, errors);
    const operationSchemas = api.HARNESS_OPERATIONS.flatMap((operation): string[] => {
        const schemas: string[] = [];
        if ('request' in operation && operation.request) schemas.push(operation.request);
        if ('response' in operation && operation.response) schemas.push(operation.response);
        return schemas;
    });
    errors.push(...compareRustDtos(manifest, PACKAGE_ROOT, operationSchemas));
    errors.push(...compareWsFrames(manifest, PACKAGE_ROOT));
    checkBoundaries(errors);

    if (errors.length > 0) {
        console.error(errors.map((error) => `- ${error}`).join('\n'));
        process.exitCode = 1;
        return;
    }
    console.log('Rust/TypeScript harness contract parity: OK');
};

main();
