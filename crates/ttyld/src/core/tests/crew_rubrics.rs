//! Scorer rubrics (#591).

use super::*;
use crate::core::crew_rubrics::{parse, sampled, sampling, DEFAULT_RUBRICS};

fn stages() -> Vec<String> {
    ["triage", "implement", "review"].map(String::from).to_vec()
}

fn err(text: &str) -> String {
    parse(text, Some(&stages())).unwrap_err()
}

#[test]
fn the_default_rubrics_parse_against_the_default_map() {
    let r = parse(DEFAULT_RUBRICS, Some(&stages())).unwrap();
    assert_eq!(r.len(), 2);
    assert_eq!((r[0].id.as_str(), r[0].target.as_str()), ("eng-pr", "run"));
    assert_eq!(r[0].passing, 0.7);
    assert_eq!(r[0].sampling, "every");
    assert_eq!(r[0].criteria[0].label, "Scope matches the issue");
    assert_eq!(r[1].applies_to, "review");
}

#[test]
fn sampling_and_passing_override_per_rubric() {
    let r = parse(
        "sampling: 1 in 4
rubrics:
  a:
    target: mate
    for: eng
    passing: 0.5
    criteria:
      - id: x
        label: X
  b:
    target: run
    sampling: off
    criteria:
      - id: y
        label: Y
",
        Some(&stages()),
    )
    .unwrap();
    assert_eq!((r[0].sampling.as_str(), r[0].passing), ("1 in 4", 0.5));
    assert_eq!((r[1].sampling.as_str(), r[1].passing), ("off", 0.7));
}

#[test]
fn sampling_takes_only_known_forms_and_picks_every_nth() {
    assert_eq!(sampling(" 1 in 3 ").as_deref(), Some("1 in 3"));
    for bad in ["1 in 1", "1 in 0", "2 in 3", "sometimes", "1 in x"] {
        assert_eq!(sampling(bad), None, "{bad}");
    }
    assert!(sampled("every", 7) && !sampled("off", 0));
    let hits: Vec<u64> = (0..7).filter(|n| sampled("1 in 3", *n)).collect();
    assert_eq!(hits, [0, 3, 6]);
}

#[test]
fn broken_files_say_what_is_wrong() {
    let one = |extra: &str| {
        format!("rubrics:\n  a:\n{extra}    criteria:\n      - id: x\n        label: X\n")
    };
    assert!(err(&one("")).contains("no `target`"));
    assert!(err(&one("    target: team\n")).contains("not one of"));
    assert!(err(&one("    target: stage\n")).contains("needs `for`"));
    assert!(err(&one("    target: run\n    for: eng\n")).contains("takes no `for`"));
    assert!(err(&one("    target: stage\n    for: ship\n")).contains("not a stage"));
    assert!(err(&one("    target: run\n    passing: 1.5\n")).contains("0 to 1"));
    assert!(err(&one("    target: run\n    sampling: 1 in 1\n")).contains("sampling"));
    assert!(err(&one("    target: run\n    colour: red\n")).contains("unknown key"));
    assert!(err("rubrics:\n  a:\n    target: run\n").contains("no `criteria`"));
    assert!(err("sampling: every\n").contains("no rubrics"));
    assert!(err("rubrics:\n  a:\n    target: run\n    criteria:\n      - id: x\n        label: X\n      - id: x\n        label: Y\n")
        .contains("appears twice"));
    assert!(err("rubrics:\n  a:\n    target: run\n    criteria:\n      - id: x\n  b:\n    target: run\n    criteria:\n      - id: y\n        label: Y\n")
        .contains("needs an `id` and a `label`"));
    // Two rubrics for the same target would both claim its score.
    let two = format!(
        "{}{}",
        one("    target: run\n"),
        "  b:\n    target: run\n    criteria:\n      - id: y\n        label: Y\n"
    );
    assert!(err(&two).contains("already grades the run"));
}

#[tokio::test]
async fn a_workspace_gets_the_defaults_until_it_has_a_file() {
    let f = fixture();
    let d = f.core.crew_rubrics(1).unwrap();
    assert!(!d.stored && d.error.is_none());
    assert_eq!(d.rubrics.len(), 2);

    let dir = f._dir.path().join("data").join("crew");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("1.rubrics.yml"),
        "rubrics:\n  mine:\n    target: run\n    criteria:\n      - id: a\n        label: A\n",
    )
    .unwrap();
    let s = f.core.crew_rubrics(1).unwrap();
    assert!(s.stored);
    assert_eq!(s.rubrics[0].id, "mine");
    assert_eq!(f.core.crew_rubrics(2).unwrap().rubrics.len(), 2);

    std::fs::write(dir.join("1.rubrics.yml"), "rubrics:\n  x: nope\n").unwrap();
    let broken = f.core.crew_rubrics(1).unwrap();
    assert!(!broken.stored);
    assert!(broken.error.unwrap().contains("using the default rubrics"));
    assert_eq!(broken.rubrics.len(), 2);
}
