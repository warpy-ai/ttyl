use super::*;
#[cfg(unix)]
use crate::engine::{Engine, LaunchSpec};

const PAGE: &str =
    "<!doctype html>\n<html><head><title>Corner Cafe</title></head>\n<body>\n<h1>Coffee</h1>\n</body></html>";

fn at(x: f64, y: f64) -> Place {
    Place { x, y, ..DESKTOP }
}

#[test]
fn an_answer_is_the_file_without_the_words_around_it() {
    let raw = format!("Here it is:\n```html\n{PAGE}\n```\nEnjoy!");
    assert_eq!(read_answer(None, &raw).unwrap(), PAGE);
    assert_eq!(
        read_answer(None, "```html\n<h1>Hi</h1>\n```").unwrap(),
        "<h1>Hi</h1>"
    );
    assert!(read_answer(None, "I can't do that.").is_err());
}

#[test]
fn a_page_cut_short_is_refused() {
    let err = read_answer(None, "<!doctype html><body><script>let a = 1").unwrap_err();
    assert!(err.contains("cut short"), "{err}");
}

#[test]
fn a_change_is_applied_to_the_page_it_was_made_for() {
    let raw = "Sure.\n<<<<<<< SEARCH\n<h1>Coffee</h1>\n=======\n<h1>Tea</h1>\n<p>Hot</p>\n>>>>>>> REPLACE\n";
    let page = read_answer(Some(PAGE), raw).unwrap();
    assert_eq!(
        page,
        PAGE.replace("<h1>Coffee</h1>", "<h1>Tea</h1>\n<p>Hot</p>")
    );
    // A whole file is taken as it is.
    assert_eq!(
        read_answer(Some(PAGE), "<!doctype html><p>new</html>").unwrap(),
        "<!doctype html><p>new</html>"
    );
}

#[test]
fn a_change_that_does_not_fit_says_why() {
    let change = |old: &str| format!("<<<<<<< SEARCH\n{old}\n=======\nx\n>>>>>>> REPLACE");
    let why = |raw: &str| read_answer(Some(PAGE), raw).unwrap_err();
    assert!(why(&change("<h2>")).contains("isn't in the file"));
    assert!(why(&change("html")).contains("more than once"));
    assert!(why(&change("")).contains("no old text"));
    assert!(why("<<<<<<< SEARCH\n<h1>").contains("isn't closed"));
}

#[test]
fn what_is_written_so_far_shows_as_a_page() {
    assert_eq!(so_far(None, "Let me think"), None);
    assert_eq!(
        so_far(None, "ok <!doctype html><h1>Co").as_deref(),
        Some("<!doctype html><h1>Co")
    );
    // A change shows once its block is whole.
    let open = "<<<<<<< SEARCH\n<h1>Coffee</h1>\n=======\n<h1>Tea";
    assert_eq!(so_far(Some(PAGE), open), None);
    assert_eq!(
        so_far(Some(PAGE), &format!("{open}</h1>\n>>>>>>> REPLACE")),
        Some(PAGE.replace("Coffee</h1>", "Tea</h1>"))
    );
}

#[test]
fn a_piece_goes_after_what_is_the_same() {
    assert_eq!(same_start("<h1>é", "<h1>éa"), 6);
    assert_eq!(same_start("<h1>é", "<h1>è"), 4);
    assert_eq!(same_start("", "a"), 0);
}

#[test]
fn a_page_names_the_prototype() {
    assert_eq!(title_in(PAGE).as_deref(), Some("Corner Cafe"));
    assert_eq!(
        title_in("<title lang=en>Salt &amp; Rye</title>").as_deref(),
        Some("Salt & Rye")
    );
    assert_eq!(title_in("<title></title>"), None);
    assert_eq!(
        title_of_prompt("a landing page for a small coffee shop in Lisbon with a menu"),
        "a landing page for a small coffee shop in Lisbon…"
    );
}

#[test]
fn prototypes_never_cover_each_other() {
    let taken = [at(0.0, 0.0), at(1360.0, 0.0)];
    assert_eq!(free_spot(&taken, at(100.0, 100.0)).x, 2720.0);
    assert_eq!(free_spot(&taken, at(0.0, 900.0)), at(0.0, 900.0));
    assert_eq!(below(&taken, DESKTOP), at(0.0, 960.0));
    assert_eq!(below(&[], DESKTOP), at(0.0, 0.0));
}

#[test]
fn going_back_leaves_out_what_was_asked_after() {
    let run = |n: u32, base: Option<u32>, prompt: &str| PrototypeRun {
        id: n.to_string(),
        model: "opus".into(),
        prompt: prompt.into(),
        base,
        state: PrototypeState::Done,
        error: None,
        version: Some(n),
        created_at: 0,
        ended_at: None,
    };
    let runs = [
        run(1, None, "a cafe"),
        run(2, Some(1), "darker"),
        run(3, Some(1), "bigger type"),
    ];
    assert_eq!(lineage(&runs, Some(3)), ["a cafe", "bigger type"]);
    assert_eq!(lineage(&runs, Some(2)), ["a cafe", "darker"]);
    assert!(lineage(&runs, None).is_empty());
}

/// Runs `script` with `sh -c` for each model asked.
#[cfg(unix)]
struct Fake(String);

#[cfg(unix)]
impl Engine for Fake {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
    fn quick_command(&self) -> Option<std::process::Command> {
        let mut c = std::process::Command::new("/bin/sh");
        c.args(["-c", &self.0]);
        Some(c)
    }
}

#[cfg(unix)]
mod runs {
    use super::*;
    use ttyl_api::api::CreateMate;

    struct Board {
        core: Arc<Core>,
        dir: tempfile::TempDir,
    }

    /// The models' answers: `answers/<n>` for the nth question asked, each
    /// question kept as `asked/<n>`.
    fn board(answers: &[&str]) -> Board {
        let dir = tempfile::tempdir().unwrap();
        let quick = dir.path().join("data/quick");
        std::fs::create_dir_all(quick.join("answers")).unwrap();
        std::fs::create_dir_all(quick.join("asked")).unwrap();
        for (i, a) in answers.iter().enumerate() {
            let half = (0..=a.len() / 2)
                .rev()
                .find(|i| a.is_char_boundary(*i))
                .unwrap();
            let lines = [
                serde_json::json!({ "append": a[..half] }),
                serde_json::json!({ "append": a[half..] }),
                serde_json::json!({ "text": a }),
            ];
            let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
            std::fs::write(quick.join(format!("answers/{}", i + 1)), text).unwrap();
        }
        let script = "n=1; while ! mkdir taken-$n 2>/dev/null; do n=$((n+1)); done; \
                      cat > asked/$n; echo \"$TTYL_ASK_STREAM\" > stream; \
                      [ -f answers/$n ] || exec sleep 60; cat answers/$n";
        let core = Core::new(
            Config {
                data_dir: dir.path().join("data"),
                profiles_dir: dir.path().join("profiles"),
                memory_dir: dir.path().join("memory"),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            Arc::new(Fake(script.into())),
            crate::db::open_memory().unwrap(),
        )
        .unwrap();
        Board { core, dir }
    }

    impl Board {
        fn draw(&self, prompt: &str, models: &[&str]) -> Vec<PrototypeView> {
            self.core
                .new_prototypes(&NewPrototypes {
                    workspace: 1,
                    prompt: prompt.into(),
                    models: models.iter().map(|m| (*m).to_owned()).collect(),
                    place: None,
                })
                .unwrap()
        }

        fn change(&self, id: &str, prompt: &str, version: Option<u32>) -> Result<PrototypeView> {
            self.core.change_prototype(
                id,
                &ChangePrototype {
                    prompt: prompt.into(),
                    model: "codex/gpt-5.5".into(),
                    version,
                },
            )
        }

        /// Once its run is over.
        async fn done(&self, id: &str) -> PrototypeView {
            for _ in 0..400 {
                if !self.core.drawings().contains_key(id) {
                    return self.core.prototype(id).unwrap();
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            panic!("still going: {:?}", self.core.prototype(id));
        }

        fn page(&self, p: &PrototypeView, n: u32) -> String {
            let a = p.artifact.as_ref().unwrap();
            std::fs::read_to_string(self.core.artifact_file(&a.id, n).unwrap().1).unwrap()
        }

        fn asked(&self, n: u32) -> serde_json::Value {
            let path = self.dir.path().join(format!("data/quick/asked/{n}"));
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
        }
    }

    fn state(p: &PrototypeView) -> PrototypeState {
        p.runs.last().unwrap().state
    }

    #[tokio::test]
    async fn each_model_draws_its_own_side_by_side_and_shows_it_as_it_goes() {
        let b = board(&[PAGE, PAGE]);
        let (_, mut events) = b.core.subscribe();
        let made = b.draw("a cafe", &["opus", "cursor", "opus"]);
        assert_eq!(made.len(), 2, "a model picked twice draws once");
        assert_eq!((made[0].place.x, made[1].place.x), (0.0, 1360.0));
        assert_eq!(made[0].title, "a cafe");

        for p in &made {
            let p = b.done(&p.id).await;
            assert_eq!(state(&p), PrototypeState::Done, "{p:?}");
            assert_eq!(p.title, "Corner Cafe");
            assert_eq!(p.runs[0].version, Some(1));
            assert_eq!(b.page(&p, 1), PAGE);
        }
        let models: Vec<_> = made.iter().map(|p| p.runs[0].model.as_str()).collect();
        assert_eq!(models, ["opus", "cursor"]);

        let mut drawn = String::new();
        while let Ok(ev) = events.try_recv() {
            if let StreamEvent::PrototypeDraft { id, at, append, .. } = ev {
                if id == made[0].id {
                    drawn.truncate(at);
                    drawn.push_str(&append);
                }
            }
        }
        assert_eq!(drawn, PAGE);
        let stream = std::fs::read_to_string(b.dir.path().join("data/quick/stream")).unwrap();
        assert_eq!(stream.trim(), "1");
    }

    #[tokio::test]
    async fn another_model_changes_it_into_a_new_version_and_an_old_one_can_be_taken_up() {
        let tea = "<<<<<<< SEARCH\n<h1>Coffee</h1>\n=======\n<h1>Tea</h1>\n>>>>>>> REPLACE";
        let cake = tea.replace("Tea", "Cake");
        let b = board(&[PAGE, tea, &cake]);
        let id = b.draw("a cafe", &["opus"])[0].id.clone();
        b.done(&id).await;

        b.change(&id, "sell tea", None).unwrap();
        let p = b.done(&id).await;
        assert_eq!((p.runs[1].base, p.runs[1].version), (Some(1), Some(2)));
        assert_eq!(b.page(&p, 2), PAGE.replace("Coffee", "Tea"));
        let q = b.asked(2);
        assert_eq!(q["model"], "codex/gpt-5.5");
        let prompt = q["prompt"].as_str().unwrap();
        assert!(
            prompt.contains("- a cafe\n") && prompt.contains(PAGE) && prompt.contains("sell tea")
        );

        // From the first version: the tea is neither on the page nor told of.
        b.change(&id, "sell cake", Some(1)).unwrap();
        let p = b.done(&id).await;
        assert_eq!(b.page(&p, 3), PAGE.replace("Coffee", "Cake"));
        assert!(!b.asked(3)["prompt"].as_str().unwrap().contains("sell tea"));

        let p = b.core.restore_prototype(&id, 2).unwrap();
        assert_eq!(p.artifact.as_ref().unwrap().latest, 4);
        assert_eq!(b.page(&p, 4), PAGE.replace("Coffee", "Tea"));
        let last = p.runs.last().unwrap();
        assert_eq!(
            (last.model.as_str(), last.version),
            ("codex/gpt-5.5", Some(4))
        );
    }

    #[tokio::test]
    async fn changes_that_do_not_fit_are_asked_for_again_as_a_whole_file() {
        let b = board(&[
            PAGE,
            "<<<<<<< SEARCH\n<h9>\n=======\nx\n>>>>>>> REPLACE",
            "<!doctype html><p>whole</p></html>",
        ]);
        let id = b.draw("a cafe", &["opus"])[0].id.clone();
        b.done(&id).await;
        b.change(&id, "sell tea", None).unwrap();
        let p = b.done(&id).await;
        assert_eq!(state(&p), PrototypeState::Done, "{p:?}");
        assert_eq!(b.page(&p, 2), "<!doctype html><p>whole</p></html>");
        assert!(b.asked(3)["prompt"]
            .as_str()
            .unwrap()
            .contains("isn't in the file"));
    }

    #[tokio::test]
    async fn a_run_can_be_stopped_and_one_goes_at_a_time() {
        let b = board(&[]);
        let id = b.draw("a cafe", &["opus"])[0].id.clone();
        let err = b.change(&id, "darker", None).unwrap_err();
        assert!(matches!(err, CoreError::Conflict(_)), "{err}");

        let p = b.core.stop_prototype(&id).unwrap();
        assert_eq!(state(&p), PrototypeState::Stopped);
        assert!(p.artifact.is_none());
        // Drawn again where nothing came out.
        b.change(&id, "a cafe at night", None).unwrap();
        b.core.delete_prototype(&id).unwrap();
        assert!(b.core.prototypes(1).unwrap().is_empty());
        assert!(b.core.drawings().is_empty());
    }

    #[tokio::test]
    async fn an_answer_with_no_page_fails_and_says_so() {
        let b = board(&["I'd rather not.", "Still no."]);
        let id = b.draw("a cafe", &["opus"])[0].id.clone();
        let p = b.done(&id).await;
        assert_eq!(state(&p), PrototypeState::Failed);
        let why = p.runs[0].error.as_deref().unwrap();
        assert!(why.contains("no HTML file"), "{why}");
    }

    #[tokio::test]
    async fn a_page_drawn_here_is_no_mates_and_goes_with_its_prototype() {
        let b = board(&[PAGE]);
        let (_, mut events) = b.core.subscribe();
        let id = b.draw("a cafe", &["opus"])[0].id.clone();
        let p = b.done(&id).await;
        let copy = b.core.copy_prototype(&id, None).unwrap();
        assert_eq!(b.page(&copy, 1), PAGE);
        assert_eq!(copy.runs[0].model, "opus");
        assert!(copy.place.x > p.place.x);

        assert!(b.core.artifacts(None, None).unwrap().is_empty());
        while let Ok(ev) = events.try_recv() {
            assert!(!matches!(ev, StreamEvent::Artifact { .. }), "{ev:?}");
        }
        let artifact = p.artifact.unwrap().id;
        b.core.delete_prototype(&id).unwrap();
        assert!(b.core.artifact(&artifact).is_err());
        assert!(!b.dir.path().join("data/artifacts").join(&artifact).exists());
        assert_eq!(b.core.prototypes(1).unwrap().len(), 1, "the copy stays");
    }

    #[tokio::test]
    async fn a_mates_page_stays_the_mates_and_its_file_follows() {
        let tea = "<<<<<<< SEARCH\n<h1>Coffee</h1>\n=======\n<h1>Tea</h1>\n>>>>>>> REPLACE";
        let b = board(&[tea]);
        let mate = b.core.create(CreateMate::default()).unwrap().id;
        let file = b.dir.path().join("cafe.html");
        std::fs::write(&file, PAGE).unwrap();
        let (a, _) = b
            .core
            .publish_artifact(&mate, &file, PAGE.as_bytes(), Some("Cafe"))
            .unwrap();
        let pin = PinPrototype {
            workspace: 1,
            artifact: a.clone(),
        };
        let p = b.core.pin_prototype(&pin).unwrap();
        assert_eq!(b.core.pin_prototype(&pin).unwrap().id, p.id, "once");
        let session = b.core.artifact_session(&a).unwrap();

        b.change(&p.id, "sell tea", None).unwrap();
        let p = b.done(&p.id).await;
        let art = p.artifact.as_ref().unwrap();
        assert_eq!((art.id.as_str(), art.latest), (a.as_str(), 2));
        assert_eq!(art.mate_id, mate);
        assert_eq!(p.title, "Cafe");
        assert_eq!(b.core.artifact_session(&a).unwrap(), session);
        let tea = PAGE.replace("Coffee", "Tea");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), tea);

        // Off the board it is still the mate's; deleted there, it leaves the board.
        b.core.delete_prototype(&p.id).unwrap();
        assert_eq!(b.core.artifact(&a).unwrap().latest, 2);
        b.core.pin_prototype(&pin).unwrap();
        b.core.delete_artifact(&a).unwrap();
        assert!(b.core.prototypes(1).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_run_cut_off_by_a_restart_reads_as_failed() {
        let b = board(&[]);
        let id = b.draw("a cafe", &["opus"])[0].id.clone();
        interrupt_at_start(&b.core.lock().db, now_ms()).unwrap();
        let p = b.core.prototype(&id).unwrap();
        assert_eq!(state(&p), PrototypeState::Failed);
        assert!(p.runs[0].error.as_deref().unwrap().contains("restarted"));
        b.core.stop_prototype(&id).unwrap();
    }

    #[tokio::test]
    async fn a_project_out_of_budget_draws_nothing() {
        let b = board(&[]);
        b.core.lock().budget_ws_paused.insert(1, (0, None));
        let err = b
            .core
            .new_prototypes(&NewPrototypes {
                workspace: 1,
                prompt: "a cafe".into(),
                models: vec!["opus".into()],
                place: None,
            })
            .unwrap_err();
        assert!(err.to_string().contains("budget"), "{err}");
        assert!(b.core.prototypes(1).unwrap().is_empty());
    }
}
