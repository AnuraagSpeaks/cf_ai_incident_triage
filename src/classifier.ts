import type {
  IncidentCategory,
  IncidentSeverity,
  TriageClassification,
} from "./types";

interface CategoryRule {
  category: IncidentCategory;
  severity: IncidentSeverity;
  patterns: RegExp[];
  guardrails: string[];
}

const CATEGORY_RULES: CategoryRule[] = [
  {
    category: "IDEMPOTENCY_DUPLICATE",
    severity: "P1",
    patterns: [
      /duplicate\s*(charge|debit|payment|refund|txn)/i,
      /idempotency/i,
      /double\s*(debit|charge)/i,
      /unique\s*constraint/i,
    ],
    guardrails: [
      "Enforce UUID Idempotency-Key header with Redis NX lock + DB UNIQUE constraint.",
      "Return cached terminal response on replay instead of re-invoking upstream PSP.",
    ],
  },
  {
    category: "GATEWAY_TIMEOUT",
    severity: "P1",
    patterns: [
      /504\b/,
      /502\b/,
      /ETIMEDOUT/i,
      /gateway\s*timeout/i,
      /read\s*timed\s*out/i,
      /circuit\s*breaker/i,
      /connection\s*pool/i,
    ],
    guardrails: [
      "Enable circuit breaker (failure-rate threshold + slow-call duration threshold).",
      "Trigger fallback routing to secondary bank/PSP and schedule async status poll.",
    ],
  },
  {
    category: "WEBHOOK_DELIVERY",
    severity: "P2",
    patterns: [
      /webhook/i,
      /callback/i,
      /signature\s*(invalid|mismatch)/i,
      /hmac/i,
      /dlq|dead[\s-]letter/i,
    ],
    guardrails: [
      "Verify HMAC-SHA256 / JOSE signature on raw payload before state mutation.",
      "Dispatch webhook deliveries via Kafka with exponential backoff + jitter and DLQ.",
    ],
  },
  {
    category: "RECONCILIATION_MISMATCH",
    severity: "P1",
    patterns: [
      /reconcil/i,
      /settlement/i,
      /mismatch/i,
      /mis\s*file/i,
      /pending\s*(state|txn)/i,
    ],
    guardrails: [
      "Cross-check internal append-only ledger against upstream status API and bank MIS.",
      "Hold payout settlement and trigger automated compensatory refund/state sync.",
    ],
  },
  {
    category: "RATE_LIMIT_THROTTLE",
    severity: "P2",
    patterns: [/429\b/, /rate[\s-]*limit/i, /throttl/i, /too many requests/i],
    guardrails: [
      "Apply Redis token-bucket rate limiter per merchant/PSP upstream quota.",
      "Honor Retry-After headers and decouple burst traffic via Kafka partitions.",
    ],
  },
  {
    category: "AUTH_SIGNATURE",
    severity: "P2",
    patterns: [/401\b/, /403\b/, /unauthorized/i, /jwt|token\s*expired/i],
    guardrails: [
      "Check key rotation / KMS secret alignment and mTLS certificate expiry.",
      "Do not retry 401/403 blindly; alert on credential drift immediately.",
    ],
  },
];

function uniqueMatches(input: string, regex: RegExp, limit = 5): string[] {
  const matches = input.match(regex) ?? [];
  return Array.from(new Set(matches)).slice(0, limit);
}

/**
 * Deterministically parses HTTP status codes, payment identifiers, and incident
 * signals before LLM analysis so Workers AI receives grounded structured context.
 */
export function classifyIncident(rawInput: string): TriageClassification {
  const text = rawInput.trim();

  const httpStatuses = uniqueMatches(text, /\b(4\d{2}|5\d{2})\b/g, 6);
  const transactionIds = uniqueMatches(
    text,
    /\b(?:txn|pay|ord|ref|pi|ch)_[A-Za-z0-9_-]{4,32}\b/gi,
    5,
  );
  const idempotencyKeys = uniqueMatches(
    text,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
    5,
  );
  const traceIds = uniqueMatches(
    text,
    /\b(?:trace|req|corr)[_-]?(?:id)?[=:\s]+([A-Za-z0-9_-]{6,40})/gi,
    5,
  );

  let matchedRule: CategoryRule | undefined;
  const signals: string[] = [];

  for (const rule of CATEGORY_RULES) {
    const ruleHits = rule.patterns.filter((pattern) => pattern.test(text));
    if (ruleHits.length > 0) {
      signals.push(`${rule.category} (${ruleHits.length} signal match)`);
      if (!matchedRule) {
        matchedRule = rule;
      }
    }
  }

  if (httpStatuses.length > 0) {
    signals.push(`HTTP codes: ${httpStatuses.join(", ")}`);
  }

  return {
    category: matchedRule?.category ?? "UNKNOWN",
    severity: matchedRule?.severity ?? (httpStatuses.some((s) => s.startsWith("5")) ? "P1" : "P3"),
    httpStatuses,
    identifiers: {
      transactionIds,
      idempotencyKeys,
      traceIds,
    },
    signals,
    recommendedGuardrails:
      matchedRule?.guardrails ?? [
        "Correlate trace_id across gateway, core ledger, and upstream PSP logs.",
        "Verify transaction state idempotency before initiating any manual retry.",
      ],
  };
}

/**
 * Redacts common sensitive payment fields (card PANs, CVV, bearer tokens)
 * before storing logs in Durable Object SQLite or sending them to Workers AI.
 */
export function redactSensitiveTokens(input: string): string {
  return input
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, "[REDACTED_PAN]")
    .replace(/\b(cvv|cvc)\s*[:=]\s*\d{3,4}\b/gi, "$1=[REDACTED]")
    .replace(/(bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED_TOKEN]");
}
