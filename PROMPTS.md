# AI-Assisted Development Prompt History (`PROMPTS.md`)

This project was designed and built using AI-assisted engineering workflows. Per Cloudflare's assignment instructions, the prompts used across architecture, implementation, UI best practices, and testing are documented below.

---

### Prompt 1 — Architecture & Requirements Mapping
> Design a Cloudflare-native AI-powered application (`cf_ai_incident_triage`) tailored to payment gateway and distributed backend incident triage that uses:
> 1. Llama 3.3 (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) on Cloudflare Workers AI
> 2. Cloudflare Workflows (`WorkflowEntrypoint`) for durable multi-step orchestration
> 3. SQLite-backed Durable Objects (`new_sqlite_classes`) for per-session memory and incident history
> 4. Cloudflare Workers Static Assets for an interactive chat UI

### Prompt 2 — Deterministic Parsing & PCI Redaction
> Implement `src/classifier.ts` to deterministically classify payment incident logs (`GATEWAY_TIMEOUT`, `IDEMPOTENCY_DUPLICATE`, `WEBHOOK_DELIVERY`, `RECONCILIATION_MISMATCH`, `RATE_LIMIT_THROTTLE`, `AUTH_SIGNATURE`), extract HTTP status codes, transaction IDs, UUID idempotency keys, and trace IDs, and redact sensitive card PANs, CVVs, and bearer tokens before persisting state or calling Workers AI.

### Prompt 3 — Durable Object SQLite Memory & Workflow Entrypoint
> Implement `IncidentSessionDO` using `this.ctx.storage.sql.exec(...)` with `messages` and `incidents` tables, RPC methods for recording workflow starts, saving triage reports, and running follow-up Q&A with rolling SQLite session memory. Implement `TriageWorkflow extends WorkflowEntrypoint` with 3 durable `step.do` steps (classify/redact, Workers AI Llama 3.3 root-cause analysis with exponential retry, and persistence to `IncidentSessionDO`).

### Prompt 4 — Accessible Light/Dark Chat UI
> Build a zero-dependency chat UI in `public/` served via the Workers `ASSETS` binding:
> - Support automatic light/dark themes (`color-scheme: light dark`, `light-dark()` with `prefers-color-scheme` fallbacks)
> - Implement IME-safe Enter-to-submit (`event.isComposing || event.keyCode === 229`) alongside an explicit submit button and accessible `<label>`s
> - Render LLM responses safely via DOM nodes (`createElement` + `textContent`) without `innerHTML`
> - Add 1-click sample payment incidents and live workflow status polling

### Prompt 5 — Unit Tests & Verification
> Write Vitest unit tests in `test/classifier.test.ts` covering incident classification and sensitive-token redaction, then verify `tsc --noEmit` and `vitest run`.
