import { describe, expect, it } from "vitest";
import { classifyIncident, redactSensitiveTokens } from "../src/classifier";

describe("classifyIncident", () => {
  it("detects gateway timeout storms as P1 with HTTP status and trace IDs", () => {
    const result = classifyIncident(
      "ERROR trace_id=tr_9911aa Upstream PSP 504 Gateway Timeout txn_id=txn_123456",
    );
    expect(result.category).toBe("GATEWAY_TIMEOUT");
    expect(result.severity).toBe("P1");
    expect(result.httpStatuses).toContain("504");
    expect(result.identifiers.transactionIds).toContain("txn_123456");
  });

  it("detects duplicate charge / idempotency issues as P1", () => {
    const result = classifyIncident(
      "WARN possible duplicate charge without Idempotency-Key on retry",
    );
    expect(result.category).toBe("IDEMPOTENCY_DUPLICATE");
    expect(result.severity).toBe("P1");
  });

  it("detects reconciliation mismatches", () => {
    const result = classifyIncident(
      "ALERT Daily MIS settlement mismatch: 19 txns PENDING >45m",
    );
    expect(result.category).toBe("RECONCILIATION_MISMATCH");
    expect(result.severity).toBe("P1");
  });
});

describe("redactSensitiveTokens", () => {
  it("redacts card PANs, CVVs, and bearer tokens", () => {
    const input =
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.xyz card=4111-1111-1111-1111 cvv=123";
    const redacted = redactSensitiveTokens(input);
    expect(redacted).not.toContain("4111-1111-1111-1111");
    expect(redacted).not.toContain("123");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redacted).toContain("[REDACTED_PAN]");
    expect(redacted).toContain("[REDACTED_TOKEN]");
  });
});
