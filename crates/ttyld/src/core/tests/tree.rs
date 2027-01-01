use super::*;
use crate::core::tree::{MAX_ENTRIES, MAX_FILE_BYTES, MAX_IMAGE_BYTES};
use axum::http::StatusCode;
use std::fs;
use ttyl_api::api::{FileRead, TreeView};

fn tree_workspace(f: &Fixture, n: u32, dir: &Path, worktrees: bool) {
    f.core
        .put_workspace(
            n,
            PutWorkspace {
                dirs: Some(vec![dir.display().to_string()]),
                worktrees: Some(worktrees),
                ..Default::default()
            },
        )
        .unwrap();
}

async fn assert_forbidden(f: &Fixture, uri: &str) {
    let (status, _, body) = api(&f.core, "GET", uri).await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "{uri}: {}",
        String::from_utf8_lossy(&body)
    );
}

#[tokio::test]
async fn tree_lists_roots_and_subdirectories_for_both_scopes() {
    let f = fixture();
    let project = f._dir.path().join("project");
    fs::create_dir_all(project.join("docs")).unwrap();
    fs::create_dir_all(project.join(".git")).unwrap();
    fs::write(project.join(".git/config"), "metadata").unwrap();
    fs::write(project.join(".gitignore"), "target").unwrap();
    fs::write(project.join("docs/Notes #1.md"), "hello").unwrap();
    tree_workspace(&f, 1, &project, false);
    let mate = new(&f.core);

    for tree in [
        format!("/v1/mates/{}/tree", mate.id),
        "/v1/workspaces/1/tree".to_string(),
    ] {
        for suffix in ["", "?path="] {
            let roots: TreeView = api_json(&f.core, &format!("{tree}{suffix}")).await;
            assert_eq!(roots.roots, ["project"]);
            assert!(roots.path.is_empty());
            assert!(roots.entries.is_empty());
            assert_eq!(roots.more, 0);
        }

        let listing: TreeView = api_json(&f.core, &format!("{tree}?path=project")).await;
        assert!(listing.roots.is_empty());
        assert_eq!(
            listing
                .entries
                .iter()
                .map(|e| e.name.as_str())
                .collect::<Vec<_>>(),
            [".gitignore", "docs"]
        );
        assert!(listing.entries[1].dir);
        let docs: TreeView = api_json(&f.core, &format!("{tree}?path=project/docs")).await;
        assert_eq!(docs.path, "project/docs");
        assert_eq!(docs.entries[0].name, "Notes #1.md");
        assert_eq!(docs.entries[0].size, 5);
        let read: FileRead = api_json(
            &f.core,
            &format!("{tree}/read?path=project/docs/Notes%20%231.md"),
        )
        .await;
        assert_eq!(read.path, "project/docs/Notes #1.md");
        assert_eq!(read.text.as_deref(), Some("hello"));
        assert_eq!(read.mime.as_deref(), Some("text/markdown; charset=utf-8"));
        assert!(!read.binary);
        assert!(!read.cut);

        assert_forbidden(&f, &format!("{tree}?path=project/.git")).await;
        assert_forbidden(&f, &format!("{tree}/read?path=project/.git/config")).await;
        assert_forbidden(&f, &format!("{tree}?path=project/%2e%2e")).await;
        assert_forbidden(
            &f,
            &format!("{tree}/read?path=project/docs/%2e%2e/.gitignore"),
        )
        .await;
        assert_forbidden(&f, &format!("{tree}?path=project/%2Fdocs")).await;
        assert_forbidden(&f, &format!("{tree}/read?path=project/%2Fetc/passwd")).await;
        let (status, _, _) =
            api(&f.core, "GET", &format!("{tree}/read?path=project/missing")).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
}

#[tokio::test]
async fn workspace_tree_cannot_read_other_workspaces() {
    let f = fixture();
    let one = f._dir.path().join("one");
    let two = f._dir.path().join("two");
    fs::create_dir(&one).unwrap();
    fs::create_dir(&two).unwrap();
    fs::write(two.join("only-two.txt"), "workspace two").unwrap();
    tree_workspace(&f, 1, &one, false);
    tree_workspace(&f, 2, &two, false);

    assert_forbidden(&f, "/v1/workspaces/1/tree/read?path=two/only-two.txt").await;
    let read: FileRead =
        api_json(&f.core, "/v1/workspaces/2/tree/read?path=two/only-two.txt").await;
    assert_eq!(read.text.as_deref(), Some("workspace two"));
}

#[tokio::test]
async fn mate_tree_uses_the_mates_diff_root_and_own_worktree() {
    let f = fixture();
    let project = f._dir.path().join("repo");
    fs::create_dir(&project).unwrap();
    for args in [
        &["init", "-q", "-b", "main"][..],
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "init",
        ],
    ] {
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&project)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    tree_workspace(&f, 1, &project, true);
    let (mate, other) = (new(&f.core), new(&f.core));
    let (mate_dir, layout) = f.core.layout_of(&mate.id).unwrap();
    // Worktrees are made at launch. Ensure both launches have done that
    // before putting distinct contents into the same relative path.
    for id in [&mate.id, &other.id] {
        let rec = f.core.lock().live[id].rec.clone();
        let launch = f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
        factory::ensure_worktrees(&launch);
    }
    let other_dir = f.core.layout_of(&other.id).unwrap().1.cwd;
    fs::write(project.join("test.txt"), "original").unwrap();
    fs::write(other_dir.join("test.txt"), "other mate").unwrap();
    fs::write(layout.cwd.join("test.txt"), "this mate").unwrap();
    let diff_root = super::super::turn_changes::root_name(&mate_dir, &layout.cwd);

    let tree = format!("/v1/mates/{}/tree", mate.id);
    let roots: TreeView = api_json(&f.core, &tree).await;
    assert_eq!(roots.roots, [diff_root.as_str()]);
    let read: FileRead = api_json(&f.core, &format!("{tree}/read?path={diff_root}/test.txt")).await;
    assert_eq!(read.text.as_deref(), Some("this mate"));
    let owner: FileRead = api_json(&f.core, "/v1/workspaces/1/tree/read?path=repo/test.txt").await;
    assert_eq!(owner.text.as_deref(), Some("original"));
    assert_forbidden(&f, &format!("{tree}/read?path={diff_root}/.git")).await;
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(other_dir, layout.cwd.join("other-worktree")).unwrap();
        assert_forbidden(
            &f,
            &format!("{tree}/read?path={diff_root}/other-worktree/test.txt"),
        )
        .await;
    }
    assert_forbidden(&f, &format!("{tree}/read?path={diff_root}/../test.txt")).await;
    assert_forbidden(&f, &format!("{tree}/read?path={}/test.txt", other.id)).await;
}

#[cfg(unix)]
#[tokio::test]
async fn tree_follows_only_links_within_the_selected_root() {
    use std::os::unix::fs::symlink;

    let f = fixture();
    let project = f._dir.path().join("project");
    let sibling = f._dir.path().join("project-other");
    fs::create_dir_all(project.join("docs")).unwrap();
    fs::create_dir_all(project.join(".git")).unwrap();
    fs::create_dir(&sibling).unwrap();
    fs::write(project.join("docs/hello.txt"), "hello").unwrap();
    fs::write(project.join(".git/config"), "metadata").unwrap();
    fs::write(sibling.join("private.txt"), "another root").unwrap();
    symlink("docs", project.join("local-dir")).unwrap();
    symlink("../docs/hello.txt", project.join("docs/local-file")).unwrap();
    symlink(
        project.join("docs/hello.txt"),
        project.join("absolute-local"),
    )
    .unwrap();
    symlink("project-other", f._dir.path().join("outside-alias")).unwrap();
    symlink("../outside-alias", project.join("outside-dir")).unwrap();
    symlink(sibling.join("private.txt"), project.join("outside-file")).unwrap();
    symlink(sibling.join("missing"), project.join("outside-missing")).unwrap();
    symlink(".git/config", project.join("git-alias")).unwrap();
    // An explicitly configured sibling is still outside the selected root.
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                dirs: Some(vec![
                    project.display().to_string(),
                    sibling.display().to_string(),
                ]),
                ..Default::default()
            },
        )
        .unwrap();

    let tree = "/v1/workspaces/1/tree";
    let view: TreeView = api_json(&f.core, &format!("{tree}?path=project")).await;
    for name in [
        "outside-dir",
        "outside-file",
        "outside-missing",
        "git-alias",
    ] {
        let entry = view.entries.iter().find(|e| e.name == name).unwrap();
        assert!(entry.link);
        assert!(!entry.dir);
        assert_eq!(entry.size, 0);
        assert_forbidden(&f, &format!("{tree}/read?path=project/{name}")).await;
    }
    for path in ["project/outside-dir", "project/outside-dir/no-such-child"] {
        assert_forbidden(&f, &format!("{tree}?path={path}")).await;
    }
    assert!(view
        .entries
        .iter()
        .any(|e| e.name == "local-dir" && e.dir && e.link));
    for path in [
        "project/local-dir/hello.txt",
        "project/absolute-local",
        "project/docs/local-file",
    ] {
        let read: FileRead = api_json(&f.core, &format!("{tree}/read?path={path}")).await;
        assert_eq!(read.text.as_deref(), Some("hello"));
    }
}

#[tokio::test]
async fn tree_caps_directories_and_text_and_marks_binary() {
    let f = fixture();
    let project = f._dir.path().join("project");
    let crowded = project.join("crowded");
    fs::create_dir_all(&crowded).unwrap();
    for i in (0..MAX_ENTRIES + 3).rev() {
        fs::write(crowded.join(format!("{i:04}")), "").unwrap();
    }
    let mut large = "a".repeat(MAX_FILE_BYTES - 1);
    large.push('é');
    fs::write(project.join("large.txt"), &large).unwrap();
    fs::write(project.join("binary.dat"), [0xff, 0x80]).unwrap();
    fs::write(project.join("logo.png"), [0x89, b'P', b'N', b'G']).unwrap();
    fs::write(project.join("sheet.png"), vec![0x89; MAX_FILE_BYTES + 1]).unwrap();
    fs::write(project.join("large.png"), vec![0x89; MAX_IMAGE_BYTES + 1]).unwrap();
    fs::write(project.join("logo.svg"), "<svg/>").unwrap();
    tree_workspace(&f, 1, &project, false);

    let tree = "/v1/workspaces/1/tree";
    let listing: TreeView = api_json(&f.core, &format!("{tree}?path=project/crowded")).await;
    assert_eq!(listing.entries.len(), MAX_ENTRIES);
    assert_eq!(listing.more, 3);
    assert_eq!(listing.entries[0].name, "0000");
    assert_eq!(
        listing.entries.last().unwrap().name,
        format!("{:04}", MAX_ENTRIES - 1)
    );

    let read: FileRead = api_json(&f.core, &format!("{tree}/read?path=project/large.txt")).await;
    assert_eq!(read.size, large.len() as u64);
    assert!(read.cut);
    assert!(!read.binary);
    assert_eq!(read.text.as_deref(), Some(&large[..MAX_FILE_BYTES - 1]));

    let read: FileRead = api_json(&f.core, &format!("{tree}/read?path=project/binary.dat")).await;
    assert_eq!(read.size, 2);
    assert!(read.binary);
    assert!(!read.cut);
    assert!(read.text.is_none());
    assert!(read.data.is_none());
    assert_eq!(
        read.abs.as_deref(),
        project.join("binary.dat").canonicalize().unwrap().to_str()
    );

    let image: FileRead = api_json(&f.core, &format!("{tree}/read?path=project/logo.png")).await;
    assert_eq!(image.data.as_deref(), Some("iVBORw=="));
    assert!(image.binary);
    assert!(!image.cut);
    // A sprite sheet is past what text is cut at, and still whole.
    let sheet: FileRead = api_json(&f.core, &format!("{tree}/read?path=project/sheet.png")).await;
    assert!(!sheet.cut);
    assert!(sheet.data.is_some());
    let large: FileRead = api_json(&f.core, &format!("{tree}/read?path=project/large.png")).await;
    assert!(large.cut);
    assert!(large.data.is_none());
    let svg: FileRead = api_json(&f.core, &format!("{tree}/read?path=project/logo.svg")).await;
    assert_eq!(svg.text.as_deref(), Some("<svg/>"));
    assert!(svg.data.is_none());
}
