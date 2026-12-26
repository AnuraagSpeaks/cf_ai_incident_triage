import type { IncidentSessionDO } from "./session-do";

export const LLAMA_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

export interface Env {
  AI: Ai;
  ASSETS: Fetcher;
  INCIDENT_SESSION: DurableObjectNamespace<IncidentSessionDO>;
  TRIAGE_WORKFLOW: Workflow<TriageWorkflowParams>;
}

export type IncidentCategory =
  | "GATEWAY_TIMEOUT"
  | "WEBHOOK_DELIVERY"
  | "IDEMPOTENCY_DUPLICATE"
  | "RECONCILIATION_MISMATCH"
  | "RATE_LIMIT_THROTTLE"
  | "AUTH_SIGNATURE"
  | "UNKNOWN";

export type IncidentSeverity = "P1" | "P2" | "P3";

export interface TriageClassification {
  category: IncidentCategory;
  severity: IncidentSeverity;
  httpStatuses: string[];
  identifiers: {
    transactionIds: string[];
    idempotencyKeys: string[];
    traceIds: string[];
  };
  signals: string[];
  recommendedGuardrails: string[];
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant" | "system";
  content: string;
  workflowId?: string | null;
  createdAt: number;
}

export interface IncidentRecord {
  id: string;
  workflowId: string;
  rawInput: string;
  classification: TriageClassification;
  aiReport: string | null;
  status: "queued" | "running" | "complete" | "failed";
  createdAt: number;
  updatedAt: number;
}

export interface TriageWorkflowParams {
  sessionId: string;
  incidentId: string;
  rawInput: string;
  priorSummary: string;
}

export interface TriageWorkflowOutput {
  incidentId: string;
  classification: TriageClassification;
  aiReport: string;
  completedAt: number;
}
