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

`install()` writes `~/.codex/hooks.json`. That file stays untracked in the
dotfiles checkout: it records one command per event with this host's absolute
script path, so a committed copy would be wrong on other hosts and would
invalidate the matching `[hooks.state]` trust hashes in `~/.codex/config.toml` on
every edit. Re-running `install()` after moving this directory updates the path
but appends a second hook group; review `~/.codex/hooks.json` afterwards.