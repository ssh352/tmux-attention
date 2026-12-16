import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { notify } from "./notify.js";
import { setup } from "./picker.js";
import { marker, markOption, paneFromEnv, sessionOption, tm, turnOption, updatePane, waitOption } from "./tmux.js";

interface Payload {
  hook_event_name: string;
  session_id?: string;
  agent_id?: string;
  turn_id?: string;
  transcript_path?: string | null;
  source?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
}

const clear = { [markOption]: null, [waitOption]: null };
const watchOption = "@pi_attention_codex_watch";
const reset = { ...clear, [watchOption]: null };

function token(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function inputToken(input: Record<string, unknown>): string {
  return token(JSON.stringify(input, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value));
}

function approvalKeys(tool: string, raw: Record<string, unknown>) {
  // Codex parses the patch before approval, but posts the original text.
  const input = tool === "apply_patch" && typeof raw.command === "string"
    ? { command: raw.command.trim().replaceAll("\r\n", "\n") } : raw;
  const command = tool === "Bash" ? input.command ?? null : null;
  // Match the tuple the 1.0.0 build wrote, so an approval that is in flight when
  // the package updates can still be cleared here.
  const parts = [tool, command].map(value => JSON.stringify(value)
    .replace(/[\u007f-\uffff]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")));
  const legacy = "a" + token("[" + parts.join(", ") + "]");
  // PermissionRequest has no tool_use_id. Distinguish different arguments,
  // including network targets in the description of the same Bash command.
  const id = tool === "Bash" && Object.keys(input).every(key => key === "command")
    ? legacy : legacy + "." + inputToken(input);
  const parent = tool === "write_stdin" && typeof raw.parent_call_id === "string"
    ? ".p" + token(raw.parent_call_id) : "";
  return { legacy, approval: id + parent };
}

function visibleWaits(value: string): string {
  return value.split("_").filter(id => !id.startsWith("z")).join("_");
}

function updateWait(pane: string, session: string, turn: string, ownsTurn: string, payload: Payload) {
  const tool = payload.tool_name ?? "";
  const { legacy, approval } = approvalKeys(tool, payload.tool_input ?? {});
  const call = token(payload.tool_use_id ?? "");
  const question = "q" + call;
  // MCP uploads can replace paths with file IDs after approval. Remember
  // the original input by call ID without displaying a pending request.
  const original = "z" + call + ".";
  for (;;) {
    const snapshot = tm("display-message", "-p", "-t", pane,
      "#{@pi_attention_codex_session}\t#{@pi_attention_codex_turn}\t#{@pi_attention_codex_wait}");
    const [owner, activeTurn, previous] = snapshot.split("\t");
    if (owner !== session || activeTurn !== turn) return;
    const pending = new Set(previous ? previous.split("_") : []);
    switch (payload.hook_event_name) {
      case "PermissionRequest": pending.add(approval); break;
      case "PreToolUse":
        pending.add(tool === "request_user_input" ? question : original + approval);
        break;
      default:
        pending.delete(question);
        pending.delete(legacy);
        const before = [...pending].find(id => id.startsWith(original));
        if (before) pending.delete(before);
        if (!before || !pending.delete(before.slice(original.length))) pending.delete(approval);
        // One Bash PostToolUse closes all requests for the command. Codex
        // omits their descriptions from the completion payload.
        if (tool === "Bash") {
          for (const id of pending) {
            if (id.startsWith(legacy + ".") || id.endsWith(".p" + call)) pending.delete(id);
          }
        }
    }
    const waiting = [...pending].sort().join("_");
    if (waiting === previous) return;
    const visible = visibleWaits(waiting);
    const next: Record<string, string | null> = { [waitOption]: waiting || null };
    if (visible !== visibleWaits(previous)) {
      const message = visible.startsWith("a") ? "Codex approval requested" : "Codex waiting for input";
      Object.assign(next, visible ? marker("?", message) : { [markOption]: null });
    }
    // Another hook can update the pending set between the read and the write.
    const unchanged = "#{==:#{@pi_attention_codex_wait}," + previous + "}";
    if (updatePane(pane, next, "#{&&:" + ownsTurn + "," + unchanged + "}")) {
      if (payload.hook_event_name === "PermissionRequest") notify("codex-approval", pane);
      return;
    }
  }
}

function owns(session: string, turn: string): string {
  return "#{&&:#{==:#{@pi_attention_codex_session}," + session + "},#{==:#{@pi_attention_codex_turn}," + turn + "}}";
}

// Stop handlers run before Codex decides whether another hook requested a
// continuation. Return immediately so Codex can write the terminal event.
function watchCompletion(pane: string, path: string, session: string, turn: string) {
  // Reuse a recent reader for repeated Stops. A long continuation can
  // replace it before its one-minute deadline.
  const previous = tm("show-options", "-pqv", "-t", pane, watchOption);
  const key = token(session + turn);
  const now = Date.now();
  if (previous.startsWith(key + ".") && now - Number(previous.split(".")[1]) < 30_000) return;
  const watch = key + "." + now;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    return;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    const unchanged = "#{==:#{@pi_attention_codex_watch}," + previous + "}";
    if (!updatePane(pane, { [watchOption]: watch }, "#{&&:" + owns(session, turn) + "," + unchanged + "}")) return;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), session, turn, String(stat.size), watch], {
      detached: true, stdio: ["ignore", "ignore", "ignore", fd],
    });
    child.on("error", () => {});
    child.unref();
  } finally {
    closeSync(fd);
  }
}

async function followTurn(pane: string, session: string, turn: string, offset: number, watch: string) {
  const buffer = Buffer.alloc(64 * 1024);
  const watching = "#{==:#{@pi_attention_codex_watch}," + watch + "}";
  const deadline = Date.now() + 60_000;
  const decoder = new TextDecoder();
  let partial: string | undefined = "";
  while (Date.now() < deadline) {
    const length = readSync(3, buffer, 0, buffer.length, offset);
    if (!length) {
      await delay(150);
      continue;
    }
    offset += length;
    const lines = decoder.decode(buffer.subarray(0, length), { stream: true }).split("\n");
    // Skip oversized tool output without retaining an unbounded JSONL record.
    if (partial === undefined) {
      if (lines.length === 1) continue;
      lines.shift();
    } else {
      lines[0] = partial + lines[0];
    }
    partial = lines.pop()!;
    if (partial.length > 8 * 1024 * 1024) partial = undefined;
    for (const line of lines) {
      if (!/task_complete|turn_complete|turn_aborted/.test(line)) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      const event = record?.payload;
      if (record?.type !== "event_msg" || typeof event?.turn_id !== "string" || token(event.turn_id) !== turn) continue;
      if (!["task_complete", "turn_complete", "turn_aborted"].includes(event.type)) continue;
      const success = event.type !== "turn_aborted" && !event.error;
      const result = success ? marker("✓", "Codex finished") : clear;
      const applied = updatePane(pane, { ...reset, ...result, [turnOption]: null },
        "#{&&:" + watching + "," + owns(session, turn) + "}");
      // A one-shot Codex session can exit before we read the final record.
      // Consume its watch once without restoring a badge for a dead process.
      const ended = !applied && updatePane(pane, { [watchOption]: null },
        "#{&&:" + watching + ",#{==:#{@pi_attention_codex_session},}}");
      if (success && (applied || ended)) notify("codex-finished", pane);
      return;
    }
  }
  updatePane(pane, { [watchOption]: null }, watching);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pane = paneFromEnv();
  const [, , session, turn, offset, watch] = process.argv;
  if (pane && session && turn && offset && watch) {
    await followTurn(pane, session, turn, Number(offset), watch).catch(() => {});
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
    updatePane(pane, { ...owner, [turnOption]: null, ...reset });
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
    updatePane(pane, { ...owner, [turnOption]: turn, ...reset },
      "#{||:" + ownsSession + ",#{==:#{@pi_attention_codex_session},}}");
    return;
  }
  const ownsTurn = owns(session, turn);
  switch (event) {
    case "PreToolUse":
      if (payload.tool_name !== "request_user_input" && !(payload.tool_name?.startsWith("mcp__") && payload.tool_use_id)) return;
      updateWait(pane, session, turn, ownsTurn, payload);
      break;
    case "PermissionRequest":
    case "PostToolUse":
      updateWait(pane, session, turn, ownsTurn, payload);
      break;
    case "Interrupt":
      updatePane(pane, { [turnOption]: null, ...reset }, ownsTurn);
      break;
    case "Stop":
      if (updatePane(pane, clear, ownsTurn) && payload.transcript_path) {
        watchCompletion(pane, payload.transcript_path, session, turn);
      }
  }
}
