// Build identity shown by the topbar brand: "Harness 11.24.090537".
//
// WHY THIS IS COMPUTED AT BUILD TIME (src/frontend/vite.config.ts), NOT HERE:
// the label names the ARTIFACT that was deployed, and the stamp must be the
// moment the build ran — a `new Date()` in the browser would print the
// VISITOR's clock and drift away from the deployed artifact. CI builds take the
// stamp from the GitHub Actions run (`HARNESS_BUILD_STAMP`); a local build
// falls back to the clock of the machine that ran the build. So vite.config.ts
// composes the label once per build and inlines it as `__HARNESS_UI_LABEL__`.
//
// This module stays pure so the format is testable with a pinned timestamp
// (build-label.test.ts) instead of freezing the clock.
//
// The package version is deliberately NOT part of the label: the build stamp
// alone names the deployment. Nor is this the harness SNAPSHOT version
// (src/core/snapshot.ts), which numbers the on-disk state format and is
// unrelated to releases.

/**
 * Month, day, hour, minute and second (MM.DD.HHMMSS) of the machine running
 * the build: 2026-11-24 09:05:37 -> "11.24.090537".
 *
 * Reads the LOCAL clock, i.e. "now" on the build host. GitHub Actions runners
 * are UTC and ci.yml passes an explicitly UTC stamp, so a CI build stamps the
 * UTC month, day and time of the run; a local build stamps the developer's
 * local clock.
 */
export const formatBuildStamp = (date: Date): string => {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hour = String(date.getHours()).padStart(2, '0');
    const minute = String(date.getMinutes()).padStart(2, '0');
    const second = String(date.getSeconds()).padStart(2, '0');
    return `${month}.${day}.${hour}${minute}${second}`;
};

/** The label shape: `Harness <build stamp>` (e.g. "Harness 11.24.090537"). */
export const formatHarnessUiLabel = (stamp: string): string =>
    `Harness ${stamp}`;
