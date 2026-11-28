import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const picker = fileURLToPath(new URL("./picker.py", import.meta.url));

export default function (pi: ExtensionAPI) {
  const pane = process.env.TMUX_PANE;
  if (!process.env.TMUX || !pane || !/^%\d+$/.test(pane)) return;
  const owner = String(process.pid);
  let active = false;

  function clear() {
    if (!active) return;
    execFileSync("tmux", [
      "if-shell", "-F", "-t", pane, `#{==:#{@pi_attention_pid},${owner}}`,
      `set-option -pu -t ${pane} @pi_attention_mark`,
    ]);
  }

  function mark(symbol: "?" | "✓", label: string) {
    if (!active) return;
    // These pane options are written together. The text is displayed only as data.
    const text = Array.from(label.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")).slice(0, 100).join("");
    execFileSync("tmux", [
      "set-option", "-p", "-t", pane, "@pi_attention_pid", owner, ";",
      "set-option", "-p", "-t", pane, "@pi_attention_time", String(Date.now()), ";",
      "set-option", "-p", "-t", pane, "@pi_attention_text", JSON.stringify(text), ";",
      "set-option", "-p", "-t", pane, "@pi_attention_mark", symbol,
    ]);
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    execFileSync("python3", [picker, "setup"]);
    execFileSync("tmux", [
      "set-option", "-pu", "-t", pane, "@pi_attention_codex_session", ";",
      "set-option", "-pu", "-t", pane, "@pi_attention_mark",
    ]);
    active = true;
  });
  pi.on("agent_start", clear);
  pi.on("ui_prompt_start", (event) => mark("?", event.title?.trim() || "Waiting for input"));
  pi.on("ui_prompt_end", clear);
  pi.on("agent_settled", (event) => {
    if (event.aborted) clear();
    else mark("✓", "Finished");
  });
  pi.on("session_shutdown", () => {
    clear();
    active = false;
  });
}
