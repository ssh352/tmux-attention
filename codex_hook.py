"""Codex hook for the shared tmux-attention picker. Run with 'install' to register."""

import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import tempfile
import time

from picker import MARK, setup, tm


SESSION = "@pi_attention_codex_session"
TURN = "@pi_attention_codex_turn"
WAIT = "@pi_attention_codex_wait"
QUESTION_TOOL = "request_user_input"
EVENTS = (
    "SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest",
    "PostToolUse", "Stop", "Interrupt", "SessionEnd",
)


def token(value):
    # Only fixed-width hex tokens enter tmux format expressions.
    return hashlib.sha256(value.encode()).hexdigest()


def update(pane, options, condition="1"):
    commands = []
    for name, value in options.items():
        args = ["set-option", "-pu" if value is None else "-p", "-t", pane, name]
        if value is not None:
            args.append(value)
        commands.append(shlex.join(args))
    commands.append("display-message -p applied")
    return tm("if-shell", "-F", "-t", pane, condition, " ; ".join(commands)) == "applied"


def mark(symbol, label, waiting=None):
    return {
        "@pi_attention_time": str(time.time_ns() // 1_000_000),
        "@pi_attention_text": json.dumps(label),
        WAIT: waiting,
        MARK: symbol,
    }


def update_wait(pane, session, turn, owns_turn, payload):
    event = payload["hook_event_name"]
    tool = payload.get("tool_name", "")
    # PermissionRequest has no call ID. Bash supplies its command in both
    # events, even when it adds an approval description to the first one.
    args = payload.get("tool_input")
    command = args.get("command") if tool == "Bash" and isinstance(args, dict) else None
    approval = "a" + token(json.dumps([tool, command]))
    question = "q" + token(payload.get("tool_use_id", ""))
    while True:
        current = tm("display-message", "-p", "-t", pane,
                     "#{@pi_attention_codex_session}\t#{@pi_attention_codex_turn}\t#{@pi_attention_codex_wait}")
        owner, active_turn, previous = current.split("\t")
        if (owner, active_turn) != (session, turn):
            return
        pending = set(previous.split("_")) if previous else set()
        if event == "PermissionRequest":
            pending.add(approval)
        elif event == "PreToolUse":
            pending.add(question)
        else:
            pending.difference_update((approval, question))
        waiting = "_".join(sorted(pending))
        if waiting == previous:
            return
        options = {MARK: None, WAIT: None}
        if pending:
            label = "Codex approval requested" if waiting.startswith("a") else "Codex waiting for input"
            options = mark("?", label, waiting)
        # Parallel hooks may have read the same pending set. Only one wins
        # that snapshot; the next writer retries against the updated set.
        unchanged = "#{==:#{@pi_attention_codex_wait}," + previous + "}"
        if update(pane, options, "#{&&:" + owns_turn + "," + unchanged + "}"):
            return


def handle(pane, payload):
    if payload.get("agent_id") or not payload.get("session_id"):
        return
    event = payload["hook_event_name"]
    session = token(payload["session_id"])
    owns_session = "#{==:#{@pi_attention_codex_session}," + session + "}"
    clear = {MARK: None, WAIT: None}
    if event == "SessionStart":
        if payload.get("source") == "compact":
            return
        setup()
        # Registration uses shell exec, so the parent is the hook runner in
        # Codex, not a transient shell or this one-shot Python process.
        update(pane, {SESSION: session, "@pi_attention_pid": str(os.getppid()),
                      TURN: None, **clear})
        return
    if event == "SessionEnd":
        update(pane, {SESSION: None, TURN: None, **clear}, owns_session)
        return
    if not payload.get("turn_id"):
        return
    turn = token(payload["turn_id"])
    if event == "UserPromptSubmit":
        # Hooks can be approved after a running session's SessionStart has passed.
        # A root prompt can claim an empty pane without displacing another session.
        if not tm("show-options", "-pqv", "-t", pane, SESSION):
            setup()
        update(
            pane,
            {SESSION: session, "@pi_attention_pid": str(os.getppid()), TURN: turn, **clear},
            "#{||:" + owns_session + ",#{==:#{@pi_attention_codex_session},}}",
        )
        return
    owns_turn = "#{&&:" + owns_session + ",#{==:#{@pi_attention_codex_turn}," + turn + "}}"
    if event in ("PermissionRequest", "PostToolUse") or (
        event == "PreToolUse" and payload.get("tool_name") == QUESTION_TOOL
    ):
        update_wait(pane, session, turn, owns_turn, payload)
    elif event == "PreToolUse":
        update(pane, clear, "#{&&:" + owns_turn + ",#{==:#{@pi_attention_mark},✓}}")
    elif event == "Interrupt":
        update(pane, {TURN: None, **clear}, owns_turn)
    elif event == "Stop":
        update(pane, mark("✓", "Codex finished"), owns_turn)


def hook_command() -> str:
    """Return the hook command, `$HOME`-relative when the script lives under home.

    Codex runs hook commands through a login shell, so `$HOME` expands. A
    relative command keeps one shared `hooks.json` correct on every host; an
    absolute one is only right where it was generated.
    """
    script = Path(__file__).resolve()
    try:
        relative = script.relative_to(Path.home().resolve())
    except ValueError:
        return "exec python3 -B " + shlex.quote(str(script))
    if any(c in str(relative) for c in "\"'$`\\"):
        return "exec python3 -B " + shlex.quote(str(script))
    return f'exec python3 -B "$HOME/{relative}"'


def owned_by_this_script(group: dict) -> bool:
    return any(
        "tmux-attention/codex_hook.py" in str(hook.get("command", ""))
        for hook in group.get("hooks", [])
    )


def install():
    root = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    path = (root / "hooks.json").resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.loads(path.read_text()) if path.exists() else {}
    before = json.dumps(data, sort_keys=True)
    hooks = data.setdefault("hooks", {})
    command = hook_command()
    for event in EVENTS:
        entry = {"hooks": [{"type": "command", "command": command}]}
        handlers = hooks.setdefault(event, [])
        # A moved directory must not leave a stale group behind: trust is keyed
        # by group index, so a leftover entry stays trusted while the new one is
        # skipped, and a stale command pointing at a missing file exits 2, which
        # PreToolUse reads as a denial. Hold the first old slot so the group
        # index, and therefore the `[hooks.state]` key, stays stable.
        mine = [i for i, group in enumerate(handlers) if owned_by_this_script(group)]
        if mine and handlers[mine[0]] == entry:
            continue
        remaining = [g for i, g in enumerate(handlers) if i not in mine]
        if mine:
            remaining.insert(mine[0], entry)
        else:
            remaining.append(entry)
        handlers[:] = remaining
    changed = json.dumps(data, sort_keys=True) != before
    if changed:
        # Replace only after the full JSON file is ready. Preserve any symlink
        # the user uses to keep hooks.json in their dotfiles.
        with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
            pending = Path(tmp.name)
            try:
                json.dump(data, tmp, indent=2, ensure_ascii=False)
                tmp.write("\n")
                tmp.flush()
                if path.exists():
                    os.chmod(pending, stat.S_IMODE(path.stat().st_mode))
                os.replace(pending, path)
            finally:
                pending.unlink(missing_ok=True)
    print(f"Registered tmux-attention in {path} as {command}. "
          "Review the hooks in Codex with /hooks.")


if __name__ == "__main__":
    if sys.argv[1:] == ["install"]:
        install()
    elif len(sys.argv) == 1:
        pane = os.environ.get("TMUX_PANE", "")
        if os.environ.get("TMUX") and re.fullmatch(r"%\d+", pane):
            try:
                handle(pane, json.load(sys.stdin))
            except (OSError, subprocess.CalledProcessError) as error:
                # Pane/server shutdown can race a hook. Reporting status is
                # best effort, including while Codex is requesting approval.
                print(f"tmux-attention: {error}", file=sys.stderr)
    else:
        raise SystemExit("Usage: python3 codex_hook.py [install]")
