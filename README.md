# tmux-attention

Find Pi and Codex panes that need attention, including panes in other tmux sessions. A `?` badge marks a question or permission request. A `✓` badge marks a completed turn.

Click a badge, or press the tmux prefix followed by `a` to open the fzf picker. If `a` already has a binding, the extension tries `j`. The picker shows waiting panes first. Selecting a finished pane clears its badge.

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

Open `/hooks` in Codex and review the eight command hooks. The installer uses `$CODEX_HOME/hooks.json`, which defaults to `~/.codex/hooks.json`. It migrates the Python registrations in place and preserves unrelated handlers. Running it again with the same package path makes no changes.

Codex runs the Node.js hook directly. Pi can be closed. The default installation registers the following command.

```sh
exec node "$HOME/.pi/agent/npm/node_modules/@ssh352/tmux-attention/dist/cli.js" codex hook
```

Moving from the Python command to this command requires a new approval. Package updates at the same path keep the same command and hook hashes.

## Develop

```sh
npm ci
npm test
npm pack
```

The build compiles the TypeScript extension, picker, and Codex CLI into `dist/`. The tests use a disposable tmux server and temporary hook configuration.
