import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { runLlamaInference } from "./ai";
import { classifyIncident, redactSensitiveTokens } from "./classifier";
import type { Env, TriageWorkflowOutput, TriageWorkflowParams } from "./types";

export class TriageWorkflow extends WorkflowEntrypoint<Env, TriageWorkflowParams> {
  async run(
    event: WorkflowEvent<TriageWorkflowParams>,
    step: WorkflowStep,
  ): Promise<TriageWorkflowOutput> {
    const { sessionId, incidentId, rawInput, priorSummary } = event.payload;

    // Step 1: Redact sensitive tokens & deterministically classify incident signals
    const parsed = await step.do("parse-and-classify", async () => {
      const sanitizedInput = redactSensitiveTokens(rawInput);
      const classification = classifyIncident(sanitizedInput);
      return { sanitizedInput, classification };
    });

    // Step 2: Run Llama 3.3 on Workers AI with grounded classification + DO memory
    const aiReport = await step.do(
      "llama-root-cause-analysis",
      {
        retries: { limit: 2, delay: "2 seconds", backoff: "exponential" },
      },
      async () => {
        const systemPrompt = `You are a Staff Payments & Distributed Systems Reliability Copilot on Cloudflare.
Given a parsed incident payload, deterministic classification, and prior session memory, produce a crisp, actionable triage report using these exact section headings:
1. Summary & Severity
2. Root Cause Hypothesis
3. Idempotency & Data-Consistency Check
4. Immediate Mitigation Steps
5. Follow-up Verification Query / Guardrail`;

        const userPrompt = `Session Memory:
${priorSummary}

Deterministic Classification:
- Category: ${parsed.classification.category}
- Severity: ${parsed.classification.severity}
- HTTP Statuses: ${parsed.classification.httpStatuses.join(", ") || "None detected"}
- Signals: ${parsed.classification.signals.join("; ") || "General error"}
- Recommended Guardrails: ${parsed.classification.recommendedGuardrails.join(" | ")}

Incident Payload:
${parsed.sanitizedInput}`;

        try {
          return await runLlamaInference(
            this.env.AI,
            [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            900,
          );
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          return [
            `1. Summary & Severity: ${parsed.classification.category} (${parsed.classification.severity})`,
            `2. Root Cause Hypothesis: Signals detected: ${parsed.classification.signals.join(", ") || "see raw payload"}.`,
            `3. Idempotency & Data-Consistency Check: Verify transaction/idempotency keys before any replay.`,
            `4. Immediate Mitigation Steps:\n- ${parsed.classification.recommendedGuardrails.join("\n- ")}`,
            `5. Follow-up Note: Workers AI inference returned an error (${detail}). Run with Cloudflare authentication / remote AI binding for full Llama 3.3 synthesis.`,
          ].join("\n\n");
        }
      },
    );

    // Step 3: Persist structured triage report back into the session's SQLite Durable Object
    const completedAt = await step.do("persist-to-durable-object", async () => {
      const id = this.env.INCIDENT_SESSION.idFromName(sessionId);
      const stub = this.env.INCIDENT_SESSION.get(id);
      await stub.saveTriageResult(
        incidentId,
        event.instanceId,
        parsed.classification,
        aiReport,
      );
      return Date.now();
    });

    return {
      incidentId,
      classification: parsed.classification,
      aiReport,
      completedAt,
    };
  }
}
