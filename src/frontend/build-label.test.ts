// The topbar brand label ("Harness 11.24.090537") is composed at build time
// by src/frontend/vite.config.ts from the CI-injected HARNESS_BUILD_STAMP (or
// the build machine's clock locally). These tests pin the two pure pieces,
// constructing Dates from local fields so they never depend on the machine's
// zone or on when the suite runs.
//
// Run: npx vitest run --config src/frontend/vitest.config.ts

import { describe, expect, it } from 'vitest';
import { formatBuildStamp, formatHarnessUiLabel } from './build-label';

describe('formatBuildStamp', () => {
    it('formats a timestamp as month, day, hour, minute and second', () => {
        // Local-field construction: the stamp reads the same fields, so these
        // expectations hold in every timezone.
        expect(formatBuildStamp(new Date(2026, 10, 24, 12, 0, 0))).toBe('11.24.120000');
        expect(formatBuildStamp(new Date(2026, 10, 8, 23, 59, 59))).toBe('11.08.235959');
    });

    it('pads single-digit months, days, hours, minutes and seconds', () => {
        expect(formatBuildStamp(new Date(2030, 0, 5, 9, 7, 3))).toBe('01.05.090703');
        expect(formatBuildStamp(new Date(2027, 11, 31, 0, 0, 9))).toBe('12.31.000009');
    });

    it('uses the build machine clock, not a UTC-shifted one', () => {
        // 00:30 local is 00:30 on the stamp, whatever the zone offset is.
        expect(formatBuildStamp(new Date(2026, 10, 9, 0, 30, 0))).toBe('11.09.003000');
    });
});

describe('formatHarnessUiLabel', () => {
    it('renders the build stamp in the brand label shape', () => {
        expect(formatHarnessUiLabel('11.24.090537')).toBe('Harness 11.24.090537');
    });
});
