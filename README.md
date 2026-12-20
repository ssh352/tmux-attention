# tmux-attention

Find Pi and Codex panes that need attention, including panes in other tmux sessions. A `?` badge marks a question or permission request. A `✓` badge marks a completed turn. Pi shows `!` for a failed turn and displays the error message in the picker when available.

Click a badge, or press the tmux prefix followed by `a` to open the fzf picker. If `a` already has a binding, the extension tries `j`. The picker lists panes waiting for input first, then failed and completed turns. Selecting a failed or completed turn clears its badge.

Pi reports custom panels such as review dashboards as prompts. To avoid false alerts, tmux-attention ignores custom panels when Pi reports that it is idle. This also suppresses genuine idle custom questions. Pi groups nested and overlapping prompts into one event, so a confirmation inside an ignored dashboard has no separate badge. Standard prompts and busy custom panels get a `?` when Pi reports them. Some shortcuts bypass Pi's prompt events.

## Install

Install Node.js 22.19 or later, tmux with popup support, and fzf. Install the package in your personal Pi configuration and reload Pi.

```sh
pi install npm:@ssh352/tmux-attention
```

The extension activates in interactive Pi sessions inside tmux. If you used the old manual installation, move its directory or symlink out of `~/.pi/agent/extensions` before reloading Pi so the extension loads once.

## Enable Codex

Run the bundled installer from Pi’s personal npm installation.

```sh
~/.pi/agent/npm/node_modules/.bin/tmux-attention codex install
```

Open `/hooks` in Codex and review the eight command hooks. The installer uses `$CODEX_HOME/hooks.json`, which defaults to `~/.codex/hooks.json`. It replaces its own registration in place and preserves unrelated handlers. Running it again with the same package path makes no changes.

Upgrading from a pre-1.0.0 manual install? This version no longer recognises the old Python hooks. Delete the `codex_hook.py` command in `/hooks` (it is preserved, not migrated, so both hooks would otherwise run), and unbind the key that still runs `picker.py` — check both `tmux list-keys -T prefix a` and `-T prefix j`, because the old install used `j` when `a` was taken. The picker keeps the first key it bound, so the `prefix a` above can be `prefix j` for you. Its old badge click becomes the fallback branch of the new one, so `picker.py` text may remain there harmlessly. If `prefix + a` and `prefix + j` are both already bound, the picker is not bound at all and marking stays inactive until one of them is free.

Codex runs the Node.js hook directly. Pi can be closed. The default installation registers the following command.

```sh
exec node "$HOME/.pi/agent/npm/node_modules/@ssh352/tmux-attention/dist/cli.js" codex hook
```

Reinstalling from a different path rewrites the hook command, which requires a new approval. Package updates at the same path keep the same command and hook hashes.

## Desktop notifications

The extension sends one OSC 9 notification to the most recently active interactive client on the same tmux server. This works across windows and sessions, including hidden panes. A focused client wins a tie in activity timestamps. The receiving terminal and its desktop notification settings control whether an alert appears or plays a sound.

The notification contains the event label, host and pane ID. It goes directly to the client terminal without requiring tmux passthrough or a reverse SSH connection.

| Event | Trigger |
| --- | --- |
| `codex-approval` | A new pending request with a distinct tool name or input |
| `codex-finished` | Codex records successful completion of the current turn |
| `pi-finished` | Pi reports a completed run at `agent_before_settle` and explicitly confirms it was not cancelled |

Pi 1.1.0 added cancellation status to `agent_settled`. Older versions can show completion badges but skip desktop alerts because a late cancellation can look like success.

Codex can continue a turn after a `Stop` hook. Keep the hook synchronous so it can start watching the local transcript before Codex records the outcome. A background process checks new records for up to 60 seconds. Only a matching successful turn completion produces a `✓` and an alert. Sessions without a readable local transcript skip both. Transcript text is never included in the alert.

Codex has no universal approval ID. Identical pending requests share one alert. Network requests for different targets in one Bash command alert separately, and completing the command clears them together.

With no eligible client, delivery is silent by default. For an optional fallback, create an executable at `~/.config/tmux-attention/notify` on the agent host. The extension starts it in the background with the event name and pane ID as arguments, for example `notify codex-approval %42`. It does not run the fallback when an attached terminal ignores OSC 9. Delivery is best effort.

Keep `notifications = false` under `[tui]` in Codex to avoid duplicate alerts. Reload Pi after installing the extension.

## Develop

```sh
npm ci
npm test
npm pack
```

The build compiles the TypeScript extension, picker, and Codex CLI into `dist/`. The tests use a disposable tmux server and temporary hook configuration.

## Releases

Push to `main` to run tests and check for a release. GitHub Actions reads all commits since the latest npm version, using its Git tag or npm's recorded commit. A `feat:` triggers a minor release. A `fix:` or `perf:` triggers a patch release. Minor takes precedence. Scopes and leading emoji work, including `🐛 fix(picker): preserve questions`. Tests, docs, and CI changes alone skip publication.

A breaking change marked with `!` or a `BREAKING CHANGE:` footer pauses automatic releases. To choose a version explicitly, run `npm version X.Y.Z --no-git-tag-version` with a higher stable version, commit both `package.json` and `package-lock.json`, and push to `main`.

The workflow commits automatic bumps to both files and tags `vX.Y.Z`. It starts a second run on that tag to retest, build, and publish through npm trusted publishing. This makes npm provenance point to the release commit. Pull the version commit before your next push.

If publication fails, rerun the failed job in the tag's workflow run. If the tag was pushed but the second run never started, dispatch it with `gh workflow run publish.yml --ref vX.Y.Z`. Running the workflow manually on `main` uses the same release rules as a push.
