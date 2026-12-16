//! Pinned lines of a crew map (#783, part of #706): the lines the owner
//! edited by hand, which a scan keeps.
//!
//! A line is named by a key: `stuck_after`, `<stage>.role`, `.in`, `.out`,
//! `<stage>.split.<subagent|helper|mate>`, or `<stage>.to.<target>.<when|
//! guard|bounces>`. [`changed_keys`] names the lines an owner's edit changed
//! or added; [`keep`] lays the pinned lines of the map in use over a scan's
//! draft, and [`to_text`] writes the result back as a map file.
//!
//! Not pinned: a line the owner deleted, or a stage or edge they removed. A
//! scan may bring those back; the card shows the diff before it is applied.

use std::collections::BTreeMap;

use ttyl_api::api::CrewMapPin;

use super::crew::{self, CrewMap, Edge, Stage, END, STUCK_DEFAULT};

/// Every line of `map` by key.
pub fn lines(map: &CrewMap) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    out.insert("stuck_after".to_string(), map.stuck_after.clone());
    for s in &map.stages {
        let n = &s.name;
        out.insert(format!("{n}.role"), s.role.clone());
        if let Some(v) = &s.input {
            out.insert(format!("{n}.in"), v.clone());
        }
        if let Some(v) = &s.output {
            out.insert(format!("{n}.out"), v.clone());
        }
        for (k, v) in [
            ("subagent", &s.split.subagent),
            ("helper", &s.split.helper),
            ("mate", &s.split.mate),
        ] {
            if let Some(v) = v {
                out.insert(format!("{n}.split.{k}"), v.clone());
            }
        }
        for e in &s.to {
            let t = &e.stage;
            if let Some(v) = &e.when {
                out.insert(format!("{n}.to.{t}.when"), v.clone());
            }
            if let Some(v) = &e.guard {
                out.insert(format!("{n}.to.{t}.guard"), v.clone());
            }
            if let Some(v) = e.bounces {
                out.insert(format!("{n}.to.{t}.bounces"), v.to_string());
            }
        }
    }
    out
}

/// The lines of `after` that are new or differ from `before`.
pub fn changed_keys(before: &CrewMap, after: &CrewMap) -> Vec<String> {
    let was = lines(before);
    lines(after)
        .into_iter()
        .filter(|(k, v)| was.get(k) != Some(v))
        .map(|(k, _)| k)
        .collect()
}

/// The pin for `key` as the app shows it.
pub fn pin_of(key: &str, map: &CrewMap) -> Option<CrewMapPin> {
    let value = lines(map).get(key)?.clone();
    let (stage, field) = match key.split_once('.') {
        Some((s, rest)) => (s.to_string(), rest.to_string()),
        None => (String::new(), key.to_string()),
    };
    let label = match field.rsplit_once('.') {
        Some((head, last)) if head.starts_with("to.") => {
            format!("{} {last}", head.trim_start_matches("to."))
        }
        Some((_, last)) => format!("split {last}"),
        None => field.clone(),
    };
    let line = if field.contains('.') {
        format!("{label}: {value}")
    } else {
        format!("{field}: {value}")
    };
    Some(CrewMapPin {
        key: key.to_string(),
        stage,
        line,
    })
}

fn set_edge(edge: &mut Edge, field: &str, from: &Edge) {
    match field {
        "when" => edge.when = from.when.clone(),
        "guard" => edge.guard = from.guard.clone(),
        "bounces" => edge.bounces = from.bounces,
        _ => {}
    }
}

fn keep_one(draft: &mut CrewMap, current: &CrewMap, pins: &[String]) -> Vec<String> {
    let have = lines(current);
    let mut kept = vec![];
    for key in pins {
        if !have.contains_key(key) {
            continue;
        }
        if key == "stuck_after" {
            draft.stuck_after = current.stuck_after.clone();
            kept.push(key.clone());
            continue;
        }
        // `<stage>.<field>`: the stage name has no dot, and edge targets and
        // split labels come after it.
        let Some((stage, rest)) = key.split_once('.') else {
            continue;
        };
        let Some(cur) = current.stage(stage) else {
            continue;
        };
        if draft.stage(stage).is_none() {
            // The scan dropped a stage the owner has lines in: keep it.
            draft.stages.push(cur.clone());
        }
        let Some(d) = draft.stages.iter_mut().find(|s| s.name == stage) else {
            continue;
        };
        if let Some(label) = rest.strip_prefix("split.") {
            match label {
                "subagent" => d.split.subagent = cur.split.subagent.clone(),
                "helper" => d.split.helper = cur.split.helper.clone(),
                "mate" => d.split.mate = cur.split.mate.clone(),
                _ => continue,
            }
        } else if let Some(edge) = rest.strip_prefix("to.") {
            let Some((target, field)) = edge.rsplit_once('.') else {
                continue;
            };
            let Some(from) = cur.to.iter().find(|e| e.stage == target) else {
                continue;
            };
            if !d.to.iter().any(|e| e.stage == target) {
                // Before the edge that ends the run, so it still gets a turn.
                let at =
                    d.to.iter()
                        .position(|e| e.stage == END)
                        .unwrap_or(d.to.len());
                d.to.insert(
                    at,
                    Edge {
                        stage: target.to_string(),
                        when: None,
                        guard: None,
                        bounces: None,
                    },
                );
            }
            if let Some(e) = d.to.iter_mut().find(|e| e.stage == target) {
                set_edge(e, field, from);
            }
        } else {
            match rest {
                "role" => d.role = cur.role.clone(),
                "in" => d.input = cur.input.clone(),
                "out" => d.output = cur.output.clone(),
                _ => continue,
            }
        }
        kept.push(key.clone());
    }
    kept.sort();
    kept.dedup();
    kept
}

/// Lays the `pins` that `current` still has over `draft`, one at a time.
/// A pin that would leave the draft unparseable (its stage is gone from the
/// scan, or an edge points at one that is) is left out and named with the
/// reason. Returns the pins kept in key order and those that did not fit.
/// A pin `current` no longer has is dropped without a word.
pub fn keep(
    draft: &mut CrewMap,
    current: &CrewMap,
    pins: &[String],
) -> (Vec<String>, Vec<(String, String)>) {
    let mut kept = vec![];
    let mut unfit = vec![];
    for key in pins {
        let mut trial = draft.clone();
        if keep_one(&mut trial, current, std::slice::from_ref(key)).is_empty() {
            continue;
        }
        match crew::parse(&to_text(&trial), None) {
            Ok(_) => {
                *draft = trial;
                kept.push(key.clone());
            }
            Err(e) => unfit.push((key.clone(), e)),
        }
    }
    kept.sort();
    kept.dedup();
    (kept, unfit)
}

fn put(out: &mut String, indent: usize, key: &str, value: &str) {
    out.push_str(&" ".repeat(indent));
    out.push_str(key);
    out.push_str(": ");
    out.push_str(value);
    out.push('\n');
}

fn stage_text(out: &mut String, s: &Stage) {
    out.push_str(&format!("  {}:\n", s.name));
    put(out, 4, "role", &s.role);
    if let Some(v) = &s.input {
        put(out, 4, "in", v);
    }
    if let Some(v) = &s.output {
        put(out, 4, "out", v);
    }
    let split = [
        ("subagent", &s.split.subagent),
        ("helper", &s.split.helper),
        ("mate", &s.split.mate),
    ];
    if split.iter().any(|(_, v)| v.is_some()) {
        out.push_str("    split:\n");
        for (k, v) in split {
            if let Some(v) = v {
                put(out, 6, k, v);
            }
        }
    }
    if !s.to.is_empty() {
        out.push_str("    to:\n");
        for e in &s.to {
            put(out, 6, "- stage", &e.stage);
            if let Some(v) = &e.when {
                put(out, 8, "when", v);
            }
            if let Some(v) = &e.guard {
                put(out, 8, "guard", v);
            }
            if let Some(v) = e.bounces {
                put(out, 8, "bounces", &v.to_string());
            }
        }
    }
}

/// `map` as a map file.
pub fn to_text(map: &CrewMap) -> String {
    let mut out = String::new();
    if map.stuck_after != STUCK_DEFAULT {
        put(&mut out, 0, "stuck_after", &map.stuck_after);
    }
    out.push_str("stages:\n");
    for s in &map.stages {
        stage_text(&mut out, s);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::crew::{self, DEFAULT_MAP};

    fn map(t: &str) -> CrewMap {
        crew::parse(t, None).unwrap().0
    }

    #[test]
    fn text_round_trips_through_the_parser() {
        let m = map(DEFAULT_MAP);
        assert_eq!(map(&to_text(&m)), m);
        let rich = "stuck_after: 4h\nstages:\n  a:\n    role: x\n    in: i\n    out: o\n    split:\n      helper: long work\n    to:\n      - stage: b\n        when: ready\n        guard: `cargo test` passes\n        bounces: 2\n      - stage: end\n  b:\n    role: y\n    to:\n      - stage: end\n";
        let m = map(rich);
        assert_eq!(map(&to_text(&m)), m);
    }

    #[test]
    fn changed_keys_name_only_what_was_edited() {
        let before = map(DEFAULT_MAP);
        let edited = map(&DEFAULT_MAP.replacen("role: eng", "role: builder", 1));
        assert_eq!(changed_keys(&before, &edited), vec!["implement.role"]);
        assert!(changed_keys(&before, &before).is_empty());
    }

    #[test]
    fn keep_lays_pins_over_a_draft_and_drops_stale_ones() {
        let current = map(&DEFAULT_MAP.replacen("when: the spec is ready", "when: tiny", 1));
        let mut draft = map(DEFAULT_MAP);
        let pins = vec![
            "triage.to.implement.when".to_string(),
            "gone.role".to_string(),
        ];
        let (kept, _) = keep(&mut draft, &current, &pins);
        assert_eq!(kept, vec!["triage.to.implement.when"]);
        assert_eq!(
            draft.stage("triage").unwrap().to[0].when.as_deref(),
            Some("tiny")
        );
    }

    #[test]
    fn keep_leaves_out_a_pin_that_cannot_fit_the_draft() {
        let current = map(DEFAULT_MAP);
        let mut draft = map("stages:\n  triage:\n    role: pm\n    to:\n      - stage: end\n");
        let (kept, unfit) = keep(&mut draft, &current, &["implement.role".to_string()]);
        // Its edge to `review` has nowhere to go in the draft: not kept.
        assert!(kept.is_empty());
        assert_eq!(unfit.len(), 1);
        assert!(crew::parse(&to_text(&draft), None).is_ok());
    }

    #[test]
    fn pin_lines_read_like_the_file() {
        let m = map(DEFAULT_MAP);
        assert_eq!(pin_of("implement.role", &m).unwrap().line, "role: eng");
        assert_eq!(
            pin_of("triage.to.implement.when", &m).unwrap().line,
            "implement when: the spec is ready"
        );
        assert!(pin_of("nope.role", &m).is_none());
    }
}
