import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { cliPath, shellQuote } from "./tmux.js";

const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest",
  "PostToolUse", "Stop", "Interrupt", "SessionEnd"];
type Handler = { type: string; command?: string; [key: string]: unknown };
type Group = { hooks: Handler[]; [key: string]: unknown };
type Settings = { hooks?: Record<string, Group[]>; [key: string]: unknown };

function hookCommand(): string {
  // Pi's public installation path stays stable even if the package manager links
  // its contents to a versioned store.
  const agent = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const installed = join(agent, "npm/node_modules/@ssh352/tmux-attention/dist/cli.js");
  const script = statSync(installed, { throwIfNoEntry: false }) && realpathSync(installed) === realpathSync(cliPath)
    ? installed : cliPath;
  const rel = relative(realpathSync(homedir()), script);
  const underHome = !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
  const argument = underHome ? '"$HOME/' + rel.replace(/["$\\\x60]/g, "\\$&") + '"' : shellQuote(script);
  return "exec node " + argument + " codex hook";
}

function owned(handler: Handler, command: string): boolean {
  if (handler.type !== "command" || typeof handler.command !== "string") return false;
  return handler.command === command ||
    /^exec python3 -B .+\/tmux-attention\/codex_hook\.py["']?$/.test(handler.command) ||
    /^exec node .+\/tmux-attention\/dist\/cli\.js["']? codex hook$/.test(handler.command);
}

function register(groups: Group[], command: string): Group[] {
  let registered = false;
  const result: Group[] = [];
  for (const group of groups) {
    if (!Array.isArray(group.hooks)) throw new Error("invalid Codex hook group");
    const handlers: Handler[] = [];
    for (const handler of group.hooks) {
      if (!owned(handler, command)) {
        handlers.push(handler);
      } else if (!registered) {
        handlers.push({ ...handler, command });
        registered = true;
      }
    }
    if (handlers.length || !group.hooks.length) result.push({ ...group, hooks: handlers });
  }
  if (!registered) result.push({ hooks: [{ type: "command", command }] });
  return result;
}

function targetFile(path: string): string {
  // Follow even a dangling user-managed symlink before creating the file.
  for (let count = 0; count < 40; count++) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return path;
    path = resolve(dirname(path), readlinkSync(path));
  }
  throw new Error("too many symlinks in hooks.json path");
}

export function install() {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const path = targetFile(join(home, "hooks.json"));
  mkdirSync(dirname(path), { recursive: true });
  const mode = statSync(path, { throwIfNoEntry: false })?.mode;
  const original = mode === undefined ? undefined : readFileSync(path, "utf8");
  const data: Settings = JSON.parse(original ?? "{}");
  const before = JSON.stringify(data);
  const hooks = data.hooks ??= {};
  if (Array.isArray(hooks) || typeof hooks !== "object") throw new Error("invalid Codex hooks object");
  const command = hookCommand();
  for (const event of events) hooks[event] = register(hooks[event] ?? [], command);
  if (before !== JSON.stringify(data)) {
    const temp = mkdtempSync(join(dirname(path), ".tmux-attention-"));
    try {
      const file = join(temp, "hooks.json");
      writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
      if (mode !== undefined) chmodSync(file, mode & 0o777);
      const latest = statSync(path, { throwIfNoEntry: false }) ? readFileSync(path, "utf8") : undefined;
      if (latest !== original) throw new Error("hooks.json changed during registration. Run the installer again.");
      renameSync(file, path);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  console.log("Registered tmux-attention in " + path + ". Review the eight hooks with /hooks in Codex.");
}
