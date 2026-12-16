#!/usr/bin/env python3
"""Spike #827: which mate features work with Claude inside ttyld, next to the Bun worker.

    python3 -I scripts/spike-827-features.py <base|direct> <dir with ttyld, ttyl, ttyl-worker> [out.json]

Same throwaway ttyld as spike-827-bench.py (its own socket, data, profiles and
memory folders), two mates, one scenario per feature. Each prints PASS or FAIL
with what it saw; nothing is judged by a model.
"""
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time

MODEL = os.environ.get("BENCH_MODEL", "claude-haiku-5-5")
variant, bindir = sys.argv[1], os.path.abspath(sys.argv[2])
out_path = sys.argv[3] if len(sys.argv) > 3 else f"/tmp/s827/features-{variant}.json"
root = f"/tmp/s827/feat-{variant}"
sock = f"{root}/s.sock"
shutil.rmtree(root, ignore_errors=True)
os.makedirs(f"{root}/p/default", exist_ok=True)
os.makedirs(f"{root}/probe", exist_ok=True)

env = {k: v for k, v in os.environ.items() if not k.startswith("TTYL_")}
env.update(TTYL_SPARE="0", TTYL_SECRETS="file", TTYL_AGENT_MODELS="off", TTYL_SCAN_SKIP="opencode", TTYL_SOCKET=sock)
env["PATH"] = "/opt/homebrew/bin:" + os.path.expanduser("~/.local/bin") + ":" + env["PATH"]
cfg = {"model": MODEL}
if variant == "direct":
    cfg["claude_in_ttyld"] = True
json.dump(cfg, open(f"{root}/p/default/ttyl.json", "w"))

ttyld = None


def start_ttyld():
    global ttyld
    log = open(f"{root}/ttyld.log", "a")
    ttyld = subprocess.Popen(
        [f"{bindir}/ttyld", "--socket", sock, "--data-dir", f"{root}/d", "--profiles-dir", f"{root}/p", "--memory-dir", f"{root}/mem"],
        env=env, stdout=log, stderr=subprocess.STDOUT,
    )
    end = time.time() + 60
    while time.time() < end and not os.path.exists(sock):
        time.sleep(0.3)
    time.sleep(1)


def stop_ttyld():
    ttyld.terminate()
    try:
        ttyld.wait(20)
    except subprocess.TimeoutExpired:
        ttyld.kill()
    time.sleep(1)
    try:
        os.remove(sock)
    except OSError:
        pass


def ttyl(*args, timeout=200):
    return subprocess.run([f"{bindir}/ttyl", "--socket", sock, *args], env=env, capture_output=True, text=True, timeout=timeout)


class Unix(http.client.HTTPConnection):
    def __init__(self):
        super().__init__("localhost")

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.connect(sock)


def api(method, path, body=None):
    c = Unix()
    c.request(method, path, json.dumps(body) if body is not None else None, {"content-type": "application/json"})
    r = c.getresponse()
    data = r.read().decode()
    try:
        return r.status, json.loads(data) if data else None
    except ValueError:
        return r.status, data


def ask(mate, text, timeout=150, steer=False):
    args = ["ask", mate, text, "--wait", "--timeout", str(timeout), "--json"] + (["--steer"] if steer else [])
    r = ttyl(*args, timeout=timeout + 30)
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {"error": (r.stderr or r.stdout).strip()[:300]}


def reply_of(r):
    return (r.get("reply") or "") if isinstance(r, dict) else ""


def approvals():
    s, d = api("GET", "/v1/approvals")
    return d if isinstance(d, list) else []


def auto(mode):
    """Answers every approval: mode 'allow' or 'deny'. Returns a stop function and the list of cards seen."""
    seen, stop = [], threading.Event()

    def loop():
        while not stop.is_set():
            for a in approvals():
                aid = a.get("id")
                if aid and aid not in [s.get("id") for s in seen]:
                    seen.append(a)
                    ttyl(mode, str(aid), timeout=30)
            time.sleep(0.5)

    t = threading.Thread(target=loop, daemon=True)
    t.start()
    return (lambda: (stop.set(), t.join(3))), seen


def messages(mate_id):
    s, d = api("GET", f"/v1/mates/{mate_id}/messages")
    return d if isinstance(d, list) else (d or {}).get("messages", []) if isinstance(d, dict) else []


def mate_id(name):
    s, d = api("GET", "/v1/mates")
    for m in d if isinstance(d, list) else []:
        if m.get("name") == name:
            return m["id"]


def pids_named(pattern):
    out = subprocess.run(["pgrep", "-f", pattern], capture_output=True, text=True).stdout.split()
    return [int(p) for p in out]


results = []


ONLY = [x for x in os.environ.get("ONLY", "").split(",") if x]


def scenario(name):
    def deco(fn):
        if ONLY and not any(o.lower() in name.lower() for o in ONLY):
            return fn
        t0 = time.time()
        try:
            ok, detail = fn()
        except Exception as e:  # a harness error is a FAIL with its reason
            ok, detail = False, f"harness: {e!r}"
        row = {"feature": name, "pass": bool(ok), "detail": str(detail)[:300], "s": round(time.time() - t0, 1)}
        results.append(row)
        print(("PASS " if ok else "FAIL ") + name + " :: " + row["detail"], flush=True)
        return fn

    return deco


try:
    start_ttyld()
    for n in ("m1", "m2"):
        ttyl("new", "--name", n)
    time.sleep(8)
    m1, m2 = mate_id("m1"), mate_id("m2")
    # The default mode is auto (Claude Code's own classifier decides). Ask makes every
    # tool call outside memory a card, which is what these scenarios test.
    for mid in (m1, m2):
        api("PATCH", f"/v1/mates/{mid}", {"permission_mode": "ask"})
    time.sleep(4)

    @scenario("reply tool with suggested options")
    def _():
        r = ask("m1", "Ask me which colour I prefer, using your reply tool with the options red and blue.")
        return len(r.get("options") or []) >= 2, f"options={r.get('options')} reply={reply_of(r)[:80]!r}"

    @scenario("set_status and notify tools return their acks")
    def _():
        r = ask("m1", "Call set_status with state working and note 'probing', then call notify with body 'probe', then reply with the exact text each tool returned, separated by ' | '.")
        t = reply_of(r)
        return "ok" in t and "notified" in t, t[:200]

    @scenario("permission card: allow runs the command")
    def _():
        mark = f"{root}/probe/allow"
        stop, seen = auto("allow")
        r = ask("m1", f"Run the shell command `touch {mark}` and then reply with the single word: done")
        stop()
        return os.path.exists(mark) and len(seen) >= 1, f"cards={len(seen)} file={os.path.exists(mark)} reply={reply_of(r)[:60]!r}"

    @scenario("permission card: deny blocks the command")
    def _():
        mark = f"{root}/probe/deny"
        stop, seen = auto("deny")
        r = ask("m1", f"Run the shell command `touch {mark}` and then reply with the single word: done")
        stop()
        return (not os.path.exists(mark)) and len(seen) >= 1, f"cards={len(seen)} file={os.path.exists(mark)} reply={reply_of(r)[:80]!r}"

    @scenario("memory writes need no card")
    def _():
        stop, seen = auto("deny")
        r = ask("m1", "Use the Write tool to create the file probe.md in your project memory folder (the $TTYL_PROJECT_MEMORY/memory folder named in your instructions) with the text hi, then reply with the single word: done")
        stop()
        found = [os.path.join(d, f) for d, _, fs in os.walk(f"{root}/mem") for f in fs if f == "probe.md"]
        return bool(found) and len(seen) == 0, f"cards={len(seen)} file={found[:1]} reply={reply_of(r)[:60]!r}"

    @scenario("stop ends the running turn and its command")
    def _():
        stop, seen = auto("allow")
        box = {}
        t = threading.Thread(target=lambda: box.update(r=ask("m1", "Run the shell command `sleep 61` and then reply with the single word: done", timeout=60)))
        t.start()
        time.sleep(10)
        running = len(pids_named("sleep 61"))
        st, _ = api("POST", f"/v1/mates/{m1}/stop")
        time.sleep(4)
        left = len(pids_named("sleep 61"))
        t.join(70)
        r2 = ask("m1", "Reply with the single word: ok", timeout=40)
        stop()
        return running >= 1 and "ok" in reply_of(r2).lower(), f"sleep before={running} after={left} next reply={reply_of(r2)[:40]!r} stop={st}"

    @scenario("steer a message into a running turn")
    def _():
        stop, seen = auto("allow")
        box = {}
        t = threading.Thread(target=lambda: box.update(r=ask("m2", "Run the shell command `sleep 15` and then reply with the single word: first", timeout=90)))
        t.start()
        time.sleep(7)
        r2 = ask("m2", "Also put the word banana in your final reply.", steer=True, timeout=90)
        t.join(100)
        stop()
        text = reply_of(box.get("r", {})) + " || " + reply_of(r2)
        return "banana" in text.lower(), text[:200]

    @scenario("a second message waits its turn (queue)")
    def _():
        stop, seen = auto("allow")
        box = {}
        t = threading.Thread(target=lambda: box.update(r=ask("m2", "Run the shell command `sleep 8` and then reply with the single word: one", timeout=90)))
        t.start()
        time.sleep(3)
        r2 = ask("m2", "Reply with the single word: two", timeout=90)
        t.join(100)
        stop()
        a, b = reply_of(box.get("r", {})).lower(), reply_of(r2).lower()
        return "one" in a and "two" in b, f"{a[:30]!r} then {b[:30]!r}"

    @scenario("handoff between mates")
    def _():
        r = ask("m1", "Use the handoff tool to hand m2 this task: reply with the word relay. Then reply with the single word: handed")
        time.sleep(25)
        got = [m for m in messages(m2) if "relay" in (m.get("text") or "").lower()]
        return len(got) >= 1 and "handed" in reply_of(r).lower(), f"m2 saw {len(got)} message(s) with relay; m1 said {reply_of(r)[:40]!r}"

    @scenario("recall and crew tools answer")
    def _():
        r = ask("m1", "Call the recall tool with query 'zzzxxq' and the crew tool, then reply with the first six words each returned.")
        t = reply_of(r)
        return len(t) > 10 and "isn't available" not in t and "error" not in t.lower(), t[:200]

    @scenario("a subagent runs and shows as a chip")
    def _():
        stop, seen = auto("allow")
        r = ask("m1", "Use the Agent tool (general-purpose) to work out 17 * 3 and then tell me the number.", timeout=120)
        stop()
        s, d = api("GET", f"/v1/mates/{m1}/subagents")
        n = len(d) if isinstance(d, list) else len((d or {}).get("subagents", [])) if isinstance(d, dict) else 0
        return "51" in reply_of(r) and n >= 1, f"reply={reply_of(r)[:40]!r} subagent panels={n}"

    @scenario("a file in $TTYL_ARTIFACTS is published when the turn ends")
    def _():
        stop, seen = auto("allow")
        r = ask("m1", "Write the text hello into the file probe-note.md in the folder named by $TTYL_ARTIFACTS (the path is in your instructions), then reply with the single word: done")
        time.sleep(3)
        stop()
        found = [os.path.join(d, f) for d, _, fs in os.walk(f"{root}/d") for f in fs if f == "probe-note.md"]
        st, arts = api("GET", "/v1/artifacts")
        n = len(arts) if isinstance(arts, list) else len((arts or {}).get("artifacts", [])) if isinstance(arts, dict) else 0
        return bool(found) and n >= 1, f"file={found[:1]} artifacts listed={n}"

    @scenario("a background command wakes the mate when it ends")
    def _():
        stop, seen = auto("allow")
        r = ask("m2", "Start `sleep 6; echo bgdone-827` as a background command (run_in_background), reply with the word started right away, and when it finishes tell me what it printed.", timeout=60)
        time.sleep(25)
        stop()
        got = [m for m in messages(m2) if "bgdone-827" in (m.get("text") or "")]
        return len(got) >= 1, f"first reply={reply_of(r)[:40]!r}; messages mentioning the ending: {len(got)}"

    @scenario("/compact typed by the owner runs as a command")
    def _():
        r = ask("m2", "/compact", timeout=120)
        t = reply_of(r)
        return t.strip().lower().startswith("ran /compact"), t[:160]

    @scenario("claude killed under a mate: the next message still answers")
    def _():
        victims = []
        rows = subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True).stdout.splitlines()
        tt = {int(l.split(None, 2)[0]): int(l.split(None, 2)[1]) for l in rows if len(l.split(None, 2)) == 3}
        cmd = {int(l.split(None, 2)[0]): l.split(None, 2)[2] for l in rows if len(l.split(None, 2)) == 3}
        for pid, c in cmd.items():
            if "claude" in c.split()[0] and "stream-json" in c:
                p, depth = pid, 0
                while p and depth < 4:
                    if p == ttyld.pid:
                        victims.append(pid)
                        break
                    p, depth = tt.get(p, 0), depth + 1
        if not victims:
            return False, "no claude under ttyld"
        os.kill(victims[0], 9)
        time.sleep(3)
        r = ask("m1", "Reply with the single word: back", timeout=90)
        r2 = ask("m2", "Reply with the single word: back", timeout=90)
        return "back" in (reply_of(r) + reply_of(r2)).lower(), f"killed {victims[0]}; replies {reply_of(r)[:30]!r} {reply_of(r2)[:30]!r}"

    @scenario("the conversation resumes after ttyld restarts")
    def _():
        r = ask("m1", "Remember: the code word is pineapple-827. Reply with the single word: ok")
        stop_ttyld()
        start_ttyld()
        time.sleep(6)
        r2 = ask("m1", "What is the code word I told you? Reply with just the word.", timeout=120)
        return "pineapple" in reply_of(r2).lower(), f"after restart: {reply_of(r2)[:60]!r}"

    @scenario("a send_file / artifact tool call works")
    def _():
        ws = f"{root}/p/default/workspaces/{m2}"
        os.makedirs(ws, exist_ok=True)
        p = f"{ws}/send.txt"
        open(p, "w").write("hello")
        stop, seen = auto("allow")
        r = ask("m2", f"Use the send_file tool to send {p}, then reply with the text the tool returned.", timeout=90)
        stop()
        return "sent" in reply_of(r).lower(), reply_of(r)[:160]

    @scenario("browser tools answer")
    def _():
        r = ask("m2", "Call the browser_tabs tool and reply with the text it returned (first 12 words).", timeout=90)
        t = reply_of(r)
        return "isn't available" not in t and len(t) > 3, t[:160]
finally:
    json.dump(results, open(out_path, "w"), indent=1)
    leftovers = []
    try:
        rows = subprocess.run(["ps", "-axo", "pid=,ppid="], capture_output=True, text=True).stdout.splitlines()
        kids = {}
        for l in rows:
            a, b = l.split()
            kids.setdefault(int(b), []).append(int(a))
        todo = [ttyld.pid] if ttyld else []
        while todo:
            p = todo.pop()
            leftovers.append(p)
            todo.extend(kids.get(p, []))
    except Exception:
        pass
    if ttyld:
        ttyld.terminate()
        time.sleep(2)
    for p in leftovers:
        try:
            os.kill(p, 9)
        except OSError:
            pass
print("wrote", out_path)
