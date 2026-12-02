import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setup } from "./picker.js";
import { marker, markOption, paneFromEnv, sessionOption, updatePane } from "./tmux.js";

export default function (pi: ExtensionAPI) {
  const pane = paneFromEnv();
  if (!pane) return;
  const owner = String(process.pid);
  let active = false;

  function clear() {
    if (active) updatePane(pane!, { [markOption]: null }, "#{==:#{@pi_attention_pid}," + owner + "}");
  }

  function mark(symbol: "?" | "✓", label: string) {
    if (!active) return;
    const text = Array.from(label.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")).slice(0, 100).join("");
    updatePane(pane!, { "@pi_attention_pid": owner, ...marker(symbol, text) });
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    setup();
    updatePane(pane, { [sessionOption]: null, [markOption]: null });
    active = true;
  });
  pi.on("agent_start", clear);
  pi.on("ui_prompt_start", event => mark("?", event.title?.trim() || "Waiting for input"));
  pi.on("ui_prompt_end", clear);
  pi.on("agent_settled", event => {
    if (event.aborted) clear();
    else mark("✓", "Finished");
  });
  pi.on("session_shutdown", () => {
    clear();
    active = false;
  });
}
