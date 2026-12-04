import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const extension = new URL("../dist/index.js", import.meta.url);
const run = promisify(execFile);

test("Pi and the standalone Codex CLI share tmux markers and install bindings", async t => {
  const root = mkdtempSync(join(tmpdir(), "ta-"));
  const socket = join(root, "tmux");
  const tm = (...args) => execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8" }).trimEnd();
  tm("-f", "/dev/null", "new-session", "-d", "-s", "test", "sleep 120");
  t.after(() => {
    try { tm("kill-server"); } finally { rmSync(root, { recursive: true, force: true }); }
  });
  const pane = tm("display-message", "-p", "#{pane_id}");
  const env = { ...process.env, TMUX: tm("display-message", "-p", "#{socket_path},#{pid},0"), TMUX_PANE: pane };
  const hook = (event, extra = {}) => {
    const child = execFile(process.execPath, [cli, "codex", "hook"], { env });
    const done = new Promise((resolve, reject) => {
      let stderr = "";
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", code => code === 0 && !stderr ? resolve() : reject(new Error(stderr || "hook exited " + code)));
    });
    child.stdin.end(JSON.stringify({ session_id: "owner", turn_id: "turn", hook_event_name: event, ...extra }));
    return done;
  };
  const option = name => tm("show-options", "-pqv", "-t", pane, "@pi_attention_" + name);
  tm("bind-key", "-T", "root", "MouseDown1Status", "switch-client -t =");
  await hook("SessionStart");
  const mouse = tm("list-keys", "-T", "root", "MouseDown1Status");
  assert.match(mouse, /@pi_attention_picker/);
  assert.match(mouse, /switch-client -t =/);
  assert.match(tm("list-keys", "-T", "prefix", "a"), /@pi_attention_picker/);
  assert.match(tm("show-options", "-gv", "@pi_attention_picker"), /cli\.js.* picker/);
  await hook("UserPromptSubmit");
  await Promise.all([
    hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } }),
    hook("PreToolUse", { tool_name: "request_user_input", tool_use_id: "q" }),
  ]);
  assert.equal(option("mark"), "?");
  assert.equal(option("codex_wait").split("_").length, 2);
  await hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } });
  assert.equal(option("mark"), "?");
  await hook("PostToolUse", { tool_name: "request_user_input", tool_use_id: "q" });
  assert.equal(option("mark"), "");
  // The approval id is a wire format shared with earlier releases, so a pending
  // approval survives an upgrade: a JSON tuple with ", " separators and non-ASCII
  // characters escaped.
  await hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "echo 你好" } });
  assert.equal(option("codex_wait"), "a" + createHash("sha256")
    .update('["Bash", "echo \\u4f60\\u597d"]').digest("hex"));
  await hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "echo 你好" } });
  assert.equal(option("mark"), "");
  await hook("Stop", { session_id: "other" });
  assert.equal(option("mark"), "");
  await hook("Stop");
  assert.equal(option("mark"), "✓");
  await hook("UserPromptSubmit", { turn_id: "next" });
  assert.equal(option("mark"), "");
  // Drive the actual Pi entry point in a separate process so TMUX and the
  // extension's owner PID match a real Pi session.
  const pi = events => run(process.execPath, ["--input-type=module", "-e",
    "import activate from " + JSON.stringify(extension.href) + ";" +
    "const events = new Map(); activate({on: (event, callback) => events.set(event, callback)});" +
    "events.get('session_start')({}, {mode:'tui'});" + events], { env });
  const piFailure = "events.get('agent_before_settle')({outcome:'error',context:{contextMessages:[" +
    "{role:'assistant',stopReason:'error',errorMessage:'401 Unauthorized'}]}});";
  await pi(piFailure + "events.get('agent_settled')({aborted:false});");
  assert.equal(option("mark"), "!");
  assert.equal(JSON.parse(option("text")), "401 Unauthorized");
  await pi(piFailure + "events.get('agent_before_settle')({outcome:'completed'});" +
    "events.get('agent_settled')({aborted:false});");
  assert.equal(option("mark"), "✓");
  await pi(piFailure + "events.get('agent_settled')({aborted:true});");
  assert.equal(option("mark"), "");
  await pi("events.get('ui_prompt_start')({title:\"Who's ready?\"});");
  assert.equal(option("mark"), "?");
  assert.equal(JSON.parse(option("text")), "Who's ready?");
  await hook("SessionEnd");
  assert.equal(option("mark"), "?");
  // A foreign prefix + a is left alone, so the picker falls back to prefix + j.
  tm("unbind-key", "-T", "prefix", "a");
  tm("bind-key", "-T", "prefix", "a", "select-pane", "-L");
  assert.throws(() => execFileSync("tmux", ["-S", socket, "list-keys", "-T", "prefix", "j"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  await hook("SessionStart");
  assert.equal(option("mark"), "");
  assert.match(tm("list-keys", "-T", "prefix", "a"), /select-pane -L/);
  assert.doesNotMatch(tm("list-keys", "-T", "prefix", "a"), /@pi_attention_picker/);
  assert.match(tm("list-keys", "-T", "prefix", "j"), /@pi_attention_picker/);
  assert.equal(tm("list-keys", "-T", "root", "MouseDown1Status"), mouse);
});
