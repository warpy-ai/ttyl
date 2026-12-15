use super::*;

#[test]
fn the_endpoint_comes_from_the_port_file() {
    assert_eq!(
        endpoint("51234\n/devtools/browser/abc-123\n").as_deref(),
        Some("ws://127.0.0.1:51234/devtools/browser/abc-123")
    );
    assert_eq!(endpoint("51234\n"), None);
    assert_eq!(endpoint("not a port\n/devtools/browser/x"), None);
}

#[test]
fn only_web_file_blank_and_data_pages_open() {
    for ok in [
        "http://localhost:1420",
        "https://example.com/a?b",
        "file:///tmp/x.html",
        "about:blank",
        "data:text/html,hi",
    ] {
        assert_eq!(check_url(ok), Ok(()), "{ok}");
    }
    for bad in [
        "chrome://settings",
        "javascript:alert(1)",
        "localhost:3000",
        "example.com",
    ] {
        assert!(check_url(bad).is_err(), "{bad}");
    }
}

#[test]
fn keys_are_named_keys_or_one_character() {
    let enter = key_events("Enter").unwrap();
    assert_eq!(enter[0]["type"], "keyDown");
    assert_eq!(enter[0]["text"], "\r");
    assert_eq!(enter[1]["type"], "keyUp");
    let tab = key_events("Tab").unwrap();
    assert_eq!(tab[0]["type"], "rawKeyDown");
    assert!(tab[0].get("text").is_none());
    assert_eq!(key_events("a").unwrap()[0]["text"], "a");
    assert!(key_events("Ctrl+A").is_err());
}

#[test]
fn console_lines_read_like_the_console() {
    let e = |method: &str, params: Value| Event {
        session: Some("S".into()),
        method: method.into(),
        params,
    };
    assert_eq!(
        console_line(&e(
            "Runtime.consoleAPICalled",
            json!({"type": "warn", "args": [{"type": "string", "value": "slow"}, {"type": "number", "value": 3}]})
        ))
        .as_deref(),
        Some("warn: slow 3")
    );
    assert_eq!(
        console_line(&e(
            "Runtime.exceptionThrown",
            json!({"exceptionDetails": {"text": "Uncaught", "exception": {"description": "TypeError: x is undefined"}}})
        ))
        .as_deref(),
        Some("uncaught: TypeError: x is undefined")
    );
    assert_eq!(
        console_line(&e(
            "Log.entryAdded",
            json!({"entry": {"level": "error", "text": "Failed to load resource", "url": "http://x/a.js"}})
        ))
        .as_deref(),
        Some("error: Failed to load resource http://x/a.js")
    );
    assert_eq!(
        console_line(&e(
            "Log.entryAdded",
            json!({"entry": {"level": "verbose", "text": "noise"}})
        )),
        None
    );
}

/// Drives a real browser when this machine has one; CI skips it (Linux
/// runners can't start Chromium's sandbox).
#[tokio::test(flavor = "multi_thread")]
async fn two_mates_share_a_browser_each_in_its_own_tab() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let a = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    let b = Caller {
        id: "m2".into(),
        label: "#2 qa".into(),
    };
    let page = "data:text/html,<title>Form</title><label>Name <input id=n></label>\
                <select id=s aria-label=Size><option>S</option><option>L</option></select>\
                <button onclick=\"document.title='sent '+n.value+' '+s.value;console.warn('clicked')\">Send</button>";

    assert!(browsers
        .call(1, &a, BrowserCall::Tabs)
        .await
        .unwrap()
        .text
        .starts_with("No tabs"));
    let opened = browsers
        .call(1, &a, BrowserCall::Open { url: page.into() })
        .await
        .unwrap();
    assert!(
        opened.text.starts_with("opened t1: \"Form\""),
        "{}",
        opened.text
    );
    browsers
        .call(
            1,
            &b,
            BrowserCall::Open {
                url: "about:blank".into(),
            },
        )
        .await
        .unwrap();

    // Each sees both tabs and whose they are.
    let tabs = browsers.call(1, &b, BrowserCall::Tabs).await.unwrap().text;
    assert!(
        tabs.contains("- t1 (#1 ui)") && tabs.contains("- t2 (yours)"),
        "{tabs}"
    );
    // Only the owner drives a tab.
    let refused = browsers
        .call(
            1,
            &b,
            BrowserCall::Snapshot {
                tab: Some("t1".into()),
            },
        )
        .await
        .unwrap_err();
    assert!(refused.contains("t1 is #1 ui's tab"), "{refused}");

    let snap = browsers
        .call(1, &a, BrowserCall::Snapshot { tab: None })
        .await
        .unwrap()
        .text;
    let r = |role: &str| {
        let line = snap
            .lines()
            .find(|l| l.contains(role))
            .unwrap_or_else(|| panic!("no {role} in {snap}"));
        line.split("[ref=")
            .nth(1)
            .unwrap()
            .split(']')
            .next()
            .unwrap()
            .to_owned()
    };
    let act = |kind, target: String, text: Option<&str>| BrowserCall::Act {
        tab: None,
        kind,
        target: Some(target),
        text: text.map(Into::into),
    };
    browsers
        .call(
            1,
            &a,
            act(BrowserAct::Type, r("textbox \"Name\""), Some("Ada")),
        )
        .await
        .unwrap();
    browsers
        .call(
            1,
            &a,
            act(BrowserAct::Select, r("combobox \"Size\""), Some("L")),
        )
        .await
        .unwrap();
    let clicked = browsers
        .call(1, &a, act(BrowserAct::Click, r("button \"Send\""), None))
        .await
        .unwrap();
    assert!(clicked.text.contains("\"sent Ada L\""), "{}", clicked.text);
    let send = r("button \"Send\"");

    let console = browsers
        .call(1, &a, BrowserCall::Console { tab: None })
        .await
        .unwrap()
        .text;
    assert!(console.contains("warning: clicked"), "{console}");
    let eval = browsers
        .call(
            1,
            &a,
            BrowserCall::Evaluate {
                tab: None,
                expression: "1 + 1".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(eval.text, "2");
    let shot = browsers
        .call(
            1,
            &a,
            BrowserCall::Screenshot {
                tab: None,
                full_page: false,
            },
        )
        .await
        .unwrap();
    assert!(shot.png_b64.unwrap().starts_with("iVBOR"));

    // A new document drops the old snapshot's refs.
    browsers
        .call(
            1,
            &a,
            BrowserCall::Go {
                tab: None,
                to: BrowserGo::Reload,
            },
        )
        .await
        .unwrap();
    let stale = browsers
        .call(1, &a, act(BrowserAct::Click, send, None))
        .await
        .unwrap_err();
    assert!(stale.contains("page changed since the snapshot"), "{stale}");

    // The browser stops with its last tab.
    browsers
        .call(1, &a, BrowserCall::Close { tab: None })
        .await
        .unwrap();
    browsers
        .call(1, &b, BrowserCall::Close { tab: None })
        .await
        .unwrap();
    assert!(browsers.running.lock().await.is_empty());
}

/// A browser an earlier ttyld left on the profile is stopped, so the next
/// launch isn't handed to it.
#[tokio::test(flavor = "multi_thread")]
async fn a_browser_left_on_the_profile_is_stopped_first() {
    let data = tempfile::tempdir().unwrap();
    let Ok(bin) = find::chromium(data.path()) else {
        eprintln!("skipped: no Chromium browser here");
        return;
    };
    if std::env::var_os("CI").is_some() {
        return;
    }
    let dir = data.path().join("p");
    let first = Browser::launch(&bin, &dir, broadcast::channel(1).0)
        .await
        .unwrap();
    // As if ttyld died: forget the child without stopping it.
    std::mem::forget(first.child.lock().unwrap().take());
    let second = Browser::launch(&bin, &dir, broadcast::channel(1).0)
        .await
        .unwrap();
    assert!(second.alive());
    second.kill();
}

#[test]
fn profile_dir_match_requires_exact_boundary() {
    let ws1 = Path::new("/Users/u/Application Support/ttyl/browser/profiles/ws-1");
    assert!(matches_profile_dir(
        "/Applications/Chrome --headless --user-data-dir=/Users/u/Application Support/ttyl/browser/profiles/ws-1 about:blank\n",
        ws1
    ));
    assert!(matches_profile_dir(
        "--user-data-dir=/Users/u/Application Support/ttyl/browser/profiles/ws-1\n",
        ws1
    ));
    assert!(!matches_profile_dir(
        "/Applications/Chrome --headless --user-data-dir=/Users/u/Application Support/ttyl/browser/profiles/ws-10 about:blank\n",
        ws1
    ));
}

/// Closing the last tab must not kill the browser while another mate's
/// `browser_open` is in flight between `start()` and pushing its tab.
#[tokio::test(flavor = "multi_thread")]
async fn closing_last_tab_does_not_kill_an_in_flight_open() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let a = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    let b = Caller {
        id: "m2".into(),
        label: "#2 qa".into(),
    };
    browsers
        .call(
            1,
            &a,
            BrowserCall::Open {
                url: "about:blank".into(),
            },
        )
        .await
        .unwrap();

    // Simulate mate B's `open` having claimed the browser before pushing its tab.
    let guard = browsers.start(1).await.unwrap();
    browsers
        .call(1, &a, BrowserCall::Close { tab: None })
        .await
        .unwrap();
    assert!(browsers.running.lock().await.contains_key(&1));
    assert!(guard.browser.alive());

    // Once mate B finishes opening, the browser stays alive with B's tab.
    guard.browser.open(&b, "about:blank").await.unwrap();
    drop(guard);
    assert!(browsers.running.lock().await.contains_key(&1));

    // Closing B's tab with no open in flight stops the browser.
    browsers
        .call(1, &b, BrowserCall::Close { tab: None })
        .await
        .unwrap();
    assert!(browsers.running.lock().await.is_empty());

    // A failed open on an empty browser does not leave it running.
    assert!(browsers
        .call(
            1,
            &a,
            BrowserCall::Open {
                url: "chrome://settings".into(),
            },
        )
        .await
        .is_err());
    assert!(browsers.running.lock().await.is_empty());
}

#[test]
fn typed_urls_get_a_scheme() {
    assert_eq!(view::typed_url("localhost:4321"), "http://localhost:4321");
    assert_eq!(
        view::typed_url(" 127.0.0.1:3000/a "),
        "http://127.0.0.1:3000/a"
    );
    assert_eq!(view::typed_url("example.com"), "https://example.com");
    assert_eq!(view::typed_url("localhost/a"), "http://localhost/a");
    assert_eq!(
        view::typed_url("localhost.example.com"),
        "https://localhost.example.com"
    );
    assert_eq!(view::typed_url("https://x.dev/"), "https://x.dev/");
}

#[test]
fn panel_keys_type_unless_a_command_key_is_held() {
    let a = view::key_event(true, "a", "KeyA", 0);
    assert_eq!(
        (a["type"].as_str(), a["text"].as_str()),
        (Some("keyDown"), Some("a"))
    );
    let all = view::key_event(true, "a", "KeyA", 4);
    assert_eq!(all["type"], "rawKeyDown");
    assert_eq!(all["commands"], json!(["selectAll"]));
    let enter = view::key_event(true, "Enter", "Enter", 0);
    assert_eq!(
        (
            enter["text"].as_str(),
            enter["windowsVirtualKeyCode"].as_i64()
        ),
        (Some("\r"), Some(13))
    );
    assert_eq!(view::key_event(false, "a", "KeyA", 0)["type"], "keyUp");
}

/// The next message of `kind` a viewer gets that `ok` takes, within 10 s.
async fn next_of(
    rx: &mut broadcast::Receiver<Arc<str>>,
    kind: &str,
    ok: impl Fn(&Value) -> bool,
) -> Value {
    let mut seen = Vec::new();
    let found = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let m: Value = match rx.recv().await {
                Ok(m) => serde_json::from_str(&m).unwrap(),
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(e) => panic!("{e}"),
            };
            if m["kind"] == kind && ok(&m) {
                return m;
            }
            seen.push(match m["kind"].as_str() {
                Some("frame") => format!("frame {}x{}", m["w"], m["h"]),
                _ => clip(m.to_string(), 300),
            });
        }
    })
    .await;
    found.unwrap_or_else(|_| panic!("no {kind} message; saw {seen:#?}"))
}

/// The person watches a mate's tab, clicks and types on it, and the mate
/// sees what the person did; a page the person opens, the mate can drive.
#[tokio::test(flavor = "multi_thread")]
async fn the_person_and_a_mate_use_the_same_page() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let mate = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    let page = "data:text/html,<title>Pad</title><body style=margin:0>\
                <button style='position:absolute;left:0;top:0;width:200px;height:100px' \
                onclick=\"document.title='clicked'\">Go</button>\
                <input id=f style='position:absolute;top:200px'>";
    browsers
        .call(1, &mate, BrowserCall::Open { url: page.into() })
        .await
        .unwrap();

    let (first, mut rx) = browsers.watch(1).await;
    let shown: Value = serde_json::from_str(&first[0]).unwrap();
    assert_eq!(shown["tab"], "t1");
    assert_eq!(shown["tabs"][0]["owner"], "#1 ui");
    let frame = next_of(&mut rx, "frame", |_| true).await;
    assert_eq!(
        (frame["w"].as_f64(), frame["h"].as_f64()),
        (Some(1280.0), Some(800.0))
    );
    assert!(frame["data"].as_str().is_some_and(|d| d.len() > 100));

    for action in [view::MouseAction::Down, view::MouseAction::Up] {
        let input = view::ViewIn::Mouse {
            action,
            x: 100.0,
            y: 50.0,
            button: view::Button::Left,
            clicks: 1,
            modifiers: 0,
        };
        browsers.input(1, input).await.unwrap();
    }
    let title = BrowserCall::Evaluate {
        tab: None,
        expression: "document.title".into(),
    };
    let seen = browsers.call(1, &mate, title.clone()).await.unwrap().text;
    assert_eq!(seen, "\"clicked\"");

    let focus = BrowserCall::Evaluate {
        tab: None,
        expression: "f.focus()".into(),
    };
    browsers.call(1, &mate, focus).await.unwrap();
    for key in ["h", "i"] {
        for down in [true, false] {
            let input = view::ViewIn::Key {
                down,
                key: key.into(),
                code: format!("Key{}", key.to_uppercase()),
                modifiers: 0,
            };
            browsers.input(1, input).await.unwrap();
        }
    }
    let value = BrowserCall::Evaluate {
        tab: None,
        expression: "f.value".into(),
    };
    assert_eq!(browsers.call(1, &mate, value).await.unwrap().text, "\"hi\"");

    browsers
        .input(1, view::ViewIn::Width { phone: true })
        .await
        .unwrap();
    let page = next_of(&mut rx, "page", |p| p["phone"] == true).await;
    assert_eq!(page["tab"], "t1");

    // The person's own page on a workspace with no browser yet: the mate
    // drives it without opening a tab of its own.
    let (first, mut rx2) = browsers.watch(2).await;
    assert_eq!(&*first[0], view::EMPTY);
    browsers
        .input(
            2,
            view::ViewIn::Open {
                url: "data:text/html,<title>Mine</title>".into(),
            },
        )
        .await
        .unwrap();
    let page = next_of(&mut rx2, "page", |p| p["title"] == "Mine").await;
    assert_eq!(page["tabs"][0]["owner"], Value::Null);
    let seen = browsers.call(2, &mate, title).await.unwrap().text;
    assert_eq!(seen, "\"Mine\"");
    drop(rx);
    drop(rx2);
}

/// `tabs()` gives the same tab list `watch()` would, but starts no
/// screencast: a workspace with none running stays idle.
#[tokio::test(flavor = "multi_thread")]
async fn tabs_lists_without_casting() {
    let data = tempfile::tempdir().unwrap();
    assert_eq!(
        Browsers::new(data.path()).tabs(1).await,
        json!({"kind": "page", "tab": null, "tabs": []})
    );
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let mate = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    browsers
        .call(
            1,
            &mate,
            BrowserCall::Open {
                url: "data:text/html,<title>Pad</title>".into(),
            },
        )
        .await
        .unwrap();
    let page = browsers.tabs(1).await;
    assert_eq!(page["tabs"][0]["owner"], "#1 ui");
    let b = browsers.running(1).await.unwrap();
    assert_eq!(
        frames_over(&b, 300).await,
        0,
        "tabs() alone shouldn't have started a screencast"
    );
}

/// Frames keep coming after the page settles and takes a key, and for a viewer that comes
/// back after every viewer left.
#[tokio::test(flavor = "multi_thread")]
async fn a_settled_page_and_a_returning_viewer_still_get_frames() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let (_, mut rx) = browsers.watch(1).await;
    let page = "data:text/html,<body style=margin:0><div id=b style='width:500px;height:500px;background:red' \
                onclick=\"b.style.background=b.style.background=='blue'?'green':'blue'\"></div>";
    browsers
        .input(1, view::ViewIn::Open { url: page.into() })
        .await
        .unwrap();
    next_of(&mut rx, "frame", |_| true).await;
    // A key the page gets doesn't stop the screencast.
    for down in [true, false] {
        let esc = view::ViewIn::Key {
            down,
            key: "Escape".into(),
            code: "Escape".into(),
            modifiers: 0,
        };
        browsers.input(1, esc).await.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    while rx.try_recv().is_ok() {}
    let click = |action| view::ViewIn::Mouse {
        action,
        x: 100.0,
        y: 100.0,
        button: view::Button::Left,
        clicks: 1,
        modifiers: 0,
    };
    browsers
        .input(1, click(view::MouseAction::Down))
        .await
        .unwrap();
    browsers
        .input(1, click(view::MouseAction::Up))
        .await
        .unwrap();
    next_of(&mut rx, "frame", |_| true).await;

    drop(rx);
    browsers.unwatch(1).await;
    let (first, mut rx) = browsers.watch(1).await;
    assert!(first[0].contains("\"tab\":\"t1\""), "{}", first[0]);
    browsers
        .input(1, click(view::MouseAction::Down))
        .await
        .unwrap();
    browsers
        .input(1, click(view::MouseAction::Up))
        .await
        .unwrap();
    next_of(&mut rx, "frame", |_| true).await;

    // A new page in the same tab keeps casting.
    let next = "data:text/html,<body style=background:yellow>";
    browsers
        .input(1, view::ViewIn::Open { url: next.into() })
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    while rx.try_recv().is_ok() {}
    browsers
        .input(1, click(view::MouseAction::Down))
        .await
        .unwrap();
    browsers
        .input(1, click(view::MouseAction::Up))
        .await
        .unwrap();
    browsers
        .input(1, view::ViewIn::Width { phone: true })
        .await
        .unwrap();
    next_of(&mut rx, "frame", |f| f["w"] == 390).await;
    browsers
        .input(1, view::ViewIn::Size { w: 900, h: 600 })
        .await
        .unwrap();
    browsers
        .input(1, view::ViewIn::Width { phone: false })
        .await
        .unwrap();
    next_of(&mut rx, "frame", |f| f["w"] == 900 && f["h"] == 600).await;
}

/// The person comments on an element from the panel and the mates on the
/// page hear it; a mate reads the threads, comments on an element by ref
/// and answers the person's thread.
#[tokio::test(flavor = "multi_thread")]
async fn the_person_and_a_mate_comment_on_the_page() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    type Told = Vec<(Vec<String>, String)>;
    let told: Arc<Mutex<Told>> = Arc::default();
    let heard = told.clone();
    browsers.on_tell(Arc::new(move |to: &[String], text: &str| {
        heard.lock().unwrap().push((to.to_vec(), text.to_owned()));
    }));
    let (_, mut rx) = browsers.watch(1).await;
    let eng = Caller {
        id: "m2".into(),
        label: "#2 eng".into(),
    };
    let page = "data:text/html,<body style=margin:0><h1 class=hero-title style='margin:0;height:80px'>Hi</h1><a class=cta href=%23>Get ttyl</a>";
    browsers
        .call(1, &eng, BrowserCall::Open { url: page.into() })
        .await
        .unwrap();

    browsers
        .input(
            1,
            view::ViewIn::Pick {
                at: Some((10.0, 10.0)),
            },
        )
        .await
        .unwrap();
    let m = next_of(&mut rx, "marks", |m| m["picks"][0]["by"]["id"] == PERSON).await;
    let target: marks::Target = serde_json::from_value(m["picks"][0]["target"].clone()).unwrap();
    assert_eq!(
        (target.selector.as_str(), target.h),
        ("h1.hero-title", 80.0)
    );
    let comment = marks::NewMark {
        kind: marks::MarkKind::Comment,
        anchor: None,
        target: Some(target),
        points: vec![],
        text: "Keep this to two lines".into(),
    };
    browsers
        .input(1, view::ViewIn::Mark { mark: comment })
        .await
        .unwrap();
    let m = next_of(&mut rx, "marks", |m| {
        m["marks"].as_array().is_some_and(|a| a.len() == 1)
    })
    .await;
    assert_eq!(m["marks"][0]["n"], 1);
    assert_eq!(m["picks"], json!([]), "a comment lets go of the pick");
    {
        let told = told.lock().unwrap();
        assert_eq!(told.len(), 1);
        assert_eq!(told[0].0, vec!["m2".to_string()]);
        assert!(
            told[0].1.contains("comment 1 on h1.hero-title"),
            "{}",
            told[0].1
        );
    }

    let read = browsers
        .call(1, &eng, BrowserCall::Marks { tab: None })
        .await
        .unwrap()
        .text;
    assert!(
        read.contains("- id 1, comment 1 by you on h1.hero-title (open): Keep this to two lines"),
        "{read}"
    );
    let snap = browsers
        .call(1, &eng, BrowserCall::Snapshot { tab: None })
        .await
        .unwrap()
        .text;
    let link = snap
        .lines()
        .find(|l| l.contains("link \"Get ttyl\""))
        .and_then(|l| l.split("[ref=").nth(1))
        .and_then(|r| r.split(']').next())
        .unwrap_or_else(|| panic!("no link in {snap}"))
        .to_owned();
    let left = browsers
        .call(
            1,
            &eng,
            BrowserCall::Mark {
                tab: None,
                kind: marks::MarkKind::Comment,
                target: Some(link.clone()),
                points: vec![],
                text: "This label wraps on a phone".into(),
            },
        )
        .await
        .unwrap()
        .text;
    assert!(left.contains("comment 2 by #2 eng on a.cta"), "{left}");
    browsers
        .call(
            1,
            &eng,
            BrowserCall::Reply {
                id: 1,
                text: "Done, two lines".into(),
                resolve: Some(true),
            },
        )
        .await
        .unwrap();
    let m = next_of(&mut rx, "marks", |m| m["marks"][0]["resolved"] == true).await;
    assert_eq!(m["marks"][0]["replies"][0]["by"]["label"], "#2 eng");
    assert_eq!(m["marks"][1]["by"]["id"], "m2");

    browsers
        .input(
            1,
            view::ViewIn::Reply {
                id: 2,
                text: "Yes, shorten it".into(),
            },
        )
        .await
        .unwrap();
    {
        let told = told.lock().unwrap();
        assert_eq!(
            told.len(),
            2,
            "the mate hears the reply on its own thread, not its own reply"
        );
        assert!(
            told[1]
                .1
                .contains("the person replied on comment 2 on a.cta"),
            "{}",
            told[1].1
        );
    }

    let drew = browsers
        .call(
            1,
            &eng,
            BrowserCall::Mark {
                tab: None,
                kind: marks::MarkKind::Box,
                target: Some(link.clone()),
                points: vec![],
                text: String::new(),
            },
        )
        .await
        .unwrap()
        .text;
    assert!(drew.contains("box by #2 eng on a.cta"), "{drew}");
    let artboard = marks::NewMark {
        kind: marks::MarkKind::Artboard,
        anchor: None,
        target: None,
        points: vec![[0.0, 0.0], [400.0, 120.0]],
        text: "Hero".into(),
    };
    browsers
        .input(1, view::ViewIn::Mark { mark: artboard })
        .await
        .unwrap();
    let m = next_of(&mut rx, "marks", |m| {
        m["marks"].as_array().is_some_and(|a| a.len() == 4)
    })
    .await;
    assert_eq!(m["marks"][3]["kind"], "artboard");
    let told = told.lock().unwrap();
    assert!(told[2].1.contains("framed an artboard"), "{}", told[2].1);
}

/// A drawing on an element moves with it when the page reflows; one over
/// nothing stays where it was drawn.
#[tokio::test(flavor = "multi_thread")]
async fn drawings_follow_the_element_under_them() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let (_, mut rx) = browsers.watch(1).await;
    let eng = Caller {
        id: "m2".into(),
        label: "#2 eng".into(),
    };
    let page = "data:text/html,<body style=margin:0><div id=pad style=height:100px></div>\
                <p id=t style='margin:0;height:40px;width:200px'>x</p>";
    browsers
        .call(1, &eng, BrowserCall::Open { url: page.into() })
        .await
        .unwrap();
    for (kind, points) in [
        (marks::MarkKind::Box, vec![[10.0, 105.0], [60.0, 135.0]]),
        (
            marks::MarkKind::Stroke,
            vec![[700.0, 700.0], [720.0, 720.0]],
        ),
    ] {
        let mark = marks::NewMark {
            kind,
            target: None,
            anchor: None,
            points,
            text: String::new(),
        };
        browsers
            .input(1, view::ViewIn::Mark { mark })
            .await
            .unwrap();
    }
    let m = next_of(&mut rx, "marks", |m| {
        m["marks"].as_array().is_some_and(|a| a.len() == 2)
    })
    .await;
    assert_eq!(m["marks"][0]["anchor"]["selector"], "p#t");
    assert_eq!(m["marks"][1]["anchor"], Value::Null, "nothing under it");

    let grow = BrowserCall::Evaluate {
        tab: None,
        expression: "pad.style.height = '300px'".into(),
    };
    browsers.call(1, &eng, grow).await.unwrap();
    let m = next_of(&mut rx, "marks", |m| m["marks"][0]["points"][0][1] == 305.0).await;
    assert_eq!(m["marks"][0]["points"][1], json!([60.0, 335.0]));
    assert_eq!(m["marks"][1]["points"][0], json!([700.0, 700.0]));
}

/// A mate's pick shows on whichever tab the panel shows, while its element
/// is on that page, even when the mate used it before anyone watched.
#[tokio::test(flavor = "multi_thread")]
async fn a_mates_pick_shows_on_the_tab_the_panel_shows() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let eng = Caller {
        id: "m2".into(),
        label: "#2 eng".into(),
    };
    let ui = Caller {
        id: "m3".into(),
        label: "#3 ui".into(),
    };
    let page =
        "data:text/html,<body style=margin:0><button class=go style='margin:20px'>Go</button>";
    browsers
        .call(1, &eng, BrowserCall::Open { url: page.into() })
        .await
        .unwrap();
    let snap = browsers
        .call(1, &eng, BrowserCall::Snapshot { tab: None })
        .await
        .unwrap()
        .text;
    let go = snap
        .lines()
        .find(|l| l.contains("button \"Go\""))
        .and_then(|l| l.split("[ref=").nth(1))
        .and_then(|r| r.split(']').next())
        .unwrap_or_else(|| panic!("no button in {snap}"))
        .to_owned();
    let click = BrowserCall::Act {
        tab: None,
        kind: BrowserAct::Click,
        target: Some(go),
        text: None,
    };
    browsers.call(1, &eng, click).await.unwrap();
    browsers
        .call(1, &ui, BrowserCall::Open { url: page.into() })
        .await
        .unwrap();

    let (first, mut rx) = browsers.watch(1).await;
    let shown: Value = serde_json::from_str(&first[0]).unwrap();
    assert_eq!(shown["tab"], "t2", "the panel shows ui's tab, not eng's");
    let m: Value = first
        .iter()
        .map(|m| serde_json::from_str::<Value>(m).unwrap())
        .find(|m| m["kind"] == "marks")
        .expect("a marks message");
    assert_eq!(m["picks"][0]["by"]["id"], "m2");
    assert_eq!(m["picks"][0]["target"]["selector"], "button.go");
    assert_eq!(m["picks"][0]["target"]["x"], 20.0);

    let gone = BrowserCall::Evaluate {
        tab: None,
        expression: "document.querySelector('.go').remove()".into(),
    };
    browsers.call(1, &ui, gone).await.unwrap();
    next_of(&mut rx, "marks", |m| m["picks"] == json!([])).await;
}

/// The panel's size, sent before any browser runs, is the size a page a
/// mate opens later lays out at.
#[tokio::test(flavor = "multi_thread")]
async fn a_browser_opens_at_the_panels_size() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    browsers
        .input(1, view::ViewIn::Size { w: 900, h: 600 })
        .await
        .unwrap();
    let eng = Caller {
        id: "m2".into(),
        label: "#2 eng".into(),
    };
    browsers
        .call(
            1,
            &eng,
            BrowserCall::Open {
                url: "data:text/html,hi".into(),
            },
        )
        .await
        .unwrap();
    let size = BrowserCall::Evaluate {
        tab: None,
        expression: "[innerWidth, innerHeight]".into(),
    };
    let seen = browsers.call(1, &eng, size).await.unwrap().text;
    assert_eq!(seen.split_whitespace().collect::<String>(), "[900,600]");
}

/// A page that repaints every frame, so a running screencast never pauses.
const SPINNING: &str = "data:text/html,<body><div id=d>0</div><script>\
                        (function f(){d.textContent=Math.random();requestAnimationFrame(f)})()</script>";

/// Chromium's screencast frames over `ms`.
async fn frames_over(b: &Browser, ms: u64) -> u64 {
    let start = b.frames.load(Ordering::Relaxed);
    tokio::time::sleep(Duration::from_millis(ms)).await;
    b.frames.load(Ordering::Relaxed) - start
}

/// Viewers that come and go at once leave nothing casting once the last
/// one left, and a cast nobody asked for stops at its next frame.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_casts_once_every_viewer_left() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Arc::new(Browsers::new(data.path()));
    let mate = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    for _ in 0..2 {
        browsers
            .call(
                1,
                &mate,
                BrowserCall::Open {
                    url: SPINNING.into(),
                },
            )
            .await
            .unwrap();
    }
    let b = browsers.running(1).await.unwrap();
    let viewers: Vec<_> = (0..40)
        .map(|i| {
            let browsers = browsers.clone();
            tokio::spawn(async move {
                let (_, rx) = browsers.watch(1).await;
                if i % 2 == 0 {
                    let tab = if i % 4 == 0 { "t1" } else { "t2" };
                    let show = view::ViewIn::Show { tab: tab.into() };
                    let _ = browsers.input(1, show).await;
                }
                drop(rx);
                browsers.unwatch(1).await;
            })
        })
        .collect();
    for v in viewers {
        v.await.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(frames_over(&b, 1000).await, 0, "casting with no viewer");

    // The state a lost race leaves: Chromium casting what ttyld thinks
    // nobody casts.
    let shown = b.shown().unwrap().session;
    b.cdp
        .call(
            Some(&shown),
            "Page.startScreencast",
            json!({ "format": "jpeg", "everyNthFrame": 1 }),
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(frames_over(&b, 1000).await, 0, "an unasked cast kept going");
}

/// A browser that dies under a watching panel shows as no page at once,
/// not after the idle reaper's next round.
#[tokio::test(flavor = "multi_thread")]
async fn a_crashed_browser_empties_the_panel() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let mate = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    browsers
        .call(
            1,
            &mate,
            BrowserCall::Open {
                url: SPINNING.into(),
            },
        )
        .await
        .unwrap();
    let (_, mut rx) = browsers.watch(1).await;
    next_of(&mut rx, "frame", |_| true).await;
    let b = browsers.running(1).await.unwrap();
    let _ = b.child.lock().unwrap().as_mut().unwrap().start_kill();
    next_of(&mut rx, "page", |p| p["tab"].is_null()).await;
}

/// Closing the last tab tells a watching panel once that no page is open.
#[tokio::test(flavor = "multi_thread")]
async fn closing_the_last_tab_empties_the_panel_once() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let mate = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    browsers
        .call(
            1,
            &mate,
            BrowserCall::Open {
                url: "about:blank".into(),
            },
        )
        .await
        .unwrap();
    let (_, mut rx) = browsers.watch(1).await;
    browsers
        .call(1, &mate, BrowserCall::Close { tab: None })
        .await
        .unwrap();
    next_of(&mut rx, "page", |p| p["tab"].is_null()).await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let mut more = Vec::new();
    while let Ok(m) = rx.try_recv() {
        more.push(m);
    }
    assert!(more.is_empty(), "{more:?}");
}

/// ttyld stopping stops its browsers: nothing else would, and a headless
/// browser left behind keeps running with no one to see it.
#[tokio::test(flavor = "multi_thread")]
async fn stopping_every_browser_leaves_no_process_behind() {
    let data = tempfile::tempdir().unwrap();
    if std::env::var_os("CI").is_some() || find::chromium(data.path()).is_err() {
        eprintln!("skipped: no Chromium browser here");
        return;
    }
    let browsers = Browsers::new(data.path());
    let mate = Caller {
        id: "m1".into(),
        label: "#1 ui".into(),
    };
    browsers
        .call(
            1,
            &mate,
            BrowserCall::Open {
                url: "about:blank".into(),
            },
        )
        .await
        .unwrap();
    let profile = data.path().to_str().unwrap().to_owned();
    let left = || {
        std::process::Command::new("/usr/bin/pgrep")
            .args(["-f", &profile])
            .output()
            .is_ok_and(|o| !o.stdout.is_empty())
    };
    assert!(left(), "the browser should be running");
    browsers.stop_all().await;
    let started = std::time::Instant::now();
    while left() && started.elapsed() < Duration::from_secs(10) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let still = std::process::Command::new("/usr/bin/pgrep")
        .args(["-lf", &profile])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    assert!(still.is_empty(), "outlived stop_all:\n{still}");
    assert!(browsers.running(1).await.is_none());
}
