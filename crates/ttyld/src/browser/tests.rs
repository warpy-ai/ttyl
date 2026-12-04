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
    let first = Browser::launch(&bin, &dir).await.unwrap();
    // As if ttyld died: forget the child without stopping it.
    std::mem::forget(first.child.lock().unwrap().take());
    let second = Browser::launch(&bin, &dir).await.unwrap();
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
