//! Scorer rubrics (#591, Crew 8): what the judge grades a finished run, a
//! stage or a mate on, as a 0 to 1 score.
//!
//! One file per workspace, `crew/<n>.rubrics.yml` under ttyld's data dir,
//! in the same indentation subset of YAML as the crew map:
//!
//! ```text
//! sampling: every              # every | 1 in 4 | off; the default for rubrics
//! rubrics:
//!   eng-pr:
//!     target: run              # run | stage | mate
//!     passing: 0.70            # 0 to 1, the mean that counts as a pass
//!     criteria:
//!       - id: scope
//!         label: Scope matches the issue
//!         ask: Did the change stay inside what the issue asked for?
//!   eng-review:
//!     target: stage
//!     for: review              # the stage, or for a mate rubric its name or role
//!     sampling: 1 in 2
//!     criteria:
//!       - id: findings
//!         label: Findings are real
//! ```
//!
//! A file that fails to load never blocks anything: [`load`] returns the
//! built-in rubrics and the reason. Scoring finished runs is #592.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use ttyl_api::api::{CrewRubric, CrewRubrics, RubricCriterion};

use super::crew::{parse_tree, scalar, Value};
use super::{workspaces, Core, Result};

pub const TARGETS: [&str; 3] = ["run", "stage", "mate"];
const DEFAULT_PASSING: f64 = 0.7;
const MAX_CRITERIA: usize = 12;

/// Where a workspace's rubrics live under ttyld's data dir.
pub fn rubrics_path(data_dir: &Path, workspace: u32) -> PathBuf {
    data_dir
        .join("crew")
        .join(format!("{workspace}.rubrics.yml"))
}

/// The rubrics a workspace without a file uses: one for the run, one for
/// the review stage of the default map.
/// A question asks only for what a run's record can show, so nothing here asks
/// whether a test failed before the change: runs don't record that.
pub const DEFAULT_RUBRICS: &str = "\
sampling: every
rubrics:
  eng-pr:
    target: run
    passing: 0.70
    criteria:
      - id: scope
        label: Scope matches the issue
        ask: Did the change stay inside what the issue asked for?
      - id: tests
        label: Tests cover the change
        ask: Does the test code check what the change does? A test result alone is not enough to tell.
      - id: handoff
        label: The PR says what and why
        ask: Could a reviewer follow the description without the thread?
  eng-review:
    target: stage
    for: review
    passing: 0.70
    criteria:
      - id: real
        label: Findings are real
        ask: Does each finding point at a defect the change adds?
      - id: missed
        label: Nothing obvious missed
        ask: Is there a defect in the diff the review did not mention?
";

pub struct Loaded {
    pub rubrics: Vec<CrewRubric>,
    pub stored: bool,
    pub error: Option<String>,
}

fn defaults() -> Vec<CrewRubric> {
    // The built-ins are tested to parse.
    parse(DEFAULT_RUBRICS, None).unwrap_or_default()
}

/// Reads workspace `workspace`'s rubrics. `stages` are the names in its crew
/// map: a stage rubric naming another is an error.
pub fn load(data_dir: &Path, workspace: u32, stages: &[String]) -> Loaded {
    let path = rubrics_path(data_dir, workspace);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Loaded {
                rubrics: defaults(),
                stored: false,
                error: None,
            }
        }
        Err(e) => return fallback(format!("cannot read {}: {e}", path.display())),
    };
    match parse(&text, Some(stages)) {
        Ok(rubrics) => Loaded {
            rubrics,
            stored: true,
            error: None,
        },
        Err(e) => {
            tracing::warn!("rubrics for workspace {workspace} not used: {e}");
            fallback(e)
        }
    }
}

fn fallback(error: String) -> Loaded {
    Loaded {
        rubrics: defaults(),
        stored: false,
        error: Some(format!("{error}; using the default rubrics")),
    }
}

/// `every`, `off` or `1 in N` (N from 2) as the label it is shown by.
pub fn sampling(v: &str) -> Option<String> {
    let v = v.trim();
    if v == "every" || v == "off" {
        return Some(v.to_string());
    }
    let n: u32 = v.strip_prefix("1 in ")?.trim().parse().ok()?;
    (n >= 2).then(|| format!("1 in {n}"))
}

/// Whether a run numbered `ordinal` (0-based, per workspace) is scored under
/// `sampling`. `1 in N` takes every Nth, starting with the first.
#[allow(dead_code)] // the scoring pass of #592 calls it
pub fn sampled(sampling: &str, ordinal: u64) -> bool {
    match sampling {
        "every" => true,
        "off" => false,
        s => s
            .strip_prefix("1 in ")
            .and_then(|n| n.parse::<u64>().ok())
            .is_some_and(|n| n > 0 && ordinal.is_multiple_of(n)),
    }
}

/// Parses and validates a rubrics file. `stages` of `None` skips the check
/// that stage rubrics name a stage of the map.
pub fn parse(
    text: &str,
    stages: Option<&[String]>,
) -> std::result::Result<Vec<CrewRubric>, String> {
    let Value::Map(top) = parse_tree(text).map_err(|e| e.replace("the map", "the file"))? else {
        return Err("the file must be `key: value` lines".into());
    };
    let mut default_sampling = "every".to_string();
    let mut rubrics = vec![];
    for (key, value, line) in &top {
        match key.as_str() {
            "sampling" => {
                let v = scalar(value, *line, "sampling")?;
                default_sampling = sampling(v).ok_or_else(|| bad_sampling(*line, v))?;
            }
            "rubrics" => {
                let Value::Map(entries) = value else {
                    return Err(format!("line {line}: `rubrics` needs one entry per rubric"));
                };
                for (id, body, at) in entries {
                    rubrics.push(rubric_from(id, body, *at, &default_sampling, stages)?);
                }
            }
            other => return Err(format!("line {line}: unknown key `{other}`")),
        }
    }
    if rubrics.is_empty() {
        return Err("no rubrics: add some under `rubrics:`".into());
    }
    // Two rubrics for the same target would both claim its score.
    let mut seen = HashSet::new();
    for r in &rubrics {
        if !seen.insert((r.target.clone(), r.applies_to.clone())) {
            let what = if r.applies_to.is_empty() {
                r.target.clone()
            } else {
                format!("{} `{}`", r.target, r.applies_to)
            };
            return Err(format!(
                "`{}`: another rubric already grades the {what}",
                r.id
            ));
        }
    }
    Ok(rubrics)
}

fn bad_sampling(line: usize, v: &str) -> String {
    format!("line {line}: sampling `{v}` is not `every`, `1 in N` (N from 2) or `off`")
}

fn rubric_from(
    id: &str,
    body: &Value,
    line: usize,
    default_sampling: &str,
    stages: Option<&[String]>,
) -> std::result::Result<CrewRubric, String> {
    let Value::Map(fields) = body else {
        return Err(format!("line {line}: rubric `{id}` needs fields under it"));
    };
    let mut r = CrewRubric {
        id: id.to_string(),
        passing: DEFAULT_PASSING,
        sampling: default_sampling.to_string(),
        ..Default::default()
    };
    let mut criteria = None;
    for (key, v, at) in fields {
        match key.as_str() {
            "target" => {
                let t = scalar(v, *at, "target")?;
                if !TARGETS.contains(&t) {
                    return Err(format!(
                        "line {at}: target `{t}` is not one of {}",
                        TARGETS.join(", ")
                    ));
                }
                r.target = t.to_string();
            }
            "for" => r.applies_to = scalar(v, *at, "for")?.to_string(),
            "passing" => {
                let t = scalar(v, *at, "passing")?;
                r.passing = t
                    .parse::<f64>()
                    .ok()
                    .filter(|p| (0.0..=1.0).contains(p))
                    .ok_or_else(|| {
                        format!("line {at}: passing `{t}` is not a number from 0 to 1")
                    })?;
            }
            "sampling" => {
                let t = scalar(v, *at, "sampling")?;
                r.sampling = sampling(t).ok_or_else(|| bad_sampling(*at, t))?;
            }
            "criteria" => criteria = Some((v, *at)),
            other => return Err(format!("line {at}: unknown key `{other}` in rubric `{id}`")),
        }
    }
    if r.target.is_empty() {
        return Err(format!("line {line}: rubric `{id}` has no `target`"));
    }
    match (r.target.as_str(), r.applies_to.is_empty()) {
        ("run", false) => return Err(format!("line {line}: a run rubric takes no `for`")),
        ("stage" | "mate", true) => {
            return Err(format!("line {line}: a {} rubric needs `for`", r.target))
        }
        _ => {}
    }
    if let (Some(stages), "stage") = (stages, r.target.as_str()) {
        if !stages.contains(&r.applies_to) {
            return Err(format!(
                "line {line}: `{}` is not a stage of the crew map",
                r.applies_to
            ));
        }
    }
    let Some((list, at)) = criteria else {
        return Err(format!("line {line}: rubric `{id}` has no `criteria`"));
    };
    r.criteria = criteria_from(id, list, at)?;
    Ok(r)
}

fn criteria_from(
    rubric: &str,
    v: &Value,
    line: usize,
) -> std::result::Result<Vec<RubricCriterion>, String> {
    let Value::List(items) = v else {
        return Err(format!(
            "line {line}: `criteria` is a list of `- id:` items"
        ));
    };
    if items.is_empty() || items.len() > MAX_CRITERIA {
        return Err(format!(
            "line {line}: rubric `{rubric}` needs 1 to {MAX_CRITERIA} criteria"
        ));
    }
    let mut out: Vec<RubricCriterion> = vec![];
    for (item, at) in items {
        let Value::Map(fields) = item else {
            return Err(format!(
                "line {at}: a criterion is `id:` and `label:` lines"
            ));
        };
        let mut c = RubricCriterion::default();
        for (key, v, n) in fields {
            let t = scalar(v, *n, key)?.to_string();
            match key.as_str() {
                "id" => c.id = t,
                "label" => c.label = t,
                "ask" => c.ask = t,
                other => return Err(format!("line {n}: unknown key `{other}` in a criterion")),
            }
        }
        if c.id.is_empty() || c.label.is_empty() {
            return Err(format!(
                "line {at}: a criterion needs an `id` and a `label`"
            ));
        }
        if out.iter().any(|o| o.id == c.id) {
            return Err(format!("line {at}: criterion `{}` appears twice", c.id));
        }
        out.push(c);
    }
    Ok(out)
}

impl Core {
    /// Workspace `n`'s scorer rubrics: its file, or the defaults.
    pub fn crew_rubrics(&self, n: u32) -> Result<CrewRubrics> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let stages: Vec<String> = super::factory::crew_map(&inner.db, &inner.data_dir, n)
            .map
            .stages
            .iter()
            .map(|s| s.name.clone())
            .collect();
        let l = load(&inner.data_dir, n, &stages);
        Ok(CrewRubrics {
            workspace: n,
            rubrics: l.rubrics,
            stored: l.stored,
            error: l.error,
        })
    }
}
