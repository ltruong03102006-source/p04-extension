# Default Enabled and Manual Opt-out

## Result

Production sources default to enabled when their preference has no persisted value. Global collection defaults to `running`. New source states are created enabled through the registered adapter list, while existing states retain their stored preference. Mock is no longer registered by the production background.

Social source panels now provide one explicit enable/disable control. The setting is persisted independently from authorization, target configuration, verification, and runtime readiness. Disabling a source continues to block late batches through the existing authorization checks. Re-enabling moves Telegram polling due time to now and requests a scan only for enabled, verified Telegram DOM targets and enabled, verified Facebook targets already open in matching tabs.

Status labels now distinguish disabled, globally paused, not configured, waiting for page, waiting for identity verification, authentication required, permission required, ready, rate limited, and runtime error. Record count does not determine source enabled state.

## Facebook default and migration

The current `DEFAULT_FACEBOOK_CONFIG.enabled` is `true`. Git history shows the initial Facebook default was `false` in commit `1f106a5` and changed to `true` in `0a4ee47`. The extension cannot tell whether a currently persisted `false` came from that earlier behavior or from an explicit user opt-out. No migration overwrites it. The source panel now presents an explicit **Bật nguồn** action for a stored opt-out.

The same preserve-existing-preference rule applies to every social source. Defaults apply only when no persisted preference exists. No database or checkpoint reset was added.

## Verification

- ESLint: PASS.
- TypeScript: PASS.
- Vitest: PASS, 44 files and 259 tests; no skipped tests.
- Chrome MV3 production build: PASS.
- Browser lifecycle and live-source verification: NOT RUN.

Tests cover default-enabled social configuration, configured blockers that leave a source enabled, global pause independent from source opt-out, persistence of a manually disabled source, immediate Telegram polling after re-enable, scoped DOM rescan requests, and exclusion of Mock from production registration.

## Files changed

- `entrypoints/background.ts`: excludes Mock from the production registry and wires scoped immediate DOM scan requests.
- Facebook and Telegram content/runtime handlers: request scans only for configured, verified targets after re-enable.
- Dashboard source status and social panels: show readiness separately and add persisted source enable/disable controls.
- `tests/default-enabled-policy.test.ts`, `tests/collector-engine.test.ts`, `tests/phase1-scope-guard.test.ts`, `tests/telegram-phase5-regression.test.ts`, and `tests/architecture.test.ts`: add policy regressions.

No dependency was added. No commit or push was performed.
