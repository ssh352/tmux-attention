import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const extension = new URL("../dist/index.js", import.meta.url);
const run = promisify(execFile);

async function waitFor(read, expected) {
  const deadline = Date.now() + 5000;
  while (read() !== expected && Date.now() < deadline) await delay(25);
  assert.equal(read(), expected);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ta-"));
  const socket = join(root, "tmux");
  const tm = (...args) => execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8" }).replace(/\n$/, "");
  tm("-f", "/dev/null", "new-session", "-d", "-s", "test", "sleep 120");
  t.after(() => {
    try { tm("kill-server"); } finally { rmSync(root, { recursive: true, force: true }); }
  });
  const pane = tm("display-message", "-p", "#{pane_id}");
  tm("new-window", "-t", "test", "sleep 120");
  assert.equal(tm("display-message", "-p", "-t", pane, "#{window_active}"), "0");
  const config = join(root, ".config", "tmux-attention");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(root, "events"), "");
  writeFileSync(join(config, "notify"), '#!/bin/sh\necho "$1 $2" >> "$HOME/events"\n', { mode: 0o700 });
  const env = { ...process.env, HOME: root, TMUX: tm("display-message", "-p", "#{socket_path},#{pid},0"), TMUX_PANE: pane };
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
  const notifications = async expected => {
    const read = () => readFileSync(join(root, "events"), "utf8").split("\n").filter(Boolean);
    // The fallback processes are detached and may finish out of order.
    await waitFor(() => read().length, expected.length);
    assert.deepEqual(read().sort(), expected.map(event => event + " " + pane).sort());
  };
  return { root, socket, tm, pane, hook, env, option, notifications };
}

// Listing local options without -q fails for a missing pane and includes empty marks.
function markIsUnset(tm, pane) {
  return !/^@pi_attention_mark(?:\s|$)/m.test(tm("show-options", "-p", "-t", pane));
}

test("running the pane-focus-in hook clears only the target's failure or completion mark", async t => {
  const { tm, pane, hook, option } = fixture(t);
  await hook("SessionStart");
  const sibling = tm("split-window", "-d", "-t", pane, "-P", "-F", "#{pane_id}", "sleep 120");
  tm("set-option", "-p", "-t", sibling, "@pi_attention_mark", "!");
  for (const mark of ["!", "✓", "?"]) {
    tm("set-option", "-p", "-t", pane, "@pi_attention_mark", mark);
    tm("set-hook", "-R", "-t", pane, "pane-focus-in");
    if (mark === "?") assert.equal(option("mark"), "?");
    else assert.ok(markIsUnset(tm, pane), mark);
    assert.equal(tm("show-options", "-pqv", "-t", sibling, "@pi_attention_mark"), "!", mark);
  }
});

test("selecting a window clears its active pane's failure mark with focus-events on", async t => {
  const { tm, socket, pane, hook } = fixture(t);
  await hook("SessionStart");
  tm("set-option", "-s", "focus-events", "on");
  let clientError;
  const client = execFile("tmux", ["-S", socket, "-C", "attach-session", "-t", "test"], (error, stdout, stderr) => {
    // Control mode also reports command failures on stdout.
    const detail = stderr.trim() || stdout.trim() || error?.message || "unexpected exit";
    clientError = new Error("tmux control client exited: " + detail, { cause: error });
  });
  t.after(() => client.kill());
  const waitWithClient = read => waitFor(() => {
    if (clientError) throw clientError;
    return read();
  }, true);
  await waitWithClient(() => tm("list-clients", "-F", "#{client_flags}").split(",").includes("focused"));
  tm("set-option", "-p", "-t", pane, "@pi_attention_mark", "!");
  assert.equal(markIsUnset(tm, pane), false);
  tm("select-window", "-t", pane);
  await waitWithClient(() => markIsUnset(tm, pane));
});

test("a disconnected picker client leaves the badge for an attached client to retry", async t => {
  const { tm, socket, pane, env, option } = fixture(t);
  const client = execFile("tmux", ["-S", socket, "-C", "attach-session", "-t", "test"]);
  t.after(() => client.kill());
  const clients = () => tm("list-clients", "-F", "#{client_name}");
  await waitFor(() => Boolean(clients()), true);
  const attached = clients();
  const range = tm("display-message", "-p", "-t", pane, "pi#{pane_id}#{session_id}");
  for (const [key, value] of Object.entries({ pid: String(process.pid), time: "123", text: '"Finished"', mark: "✓" })) {
    tm("set-option", "-p", "-t", pane, "@pi_attention_" + key, value);
  }
  const click = async name => {
    const { stdout, stderr } = await run(process.execPath, [cli, "picker", "click", name, range], { env });
    assert.equal(stdout + stderr, "");
  };

  // Both a badge click and a selection after the popup closes use the same switch.
  await click("/dev/ttys014");
  assert.equal(tm("display-message", "-p", "-t", pane, "#{window_active}"), "0");
  assert.equal(option("mark"), "✓");
  await click(attached);
  assert.equal(tm("display-message", "-p", "-t", pane, "#{window_active}"), "1");
  assert.ok(markIsUnset(tm, pane));
});

test("Pi and the standalone Codex CLI share tmux markers and install bindings", async t => {
  const { tm, pane, hook, env, option, notifications } = fixture(t);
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
  await hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } });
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
  // Drive the actual Pi entry point in a separate process so TMUX and the
  // extension's owner PID match a real Pi session.
  const pi = (events, beforeStart = "") => run(process.execPath, ["--input-type=module", "-e",
    "import activate from " + JSON.stringify(extension.href) + ";" +
    "const events = new Map(); activate({on: (event, callback) => events.set(event, callback)});" +
    beforeStart + "events.get('session_start')({}, {mode:'tui'});" + events], { env });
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
  const dashboard = "events.get('ui_prompt_start')({kind:'custom'}, {isIdle:()=>true});";
  const question = "events.get('ui_prompt_start')({kind:'custom'}, {isIdle:()=>false});";
  const close = "events.get('ui_prompt_end')({kind:'custom'});";
  await pi(dashboard);
  assert.equal(option("mark"), "");
  const success = "events.get('agent_before_settle')({outcome:'completed'});events.get('agent_settled')({aborted:false});";
  await pi(success + dashboard + close);
  assert.equal(option("mark"), "✓");
  await pi(question + success + close);
  assert.equal(option("mark"), "✓");
  await pi("events.get('agent_start')({});events.get('agent_settled')({});");
  assert.equal(option("mark"), "");
  await pi("events.get('agent_before_settle')({outcome:'aborted'});events.get('agent_settled')({aborted:false});");
  assert.equal(option("mark"), "");
  await pi("events.get('agent_before_settle')({outcome:'completed'});events.get('agent_settled')({});");
  assert.equal(option("mark"), "✓");
  await pi("events.get('agent_end')({messages:[{role:'assistant',stopReason:'stop'}]});events.get('agent_settled')({});");
  assert.equal(option("mark"), "✓");
  await pi(question);
  assert.equal(option("mark"), "?");
  assert.equal(JSON.parse(option("text")), "Waiting for input");
  await pi(question + close);
  assert.equal(option("mark"), "");
  const confirm = "events.get('ui_prompt_start')({kind:'confirm',title:\"Who's ready?\"}, {isIdle:()=>true});";
  const confirmed = "events.get('ui_prompt_end')({kind:'confirm',title:\"Who's ready?\"});";
  // A slow listener ahead of us can delay either half of a prompt.
  await pi(confirmed + confirm);
  assert.equal(option("mark"), "");
  await pi(close + question, dashboard);
  assert.equal(option("mark"), "?");
  await pi(confirm + question + close);
  assert.equal(JSON.parse(option("text")), "Who's ready?");
  assert.equal(option("mark"), "?");
  await pi(dashboard + question + close);
  assert.equal(option("mark"), "?");
  await pi(dashboard + confirm + close);
  assert.equal(option("mark"), "?");
  assert.equal(JSON.parse(option("text")), "Who's ready?");
  await hook("SessionEnd");
  assert.equal(option("mark"), "?");
  await notifications(["codex-approval", "codex-approval", ...Array(3).fill("pi-finished")]);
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

test("different approvals for one command or tool alert separately and retries deduplicate", async t => {
  const { hook, option, notifications, tm, pane } = fixture(t);
  await hook("SessionStart");
  await hook("UserPromptSubmit");
  const network = target => ({ tool_name: "Bash", tool_input: { command: "build", description: "network-access " + target } });
  const a = network("a.test");
  const b = network("b.test");
  await Promise.all([hook("PermissionRequest", a), hook("PermissionRequest", b), hook("PermissionRequest", a)]);
  assert.equal(option("codex_wait").split("_").length, 2);
  await hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "build" } });
  assert.equal(option("mark"), "");
  const tool = input => ({ tool_name: "mcp__files__read", tool_input: input });
  const first = tool({ path: "a", options: { x: 1, y: 2 } });
  const second = tool({ path: "b" });
  await hook("PermissionRequest", first);
  await hook("PermissionRequest", tool({ options: { y: 2, x: 1 }, path: "a" }));
  await hook("PermissionRequest", second);
  await hook("PostToolUse", first);
  assert.equal(option("mark"), "?");
  await hook("PostToolUse", second);
  assert.equal(option("mark"), "");
  // An in-flight approval from 1.0.0 lacks the input digest.
  const legacy = "a" + createHash("sha256").update('["mcp__files__read", null]').digest("hex");
  tm("set-option", "-p", "-t", pane, "@pi_attention_codex_wait", legacy);
  await hook("PostToolUse", first);
  assert.equal(option("codex_wait"), "");
  await notifications(Array(4).fill("codex-approval"));
});

test("Codex clears approvals when the host transforms a tool's input", async t => {
  const { hook, option, notifications } = fixture(t);
  await hook("SessionStart");
  await hook("UserPromptSubmit");
  const patch = "*** Begin Patch\n*** Add File: a\n+example\n*** End Patch";
  await hook("PermissionRequest", { tool_name: "apply_patch", tool_input: { command: patch } });
  await hook("PostToolUse", { tool_name: "apply_patch", tool_input: { command: patch + "\n" } });
  assert.equal(option("mark"), "");

  const upload = path => ({ tool_name: "mcp__files__upload", tool_input: { path } });
  await hook("PreToolUse", { ...upload("a"), tool_use_id: "call" });
  assert.equal(option("mark"), "");
  await hook("PermissionRequest", upload("a"));
  await hook("PermissionRequest", upload("b"));
  await hook("PostToolUse", { ...upload({ file_id: "file_123" }), tool_use_id: "call" });
  assert.equal(option("mark"), "?");
  await hook("PostToolUse", upload("b"));
  assert.equal(option("mark"), "");
  assert.equal(option("codex_wait"), "");
  await hook("PermissionRequest", { tool_name: "write_stdin", tool_input: { parent_call_id: "shell", chars: "yes" } });
  await hook("PostToolUse", { tool_name: "Bash", tool_use_id: "shell", tool_input: { command: "build" } });
  assert.equal(option("mark"), "");
  await notifications(Array(4).fill("codex-approval"));
});

test("Stop waits for a matching final Codex event and reports each turn only once", async t => {
  const { root, hook, option, notifications, tm, pane } = fixture(t);
  const path = join(root, "rollout.jsonl");
  const record = (type, turn_id, extra = {}) => JSON.stringify({ type: "event_msg", payload: { type, turn_id, ...extra } }) + "\n";
  const stop = (turn_id, active = false) =>
    hook("Stop", { turn_id, stop_hook_active: active, transcript_path: path });
  writeFileSync(path, record("task_complete", "turn"));
  await hook("SessionStart");
  await hook("UserPromptSubmit");
  await stop("turn");
  const watch = option("codex_watch");
  assert.ok(watch);
  appendFileSync(path, record("task_complete", "other"));
  await hook("PreToolUse", { tool_name: "Bash" });
  await stop("turn", true);
  assert.equal(option("codex_watch"), watch);
  assert.equal(option("mark"), "");
  const terminal = record("task_complete", "turn");
  appendFileSync(path, terminal.slice(0, -3));
  await delay(250);
  assert.equal(option("mark"), "");
  appendFileSync(path, terminal.slice(-3));
  await waitFor(() => option("mark"), "✓");
  assert.equal(option("codex_turn"), "");
  await notifications(["codex-finished"]);
  tm("set-option", "-pu", "-t", pane, "@pi_attention_mark");
  await stop("turn", true);
  appendFileSync(path, terminal);
  assert.equal(option("mark"), "");

  for (const turn_id of ["aborted", "failed"]) {
    await hook("UserPromptSubmit", { turn_id });
    await stop(turn_id);
    appendFileSync(path, turn_id === "aborted" ? record("turn_aborted", turn_id)
      : record("task_complete", turn_id, { error: { message: "failed" } }));
    await waitFor(() => option("codex_turn"), "");
    assert.equal(option("mark"), "");
  }
  await hook("UserPromptSubmit", { turn_id: "old" });
  await stop("old");
  await hook("UserPromptSubmit", { turn_id: "next" });
  appendFileSync(path, record("task_complete", "old"));
  await hook("Stop", { turn_id: "next", transcript_path: null });
  await hook("Stop", { turn_id: "next", transcript_path: join(root, "missing") });
  assert.equal(option("mark"), "");
  await stop("next");
  appendFileSync(path, record("turn_complete", "next"));
  await waitFor(() => option("mark"), "✓");
  await notifications(["codex-finished", "codex-finished"]);
  await hook("UserPromptSubmit", { turn_id: "exit" });
  assert.equal(option("mark"), "");
  await stop("exit");
  appendFileSync(path, record("task_complete", "exit"));
  await hook("SessionEnd");
  await notifications(Array(3).fill("codex-finished"));
  assert.equal(option("mark"), "");
  assert.equal(option("codex_watch"), "");
});

test("notifications follow interactive client activity across the server", async () => {
  const { activeTTY } = await import("../dist/notify.js");
  const a = "/dev/ttys012";
  const b = "/dev/pts/3";
  const clients = [
    a + "\t10\tattached,focused",
    b + "\t11\tattached",
    "/dev/ttys013\t12\tattached,read-only",
    "/dev/pts/9\t13\tcontrol-mode",
    "/tmp/file\t14\tattached",
  ].join("\n");
  assert.equal(activeTTY(clients), b);
  assert.equal(activeTTY(clients.replace("\t10", "\t12")), a);
  assert.equal(activeTTY(clients.replace("\t10", "\t11")), a);
  assert.equal(activeTTY(b + "\t11\tattached\n" + a + "\t11\tattached,focused"), a);
  assert.equal(activeTTY(""), undefined);
});
