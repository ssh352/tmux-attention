# tmux-attention

Puts an attention marker on the tmux window whose agent turn needs input, and
clears it when the turn resumes. Two entry points share one marker vocabulary,
stored as tmux pane options so the state survives pane renames and window moves.

## Marker

| Pane option | Meaning |
| --- | --- |
| `@pi_attention_pid` | Owner process; only the owner clears its own mark |
| `@pi_attention_mark` | `?` waiting on input, `✓` finished, `!` permission request |

`index.ts:3` locates `picker.py` as a sibling, so the three files work only as a
directory. Install the directory, never individual files.

## Pi extension

For Pi agent runs inside tmux:

```sh
ln -s "$HOME/code/tmux-attention" "$HOME/.pi/agent/extensions/tmux-attention"
```

`index.ts` no-ops unless `TMUX` is set and `TMUX_PANE` matches `%<digits>`, so it
is safe to keep installed outside tmux.

## Codex hook

For Codex turns, `codex_hook.py` is a hook command. Register it and approve the
entries with `/hooks` inside Codex:

```sh
python3 ~/.pi/agent/extensions/tmux-attention/codex_hook.py install
```

`install()` writes `~/.codex/hooks.json` with the command
`exec python3 -B "$HOME/code/tmux-attention/codex_hook.py"`. Codex runs hook
commands through a login shell, so `$HOME` expands and the same file works on
every host; a path outside `$HOME` falls back to an absolute one.

Re-running `install()` is idempotent: it replaces its own hook group in place
rather than appending, so the group index, and the matching `[hooks.state]` key
in `~/.codex/config.toml`, stay stable. Trust hashes are keyed to the command
text, so a command change still needs one approval per host via `/hooks`.