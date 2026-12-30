# Financial Data Collector

Chrome Extension (Manifest V3) built with **WXT**, **React**, **TypeScript**, and **Zod** to collect, normalize, store locally, and eventually distribute financial and social data from multiple sources.

> **Phase 7 Status:** The repository now includes **Phases 1–6** plus **Phase 7 (FireAnt & 24HMoney Integration)** with verified public access (`host_permissions: ["https://cafef.vn/*", "https://fireant.vn/*", "https://24hmoney.vn/*"]`). Social integrations and Backend API Sink are not implemented yet.

## Architecture Overview

Target data pipeline for the full system (Phase 1 defines the contracts and boundaries only):

```text
Source Adapter
    ↓
Collection Orchestrator
    ↓
Normalization & Validation
    ↓
Identity & Deduplication
    ↓
Persistence (IndexedDB / Dexie in Phase 2+)
    ↓
Persistent Outbox (Phase 5+)
    ↓
Delivery Dispatcher
    ↓
Data Sink
    ├── File Export Sink (temporary local verification)
    └── Backend API Sink (future)
```

### Dependency Rules

- `core/` is framework-agnostic (no React, WXT, or Chrome APIs).
- `collectors/` never imports `delivery/`, UI, or browser APIs directly.
- `delivery/` never imports `collectors/`, UI, or browser APIs directly.
- UI (`entrypoints/popup`, `entrypoints/sidepanel`, `features/`) communicates with the Background Service Worker exclusively through typed runtime messaging (`infrastructure/browser/runtime-client.ts`).
- `entrypoints/background.ts` acts as the Composition Root.

## Technology Stack

- **Framework:** WXT (Manifest V3)
- **UI:** React 19
- **Language:** TypeScript (strict)
- **Validation:** Zod
- **Testing:** Vitest
- **Linting:** ESLint (flat config)
- **Build:** WXT / Vite

## Project Structure

```text
├── entrypoints/
│   ├── background.ts
│   ├── popup/
│   └── sidepanel/
├── core/
│   ├── contracts/
│   ├── errors/
│   ├── events/
│   └── validation/
├── collectors/
│   ├── contracts/
│   ├── registry/
│   └── adapters/
│       └── mock/
├── delivery/
│   └── contracts/
├── infrastructure/
│   ├── browser/
│   └── messaging/
├── features/
│   └── dashboard/
├── shared/
│   └── constants/
├── tests/
├── wxt.config.ts
├── vitest.config.ts
├── eslint.config.js
├── tsconfig.json
├── package.json
├── README.md
└── AGENTS.md
```

## Installation

```bash
npm install
```

> **Note on pnpm:** On this development machine, Corepack attempted to download `pnpm 12.31.0`, whose native binary failed to execute (`UNKNOWN`). `npm` is used for package scripts here; equivalent commands work with `pnpm` if your environment has a working pnpm installation.

## Development & Verification Commands

```bash
npm run dev
npm run build
npm run lint
npm run typecheck
npm test
npm run test:watch
```

## Load Unpacked Extension in Chrome

1. Run `npm run build`.
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the production build directory: `.output/chrome-mv3`.

## Using the Phase 1 Extension

1. **Open Popup:** Click the **Financial Data Collector** extension icon in the Chrome toolbar. It shows extension name, version, system status, and current mode (`mock`).
2. **Open Side Panel:** Click **Open Side Panel** inside the Popup.
3. **Run Mock Collection:** In the Side Panel, click **Run Mock Collection**. The Side Panel sends a typed `collection.mock_run` runtime message to the Background Service Worker, which runs the registered `MockSourceAdapter` and returns normalized mock records.
4. **Inspect Output:** Verify the returned record count (`8`) and inspect the JSON preview.

## About the Mock Data

The `MockSourceAdapter` returns **deterministic fixture data** clearly marked with `isMock: true` and placeholder `https://example.com/...` URLs:

- 2 news articles (`mock-news-001`, `mock-news-002`)
- 2 social posts (`mock-post-001`, `mock-post-002`)
- 2 comments linked via `parentId` (`mock-comment-001`, `mock-comment-002`)
- 1 duplicate fixture sharing `mock-news-001` identity and content hash
- 1 updated fixture sharing `mock-news-002` identity with revised content and version `2`

These fixtures exist purely to verify contracts and prepare test cases for Phases 2–4. They do not represent real crawled financial news.

## Manifest V3 Constraints

- Background Service Workers are ephemeral and can be terminated when idle.
- Browser event listeners (`onInstalled`, `onMessage`) are registered synchronously at startup.
- No artificial keep-alive loops, hidden tabs, or persistent `setInterval` timers are used.
- Least-privilege permissions: Phase 1 requests only `sidePanel` and zero `host_permissions`.

## Scope of Phase 1

**Implemented:**

- WXT + React + TypeScript strict + Zod + ESLint + Vitest foundation
- Canonical data, identity, checkpoint, event, and delivery contracts with Zod runtime validation
- Structured error model
- Capability-based `SourceAdapter` interface and `SourceRegistry`
- Deterministic `MockSourceAdapter`
- Typed runtime messaging with sender validation
- Minimal Popup and Side Panel wired to Background Service Worker
- Unit tests and architecture boundary checks

**Not yet implemented (planned for future phases):**

- IndexedDB / Dexie persistence
- SHA-256 deterministic identity hashing
- Persistent deduplication and content versioning engine
- Collection scheduler and checkpoint persistence
- Persistent outbox, delivery dispatcher, and file/backend sinks
- Real source adapters (CafeF, FireAnt, 24HMoney, Vietstock, social platforms)

## Phase 2: Persistent Storage & Identity

### IndexedDB Schema (`financial-data-collector`, v1)

| Object Store | Primary Key | Indexes | Purpose |
| --- | --- | --- | --- |
| `records` | `id` | `sourceId`, `type`, `publishedAt`, `firstCollectedAt`, `lastCollectedAt`, `[sourceId+type]`, `[sourceId+publishedAt]` | Current canonical `FinancialRecord` state |
| `recordIdentities` | `identityKey` | `recordId`, `sourceId`, `[sourceId+contentType]` | Persistent identity aliases mapping to `recordId` |
| `recordVersions` | `[recordId+version]` | `recordId`, `recordedAt` | Immutable version snapshots |
| `checkpoints` | `[sourceId+scopeId]` | `sourceId` | Per-source, per-scope incremental checkpoints |
| `sources` | `sourceId` | `enabled` | Persistent source configuration |
| `settings` | `key` | — | Validated JSON system settings |

Deferred stores for future phases (`outbox`, `deliveries`, `exportBatches`, `collectionRuns`) will be added via non-destructive Dexie schema upgrades.

### Identity, Normalization & Hashing

- **Record ID:** `fin_v1_<sha256-hex>` derived from canonical JSON serialization of `{ policyVersion, sourceId, contentType, identityScope, identityKind, identityValue }` using Web Crypto API (`crypto.subtle.digest('SHA-256')`).
- **Identity Key (Aliases):** `idk_v1_<sha256-hex>` stored in `recordIdentities`. Priority: `external-id` → `canonical-url` → `source-stable-key`.
- **Canonical URL Normalization:** Lowercases hostname, strips default ports (`:80`, `:443`), strips tracking parameters (`utm_*`, `fbclid`, `gclid`), and strips fragment unless `preserveFragment: true`. Preserves scheme, path case, trailing slash, and non-tracking query parameters.
- **Content Hash:** `ch_v1_<sha256-hex>` computed from a canonical projection (`hashVersion`, `type`, `title`, `content`, `author`, `publishedAt`, `parentId`, `stableContentMetadata`). Excludes `id`, `version`, `firstCollectedAt`, `lastCollectedAt`, and delivery state.
- **Transaction Safety:** Validation, URL normalization, canonical JSON serialization, and Web Crypto SHA-256 hashing execute **outside** IndexedDB transactions. Identity lookup, duplicate/stale checks, and writes execute atomically inside `db.transaction('rw', ...)`.
- **Key Concept Distinctions:**
  - `Record ID`: Deterministic immutable primary key (`fin_v1_...`).
  - `External ID`: Source-provided identifier (nullable).
  - `Identity Alias`: Secondary reference mapped to an existing `Record ID`.
  - `Content Hash`: Deterministic digest of content used to detect edits (`ch_v1_...`).
  - `Record Version`: Content revision integer starting at `1`.
  - `Database Schema Version`: Dexie IndexedDB schema version (`1`).

### Mock Persistence Scenarios (Side Panel)

- `initial`: Inserts mock records A, B, C (`Inserted: 3`).
- `duplicate`: Re-submits A, B, C (`Unchanged: 3`, no version bump).
- `additional`: Submits A, B, C, D (`Inserted: 1`, `Unchanged: 3`).
- `updated`: Edits Record A while retaining its `id` (`Updated: 1`, `Unchanged: 3`, Record A becomes `v2`).

### Inspecting IndexedDB in Chrome DevTools

1. Build (`npm run build`) and load `.output/chrome-mv3` in `chrome://extensions`.
2. Open the Extension Side Panel and run **Initial (A, B, C)**, then **Duplicate**, **Additional**, and **Updated**.
3. Open **Inspect views: service worker** (or right-click inside Side Panel → **Inspect**) → **Application** → **Storage** → **IndexedDB** → `financial-data-collector`.
4. Verify rows in `records`, `recordIdentities`, and `recordVersions`. Reload the extension and confirm data remains intact.

> **Storage Limitation:** IndexedDB is local browser storage, not a permanent backup. Uninstalling the extension, clearing profile data, or browser eviction can remove stored records.

## Phase 3: Collector Engine & Collection Orchestration

### Database Migration (v1 → v2, non-destructive)

Existing Phase 2 stores (`records`, `recordIdentities`, `recordVersions`, `checkpoints`, `sources`, `settings`) are preserved intact. Schema v2 adds:

| Object Store | Primary Key | Indexes | Purpose |
| --- | --- | --- | --- |
| `sourceStates` | `[sourceId+scopeId]` | `sourceId`, `nextRunAt`, `leaseOwnerId` | Persistent scheduling, retry, cooldown, continuation cursor, and single-flight lease ownership |
| `collectionRuns` | `runId` | `sourceId`, `[sourceId+scopeId]`, `status`, `startedAt` | Run history with real metrics and error details |

### Permissions

Phase 3 adds only the `alarms` permission alongside `sidePanel` to schedule wake-up ticks via a single centralized Chrome Alarm (`fdc-collection-tick`). No `host_permissions` or `<all_urls>` are requested.

### Engine Architecture & Policies

- **Lifecycle (`CollectionLifecycleManager`):** Supports idempotent `start`, `stop`, `pause`, `resume`, `runNow`, and `getStatus`. Persists `desiredState` (`running` | `paused` | `stopped`) in `settings`. `start` and `resume` trigger **Immediate Collection**. `runNow` never flips `desiredState`.
- **Single-flight Lease Ownership:** Atomic `acquireLease` on `sourceStates` with unique `leaseOwnerId`, `leaseExpiresAt`, and monotonically increasing `leaseGeneration`. `persistWithCheckpoint` re-verifies ownership inside the same `rw` transaction so stale jobs can never overwrite newer checkpoints.
- **Concurrency (`ConcurrencyManager`):** Bounded `globalConcurrency` (default `3`) and `perSourceConcurrency` (default `1`) with fair round-robin scheduling and queue cancellation.
- **Retry & Rate Limiting:** Exponential backoff with jitter (`base: 5s`, `max: 5m`, `maxRetries: 3`), honors longer `Retry-After` values, skips retries on cancellation/permission/validation errors, and enforces per-source request-level intervals/windows/cooldowns.
- **MV3 Recovery:** Top-level synchronous listeners for `onInstalled`, `onStartup`, `alarms.onAlarm`, and `onMessage`. On wake-up, expired leases are marked `interrupted` while keeping committed checkpoints intact. Only resumes automatic collection when `desiredState === 'running'`.

### Verifying in Chrome

1. Run `npm run build` and load `.output/chrome-mv3` in `chrome://extensions`.
2. Open the Side Panel → click **Start** to trigger Immediate Collection and verify `Desired State: running` and a scheduled alarm timestamp.
3. Inspect **Recent Collection Runs** for real metrics (`Inserted`, `Updated`, `Unchanged`, `Skipped`, `Failed`, `Requests`, `Duration`, `Checkpoint`).
4. Click **Pause** or **Stop**, reload the extension, and confirm collection does not auto-restart.
5. Open **Inspect views: service worker** → DevTools **Application** → **IndexedDB** → `financial-data-collector` to inspect `sourceStates` and `collectionRuns`.

## Phase 4: Processing Pipeline

- **`collectors/pipeline/processing-pipeline.ts`:** Single shared processing path integrated into `SourceWorker` (eliminating duplicate inline normalization):
  - Validates `RawSourceRecord` via Zod (`rawSourceRecordSchema`).
  - Runs `adapter.normalize(...)`, normalizes `canonicalUrl` (`normalizeCanonicalUrl`), and validates canonical `FinancialRecord` (`financialRecordSchema`).
  - Verifies source provenance (`normalized.sourceId === rawRecord.sourceId`) and rejects disallowed sensitive metadata keys (`cookie`, `authorization`, `accessToken`, `sessionToken`, `password`, `secret`, `apiKey`) with `SENSITIVE_DATA_REJECTED`.
  - Evaluates pre-fetch decisions (`fetch` | `skip` | `conflict`) with bounded `revalidationIntervalMs` (default `1h`) so known records are never skipped permanently.
  - Refuses to advance checkpoints whenever a batch contains invalid records or unresolved conflicts.
  - Tracks `invalidCount` alongside `discovered`, `fetched`, `prefetchSkipped`, `inserted`, `updated`, `unchanged`, and `failed` in `collectionRuns` metrics.

## Phase 5: Persistent Outbox & File Delivery

### Database Migration (v2 → v3, non-destructive)

Existing stores from Phases 2–4 remain intact. Schema v3 adds:

| Object Store | Primary Key | Indexes | Purpose |
| --- | --- | --- | --- |
| `outbox` | `eventId` | `recordId`, `[recordId+recordVersion]`, `eventType`, `occurredAt`, `sourceId` | Immutable durable `CollectionEvent`s written atomically with records & versions |
| `deliveries` | `[eventId+sinkId]` | `sinkId`, `status`, `batchId`, `nextRetryAt`, `leaseOwnerId` | Independent delivery state per sink (`pending`, `processing`, `delivered`, `failed`) |
| `exportBatches` | `batchId` | `sinkId`, `status`, `createdAt`, `downloadId` | Export history and Chrome `downloadId` reconciliation state |

### Permissions

Phase 5 adds only the `downloads` permission (`["sidePanel", "alarms", "downloads"]`). Files are exported using UTF-8 base64 data URLs (MV3 Service Worker compatible, no `URL.createObjectURL`).

### Guarantees & Export Modes

- **Transactional Outbox:** `RecordPersistenceService` writes `records`, `recordIdentities`, `recordVersions`, and `outbox` inside the same `rw` transaction. Unchanged records never emit events.
- **Deterministic Event IDs:** `evt_v1_<recordId>_v<recordVersion>`.
- **Backfill:** `DexieOutboxRepository.backfillFromVersions()` backfills Phase 2–4 version history idempotently in bounded chunks without duplicates.
- **Export Modes:**
  - `incremental`: Exports events not yet confirmed `delivered` for `file-export`.
  - `snapshot`: Paginates current `FinancialRecord`s without altering incremental delivery state.
  - `replay`: Re-exports durable `CollectionEvent`s without altering incremental delivery state.
- **Download Lifecycle Safety:** Events are marked `delivered` only when Chrome reports `state === 'complete'` (either immediately or via `browser.downloads.onChanged`). Cancelled/interrupted downloads remain retryable/failed.
- **Backend Readiness:** `file-export` delivery never marks an event delivered for future sinks (e.g., `backend-api`). No records or events are deleted after file export.

## Phase 6: CafeF Source Integration

- **Verified Public RSS 2.0 Feeds:**
  - `thi-truong-chung-khoan`: `https://cafef.vn/thi-truong-chung-khoan.rss`
  - `doanh-nghiep`: `https://cafef.vn/doanh-nghiep.rss`
  - `tai-chinh-ngan-hang`: `https://cafef.vn/tai-chinh-ngan-hang.rss`
  - `home`: `https://cafef.vn/home.rss`
- **Article Detail Extraction:** Uses MV3 Service Worker-compatible parsing (no `DOMParser`), preferring JSON-LD `NewsArticle` (`mainEntityOfPage`, `headline`, `description`, `image`, `datePublished`, `dateModified`, `author`) + `BreadcrumbList` category + `.detail-content` body text. Marks `contentCompleteness: 'summary_only'` when only summary text is available.
- **Permissions:** Adds only `host_permissions: ["https://cafef.vn/*"]`.
- **Identity & Deduplication:** Uses the numeric article ID extracted from `-(\d{10,})\.chn` as `externalId`, falling back to normalized `canonicalUrl`. Duplicate articles appearing across multiple RSS categories map to a single record.

## Phase 7: FireAnt & 24HMoney Integration

### Verified Access Strategies

- **FireAnt (`fireant`):**
  - Uses public Google News Sitemap (`https://fireant.vn/sitemap-tin-tuc.xml`) + article HTML JSON-LD `NewsArticle` (HTTP `200`).
  - Respects `robots.txt`; does **not** call `restv2.fireant.vn/posts` (`401 Unauthorized`) or `/api/` paths. Authenticated community posts/comments are out of scope.
- **24HMoney (`24hmoney`):**
  - Uses public category listing HTML (`https://24hmoney.vn/chung-khoan`, `/tin-moi`, `/tai-chinh`, `/kinh-doanh`) + article HTML JSON-LD `NewsArticle` & `BreadcrumbList` (HTTP `200`).
  - Legacy RSS returns `403 Forbidden` and legacy API returns `404 Not Found`; neither is used.
- **Permissions:** `host_permissions` contains only `["https://cafef.vn/*", "https://fireant.vn/*", "https://24hmoney.vn/*"]`.

### Phase 7.1 Access Optimizations

- **FireAnt:** Conditional `GET` on `sitemap-tin-tuc.xml` using `If-None-Match` (`ETag`) and `If-Modified-Since`, returning `[]` on HTTP `304 Not Modified`, plus FNV-1a sitemap fingerprint short-circuiting when XML content is unchanged.
- **24HMoney:** Multi-category discovery merge (`scopeId: 'all'`) deduplicating by `externalId` and normalized `canonicalUrl` before `fetchDetail`. Never retries legacy RSS (`403`) or API (`404`).
- **Capability Metadata:** `SourceCapabilities.access` declares `backgroundCollection`, `requiresAuth`, `accessStatus` (`supported` | `unsupported` | `permission_required` | `temporarily_unavailable`), and `unsupportedReasons`. `CollectionOrchestrator` skips sources that cannot run in the background without hardcoding source names.

### Phase 7.3 FireAnt Authentication Provider

- **Verified Auth Behavior:** `https://restv2.fireant.vn/posts?type=1&offset=0&limit=1` returns HTTP `401 Unauthorized` without a `WWW-Authenticate` header or documented refresh endpoint. Therefore `supportsRefresh` is `false` and the auth scheme is user-configurable (`Bearer` or `Custom`).
- **Storage & Isolation:** Credentials are stored solely in `chrome.storage.session` (`TRUSTED_CONTEXTS` access level) via `ChromeSessionCredentialStore`. Tokens are never written to IndexedDB, logs, exports, or runtime message responses.
- **Safety:** `FireAntAuthorizedClient` enforces `https://restv2.fireant.vn`, sets `redirect: 'manual'` to prevent header forwarding on redirects, and maps HTTP `401` → `authentication_required`, `403` → `permission_required`, and `429` → `RATE_LIMITED`.
- **Permissions:** Added `storage` permission and `https://restv2.fireant.vn/*` host permission. Public FireAnt News, CafeF, and 24HMoney remain unaffected when FireAnt auth is disconnected or fails.

## Roadmap

```text
Phase 1  — Architecture & Contracts
Phase 2  — Persistent Storage & Identity
Phase 3  — Collector Engine
Phase 4  — Processing Pipeline
Phase 5  — Outbox & File Delivery
Phase 6  — CafeF Integration
Phase 7  — FireAnt & 24HMoney Integration
Phase 8  — Realtime & Recovery
Phase 9  — Social Integration
Phase 10 — Dashboard & Data Explorer
Phase 11 — Testing & Production Hardening
Future   — Backend Integration
```

## Zalo production verification (blocked)

Zalo DOM is diagnostic-only. A configured target or an `anim-data-id` prefix is not proof of group identity. The runtime does not normalize or persist diagnostic candidates.

Before enabling production, use a user-authorized test group containing synthetic messages and verify these independently: a reliable group/private conversation marker; stable group ID and distinct message IDs across rerender, switching away and back, reload and reopen; no cross-group overlap acceptance, duplicate IDs or missing IDs; correct message date and time association (otherwise retain null). Verify the configured target and browser permission before activation, then verify revocation and outbox isolation. Do not collect private conversation content or remove the production guards to perform the diagnostic.

## Telegram runtime (Social Phase 5)

Telegram Web remains event-driven for explicitly configured numeric peers. Bot API polling and Public Preview now use the same collection lifecycle and alarm, and obey the global state, Telegram enable flag, selected method, configured scope, host permissions, and transactional persistence guard. Public Preview targets are configured with @channelusername. A Bot Token is required to verify that the username resolves to a channel and canonical numeric peer via getChat; the runtime rechecks the mapping before and after fetching public preview content. It does not grant a new scope when the username changes or identity cannot be verified. The user can choose each target's method in Telegram settings; a verified numeric peer and message ID give the same identity across methods. Redirects are blocked, unknown identities are not guessed, and existing historical records are not migrated or deleted. Live source access and actual DOM identifiers need validation using a user-authorized test channel before release.

## Social Phase 6: recorded metrics and export integrity

Dashboard counts eligible records separately from stored historical rows and quarantined observations. Each authorized DOM batch and each Telegram polling run records operational received, accepted, rejected, quarantined, duplicate and persistence counts. The recent KPI covers the last ten observed runs, not the current calendar day.

Only social records that pass the current authorized ingestion and quality gate are marked verified for delivery. Older social records without that evidence remain in the local database and are held from production statistics, incremental export, snapshot, replay and retry; no historical row or event is deleted. Re-observing an authorized valid item may produce a new verified version of the same record, not a duplicate. The existing data audit remains Phase 7. Mock fixtures remain local and are not exported by the production background dispatcher.

Incremental selection excludes already delivered and in-progress events before applying the batch limit. A processing or failed download is not a successful export; completed file state is confirmed via download reconciliation. The displayed pending, processing, delivered and failed counts use eligible outbox events, not unique record counts.

## Social Phase 7: existing-data audit

The Dashboard Settings page contains a read-only audit action. Select all sources or a source and a maximum number of rows per store. A consistent IndexedDB read transaction checks stored records and globally checks identity, version, outbox, delivery, checkpoint and quarantine relationships. Results include classification counts, reason codes and references to affected stored IDs; reports never include raw post/message content or credential values. Duplicate identity groups are flagged by scope, source, type and stable identity evidence, never automatically merged. Private-chat or recorded access-restriction evidence is classified as outside scope, while missing historical evidence is a review case, not a fabricated approval.

A partial scan explicitly reports remaining record and related rows. The report includes at most 1,000 findings per run; counts include all findings encountered within the scan limits. Source filtering applies to main records; related integrity checks are global. Audit verdicts do not update verification metadata, delivery state or any existing record. No deletion, re-export or cleanup action is part of this phase. Actual browser account data was not inspected in automated tests.
