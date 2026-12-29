# AGENTS.md — Financial Data Collector

## 1. Project Purpose

**Financial Data Collector** is a local-first Chrome Extension (Manifest V3) built with WXT, React, TypeScript, and Zod.

Its sole responsibility is:
1. Collecting financial and social records from configured sources.
2. Normalizing and validating data into canonical contracts.
3. Persisting data and delivery events locally (future phases).
4. Delivering durable events to pluggable sinks (temporary JSON/JSONL file export now; Backend API sink in the future).

All AI analysis, sentiment scoring, business logic, financial analytics, and cross-source intelligence belong in the **future Backend**, never inside the extension or `FinancialRecord`.

## 2. Architecture Overview

```text
Source Adapter -> Collection Orchestrator -> Normalization & Validation
  -> Identity & Deduplication -> Persistence -> Persistent Outbox
  -> Delivery Dispatcher -> Data Sink (File Export | Backend API)
```

### Module Responsibilities

- `core/contracts/` — Canonical domain types and Zod schemas (`FinancialRecord`, `Author`, `SourceItemReference`, `RawSourceRecord`, `IdentityResolver`, `CollectionCheckpoint`).
- `core/events/` — Operational `SystemEvent` contracts and durable `CollectionEvent` contracts.
- `core/errors/` — Structured error categories, schema, and helpers.
- `core/identity/` — Canonical URL normalization, deterministic identity engine (`fin_v1_`, `idk_v1_`), content hash engine (`ch_v1_`), and `HashService` port.
- `core/validation/` — Shared JSON-safety, canonical JSON serialization (`stableStringify`), and ISO 8601 UTC timestamp / HTTP URL validators.
- `persistence/` — Dexie.js IndexedDB database (`financial-data-collector`), entities, repositories, persistence errors, and transactional `RecordPersistenceService`.
- `infrastructure/crypto/` — Web Crypto API `SHA-256` implementation of `HashService`.
- `collectors/pipeline/` — Shared `ProcessingPipeline` (validation, URL normalization, provenance/credential guards, pre-fetch revalidation decisions, atomic persistence/checkpoint handoff).
- `collectors/orchestrator/` — `CollectionOrchestrator` and `CollectionLifecycleManager` coordinating immediate, incremental, and catch-up collection.
- `collectors/scheduler/` — `CollectionScheduler` and `AlarmScheduler` port.
- `collectors/workers/` — `SourceWorker` executing bounded paginated collection with rate limiting, retries, timeouts, and guarded checkpoint commits.
- `collectors/concurrency/` — Fair bounded `ConcurrencyManager` (global and per-source limits).
- `collectors/rate-limit/` — Per-source request-level `SourceRateLimiter`.
- `collectors/retry/` — Structured error classification and exponential backoff (`Retry-After`-aware).
- `collectors/policies/` — Configurable defaults (`DEFAULT_COLLECTION_CONFIG`), triggers, and metrics contracts.
- `infrastructure/scheduling/` — `ChromeAlarmScheduler` wrapping `browser.alarms` (single centralized alarm `fdc-collection-tick`).
- `collectors/contracts/` — Capability-based `SourceAdapter` interfaces and descriptors.
- `collectors/registry/` — `SourceRegistry` for registration, resolution, duplicate detection, and capability lookup.
- `collectors/adapters/mock/` — Deterministic `MockSourceAdapter` and fixture data.
- `collectors/adapters/cafef/` — Verified RSS 2.0 + JSON-LD `CafefSourceAdapter` (`cafef.vn`).
- `delivery/contracts/` — `DataSink`, `DeliveryBatch`, `DeliveryResult`, and `SinkDeliveryState`.
- `delivery/formatter/` — Deterministic JSON/JSONL formatters for `CollectionEvent`s and record snapshots.
- `delivery/sinks/` — `FileExportSink` implementing `DataSink` via `FileDownloadPort`.
- `delivery/dispatcher/` — `DeliveryDispatcher` coordinating incremental, retry, snapshot, replay, and sink-independent delivery state.
- `infrastructure/delivery/` — `ChromeFileDownloader` using MV3-safe `browser.downloads` API and base64 data URLs.
- `infrastructure/messaging/` — Typed IPC request/response schemas and sender validation.
- `infrastructure/browser/` — Background message router and UI runtime client wrapping WXT `browser`.
- `features/dashboard/` — Reusable UI components and `useSyncExternalStore`-based state.
- `entrypoints/` — Composition root (`background.ts`), Popup, and Side Panel.
- `shared/constants/` — App-wide immutable constants.

## 3. Dependency Rules

- `core/` must never import React, WXT, Dexie, Chrome APIs, `collectors/`, `delivery/`, `persistence/`, `infrastructure/`, `features/`, or `entrypoints/`.
- `persistence/` must never import React, WXT, Chrome APIs, `collectors/`, `delivery/`, `features/`, or `entrypoints/`.
- `collectors/` must never import `delivery/`, React, WXT, Chrome APIs, `features/`, or `entrypoints/`.
- `delivery/` must never import `collectors/`, React, WXT, Chrome APIs, `features/`, or `entrypoints/`.
- UI (`features/`, `entrypoints/popup/`, `entrypoints/sidepanel/`) must never import `collectors/adapters/`, `collectors/registry/`, `delivery/`, or `persistence/`.
- `entrypoints/background.ts` is the Composition Root responsible for wiring dependencies.
- No circular dependencies.
- No Service Locator or heavy DI frameworks; use explicit constructor/factory injection.

## 4. Coding Standards

- TypeScript strict mode (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `exactOptionalPropertyTypes`).
- No `any`, no `@ts-ignore`, no unsafe type assertions, no empty `catch` blocks, no `eslint-disable` comments.
- No comments inside source code files (`.ts`, `.tsx`, `.js`, `.css`). Place architectural notes and docs in `README.md` or `AGENTS.md`.
- No `useEffect` and no `useLayoutEffect`. Use React event handlers, derived state, or `useSyncExternalStore`.
- Follow SRP, DRY, KISS, YAGNI, and explicit module boundaries.
- Prefer deriving TypeScript types from Zod schemas with `z.infer`.

## 5. Naming Conventions

- Files and directories: `kebab-case`.
- Types, interfaces, classes, React components: `PascalCase`.
- Functions, variables, properties: `camelCase`.
- Constants and schema versions: `UPPER_SNAKE_CASE`.
- Zod schemas: `<name>Schema`.

## 6. Data Contract Rules

- Use stable field names, explicit `schemaVersion`, and `null` (not invented defaults) for unknown source values.
- All timestamps must be valid ISO 8601 UTC strings ending in `Z`.
- Distinguish `publishedAt`, `sourceUpdatedAt`, `firstCollectedAt`, and `lastCollectedAt`.
- `metadata` must contain only plain JSON-serializable values.
- Never include credentials, cookies, tokens, passwords, or private account data in `Author`, `RawSourceRecord`, `FinancialRecord`, logs, or errors.
- Never embed export or backend delivery state inside `FinancialRecord`.

## 7. Source Adapter Rules

- Use capability-based interfaces; never force adapters to implement unsupported methods.
- Never use centralized `switch` statements by website inside core or orchestration code.
- Adding a new source must only require implementing an adapter and registering it in the Composition Root.
- Adapters must not access UI, write files, call backend endpoints, manage DB transactions, or create independent schedulers.

## 8. Deterministic Identity & Deduplication Policy (Phase 2+)

Priority for `stableIdentityKey`:
1. Stable `externalId` from the source.
2. Stable `canonicalUrl`.
3. Adapter-provided stable identity key.

Formula:
```text
SHA-256(sourceId + contentType + identityScope + stableIdentityKey)
```

- Same item must always produce the same ID (never random UUIDs or crawl timestamps).
- `contentHash` is independent from record `id`.
- Edited records keep their `id` and increment `version`.
- Same content from two different sources keeps separate provenance and separate IDs.

## 9. Checkpoint Policy (Phase 3+)

- Checkpoints are scoped per `(sourceId, scopeId)`.
- Update checkpoint only after corresponding records are persisted successfully.
- Do not rely solely on timestamps to detect all new items; support overlap reads where needed.
- Never mark catch-up complete if source history cannot cover the gap.

## 10. Event & Delivery Separation

- Operational `SystemEvent`s are separate from durable `CollectionEvent`s.
- `CollectionEvent.recordId` must match `payload.id` and `recordVersion` must match `payload.version`.
- `DeliveryBatch.recordCount` must equal `events.length`.
- Delivery state is tracked per `(eventId, sinkId)`; exporting to file does not mark an event delivered to the Backend.
- `DeliveryResult` must support partial delivery and retryable vs. non-retryable failures.

## 11. Manifest V3 & Security Rules

- Register Chrome/WXT runtime listeners synchronously at top level of `background.ts`.
- Never rely on in-memory state for durable data or assume the Service Worker stays alive.
- Never use infinite loops, persistent `setInterval`, fake WebSockets, or hidden tabs as keep-alives.
- Follow Least Privilege: do not add `<all_urls>`, `cookies`, `webRequest`, `debugger`, `history`, `unlimitedStorage`, or unused `host_permissions`.
- Validate all untrusted runtime messages with Zod and verify `sender`.
- Never bypass CAPTCHAs, rate limits, or authentication.

## 12. Verification Commands

Before completing any task, run:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## 13. Forbidden Changes

- Do not add backend servers, Docker, Kafka, Redis, or AI services unless explicitly scoped.
- Do not introduce source-specific hacks into `core/` or `delivery/`.
- Do not suppress TypeScript or ESLint errors.
- Do not commit, push, or open PRs unless explicitly instructed.
