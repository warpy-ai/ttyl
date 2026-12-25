//! The crew map (docs/crew.md): one file per workspace naming the stages
//! of the pipeline, the role that works each, and where work goes next.
//!
//! The format is a small indentation-based subset of YAML, parsed here so
//! ttyld takes no new dependency:
//!
//! ```text
//! stages:
//!   triage:
//!     role: pm
//!     in: an issue, a message or a routine
//!     out: a spec, or an answer
//!     to:
//!       - stage: implement
//!         when: small and well understood
//!         guard: the spec names the files
//!       - stage: end
//!         when: the answer is the whole deliverable
//!   implement:
//!     role: eng
//!     split:
//!       subagent: quick read-only lookups
//!       helper: long work the owner may watch
//!     to:
//!       - stage: review
//!         when: PR open and tests pass
//! ```
//!
//! `stuck_after:` (top level: `30m`, `1h`, `4h` or `off`; default `1h`) and a
//! per-edge `bounces:` (a count) set when the router posts a stuck note.
//!
//! `to` is ordered and the first edge whose `when` holds wins. `guard` is an
//! optional prose condition on an edge. `gates` is reserved: it parses, but
//! Crew 1 does not enforce it. The handoff limits (per run, per hour, merge
//! by card) are separate and live in `factory.rs`.
//!
//! A map that fails to load never blocks a run: [`load`] falls back to the
//! default map and returns the error for the app to show.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};

/// The pseudo-stage a run ends in.
pub const END: &str = "end";

/// Where a workspace's map lives under ttyld's data dir.
pub fn map_path(data_dir: &Path, workspace: u32) -> PathBuf {
    data_dir.join("crew").join(format!("{workspace}.yml"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edge {
    pub stage: String,
    pub when: Option<String>,
    pub guard: Option<String>,
    /// How many times a run may come back along this edge before the router
    /// posts a note (#659); `None` is no limit.
    pub bounces: Option<u32>,
}

/// When a stage's mate should split work off instead of doing it itself.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Split {
    /// A positive integer enables fast workers. Prose is guidance only.
    pub subagent: Option<String>,
    pub helper: Option<String>,
    pub mate: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stage {
    pub name: String,
    pub role: String,
    pub input: Option<String>,
    pub output: Option<String>,
    pub to: Vec<Edge>,
    pub split: Split,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrewMap {
    pub stages: Vec<Stage>,
    /// Gates were set but are not enforced in Crew 1.
    pub gates: bool,
    /// How long a run may sit in one stage before the router posts a stuck
    /// note: `30m`, `1h`, `4h` or `off` (#659). Default `1h`.
    pub stuck_after: String,
}

/// The values `stuck_after:` takes, and the default.
pub const STUCK_AFTER: [&str; 4] = ["30m", "1h", "4h", "off"];
pub const STUCK_DEFAULT: &str = "1h";

/// A `stuck_after` value in milliseconds; `None` for `off`.
pub fn stuck_ms(v: &str) -> Option<i64> {
    match v {
        "30m" => Some(30 * 60_000),
        "1h" => Some(60 * 60_000),
        "4h" => Some(4 * 60 * 60_000),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Loaded {
    pub map: CrewMap,
    /// Why the stored map was not used; the default stands in for it.
    pub error: Option<String>,
    pub warnings: Vec<String>,
}

impl CrewMap {
    /// Today's pm, eng, review flow.
    pub fn default_map() -> CrewMap {
        parse(DEFAULT_MAP, None)
            .expect("default crew map is valid")
            .0
    }

    pub fn stage(&self, name: &str) -> Option<&Stage> {
        self.stages.iter().find(|s| s.name == name)
    }

    /// The stages a role works, in map order.
    pub fn stages_for_role<'a>(&'a self, role: &'a str) -> impl Iterator<Item = &'a Stage> {
        self.stages.iter().filter(move |s| s.role == role)
    }

    /// Distinct roles in first-use order.
    pub fn roles(&self) -> Vec<&str> {
        let mut seen = HashSet::new();
        self.stages
            .iter()
            .map(|s| s.role.as_str())
            .filter(|r| seen.insert(*r))
            .collect()
    }
}

impl CrewMap {
    /// The map as prose for a mate's context: each stage with its role and
    /// where it goes next, and which stages `role` serves.
    pub fn render(&self, role: &str) -> String {
        let mut out = String::from("Crew map (first matching `to` edge wins):\n");
        for s in &self.stages {
            out.push_str(&format!("- {} ({})", s.name, s.role));
            if let Some(i) = &s.input {
                out.push_str(&format!(", in: {i}"));
            }
            if let Some(o) = &s.output {
                out.push_str(&format!(", out: {o}"));
            }
            out.push('\n');
            for e in &s.to {
                out.push_str(&format!("  -> {}", e.stage));
                if let Some(w) = &e.when {
                    out.push_str(&format!(" when {w}"));
                }
                if let Some(g) = &e.guard {
                    out.push_str(&format!(" (guard: {g})"));
                }
                out.push('\n');
            }
            for (label, rule) in [
                ("subagent", &s.split.subagent),
                ("helper", &s.split.helper),
                ("mate", &s.split.mate),
            ] {
                if let Some(r) = rule {
                    out.push_str(&format!("  split {label}: {r}\n"));
                }
            }
        }
        let mine: Vec<&str> = self
            .stages_for_role(role)
            .map(|s| s.name.as_str())
            .collect();
        if mine.is_empty() {
            out.push_str(&format!("Your role, {role}, serves no stage in this map."));
        } else {
            out.push_str(&format!("Your role, {role}, serves: {}.", mine.join(", ")));
        }
        out
    }
}

pub const DEFAULT_MAP: &str = "\
stages:
  triage:
    role: pm
    in: an issue, a message or a routine
    out: a spec, or an answer
    to:
      - stage: implement
        when: the spec is ready
      - stage: end
        when: the answer is the whole deliverable
  implement:
    role: eng
    in: a spec
    out: a pull request with passing tests
    split:
      subagent: quick read-only lookups
      helper: long work the owner may watch
    to:
      - stage: review
        when: PR open and tests pass
  review:
    role: review
    in: a pull request
    out: an approval and a merge card, or changes asked for
    to:
      - stage: implement
        when: changes are needed
      - stage: end
        when: approved and the merge card is asked
";

/// Reads a workspace's map. A missing file is the default map with no error;
/// an unreadable or invalid one is the default map plus the reason.
/// `known_roles` are the roles mates in the workspace can fill.
pub fn load(data_dir: &Path, workspace: u32, known_roles: &[String]) -> Loaded {
    let path = map_path(data_dir, workspace);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Loaded {
                map: CrewMap::default_map(),
                error: None,
                warnings: vec![],
            }
        }
        Err(e) => return fallback(format!("cannot read {}: {e}", path.display())),
    };
    match parse(&text, Some(known_roles)) {
        Ok((map, warnings)) => {
            for w in &warnings {
                tracing::warn!("crew map for workspace {workspace}: {w}");
            }
            Loaded {
                map,
                error: None,
                warnings,
            }
        }
        Err(e) => {
            tracing::warn!("crew map for workspace {workspace} not used: {e}");
            fallback(e)
        }
    }
}

fn fallback(error: String) -> Loaded {
    Loaded {
        map: CrewMap::default_map(),
        error: Some(format!("{error}; using the default map")),
        warnings: vec![],
    }
}

/// Parses and validates a map. Returns it with any warnings, or the first
/// error with its line number where it has one. `known_roles` of `None`
/// skips the role check.
pub fn parse(text: &str, known_roles: Option<&[String]>) -> Result<(CrewMap, Vec<String>), String> {
    let root = parse_tree(text)?;
    let Value::Map(top) = root else {
        return Err("the map must start with `stages:`".into());
    };
    let mut warnings = vec![];
    let mut stages_val = None;
    let mut gates = false;
    let mut stuck_after = STUCK_DEFAULT.to_string();
    for (k, v, line) in &top {
        match k.as_str() {
            "stuck_after" => {
                let t = scalar(v, *line, k)?;
                if !STUCK_AFTER.contains(&t) {
                    return Err(format!(
                        "line {line}: `stuck_after` is one of {}",
                        STUCK_AFTER.join(", ")
                    ));
                }
                stuck_after = t.to_string();
            }
            "stages" => stages_val = Some((v, *line)),
            "gates" => {
                gates = true;
                warnings.push("gates not enforced in Crew 1".to_string());
            }
            other => return Err(format!("line {line}: unknown key `{other}`")),
        }
    }
    let Some((Value::Map(entries), _)) = stages_val else {
        return Err("the map needs a `stages:` block with at least one stage".into());
    };
    if entries.is_empty() {
        return Err("the map needs at least one stage".into());
    }

    let mut stages: Vec<Stage> = vec![];
    for (name, body, line) in entries {
        if name == END {
            return Err(format!(
                "line {line}: `{END}` is where runs finish, not a stage you can define"
            ));
        }
        if stages.iter().any(|s| &s.name == name) {
            return Err(format!("line {line}: duplicate stage `{name}`"));
        }
        let Value::Map(fields) = body else {
            return Err(format!("line {line}: stage `{name}` needs a role"));
        };
        stages.push(stage_from(name, fields, *line)?);
    }

    let names: BTreeSet<&str> = stages.iter().map(|s| s.name.as_str()).collect();
    for s in &stages {
        if let Some(known) = known_roles {
            if !known.iter().any(|r| r == &s.role) {
                return Err(format!(
                    "stage `{}` uses unknown role `{}` (known: {})",
                    s.name,
                    s.role,
                    known.join(", ")
                ));
            }
        }
        for e in &s.to {
            if e.stage != END && !names.contains(e.stage.as_str()) {
                return Err(format!(
                    "stage `{}` hands to unknown stage `{}`",
                    s.name, e.stage
                ));
            }
        }
    }
    check_reachability(&stages)?;
    Ok((
        CrewMap {
            stages,
            gates,
            stuck_after,
        },
        warnings,
    ))
}

fn stage_from(name: &str, fields: &[(String, Value, usize)], line: usize) -> Result<Stage, String> {
    let mut stage = Stage {
        name: name.to_string(),
        role: String::new(),
        input: None,
        output: None,
        to: vec![],
        split: Split::default(),
    };
    for (k, v, l) in fields {
        match k.as_str() {
            "role" => stage.role = scalar(v, *l, k)?.to_string(),
            "in" => stage.input = Some(scalar(v, *l, k)?.to_string()),
            "out" => stage.output = Some(scalar(v, *l, k)?.to_string()),
            "to" => {
                let Value::List(items) = v else {
                    return Err(format!("line {l}: `to` must be a list of `- stage:` items"));
                };
                for (item, il) in items {
                    stage.to.push(edge_from(item, *il)?);
                }
            }
            "split" => {
                let Value::Map(parts) = v else {
                    return Err(format!("line {l}: `split` needs subagent, helper or mate"));
                };
                for (sk, sv, sl) in parts {
                    let text = Some(scalar(sv, *sl, sk)?.to_string());
                    match sk.as_str() {
                        "subagent" => stage.split.subagent = text,
                        "helper" => stage.split.helper = text,
                        "mate" => stage.split.mate = text,
                        other => {
                            return Err(format!("line {sl}: unknown split rule `{other}`"));
                        }
                    }
                }
            }
            other => return Err(format!("line {l}: unknown stage key `{other}`")),
        }
    }
    if stage.role.is_empty() {
        return Err(format!("line {line}: stage `{name}` needs a `role:`"));
    }
    if stage.to.is_empty() {
        return Err(format!(
            "line {line}: stage `{name}` needs at least one `to:` edge (use `stage: end` to finish)"
        ));
    }
    Ok(stage)
}

fn edge_from(item: &Value, line: usize) -> Result<Edge, String> {
    let Value::Map(fields) = item else {
        return Err(format!(
            "line {line}: a `to` item looks like `- stage: review`"
        ));
    };
    let (mut stage, mut when, mut guard, mut bounces) = (None, None, None, None);
    for (k, v, l) in fields {
        let text = scalar(v, *l, k)?.to_string();
        match k.as_str() {
            "bounces" => {
                bounces = Some(text.parse::<u32>().map_err(|_| {
                    format!("line {l}: `bounces` is a whole number of times, like 2")
                })?)
            }
            "stage" => stage = Some(text),
            "when" => when = Some(text),
            "guard" => guard = Some(text),
            other => return Err(format!("line {l}: unknown edge key `{other}`")),
        }
    }
    let stage = stage.ok_or_else(|| format!("line {line}: an edge needs `stage:`"))?;
    Ok(Edge {
        stage,
        when,
        guard,
        bounces,
    })
}

pub(super) fn scalar<'a>(v: &'a Value, line: usize, key: &str) -> Result<&'a str, String> {
    match v {
        Value::Str(s) if !s.is_empty() => Ok(s),
        Value::Str(_) => Err(format!("line {line}: `{key}` is empty")),
        _ => Err(format!("line {line}: `{key}` must be plain text")),
    }
}

/// Every stage must be reachable from the first, and every reachable stage
/// must be able to reach `end`, or a run would wander forever.
fn check_reachability(stages: &[Stage]) -> Result<(), String> {
    let next = |name: &str| -> Vec<&str> {
        stages
            .iter()
            .find(|s| s.name == name)
            .map(|s| s.to.iter().map(|e| e.stage.as_str()).collect())
            .unwrap_or_default()
    };
    let mut seen: HashSet<&str> = HashSet::new();
    let mut stack = vec![stages[0].name.as_str()];
    while let Some(n) = stack.pop() {
        if n != END && seen.insert(n) {
            stack.extend(next(n));
        }
    }
    if let Some(s) = stages.iter().find(|s| !seen.contains(s.name.as_str())) {
        return Err(format!(
            "stage `{}` is unreachable from the first stage `{}`",
            s.name, stages[0].name
        ));
    }
    // Stages that can reach end, grown until nothing changes.
    let mut done: HashSet<&str> = HashSet::new();
    loop {
        let before = done.len();
        for s in stages {
            if s.to
                .iter()
                .any(|e| e.stage == END || done.contains(e.stage.as_str()))
            {
                done.insert(s.name.as_str());
            }
        }
        if done.len() == before {
            break;
        }
    }
    if let Some(s) = stages.iter().find(|s| !done.contains(s.name.as_str())) {
        return Err(format!("stage `{}` can never reach `end`", s.name));
    }
    Ok(())
}

// A tiny tree for the YAML subset: maps, lists of maps, plain text.

#[derive(Debug)]
pub(super) enum Value {
    Str(String),
    /// key, value, 1-based line
    Map(Vec<(String, Value, usize)>),
    /// item, 1-based line
    List(Vec<(Value, usize)>),
}

struct Line {
    indent: usize,
    text: String,
    no: usize,
}

pub(super) fn parse_tree(text: &str) -> Result<Value, String> {
    let mut lines = vec![];
    for (i, raw) in text.lines().enumerate() {
        let no = i + 1;
        if raw.contains('\t') {
            return Err(format!("line {no}: use spaces, not tabs"));
        }
        let trimmed = raw.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        lines.push(Line {
            indent: raw.len() - trimmed.len(),
            text: trimmed.trim_end().to_string(),
            no,
        });
    }
    if lines.is_empty() {
        return Err("the map is empty".into());
    }
    let mut pos = 0;
    let indent = lines[0].indent;
    let v = block(&mut lines, &mut pos, indent)?;
    if pos < lines.len() {
        return Err(format!("line {}: unexpected indentation", lines[pos].no));
    }
    Ok(v)
}

fn block(lines: &mut Vec<Line>, pos: &mut usize, indent: usize) -> Result<Value, String> {
    if lines[*pos].text.starts_with("- ") || lines[*pos].text == "-" {
        let mut items = vec![];
        while *pos < lines.len()
            && lines[*pos].indent == indent
            && lines[*pos].text.starts_with('-')
        {
            let no = lines[*pos].no;
            let rest = lines[*pos].text[1..].trim_start().to_string();
            if rest.is_empty() {
                return Err(format!("line {no}: empty list item"));
            }
            // `- key: value` opens a map whose first line sits two columns in.
            let inner = indent + (lines[*pos].text.len() - rest.len());
            lines[*pos].indent = inner;
            lines[*pos].text = rest.clone();
            if split_key(&rest).is_some() {
                items.push((block(lines, pos, inner)?, no));
            } else {
                *pos += 1;
                items.push((Value::Str(rest), no));
            }
        }
        Ok(Value::List(items))
    } else {
        let mut entries = vec![];
        while *pos < lines.len() && lines[*pos].indent == indent {
            let (no, text) = (lines[*pos].no, lines[*pos].text.clone());
            if text.starts_with('-') {
                break;
            }
            let Some((key, value)) = split_key(&text) else {
                return Err(format!("line {no}: expected `key: value`, got `{text}`"));
            };
            *pos += 1;
            let v = if !value.is_empty() {
                Value::Str(value)
            } else if *pos < lines.len() && lines[*pos].indent > indent {
                let child = lines[*pos].indent;
                block(lines, pos, child)?
            } else {
                Value::Str(String::new())
            };
            if entries
                .iter()
                .any(|(k, _, _): &(String, Value, usize)| k == &key)
            {
                return Err(format!("line {no}: duplicate key `{key}`"));
            }
            entries.push((key, v, no));
        }
        if *pos < lines.len() && lines[*pos].indent > indent {
            return Err(format!("line {}: unexpected indentation", lines[*pos].no));
        }
        Ok(Value::Map(entries))
    }
}

/// `key: value` or `key:`; the key is a plain word.
fn split_key(text: &str) -> Option<(String, String)> {
    let (k, v) = match text.split_once(':') {
        Some((k, v)) if v.is_empty() || v.starts_with(' ') => (k, v),
        _ => return None,
    };
    if k.is_empty()
        || !k
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }
    Some((k.to_string(), v.trim().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roles() -> Vec<String> {
        ["pm", "eng", "review"].map(String::from).to_vec()
    }

    #[test]
    fn default_map_is_valid_and_is_the_pm_eng_review_flow() {
        let (map, warnings) = parse(DEFAULT_MAP, Some(&roles())).unwrap();
        assert!(warnings.is_empty());
        let names: Vec<_> = map.stages.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["triage", "implement", "review"]);
        assert_eq!(map.roles(), ["pm", "eng", "review"]);
        assert_eq!(map.stage("implement").unwrap().to[0].stage, "review");
    }

    #[test]
    fn to_keeps_order_and_reads_when_and_guard() {
        let text = "stages:\n  a:\n    role: pm\n    to:\n      - stage: b\n        when: big\n        guard: spec names files\n      - stage: end\n  b:\n    role: eng\n    to:\n      - stage: end\n";
        let (map, _) = parse(text, None).unwrap();
        let a = map.stage("a").unwrap();
        assert_eq!(a.to[0].stage, "b");
        assert_eq!(a.to[0].guard.as_deref(), Some("spec names files"));
        assert_eq!(a.to[1].stage, "end");
        assert_eq!(a.to[1].when, None);
    }

    #[test]
    fn stuck_after_and_bounces_parse() {
        let (map, _) = parse(DEFAULT_MAP, None).unwrap();
        assert_eq!(map.stuck_after, "1h");
        let text = "stuck_after: 4h\nstages:\n  a:\n    role: pm\n    to:\n      - stage: a\n        bounces: 2\n      - stage: end\n";
        let (map, _) = parse(text, None).unwrap();
        assert_eq!(map.stuck_after, "4h");
        assert_eq!(map.stage("a").unwrap().to[0].bounces, Some(2));
        assert_eq!(map.stage("a").unwrap().to[1].bounces, None);
        assert_eq!(stuck_ms("off"), None);
        let (map, _) = parse(&text.replace("4h", "off"), None).unwrap();
        assert_eq!(map.stuck_after, "off");
        assert!(parse(&text.replace("4h", "2h"), None)
            .unwrap_err()
            .contains("stuck_after"));
        assert!(parse(&text.replace("bounces: 2", "bounces: x"), None)
            .unwrap_err()
            .contains("bounces"));
    }

    #[test]
    fn gates_parse_with_a_warning() {
        let text = format!("{DEFAULT_MAP}gates: needs-review\n");
        let (map, warnings) = parse(&text, None).unwrap();
        assert!(map.gates);
        assert_eq!(warnings, ["gates not enforced in Crew 1"]);
    }

    fn err(text: &str) -> String {
        parse(text, Some(&roles())).unwrap_err()
    }

    #[test]
    fn broken_maps_say_what_is_wrong() {
        assert!(err("").contains("empty"));
        assert!(err("stages:\n").contains("at least one stage"));
        let dup = "stages:\n  a:\n    role: pm\n    to:\n      - stage: end\n  a:\n    role: pm\n    to:\n      - stage: end\n";
        assert!(err(dup).contains("duplicate"));
        let role = "stages:\n  a:\n    role: qa\n    to:\n      - stage: end\n";
        assert!(err(role).contains("unknown role `qa`"));
        let unknown = "stages:\n  a:\n    role: pm\n    to:\n      - stage: nowhere\n";
        assert!(err(unknown).contains("unknown stage `nowhere`"));
        let noend = "stages:\n  a:\n    role: pm\n    to:\n      - stage: b\n  b:\n    role: eng\n    to:\n      - stage: a\n";
        assert!(err(noend).contains("never reach `end`"));
        let orphan = "stages:\n  a:\n    role: pm\n    to:\n      - stage: end\n  b:\n    role: eng\n    to:\n      - stage: end\n";
        assert!(err(orphan).contains("unreachable"));
        assert!(err("stages:\n\ta: 1\n").contains("tabs"));
        let key = "stages:\n  a:\n    role: pm\n    colour: red\n    to:\n      - stage: end\n";
        assert!(err(key).contains("unknown stage key `colour`"));
    }

    #[test]
    fn load_falls_back_to_the_default_with_the_reason() {
        let dir = tempfile::tempdir().unwrap();
        let none = load(dir.path(), 1, &roles());
        assert_eq!(none.map, CrewMap::default_map());
        assert_eq!(none.error, None);

        let path = map_path(dir.path(), 1);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "stages:\n  a:\n    role: qa\n").unwrap();
        let bad = load(dir.path(), 1, &roles());
        assert_eq!(bad.map, CrewMap::default_map());
        assert!(bad.error.unwrap().contains("using the default map"));

        std::fs::write(
            &path,
            "stages:\n  only:\n    role: eng\n    to:\n      - stage: end\n",
        )
        .unwrap();
        let ok = load(dir.path(), 1, &roles());
        assert_eq!(ok.error, None);
        assert_eq!(ok.map.stages.len(), 1);
    }
}
