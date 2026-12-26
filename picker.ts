import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliPath, markOption, shellQuote, tm } from "./tmux.js";

const badgesOption = "#{E:@pi_attention_badges}";
const badgeRange = "#{m:pi%*,#{mouse_status_range}}";
const jumpCommand = "#{@pi_attention_picker} jump #{q:client_name}";
const clickCommand = "#{@pi_attention_picker} click #{q:client_name} #{q:mouse_status_range}";
const markOrder = ["?", "!", "✓"];

function jumpKey(): string {
  let available: string | undefined;
  for (const key of ["a", "j"]) {
    const binding = spawnSync("tmux", ["list-keys", "-T", "prefix", key], { encoding: "utf8" });
    if (binding.error) throw binding.error;
    if (binding.stdout.includes(jumpCommand)) return key;
    if (binding.status !== 0) available ??= key;
  }
  if (!available) throw new Error("prefix + j and prefix + a are already bound");
  return available;
}

function bindStatusClick() {
  const binding = spawnSync("tmux", ["list-keys", "-T", "root", "MouseDown1Status"], { encoding: "utf8" });
  if (binding.error) throw binding.error;
  const current = binding.stdout.trim();
  if (current.includes(clickCommand)) return;
  const fallback = current.slice(current.indexOf("MouseDown1Status") + "MouseDown1Status".length).trim();
  tm("bind-key", "-T", "root", "MouseDown1Status", "if-shell", "-F", badgeRange,
    "run-shell -b " + shellQuote(clickCommand), fallback);
}

export function setup() {
  const key = jumpKey();
  tm("set-option", "-g", "@pi_attention_picker", "node " + shellQuote(cliPath) + " picker");
  bindStatusClick();
  const status = tm("show-options", "-gv", "status-right");
  if (!status.includes(badgesOption)) tm("set-option", "-g", "status-right", badgesOption + status);
  const badges = "#{S:#{W:#{P:#{?@pi_attention_mark,#[range=user|pi#{pane_id}#{session_id}]" +
    "#{@pi_attention_mark} #{session_name}:#{window_index}.#{pane_index} #[norange],}}}}";
  tm("set-option", "-g", "@pi_attention_badges", badges, ";",
    "bind-key", "-T", "prefix", key, "run-shell", "-b", jumpCommand, ";",
    "set-hook", "-g", "pane-focus-in[8320]",
    "if-shell -F '#{||:#{==:#{@pi_attention_mark},✓},#{==:#{@pi_attention_mark},!}}' { set-option -pu @pi_attention_mark }");
}

interface Entry {
  pane: string;
  mark: string;
  stamp: string;
  session: string;
  target: string;
  address: string;
  window: string;
  message: string;
}

function clientTarget(client: string): string | undefined {
  const clients = tm("list-clients", "-F", "#{client_name}\t#{session_id}:#{window_id}.#{pane_id}");
  for (const line of clients.split("\n")) {
    const [name, target] = line.split("\t");
    if (name === client) return target;
  }
}

function clientCommand(command: "display-popup" | "display-message" | "switch-client", client: string, ...args: string[]) {
  const result = spawnSync("tmux", [command, "-c", client, ...args], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 0) return true;
  const reason = result.stderr.trimEnd();
  // The client can detach even after a successful lookup or popup selection.
  if (result.status === 1 && reason === "can't find client: " + client) return false;
  // With -E, cancelling fzf or closing its popup returns the child status without a tmux error.
  if (command === "display-popup" && result.status !== null && !reason) return false;
  throw new Error(reason || `tmux ${command} exited with ${result.signal ?? result.status}`);
}

function clearIfSame(pane: string, stamp: string, mark: string) {
  const condition = "#{&&:#{==:#{@pi_attention_time}," + stamp + "},#{==:#{@pi_attention_mark}," + mark + "}}";
  tm("if-shell", "-F", "-t", pane, condition, "set-option -pu -t " + pane + " " + markOption);
}

function entries(preferredSession: string): Entry[] {
  const fields = ["pane_id", markOption, "@pi_attention_time", "@pi_attention_pid", "session_id",
    "window_id", "session_name", "window_index", "pane_index", "window_name", "@pi_attention_text"];
  const format = fields.map(field => "#{" + field + "}").join("\t");
  const output = tm("list-panes", "-a", "-f", "#{&&:#{@pi_attention_mark},#{!:#{pane_dead}}}", "-F", format);
  const found = new Map<string, Entry>();
  for (const line of output.split("\n")) {
    const [pane, mark, stamp, pid, session, windowId, sessionName, win, index, window, message] = line.split("\t");
    if (!/^%\d+$/.test(pane) || !markOrder.includes(mark) || !/^\d+$/.test(stamp) ||
        !/^[1-9]\d*$/.test(pid) || !message) continue;
    try {
      process.kill(Number(pid), 0);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") {
        clearIfSame(pane, stamp, mark);
        continue;
      }
      if (code !== "EPERM") throw error;
    }
    if (!found.has(pane) || session === preferredSession) {
      found.set(pane, { pane, mark, stamp, session, target: session + ":" + windowId + "." + pane,
        address: sessionName + ":" + win + "." + index, window, message: JSON.parse(message) });
    }
  }
  return [...found.values()].sort((a, b) => markOrder.indexOf(a.mark) - markOrder.indexOf(b.mark) ||
    Number(a.stamp) - Number(b.stamp) || Number(a.pane.slice(1)) - Number(b.pane.slice(1)));
}

function focus(client: string, chosen: Entry) {
  const current = entries(chosen.session).find(row =>
    row.pane === chosen.pane && row.mark === chosen.mark && row.stamp === chosen.stamp);
  if (!current) {
    clientCommand("display-message", client, "That pane no longer needs attention");
    return;
  }
  if (!clientCommand("switch-client", client, "-t", current.target)) return;
  if (current.mark !== "?") clearIfSame(current.pane, current.stamp, current.mark);
}

export function click(client: string, range: string) {
  const match = /^pi(%\d+)(\$\d+)$/.exec(range);
  if (!match) return;
  const [, pane, session] = match;
  const chosen = entries(session).find(row => row.pane === pane && row.session === session);
  if (chosen) focus(client, chosen);
}

export function jump(client: string) {
  const target = clientTarget(client);
  if (!target) return;
  const rows = entries(target.split(":")[0]);
  const directory = mkdtempSync(join(tmpdir(), "pi-attention-"));
  try {
    const choices = join(directory, "choices");
    const answer = join(directory, "answer");
    writeFileSync(choices, rows.map((r, i) =>
      i + "\t" + r.mark + "  " + r.address + "  " + r.window + "  " + r.message + "\n").join(""));
    const picker = ["env", "FZF_DEFAULT_OPTS=", "FZF_DEFAULT_OPTS_FILE=/dev/null", "fzf",
      "--layout=reverse", "--no-sort", "--delimiter=\t", "--with-nth=2..", "--prompt=Agent pane > ", "--no-multi",
      ...(rows.length ? ["--bind=left-click:accept"] : ["--header=Nothing pending", "--bind=enter:ignore"])];
    const command = picker.map(shellQuote).join(" ") + " < " + shellQuote(choices) + " > " + shellQuote(answer);
    const selected = clientCommand("display-popup", client, "-E", "-t", target, "-w", "85%",
      "-h", "65%", "-T", " Agent panes ", command);
    if (selected && existsSync(answer)) {
      const index = readFileSync(answer, "utf8").split("\t")[0];
      // tmux restores the original active pane on popup close. Focus afterwards.
      if (/^\d+$/.test(index) && rows[Number(index)]) focus(client, rows[Number(index)]);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
