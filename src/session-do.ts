import { DurableObject } from "cloudflare:workers";
import { runLlamaInference, type ChatTurnInput } from "./ai";
import { redactSensitiveTokens } from "./classifier";
import type {
  ChatMessage,
  Env,
  IncidentRecord,
  TriageClassification,
} from "./types";

const SYSTEM_PROMPT = `You are EdgeGuard, a senior Payments & Distributed Systems Incident Copilot running on Cloudflare Workers AI.
Help engineers triage API, payment gateway, webhook, idempotency, rate-limiting, and reconciliation incidents.
Be concise, concrete, and structured:
- Identify the likely root cause and blast radius
- Flag any idempotency / double-charge / data-consistency risks before retrying
- Give immediate mitigation steps (circuit breaker, fallback routing, replay/DLQ, ledger verification)
- Reference prior incidents or messages from the current session when relevant.`;

export class IncidentSessionDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          workflow_id TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS incidents (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          raw_input TEXT NOT NULL,
          classification_json TEXT NOT NULL,
          ai_report TEXT,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    });
  }

  getState(): { messages: ChatMessage[]; incidents: IncidentRecord[] } {
    const messageRows = this.ctx.storage.sql
      .exec(
        `SELECT id, role, content, workflow_id, created_at
         FROM messages
         ORDER BY id ASC
         LIMIT 100`,
      )
      .toArray();

    const incidentRows = this.ctx.storage.sql
      .exec(
        `SELECT id, workflow_id, raw_input, classification_json, ai_report, status, created_at, updated_at
         FROM incidents
         ORDER BY created_at DESC
         LIMIT 25`,
      )
      .toArray();

    const messages: ChatMessage[] = messageRows.map((row) => ({
      id: Number(row.id),
      role: row.role as ChatMessage["role"],
      content: String(row.content),
      workflowId: row.workflow_id ? String(row.workflow_id) : null,
      createdAt: Number(row.created_at),
    }));

    const incidents: IncidentRecord[] = incidentRows.map((row) => ({
      id: String(row.id),
      workflowId: String(row.workflow_id),
      rawInput: String(row.raw_input),
      classification: JSON.parse(
        String(row.classification_json),
      ) as TriageClassification,
      aiReport: row.ai_report ? String(row.ai_report) : null,
      status: row.status as IncidentRecord["status"],
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }));

    return { messages, incidents };
  }

  buildPriorSummary(): string {
    const recentIncidents = this.ctx.storage.sql
      .exec(
        `SELECT id, classification_json, status
         FROM incidents
         ORDER BY created_at DESC
         LIMIT 5`,
      )
      .toArray();

    if (recentIncidents.length === 0) {
      return "No prior incidents in this session.";
    }

    return recentIncidents
      .map((row) => {
        const cls = JSON.parse(
          String(row.classification_json),
        ) as TriageClassification;
        return `- Incident ${row.id}: ${cls.category} (${cls.severity}), HTTP [${cls.httpStatuses.join(", ") || "none"}], status=${row.status}`;
      })
      .join("\n");
  }

  recordTriageStart(
    incidentId: string,
    workflowId: string,
    rawInput: string,
    classification: TriageClassification,
  ): void {
    const now = Date.now();
    const safeInput = redactSensitiveTokens(rawInput);

    this.ctx.storage.sql.exec(
      `INSERT INTO incidents (id, workflow_id, raw_input, classification_json, ai_report, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, 'running', ?, ?)`,
      incidentId,
      workflowId,
      safeInput,
      JSON.stringify(classification),
      now,
      now,
    );

    this.ctx.storage.sql.exec(
      `INSERT INTO messages (role, content, workflow_id, created_at)
       VALUES ('user', ?, ?, ?)`,
      safeInput,
      workflowId,
      now,
    );
  }

  saveTriageResult(
    incidentId: string,
    workflowId: string,
    classification: TriageClassification,
    aiReport: string,
  ): void {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `UPDATE incidents
       SET classification_json = ?, ai_report = ?, status = 'complete', updated_at = ?
       WHERE id = ?`,
      JSON.stringify(classification),
      aiReport,
      now,
      incidentId,
    );

    this.ctx.storage.sql.exec(
      `INSERT INTO messages (role, content, workflow_id, created_at)
       VALUES ('assistant', ?, ?, ?)`,
      aiReport,
      workflowId,
      now,
    );
  }

  markTriageFailed(incidentId: string, workflowId: string, reason: string): void {
    const now = Date.now();
    const msg = `Triage workflow ${workflowId} failed: ${reason}`;
    this.ctx.storage.sql.exec(
      `UPDATE incidents SET status = 'failed', ai_report = ?, updated_at = ? WHERE id = ?`,
      msg,
      now,
      incidentId,
    );
    this.ctx.storage.sql.exec(
      `INSERT INTO messages (role, content, workflow_id, created_at)
       VALUES ('assistant', ?, ?, ?)`,
      msg,
      workflowId,
      now,
    );
  }

  async chatWithMemory(userText: string): Promise<{ reply: string; message: ChatMessage }> {
    const now = Date.now();
    const safeUserText = redactSensitiveTokens(userText.trim());

    this.ctx.storage.sql.exec(
      `INSERT INTO messages (role, content, workflow_id, created_at)
       VALUES ('user', ?, NULL, ?)`,
      safeUserText,
      now,
    );

    const historyRows = this.ctx.storage.sql
      .exec(
        `SELECT role, content FROM messages ORDER BY id DESC LIMIT 12`,
      )
      .toArray()
      .reverse();

    const priorSummary = this.buildPriorSummary();
    const messages: ChatTurnInput[] = [
      {
        role: "system",
        content: `${SYSTEM_PROMPT}\n\nSession Incident Memory:\n${priorSummary}`,
      },
      ...historyRows.map((row) => ({
        role: row.role as ChatTurnInput["role"],
        content: String(row.content),
      })),
    ];

    let reply: string;
    try {
      reply = await runLlamaInference(this.env.AI, messages, 800);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      reply = `Workers AI call could not complete (${detail}). Note: local 'wrangler dev' requires Cloudflare login or '--remote' for Workers AI inference.`;
    }

    const replyTs = Date.now();
    const insertResult = this.ctx.storage.sql.exec(
      `INSERT INTO messages (role, content, workflow_id, created_at)
       VALUES ('assistant', ?, NULL, ?) RETURNING id`,
      reply,
      replyTs,
    );
    const insertedRows = insertResult.toArray();
    const replyId = insertedRows.length > 0 ? Number(insertedRows[0].id) : replyTs;

    return {
      reply,
      message: {
        id: replyId,
        role: "assistant",
        content: reply,
        workflowId: null,
        createdAt: replyTs,
      },
    };
  }

  resetSession(): void {
    this.ctx.storage.sql.exec(`DELETE FROM messages; DELETE FROM incidents;`);
  }
}
