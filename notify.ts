import { spawn } from "node:child_process";
import { closeSync, constants, existsSync, openSync, writeSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { isatty } from "node:tty";
import { tm } from "./tmux.js";

const labels = {
  "codex-finished": "Codex finished",
  "codex-approval": "Codex approval requested",
  "pi-finished": "Pi finished",
};
type Event = keyof typeof labels;

export function activeTTY(clients: string): string | undefined {
  let best: { tty: string; time: number; focused: boolean } | undefined;
  for (const row of clients.split("\n")) {
    const [tty, activity, flags] = row.split("\t");
    if (!/^\/dev\/(?:ttys?\w+|pts\/\d+)$/.test(tty) || !/^\d+$/.test(activity)) continue;
    const modes = flags?.split(",") ?? [];
    if (modes.some(flag => ["control-mode", "read-only", "suspended"].includes(flag))) continue;
    const time = Number(activity);
    const focused = modes.includes("focused");
    if (!best || time > best.time || (time === best.time && focused && !best.focused)) {
      best = { tty, time, focused };
    }
  }
  return best?.tty;
}

export function notify(event: Event, pane: string) {
  if (!/^%\d+$/.test(pane)) return;
  try {
    const tty = activeTTY(tm("list-clients", "-F", "#{client_tty}\t#{client_activity}\t#{client_flags}"));
    if (!tty) {
      const program = join(homedir(), ".config", "tmux-attention", "notify");
      if (!existsSync(program)) return;
      const child = spawn(program, [event, pane], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
      return;
    }

    // Write one OSC directly to the outer terminal, even for a hidden pane.
    // Keep agent output and user-controlled window titles out of the sequence.
    const host = hostname().split(".")[0].replace(/[^a-zA-Z0-9_-]/g, "");
    const fd = openSync(tty, constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      if (isatty(fd)) writeSync(fd, `\x1b]9;${labels[event]} (${host} ${pane})\x07`);
    } finally {
      closeSync(fd);
    }
  } catch {
    // A disconnect or an inaccessible client must not interrupt an agent.
  }
}
