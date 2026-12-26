# `cf_ai_incident_triage` — EdgeGuard AI

An AI-powered Payment & API Incident Triage Copilot built on the **Cloudflare Developer Platform** for the Cloudflare engineering assignment.

**Live Demo:** https://cf-ai-incident-triage.ai-incident-triage.workers.dev

## Architecture & Cloudflare Components

| Requirement | Cloudflare Primitive Used | Implementation |
|---|---|---|
| **LLM** | **Workers AI** (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) | Synthesizes root-cause hypotheses, idempotency checks, and mitigation plans (`src/ai.ts`, `src/triage-workflow.ts`) |
| **Workflow / Coordination** | **Cloudflare Workflows** (`WorkflowEntrypoint`) + **Workers** | Durable 3-step triage workflow (`parse-and-classify` → `llama-root-cause-analysis` → `persist-to-durable-object`) with automatic retries (`src/triage-workflow.ts`) |
| **Memory / State** | **Durable Objects with SQLite** (`new_sqlite_classes`) | `IncidentSessionDO` stores rolling chat messages and parsed incident history per session in embedded SQLite (`src/session-do.ts`) |
| **User Input** | **Cloudflare Workers Static Assets** (`public/`) | Responsive light/dark developer chat console with sample incidents, live workflow status polling, and follow-up Q&A (`public/index.html`, `public/app.js`) |

```text
Browser Chat UI (Workers Static Assets)
   │
   ├── POST /api/triage ──► Worker Router ──► TriageWorkflow (3 durable steps)
   │                                              ├─ 1. Redact & classify logs
   │                                              ├─ 2. Workers AI (Llama 3.3)
   │                                              └─ 3. Save report to DO SQLite
   │
   └── POST /api/chat ────► Worker Router ──► IncidentSessionDO (SQLite memory + Llama 3.3)
```

## Security & Reliability Features

- **PCI/Secret Redaction:** `redactSensitiveTokens()` masks card PANs, CVVs, and Bearer tokens before storing payloads in Durable Object SQLite or sending prompts to Workers AI.
- **Deterministic Grounding:** `classifyIncident()` extracts HTTP status codes, transaction IDs, trace IDs, and idempotency keys prior to LLM inference so triage output stays anchored to log facts.
- **Session Memory:** Follow-up chat turns load recent session messages and prior triaged incidents from Durable Object SQLite.

## Local Development & Testing

### Prerequisites
- Node.js 20+
- A Cloudflare account (needed for Workers AI binding and `wrangler deploy`)

### Setup

```bash
npm install
npm test
npm run typecheck
```

### Run Locally

```bash
npx wrangler login
npm run dev
```

Open the local URL printed by Wrangler (typically `http://localhost:8787`), click any **Quick Sample Incident**, and press **Run**.

> Note: Workers AI calls execute against Cloudflare's edge network; make sure you are logged in with `npx wrangler login` (or run `npx wrangler dev --remote` if testing Workflows + AI remotely).

### Deploy to Cloudflare

```bash
npm run deploy
```

## API Endpoints

- `GET /api/health` — Health check & active Workers AI model
- `GET /api/session?sessionId=<id>` — Fetch session messages & incident history from DO SQLite
- `POST /api/triage` — Trigger `TriageWorkflow` (`{ "sessionId": "...", "input": "..." }`)
- `GET /api/workflow/:id` — Poll durable workflow status
- `POST /api/chat` — Conversational follow-up using DO SQLite session memory (`{ "sessionId": "...", "message": "..." }`)
- `POST /api/session/reset` — Clear session memory
