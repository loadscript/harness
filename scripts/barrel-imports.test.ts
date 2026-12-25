// Public barrel parity for the Rust-owned REST and harness.v1 contracts.

import { describe, expect, it } from 'vitest';
import type * as RootBarrel from '../src/index.ts';
import type * as SharedBarrel from '../src/shared/index.ts';

// These aliases are compile-time probes: the namespaces must expose DTOs and stream frames without
// flattening their colliding wire/domain names into either barrel.
export type RootSessionResponse = RootBarrel.HarnessApi.SessionResponse;
export type SharedTaskReceipt = SharedBarrel.HarnessApi.TaskReceipt;
export type RootStreamFrame = RootBarrel.HarnessStream.WsServerMessage;
export type SharedClientFrame = SharedBarrel.HarnessStream.WsClientMessage;

describe('canonical harness barrel namespaces', () => {
    it('exposes routes, operation metadata, and stream contracts from root and shared', async () => {
        // The Node environment is intentional: both imports must be inert without a DOM or any
        // server-only runtime module, while the existing frontend root export remains available.
        const [root, shared] = await Promise.all([
            import('../src/index.ts'),
            import('../src/shared/index.ts'),
        ]);

        expect(root.HarnessApi.HARNESS_API_ROOT).toBe('/v1/harness');
        expect(root.HarnessApi.HARNESS_ROUTES.sessionsBySessionId('session-1')).toBe(
            '/v1/harness/sessions/session-1',
        );
        expect(root.HarnessApi.HARNESS_OPERATIONS).toHaveLength(77);
        expect(root.HarnessStream.HARNESS_WS_SCOPES).toEqual(['global', 'session', 'thread', 'turn']);

        expect(shared.HarnessApi.HARNESS_PATH_TEMPLATES.root).toBe('/v1/harness');
        expect(shared.HarnessApi.HARNESS_ROUTES.sessionsBySessionId('session-1')).toBe(
            '/v1/harness/sessions/session-1',
        );
        expect(shared.HarnessStream.HARNESS_WS_STREAM_PATH).toBe('/v1/harness/stream');
        expect(shared.HarnessStream.HARNESS_WS_SCOPES).toEqual(['global', 'session', 'thread', 'turn']);

        // The pre-existing browser client surface is retained alongside the new namespaces.
        expect(typeof root.createHarnessStream).toBe('function');
    });
});
