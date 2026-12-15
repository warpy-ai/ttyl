use super::*;

fn mate(name: &str, profile: &str, role: &str, memory: &[&str]) -> ScanMate {
    ScanMate {
        name: name.into(),
        profile: profile.into(),
        role: (!role.is_empty()).then(|| role.into()),
        memory: memory.iter().map(|s| s.to_string()).collect(),
    }
}

/// A workspace shaped like this repo: ten mates, app/ios/crates.
fn ttyl() -> ScanInput {
    ScanInput {
        mates: vec![
            mate("lead", "default", "plans and routes the work", &[]),
            mate("desktop-ui", "default", "the React and Tauri app", &["Quiet look for the app UI"]),
            mate("agents-runtime", "default", "ttyld, the Rust runtime", &["Rust test gotchas in ttyld"]),
            mate("ios", "default", "the iPhone app in Swift", &[]),
            mate("review", "default", "reviews pull requests", &[]),
            mate("evals", "default", "runs evals", &[]),
            mate("docs-site", "default", "writes the docs", &[]),
            mate("security-review", "default", "", &[]),
            mate("infra", "default", "ci and releases", &[]),
            mate("research", "default", "", &[]),
        ],
        repos: vec![ScanRepo {
            name: "ttyl".into(),
            folders: ["app", "ios", "crates", "channel", "profiles"]
                .map(String::from)
                .to_vec(),
            languages: vec!["rust".into()],
            workflows: vec!["ci.yml".into()],
        }],
        prs: vec![],
        log: ScanLog::default(),
        docs: vec![
            "## Layout\n\n- `crates/`: Rust crates (`ttyl-api`, `ttyld`)\n- `app/`: Tauri shell and React UI\n- `ios/`: iPhone app and `TtylKit`\n\n## Checks\n\n- `cargo test --workspace && cargo fmt --all --check`\n- `cd app && bun run typecheck && bun test src`\n- `cd ios/TtylKit && swift test`\n".into(),
        ],
        current: crew::DEFAULT_MAP.to_string(),
    }
}

fn stage<'a>(s: &'a Scan, name: &str) -> &'a crew::Stage {
    s.map
        .stage(name)
        .unwrap_or_else(|| panic!("no stage {name}"))
}

#[test]
fn a_ttyl_shaped_workspace_gets_app_ttyld_ios_and_review() {
    let s = scan(&ttyl());
    assert!(s.changed, "{:?}", s.note);
    let names: Vec<_> = s.map.stages.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names[0], "triage");
    for want in ["app", "ttyld", "ios", "review"] {
        assert!(names.contains(&want), "{want} missing from {names:?}");
    }
    assert_eq!(stage(&s, "app").role, "desktop-ui");
    assert_eq!(stage(&s, "ttyld").role, "agents-runtime");
    assert_eq!(stage(&s, "ios").role, "ios");
    assert_eq!(stage(&s, "review").role, "review");
    assert_eq!(stage(&s, "triage").role, "lead");
}

#[test]
fn every_stage_has_a_reason_and_a_role_that_is_an_existing_mate() {
    let input = ttyl();
    let s = scan(&input);
    for st in &s.map.stages {
        assert!(input.mates.iter().any(|m| m.name == st.role), "{}", st.role);
        assert!(s
            .reasons
            .iter()
            .any(|r| r.stage == st.name && !r.reason.is_empty()));
    }
}

#[test]
fn the_draft_parses_with_every_stage_reachable_and_ending() {
    let input = ttyl();
    let s = scan(&input);
    let roles: Vec<String> = input.mates.iter().map(|m| m.name.clone()).collect();
    assert!(crew::parse(&s.text, Some(&roles)).is_ok());
}

#[test]
fn guards_come_from_the_check_commands_in_the_docs() {
    let s = scan(&ttyl());
    let g = |name: &str| stage(&s, name).to[0].guard.clone().unwrap_or_default();
    assert!(g("app").contains("cd app && bun run typecheck"));
    assert!(g("ttyld").contains("cargo test --workspace"));
    assert!(g("ios").contains("swift test"));
}

#[test]
fn review_sends_work_back_with_a_bounce_limit_tightened_by_the_log() {
    let mut input = ttyl();
    input.log.bounces = vec![("review".into(), "app".into(), 4)];
    let s = scan(&input);
    let r = stage(&s, "review");
    let to = |stage: &str| r.to.iter().find(|e| e.stage == stage).unwrap().bounces;
    assert_eq!(to("app"), Some(2));
    assert_eq!(to("ios"), Some(3));
}

#[test]
fn an_area_without_a_folder_or_a_pr_gets_no_stage() {
    let mut input = ttyl();
    input.repos[0].folders = vec!["app".into(), "crates".into()];
    let s = scan(&input);
    assert!(s.map.stage("ios").is_none());
    // A merged PR touching ios/ brings it back.
    input.prs = vec![ScanPr {
        paths: vec!["ios/TtylKit/Sources/a.swift".into()],
        labels: vec![],
    }];
    assert!(scan(&input).map.stage("ios").is_some());
}

#[test]
fn an_idle_stage_is_dropped_unless_a_pr_touched_its_area() {
    let mut input = ttyl();
    input.log.idle = vec!["ios".into()];
    assert!(scan(&input).map.stage("ios").is_none());
    input.prs = vec![ScanPr {
        paths: vec!["ios/x.swift".into()],
        labels: vec![],
    }];
    assert!(scan(&input).map.stage("ios").is_some());
}

#[test]
fn without_a_reviewer_work_ends_after_the_build_stage() {
    let mut input = ttyl();
    input.mates.retain(|m| !m.is_any(REVIEWERS));
    let s = scan(&input);
    assert!(s.changed, "{:?}", s.note);
    assert!(s.map.stage("review").is_none());
    assert_eq!(stage(&s, "app").to[0].stage, END);
}

#[test]
fn without_a_planner_the_current_map_stays() {
    let mut input = ttyl();
    input.mates.retain(|m| !m.is_any(PLANNERS));
    let s = scan(&input);
    assert!(!s.changed);
    assert!(s.note.unwrap().contains("planning mate"));
}

#[test]
fn too_few_signals_returns_the_current_map_with_a_reason() {
    let mut input = ttyl();
    input.mates.truncate(1);
    let s = scan(&input);
    assert!(!s.changed);
    assert_eq!(s.text, crew::DEFAULT_MAP);
    assert!(s.note.unwrap().contains("too few signals"));

    let mut input = ttyl();
    input.repos[0].folders = vec!["profiles".into()];
    let s = scan(&input);
    assert!(!s.changed);
    assert!(s.note.unwrap().contains("too few signals"));
}

#[test]
fn a_scan_of_the_map_it_just_drafted_is_unchanged() {
    let mut input = ttyl();
    input.current = scan(&input).text;
    assert!(!scan(&input).changed);
}

#[test]
fn a_mate_whose_name_is_not_a_plain_role_token_gets_no_stage() {
    let mut input = ttyl();
    input.mates[1].name = "Desktop UI".into();
    let s = scan(&input);
    assert!(s.map.stages.iter().all(|st| st.role != "Desktop UI"));
    assert!(s.map.stage("ttyld").is_some());
}

#[test]
fn guards_ignore_layout_bullets_and_non_commands() {
    let mut input = ttyl();
    input.docs = vec![
        "## Layout\n\n- `crates/`: Rust crates\n- `app/`: the app\n- `cd app && bun test`\n".into(),
    ];
    let s = scan(&input);
    assert!(s.changed);
    for st in &s.map.stages {
        assert!(st.to.iter().all(|e| e.guard.is_none()), "{}", st.name);
    }
    assert!(!looks_like_command("crates/"));
    assert!(looks_like_command("cargo test"));
}

#[test]
fn a_role_text_does_not_make_a_builder_a_planner_or_reviewer() {
    let mut input = ttyl();
    input.mates[1].role = Some("plans, routes and reviews the app".into());
    let s = scan(&input);
    assert_eq!(stage(&s, "app").role, "desktop-ui");
    assert_eq!(stage(&s, "triage").role, "lead");
    assert_eq!(stage(&s, "review").role, "review");
}

#[test]
fn a_tie_goes_to_the_name_that_sorts_first() {
    let mut input = ttyl();
    input.mates.push(mate("app-b", "default", "the app", &[]));
    input.mates.push(mate("app-a", "default", "the app", &[]));
    input.mates.retain(|m| m.name != "desktop-ui");
    let first = scan(&input);
    input.mates.reverse();
    let second = scan(&input);
    assert_eq!(stage(&first, "app").role, "app-a");
    assert_eq!(stage(&second, "app").role, "app-a");
}
