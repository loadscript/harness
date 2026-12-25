import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Node-side canonical contract tests. Browser/frontend tests keep their separate happy-dom config;
// this config never pulls the UI bundle into the parity suite.
export default defineConfig({
    root: fileURLToPath(new URL('.', import.meta.url)),
    test: {
        environment: 'node',
        globals: true,
        include: ['scripts/**/*.test.ts', 'src/shared/**/*.test.ts', 'src/server/**/*.test.ts'],
        exclude: ['**/node_modules/**', '**/dist/**', 'src/frontend/**'],
    },
});
