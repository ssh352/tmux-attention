import { createHash } from "node:crypto";
import { setup } from "./picker.js";
import { marker, markOption, sessionOption, tm, turnOption, updatePane, waitOption } from "./tmux.js";

interface Payload {
  hook_event_name: string;
  session_id?: string;
  agent_id?: string;
  turn_id?: string;
  source?: string;
  tool_name?: string;
  tool_input?: { command?: string };
  tool_use_id?: string;
}

const clear = { [markOption]: null, [waitOption]: null };

function token(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function updateWait(pane: string, session: string, turn: string, ownsTurn: string, payload: Payload) {
  const tool = payload.tool_name ?? "";
  const command = tool === "Bash" ? payload.tool_input?.command ?? null : null;
  // Match the previous Python hook's JSON tuple so an in-flight approval
  // can be cleared after upgrading within an existing tmux session.
  const parts = [tool, command].map(value => JSON.stringify(value).replace(/[\u007f-\uffff]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")));
  const approval = "a" + token("[" + parts.join(", ") + "]");
  const question = "q" + token(payload.tool_use_id ?? "");
  for (;;) {
    const snapshot = tm("display-message", "-p", "-t", pane,
      "#{@pi_attention_codex_session}\t#{@pi_attention_codex_turn}\t#{@pi_attention_codex_wait}");
    const [owner, activeTurn, previous] = snapshot.split("\t");
    if (owner !== session || activeTurn !== turn) return;
    const pending = new Set(previous ? previous.split("_") : []);
    switch (payload.hook_event_name) {
      case "PermissionRequest": pending.add(approval); break;
      case "PreToolUse": pending.add(question); break;
      default: pending.delete(approval); pending.delete(question);
    }
    const waiting = [...pending].sort().join("_");
    if (waiting === previous) return;
    const message = waiting.startsWith("a") ? "Codex approval requested" : "Codex waiting for input";
    const next = waiting ? { ...marker("?", message), [waitOption]: waiting } : clear;
    // Another hook can update the pending set between the read and the write.
    const unchanged = "#{==:#{@pi_attention_codex_wait}," + previous + "}";
    if (updatePane(pane, next, "#{&&:" + ownsTurn + "," + unchanged + "}")) return;
  }
}

export function handle(pane: string, payload: Payload) {
  if (payload.agent_id || !payload.session_id) return;
  const event = payload.hook_event_name;
  const session = token(payload.session_id);
  const ownsSession = "#{==:#{@pi_attention_codex_session}," + session + "}";
  const owner = { [sessionOption]: session, "@pi_attention_pid": String(process.ppid) };
  if (event === "SessionStart") {
    if (payload.source === "compact") return;
    setup();
    updatePane(pane, { ...owner, [turnOption]: null, ...clear });
    return;
  }
  if (event === "SessionEnd") {
    updatePane(pane, { [sessionOption]: null, [turnOption]: null, ...clear }, ownsSession);
    return;
  }
  if (!payload.turn_id) return;
  const turn = token(payload.turn_id);
  if (event === "UserPromptSubmit") {
    if (!tm("show-options", "-pqv", "-t", pane, sessionOption)) setup();
    updatePane(pane, { ...owner, [turnOption]: turn, ...clear },
      "#{||:" + ownsSession + ",#{==:#{@pi_attention_codex_session},}}");
    return;
  }
  const ownsTurn = "#{&&:" + ownsSession + ",#{==:#{@pi_attention_codex_turn}," + turn + "}}";
  switch (event) {
    case "PreToolUse":
      if (payload.tool_name !== "request_user_input") {
        updatePane(pane, clear, "#{&&:" + ownsTurn + ",#{==:#{@pi_attention_mark},✓}}");
        return;
      }
      updateWait(pane, session, turn, ownsTurn, payload);
      break;
    case "PermissionRequest":
    case "PostToolUse":
      updateWait(pane, session, turn, ownsTurn, payload);
      break;
    case "Interrupt":
      updatePane(pane, { [turnOption]: null, ...clear }, ownsTurn);
      break;
    case "Stop":
      updatePane(pane, marker("✓", "Codex finished"), ownsTurn);
  }
}
