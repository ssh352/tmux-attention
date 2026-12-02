#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { handle } from "./codex.js";
import { install } from "./install.js";
import { click, jump } from "./picker.js";
import { paneFromEnv } from "./tmux.js";

function main(args: string[]) {
  const [integration, action, client, range] = args;
  if (integration === "codex" && args.length === 2) {
    if (action === "install") return install();
    if (action === "hook") {
      const pane = paneFromEnv();
      if (pane) {
        // Pane/server shutdown can race a hook. Status reporting is best effort.
        try {
          handle(pane, JSON.parse(readFileSync(0, "utf8")));
        } catch (error) {
          console.error("tmux-attention:", error instanceof Error ? error.message : error);
        }
      }
      return;
    }
  }
  if (integration === "picker" && action === "jump" && args.length === 3) return jump(client);
  if (integration === "picker" && action === "click" && args.length === 4) return click(client, range);
  throw new Error("Usage: tmux-attention codex install | codex hook | picker jump CLIENT | picker click CLIENT RANGE");
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error("tmux-attention:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
