# Recall prototype results

This note answers the prototype step of 3.5 in
[PROJECTS-PHASE-3.md](../../docs/PROJECTS-PHASE-3.md). It asks one question.
Does SQLite FTS5 find related past sessions well enough, or does 3.5 need
embeddings? Measured on the owner's Mac on 2026-12-01 with
[`recall_proto.py`](recall_proto.py).

## Verdict

- FTS5 scoped to the project ranks a related session in the top 5 for 56% of
  queries. Its recall@5 is 32%.
- The benchmark can't tell good rankers apart inside a project. Nearest in
  time with no text scores 29%. An untrained random encoder scores 33%. FTS5
  scores 32%.
- The embeddings arm is written and checked, but not run. The model download
  needs the owner's yes.
- Recommendation: ship FTS5 alone. A 15-point gain from embeddings is unlikely
  here. The reasons are under "What limits the number". This is an inference,
  not a measurement.

## Numbers

Default run, 75 queries, one per conversation.

| Arm | recall@5 | hit@5 |
| --- | ---: | ---: |
| random, all sessions (expected value) | 1.2% | 4.1% |
| random, same project (expected value) | 22.1% | 35.1% |
| same project, nearest in time | 28.9% | 42.7% |
| FTS5 unicode61, all sessions | 20.6% | 40.0% |
| FTS5 unicode61, same project | 31.9% | 54.7% |
| FTS5 porter, all sessions | 17.8% | 36.0% |
| FTS5 porter, same project | 32.3% | 56.0% |
| FTS5 porter + nearest in time (RRF), same project | 37.4% | 61.3% |
| FTS5 unicode61, same project, title and outcome columns only | 19.1% | 45.3% |
| selftest encoder (random tiny BERT), same project | 32.9% | 52.0% |

- recall@5 is the number of related conversations in the top 5, divided by
  the smaller of 5 and the number of related conversations, averaged over
  queries. hit@5 is the share of queries with at least one related
  conversation in the top 5.
- Paired 95% intervals come from a bootstrap over queries.
  - FTS5 porter minus nearest in time, same project: -6.3 to +13.2 points.
  - Porter minus unicode61, same project: -1.5 to +3.1 points.
  - Adding nearest in time to FTS5 porter: -2.2 to +12.4 points.
- Index build: median 38 ms for 996 rows, range 36 to 47 ms over 7 runs.
  The index is 3.3 MB on disk, and 1.6 MB of that is the stored text.
- Query: p50 0.8 ms and p95 5.7 ms over 75 queries. Each query has a median
  of 14 OR terms and a `LIMIT 8`. The Mac's load average was 6.6 to 8.7 on
  10 cores during these runs.
- Reading the 2.3 GB of transcripts takes about 10 s. That cost belongs to an
  import, not to the index.

## How the script measures

- Corpus: 996 sessions, 909 from Claude Code and 87 from Codex. The script
  reads `~/.claude/projects/*/*.jsonl` and `~/.codex/sessions/` in place. It
  credits subagent edits to the parent session.
- Edits come from `Edit`, `Write`, `MultiEdit` and `NotebookEdit` calls, and
  from Codex `FileChange` items and `apply_patch` headers. A worktree path maps
  to the main checkout. Claude's `relocated` records are followed. The script
  drops 788 edits to scratchpads, `/tmp` and `~/.claude`.
- Two sessions are related when they edited at least one file in common.
- Copies count once. Forks, resumes and compaction chains (`derived-from`,
  `forked_from_id`), the same title apart from "(fork N)", and the same first
  request in one project merge into one conversation. 996 sessions become 541
  conversations. A query never scores its own copies.
- Queries are conversations whose first request a person wrote, and which have
  at least one related conversation. That gives 75 queries. Machine-started
  sessions stay in the index as candidates but are never queries. They are 357
  review forks, 72 scheduled tasks, 86 scratch runs, 30 handoffs, 25
  compaction continuations and 9 ttyl wakes.
- The query is every distinct word of the first request, joined with `OR`.
  Stopwords are dropped. Words that only the query's own row contains are
  dropped too. bm25 ranks the rows over title, first request and outcome.
- The outcome is the last `wrap_up` recap (157 sessions) or the first line of
  the last reply (818 sessions).

## What limits the number

1. The labels follow files, not topics. A session that edited 100 files is
   related to most of its project. Two sessions on one feature that edited
   different files count as unrelated. In the titles of the misses, the top
   FTS5 results are often sibling sessions on the same feature that edited
   other files.
2. Project scope does most of the work. Random within the project scores
   22.1%, against 1.2% across all sessions. FTS5 adds about 10 points on top.
3. Rankers that know nothing about topics tie FTS5. Nearest in time scores
   28.9%. The selftest encoder sees only stopwords and text length, and it
   scores 32.9%. So the number measures project structure and the shape of
   requests more than retrieval quality.
4. Copies inflate every arm. With copies kept, nearest in time jumps to 50.5%
   and FTS5 porter to 46.9%.
5. 7 of 75 queries share no word with any related session. These are short
   requests that name a ticket or a blocker. No keyword ranker can find them.
   26 of 75 match some words but rank 6th or lower.
6. The labels miss edits made through Bash. By a regex over Bash commands,
   152 Claude sessions wrote files only with `sed -i`, heredocs or redirects,
   so they look like sessions that edited nothing. Codex adds no queries,
   because only 1 of its 87 sessions edited a project file.
7. 75 queries give paired intervals about 10 points wide on each side. A
   15-point gap would show. A 5-point gap would not.

The conclusions hold when the labels or the index change. FTS5 porter, nearest
in time and random in project for each variant:

| Variant | Queries | FTS5 porter | Nearest in time | Random in project |
| --- | ---: | ---: | ---: | ---: |
| default | 75 | 32.3% | 28.9% | 22.1% |
| `--people-only` (no machine sessions in the index) | 74 | 32.1% | 32.5% | 24.3% |
| `--min-overlap 0.5` (half the files shared) | 57 | 27.0% | 25.8% | 18.5% |
| `--hub-limit 10` (skip files 10+ sessions edited) | 74 | 32.3% | 31.0% | 21.4% |
| `--no-subagent-edits` | 68 | 28.9% | 30.0% | 20.8% |
| `--keep-duplicates` | 117 | 46.9% | 50.5% | 19.8% |
| `--max-terms 32` (the 32 rarest words only) | 75 | 29.1% | 28.9% | 22.1% |

## What this means for 3.5

- Scope recall to the project first. FTS5 across all sessions loses 11 to 15
  points against FTS5 in the project.
- Keep the default `unicode61` tokenizer. Porter changes nothing measurable in
  the project and loses 3 points across all sessions.
- Put the first request in each session row. Title and outcome alone score
  19.1%, against 31.9% with the first request.
- Send every query word. Keeping only the 32 rarest cost 2 to 3 points.
- Merge forks and resumes before ranking, or copies of one conversation fill
  the top 5.
- Recency is a cheap second signal. Fusing it with FTS5 added 5 points of
  recall@5 (interval -2.2 to +12.4) and 5 points of hit@5. That is enough
  for a tie-break, not proof.
- This prototype doesn't set the "See also" threshold. That threshold scores
  memory subjects against each other, and the owner has too few subjects to
  measure.

## The embeddings arm

The arm is ready behind `--embeddings` and has not run.

- Model: `BAAI/bge-small-en-v1.5`. It has 33.4M parameters, 384 dimensions, a
  512-token input, and English only.
- Download: about 134 MB. That is `model.safetensors` at fp32, 33.4M × 4
  bytes, plus about 1 MB of tokenizer and config files. It lands in
  `scripts/recall-proto/out/models/` on the external disk.
- Why this model: it is the smallest strong English retrieval model, and it
  is fastembed's default. It runs on the installed torch 2.1 and transformers
  4.30 with no new packages. ttyld could run its ONNX export from Rust. The
  owner writes in English. In a quick check, 0 of 557 first requests matched
  common Portuguese function words.
- Pooling: the `[CLS]` vector, normalized. Queries get no instruction prefix,
  because query and rows are the same kind of text.
- Command, after the owner says yes:

	```sh
	python3 scripts/recall-proto/recall_proto.py measure --embeddings --allow-download
	```

- Without `--allow-download`, the arm sets `HF_HUB_OFFLINE=1` and stops with a
  message. `--embed-model selftest` runs a random tiny BERT built in memory.
  That run checked the arm end to end on all 75 queries, and its scores mean
  nothing about model quality.
- The run prints the gate interval: embeddings minus FTS5 porter, same
  project.

Why 15 points is unlikely: embeddings in the project would need 47.3%
recall@5. The 7 queries with no shared word cap what semantic matching alone
can add at 9.3 points, and only if it finds every related conversation for
each one. The rest would have to come from the 26 outranked queries. There,
FTS5 already ranks topical siblings first, and the file labels count them as
wrong. An embedding model also ranks by topic. Inside the project, time,
keywords and a random encoder all land within 4 points of each other.

## Rerun

```sh
python3 scripts/recall-proto/recall_proto.py build     # about 10 s, writes out/
python3 scripts/recall-proto/recall_proto.py measure   # about 15 s
python3 scripts/recall-proto/recall_proto.py measure --help
```

`out/` is gitignored. It holds the derived index and `samples.tsv`, the titles
of each query's hits and misses. The script never copies a transcript.
