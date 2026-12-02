#!/usr/bin/env python3
"""Import scanner prototype for docs/PROJECTS-PHASE-5.md.

Throwaway and read-only. It walks the owner's agent homes the way phase 5's
scan would and prints counts. Nothing here calls a model, talks to ttyld, or
writes in an agent's home.

  scan     every agent's sessions: Claude Code, Codex and Gemini CLI from
           their files, and the ACP agents from `acp`'s output (--acp). Each
           session's starting folder resolves to a project as T3 Code does
           it (docs/IMPORT.md, section 2). Per agent: sessions, readable
           folders, git checkouts (linked worktrees counted toward their
           main checkout, keyed by inode), the excluded folders, ttyl's own
           sessions; then the candidate projects and the 30-day slice; then
           the scan's time, cold (no cache) and warm (a cache of each
           file's size and mtime, as T3 keeps).
  history  what reading a session's history costs: the first owner message
           plus the latest messages, 200 at most, per agent.
  acp      `initialize` and `session/list` on each installed ACP agent,
           started in a throwaway folder under /tmp/t5. Never `session/new`
           or `session/load`. Writes the listed sessions (id, folder, time)
           to /tmp/t5/acp.json for `scan --acp`, and checks that listing
           left no session behind.
  acp-load one agent: a new session in /tmp/t5/acp-load/<agent>, a few
           one-line prompts (model calls), then `session/load` of that same
           session in a second process. Never loads a session it didn't
           make.

The script writes nothing in an agent's home, but the agents `acp` and
`acp-load` start do: logs, Gemini CLI's project registration, Cursor's
project folder, and acp-load's session. Delete what names /tmp/t5 after a
run (docs/PROJECTS-PHASE-5.md, "Measured on the owner's Mac").

Compliance (docs/PROJECTS.md, "Compliance"). It reads only:
  Claude  ~/.claude/projects/*/*.jsonl, skipping `session-owner` records
          without decoding them
  Codex   ~/.codex/sessions/, ~/.codex/session_index.jsonl, and a copy of
          ~/.codex/state_5.sqlite taken into /tmp/t5
  Gemini  ~/.gemini/projects.json and ~/.gemini/tmp/*/chats/
and, of ttyl's own, a copy of its database and the mates' resume files. It
never opens `.credentials.json`, the Keychain, ~/.codex/auth.json or
~/.gemini/google_accounts.json. A session's folder is checked with stat, and
a checkout's identity with its `.git` file, `commondir` and `HEAD`.

Output is counts only, unless --names prints the candidate projects'
folder names for the owner's own eyes. No message text is printed.

  python3 -I scripts/import-proto/import_proto.py acp
  python3 -I scripts/import-proto/import_proto.py scan --acp /tmp/t5/acp.json
  python3 -I scripts/import-proto/import_proto.py history
  python3 -I scripts/import-proto/import_proto.py acp-load antigravity

`scan --ttyl SOCKET` prints ttyld's `GET /v1/import/candidates` next to the prototype's counts
(5.1's live check). With a throwaway ttyld, `--ttyl-data` points both at its data folder for
ttyl's own sessions, and `--ttyl-runs N` times N cold scans (its cache deleted) and N warm ones.

  python3 -I scripts/import-proto/import_proto.py scan --scratch /tmp/t51/proto \\
      --ttyl /tmp/t51/s.sock --ttyl-data /tmp/t51/d --ttyl-runs 10
"""

import argparse
import collections
import glob
import hashlib
import http.client
import json
import os
import re
import shutil
import socket
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import time
import uuid

HOME = os.path.expanduser("~")
SCRATCH = "/tmp/t5"
DAY_MS = 24 * 3600 * 1000
NOW_MS = int(time.time() * 1000)

TTYL_DATA = os.path.join(HOME, "Library/Application Support/ttyl")
TTYL_DATAS = [TTYL_DATA]
TTYL_DB = os.path.join(TTYL_DATA, "ttyl.db")
TTYL_HOME = os.path.join(HOME, "ttyl")

CLAUDE_GLOB = os.path.join(HOME, ".claude/projects/*/*.jsonl")
CODEX_SESSIONS = os.path.join(HOME, ".codex/sessions")
CODEX_INDEX = os.path.join(HOME, ".codex/session_index.jsonl")
CODEX_STATE = os.path.join(HOME, ".codex/state_5.sqlite")
GEMINI_PROJECTS = os.path.join(HOME, ".gemini/projects.json")
GEMINI_CHATS = os.path.join(HOME, ".gemini/tmp/*/chats/*")

SESSION_OWNER = re.compile(rb'"type"\s*:\s*"session-owner"')
SESSION_ID = re.compile(rb'"sessionId":"([0-9a-f-]{36})"')
HISTORY_CAP = 200


def skip_line(line):
    """A `session-owner` record holds account ids: never decoded."""
    return b"session-owner" in line and SESSION_OWNER.search(line) is not None


def pct(n, d):
    return "%.1f%%" % (100.0 * n / d) if d else "n/a"


def quantiles(xs):
    if not xs:
        return "n/a"
    xs = sorted(xs)
    q = lambda p: xs[min(len(xs) - 1, int(p * len(xs)))]
    return "p50 %s, p95 %s, max %s" % (q(0.5), q(0.95), xs[-1])


# ---- exclusions -------------------------------------------------------------------------------

def tmpdirs():
    out = {"/tmp", "/private/tmp"}
    t = os.environ.get("TMPDIR") or tempfile.gettempdir()
    out.add(t.rstrip("/"))
    out.add(os.path.realpath(t).rstrip("/"))
    return out


TMP = tmpdirs()


def excluded(path):
    """docs/PROJECTS.md, "Left out": the rule that drops `path`, or None. Checked on the path as
    given and again once symlinks are resolved."""
    for p in {path.rstrip("/") or "/", os.path.realpath(path).rstrip("/") or "/"}:
        if p == "/":
            return "root"
        if p == HOME:
            return "home"
        if any(p == t or p.startswith(t + "/") for t in TMP):
            return "tmp"
        if p == HOME + "/Downloads" or p.startswith(HOME + "/Downloads/"):
            return "downloads"
        if p.startswith(HOME + "/Documents/Codex"):
            return "codex-chats"
        if any(p == d or p.startswith(d + "/") for d in TTYL_DATAS):
            return "ttyl-data"
        if p == TTYL_HOME + "/memory" or p.startswith(TTYL_HOME + "/memory/"):
            return "ttyl-memory"
        if p == TTYL_HOME + "/profiles" or p.startswith(TTYL_HOME + "/profiles/"):
            return "ttyl-mates"
    return None


# ---- git identity, from files -----------------------------------------------------------------

def read_small(path, limit=64 * 1024):
    try:
        with open(path, "rb") as f:
            return f.read(limit).decode("utf-8", "replace")
    except OSError:
        return None


class Resolver:
    """A folder to its project, as T3 Code's `resolveDirectoryProjects` does it: walk up to the
    nearest `.git`; a gitfile into `<common>/worktrees/<name>` is a linked worktree, which counts
    toward the main checkout `commondir` names, unless that repository is bare. The key is the
    checkout's inode. Memoized per folder."""

    def __init__(self):
        self.memo = {}
        self.reads = 0

    def key(self, path):
        st = os.stat(path)
        return "inode:%d:%d" % (st.st_dev, st.st_ino)

    def resolve(self, cwd):
        if cwd in self.memo:
            return self.memo[cwd]
        out = self._resolve(cwd)
        self.memo[cwd] = out
        return out

    def _resolve(self, cwd):
        if not cwd or not os.path.isabs(cwd):
            return {"state": "no-cwd"}
        rule = excluded(cwd)
        if rule:
            return {"state": "excluded", "rule": rule}
        if not os.path.isdir(cwd):
            # A deleted worktree's project is still its nearest checkout above it.
            up = os.path.dirname(cwd)
            while up not in ("/", HOME) and not os.path.isdir(up):
                up = os.path.dirname(up)
            above = self.resolve(up) if up not in ("/", HOME) else {"state": "none"}
            project = above.get("state") == "project"
            return {"state": "gone", "above": above.get("key") if project else None,
                    "above_git": project and above.get("kind") != "folder"}
        rule = excluded(cwd)
        if rule:
            return {"state": "excluded", "rule": rule}
        d = cwd
        while True:
            g = os.path.join(d, ".git")
            if os.path.isdir(g):
                return self._project(cwd, d, "repo")
            if os.path.isfile(g):
                self.reads += 1
                text = read_small(g) or ""
                m = re.match(r"gitdir:\s*(.+)", text.strip())
                if m:
                    gitdir = m.group(1).strip()
                    if not os.path.isabs(gitdir):
                        gitdir = os.path.normpath(os.path.join(d, gitdir))
                    if "/worktrees/" in gitdir:
                        self.reads += 1
                        common = (read_small(os.path.join(gitdir, "commondir")) or "").strip()
                        common = os.path.normpath(os.path.join(gitdir, common)) if common else os.path.dirname(os.path.dirname(gitdir))
                        if os.path.basename(common) == ".git" and os.path.isdir(os.path.dirname(common)):
                            main = os.path.dirname(common)
                            rule = excluded(main)
                            if rule:
                                return {"state": "excluded", "rule": rule}
                            return self._project(cwd, main, "worktree", via=d)
                        return self._project(cwd, d, "bare-worktree")
                    return self._project(cwd, d, "submodule" if "/modules/" in gitdir else "gitfile")
            parent = os.path.dirname(d)
            if parent == d or d == HOME:
                break
            d = parent
        return self._project(cwd, cwd, "folder")

    def _project(self, cwd, root, kind, via=None):
        return {"state": "project", "kind": kind, "root": root, "key": self.key(root),
                "sub": cwd != (via or root), "via": via}


# ---- ttyl's own sessions ----------------------------------------------------------------------

def ttyl_known():
    """Native ids ttyl already holds: every session's `native_id` in a copy of its database, and
    every mate's resume file. Their sessions are ttyl's own, never imported."""
    ids, dirs = set(), []
    if os.path.exists(TTYL_DB):
        os.makedirs(SCRATCH, exist_ok=True)
        dst = os.path.join(SCRATCH, "ttyl.db")
        for s in ("", "-wal", "-shm"):
            if os.path.exists(TTYL_DB + s):
                shutil.copyfile(TTYL_DB + s, dst + s)
        con = sqlite3.connect(dst)
        try:
            ids |= {r[0] for r in con.execute("SELECT native_id FROM sessions WHERE native_id IS NOT NULL")}
        except sqlite3.Error:
            pass
        try:
            for (raw,) in con.execute("SELECT dirs FROM workspaces WHERE dirs IS NOT NULL"):
                dirs += [d for d in json.loads(raw) if isinstance(d, str)]
        except (sqlite3.Error, ValueError):
            pass
        try:
            dirs += [r[0] for r in con.execute("SELECT dir FROM workspaces WHERE dir IS NOT NULL")]
        except sqlite3.Error:
            pass
        con.close()
    for f in glob.glob(os.path.join(TTYL_DATAS[-1], "mates/*/sdk/*")):
        base = os.path.basename(f)
        if base in ("session", "codex-thread") or (base.startswith("acp-") and base.endswith("-session")):
            v = (read_small(f) or "").strip()
            if v:
                ids.add(v)
    return ids, dirs


# ---- the agents' sessions ---------------------------------------------------------------------

def is_uuid(s):
    try:
        uuid.UUID(s)
        return True
    except ValueError:
        return False


def claude_meta(path, deep):
    """One Claude session file: read from the top until a `cwd` turns up. `deep` reads to the end
    for `relocated` records (the folder a resume needs now) and the latest title."""
    out = {"agent": "claude", "id": os.path.basename(path)[:-6], "path": path}
    ids = set()
    with open(path, "rb") as f:
        for line in f:
            if skip_line(line):
                continue
            if "cwd" in out and not deep:
                break
            if deep:
                # A resume or a fork carries the older conversation's id in its records.
                ids.update(m.decode() for m in SESSION_ID.findall(line))
                if b'"derived-from"' in line:
                    try:
                        ids.update(str(x) for x in (json.loads(line).get("sessions") or []) if isinstance(x, str))
                    except ValueError:
                        pass
            if "cwd" in out and not (b'"relocated"' in line or b'"custom-title"' in line or b'"ai-title"' in line):
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            t = r.get("type")
            if t == "relocated" and r.get("relocatedCwd"):
                out["relocated"] = r["relocatedCwd"]
            elif t == "custom-title":
                out["title"] = "custom"
            elif t == "ai-title" and out.get("title") != "custom":
                out["title"] = "ai"
            elif "cwd" not in out and r.get("cwd"):
                out["cwd"] = r["cwd"]
                out["entrypoint"] = r.get("entrypoint")
                out["sidechain"] = bool(r.get("isSidechain"))
    if deep:
        out["ids"] = ids
    return out


def claude_sessions(deep=False):
    out = []
    for path in glob.glob(CLAUDE_GLOB):
        m = claude_meta(path, deep)
        if not is_uuid(m["id"]):
            m["skip"] = "not-resumable"
        elif m.get("sidechain"):
            m["skip"] = "sidechain"
        m["last"] = int(os.path.getmtime(path) * 1000)
        out.append(m)
    return out


def codex_titles():
    """The newest `thread_name` per id, from the last 1 MB of session_index.jsonl."""
    titles = {}
    try:
        with open(CODEX_INDEX, "rb") as f:
            f.seek(max(0, os.path.getsize(CODEX_INDEX) - (1 << 20)))
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if r.get("id") and r.get("thread_name"):
                    titles[r["id"]] = r["thread_name"]
    except OSError:
        pass
    return titles


def codex_roots():
    """Project roots from a copy of state_5.sqlite: thread id to its project's first root."""
    if not os.path.exists(CODEX_STATE):
        return {}, {}
    os.makedirs(os.path.join(SCRATCH, "codex"), exist_ok=True)
    dst = os.path.join(SCRATCH, "codex/state_5.sqlite")
    for s in ("", "-wal", "-shm"):
        if os.path.exists(CODEX_STATE + s):
            shutil.copyfile(CODEX_STATE + s, dst + s)
    con = sqlite3.connect(dst)
    roots, archived = {}, {}
    try:
        for tid, root, arch in con.execute(
                "SELECT t.id, (SELECT r.path FROM project_roots r WHERE r.project_id = t.project_id "
                "ORDER BY r.position LIMIT 1), t.archived FROM threads t"):
            if root:
                roots[tid] = root
            archived[tid] = bool(arch)
    except sqlite3.Error:
        pass
    con.close()
    return roots, archived


def codex_sessions(deep=False):
    titles = codex_titles()
    roots, archived = codex_roots()
    out = []
    for path in glob.glob(os.path.join(CODEX_SESSIONS, "**/rollout-*.jsonl*"), recursive=True):
        m = {"agent": "codex", "path": path, "last": int(os.path.getmtime(path) * 1000)}
        if path.endswith(".zst"):
            m["skip"] = "compressed"
            out.append(m)
            continue
        with open(path, "rb") as f:
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if r.get("type") == "session_meta":
                    p = r.get("payload") or {}
                    m["id"] = p.get("id")
                    m["cwd"] = p.get("cwd")
                    m["originator"] = p.get("originator")
                    src = p.get("source")
                    if isinstance(src, dict) and src.get("subagent"):
                        m["skip"] = "subagent"
                    if p.get("forked_from_id"):
                        m["forked"] = True
                    break
        if m.get("originator") == "ttyl":
            m["skip"] = "ttyl"
        tid = m.get("id")
        if tid in roots and m.get("cwd") and excluded(m["cwd"]) == "codex-chats":
            m["cwd"] = roots[tid]
            m["from_db"] = True
        if archived.get(tid):
            m["archived"] = True
        m["title"] = "index" if tid in titles else None
        out.append(m)
    return out


def gemini_sessions(deep=False):
    """Gemini CLI: projects.json maps a folder to its short name, and each chat file's folder is
    `tmp/<name>/chats/`. Older folders are the sha256 of the path."""
    try:
        projects = (json.load(open(GEMINI_PROJECTS)) or {}).get("projects") or {}
    except (OSError, ValueError):
        projects = {}
    by_name = {}
    for folder, name in projects.items():
        by_name[name] = folder
        by_name[hashlib.sha256(folder.encode()).hexdigest()] = folder
    out = []
    for path in glob.glob(GEMINI_CHATS):
        name = path.split("/.gemini/tmp/")[1].split("/")[0]
        m = {"agent": "gemini", "path": path, "cwd": by_name.get(name),
             "last": int(os.path.getmtime(path) * 1000)}
        try:
            with open(path, "rb") as f:
                r = json.loads(f.readline())
                m["id"] = r.get("sessionId")
                if not any(gemini_owner(line) for line in f):
                    m["skip"] = "empty"
        except (OSError, ValueError):
            m["skip"] = "unreadable"
        out.append(m)
    return out


def gemini_owner(line):
    """Whether a chat record is an owner message with text."""
    try:
        r = json.loads(line)
    except ValueError:
        return False
    c = r.get("content") if isinstance(r, dict) and r.get("type") == "user" else None
    if isinstance(c, list):
        c = "".join(x.get("text") or "" for x in c if isinstance(x, dict))
    return isinstance(c, str) and bool(c.strip())


def acp_sessions(path):
    if not path or not os.path.exists(path):
        return []
    data = json.load(open(path))
    out = []
    for agent, rep in data.items():
        for s in rep.get("sessions") or []:
            out.append({"agent": agent, "id": s.get("id"), "cwd": s.get("cwd"),
                        "last": s.get("updated_ms") or 0, "title": "acp" if s.get("title") else None})
    return out


# ---- scan -------------------------------------------------------------------------------------

def gather(deep=False, acp=None):
    return (claude_sessions(deep) + codex_sessions(deep) + gemini_sessions(deep) + acp_sessions(acp))


def classify(sessions, known, resolver):
    for s in sessions:
        if s.get("skip"):
            continue
        if s.get("id") in known:
            s["skip"] = "ttyl"
            continue
        s["where"] = resolver.resolve(s.get("relocated") or s.get("cwd"))


def report(sessions, workspaces, resolver, names, days):
    agents = sorted({s["agent"] for s in sessions})
    since = NOW_MS - days * DAY_MS
    print("\n== sessions per agent (all time | last %d days) ==" % days)
    rows = [("sessions", lambda s: True),
            ("  skipped: ttyl's own", lambda s: s.get("skip") == "ttyl"),
            ("  skipped: subagent/sidechain", lambda s: s.get("skip") in ("subagent", "sidechain")),
            ("  skipped: id not resumable", lambda s: s.get("skip") == "not-resumable"),
            ("  skipped: other", lambda s: s.get("skip") in ("compressed", "unreadable", "empty")),
            ("considered", lambda s: "where" in s),
            ("  no folder recorded", lambda s: s.get("where", {}).get("state") == "no-cwd"),
            ("  folder gone", lambda s: s.get("where", {}).get("state") == "gone"),
            ("    a checkout above it", lambda s: bool(s.get("where", {}).get("above"))),
            ("  readable folder", lambda s: s.get("where", {}).get("state") in ("excluded", "project")),
            ("    excluded", lambda s: s.get("where", {}).get("state") == "excluded"),
            ("    a project", lambda s: s.get("where", {}).get("state") == "project"),
            ("      git checkout", lambda s: s.get("where", {}).get("kind") in ("repo", "gitfile", "submodule", "bare-worktree", "worktree")),
            ("      via a linked worktree", lambda s: s.get("where", {}).get("kind") == "worktree"),
            ("      in a subfolder", lambda s: s.get("where", {}).get("sub")),
            ("      plain folder (no git)", lambda s: s.get("where", {}).get("kind") == "folder"),
            ("  moved (`relocated`)", lambda s: bool(s.get("relocated"))),
            ("  project from Codex's database", lambda s: bool(s.get("from_db")))]
    print("%-34s" % "" + "".join("%18s" % a for a in agents))
    for label, f in rows:
        cells = []
        for a in agents:
            xs = [s for s in sessions if s["agent"] == a]
            n = sum(1 for s in xs if f(s))
            r = sum(1 for s in xs if f(s) and s.get("last", 0) >= since)
            cells.append("%18s" % ("%d | %d" % (n, r)))
        print("%-34s" % label + "".join(cells))
    rules = collections.Counter(s["where"]["rule"] for s in sessions if s.get("where", {}).get("state") == "excluded")
    print("excluded by rule:", dict(rules))
    eps = collections.Counter(s.get("entrypoint") for s in sessions if s["agent"] == "claude" and "where" in s)
    print("claude entrypoints among considered:", dict(eps))
    eps_p = collections.Counter(s.get("entrypoint") for s in sessions if s["agent"] == "claude" and s.get("where", {}).get("state") == "project")
    print("claude entrypoints among projects:", dict(eps_p))
    kinds = collections.Counter((s.get("entrypoint"), s["where"]["kind"]) for s in sessions
                                if s["agent"] == "claude" and s.get("where", {}).get("state") == "project")
    print("claude entrypoint x checkout kind:", dict(kinds))
    gone = collections.Counter(s.get("entrypoint") for s in sessions if s["agent"] == "claude" and s.get("where", {}).get("state") == "gone")
    print("claude entrypoints among gone folders:", dict(gone))
    titles = collections.Counter((s["agent"], s.get("title")) for s in sessions if s.get("where", {}).get("state") == "project")
    print("titles among projects:", dict(titles))

    ws_keys = {}
    for d in workspaces:
        if os.path.isdir(d):
            w = resolver.resolve(d)
            if w.get("state") == "project":
                ws_keys[w["key"]] = d
    projects = collections.OrderedDict()
    for s in sessions:
        w = s.get("where") or {}
        if w.get("state") != "project":
            continue
        p = projects.setdefault(w["key"], {"root": w["root"], "kind": w["kind"], "n": 0, "n30": 0, "last": 0,
                                           "agents": collections.Counter(), "agents30": collections.Counter(),
                                           "worktrees": set(), "paths": set()})
        p["n"] += 1
        p["agents"][s["agent"]] += 1
        p["paths"].add(s.get("relocated") or s.get("cwd"))
        if w.get("via"):
            p["worktrees"].add(w["via"])
        if s.get("last", 0) >= since:
            p["n30"] += 1
            p["agents30"][s["agent"]] += 1
        p["last"] = max(p["last"], s.get("last", 0))
    ranked = sorted(projects.items(), key=lambda kv: -kv[1]["last"])
    print("\n== candidate projects: %d (%d active in the last %d days, %d already a ttyl workspace) ==" % (
        len(ranked), sum(1 for _, p in ranked if p["n30"]), days, sum(1 for k, _ in ranked if k in ws_keys)))
    print("%4s %-6s %6s %6s %8s %5s %6s  %s" % ("#", "kind", "all", "30d", "idle", "trees", "ttyl", "agents (all time)"))
    for i, (k, p) in enumerate(ranked, 1):
        idle = (NOW_MS - p["last"]) / DAY_MS
        label = p["root"] if names else ""
        print("%4d %-6s %6d %6d %7.1fd %5d %6s  %s %s" % (
            i, p["kind"][:6], p["n"], p["n30"], idle, len(p["worktrees"]), "yes" if k in ws_keys else "",
            ", ".join("%s %d" % kv for kv in p["agents"].most_common()), label))
    multi = sum(1 for _, p in ranked if len(p["agents"]) > 1)
    print("projects with sessions from more than one agent: %d" % multi)
    dist = sorted(p["n30"] for _, p in ranked if p["n30"])
    print("sessions per active project in the slice:", quantiles(dist), "total", sum(dist))
    sym = collections.Counter()
    for _, p in ranked:
        sym[len(p["paths"])] += 1
    print("distinct folders per project:", dict(sorted(sym.items())))
    return ranked


def scan(args):
    global SCRATCH, TTYL_DB
    SCRATCH = args.scratch
    if args.ttyl_data:
        TTYL_DATAS.append(os.path.abspath(args.ttyl_data))
        TTYL_DB = os.path.join(TTYL_DATAS[-1], "ttyl.db")
    known, workspaces = ttyl_known()
    print("ttyl already holds %d native ids; %d workspace folders" % (len(known), len(workspaces)))
    times = {"cold": [], "warm": [], "deep": []}
    cache = {}
    for i in range(args.runs):
        t0 = time.perf_counter()
        sessions = gather(False, args.acp)
        r = Resolver()
        classify(sessions, known, r)
        times["cold"].append(time.perf_counter() - t0)
        if i == 0:
            first_reads = r.reads
        for s in sessions:
            if "path" in s:
                st = os.stat(s["path"])
                cache[s["path"]] = (st.st_size, st.st_mtime_ns, s)
    if args.ttyl:
        compare(sessions, workspaces, args)
    for _ in range(args.runs):
        t0 = time.perf_counter()
        hits = 0
        warm = []
        for pattern in (CLAUDE_GLOB, os.path.join(CODEX_SESSIONS, "**/rollout-*.jsonl*"), GEMINI_CHATS):
            for path in glob.glob(pattern, recursive=True):
                st = os.stat(path)
                c = cache.get(path)
                if c and c[0] == st.st_size and c[1] == st.st_mtime_ns:
                    hits += 1
                    warm.append(dict(c[2]))
        r2 = Resolver()
        for s in warm:
            s.pop("where", None)
        classify(warm, known, r2)
        times["warm"].append(time.perf_counter() - t0)
    for _ in range(max(1, args.runs // 2)):
        t0 = time.perf_counter()
        deep = gather(True, args.acp)
        classify(deep, known, Resolver())
        times["deep"].append(time.perf_counter() - t0)
    by_id = {(s["agent"], s.get("id")): s for s in deep}
    moved_project = 0
    for s in sessions:
        d = by_id.get((s["agent"], s.get("id")))
        if d and d.get("relocated"):
            s["relocated"] = d["relocated"]
        if d and d.get("title"):
            s["title"] = d["title"]
    rr = Resolver()
    for s in sessions:
        if s.get("relocated") and "where" in s:
            before = s["where"].get("key")
            s["where"] = rr.resolve(s["relocated"])
            moved_project += before != s["where"].get("key")
    report(sessions, workspaces, Resolver(), args.names, args.days)
    print("sessions whose `relocated` record moves them to another project: %d" % moved_project)
    # Claude files a session under the slug of a folder: which one, for a moved session?
    slug = lambda p: re.sub(r"[^A-Za-z0-9-]", "-", p)
    under = collections.Counter()
    for s in sessions:
        if s["agent"] == "claude" and s.get("relocated"):
            folder = os.path.basename(os.path.dirname(s["path"]))
            under["first cwd" if folder == slug(s["cwd"]) else "relocated cwd" if folder == slug(s["relocated"]) else "neither"] += 1
        elif s["agent"] == "claude" and s.get("cwd"):
            folder = os.path.basename(os.path.dirname(s["path"]))
            under["unmoved, slug matches" if folder == slug(s["cwd"]) else "unmoved, slug differs"] += 1
    print("claude files filed under the slug of:", dict(under))
    # Files that share a session id (a resume or a fork) are one conversation.
    parent = {}

    def find(x):
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    since = NOW_MS - args.days * DAY_MS
    claude_files = [s for s in sessions if s["agent"] == "claude" and s.get("where", {}).get("state") == "project"]
    for s in claude_files:
        for other in by_id.get(("claude", s["id"]), {}).get("ids") or ():
            parent[find(other)] = find(s["id"])
    for label, xs in (("all time", claude_files), ("last %d days" % args.days, [s for s in claude_files if s["last"] >= since])):
        convs = {find(s["id"]) for s in xs}
        print("claude sessions in a project, %s: %d files, %d conversations" % (label, len(xs), len(convs)))
    files = [s["path"] for s in sessions if "path" in s]
    size = sum(os.path.getsize(p) for p in files)
    print("\n== scan time, %d runs each ==" % args.runs)
    print("files %d, %.1f MB; git files read on the first run: %d" % (len(files), size / 1e6, first_reads))
    for k, xs in times.items():
        ms = [round(x * 1000) for x in xs]
        print("%-5s %s ms (median %d)" % (k, ms, statistics.median(ms)))
    print("cold: every file read from the top until its folder; warm: unchanged files reuse it;\n"
          "deep: every Claude file read to the end for `relocated` and titles. The OS page cache is warm\n"
          "after the first run: only the first cold run reads the disk.")


# ---- ttyld next to the prototype --------------------------------------------------------------

class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=120)
        self.unix_path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(self.unix_path)


def candidates_from(sock):
    conn = UnixHTTP(sock)
    t0 = time.perf_counter()
    conn.request("GET", "/v1/import/candidates")
    res = conn.getresponse()
    body = res.read()
    wall = (time.perf_counter() - t0) * 1000
    if res.status != 200:
        raise RuntimeError("ttyld answered %d" % res.status)
    return json.loads(body), wall


def proto_view(sessions, workspaces, days):
    """The prototype's sessions in ttyld's shape (docs/PROJECTS-PHASE-5.md, 5.1): per-agent rows,
    and candidates that take a gone folder's session when a checkout is above it, or a plain
    folder that is a project of its own."""
    since = NOW_MS - days * DAY_MS
    rows = collections.OrderedDict((a, collections.Counter()) for a in ("claude", "codex", "gemini"))
    projects, gone = {}, []

    def add(key, s, via):
        p = projects.setdefault(key, {"sessions": 0, "recent": 0, "agents": collections.Counter(),
                                      "worktrees": set()})
        p["sessions"] += 1
        p["agents"][s["agent"]] += 1
        p["recent"] += s.get("last", 0) >= since
        if via:
            p["worktrees"].add(via)

    for s in sessions:
        if s["agent"] not in rows:
            continue
        r = rows[s["agent"]]
        r["sessions"] += 1
        w = s.get("where") or {}
        if s.get("skip") == "ttyl":
            r["own"] += 1
        elif s.get("skip") or w.get("state") == "no-cwd":
            r["skipped"] += 1
        elif w.get("state") == "excluded":
            r["excluded"] += 1
        elif w.get("state") == "gone":
            r["gone"] += 1
            if w.get("above"):
                gone.append((s, w))
        elif w.get("state") == "project":
            r["in_project"] += 1
            r["recent"] += s.get("last", 0) >= since
            r["via_worktree"] += w.get("kind") == "worktree"
            add(w["key"], s, w.get("via"))
    for s, w in gone:
        if w.get("above_git") or w["above"] in projects:
            add(w["above"], s, None)
    resolver = Resolver()
    covered = set()
    for d in workspaces:
        if os.path.isdir(d):
            w = resolver.resolve(d)
            if w.get("state") == "project":
                covered.add(w["key"])
    return rows, projects, covered


def compare(sessions, workspaces, args):
    rows, projects, covered = proto_view(sessions, workspaces, args.days)
    view, wall = candidates_from(args.ttyl)
    theirs = {a["agent"]: a for a in view["agents"]}
    cols = ("sessions", "own", "skipped", "excluded", "gone", "in_project", "recent", "via_worktree")
    print("\n== ttyld's GET /v1/import/candidates next to the prototype (prototype | ttyld) ==")
    print("%-14s" % "" + "".join("%18s" % a for a in rows))
    differ = 0
    for c in cols:
        cells = []
        for a in rows:
            mine, its = rows[a][c], (theirs.get(a) or {}).get(c, 0)
            differ += mine != its
            cells.append("%18s" % ("%d | %d%s" % (mine, its, "" if mine == its else " *")))
        print("%-14s" % c + "".join(cells))
    ttyld = {c["key"]: c for c in view["candidates"]}
    same_keys = set(projects) & set(ttyld)

    def same(k):
        p, c = projects[k], ttyld[k]
        agents = {a["agent"]: a["sessions"] for a in c["agents"]}
        return (p["sessions"], p["recent"], dict(p["agents"]), len(p["worktrees"]), k in covered) == (
            c["sessions"], c["recent"], agents, c.get("worktrees", 0), c.get("workspace") is not None)
    agree = sum(1 for k in same_keys if same(k))
    ticked = sum(1 for k, p in projects.items() if p["recent"] and k not in covered)
    print("candidates: prototype %d, ttyld %d; same keys %d; same counts %d" % (
        len(projects), len(ttyld), len(same_keys), agree))
    print("ticked: prototype %d, ttyld %d; already a project: prototype %d, ttyld %d" % (
        ticked, sum(1 for c in view["candidates"] if c.get("ticked")),
        sum(1 for k in projects if k in covered),
        sum(1 for c in view["candidates"] if c.get("workspace") is not None)))
    print("ttyld: took %d ms (%.0f ms over the socket), truncated %s; cells that differ: %d" % (
        view["took_ms"], wall, view.get("truncated"), differ))
    if args.ttyl_runs:
        if not args.ttyl_data:
            raise SystemExit("--ttyl-runs needs --ttyl-data, to clear the throwaway's cache")
        cache = os.path.join(args.ttyl_data, "scan-cache.json")
        times = {"cold": [], "warm": []}
        for _ in range(args.ttyl_runs):
            if os.path.exists(cache):
                os.remove(cache)
            times["cold"].append(candidates_from(args.ttyl)[0]["took_ms"])
        for _ in range(args.ttyl_runs):
            times["warm"].append(candidates_from(args.ttyl)[0]["took_ms"])
        for k, xs in times.items():
            print("ttyld %-4s %s ms (median %s)" % (k, xs, statistics.median(xs)))


# ---- history ----------------------------------------------------------------------------------

def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content
                         if isinstance(b, dict) and b.get("type") in ("text", "input_text", "output_text"))
    return ""


PREAMBLE = ("<environment_context>", "<user_instructions>", "# AGENTS.md", "<permissions", "<local-command",
            "<command-name>", "<command-message>", "<system-reminder>", "Caveat:")


def claude_history(path):
    msgs, last_id = [], None
    with open(path, "rb") as f:
        for line in f:
            if skip_line(line):
                continue
            if b'"type":"user"' not in line and b'"type":"assistant"' not in line:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("isSidechain") or r.get("isMeta") or r.get("isCompactSummary"):
                continue
            m = r.get("message") or {}
            t = text_of(m.get("content")).strip()
            if not t or t.startswith(PREAMBLE):
                continue
            role = r.get("type")
            if role == "assistant" and m.get("id") and m.get("id") == last_id and msgs:
                msgs[-1] = (role, msgs[-1][1] + "\n" + t)
                continue
            last_id = m.get("id") if role == "assistant" else None
            msgs.append((role, t))
    return msgs


def codex_history(path):
    msgs = []
    with open(path, "rb") as f:
        for line in f:
            if b'"response_item"' not in line:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            p = r.get("payload") or {}
            if p.get("type") != "message" or p.get("role") not in ("user", "assistant"):
                continue
            t = text_of(p.get("content")).strip()
            if t and not t.startswith(PREAMBLE):
                msgs.append((p["role"], t))
    return msgs


def gemini_history(path):
    msgs = []
    with open(path, "rb") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("type") in ("user", "gemini"):
                c = r.get("content")
                t = text_of(c if not isinstance(c, list) else [dict(type="text", text=x.get("text", "")) for x in c if isinstance(x, dict)]).strip()
                if t:
                    msgs.append(("user" if r["type"] == "user" else "assistant", t))
    return msgs


def kept(msgs):
    """The first owner message plus the latest ones, HISTORY_CAP at most."""
    if len(msgs) <= HISTORY_CAP:
        return msgs
    first = next((m for m in msgs if m[0] == "user"), msgs[0])
    return [first] + msgs[-(HISTORY_CAP - 1):]


def history(args):
    known, _ = ttyl_known()
    readers = {"claude": claude_history, "codex": codex_history, "gemini": gemini_history}
    sessions = gather(False, None)
    r = Resolver()
    classify(sessions, known, r)
    since = NOW_MS - args.days * DAY_MS
    print("== history: the first owner message plus the latest, %d at most (sessions in a project, last %d days) ==" % (HISTORY_CAP, args.days))
    for agent, read in readers.items():
        xs = [s for s in sessions if s["agent"] == agent and s.get("where", {}).get("state") == "project"
              and s.get("last", 0) >= since and "path" in s]
        if not xs:
            print("%s: no sessions" % agent)
            continue
        ms, sizes, keep, counts, over = [], [], [], [], 0
        no_owner = one_owner = 0
        for s in xs:
            t0 = time.perf_counter()
            msgs = read(s["path"])
            owner = sum(1 for m in msgs if m[0] == "user")
            no_owner += owner == 0
            one_owner += owner == 1
            k = kept(msgs)
            ms.append(round((time.perf_counter() - t0) * 1000, 1))
            sizes.append(round(os.path.getsize(s["path"]) / 1024))
            keep.append(round(sum(len(t) for _, t in k) / 1024))
            counts.append(len(msgs))
            over += len(msgs) > HISTORY_CAP
        print("%s: %d sessions" % (agent, len(xs)))
        print("  read ms        %s, total %d ms" % (quantiles(ms), sum(ms)))
        print("  file KB        %s, total %.1f MB" % (quantiles(sizes), sum(sizes) / 1024))
        print("  messages       %s; over %d: %d" % (quantiles(counts), HISTORY_CAP, over))
        print("  owner messages none: %d, exactly one: %d" % (no_owner, one_owner))
        print("  kept text KB   %s, total %.1f MB" % (quantiles(keep), sum(keep) / 1024))
        ratio = [k / max(1, s) for k, s in zip(keep, sizes)]
        print("  kept / file    median %.3f" % statistics.median(ratio))


# ---- acp --------------------------------------------------------------------------------------

ACP = [("antigravity", "agy", ["acp"]), ("gemini", "gemini", ["--experimental-acp"]),
       ("opencode", "opencode", ["acp"]), ("cursor", "cursor-agent", ["acp"]),
       ("copilot", "copilot", ["--acp"]), ("goose", "goose", ["acp"]),
       ("qwen", "qwen", ["--acp"]), ("kimi", "kimi", ["acp"])]
SEARCH = [os.path.join(HOME, d) for d in (".local/bin", ".bun/bin", ".npm-global/bin", ".opencode/bin", ".cargo/bin")] + ["/opt/homebrew/bin", "/usr/local/bin"]


def find_cmd(cmd):
    for d in os.environ.get("PATH", "").split(":") + SEARCH:
        p = os.path.join(d, cmd)
        if d and os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


class Rpc:
    def __init__(self, argv, cwd):
        self.p = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, start_new_session=True)
        self.n = 0
        self.on_line = None

    def call(self, method, params, timeout=60):
        import select
        self.n += 1
        rid = self.n
        self.p.stdin.write((json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}) + "\n").encode())
        self.p.stdin.flush()
        end = time.time() + timeout
        buf = b""
        while time.time() < end:
            r, _, _ = select.select([self.p.stdout], [], [], max(0.0, end - time.time()))
            if not r:
                break
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("the agent exited")
            if self.on_line:
                self.on_line(line)
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("id") == rid and ("result" in msg or "error" in msg):
                if "error" in msg:
                    raise RuntimeError(str(msg["error"].get("message", msg["error"]))[:200])
                return msg["result"]
            if "method" in msg and "id" in msg:
                # A request from the agent (a permission, a file read): refuse it.
                self.p.stdin.write((json.dumps({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "not supported"}}) + "\n").encode())
                self.p.stdin.flush()
        raise RuntimeError("no answer in %ds" % timeout)

    def close(self):
        try:
            os.killpg(self.p.pid, 15)
        except OSError:
            pass
        try:
            self.p.wait(5)
        except subprocess.TimeoutExpired:
            os.killpg(self.p.pid, 9)


def list_all(rpc, params, limit=200):
    out, cursor, pages = [], None, 0
    while pages < limit:
        q = dict(params)
        if cursor:
            q["cursor"] = cursor
        r = rpc.call("session/list", q)
        out += r.get("sessions") or []
        pages += 1
        cursor = r.get("nextCursor")
        if not cursor:
            break
    return out, pages


def to_ms(v):
    if isinstance(v, (int, float)):
        return int(v if v > 1e12 else v * 1000)
    if isinstance(v, str):
        from datetime import datetime
        try:
            return int(datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            return 0
    return 0


def acp(args):
    base = os.path.join(SCRATCH, "acp")
    os.makedirs(base, exist_ok=True)
    result = {}
    for agent, cmd, argv in ACP:
        path = find_cmd(cmd)
        if not path:
            continue
        cwd = os.path.join(base, agent)
        os.makedirs(cwd, exist_ok=True)
        rep = {"installed": True}
        rpc = Rpc([path] + argv, cwd)
        try:
            t0 = time.perf_counter()
            init = rpc.call("initialize", {"protocolVersion": 1, "clientCapabilities": {
                "fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False},
                "clientInfo": {"name": "ttyl-import-proto", "version": "0"}}, timeout=90)
            rep["initialize_ms"] = round((time.perf_counter() - t0) * 1000)
            caps = (init or {}).get("agentCapabilities") or {}
            sc = caps.get("sessionCapabilities") or {}
            rep["loadSession"] = bool(caps.get("loadSession"))
            rep["sessionCapabilities"] = sorted(k for k, v in sc.items() if v is not None)
            if "list" not in sc:
                rep["list"] = "not offered"
            else:
                t0 = time.perf_counter()
                first, pages = list_all(rpc, {})
                rep["list_ms"] = round((time.perf_counter() - t0) * 1000)
                rep["pages"] = pages
                t0 = time.perf_counter()
                again, _ = list_all(rpc, {})
                rep["list_again_ms"] = round((time.perf_counter() - t0) * 1000)
                scoped, _ = list_all(rpc, {"cwd": cwd})
                rep["count"] = len(first)
                rep["count_again"] = len(again)
                rep["scoped_to_scratch"] = len(scoped)
                rep["with_cwd"] = sum(1 for s in first if s.get("cwd"))
                rep["with_title"] = sum(1 for s in first if s.get("title"))
                rep["with_time"] = sum(1 for s in first if s.get("updatedAt"))
                rep["in_scratch"] = sum(1 for s in first if (s.get("cwd") or "").startswith(SCRATCH))
                rep["sessions"] = [{"id": s.get("sessionId"), "cwd": s.get("cwd"), "title": bool(s.get("title")),
                                    "updated_ms": to_ms(s.get("updatedAt"))} for s in first]
        except Exception as e:  # noqa: BLE001 - a probe reports what failed
            rep["error"] = str(e)[:200]
        finally:
            rpc.close()
        result[agent] = rep
        shown = {k: v for k, v in rep.items() if k != "sessions"}
        print("%s: %s" % (agent, json.dumps(shown)))
    with open(os.path.join(SCRATCH, "acp.json"), "w") as f:
        json.dump(result, f)
    print("wrote %s" % os.path.join(SCRATCH, "acp.json"))


def acp_load(args):
    """On one agent, in a throwaway folder under /tmp/t5: a new session, `--turns` one-line prompts,
    then `session/load` of that same session in a second process. Measures what a replay sends
    and whether loading changes the session's `updatedAt` or its place in `session/list`. Never
    loads a session it didn't create here."""
    agent, cmd, argv = next(a for a in ACP if a[0] == args.agent)
    path = find_cmd(cmd)
    cwd = os.path.join(SCRATCH, "acp-load", args.agent)
    os.makedirs(cwd, exist_ok=True)
    init = {"protocolVersion": 1, "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False},
            "terminal": False}, "clientInfo": {"name": "ttyl-import-proto", "version": "0"}}
    rpc = Rpc([path] + argv, cwd)
    try:
        rpc.call("initialize", init, timeout=90)
        sid = rpc.call("session/new", {"cwd": cwd, "mcpServers": []}, timeout=90)["sessionId"]
        print("created %s in %s" % (sid, cwd))
        for i in range(args.turns):
            t0 = time.perf_counter()
            try:
                r = rpc.call("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "Answer with the word lantern and nothing else."}]}, timeout=120)
                print("turn %d: %s in %d ms" % (i + 1, r.get("stopReason"), (time.perf_counter() - t0) * 1000))
            except RuntimeError as e:
                print("turn %d failed: %s" % (i + 1, e))
                break
        before, _ = list_all(rpc, {})
    finally:
        rpc.close()
    mine = [s for s in before if s.get("sessionId") == sid]
    order_before = [s.get("sessionId") for s in before].index(sid) if mine else None
    print("listed before load: %s, updatedAt %s, position %s of %d" % (bool(mine), mine[0].get("updatedAt") if mine else None, order_before, len(before)))
    time.sleep(2)
    rpc = Rpc([path] + argv, cwd)
    updates = collections.Counter()
    chars = [0]

    def seen(line):
        try:
            m = json.loads(line)
        except ValueError:
            return
        if m.get("method") == "session/update":
            u = (m.get("params") or {}).get("update") or {}
            updates[u.get("sessionUpdate")] += 1
            c = u.get("content")
            if isinstance(c, dict) and isinstance(c.get("text"), str):
                chars[0] += len(c["text"])
    try:
        rpc.call("initialize", init, timeout=90)
        rpc.on_line = seen
        t0 = time.perf_counter()
        rpc.call("session/load", {"sessionId": sid, "cwd": cwd, "mcpServers": []}, timeout=120)
        print("session/load: %d ms, updates %s, text %d chars" % ((time.perf_counter() - t0) * 1000, dict(updates), chars[0]))
        after, _ = list_all(rpc, {})
    finally:
        rpc.close()
    mine2 = [s for s in after if s.get("sessionId") == sid]
    print("listed after load: updatedAt %s, position %s of %d" % (
        mine2[0].get("updatedAt") if mine2 else None, [s.get("sessionId") for s in after].index(sid) if mine2 else None, len(after)))
    print("session to clean up: %s (folder %s)" % (sid, cwd))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="part", required=True)
    s = sub.add_parser("scan")
    s.add_argument("--acp", help="the acp part's output, /tmp/t5/acp.json")
    s.add_argument("--runs", type=int, default=3)
    s.add_argument("--days", type=int, default=30)
    s.add_argument("--names", action="store_true", help="print candidate folders (not for the plan)")
    s.add_argument("--scratch", default=SCRATCH, help="where copies of databases go")
    s.add_argument("--ttyl", help="a ttyld socket: print its candidates next to these")
    s.add_argument("--ttyl-data", help="that ttyld's data folder, for ttyl's own sessions")
    s.add_argument("--ttyl-runs", type=int, default=0, help="time this many cold and warm scans")
    h = sub.add_parser("history")
    h.add_argument("--days", type=int, default=30)
    sub.add_parser("acp")
    load = sub.add_parser("acp-load")
    load.add_argument("agent", choices=[a[0] for a in ACP])
    load.add_argument("--turns", type=int, default=2)
    args = ap.parse_args()
    {"scan": scan, "history": history, "acp": acp, "acp-load": acp_load}[args.part](args)


if __name__ == "__main__":
    sys.exit(main())
