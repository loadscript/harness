// Rust `contract.rs` reader used by the Vite parity generator.
//
// Serde has no runtime reflection API, so the manifest embeds the Rust source and this small
// reader extracts the declarative wire shapes. It intentionally supports the subset used by the
// harness contract: structs, internally tagged enums, unit enums, aliases and serde field names.

export type RustField = {
    name: string;
    wireName: string;
    rustType: string;
    optional: boolean;
    nullable: boolean;
    flatten: boolean;
};

export type RustStruct = {
    kind: 'struct';
    name: string;
    fields: RustField[];
};

export type RustVariant = {
    name: string;
    wireName: string;
    fields: RustField[];
    /** Newtype payload for untagged enums such as `ToolCallResult`. */
    payload?: string;
};

export type RustEnum = {
    kind: 'enum';
    name: string;
    tag?: string;
    untagged: boolean;
    variants: RustVariant[];
};

export type RustContract = {
    structs: Map<string, RustStruct>;
    enums: Map<string, RustEnum>;
    aliases: Map<string, string>;
};

type SerdeOptions = {
    renameAll?: string;
    rename?: string;
    flatten: boolean;
    optional: boolean;
    skipNone: boolean;
};

const IDENTIFIER = '[A-Za-z_][A-Za-z0-9_]*';

/** Replace comments with whitespace while preserving strings and line positions. */
export const stripRustComments = (source: string): string => {
    let output = '';
    let index = 0;
    let blockDepth = 0;

    while (index < source.length) {
        if (blockDepth > 0) {
            if (source.startsWith('/*', index)) {
                blockDepth += 1;
                output += '  ';
                index += 2;
            } else if (source.startsWith('*/', index)) {
                blockDepth -= 1;
                output += '  ';
                index += 2;
            } else {
                output += source[index] === '\n' ? '\n' : ' ';
                index += 1;
            }
            continue;
        }

        if (source.startsWith('//', index)) {
            const end = source.indexOf('\n', index);
            const stop = end < 0 ? source.length : end;
            output += ' '.repeat(stop - index);
            index = stop;
            continue;
        }

        if (source.startsWith('/*', index)) {
            blockDepth = 1;
            output += '  ';
            index += 2;
            continue;
        }

        // Raw strings may contain any number of hashes and comment markers.
        const raw = source.slice(index).match(/^r(#+)"/);
        if (raw) {
            const hashes = raw[1];
            const start = index + raw[0].length;
            const terminator = `"${hashes}`;
            const end = source.indexOf(terminator, start);
            const stop = end < 0 ? source.length : end + terminator.length;
            output += source.slice(index, stop);
            index = stop;
            continue;
        }

        if (source[index] === '"') {
            const start = index;
            index += 1;
            while (index < source.length) {
                if (source[index] === '\\') {
                    index += 2;
                } else if (source[index++] === '"') {
                    break;
                }
            }
            output += source.slice(start, index);
            continue;
        }

        // Character literals are distinguished from lifetimes such as `'static`.
        if (source[index] === "'" && /^'(?:\\.|[^\\'])'/.test(source.slice(index))) {
            const start = index;
            index += 1;
            while (index < source.length) {
                if (source[index] === '\\') index += 2;
                else if (source[index++] === "'") break;
            }
            output += source.slice(start, index);
            continue;
        }

        output += source[index];
        index += 1;
    }

    return output;
};

/** End of one Rust string/character literal, or the quote offset for a lifetime. */
const rustStringEnd = (source: string, start: number): number => {
    const raw = source.slice(start).match(/^r(#+)"/);
    if (raw) {
        const terminator = `"${raw[1]}`;
        const content = start + raw[0].length;
        const end = source.indexOf(terminator, content);
        return end < 0 ? source.length : end + terminator.length;
    }

    if (source[start] === '"') {
        let index = start + 1;
        while (index < source.length) {
            if (source[index] === '\\') index += 2;
            else if (source[index++] === '"') break;
        }
        return index;
    }

    if (source[start] === "'" && /^'(?:\\.|[^\\'])'/.test(source.slice(start))) {
        let index = start + 1;
        while (index < source.length) {
            if (source[index] === '\\') index += 2;
            else if (source[index++] === "'") break;
        }
        return index;
    }

    return start;
};

const matchingBrace = (source: string, open: number): number => {
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
        const stringEnd = rustStringEnd(source, index);
        if (stringEnd > index) {
            index = stringEnd - 1;
            continue;
        }
        if (source[index] === '{') depth += 1;
        else if (source[index] === '}' && --depth === 0) return index;
    }
    throw new Error(`Unclosed Rust item brace at offset ${open}`);
};

/** Split a Rust item body without splitting generic/type/function commas. */
export const splitRustTopLevel = (source: string): string[] => {
    const parts: string[] = [];
    let start = 0;
    let braces = 0;
    let brackets = 0;
    let parens = 0;
    let angles = 0;

    for (let index = 0; index < source.length; index += 1) {
        const stringEnd = rustStringEnd(source, index);
        if (stringEnd > index) {
            index = stringEnd - 1;
            continue;
        }

        const character = source[index];
        if (character === '{') braces += 1;
        else if (character === '}') braces -= 1;
        else if (character === '[') brackets += 1;
        else if (character === ']') brackets -= 1;
        else if (character === '(') parens += 1;
        else if (character === ')') parens -= 1;
        else if (character === '<') angles += 1;
        else if (character === '>') angles = Math.max(0, angles - 1);
        else if (character === ',' && braces === 0 && brackets === 0 && parens === 0 && angles === 0) {
            parts.push(source.slice(start, index));
            start = index + 1;
        }
    }

    if (source.slice(start).trim()) parts.push(source.slice(start));
    return parts;
};

const serdeOptions = (attributes: string, inheritedRenameAll?: string): SerdeOptions => {
    const options: SerdeOptions = {
        renameAll: inheritedRenameAll,
        flatten: false,
        optional: false,
        skipNone: false,
    };

    for (const match of attributes.matchAll(/#\[serde\(([\s\S]*?)\)\]/g)) {
        const body = match[1];
        const renameAll = body.match(/rename_all\s*=\s*"([^"]+)"/);
        const rename = body.match(/rename\s*=\s*"([^"]+)"/);
        if (renameAll) options.renameAll = renameAll[1];
        if (rename) options.rename = rename[1];
        if (/\bflatten\b/.test(body)) options.flatten = true;
        if (/skip_serializing_if/.test(body)) options.optional = true;
        if (/skip_serializing_if\s*=\s*"Option::is_none"/.test(body)) options.skipNone = true;
    }

    return options;
};

const withoutAttributes = (source: string): string =>
    source.replace(/#\[[\s\S]*?\]/g, ' ').replace(/\/\/.*$/gm, ' ').trim();

// Serde applies rename_all to Rust identifiers, not to their already-wire-ready spelling. Split
// PascalCase/camelCase and existing snake_case into words before choosing the requested style; this
// is what turns `AttemptCommit` into `attempt_commit` and `tool_call_slots` into `toolCallSlots`.
const rustNameWords = (name: string): string[] =>
    name
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .split(/[_-]+/)
        .filter(Boolean)
        .map((word) => word.toLowerCase());

const wireName = (name: string, options: SerdeOptions): string => {
    const clean = name.replace(/^r#/, '');
    if (options.rename) return options.rename;
    const words = rustNameWords(clean);
    switch (options.renameAll) {
        case 'camelCase': {
            const [first = '', ...rest] = words;
            return first + rest.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('');
        }
        case 'kebab-case':
            return words.join('-');
        case 'lowercase':
            return clean.toLowerCase();
        case 'snake_case':
            return words.join('_');
        default:
            // Without rename_all serde preserves the Rust identifier verbatim (including variant
            // tags); only an explicit rule above performs a spelling conversion.
            return clean;
    }
};

const parseFields = (body: string, inheritedRenameAll?: string): RustField[] => {
    const fields: RustField[] = [];

    for (const part of splitRustTopLevel(body)) {
        const attributes = part.match(/#\[[\s\S]*?\]/g)?.join('\n') ?? '';
        const options = serdeOptions(attributes, inheritedRenameAll);
        const declaration = withoutAttributes(part);
        const match = declaration.match(
            new RegExp(`^(?:pub\\s+)?(r#)?(${IDENTIFIER})\\s*:\\s*([\\s\\S]+)$`),
        );
        if (!match) continue;

        const name = `${match[1] ?? ''}${match[2]}`;
        const rustType = match[3].trim().replace(/,$/, '').trim();
        const optionalType = /^Option\s*</.test(rustType);
        const defaulted = /\bdefault\b/.test(attributes);
        fields.push({
            name,
            wireName: wireName(name, options),
            rustType,
            // `default` makes a field omittable during deserialization even when its Rust type is
            // not Option (the HTTP session-agent route uses this for its redundant profile alias).
            optional: options.optional || defaulted || (optionalType && options.skipNone),
            nullable: optionalType && !options.skipNone,
            flatten: options.flatten,
        });
    }

    return fields;
};

const parseEnum = (name: string, body: string, attributes: string): RustEnum => {
    const options = serdeOptions(attributes);
    const tag = attributes.match(/tag\s*=\s*"([^"]+)"/)?.[1];
    const variants: RustVariant[] = [];

    for (const part of splitRustTopLevel(body)) {
        const variantAttributes = part.match(/#\[[\s\S]*?\]/g)?.join('\n') ?? '';
        const variantOptions = serdeOptions(variantAttributes, options.renameAll);
        const declaration = withoutAttributes(part);
        const structVariant = declaration.match(
            new RegExp(`^(${IDENTIFIER})\\s*(\\{[\\s\\S]*\\})?$`),
        );
        const newtypeVariant = declaration.match(
            new RegExp(`^(${IDENTIFIER})\\s*\\(([\\s\\S]*)\\)$`),
        );
        const match = structVariant ?? newtypeVariant;
        if (!match) continue;

        // `withoutAttributes` recognizes the variant declaration but also removes attributes on
        // its fields. Parse the original struct body so `default` and `skip_serializing_if` remain
        // visible to `parseFields`; this is required for optional ToolResult/Done wire members.
        const structOpen = structVariant ? part.indexOf('{') : -1;
        const structBody = structOpen >= 0
            ? part.slice(structOpen + 1, matchingBrace(part, structOpen))
            : '';

        variants.push({
            name: match[1],
            wireName: wireName(match[1], variantOptions),
            fields: structVariant ? parseFields(structBody, variantOptions.renameAll) : [],
            payload: newtypeVariant?.[2].trim(),
        });
    }

    return {
        kind: 'enum',
        name,
        tag,
        untagged: /untagged/.test(attributes),
        variants,
    };
};

/** Parse every declarative DTO in one Rust source file. */
export const parseRustContract = (source: string): RustContract => {
    const cleaned = stripRustComments(source);
    const contract: RustContract = { structs: new Map(), enums: new Map(), aliases: new Map() };
    const declaration = new RegExp(`pub\\s+(struct|enum|type)\\s+(${IDENTIFIER})`, 'g');
    let previousEnd = 0;
    let match: RegExpExecArray | null;

    while ((match = declaration.exec(cleaned))) {
        const [, kind, name] = match;
        const attributes = cleaned.slice(previousEnd, match.index);
        let end = declaration.lastIndex;

        if (kind === 'type') {
            const semicolon = cleaned.indexOf(';', end);
            if (semicolon < 0) throw new Error(`Unclosed Rust alias ${name}`);
            const target = cleaned.slice(end, semicolon).trim();
            contract.aliases.set(name, target);
            end = semicolon + 1;
        } else {
            const open = cleaned.indexOf('{', end);
            if (open < 0) throw new Error(`Unclosed Rust ${kind} ${name}`);
            const close = matchingBrace(cleaned, open);
            const body = cleaned.slice(open + 1, close);
            if (kind === 'struct') {
                contract.structs.set(name, { kind, name, fields: parseFields(body, serdeOptions(attributes).renameAll) });
            } else {
                contract.enums.set(name, parseEnum(name, body, attributes));
            }
            end = close + 1;
        }

        previousEnd = end;
        declaration.lastIndex = end;
    }

    return contract;
};

/** Resolve a Rust type alias to its final named DTO, if one exists. */
export const resolveRustAlias = (contract: RustContract, name: string): string => {
    const seen = new Set<string>();
    let current = name;
    while (contract.aliases.has(current) && !seen.has(current)) {
        seen.add(current);
        const target = contract.aliases.get(current)?.trim() ?? current;
        const named = target.match(new RegExp(`(${IDENTIFIER})$`))?.[1];
        if (!named || named === 'Value') return current;
        current = named;
    }
    return current;
};
