const SAMPLE_INCIDENTS = {
  timeout: `[2026-12-26T12:41:09Z] ERROR payment-engine-go trace_id=tr_98ab12fc txn_id=txn_7721901a
Upstream PSP gateway (HDFC_UPI_GW) returned HTTP 504 Gateway Timeout after 12000ms.
Active connection pool at 98/100 threads. 142 consecutive timeouts in 60s.
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000`,

  duplicate: `[2026-12-26T12:44:50Z] WARN refund-service-java trace_id=tr_4410cd9e
Client retried POST /v1/refunds for txn_881209bc after socket timeout.
Possible duplicate charge / double debit reported on merchant ledger.
No Idempotency-Key header present on retry request.`,

  reconcile: `[2026-12-26T12:48:12Z] ALERT settlement-reconciler-py
Daily MIS settlement mismatch for batch_20261226:
19 transactions marked PENDING in internal MySQL ledger for >45 mins,
but settled in bank MIS file (total delta INR 1,42,800). Webhook callbacks missing.`,
};

const sessionInput = document.getElementById("session-id-input");
const switchSessionBtn = document.getElementById("switch-session-btn");
const resetSessionBtn = document.getElementById("reset-session-btn");
const messagesEl = document.getElementById("messages");
const incidentListEl = document.getElementById("incident-list");
const workflowBannerEl = document.getElementById("workflow-banner");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const sendButton = document.getElementById("send-button");

let isBusy = false;

function getSessionId() {
  return sessionInput.value.trim() || "default-session";
}

function getSelectedMode() {
  const selected = chatForm.querySelector('input[name="mode"]:checked');
  return selected ? selected.value : "triage";
}

function setMode(mode) {
  const target = chatForm.querySelector(`input[name="mode"][value="${mode}"]`);
  if (target) {
    target.checked = true;
  }
}

function setBusy(busy) {
  isBusy = busy;
  sendButton.disabled = busy;
  sendButton.textContent = busy ? "Working..." : "Run";
}

function showBanner(text) {
  workflowBannerEl.textContent = text;
  workflowBannerEl.classList.remove("hidden");
}

function hideBanner() {
  workflowBannerEl.classList.add("hidden");
  workflowBannerEl.textContent = "";
}

/**
 * Safely renders plain text and fenced code blocks without innerHTML.
 */
function appendFormattedBody(container, text) {
  const segments = text.split(/```(?:[a-zA-Z0-9_-]+)?\n?([\s\S]*?)```/g);
  for (let i = 0; i < segments.length; i += 1) {
    const part = segments[i];
    if (!part) continue;
    if (i % 2 === 1) {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = part.trim();
      pre.appendChild(code);
      container.appendChild(pre);
    } else {
      const p = document.createElement("div");
      p.textContent = part.trim();
      container.appendChild(p);
    }
  }
}

function renderMessages(messages) {
  messagesEl.replaceChildren();

  if (messages.length === 0) {
    const empty = document.createElement("article");
    empty.className = "message assistant";
    const header = document.createElement("div");
    header.className = "message-header";
    header.textContent = "EdgeGuard Ready";
    const body = document.createElement("div");
    body.textContent =
      "Paste a payment gateway log, webhook failure, or reconciliation mismatch (or click a sample incident on the left) to start a durable Cloudflare Workflow triage powered by Llama 3.3 and Durable Object SQLite memory.";
    empty.append(header, body);
    messagesEl.appendChild(empty);
    return;
  }

  for (const msg of messages) {
    const card = document.createElement("article");
    card.className = `message ${msg.role}`;

    const header = document.createElement("div");
    header.className = "message-header";
    const label = msg.role === "user" ? "Engineer" : "EdgeGuard (Llama 3.3)";
    header.textContent = msg.workflowId
      ? `${label} • Workflow ${msg.workflowId.slice(0, 8)}`
      : label;

    const body = document.createElement("div");
    appendFormattedBody(body, msg.content);

    card.append(header, body);
    messagesEl.appendChild(card);
  }

  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderIncidents(incidents) {
  incidentListEl.replaceChildren();

  if (incidents.length === 0) {
    const li = document.createElement("li");
    li.className = "muted-hint";
    li.textContent = "No triaged incidents in this session yet.";
    incidentListEl.appendChild(li);
    return;
  }

  for (const inc of incidents) {
    const li = document.createElement("li");
    li.className = "incident-card";

    const meta = document.createElement("div");
    meta.className = "incident-meta";

    const title = document.createElement("span");
    title.textContent = `${inc.classification.severity} • ${inc.classification.category}`;

    const statusBadge = document.createElement("span");
    statusBadge.className = "badge";
    statusBadge.textContent = inc.status;

    meta.append(title, statusBadge);

    const detail = document.createElement("div");
    detail.className = "muted-hint";
    detail.textContent = inc.rawInput.slice(0, 95) + (inc.rawInput.length > 95 ? "..." : "");

    li.append(meta, detail);
    incidentListEl.appendChild(li);
  }
}

async function loadSession() {
  const sessionId = encodeURIComponent(getSessionId());
  const res = await fetch(`/api/session?sessionId=${sessionId}`);
  if (!res.ok) {
    throw new Error(`Failed to load session (${res.status})`);
  }
  const data = await res.json();
  renderMessages(data.messages || []);
  renderIncidents(data.incidents || []);
}

async function pollWorkflowUntilDone(workflowId) {
  const maxAttempts = 45;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await fetch(`/api/workflow/${encodeURIComponent(workflowId)}`);
    if (!res.ok) {
      throw new Error(`Workflow status error (${res.status})`);
    }
    const statusData = await res.json();
    const state = statusData.status || "running";
    showBanner(`Durable Workflow ${workflowId.slice(0, 8)} status: ${state} (check ${attempt}/${maxAttempts})`);

    if (state === "complete" || state === "errored" || state === "terminated") {
      await loadSession();
      if (state === "complete") {
        setMode("chat");
      }
      setTimeout(hideBanner, 3000);
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  showBanner("Workflow is still running in the background; click Load to refresh.");
}

async function handleSubmit(event) {
  event.preventDefault();
  if (isBusy) return;

  const text = chatInput.value.trim();
  if (!text) return;

  const sessionId = getSessionId();
  const mode = getSelectedMode();
  setBusy(true);

  try {
    if (mode === "triage") {
      showBanner("Starting durable Cloudflare Workflow (parse -> Llama 3.3 -> DO SQLite)...");
      const res = await fetch("/api/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, input: text }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Triage failed");
      }
      chatInput.value = "";
      await loadSession();
      await pollWorkflowUntilDone(data.workflowId);
    } else {
      showBanner("Querying Durable Object session memory + Llama 3.3...");
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, message: text }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Chat failed");
      }
      chatInput.value = "";
      await loadSession();
      hideBanner();
    }
  } catch (err) {
    showBanner(`Error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    setBusy(false);
    chatInput.focus();
  }
}

// IME-safe Enter-to-submit per modern web guidance (supports Safari & CJK IME)
chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    chatForm.requestSubmit();
  }
});

chatForm.addEventListener("submit", handleSubmit);

switchSessionBtn.addEventListener("click", () => {
  loadSession().catch((err) => showBanner(String(err)));
});

resetSessionBtn.addEventListener("click", async () => {
  const res = await fetch("/api/session/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: getSessionId() }),
  });
  if (res.ok) {
    await loadSession();
    setMode("triage");
    showBanner("Session SQLite memory cleared.");
    setTimeout(hideBanner, 2500);
  }
});

document.querySelectorAll(".sample-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.getAttribute("data-sample");
    if (key && SAMPLE_INCIDENTS[key]) {
      chatInput.value = SAMPLE_INCIDENTS[key];
      setMode("triage");
      chatInput.focus();
    }
  });
});

loadSession().catch((err) => showBanner(String(err)));
