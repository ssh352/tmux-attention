import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setup } from "./picker.js";
import { marker, markOption, paneFromEnv, sessionOption, updatePane } from "./tmux.js";

export default function (pi: ExtensionAPI) {
  const pane = paneFromEnv();
  if (!pane) return;
  const owner = String(process.pid);
  let active = false;
  let failure: string | undefined;

  function clear() {
    if (active) updatePane(pane!, { [markOption]: null }, "#{==:#{@pi_attention_pid}," + owner + "}");
  }

  function mark(symbol: "?" | "!" | "✓", label: string) {
    if (active) updatePane(pane!, { "@pi_attention_pid": owner, ...marker(symbol, label) });
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    setup();
    updatePane(pane, { [sessionOption]: null, [markOption]: null });
    active = true;
  });
  pi.on("agent_start", () => {
    failure = undefined;
    clear();
  });
  pi.on("ui_prompt_start", event => mark("?", event.title?.trim() || "Waiting for input"));
  pi.on("ui_prompt_end", clear);
  pi.on("agent_before_settle", event => {
    failure = undefined;
    if (event.outcome !== "error") return;
    const reply = event.context.contextMessages.slice().reverse().find(message => message.role === "assistant");
    failure = (reply?.stopReason === "error" && reply.errorMessage?.trim()) || "Pi turn failed";
  });
  pi.on("agent_settled", event => {
    if (event.aborted) clear();
    else if (failure) mark("!", failure);
    else mark("✓", "Finished");
  });
  pi.on("session_shutdown", () => {
    clear();
    active = false;
  });
}
