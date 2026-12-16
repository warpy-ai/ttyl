#!/usr/bin/env python3
"""Spike #827 harness: footprint, process count and time to first token for
three mates, on today's Bun worker or with Claude inside ttyld.

    python3 -I scripts/spike-827-bench.py <base|direct> <dir with ttyld, ttyl, ttyl-worker> [out.json]

It starts a throwaway ttyld (own socket, data and profiles folders, the
spare worker off, the real HOME so `claude` finds its login), writes the
profile's `ttyl.json` (the `direct` variant sets `claude_in_ttyld`), makes
three mates and measures them with macOS `footprint`. Each message asks for
a one-word reply, so the cost is the engine's, not the model's.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time

MODEL = os.environ.get("BENCH_MODEL", "claude-haiku-5-5")
MATES = 3
variant, bindir = sys.argv[1], os.path.abspath(sys.argv[2])
out_path = sys.argv[3] if len(sys.argv) > 3 else f"/tmp/s827/result-{variant}.json"
root = f"/tmp/s827/run-{variant}"
sock = f"{root}/s.sock"
shutil.rmtree(root, ignore_errors=True)
os.makedirs(f"{root}/p/default", exist_ok=True)

env = {k: v for k, v in os.environ.items() if not k.startswith("TTYL_")}
env.update(
    TTYL_SPARE="1" if os.environ.get("BENCH_SPARE") else "0",
    TTYL_SECRETS="file",
    TTYL_AGENT_MODELS="off",
    TTYL_SCAN_SKIP="opencode",
    TTYL_SOCKET=sock,
    RUST_LOG="ttyld=info",
)
env["PATH"] = "/opt/homebrew/bin:" + os.path.expanduser("~/.local/bin") + ":" + env["PATH"]

cfg = {"model": MODEL}
if variant == "direct":
    cfg["claude_in_ttyld"] = True
json.dump(cfg, open(f"{root}/p/default/ttyl.json", "w"))

log = open(f"{root}/ttyld.log", "w")
ttyld = subprocess.Popen(
    [f"{bindir}/ttyld", "--socket", sock, "--data-dir", f"{root}/d", "--profiles-dir", f"{root}/p", "--memory-dir", f"{root}/mem"],
    env=env, stdout=log, stderr=subprocess.STDOUT,
)


def ttyl(*args, timeout=180):
    return subprocess.run([f"{bindir}/ttyl", "--socket", sock, *args], env=env, capture_output=True, text=True, timeout=timeout)


def procs():
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,comm="], capture_output=True, text=True).stdout
    rows = {}
    for line in out.splitlines():
        p = line.split(None, 2)
        if len(p) == 3:
            rows[int(p[0])] = (int(p[1]), p[2])
    return rows


def tree():
    rows = procs()
    kids = {}
    for pid, (ppid, _) in rows.items():
        kids.setdefault(ppid, []).append(pid)
    out, todo = [], [ttyld.pid]
    while todo:
        p = todo.pop()
        out.append((p, rows.get(p, (0, "?"))[1]))
        todo.extend(kids.get(p, []))
    return out


def footprint(pid):
    r = subprocess.run(["footprint", str(pid)], capture_output=True, text=True).stdout
    m = re.search(r"phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)", r)
    if not m:
        return None
    return float(m.group(1)) * {"KB": 1 / 1024, "MB": 1, "GB": 1024}[m.group(2)]


def sample(label):
    groups = {"ttyld": 0.0, "worker": 0.0, "claude": 0.0, "other": 0.0}
    counts = {"worker": 0, "claude": 0, "other": 0}
    for pid, comm in tree():
        mb = footprint(pid)
        if mb is None:
            continue
        name = os.path.basename(comm)
        if pid == ttyld.pid:
            groups["ttyld"] += mb
        elif "ttyl-worker" in name:
            groups["worker"] += mb
            counts["worker"] += 1
        elif name.startswith("claude") or "/claude" in comm or re.fullmatch(r"\d+\.\d+\.\d+", name):
            groups["claude"] += mb
            counts["claude"] += 1
        else:
            groups["other"] += mb
            counts["other"] += 1
    total = sum(groups.values())
    procs_n = 1 + sum(counts.values())
    res = {"label": label, "mb": {k: round(v, 1) for k, v in groups.items()}, "total_mb": round(total, 1), "processes": procs_n, "counts": counts}
    print(json.dumps(res), flush=True)
    return res


def wait_for(cond, secs, what):
    end = time.time() + secs
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.5)
    print(f"timed out waiting for {what}", flush=True)
    return False


results = {"variant": variant, "model": MODEL, "samples": [], "ttft": []}
try:
    if not wait_for(lambda: os.path.exists(sock), 60, "ttyld socket"):
        raise SystemExit(1)
    time.sleep(1)
    for i in range(1, MATES + 1):
        r = ttyl("new", "--name", f"m{i}")
        print(r.stdout.strip(), r.stderr.strip(), flush=True)
    results["samples"].append(sample("0 mates, just started"))

    def claudes():
        return sum(1 for _, c in tree() if re.fullmatch(r"\d+\.\d+\.\d+", os.path.basename(c)) or os.path.basename(c).startswith("claude"))

    wait_for(lambda: claudes() >= MATES, 90, "three claude sessions")
    time.sleep(20)
    results["samples"].append(sample("idle, 3 mates up"))

    def ask(mate, text, kind):
        t0 = time.time()
        r = ttyl("ask", mate, text, "--wait", "--timeout", "150", "--json")
        dt = time.time() - t0
        ok = r.returncode == 0
        results["ttft"].append({"mate": mate, "kind": kind, "wall_s": round(dt, 2), "ok": ok, "reply": (r.stdout.strip()[:120] if ok else r.stderr.strip()[:200])})
        print(json.dumps(results["ttft"][-1]), flush=True)

    for i in range(1, MATES + 1):
        ask(f"m{i}", "Reply with the single word: ok", "first message")
    for i in range(1, MATES + 1):
        ask(f"m{i}", "Reply with the single word: ok", "second message")
    results["samples"].append(sample("idle after two turns each"))

    # Mid-turn: every mate runs a 30 s shell command, approvals answered by a loop.
    stop = threading.Event()

    def allow_loop():
        while not stop.is_set():
            r = ttyl("approvals", timeout=30).stdout
            for m in re.finditer(r"\b([a-z]{5})\b", r):
                pass
            for line in r.splitlines():
                m = re.match(r"\s*(?:#?\d+\s+)?([a-z]{5})\b", line)
                if m:
                    ttyl("allow", m.group(1), timeout=30)
            time.sleep(1)

    threading.Thread(target=allow_loop, daemon=True).start()
    ts = [threading.Thread(target=ask, args=(f"m{i}", "Run the shell command `sleep 30` and then reply with the single word: done", "mid-turn")) for i in range(1, MATES + 1)]
    for t in ts:
        t.start()
    time.sleep(14)
    results["samples"].append(sample("mid-turn, 3 mates running `sleep 30`"))
    for t in ts:
        t.join()
    stop.set()
    results["samples"].append(sample("idle after the long turn"))
finally:
    json.dump(results, open(out_path, "w"), indent=1)
    leftovers = [t for t in tree() if t[0] != ttyld.pid]
    ttyld.terminate()
    try:
        ttyld.wait(15)
    except subprocess.TimeoutExpired:
        ttyld.kill()
    time.sleep(1)
    # Leave nothing behind: anything still in ttyld's tree goes.
    for pid, _ in leftovers:
        try:
            os.kill(pid, 9)
        except OSError:
            pass
print("wrote", out_path)
