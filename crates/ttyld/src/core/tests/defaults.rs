//! A new mate starts on the owner's defaults (Settings → General), on
//! Claude Code, Codex or an ACP agent.

use super::*;
use ttyl_api::api::Defaults;

fn set(f: &Fixture, agent: &str, mode: PermissionMode) {
    f.core
        .set_defaults(Defaults {
            agent: agent.into(),
            permission_mode: mode,
            clone_folder: None,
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
async fn unset_a_new_mate_runs_claude_on_its_profiles_model_and_asks_first() {
    let f = fixture();
    assert_eq!(f.core.defaults(), Defaults::default());
    let m = new(&f.core);
    assert_eq!(m.model, None);
    assert_eq!(m.permission_mode, PermissionMode::Ask);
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
    set(&f, "cursor", PermissionMode::Auto);
    let sent = f.core.send(to(&[], "hi")).unwrap();
    let m = f.core.get(&sent.created[0]).unwrap();
    assert_eq!(m.model.as_deref(), Some("cursor"));
    assert_eq!(m.permission_mode, PermissionMode::Auto);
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
