# Financial Data Collector

Chrome Extension (Manifest V3) built with **WXT**, **React**, **TypeScript**, and **Zod** to collect, normalize, store locally, and eventually distribute financial and social data from multiple sources.

> **Phase 1 Status:** This repository currently contains only the **Project Foundation, Architecture & Contracts**. No real websites are crawled, no persistent database is implemented, and no data is sent to any backend.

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
