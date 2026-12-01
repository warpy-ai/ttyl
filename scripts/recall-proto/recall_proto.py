#!/usr/bin/env python3
"""Recall index prototype for docs/PROJECTS-PHASE-3.md, 3.5.

Throwaway. Measures whether SQLite FTS5 finds related past sessions well
enough, or whether 3.5 needs embeddings.

  build   read the owner's Claude and Codex sessions in place (read-only) and
          write a derived index to out/recall.db
  measure rank every other session for each session's first request and
          report recall@5 against "edited a file in common"

The transcripts are never copied. out/ holds only the derived index (title,
first request, outcome, edited paths) and is gitignored.

The embeddings arm runs only with --embeddings. It never downloads a model
unless --allow-download is also given. See RESULTS.md.
"""

import argparse
import collections
import glob
import json
import math
import os
import random
import re
import sqlite3
import statistics
import time
from dataclasses import dataclass, field

HOME = os.path.expanduser("~")
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
DB = os.path.join(OUT, "recall.db")

CLAUDE_GLOB = HOME + "/.claude/projects/*/*.jsonl"
CLAUDE_SUBAGENT_GLOB = HOME + "/.claude/projects/*/*/subagents/**/*.jsonl"
CODEX_GLOB = HOME + "/.codex/sessions/**/*.jsonl"
CODEX_INDEX = HOME + "/.codex/session_index.jsonl"

EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
WRAP_UP_TOOL = "mcp__ccd_turn__wrap_up"
# Paths that are bookkeeping, not the work: scratchpads, agent memory.
NOT_WORK = ("/tmp/", "/private/tmp/", "/private/var/", "/var/folders/",
            HOME + "/.claude/", HOME + "/.codex/")
WORKTREE = re.compile(r"/\.claude/worktrees/[^/]+(?=/|$)|/\.worktrees/[^/]+(?=/|$)")
PATCH_FILE = re.compile(r"^\*\*\* (?:Update|Add|Delete) File: (.+)$|^\*\*\* Move to: (.+)$", re.M)
WRAPPER_BLOCKS = re.compile(
    r"<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|"
    r"command-message|bash-stdout|bash-stderr|ide_opened_file|ide_selection|ide_diagnostics|"
    r"browser_instruction)>.*?</\1>", re.S)
WRAPPER_TAGS = re.compile(
    r"</?(command-name|command-args|bash-input|uploaded_files)>|</?(channel|pasted_content)\b[^>]*>")
LINE_MARKERS = (b'"type":"user"', b'"type":"assistant"', b'"type":"custom-title"',
                b'"type":"ai-title"', b'"type":"relocated"', b'"type":"derived-from"')


@dataclass
class Session:
    id: str
    source: str
    cwd: str = ""
    started: str = ""
    title: str = ""
    first_request: str = ""
    outcome: str = ""
    outcome_kind: str = "none"  # wrap_up | last_reply | none
    relocated: str = ""
    links: set = field(default_factory=set)  # sessions this one resumed or forked
    edits: list = field(default_factory=list)  # (raw path, via_subagent)


def user_text(content):
    parts = [content] if isinstance(content, str) else [
        c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text"]
    text = WRAPPER_TAGS.sub(" ", WRAPPER_BLOCKS.sub(" ", "\n".join(parts))).strip()
    if (not text or text.startswith("Caveat: The messages below")
            or text.startswith("[Request interrupted") or re.fullmatch(r"/\S+", text)):
        return ""
    return text


def summary_line(text):
    for line in text.splitlines():
        line = line.strip(" #*>-`")
        if line:
            return line[:300]
    return ""


def edit_path(tool_input):
    return tool_input.get("file_path") or tool_input.get("notebook_path") or ""


def parse_claude(path, s, subagent):
    titles = {}
    last_reply = ""
    with open(path, "rb") as fh:
        for raw in fh:
            if not any(m in raw for m in LINE_MARKERS):
                continue
            try:
                d = json.loads(raw)
            except ValueError:
                continue
            kind = d.get("type")
            if not subagent:
                if not s.cwd and d.get("cwd"):
                    s.cwd = d["cwd"]
                if not s.started and d.get("timestamp"):
                    s.started = d["timestamp"]
                if d.get("sessionId") and d["sessionId"] != s.id:
                    s.links.add(d["sessionId"])
            if kind in ("custom-title", "ai-title"):
                titles[kind] = d.get("customTitle") or d.get("aiTitle") or ""
            elif kind == "relocated":
                s.relocated = d.get("relocatedCwd", "")
            elif kind == "derived-from":
                s.links.update(x.get("id") for x in d.get("sessions") or [] if isinstance(x, dict))
            elif kind == "user" and not subagent and not s.first_request and not d.get("isMeta"):
                s.first_request = user_text((d.get("message") or {}).get("content"))[:4000]
            elif kind == "assistant":
                for block in (d.get("message") or {}).get("content") or []:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") == "tool_use":
                        name, inp = block.get("name"), block.get("input") or {}
                        if name in EDIT_TOOLS and edit_path(inp):
                            s.edits.append((edit_path(inp), subagent))
                        elif name == WRAP_UP_TOOL and not subagent and inp.get("recap"):
                            s.outcome, s.outcome_kind = inp["recap"][:300], "wrap_up"
                    elif block.get("type") == "text" and not subagent and block.get("text", "").strip():
                        last_reply = block["text"]
    if not subagent:
        s.title = titles.get("custom-title") or titles.get("ai-title") or ""
        if s.outcome_kind == "none" and summary_line(last_reply):
            s.outcome, s.outcome_kind = summary_line(last_reply), "last_reply"


def parse_codex(path, titles):
    s = None
    last_reply = ""
    with open(path, "rb") as fh:
        for raw in fh:
            d = json.loads(raw)
            p = d.get("payload") or {}
            if d.get("type") == "session_meta":
                s = Session(id=p["id"], source="codex", cwd=p.get("cwd", ""),
                            started=p.get("timestamp", ""), title=titles.get(p["id"], ""))
                if p.get("forked_from_id"):
                    s.links.add(p["forked_from_id"])
                continue
            if s is None:
                continue
            if d.get("type") == "event_msg" and p.get("type") == "item_completed":
                item = p.get("item") or {}
                text = " ".join(c.get("text", "") for c in item.get("content") or [] if isinstance(c, dict))
                if item.get("type") == "UserMessage" and not s.first_request:
                    s.first_request = user_text(text)[:4000]
                elif item.get("type") == "AgentMessage" and text.strip():
                    last_reply = text
                elif item.get("type") == "FileChange":
                    for fpath, change in (item.get("changes") or {}).items():
                        s.edits.append((fpath, False))
                        if isinstance(change, dict) and change.get("move_path"):
                            s.edits.append((change["move_path"], False))
            elif d.get("type") == "response_item" and p.get("type") in ("custom_tool_call", "function_call"):
                body = p.get("input") or p.get("arguments") or ""
                for m in PATCH_FILE.finditer(body if isinstance(body, str) else ""):
                    s.edits.append(((m.group(1) or m.group(2)).strip(), False))
    if s is not None and summary_line(last_reply):
        s.outcome, s.outcome_kind = summary_line(last_reply), "last_reply"
    return s


def read_sessions():
    sessions = {}
    for path in glob.glob(CLAUDE_GLOB):
        s = Session(id=os.path.basename(path)[:-len(".jsonl")], source="claude")
        parse_claude(path, s, subagent=False)
        sessions[s.id] = s
    orphans = 0
    for path in glob.glob(CLAUDE_SUBAGENT_GLOB, recursive=True):
        parent = path.split("/subagents/")[0].rsplit("/", 1)[1]
        if parent in sessions:
            parse_claude(path, sessions[parent], subagent=True)
        else:
            orphans += 1
    titles = {}
    if os.path.exists(CODEX_INDEX):
        for line in open(CODEX_INDEX):
            row = json.loads(line)
            titles[row["id"]] = row.get("thread_name") or ""
    for path in glob.glob(CODEX_GLOB, recursive=True):
        s = parse_codex(path, titles)
        if s is not None:
            sessions[s.id] = s
    return sessions, orphans


def relocations(sessions):
    """Old cwd -> new cwd, from Claude's relocated records (repo renames, moves)."""
    moves = {}
    for s in sessions.values():
        if s.relocated and s.cwd and s.relocated != s.cwd:
            moves[s.cwd.rstrip("/") + "/"] = s.relocated.rstrip("/") + "/"
    return sorted(moves.items(), key=lambda kv: -len(kv[0]))


def canonical(path, cwd, moves):
    """One key per file across worktrees and renames. None for non-work paths."""
    if not path:
        return None
    if not os.path.isabs(path):
        path = os.path.join(cwd or "/", path)
    path = os.path.normpath(path)
    if path.startswith(NOT_WORK):
        return None
    for old, new in moves:
        if path.startswith(old):
            path = new + path[len(old):]
            break
    return WORKTREE.sub("", path)


def build(args):
    os.makedirs(OUT, exist_ok=True)
    t0 = time.perf_counter()
    sessions, orphans = read_sessions()
    t_read = time.perf_counter() - t0
    moves = relocations(sessions)
    if os.path.exists(DB):
        os.remove(DB)
    db = sqlite3.connect(DB)
    db.executescript("""
        CREATE TABLE sessions(rowid INTEGER PRIMARY KEY, id TEXT UNIQUE, source TEXT, project TEXT,
          started TEXT, title TEXT, first_request TEXT, outcome TEXT, outcome_kind TEXT);
        CREATE TABLE edits(session_id TEXT, path TEXT, via_subagent INT);
        CREATE TABLE links(a TEXT, b TEXT);
    """)
    excluded = 0
    for s in sessions.values():
        project = canonical(s.relocated or s.cwd, "/", moves) or (s.relocated or s.cwd)
        db.execute("INSERT INTO sessions(id, source, project, started, title, first_request, outcome, outcome_kind)"
                   " VALUES (?,?,?,?,?,?,?,?)",
                   (s.id, s.source, project, s.started, s.title, s.first_request, s.outcome, s.outcome_kind))
        seen = set()
        for raw, via_subagent in s.edits:
            key = canonical(raw, s.cwd, moves)
            if key is None:
                excluded += 1
            elif (key, via_subagent) not in seen:
                seen.add((key, via_subagent))
                db.execute("INSERT INTO edits VALUES (?,?,?)", (s.id, key, int(via_subagent)))
        db.executemany("INSERT INTO links VALUES (?,?)", [(s.id, b) for b in s.links if b])
    db.commit()
    timings = {}
    for tokenizer in ("unicode61", "porter"):
        timings[tokenizer] = build_fts(db, tokenizer)
    stats = dict(db.execute("SELECT 'sessions', count(*) FROM sessions").fetchall())
    print(f"read {len(sessions)} sessions ({orphans} orphan subagent files) in {t_read:.1f}s; "
          f"{excluded} edits to scratch or memory paths dropped; {len(moves)} relocations applied")
    for tokenizer, (secs, size) in timings.items():
        print(f"fts5 {tokenizer}: built {stats['sessions']} rows in {secs * 1000:.0f} ms, {size / 1024:.0f} KB on disk")
    db.close()


def build_fts(db, tokenizer):
    """Each tokenizer's index lives in its own file so its size and build time stand alone."""
    path = os.path.join(OUT, f"fts-{tokenizer}.db")
    if os.path.exists(path):
        os.remove(path)
    rows = db.execute("SELECT rowid, title, first_request, outcome FROM sessions").fetchall()
    t0 = time.perf_counter()
    fts = sqlite3.connect(path)
    spec = "porter unicode61 remove_diacritics 2" if tokenizer == "porter" else "unicode61 remove_diacritics 2"
    fts.execute(f"CREATE VIRTUAL TABLE fts USING fts5(title, first_request, outcome, tokenize='{spec}')")
    fts.executemany("INSERT INTO fts(rowid, title, first_request, outcome) VALUES (?,?,?,?)", rows)
    fts.execute("INSERT INTO fts(fts) VALUES ('optimize')")
    fts.commit()
    secs = time.perf_counter() - t0
    fts.execute("VACUUM")
    fts.close()
    return secs, os.path.getsize(path)


# ---------------------------------------------------------------- measure

STOPWORDS = set("""
a about above after again all also am an and any are as at be because been before being below between both
but by can could did do does doing done down during each few for from further had has have having he her here
hers him his how i if in into is it its itself just let lets like me more most my myself no nor not now of off
on once only or other our ours out over own same she should so some such than that the their them then there
these they this those through to too under until up very was we were what when where which while who whom why
will with would you your yours yourself please want need make sure ok okay yes go get got one two use using
""".split())


def query_terms(text, df, cap):
    """Distinct words of the request, rarest first, dropping words only the query's own row has.
    cap 0 keeps every word; a cap keeps the rarest, which measured worse (RESULTS.md)."""
    words = {w for w in re.findall(r"[^\W_]+", text.lower()) if len(w) > 1 and w not in STOPWORDS}
    words = sorted((w for w in words if df.get(w, 0) > 1), key=lambda w: (df[w], w))
    return words[:cap] if cap else words


MACHINE_STARTS = (
    ("scheduled task", "<scheduled-task"),
    ("review fork", "# Hermes "),
    ("continuation", "This session is being continued from a previous conversation"),
    ("handoff", "Background (from the session that started this one)"),
    ("ttyl wake", "<wake "),
)
SCRATCH_CWDS = ("/tmp/", "/private/tmp/", "/private/var/", "/var/folders/", "/root")


def origin(s):
    """Who wrote the first request: the owner, or a machine (routine, fork, compaction, test harness)."""
    for name, prefix in MACHINE_STARTS:
        if s["first_request"].startswith(prefix):
            return name
    if s["project"].startswith(SCRATCH_CWDS):
        return "scratch run"
    return "person"


def near_duplicate_pairs(sessions, links):
    """Resumed and forked copies: linked by the agent, or, in one project, the same title but for
    "(fork N)" or the same first request. Templated requests ("issue #5" vs "issue #17") stay apart."""
    pairs = [(a, b) for a, b in links if a in sessions and b in sessions]
    by_title = collections.defaultdict(list)
    for s in sessions.values():
        title = re.sub(r"\s*\(fork( \d+)?\)\s*$", "", s["title"]).strip().lower()
        if title:
            by_title[(s["project"], title)].append(s["id"])
        request = " ".join(s["first_request"].lower().split())
        if request:
            by_title[(s["project"], "request: " + request)].append(s["id"])
    return pairs + [(g[0], other) for g in by_title.values() for other in g[1:]]


def clusters(sessions, links, keep_duplicates):
    """Each session's cluster: copies of one conversation count as one session."""
    parent = {sid: sid for sid in sessions}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    if not keep_duplicates:
        for a, b in near_duplicate_pairs(sessions, links):
            parent[find(a)] = find(b)
    return {sid: find(sid) for sid in sessions}


def load(db, args):
    sessions = {r[0]: dict(zip(("id", "rowid", "source", "project", "started", "title", "first_request",
                                "outcome", "outcome_kind"), r))
                for r in db.execute("SELECT id, rowid, source, project, started, title, first_request, outcome,"
                                    " outcome_kind FROM sessions")}
    for s in sessions.values():
        s["origin"] = origin(s)
    files = collections.defaultdict(set)
    for sid, path, via in db.execute("SELECT session_id, path, via_subagent FROM edits"):
        if not (args.no_subagent_edits and via):
            files[path].add(sid)
    hubs = {p for p, ss in files.items() if args.hub_limit and len(ss) > args.hub_limit}
    edited = collections.defaultdict(set)
    related = collections.defaultdict(set)
    for path, ss in files.items():
        if path not in hubs:
            for sid in ss:
                edited[sid].add(path)
                related[sid] |= ss - {sid}
    if args.min_overlap:
        for a in related:
            related[a] = {b for b in related[a] if len(edited[a] & edited[b])
                          >= args.min_overlap * min(len(edited[a]), len(edited[b]))}
    cluster = clusters(sessions, db.execute("SELECT a, b FROM links").fetchall(), args.keep_duplicates)
    return sessions, files, hubs, related, cluster


def fuse(*rankings):
    """Reciprocal rank fusion: a candidate high in either list rises."""
    fused = collections.Counter()
    for ranking in rankings:
        for rank, x in enumerate(ranking):
            fused[x] += 1 / (60 + rank)
    return [x for x, _ in fused.most_common()]


def epoch(ts):
    try:
        return time.mktime(time.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S"))
    except (ValueError, TypeError):
        return 0.0


def score(ranked, relevant, k=5):
    hits = len(set(ranked[:k]) & relevant)
    return hits / min(k, len(relevant)), float(hits > 0)


def random_expectation(n_candidates, n_relevant, k=5):
    if n_relevant == 0:
        return 0.0, 0.0
    if n_candidates <= k:
        return n_relevant / min(k, n_relevant), 1.0
    exp_hits = k * n_relevant / n_candidates
    miss_all = math.comb(n_candidates - n_relevant, k) / math.comb(n_candidates, k)
    return exp_hits / min(k, n_relevant), 1 - miss_all


def bootstrap(a, b, n=2000, seed=7):
    """95% interval of mean(a) - mean(b) over resampled queries."""
    rng = random.Random(seed)
    idx = range(len(a))
    diffs = sorted(statistics.fmean(a[i] - b[i] for i in rng.choices(idx, k=len(a))) for _ in range(n))
    return diffs[int(0.025 * n)], diffs[int(0.975 * n)]


def evaluate(args):
    db = sqlite3.connect(DB)
    sessions, files, hubs, related, cluster = load(db, args)
    hidden = {sid for sid, s in sessions.items() if s["origin"] != "person"} if args.people_only else set()
    fts = {t: sqlite3.connect(os.path.join(OUT, f"fts-{t}.db")) for t in ("unicode61", "porter")}
    for conn in fts.values():
        conn.execute("ATTACH DATABASE ? AS recall", (DB,))
    rowid_to_id = {s["rowid"]: sid for sid, s in sessions.items()}
    fts["unicode61"].execute("CREATE VIRTUAL TABLE IF NOT EXISTS temp.vocab USING fts5vocab(main, 'fts', 'row')")
    df = dict(fts["unicode61"].execute("SELECT term, doc FROM temp.vocab"))
    by_project = collections.defaultdict(list)
    for sid, s in sessions.items():
        if sid not in hidden:
            by_project[s["project"]].append(sid)
    every_cluster = {cluster[sid] for sid in sessions if sid not in hidden}

    def collapse(ranked, sid):
        """Ranked sessions -> ranked clusters, without the query's own cluster or hidden sessions."""
        out, seen = [], {cluster[sid]}
        for x in ranked:
            if x not in hidden and cluster[x] not in seen:
                seen.add(cluster[x])
                out.append(cluster[x])
        return out

    members = collections.defaultdict(list)
    for sid in sorted(sessions):
        if sid not in hidden:
            members[cluster[sid]].append(sid)
    queries = []  # one per cluster: its earliest session a person started, with the cluster's edits
    for c, ms in sorted(members.items()):
        people = [m for m in ms if sessions[m]["origin"] == "person" and sessions[m]["first_request"]]
        relevant = {cluster[r] for m in ms for r in related[m] if r not in hidden} - {c}
        if people and relevant:
            queries.append((min(people, key=lambda m: (sessions[m]["started"] or "~", m)), relevant))

    arms = collections.OrderedDict()
    latencies, term_counts = [], []

    def fts_rank(tokenizer, sid, project, columns=""):
        terms = query_terms(sessions[sid]["first_request"], df, args.max_terms)
        if not terms:
            return []
        match = " OR ".join('"' + t + '"' for t in terms)
        if columns:
            match = f"{{{columns}}} : ({match})"
        if project is None:
            rows = fts[tokenizer].execute("SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY bm25(fts)", (match,))
        else:
            rows = fts[tokenizer].execute(
                "SELECT rowid FROM fts WHERE fts MATCH ? AND rowid IN"
                " (SELECT rowid FROM recall.sessions WHERE project = ?) ORDER BY bm25(fts)", (match, project))
        return collapse([rowid_to_id[r[0]] for r in rows], sid)

    def time_query(sid):
        """The shape the recall tool runs: one MATCH, at most 8 rows."""
        terms = query_terms(sessions[sid]["first_request"], df, args.max_terms)
        term_counts.append(len(terms))
        t0 = time.perf_counter()
        fts["unicode61"].execute("SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY bm25(fts) LIMIT 8",
                                 (" OR ".join('"' + t + '"' for t in terms) or '""',)).fetchall()
        latencies.append(time.perf_counter() - t0)

    def add(name, value):
        arms.setdefault(name, []).append(value)

    samples, lexical = [], {}
    for sid, relevant in queries:
        s = sessions[sid]
        project = s["project"]
        in_project = {cluster[x] for x in by_project[project]} - {cluster[sid]}
        add("random, all sessions", random_expectation(len(every_cluster) - 1, len(relevant)))
        add("random, same project", random_expectation(len(in_project), len(relevant & in_project)))
        t = epoch(s["started"])
        nearest = collapse(sorted(by_project[project], key=lambda x: abs(epoch(sessions[x]["started"]) - t)), sid)
        add("same project, nearest in time", score(nearest, relevant))
        for tokenizer in ("unicode61", "porter"):
            ranked = fts_rank(tokenizer, sid, None)
            add(f"fts5 {tokenizer}, all sessions", score(ranked, relevant))
            scoped = fts_rank(tokenizer, sid, project)
            add(f"fts5 {tokenizer}, same project", score(scoped, relevant))
            if tokenizer == "porter":
                lexical[sid] = scoped
                samples.append((sid, relevant, scoped[:5]))
        add("fts5 porter + nearest in time (RRF), same project", score(fuse(lexical[sid], nearest), relevant))
        add("fts5 unicode61, same project, title + outcome only",
            score(fts_rank("unicode61", sid, project, columns="title outcome"), relevant))
        time_query(sid)

    if args.embeddings:
        for name, values in embedding_arms(args, sessions, queries, lexical, collapse).items():
            arms[name] = values

    report(args, sessions, files, hubs, cluster, queries, arms, latencies, term_counts)
    explain_misses(sessions, cluster, samples, df)


def report(args, sessions, files, hubs, cluster, queries, arms, latencies, term_counts):
    n = len(sessions)
    with_request = sum(1 for s in sessions.values() if s["first_request"])
    with_edits = sum(1 for sid in sessions if any(sid in ss for ss in files.values()))
    kinds = collections.Counter(s["outcome_kind"] for s in sessions.values())
    sources = collections.Counter(s["source"] for s in sessions.values())
    q_sources = collections.Counter(sessions[q[0]]["source"] for q in queries)
    cross = sum(1 for sid, rel in queries for r in rel if sessions[r]["project"] != sessions[sid]["project"])
    pairs = sum(len(rel) for _, rel in queries)
    sizes = collections.Counter(cluster.values())
    print(f"\ncorpus: {n} sessions ({dict(sources)}), {with_request} with a first request, "
          f"{with_edits} with at least one edit, {len(files)} distinct files edited")
    print(f"outcome source: {dict(kinds)}; titled: {sum(1 for s in sessions.values() if s['title'])}")
    origins = collections.Counter(s["origin"] for s in sessions.values())
    print(f"first request written by: {dict(origins)}; "
          f"{len(sizes)} clusters after merging copies; largest {sorted(sizes.values())[-3:]}")
    print(f"settings: subagent edits {'off' if args.no_subagent_edits else 'on'}, "
          f"hub limit {args.hub_limit or 'none'} ({len(hubs)} hub files ignored), "
          f"min overlap {args.min_overlap or 'any file'}, "
          f"duplicates {'kept' if args.keep_duplicates else 'excluded'}, "
          f"index {'people-started only' if args.people_only else 'every session'}, "
          f"max terms {args.max_terms or 'all'}")
    print(f"queries: {len(queries)} ({dict(q_sources)}); related per query median "
          f"{statistics.median([len(r) for _, r in queries]):.0f}, "
          f"{cross}/{pairs} related pairs cross projects; "
          f"{sum(1 for n in term_counts if n == 0)} queries had no usable words")
    if latencies:
        lat = sorted(latencies)
        print(f"fts5 query latency (LIMIT 8) over {len(lat)} queries: p50 {lat[len(lat) // 2] * 1000:.2f} ms, "
              f"p95 {lat[int(len(lat) * 0.95)] * 1000:.2f} ms; terms per query median "
              f"{statistics.median(term_counts):.0f}")
    print(f"\n{'arm':52} {'recall@5':>9} {'hit@5':>7}")
    for name, values in arms.items():
        r = statistics.fmean(v[0] for v in values)
        h = statistics.fmean(v[1] for v in values)
        print(f"{name:52} {r * 100:8.1f}% {h * 100:6.1f}%")
    base = "same project, nearest in time"
    for name in ("fts5 unicode61, same project", "fts5 porter, same project", "fts5 unicode61, all sessions"):
        lo, hi = bootstrap([v[0] for v in arms[name]], [v[0] for v in arms[base]])
        print(f"{name} minus '{base}': recall@5 95% interval {lo * 100:+.1f} to {hi * 100:+.1f} points")
    lo, hi = bootstrap([v[0] for v in arms["fts5 porter, same project"]],
                       [v[0] for v in arms["fts5 unicode61, same project"]])
    print(f"porter minus unicode61 (same project): {lo * 100:+.1f} to {hi * 100:+.1f} points")
    lo, hi = bootstrap([v[0] for v in arms["fts5 porter + nearest in time (RRF), same project"]],
                       [v[0] for v in arms["fts5 porter, same project"]])
    print(f"adding nearest in time to fts5 porter (same project): {lo * 100:+.1f} to {hi * 100:+.1f} points")
    if "embeddings, same project" in arms:
        lo, hi = bootstrap([v[0] for v in arms["embeddings, same project"]],
                           [v[0] for v in arms["fts5 porter, same project"]])
        print(f"embeddings minus fts5 porter (same project), the 3.5 gate: {lo * 100:+.1f} to {hi * 100:+.1f} points")
    if args.json:
        with open(os.path.join(OUT, "results.json"), "w") as fh:
            json.dump({name: {"recall@5": statistics.fmean(v[0] for v in values),
                              "hit@5": statistics.fmean(v[1] for v in values), "queries": len(values)}
                       for name, values in arms.items()}, fh, indent=2)


def explain_misses(sessions, cluster, samples, df):
    """Why FTS5 porter (same project) missed: no shared words, a too-short request, or outranked."""
    members = collections.defaultdict(list)
    for sid, c in cluster.items():
        members[c].append(sid)
    reasons = collections.Counter()
    lines = []
    for sid, relevant, ranked in samples:
        hit = bool(set(ranked) & relevant)
        terms = set(query_terms(sessions[sid]["first_request"], df, 10 ** 6))
        if hit:
            reasons["hit"] += 1
            kind = "HIT"
        elif len(terms) < 3:
            reasons["miss: request has under 3 usable words"] += 1
            kind = "MISS short"
        elif not any(terms & doc_terms(sessions[m]) for r in relevant for m in members[r]):
            reasons["miss: no related session shares a word with the request"] += 1
            kind = "MISS no-shared-word"
        else:
            reasons["miss: related sessions match but rank below 6th"] += 1
            kind = "MISS outranked"
        rel = " | ".join(label(sessions[r]) for r in list(relevant)[:3])
        top = " | ".join(label(sessions[r]) for r in ranked[:3])
        lines.append(f"{kind}\tq={label(sessions[sid])}\trel={rel}\ttop={top}")
    print("\nfts5 porter (same project), per query:")
    for reason, count in reasons.most_common():
        print(f"  {reason}: {count} ({count / len(samples) * 100:.1f}%)")
    with open(os.path.join(OUT, "samples.tsv"), "w") as fh:
        fh.write("\n".join(lines) + "\n")
    print(f"titles of hits and misses: {os.path.join(OUT, 'samples.tsv')} (gitignored)")


def doc_terms(s):
    return set(re.findall(r"[^\W_]+", " ".join((s["title"], s["first_request"], s["outcome"])).lower()))


def label(s):
    return (s["title"] or "(untitled) " + " ".join(s["first_request"].split()[:6]))[:60]


# ---------------------------------------------------------------- embeddings

EMBED_MODEL = "BAAI/bge-small-en-v1.5"
EMBED_FILES = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json",
               "vocab.txt", "model.safetensors"]


def load_encoder(args):
    if not args.allow_download:
        os.environ["HF_HUB_OFFLINE"] = "1"  # read before the imports below; no network without the owner's yes
    import torch
    from transformers import AutoModel, AutoTokenizer, BertConfig, BertModel, BertTokenizerFast

    if args.embed_model == "selftest":
        # A random tiny BERT built locally: proves the plumbing, says nothing about quality.
        vocab = os.path.join(OUT, "selftest-vocab.txt")
        words = sorted({w for w in STOPWORDS} | {chr(c) for c in range(97, 123)})
        with open(vocab, "w") as fh:
            fh.write("\n".join(["[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]"] + words))
        torch.manual_seed(0)
        model = BertModel(BertConfig(vocab_size=len(words) + 5, hidden_size=32, num_hidden_layers=1,
                                     num_attention_heads=2, intermediate_size=64))
        return BertTokenizerFast(vocab_file=vocab), model.eval()
    from huggingface_hub import snapshot_download
    path = snapshot_download(args.embed_model, cache_dir=os.path.join(OUT, "models"),
                             allow_patterns=EMBED_FILES, local_files_only=not args.allow_download)
    return AutoTokenizer.from_pretrained(path), AutoModel.from_pretrained(path).eval()


def encode(tokenizer, model, texts, batch=32):
    import numpy as np
    import torch

    out = []
    with torch.no_grad():
        for i in range(0, len(texts), batch):
            enc = tokenizer(texts[i:i + batch], padding=True, truncation=True, max_length=512,
                            return_tensors="pt")
            cls = model(**enc).last_hidden_state[:, 0]  # bge pools on [CLS]
            out.append(torch.nn.functional.normalize(cls, dim=-1).numpy())
    return np.concatenate(out)


def embedding_arms(args, sessions, queries, lexical, collapse):
    """lexical: each query's FTS5 porter ranking within its project, for fusion."""
    import numpy as np

    try:
        tokenizer, model = load_encoder(args)
    except Exception as err:  # noqa: BLE001  the model is absent until the owner approves the download
        raise SystemExit(f"embedding model {args.embed_model} is not on disk ({type(err).__name__}). "
                         "Rerun with --allow-download once the owner approves the download.")
    ids = sorted(sessions)
    docs = ["\n".join(x for x in (sessions[i]["title"], sessions[i]["first_request"], sessions[i]["outcome"]) if x)
            for i in ids]
    t0 = time.perf_counter()
    doc_vecs = encode(tokenizer, model, docs)
    t_docs = time.perf_counter() - t0
    q_vecs = encode(tokenizer, model, [sessions[sid]["first_request"] for sid, _ in queries])
    print(f"embedded {len(ids)} sessions in {t_docs:.1f}s with {args.embed_model}, "
          f"{doc_vecs.nbytes / 1024:.0f} KB of vectors")
    arms = collections.OrderedDict()
    for (sid, relevant), qv in zip(queries, q_vecs):
        project = sessions[sid]["project"]
        order = [ids[i] for i in np.argsort(-(doc_vecs @ qv))]
        scoped = collapse([x for x in order if sessions[x]["project"] == project], sid)
        arms.setdefault("embeddings, all sessions", []).append(score(collapse(order, sid), relevant))
        arms.setdefault("embeddings, same project", []).append(score(scoped, relevant))
        arms.setdefault("fts5 porter + embeddings (RRF), same project", []).append(
            score(fuse(lexical[sid], scoped), relevant))
    return arms


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("build", help="read sessions in place and write out/recall.db")
    ev = sub.add_parser("measure", help="report recall@5 for each arm")
    ev.add_argument("--no-subagent-edits", action="store_true",
                    help="relatedness from the session's own tool calls only")
    ev.add_argument("--hub-limit", type=int, default=0,
                    help="ignore files edited by more than this many sessions (0: keep all)")
    ev.add_argument("--keep-duplicates", action="store_true",
                    help="keep resumed and forked copies and identical first requests as candidates")
    ev.add_argument("--people-only", action="store_true",
                    help="drop machine-started sessions (routines, review forks, compactions) from the index too")
    ev.add_argument("--min-overlap", type=float, default=0.0,
                    help="related only when this share of the smaller session's edited files is shared")
    ev.add_argument("--max-terms", type=int, default=0, help="rarest request words used per query (0: all)")
    ev.add_argument("--embeddings", action="store_true", help="also run the embedding arm")
    ev.add_argument("--embed-model", default=EMBED_MODEL,
                    help=f"Hugging Face id (default {EMBED_MODEL}); 'selftest' runs a random tiny local model")
    ev.add_argument("--allow-download", action="store_true",
                    help="let the embedding arm download the model (needs the owner's yes)")
    ev.add_argument("--json", action="store_true", help="write out/results.json")
    args = parser.parse_args()
    build(args) if args.cmd == "build" else evaluate(args)


if __name__ == "__main__":
    main()
