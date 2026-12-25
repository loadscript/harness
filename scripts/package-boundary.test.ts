// Package-surface guards for WP-01: source-only exports and no Underload runtime dependency.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(SCRIPT_DIR, '..');
const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));

const sourceFiles = (directory: string): string[] => {
    const files: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...sourceFiles(path));
        else if (/\.tsx?$/.test(entry.name)) files.push(path);
    }
    return files;
};

describe('Loadscript package boundaries', () => {
    it('publishes shared/server/types source subpaths and no dist entrypoint', () => {
        expect(manifest.exports['./shared']).toEqual({
            types: './src/shared/index.ts',
            default: './src/shared/index.ts',
        });
        expect(manifest.exports['./server']).toEqual({
            types: './src/server/index.ts',
            default: './src/server/index.ts',
        });
        expect(manifest.exports['./types']).toEqual({
            types: './src/types/index.ts',
            default: './src/types/index.ts',
        });
        expect(manifest.exports['./shared/*'].types).toBe('./src/shared/*.ts');
        expect(manifest.exports['./server/*'].types).toBe('./src/server/*.ts');
        expect(manifest.exports['./types/*'].types).toBe('./src/types/*.ts');
        expect(JSON.stringify(manifest.exports)).not.toMatch(/\/(dist|build|lib)\//);
    });

    it('has no Underload harness dependency or source import', () => {
        expect(manifest.dependencies['@underload/harness']).toBeUndefined();
        expect(manifest.dependencies['@packages/underload/harness']).toBeUndefined();

        for (const file of sourceFiles(join(PACKAGE_ROOT, 'src'))) {
            const source = readFileSync(file, 'utf8');
            const specifiers = [
                ...source.matchAll(/^[ \t]*(?:import|export)\b[^\n]*?from\s*['"]([^'"]+)['"]/gm),
                ...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
            ].map((match) => match[1]);
            for (const specifier of specifiers) {
                expect(specifier.includes('underload/harness'), `${file}: ${specifier}`).toBe(false);
                if (specifier.startsWith('.')) {
                    expect(resolve(dirname(file), specifier).includes('/packages/underload/harness/')).toBe(false);
                }
            }
        }
    });
});
