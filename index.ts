import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { notify } from "./notify.js";
import { setup } from "./picker.js";
import { marker, markOption, paneFromEnv, sessionOption, updatePane } from "./tmux.js";

export default function (pi: ExtensionAPI) {
  const pane = paneFromEnv();
  if (!pane) return;
  const owner = String(process.pid);
  let active = false;
  const prompts = new Map<string, number>();
  const badges = new Map<string, string>();
  let result: { symbol: "✓" | "!"; label: string } | undefined;
  let endedNormally = false;

  // Pi dispatches each event independently. An earlier async extension can
  // delay an end past the next start, or even deliver an end before its start.
  function countPrompt(key: string, delta: number) {
    const count = (prompts.get(key) ?? 0) + delta;
    if (count) prompts.set(key, count);
    else prompts.delete(key);
    return count;
  }

  function clear() {
    badges.clear();
    if (active) updatePane(pane!, { [markOption]: null }, "#{==:#{@pi_attention_pid}," + owner + "}");
  }

  function mark(symbol: "?" | "!" | "✓", label: string, announce = false) {
    if (!active) return;
    if (symbol !== "?") badges.clear();
    if (!updatePane(pane!, { "@pi_attention_pid": owner, ...marker(symbol, label) })) return;
    if (announce) notify("pi-finished", pane!);
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    setup();
    // A previous process may have exited without clearing its badge.
    updatePane(pane, { [sessionOption]: null, [markOption]: null, "@pi_attention_codex_watch": null });
    badges.clear();
    endedNormally = false;
    result = undefined;
    active = true;
  });
  pi.on("agent_start", () => {
    endedNormally = false;
    result = undefined;
    clear();
  });
  pi.on("agent_end", event => {
    // Pi before 0.87 has no agent_before_settle. Preserve the badge on a
    // normal response, but don't announce an unconfirmed settlement.
    const last = event.messages.at(-1);
    endedNormally = last?.role === "assistant" && last.stopReason === "stop";
  });
  pi.on("ui_prompt_start", (event, ctx) => {
    // An earlier session_start handler may open a panel before we activate.
    const key = event.kind + ":" + (event.title ?? "");
    if (countPrompt(key, 1) <= 0 || !active) return;
    // Pi also emits prompt events for manually opened dashboards.
    if (event.kind === "custom" && ctx.isIdle()) return;
    const label = event.title?.trim() || "Waiting for input";
    badges.delete(key);
    badges.set(key, label);
    mark("?", label);
  });
  pi.on("ui_prompt_end", event => {
    const key = event.kind + ":" + (event.title ?? "");
    if (countPrompt(key, -1) !== 0 || !badges.has(key)) return;
    const current = [...badges.keys()].at(-1);
    badges.delete(key);
    if (key !== current) return;
    const previous = [...badges.values()].at(-1);
    if (previous) mark("?", previous);
    else clear();
  });
  pi.on("agent_before_settle", event => {
    endedNormally = false;
    result = event.outcome === "completed" ? { symbol: "✓", label: "Finished" } : undefined;
    if (event.outcome !== "error") return;
    const reply = event.context.contextMessages.slice().reverse().find(message => message.role === "assistant");
    const label = (reply?.stopReason === "error" && reply.errorMessage?.trim()) || "Pi turn failed";
    result = { symbol: "!", label };
  });
  pi.on("agent_settled", event => {
    // Old Pi omits aborted. A provider can also abort independently of Pi.
    const final = result;
    const legacySuccess = endedNormally && event.aborted === undefined;
    result = undefined;
    endedNormally = false;
    if (legacySuccess) mark("✓", "Finished");
    else if (event.aborted || !final) clear();
    else mark(final.symbol, final.label, final.symbol === "✓" && event.aborted === false);
  });
  pi.on("session_shutdown", () => {
    clear();
    prompts.clear();
    active = false;
  });
}
