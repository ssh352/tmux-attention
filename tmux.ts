import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const cliPath = fileURLToPath(new URL("./cli.js", import.meta.url));
export const markOption = "@pi_attention_mark";
export const sessionOption = "@pi_attention_codex_session";
export const turnOption = "@pi_attention_codex_turn";
export const waitOption = "@pi_attention_codex_wait";

export function tm(...args: string[]): string {
  return execFileSync("tmux", args, { encoding: "utf8" }).replace(/\n+$/, "");
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

export function paneFromEnv(): string | undefined {
  const pane = process.env.TMUX_PANE;
  if (process.env.TMUX && pane && /^%\d+$/.test(pane)) return pane;
}

// Evaluate the ownership condition and apply all changes in the same tmux command.
export function updatePane(pane: string, options: Record<string, string | null>, condition = "1"): boolean {
  const commands = Object.entries(options).map(([name, value]) => {
    const args = value === null
      ? ["set-option", "-pu", "-t", pane, name]
      : ["set-option", "-p", "-t", pane, name, value];
    return args.map(shellQuote).join(" ");
  });
  commands.push("display-message -p applied");
  return tm("if-shell", "-F", "-t", pane, condition, commands.join(" ; ")) === "applied";
}

export function marker(symbol: "?" | "!" | "✓", message: string): Record<string, string> {
  const text = Array.from(message.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")).slice(0, 100).join("");
  return {
    "@pi_attention_time": String(Date.now()),
    "@pi_attention_text": JSON.stringify(text),
    [markOption]: symbol,
  };
}
