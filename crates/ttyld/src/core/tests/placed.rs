//! Workspaces on other hosts (core/placed.rs, docs/HOSTS.md).

use super::*;
use crate::github::{Github, GithubConfig};
use ttyl_api::api::{PlaceWorkspace, LOCAL_HOST};

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {out:?}");
}

/// Canonical path without Windows' `\\?\` verbatim prefix, which `git`
/// rejects in local clone URLs and `git worktree add` targets.
fn real(p: &Path) -> PathBuf {
    let p = p.canonicalize().unwrap();
    #[cfg(windows)]
    if let Some(s) = p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        return PathBuf::from(s);
    }
    p
}

/// A checkout with one commit, and `origin` when given.
fn checkout(dir: &Path, origin: Option<&str>) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    std::fs::write(dir.join("README.md"), "hi\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-qm", "first"]);
    if let Some(url) = origin {
        git(dir, &["remote", "add", "origin", url]);
    }
    real(dir)
}

/// GitHub, signed in, cloning from bare repositories under
/// `<root>/remote/<owner>/<name>.git` into `<root>/checkouts`.
fn github(core: &Core, root: &Path) {
    let gh = Github::new(
        GithubConfig {
            client_id: Some("Iv1.test".into()),
            app_slug: None,
            web: "http://127.0.0.1:9".into(),
            api: "http://127.0.0.1:9".into(),
            clone_base: root.join("remote").display().to_string(),
            clone_root: root.join("repos"),
            checkouts_root: root.join("checkouts"),
        },
        Arc::new(crate::secrets::MemoryStore::default()),
        core.event_sender(),
    );
    gh.sign_in_for_tests("lucas", "user-token");
    core.set_github(gh);
}

fn place(key: &str, repos: &[&str]) -> PlaceWorkspace {
    PlaceWorkspace {
        key: key.into(),
        name: Some("shop".into()),
        repos: repos.iter().map(|r| r.to_string()).collect(),
        worktrees: true,
        context: "Run the checks first.".into(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_peer_finds_a_repository_by_origin_or_clones_it() {
    let f = fixture();
    let tmp = tempfile::tempdir().unwrap();
    let root = real(tmp.path());
    // A checkout this machine has already, in one of its own workspaces.
    let app = checkout(&root.join("code/app"), Some("git@github.com:acme/app.git"));
    f.core
        .put_workspace(
            2,
            PutWorkspace {
                dirs: Some(vec![app.display().to_string()]),
                ..Default::default()
            },
        )
        .unwrap();
    // One it has none of, on "GitHub".
    let lib = checkout(&root.join("work/lib"), None);
    std::fs::create_dir_all(root.join("remote/acme")).unwrap();
    git(
        &root,
        &[
            "clone",
            "-q",
            "--bare",
            lib.to_str().unwrap(),
            "remote/acme/lib.git",
        ],
    );
    github(&f.core, &root);

    // The same repository by another spelling of its remote; the other
    // cloned into ~/ttyl/checkouts/<owner>/<name>.
    let req = place(
        "Mac:3",
        &[
            "https://github.com/Acme/app",
            "https://github.com/acme/lib.git",
        ],
    );
    let placed = f.core.place_workspace(req.clone()).await.unwrap();
    let lib_here = root.join("checkouts").join("acme").join("lib");
    let app_canon = app.canonicalize().unwrap();
    let lib_canon = lib_here.canonicalize().unwrap();
    let ws = &placed.workspace;
    assert_eq!(
        ws.dirs,
        [
            app_canon.display().to_string(),
            lib_canon.display().to_string()
        ]
    );
    assert_eq!(placed.cloned, [lib_here.display().to_string()]);
    assert!(lib_here.join("README.md").exists());
    assert!(ws.worktrees);
    assert_eq!(ws.name.as_deref(), Some("shop"));
    assert_eq!(ws.context, "Run the checks first.");
    assert!(ws.n > 2, "a workspace of its own, not the owner's");

    // Again, with a new context: the same workspace, nothing cloned.
    let again = f
        .core
        .place_workspace(PlaceWorkspace {
            context: "Ship it.".into(),
            ..req
        })
        .await
        .unwrap();
    assert_eq!(again.workspace.n, ws.n);
    assert!(again.cloned.is_empty());
    assert_eq!(again.workspace.context, "Ship it.");
    assert_eq!(again.workspace.dirs, ws.dirs);
    // Another of the hub's workspaces finds the clone it made.
    let other = f
        .core
        .place_workspace(place("Mac:4", &["git@github.com:acme/lib"]))
        .await
        .unwrap();
    assert_ne!(other.workspace.n, ws.n);
    assert!(other.cloned.is_empty());
    assert_eq!(other.workspace.dirs, [lib_canon.display().to_string()]);

    // A mate there gets a worktree of each, as on the hub.
    let m = f
        .core
        .create(CreateMate {
            workspace: Some(ws.n),
            ..Default::default()
        })
        .unwrap();
    let set = f.core.mate_set(&m.id).unwrap();
    let sources: Vec<&str> = set.repos.iter().map(|r| r.source.as_str()).collect();
    assert_eq!(
        sources,
        [app_canon.to_str().unwrap(), lib_canon.to_str().unwrap()]
    );
    assert!(set.repos.iter().all(|r| r.path.starts_with(&set.root)));

    // Not here and not on GitHub; on the hub's disk; no key; credentials stripped from errors.
    let err = f
        .core
        .place_workspace(place("Mac:5", &["git@gitlab.com:acme/x.git"]))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("only GitHub"), "{err}");
    let err = f
        .core
        .place_workspace(place(
            "Mac:5",
            &["https://x-access-token:ghs_secret@gitlab.com/acme/x.git"],
        ))
        .await
        .unwrap_err();
    assert!(
        !err.to_string().contains("ghs_secret") && !err.to_string().contains("x-access-token"),
        "credentials leaked in error: {err}"
    );
    // A worktree under checkouts/ has a `.git` file, not a dir: ignored by known_checkouts.
    let gl = checkout(&root.join("outside/gl"), Some("git@gitlab.com:acme/wt.git"));
    let wt = root.join("checkouts/acme/wt");
    std::fs::create_dir_all(wt.parent().unwrap()).unwrap();
    git(
        &gl,
        &["worktree", "add", "-q", "-b", "wt", wt.to_str().unwrap()],
    );
    let err = f
        .core
        .place_workspace(place("Mac:6", &["git@gitlab.com:acme/wt.git"]))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("only GitHub"), "{err}");
    let err = f
        .core
        .place_workspace(place("Mac:5", &["/srv/git/app.git"]))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("hub's disk"), "{err}");
    assert!(f.core.place_workspace(place(" ", &[])).await.is_err());
}

#[test]
fn only_a_workspace_of_remotes_can_leave_its_host() {
    let f = fixture();
    let tmp = tempfile::tempdir().unwrap();
    let root = real(tmp.path());
    let put = |n: u32, dirs: Vec<&Path>| {
        f.core
            .put_workspace(
                n,
                PutWorkspace {
                    dirs: Some(dirs.iter().map(|d| d.display().to_string()).collect()),
                    worktrees: Some(true),
                    ..Default::default()
                },
            )
            .unwrap()
    };
    // With no peers, every workspace runs here only.
    assert_eq!(f.core.workspace(1).unwrap().hosts, [LOCAL_HOST]);

    // No folders at all: nothing to find, so it goes anywhere.
    let p = f.core.placement("Mac", 1).unwrap();
    assert_eq!(p.key, "Mac:1");
    assert!(p.repos.is_empty());

    // Checkouts with remotes: their origins, one each.
    let app = checkout(&root.join("app"), Some("https://github.com/acme/app.git"));
    let lib = checkout(&root.join("lib"), Some("git@github.com:acme/lib.git"));
    put(2, vec![&app, &lib]);
    let p = f.core.placement("Mac", 2).unwrap();
    assert_eq!(
        p.repos,
        [
            "https://github.com/acme/app.git",
            "git@github.com:acme/lib.git"
        ]
    );
    assert!(p.worktrees);
    assert!(crate::core::placed::portable(&workspaces::load(&f.core.lock().db, 2)).is_ok());

    // A plain folder, or a checkout with no remote, keeps it here.
    let notes = root.join("notes");
    std::fs::create_dir_all(&notes).unwrap();
    put(3, vec![&app, &notes]);
    let err = f.core.placement("Mac", 3).unwrap_err();
    assert!(matches!(err, CoreError::Conflict(_)), "{err}");
    assert!(err.to_string().contains("notes"), "{err}");
    let solo = checkout(&root.join("solo"), None);
    put(4, vec![&solo]);
    let err = f.core.placement("Mac", 4).unwrap_err();
    assert!(err.to_string().contains("solo"), "{err}");
    let local = checkout(&root.join("local"), Some("/srv/git/local.git"));
    put(5, vec![&local]);
    assert!(f.core.placement("Mac", 5).is_err());
    // A git worktree has a `.git` file, not a directory; `git_dirs` skips it,
    // so `portable` must reject it rather than silently dropping it.
    let wt = root.join("app-wt");
    git(
        &app,
        &["worktree", "add", "-q", "-b", "wt", wt.to_str().unwrap()],
    );
    put(6, vec![&wt]);
    let err = f.core.placement("Mac", 6).unwrap_err();
    assert!(matches!(err, CoreError::Conflict(_)), "{err}");
    assert!(err.to_string().contains("app-wt"), "{err}");

    // Embedded credentials in origin URLs are stripped before leaving the host.
    let authed = checkout(
        &root.join("authed"),
        Some("https://x-access-token:ghs_secret@github.com/acme/authed.git"),
    );
    put(7, vec![&authed]);
    let p = f.core.placement("Mac", 7).unwrap();
    assert_eq!(p.repos, ["https://github.com/acme/authed.git"]);

    // A folder source with more than MAX_DIRS repos can't be placed on a peer.
    let many = root.join("many");
    for i in 0..=workspaces::MAX_DIRS {
        checkout(
            &many.join(format!("r{i}")),
            Some(&format!("https://github.com/acme/r{i}.git")),
        );
    }
    f.core
        .put_workspace(
            8,
            PutWorkspace {
                sources: Some(vec![ttyl_api::api::WorkspaceSource {
                    kind: ttyl_api::api::SourceKind::Folder,
                    path: many.display().to_string(),
                    excluded: vec![],
                }]),
                ..Default::default()
            },
        )
        .unwrap();
    let err = f.core.placement("Mac", 8).unwrap_err();
    assert!(matches!(err, CoreError::Conflict(_)), "{err}");
    assert!(err.to_string().contains("at most"), "{err}");
}
