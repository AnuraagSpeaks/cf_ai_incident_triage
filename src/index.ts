import { classifyIncident } from "./classifier";
import { IncidentSessionDO } from "./session-do";
import { TriageWorkflow } from "./triage-workflow";
import type { Env } from "./types";

export { IncidentSessionDO, TriageWorkflow };

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function getSessionId(request: Request, bodySessionId?: unknown): string {
  if (typeof bodySessionId === "string" && bodySessionId.trim().length > 0) {
    return bodySessionId.trim().slice(0, 64);
  }
  const url = new URL(request.url);
  const querySession = url.searchParams.get("sessionId");
  if (querySession && querySession.trim().length > 0) {
    return querySession.trim().slice(0, 64);
  }
  return "default-session";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "cf-ai-incident-triage",
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      });
    }

    if (pathname === "/api/session" && request.method === "GET") {
      const sessionId = getSessionId(request);
      const stub = env.INCIDENT_SESSION.get(
        env.INCIDENT_SESSION.idFromName(sessionId),
      );
      const state = await stub.getState();
      return jsonResponse({ sessionId, ...state });
    }

    if (pathname === "/api/session/reset" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        sessionId?: string;
      };
      const sessionId = getSessionId(request, body.sessionId);
      const stub = env.INCIDENT_SESSION.get(
        env.INCIDENT_SESSION.idFromName(sessionId),
      );
      await stub.resetSession();
      return jsonResponse({ ok: true, sessionId });
    }

    if (pathname === "/api/triage" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        sessionId?: string;
        input?: string;
      } | null;

      if (!body || typeof body.input !== "string" || body.input.trim().length === 0) {
        return jsonResponse({ error: "Incident payload 'input' is required." }, 400);
      }

      const rawInput = body.input.trim().slice(0, 12000);
      const sessionId = getSessionId(request, body.sessionId);
      const incidentId = `inc_${crypto.randomUUID().slice(0, 8)}`;
      const classification = classifyIncident(rawInput);

      const stub = env.INCIDENT_SESSION.get(
        env.INCIDENT_SESSION.idFromName(sessionId),
      );
      const priorSummary = await stub.buildPriorSummary();

      const instance = await env.TRIAGE_WORKFLOW.create({
        params: {
          sessionId,
          incidentId,
          rawInput,
          priorSummary,
        },
      });

      await stub.recordTriageStart(
        incidentId,
        instance.id,
        rawInput,
        classification,
      );

      return jsonResponse(
        {
          incidentId,
          workflowId: instance.id,
          classification,
          status: "running",
        },
        202,
      );
    }

    if (pathname.startsWith("/api/workflow/") && request.method === "GET") {
      const workflowId = pathname.slice("/api/workflow/".length).trim();
      if (!workflowId) {
        return jsonResponse({ error: "Missing workflow ID." }, 400);
      }
      const instance = await env.TRIAGE_WORKFLOW.get(workflowId);
      const status = await instance.status();
      return jsonResponse({ workflowId, ...status });
    }

    if (pathname === "/api/chat" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        sessionId?: string;
        message?: string;
      } | null;

      if (!body || typeof body.message !== "string" || body.message.trim().length === 0) {
        return jsonResponse({ error: "Chat 'message' is required." }, 400);
      }

      const sessionId = getSessionId(request, body.sessionId);
      const stub = env.INCIDENT_SESSION.get(
        env.INCIDENT_SESSION.idFromName(sessionId),
      );
      const result = await stub.chatWithMemory(body.message.trim().slice(0, 6000));
      return jsonResponse({ sessionId, ...result });
    }

    // Serve static chat UI assets from ./public
    return env.ASSETS.fetch(request);
  },
};
