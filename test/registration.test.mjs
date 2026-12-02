import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

test("Codex install handles a fresh home and migrates existing registrations in place", t => {
  const root = mkdtempSync(join(tmpdir(), "tmux-attention-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "hooks.json");
  const target = join(root, "shared.json");
  symlinkSync(target, path);
  const install = () => execFileSync(process.execPath, [cli, "codex", "install"],
    { env: { ...process.env, CODEX_HOME: root } });
  install();
  const fresh = JSON.parse(readFileSync(target));
  assert.equal(Object.keys(fresh.hooks).length, 8);
  const entry = fresh.hooks.Stop[0].hooks[0];
  assert.match(entry.command, /^exec node .* codex hook$/);
  const other = { type: "command", command: "true" };
  const legacy = { type: "command", command: 'exec python3 -B "$HOME/code/tmux-attention/codex_hook.py"' };
  const untouched = { matcher: "Edit", hooks: [other] };
  const config = {
    description: "my hooks",
    hooks: { Stop: [untouched, { hooks: [legacy, other] }, { hooks: [legacy] }], Custom: [untouched] },
  };
  writeFileSync(target, JSON.stringify(config));
  install();
  const result = JSON.parse(readFileSync(path));
  assert.deepEqual(result.hooks.Stop, [untouched, { hooks: [entry, other] }]);
  assert.deepEqual(result.hooks.Custom, [untouched]);
  assert.equal(result.description, "my hooks");
  const metadata = statSync(target, { bigint: true });
  install();
  const after = statSync(target, { bigint: true });
  assert.equal(after.ino, metadata.ino);
  assert.equal(after.mtimeNs, metadata.mtimeNs);
});
