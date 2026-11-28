"""Select a pending Pi or Codex pane in the invoking tmux client."""

import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
from typing import NamedTuple


HERE = str(Path(__file__).resolve())
BADGES = "#{E:@pi_attention_badges}"
MARK = "@pi_attention_mark"


def tm(*args):
    return subprocess.check_output(["tmux", *args], text=True).rstrip("\n")


def jump_key(command):
    available = None
    for key in ("a", "j"):
        binding = subprocess.run(
            ["tmux", "list-keys", "-T", "prefix", key], capture_output=True, text=True
        )
        if binding.returncode == 0 and command in binding.stdout:
            return key
        if binding.returncode != 0 and available is None:
            available = key
    if available is None:
        raise SystemExit("tmux-attention: prefix + j and prefix + a are already bound")
    return available


def setup():
    # A user range carries the stable pane ID even outside the current session.
    badges = (
        "#{S:#{W:#{P:#{?@pi_attention_mark,#[range=user|pi#{pane_id}#{session_id}]"
        "#{@pi_attention_mark} #{session_name}:#{window_index}.#{pane_index} #[norange],}}}}"
    )
    command = "python3 " + shlex.quote(HERE) + " jump #{q:client_name}"
    key = jump_key(command)
    mouse = tm("list-keys", "-T", "root", "MouseDown1Status")
    condition = "#{m:pi%*,#{mouse_status_range}}"
    if condition not in mouse:
        fallback = mouse.split("MouseDown1Status", 1)[1].strip()
        click = (
            "python3 "
            + shlex.quote(HERE)
            + " click #{q:client_name} #{q:mouse_status_range}"
        )
        tm(
            "bind-key",
            "-T",
            "root",
            "MouseDown1Status",
            "if-shell",
            "-F",
            condition,
            "run-shell -b " + shlex.quote(click),
            fallback,
        )
    status = tm("show-options", "-gv", "status-right")
    if BADGES not in status:
        tm("set-option", "-g", "status-right", BADGES + status)
    tm(
        "set-option",
        "-g",
        "@pi_attention_badges",
        badges,
        ";",
        "bind-key",
        "-T",
        "prefix",
        key,
        "run-shell",
        "-b",
        command,
        ";",
        "set-hook",
        "-g",
        "pane-focus-in[8320]",
        "if-shell -F '#{==:#{@pi_attention_mark},✓}' { set-option -pu @pi_attention_mark }",
    )


class Entry(NamedTuple):
    pane: str
    mark: str
    stamp: int
    target: str
    address: str
    window: str
    message: str


def client_target(client):
    # The default pane of an external tmux command can belong to another session.
    for line in tm(
        "list-clients", "-F", "#{client_name}\t#{session_id}:#{window_id}.#{pane_id}"
    ).splitlines():
        name, _, target = line.partition("\t")
        if name == client:
            return target
    raise SystemExit(0)


def entries(client, preferred_session=None):
    # A window can be linked into several sessions. Prefer its address in
    # the caller's session and list each physical pane only once.
    current = preferred_session or client_target(client).partition(":")[0]
    fields = [
        "pane_id",
        MARK,
        "@pi_attention_time",
        "@pi_attention_pid",
        "session_id",
        "window_id",
        "session_name",
        "window_index",
        "pane_index",
        "window_name",
        "@pi_attention_text",
    ]
    fmt = "\t".join("#{" + field + "}" for field in fields)
    rows = tm(
        "list-panes",
        "-a",
        "-f",
        "#{&&:#{@pi_attention_mark},#{!:#{pane_dead}}}",
        "-F",
        fmt,
    )
    found = {}
    for line in rows.split("\n"):
        values = line.split("\t", len(fields) - 1)
        if len(values) != len(fields):
            continue
        pane, mark, stamp, pid, sid, wid, session, win, index, name, message = values
        if mark not in ("?", "✓") or not stamp.isdecimal() or not pid.isdecimal():
            continue
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            clear_if_same(pane, stamp, mark)
            continue
        if pane not in found or sid == current:
            found[pane] = Entry(
                pane,
                mark,
                int(stamp),
                f"{sid}:{wid}.{pane}",
                f"{session}:{win}.{index}",
                name,
                json.loads(message),
            )
    return sorted(
        found.values(), key=lambda row: (row.mark != "?", row.stamp, int(row.pane[1:]))
    )


def clear_if_same(pane, stamp, mark):
    condition = (
        "#{&&:#{==:#{@pi_attention_time},"
        + str(stamp)
        + "},#{==:#{@pi_attention_mark},"
        + mark
        + "}}"
    )
    tm("if-shell", "-F", "-t", pane, condition, f"set-option -pu -t {pane} {MARK}")


def focus(client, row):
    # Include the session in the target when the same window is linked twice.
    # Resolve from the live list again so renames and moves keep working.
    current = next(
        (
            e
            for e in entries(client, row.target.partition(":")[0])
            if e.pane == row.pane and (e.mark, e.stamp) == (row.mark, row.stamp)
        ),
        None,
    )
    if current is None:
        tm("display-message", "-c", client, "That pane no longer needs attention")
        return
    tm("switch-client", "-c", client, "-t", current.target)
    if row.mark == "✓":
        clear_if_same(row.pane, row.stamp, row.mark)


def open_picker(client):
    rows = entries(client)
    popup = [
        "tmux", "display-popup", "-E", "-c", client, "-t", client_target(client),
        "-w", "85%", "-h", "65%", "-T", " Agent panes ",
    ]
    # Complete the jump after the popup closes: tmux restores the original
    # active pane when it dismisses a popup in the same window.
    with tempfile.TemporaryDirectory(prefix="pi-attention-") as directory:
        choices = Path(directory) / "choices"
        answer = Path(directory) / "answer"
        choices.write_text(
            "".join(
                f"{i}\t{r.mark}  {r.address}  {r.window}  {r.message}\n"
                for i, r in enumerate(rows)
            ),
            encoding="utf-8",
        )
        picker_args = [
            "env",
            "FZF_DEFAULT_OPTS=",
            "FZF_DEFAULT_OPTS_FILE=/dev/null",
            "fzf",
            "--layout=reverse",
            "--no-sort",
            "--delimiter=\t",
            "--with-nth=2..",
            "--prompt=Agent pane > ",
            "--no-multi",
        ]
        if rows:
            picker_args.append("--bind=left-click:accept")
        else:
            picker_args.extend(("--header=Nothing pending", "--bind=enter:ignore"))
        picker = shlex.join(picker_args)
        command = f"{picker} < {shlex.quote(str(choices))} > {shlex.quote(str(answer))}"
        result = subprocess.run([*popup, command])
        if result.returncode == 0 and answer.exists():
            index = answer.read_text(encoding="utf-8").partition("\t")[0]
            if index.isdecimal() and int(index) < len(rows):
                focus(client, rows[int(index)])


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["setup"]:
            setup()
        elif len(sys.argv) == 3 and sys.argv[1] == "jump":
            open_picker(sys.argv[2])
        elif len(sys.argv) == 4 and sys.argv[1] == "click":
            pane, separator, session = sys.argv[3].removeprefix("pi").partition("$")
            rows = entries(sys.argv[2], separator + session)
            row = next(
                (
                    r
                    for r in rows
                    if r.pane == pane
                    and r.target.partition(":")[0] == separator + session
                ),
                None,
            )
            if row:
                focus(sys.argv[2], row)
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
