//! The crew map scanner (#782, part of #706): drafts a crew map from what a
//! workspace already shows (its mates, its repos, merged PRs, the crew log,
//! CLAUDE.md and AGENTS.md) and gives a one-line reason for each stage.
//!
//! [`scan`] is pure: it takes a [`ScanInput`] and returns a [`Scan`]. Reading
//! the workspace into that input is [`Core::scan_crew_map`]'s job
//! (`crew_scan_collect.rs`). Applying a scan (map mode, pinned lines,
//! triggers) is #783.
//!
//! What it builds: a `triage` stage for a planning mate (pm, lead, product),
//! one build stage per area of the code that has both a signal (a top folder
//! or a merged PR touching it) and a mate that covers it, and a `review`
//! stage for a reviewer. Every stage's role is the name of an existing mate.
//! The draft is parsed with [`crew::parse`] against those names before it is
//! returned; a draft that does not parse, or a workspace with too few
//! signals, returns the current map with a one-line reason instead.

use std::collections::BTreeSet;

use super::crew::{self, CrewMap, END};

/// A mate as the scanner sees it. Only a mate whose name is already a plain
/// role token (lowercase letters, digits and dashes) can work a stage, since
/// the map names roles exactly as the workspace lists them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanMate {
    /// The name the map uses as a role; mates without one are not scanned.
    pub name: String,
    pub profile: String,
    /// What the owner or the role blurb says the mate covers.
    pub role: Option<String>,
    /// The lines of the mate's memory index.
    pub memory: Vec<String>,
}

/// One repository: what is on disk and in its CI.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanRepo {
    pub name: String,
    /// Top-level folders, e.g. `app`, `ios`, `crates`.
    pub folders: Vec<String>,
    pub languages: Vec<String>,
    /// File names under `.github/workflows`.
    pub workflows: Vec<String>,
}

/// A merged pull request.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanPr {
    pub paths: Vec<String>,
    pub labels: Vec<String>,
}

/// What the crew log says about the map in use.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanLog {
    /// `(from, to, count)`: how often a run came back along an edge.
    pub bounces: Vec<(String, String, u32)>,
    /// Stages no run entered in the log window.
    pub idle: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ScanInput {
    pub mates: Vec<ScanMate>,
    pub repos: Vec<ScanRepo>,
    pub prs: Vec<ScanPr>,
    pub log: ScanLog,
    /// The text of CLAUDE.md and AGENTS.md files.
    pub docs: Vec<String>,
    /// The map in use, as text.
    pub current: String,
}

/// One stage's one-line reason.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reason {
    pub stage: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scan {
    /// The proposed map text, or the current one when `changed` is false.
    pub text: String,
    pub map: CrewMap,
    pub reasons: Vec<Reason>,
    /// Whether `text` differs from the current map.
    pub changed: bool,
    /// Why the current map was returned, when it was.
    pub note: Option<String>,
    /// Set when the draft was built but did not parse (#783 posts a card
    /// that names the problem); `note` says the same in a line.
    pub error: Option<String>,
}

/// An area of the code a build stage can own.
struct Area {
    stage: &'static str,
    /// Folders (and path prefixes) that show the area exists.
    folders: &'static [&'static str],
    /// Words in a mate's name, profile, role or memory that say it covers
    /// the area.
    words: &'static [&'static str],
    /// What the stage takes in and puts out, for the map's `in:`/`out:`.
    blurb: &'static str,
}

const AREAS: &[Area] = &[
    Area {
        stage: "app",
        folders: &["app", "web", "frontend", "ui"],
        words: &[
            "app", "ui", "desktop", "frontend", "react", "tauri", "design",
        ],
        blurb: "the desktop and web app",
    },
    Area {
        stage: "ttyld",
        folders: &["crates", "daemon", "server", "backend", "src-tauri"],
        words: &[
            "ttyld", "runtime", "rust", "backend", "daemon", "crates", "api",
        ],
        blurb: "the Rust daemon and its crates",
    },
    Area {
        stage: "ios",
        folders: &["ios", "swift"],
        words: &["ios", "swift", "iphone", "watch"],
        blurb: "the iPhone app",
    },
    Area {
        stage: "channel",
        folders: &["channel", "worker", "mcp"],
        words: &["channel", "worker", "bun", "mcp", "sdk"],
        blurb: "the worker and MCP channel",
    },
    Area {
        stage: "site",
        folders: &["site", "docs", "landing"],
        words: &["site", "docs", "landing", "web", "marketing"],
        blurb: "the public site and docs",
    },
];

const PLANNERS: &[&str] = &["pm", "lead", "product", "planner", "triage"];
const REVIEWERS: &[&str] = &["review", "reviewer", "qa", "code-review"];

/// The most rework trips along an edge before the router posts a note.
const BOUNCES: u32 = 3;
/// Bounces seen at or above this count tighten the limit to 2.
const BOUNCY: u32 = 3;

fn words_of(s: &str) -> BTreeSet<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

impl ScanMate {
    /// The words in the mate's name and profile. Its free-text role is not
    /// here: "plans and reviews" must not make a builder a planner.
    fn identity(&self) -> BTreeSet<String> {
        let mut w = words_of(&self.name);
        w.extend(words_of(&self.profile));
        w
    }

    fn is_any(&self, names: &[&str]) -> bool {
        let id = self.identity();
        names.iter().any(|n| id.contains(*n))
    }

    /// How strongly the mate covers `area`: a hit in its name or role counts
    /// 3, one in its profile 2, one in a memory line 1 (capped at 3).
    fn score(&self, area: &Area) -> u32 {
        let mut s = 0;
        let own = words_of(&self.name);
        let profile = words_of(&self.profile);
        let role = self.role.as_deref().map(words_of).unwrap_or_default();
        for w in area.words {
            if own.contains(*w) || role.contains(*w) {
                s += 3;
            } else if profile.contains(*w) {
                s += 2;
            }
        }
        let mem: u32 = self
            .memory
            .iter()
            .map(|l| {
                let lw = words_of(l);
                area.words.iter().filter(|w| lw.contains(**w)).count() as u32
            })
            .sum();
        s + mem.min(3)
    }
}

/// A stage or role name the map's parser takes.
fn slug(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether the repos or PRs show `area` is worked on.
fn area_signal(area: &Area, input: &ScanInput) -> Option<(String, bool)> {
    let folder = input
        .repos
        .iter()
        .flat_map(|r| r.folders.iter())
        .find(|f| area.folders.contains(&f.to_lowercase().as_str()));
    let prs = input
        .prs
        .iter()
        .filter(|p| {
            p.paths.iter().any(|path| {
                let top = path
                    .trim_start_matches("./")
                    .split('/')
                    .next()
                    .unwrap_or("");
                area.folders.contains(&top.to_lowercase().as_str())
            })
        })
        .count();
    match (folder, prs) {
        (Some(f), 0) => Some((format!("`{f}/` is in the repo"), false)),
        (Some(f), n) => Some((
            format!("`{f}/` is in the repo and {n} merged PRs touched it"),
            true,
        )),
        (None, 0) => None,
        (None, n) => Some((format!("{n} merged PRs touched it"), true)),
    }
}

/// Whether a markdown heading opens a section that lists check commands.
fn checks_heading(line: &str) -> bool {
    let t = line.trim_start();
    if !t.starts_with('#') {
        return false;
    }
    let t = t.trim_start_matches('#').trim().to_lowercase();
    ["check", "test", "verify", "ci"]
        .iter()
        .any(|w| t.starts_with(w))
}

/// Whether `s` looks like a shell command rather than a path or a name.
fn looks_like_command(s: &str) -> bool {
    const TOOLS: &[&str] = &[
        "cargo",
        "cd",
        "bun",
        "npm",
        "pnpm",
        "yarn",
        "swift",
        "make",
        "go",
        "pytest",
        "python",
        "python3",
        "uv",
        "just",
        "xcodebuild",
        "gradle",
        "./gradlew",
        "deno",
        "mix",
        "dotnet",
    ];
    let first = s.split_whitespace().next().unwrap_or("");
    s.contains(' ') && TOOLS.contains(&first)
}

/// The check command the docs name for `area`, read only from the lines of
/// a Checks/Testing section.
fn check_for(area: &Area, docs: &[String]) -> Option<String> {
    for doc in docs {
        let mut in_checks = false;
        for line in doc.lines() {
            if line.trim_start().starts_with('#') {
                in_checks = checks_heading(line);
                continue;
            }
            if !in_checks || !line.trim_start().starts_with('-') {
                continue;
            }
            let Some(cmd) = line.split('`').nth(1).filter(|c| looks_like_command(c)) else {
                continue;
            };
            let c = cmd.to_lowercase();
            let hit = area
                .folders
                .iter()
                .any(|f| c.starts_with(&format!("cd {f}")) || c.contains(&format!("{f}/")))
                || (area.stage == "ttyld" && c.starts_with("cargo "));
            if hit {
                return Some(one_line(cmd));
            }
        }
    }
    None
}

fn unchanged(input: &ScanInput, note: String) -> Scan {
    let map = crew::parse(&input.current, None)
        .map(|(m, _)| m)
        .unwrap_or_else(|_| CrewMap::default_map());
    Scan {
        text: input.current.clone(),
        map,
        reasons: vec![],
        changed: false,
        note: Some(note),
        error: None,
    }
}

/// Drafts a crew map for `input`.
pub fn scan(input: &ScanInput) -> Scan {
    let mates: Vec<&ScanMate> = input
        .mates
        .iter()
        .filter(|m| !m.name.is_empty() && slug(&m.name) == m.name)
        .collect();
    if mates.len() < 2 {
        return unchanged(
            input,
            "too few signals: a crew map needs at least two mates".into(),
        );
    }
    let planner = mates.iter().find(|m| m.is_any(PLANNERS));
    let reviewer = mates.iter().find(|m| m.is_any(REVIEWERS));
    // Build stages are reached from triage; without a planner they would
    // not be reachable from each other.
    let Some(planner) = planner else {
        return unchanged(
            input,
            "too few signals: no planning mate (pm, lead) to route work".into(),
        );
    };

    // One build stage per area with a signal and a mate to work it. A mate
    // that is the planner or the reviewer does not build.
    let builders: Vec<&&ScanMate> = mates
        .iter()
        .filter(|m| !m.is_any(PLANNERS) && !m.is_any(REVIEWERS))
        .collect();
    struct Build<'a> {
        area: &'a Area,
        mate: &'a ScanMate,
        why: String,
    }
    let mut builds: Vec<Build> = vec![];
    for area in AREAS {
        let Some((signal, touched)) = area_signal(area, input) else {
            continue;
        };
        if input.log.idle.iter().any(|s| s == area.stage) && !touched {
            continue;
        }
        let best = builders
            .iter()
            .map(|m| (m.score(area), **m))
            .filter(|(s, _)| *s > 0)
            .max_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.name.cmp(&a.1.name)));
        if let Some((_, mate)) = best {
            builds.push(Build {
                area,
                mate,
                why: format!("{signal}; {} covers {}", mate.name, area.blurb),
            });
        }
    }
    if builds.is_empty() {
        return unchanged(
            input,
            "too few signals: no mate matches an area of the code".into(),
        );
    }

    let bounce = |from: &str, to: &str| -> u32 {
        let seen = input
            .log
            .bounces
            .iter()
            .filter(|(f, t, _)| f == from && t == to)
            .map(|(_, _, c)| *c)
            .max()
            .unwrap_or(0);
        if seen >= BOUNCY {
            2
        } else {
            BOUNCES
        }
    };

    let mut out = String::from("stages:\n");
    let mut reasons = vec![];
    {
        let p = planner;
        out.push_str("  triage:\n");
        out.push_str(&format!("    role: {}\n", slug(&p.name)));
        out.push_str("    in: an issue, a message or a routine\n");
        out.push_str("    out: a spec, or an answer\n");
        out.push_str("    to:\n");
        for b in &builds {
            out.push_str(&format!(
                "      - stage: {}\n        when: the work is in {}\n",
                b.area.stage, b.area.blurb
            ));
        }
        out.push_str("      - stage: end\n        when: the answer is the whole deliverable\n");
        reasons.push(Reason {
            stage: "triage".into(),
            reason: format!(
                "{} plans the work and sends it to the area it touches",
                p.name
            ),
        });
    }
    let after = if reviewer.is_some() { "review" } else { END };
    for b in &builds {
        let stage = b.area.stage;
        out.push_str(&format!("  {stage}:\n"));
        out.push_str(&format!("    role: {}\n", slug(&b.mate.name)));
        out.push_str("    in: a spec\n    out: a pull request with passing tests\n");
        out.push_str("    split:\n");
        out.push_str("      subagent: quick read-only lookups\n");
        out.push_str("      helper: long work the owner may watch\n");
        out.push_str("    to:\n");
        out.push_str(&format!(
            "      - stage: {after}\n        when: PR open and tests pass\n"
        ));
        if let Some(cmd) = check_for(b.area, &input.docs) {
            out.push_str(&format!("        guard: `{cmd}` passes\n"));
        }
        reasons.push(Reason {
            stage: stage.into(),
            reason: b.why.clone(),
        });
    }
    if let Some(r) = reviewer {
        out.push_str("  review:\n");
        out.push_str(&format!("    role: {}\n", slug(&r.name)));
        out.push_str("    in: a pull request\n");
        out.push_str("    out: an approval and a merge card, or changes asked for\n");
        out.push_str("    to:\n");
        for b in &builds {
            out.push_str(&format!(
                "      - stage: {}\n        when: changes are needed in {}\n        bounces: {}\n",
                b.area.stage,
                b.area.blurb,
                bounce("review", b.area.stage)
            ));
        }
        out.push_str("      - stage: end\n        when: approved and the merge card is asked\n");
        reasons.push(Reason {
            stage: "review".into(),
            reason: format!(
                "{} reviews every pull request before the merge card",
                r.name
            ),
        });
    }
    let names: Vec<String> = mates.iter().map(|m| slug(&m.name)).collect();
    match crew::parse(&out, Some(&names)) {
        Ok((map, _)) => Scan {
            changed: out != input.current,
            text: out,
            map,
            reasons,
            note: None,
            error: None,
        },
        Err(e) => Scan {
            error: Some(e.clone()),
            ..unchanged(
                input,
                format!("the draft was not valid ({e}), so the map stays"),
            )
        },
    }
}

#[cfg(test)]
#[path = "crew_scan_tests.rs"]
mod tests;
