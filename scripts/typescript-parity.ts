// TypeScript compiler parity between Rust serde declarations and the canonical shared modules.

import ts from 'typescript';
import {
    parseRustContract,
    resolveRustAlias,
    type RustContract,
    type RustField,
    type RustStruct,
    type RustEnum,
} from './rust-contract.ts';

// The route array is the only manifest member that needs a concrete element type for `arrayEach`;
// the remaining generator inputs are intentionally dynamic JSON produced by Rust.
export type ManifestRoute = {
    id: string;
    template: string;
    operations: Array<{
        method: string;
        operation: string;
        request?: string | null;
        response?: string | null;
    }>;
};

export type Manifest = Record<string, any> & { routes: ManifestRoute[] };

const INTERNAL_RUST_TYPES = new Set([
    'ToolDecl',
    'ToolCall',
    'TurnOutcome',
    'ProviderConfig',
    'AgentRole',
]);

const DISPLAY_TYPES = new Set([
    'TurnSection',
    'DisplayNode',
    'DisplayStep',
    'DisplayTail',
    'TurnDisplayOp',
    'DisplayOpKind',
    'ContextBlock',
    'TurnBlockDetail',
    'TurnStepDetail',
]);

const identifier = (name: string): string | undefined => {
    const match = name.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
    return match?.[1];
};

/** Find every DTO reachable from the operation table and display/stream vocabulary. */
export const reachableRustTypes = (
    contract: RustContract,
    operationSchemas: Iterable<string>,
): Set<string> => {
    const reachable = new Set<string>();
    const pending: string[] = [];
    const add = (name: string | undefined): void => {
        if (!name || INTERNAL_RUST_TYPES.has(name) || reachable.has(name)) return;
        const resolved = resolveRustAlias(contract, name);
        if ((!contract.structs.has(resolved) && !contract.enums.has(resolved)) || reachable.has(resolved)) return;
        reachable.add(resolved);
        pending.push(resolved);
    };

    for (const name of operationSchemas) add(name);
    for (const name of contract.structs.keys()) {
        if (name.startsWith('Ws') || DISPLAY_TYPES.has(name)) add(name);
    }
    for (const name of contract.enums.keys()) {
        if (name.startsWith('Ws') || name === 'HarnessEventType' || name === 'DisplayOpKind') add(name);
    }
    for (const name of [
        'PageMeta',
        'ErrorBody',
        'ServiceLimits',
        'ServiceCapabilities',
        'HealthResponse',
        'ServiceInfo',
        'HarnessEvent',
        'HarnessMessage',
        'HarnessThread',
        'HarnessAttachment',
        'HarnessUsage',
        'HarnessPendingTool',
        'ToolMediaDescriptor',
        'ToolUiPanel',
        'ToolUiBlock',
        'AgentResultReference',
        'HarnessPrefixTurn',
        'AgentRank',
    ]) {
        add(name);
    }

    while (pending.length > 0) {
        const name = pending.pop()!;
        const item = contract.structs.get(name) ?? contract.enums.get(name);
        if (!item) continue;
        const fields = item.kind === 'struct' ? item.fields : item.variants.flatMap((variant) => variant.fields);
        for (const field of fields) {
            for (const match of field.rustType.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) add(match[0]);
        }
        if (item.kind === 'enum') {
            for (const variant of item.variants) {
                for (const match of variant.payload?.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
                    add(match[0]);
                }
            }
        }
    }

    return reachable;
};

const createProgram = (packageRoot: string): ts.Program => {
    const rootNames = [
        'src/shared/harness-api.ts',
        'src/shared/harness-stream.ts',
        'src/shared/turn-display.ts',
        'src/server/protocol.ts',
        'src/types/index.ts',
    ].map((path) => `${packageRoot}/${path}`);

    return ts.createProgram({
        rootNames,
        options: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ESNext,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            allowImportingTsExtensions: true,
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            esModuleInterop: true,
            lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
            types: ['node'],
        },
    });
};

const exportedType = (
    program: ts.Program,
    packageRoot: string,
    file: 'api' | 'stream',
    name: string,
): { type: ts.Type; declaration: ts.Declaration } | undefined => {
    const path = `${packageRoot}/src/shared/harness-${file}.ts`;
    const source = program.getSourceFile(path);
    if (!source) return undefined;
    const checker = program.getTypeChecker();
    const moduleSymbol = checker.getSymbolAtLocation(source);
    if (!moduleSymbol) return undefined;
    const exported = checker
        .getExportsOfModule(moduleSymbol)
        .find((symbol) => symbol.getName() === name);
    if (!exported) return undefined;
    const declaration = exported.valueDeclaration ?? exported.declarations?.[0];
    if (!declaration) return undefined;
    return { type: checker.getDeclaredTypeOfSymbol(exported), declaration };
};

const propertiesOf = (type: ts.Type): Map<string, ts.Symbol> => {
    const properties = new Map<string, ts.Symbol>();
    for (const symbol of type.getProperties()) properties.set(symbol.getName(), symbol);
    return properties;
};

const optional = (symbol: ts.Symbol): boolean =>
    (symbol.flags & ts.SymbolFlags.Optional) !== 0 ||
    symbol.declarations?.some((declaration) =>
        'questionToken' in declaration && declaration.questionToken !== undefined,
    ) === true;

const stringValues = (type: ts.Type): string[] => {
    if (type.isStringLiteral()) return [type.value];
    if (type.isUnion()) return type.types.flatMap((member) => stringValues(member));
    return [];
};

const tagValues = (
    checker: ts.TypeChecker,
    declaration: ts.Declaration,
    type: ts.Type,
    tag: string,
): string[] => {
    const symbol = type.getProperty(tag);
    if (!symbol) return [];
    return stringValues(checker.getTypeOfSymbolAtLocation(symbol, declaration));
};

const unionMembers = (type: ts.Type): ts.Type[] =>
    type.isUnion() ? type.types.flatMap((member) => unionMembers(member)) : [type];

const compareFields = (
    checker: ts.TypeChecker,
    declaration: ts.Declaration,
    type: ts.Type,
    fields: RustField[],
    label: string,
    errors: string[],
): void => {
    const properties = propertiesOf(type);
    for (const field of fields) {
        if (field.flatten) continue;
        const property = properties.get(field.wireName);
        if (!property) {
            errors.push(`${label}.${field.wireName}: missing TypeScript property (Rust ${field.name}: ${field.rustType})`);
            continue;
        }
        if (optional(property) !== field.optional) {
            errors.push(
                `${label}.${field.wireName}: optionality differs (Rust ${field.optional ? 'optional' : 'required'}, TypeScript ${optional(property) ? 'optional' : 'required'})`,
            );
        }
    }
};

const compareStruct = (
    program: ts.Program,
    packageRoot: string,
    contract: RustContract,
    item: RustStruct,
    errors: string[],
): void => {
    const file = item.name === 'TurnDisplayOp' || item.name.startsWith('Ws') ? 'stream' : 'api';
    const exported = exportedType(program, packageRoot, file, item.name);
    if (!exported) {
        errors.push(`${item.name}: missing exported TypeScript DTO in harness-${file}.ts`);
        return;
    }

    const checker = program.getTypeChecker();
    const fields = [...item.fields];
    const visited = new Set<string>();
    for (let index = 0; index < fields.length; index += 1) {
        const field = fields[index];
        if (!field.flatten) continue;
        const target = resolveRustAlias(contract, identifier(field.rustType) ?? field.rustType);
        const flattened = contract.structs.get(target);
        if (!flattened || visited.has(target)) continue;
        visited.add(target);
        fields.splice(index, 1, ...flattened.fields);
        index -= 1;
    }

    compareFields(checker, exported.declaration, exported.type, fields, item.name, errors);
};

const compareEnum = (
    program: ts.Program,
    packageRoot: string,
    contract: RustContract,
    item: RustEnum,
    errors: string[],
): void => {
    const file = item.name === 'HarnessEventType' || item.name === 'DisplayOpKind' || item.name.startsWith('Ws')
        ? 'stream'
        : 'api';
    const exported = exportedType(program, packageRoot, file, item.name);
    if (!exported) {
        errors.push(`${item.name}: missing exported TypeScript enum in harness-${file}.ts`);
        return;
    }

    const checker = program.getTypeChecker();
    if (item.untagged && item.variants.some((variant) => variant.payload)) {
        // Untagged newtype variants serialize as their payload object, not as a string tag. Check
        // both the union cardinality and assignability so a missing or renamed payload cannot pass.
        const members = unionMembers(exported.type);
        if (members.length !== item.variants.length) {
            errors.push(
                `${item.name}: expected ${item.variants.length} untagged members, received ${members.length}`,
            );
        }
        for (const variant of item.variants) {
            if (!variant.payload) continue;
            const payloadName = resolveRustAlias(
                contract,
                identifier(variant.payload) ?? variant.payload,
            );
            const payload = exportedType(program, packageRoot, file, payloadName);
            if (!payload) {
                errors.push(`${item.name}.${variant.name}: missing TypeScript payload ${payloadName}`);
            } else if (!checker.isTypeAssignableTo(payload.type, exported.type)) {
                errors.push(`${item.name}.${variant.name}: payload ${payloadName} is not in the TypeScript union`);
            }
        }
        return;
    }
    if (!item.tag || item.variants.some((variant) => variant.fields.length > 0)) {
        // Unit-only enums are exact string unions. Tagged object enums are checked by their tag below.
        if (item.variants.every((variant) => variant.fields.length === 0 && !variant.payload)) {
            const actual = stringValues(exported.type).sort();
            const expected = item.variants.map((variant) => variant.wireName).sort();
            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                errors.push(`${item.name}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
            }
        }
        return;
    }

    // Some generated contracts flatten a tagged union into one closed record with optional
    // variant fields (`HarnessEvent`). Check field presence without imposing per-variant
    // optionality on that lossy representation; the domain union remains the narrowing authority.
    if (!exported.type.isUnion()) {
        const fields = item.variants.flatMap((variant) =>
            variant.fields.map((field) => ({
                ...field,
                // `agent` is required on every flattened HarnessEvent variant; variant-specific
                // payload fields are optional in the closed generated record.
                optional: field.wireName === 'agent' ? false : true,
            })),
        );
        compareFields(checker, exported.declaration, exported.type, fields, item.name, errors);
        return;
    }

    const members = unionMembers(exported.type);
    for (const variant of item.variants) {
        const member = members.find((candidate) => tagValues(checker, exported.declaration, candidate, item.tag!).includes(variant.wireName));
        if (!member) {
            errors.push(`${item.name}.${variant.wireName}: missing tagged TypeScript union member`);
            continue;
        }
        compareFields(checker, exported.declaration, member, variant.fields, `${item.name}.${variant.wireName}`, errors);
    }
};

/** Compare all reachable Rust DTOs with the TypeScript compiler's resolved export types. */
export const compareRustDtos = (
    manifest: Manifest,
    packageRoot: string,
    operationSchemas: Iterable<string>,
    only?: Iterable<string>,
): string[] => {
    const contract = parseRustContract(manifest.contract_sources.rest as string);
    const reachable = only ? new Set(only) : reachableRustTypes(contract, operationSchemas);
    const program = createProgram(packageRoot);
    const errors: string[] = [];

    for (const name of reachable) {
        const struct = contract.structs.get(name);
        if (struct) compareStruct(program, packageRoot, contract, struct, errors);
        const enumeration = contract.enums.get(name);
        if (enumeration) compareEnum(program, packageRoot, contract, enumeration, errors);
    }

    return errors;
};

type FrameSchema = {
    type?: string;
    kind?: string;
    required: string[];
    optional: string[];
};

const compareFrame = (
    checker: ts.TypeChecker,
    declaration: ts.Declaration,
    union: ts.Type,
    schema: FrameSchema,
    tag: 'type' | 'kind',
    label: string,
    errors: string[],
): void => {
    const tagName = schema[tag];
    if (!tagName) return;
    const member = unionMembers(union).find((candidate) =>
        tagValues(checker, declaration, candidate, tag).includes(tagName),
    );
    if (!member) {
        errors.push(`${label}.${tagName}: missing TypeScript frame variant`);
        return;
    }

    const properties = propertiesOf(member);
    for (const name of schema.required) {
        const property = properties.get(name);
        if (!property) errors.push(`${label}.${tagName}.${name}: missing required frame field`);
        else if (optional(property)) errors.push(`${label}.${tagName}.${name}: must be required`);
    }
    for (const name of schema.optional) {
        const property = properties.get(name);
        if (!property) errors.push(`${label}.${tagName}.${name}: missing optional frame field`);
        else if (!optional(property)) errors.push(`${label}.${tagName}.${name}: must be optional`);
    }
};

/** Compare the Rust `harness.v1` client/server/update frame schemas with TypeScript unions. */
export const compareWsFrames = (manifest: Manifest, packageRoot: string): string[] => {
    const program = createProgram(packageRoot);
    const checker = program.getTypeChecker();
    const client = exportedType(program, packageRoot, 'stream', 'WsClientMessage');
    const server = exportedType(program, packageRoot, 'stream', 'WsServerMessage');
    const update = exportedType(program, packageRoot, 'stream', 'WsUpdate');
    const errors: string[] = [];
    if (!client || !server || !update) return ['WsClientMessage, WsServerMessage and WsUpdate must all be exported'];

    const frames = manifest.websocket.frames;
    for (const schema of frames.client_frames as FrameSchema[]) {
        if (schema.type === 'subscribe') {
            for (const member of unionMembers(client.type).filter((candidate) =>
                tagValues(checker, client.declaration, candidate, 'type').includes('subscribe'),
            )) {
                const scope = tagValues(checker, client.declaration, member, 'scope')[0];
                const scopeSchema = (frames.scopes as any[]).find((entry) => entry.scope === scope);
                if (!scopeSchema) {
                    errors.push(`WsClientMessage.subscribe.${scope}: missing Rust scope schema`);
                    continue;
                }
                const required = [...schema.required, ...scopeSchema.required_ids];
                const optional = schema.optional.filter(
                    (name) =>
                        !scopeSchema.required_ids.includes(name) &&
                        !scopeSchema.forbidden_ids.includes(name),
                );
                compareFrame(
                    checker,
                    client.declaration,
                    member,
                    { ...schema, required, optional },
                    'type',
                    `WsClientMessage.subscribe.${scope}`,
                    errors,
                );
                const properties = propertiesOf(member);
                for (const name of scopeSchema.forbidden_ids) {
                    if (properties.has(name)) {
                        errors.push(`WsClientMessage.subscribe.${scope}.${name}: forbidden id is present`);
                    }
                }
            }
        } else {
            compareFrame(checker, client.declaration, client.type, schema, 'type', 'WsClientMessage', errors);
        }
    }
    for (const schema of frames.server_frames as FrameSchema[]) {
        if (schema.type === 'update') {
            for (const member of unionMembers(server.type).filter((candidate) =>
                tagValues(checker, server.declaration, candidate, 'type').includes('update'),
            )) {
                compareFrame(checker, server.declaration, member, schema, 'type', 'WsServerMessage', errors);
            }
        } else {
            compareFrame(checker, server.declaration, server.type, schema, 'type', 'WsServerMessage', errors);
        }
    }
    const envelope = frames.update_envelope as FrameSchema;
    for (const member of unionMembers(update.type)) {
        const properties = propertiesOf(member);
        for (const name of envelope.required) {
            const property = properties.get(name);
            if (!property) errors.push(`WsUpdate envelope.${name}: missing required field`);
            else if (optional(property)) errors.push(`WsUpdate envelope.${name}: must be required`);
        }
    }
    for (const schema of frames.update_payloads as FrameSchema[]) {
        compareFrame(checker, update.declaration, update.type, schema, 'kind', 'WsUpdate', errors);
    }

    return errors;
};
