//! A new mate starts on the owner's defaults (Settings → General), on
//! Claude Code, Codex or an ACP agent.

use super::*;
use ttyl_api::api::Defaults;

fn set(f: &Fixture, agent: &str, mode: PermissionMode) {
    f.core
        .set_defaults(Defaults {
            agent: agent.into(),
            permission_mode: mode,
            ..Default::default()
        })
        .unwrap();
}

fn on(f: &Fixture, model: &str) -> MateView {
    f.core
        .create(CreateMate {
            model: Some(model.into()),
            ..Default::default()
        })
        .unwrap()
}

#[tokio::test]
async fn unset_a_new_mate_runs_claude_on_its_profiles_model_in_auto() {
    let f = fixture();
    assert_eq!(f.core.defaults(), Defaults::default());
    let m = new(&f.core);
    assert_eq!(m.model, None);
    assert_eq!(m.permission_mode, PermissionMode::Auto);
}

#[tokio::test]
async fn auto_falls_back_to_ask_on_an_agent_with_no_auto() {
    let f = fixture();
    // Claude, Codex, Antigravity and Cursor start in Auto. Gemini has no
    // Auto of its own, so it stays on Ask.
    for (model, want) in [
        ("opus", PermissionMode::Auto),
        ("codex", PermissionMode::Auto),
        ("antigravity", PermissionMode::Auto),
        ("cursor", PermissionMode::Auto),
        ("gemini", PermissionMode::Ask),
    ] {
        assert_eq!(on(&f, model).permission_mode, want, "{model}");
    }
    // What the owner picked for the others isn't touched.
    set(&f, "claude", PermissionMode::Plan);
    assert_eq!(on(&f, "cursor").permission_mode, PermissionMode::Plan);
    set(&f, "claude", PermissionMode::Ask);
    assert_eq!(on(&f, "opus").permission_mode, PermissionMode::Ask);
}

#[tokio::test]
async fn a_mate_stored_without_a_mode_still_asks() {
    // Existing mates keep their mode: the column's missing value is Ask,
    // not the new default for mates being made.
    assert_eq!(PermissionMode::parse(""), PermissionMode::Ask);
    assert_eq!(PermissionMode::default(), PermissionMode::Ask);
}

#[tokio::test]
async fn claude_as_the_default_keeps_the_profiles_model() {
    let f = fixture();
    set(&f, "claude", PermissionMode::AcceptEdits);
    let m = new(&f.core);
    assert_eq!(m.model, None);
    assert_eq!(m.permission_mode, PermissionMode::AcceptEdits);
}

#[tokio::test]
async fn codex_as_the_default_starts_a_new_mate_on_codex() {
    let f = fixture();
    set(&f, "codex", PermissionMode::Plan);
    let m = new(&f.core);
    assert_eq!(m.model.as_deref(), Some("codex"));
    assert_eq!(m.permission_mode, PermissionMode::Plan);
    // A model of its own wins, and "" is Claude Code on the profile's model.
    assert_eq!(on(&f, "opus").model.as_deref(), Some("opus"));
    assert_eq!(on(&f, "").model, None);
    // Unset again, new mates go back to Claude Code.
    set(&f, "claude", PermissionMode::Ask);
    assert_eq!(new(&f.core).model, None);
}

#[tokio::test]
async fn an_acp_agent_as_the_default_starts_a_messaged_mate_on_it() {
    let f = fixture();
    set(&f, "cursor", PermissionMode::AcceptEdits);
    let sent = f.core.send(to(&[], "hi")).unwrap();
    let m = f.core.get(&sent.created[0]).unwrap();
    assert_eq!(m.model.as_deref(), Some("cursor"));
    assert_eq!(m.permission_mode, PermissionMode::AcceptEdits);
}

#[tokio::test]
async fn the_defaults_take_only_a_known_agent_and_a_full_folder() {
    let f = fixture();
    let put = |agent: &str, folder: Option<&str>| {
        f.core.set_defaults(Defaults {
            agent: agent.into(),
            clone_folder: folder.map(str::to_owned),
            ..Default::default()
        })
    };
    assert!(put("nope", None).is_err());
    assert!(put("claude", Some("code")).is_err());
    let home = put("codex", Some(" ~/code ")).unwrap();
    assert_eq!(
        home.clone_folder,
        Some(crate::paths::home().join("code").display().to_string())
    );
    assert_eq!(f.core.defaults(), home);
    // Blank goes back to ~/ttyl/repos.
    assert_eq!(put("codex", Some("")).unwrap().clone_folder, None);
    assert_eq!(f.core.defaults().clone_folder, None);
}

#[tokio::test]
async fn new_mates_start_in_the_picked_profile_until_it_goes() {
    let f = fixture();
    f.core
        .create_profile(ttyl_api::api::CreateProfile {
            name: "work".into(),
            from: None,
        })
        .unwrap();
    let pick = |profile: &str| {
        f.core.set_defaults(Defaults {
            profile: profile.into(),
            ..Default::default()
        })
    };
    assert!(pick("nope").is_err());
    assert_eq!(pick(" work ").unwrap().profile, "work");
    assert_eq!(new(&f.core).profile, "work");
    // A profile named on the mate wins.
    let named = f
        .core
        .create(CreateMate {
            profile: Some("default".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(named.profile, "default");
    // Gone from disk, new mates start in `default` again.
    std::fs::remove_dir_all(f.core.config().profiles_dir.join("work")).unwrap();
    assert_eq!(f.core.defaults().profile, "default");
}

#[tokio::test]
async fn a_codex_profile_starts_its_new_mates_on_codex() {
    use ttyl_api::api::{PatchProfile, ProfileMode};
    let f = fixture();
    let p = f
        .core
        .patch_profile(
            "code",
            PatchProfile {
                mode: Some(ProfileMode::Codex),
            },
        )
        .unwrap();
    assert_eq!(p.mode, ProfileMode::Codex);
    assert!(p.key_file.is_none());
    let in_code = |model: Option<&str>| {
        f.core
            .create(CreateMate {
                profile: Some("code".into()),
                model: model.map(str::to_owned),
                ..Default::default()
            })
            .unwrap()
            .model
    };
    assert_eq!(in_code(None).as_deref(), Some("codex"));
    // A model of its own wins.
    assert_eq!(in_code(Some("opus")).as_deref(), Some("opus"));
    // Other profiles follow the defaults.
    assert_eq!(new(&f.core).model, None);
}

/// Writes defaults as an older build stored them: no marker yet.
fn store_old(f: &Fixture, mode: PermissionMode) {
    let json = serde_json::to_string(&Defaults {
        permission_mode: mode,
        ..Default::default()
    })
    .unwrap();
    let db = &f.core.lock().db;
    db.execute("DELETE FROM meta WHERE key = 'defaults_auto_471'", [])
        .unwrap();
    db.execute(
        "INSERT INTO meta (key, value) VALUES ('defaults', ?1)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        [json],
    )
    .unwrap();
}

#[tokio::test]
async fn a_stored_ask_becomes_auto_once_and_a_later_ask_sticks() {
    let f = fixture();
    store_old(&f, PermissionMode::Ask);
    assert_eq!(f.core.defaults().permission_mode, PermissionMode::Auto);
    assert_eq!(new(&f.core).permission_mode, PermissionMode::Auto);
    // An Ask the owner picks after the move is theirs.
    set(&f, "claude", PermissionMode::Ask);
    assert_eq!(f.core.defaults().permission_mode, PermissionMode::Ask);
    assert_eq!(new(&f.core).permission_mode, PermissionMode::Ask);
}

#[tokio::test]
async fn an_ask_saved_before_any_read_still_sticks() {
    let f = fixture();
    store_old(&f, PermissionMode::Plan);
    set(&f, "claude", PermissionMode::Ask);
    assert_eq!(f.core.defaults().permission_mode, PermissionMode::Ask);
}

#[tokio::test]
async fn a_stored_plan_or_accept_edits_is_not_migrated() {
    let f = fixture();
    for mode in [PermissionMode::Plan, PermissionMode::AcceptEdits] {
        store_old(&f, mode);
        assert_eq!(f.core.defaults().permission_mode, mode);
    }
}
