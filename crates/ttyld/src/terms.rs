//! Session terminals: shells, commands and editors that belong to a mate's
//! session, in the mate's own folder. ttyld owns the pseudo-terminals, so a
//! dev server or an nvim keeps running when the app closes, and any client
//! (the app, a torn-off window, later the phone) can attach to the same one.
//!
//! Output goes to every attached client and into a bounded scrollback, so a
//! client that attaches late (or reattaches) sees what it missed.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use tokio::sync::broadcast;
use ttyl_api::api::{OpenTerm, StreamEvent, TermView};

static SOCKET: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Remembers ttyld's socket, so terminals can tell `ttyl` and ttyl.nvim
/// where to reach it (TTYL_SOCKET).
pub fn set_socket(path: &Path) {
    let _ = SOCKET.set(path.to_path_buf());
}

pub fn socket() -> Option<&'static Path> {
    SOCKET.get().map(PathBuf::as_path)
}

/// Output kept per terminal for clients that attach later.
pub const SCROLLBACK: usize = 256 * 1024;

/// How long a test waits on a shell it just opened. PowerShell on a busy
/// Windows runner has taken more than 10 s to show its prompt.
#[cfg(test)]
pub const SHELL_START: std::time::Duration = std::time::Duration::from_secs(60);
/// Terminals one mate may have open.
pub const MAX_PER_MATE: usize = 8;

#[derive(Debug, thiserror::Error)]
pub enum TermError {
    #[error("no terminal {0}")]
    NotFound(String),
    #[error("{0}")]
    BadRequest(String),
    #[error("couldn't start the terminal: {0}")]
    Spawn(String),
}

/// One live terminal.
pub struct Term {
    view: Mutex<TermView>,
    /// Gone once the program exits on Windows (see `open`).
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    scrollback: Mutex<VecDeque<u8>>,
    out: broadcast::Sender<Arc<[u8]>>,
}

impl Term {
    pub fn view(&self) -> TermView {
        self.view.lock().unwrap().clone()
    }

    /// What it printed so far (up to [`SCROLLBACK`]) and a receiver for
    /// what comes next, taken together so nothing falls between them.
    pub fn attach(&self) -> (Vec<u8>, broadcast::Receiver<Arc<[u8]>>) {
        let back = self.scrollback.lock().unwrap();
        let rx = self.out.subscribe();
        (back.iter().copied().collect(), rx)
    }

    pub fn write(&self, data: &[u8]) -> std::io::Result<()> {
        let mut w = self.writer.lock().unwrap();
        w.write_all(data)?;
        w.flush()
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), TermError> {
        if cols == 0 || rows == 0 || cols > 1000 || rows > 500 {
            return Err(TermError::BadRequest("that size doesn't fit".into()));
        }
        self.master
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| TermError::BadRequest("its program has exited".into()))?
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TermError::BadRequest(e.to_string()))
    }

    fn kill(&self) {
        let _ = self.child.lock().unwrap().kill();
    }
}

/// Every session terminal ttyld has open.
#[derive(Default)]
pub struct Terms {
    all: Mutex<HashMap<String, Arc<Term>>>,
}

/// The owner's shell: `$SHELL`, else zsh. On Windows, PowerShell 7
/// (`pwsh`), else Windows PowerShell, else `%COMSPEC%`.
fn default_shell() -> String {
    if cfg!(windows) {
        let env = ttyl_setup::Env::current();
        ["pwsh.exe", "powershell.exe"]
            .into_iter()
            .find_map(|name| env.find(name))
            .map(|p| p.display().to_string())
            .or_else(|| std::env::var("COMSPEC").ok())
            .unwrap_or_else(|| "cmd.exe".into())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into())
    }
}

/// The flags `shell` takes to start interactively, and to run one command
/// (the command follows them).
fn shell_flags(shell: &str) -> (&'static [&'static str], &'static [&'static str]) {
    let name = Path::new(shell)
        .file_stem()
        .map(|n| n.to_string_lossy().to_ascii_lowercase());
    match name.as_deref() {
        Some("pwsh" | "powershell") => (&["-NoLogo"], &["-NoLogo", "-Command"]),
        Some("cmd") => (&[], &["/C"]),
        _ => (&["-l"], &["-lc"]),
    }
}

/// ConPTY starts by asking where the cursor is (`ESC[6n`) and runs nothing
/// until it hears back, so a terminal nobody watched would never start.
/// ttyld answers, the top left of a fresh screen, and takes the question
/// out of `out` so a client doesn't answer it again. `out`'s new length,
/// or `None` when it doesn't ask.
#[cfg(windows)]
fn answer_cursor_query(term: &Term, out: &mut [u8]) -> Option<usize> {
    const ASK: &[u8] = b"\x1b[6n";
    let at = out.windows(ASK.len()).position(|w| w == ASK)?;
    let _ = term.write(b"\x1b[1;1R");
    out.copy_within(at + ASK.len().., at);
    Some(out.len() - ASK.len())
}

/// The program a kind of terminal runs.
pub fn command_for(
    kind: &str,
    command: Option<&str>,
    shell: &str,
) -> Result<Vec<String>, TermError> {
    let command = command.map(str::trim).filter(|c| !c.is_empty());
    let (interactive, run) = shell_flags(shell);
    let with = |flags: &[&str]| -> Vec<String> {
        std::iter::once(shell)
            .chain(flags.iter().copied())
            .map(str::to_owned)
            .collect()
    };
    Ok(match kind {
        "shell" => with(interactive),
        "run" => {
            let c = command.ok_or_else(|| TermError::BadRequest("`run` needs a command".into()))?;
            let mut v = with(run);
            v.push(c.to_owned());
            v
        }
        "nvim" => {
            let mut v = vec!["nvim".to_owned()];
            if let Some(c) = command {
                v.extend(c.split_whitespace().map(str::to_owned));
            }
            v
        }
        other => return Err(TermError::BadRequest(format!("no terminal kind `{other}`"))),
    })
}

/// The tab's label when the request names none.
pub fn default_title(kind: &str, command: Option<&str>) -> String {
    let command = command.map(str::trim).filter(|c| !c.is_empty());
    match (kind, command) {
        ("run", Some(c)) => c.chars().take(40).collect(),
        ("nvim", Some(c)) => format!(
            "nvim {}",
            Path::new(c.split_whitespace().next().unwrap_or(c))
                .file_name()
                .map(|f| f.to_string_lossy().into_owned())
                .unwrap_or_default()
        ),
        ("nvim", None) => "nvim".into(),
        _ => "Terminal".into(),
    }
}

fn push_back(back: &mut VecDeque<u8>, data: &[u8]) {
    back.extend(data);
    let over = back.len().saturating_sub(SCROLLBACK);
    if over > 0 {
        back.drain(..over);
    }
}

impl Terms {
    pub fn get(&self, id: &str) -> Result<Arc<Term>, TermError> {
        self.all
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| TermError::NotFound(id.to_owned()))
    }

    pub fn list(&self, mate_id: &str) -> Vec<TermView> {
        let mut v: Vec<TermView> = self
            .all
            .lock()
            .unwrap()
            .values()
            .map(|t| t.view())
            .filter(|v| v.mate_id == mate_id)
            .collect();
        v.sort_by_key(|t| t.created_at);
        v
    }

    /// Starts a terminal in `cwd` for a mate. `env` is added to the owner's
    /// environment (TTYL_MATE, TTYL_SOCKET…).
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        &self,
        mate_id: &str,
        req: &OpenTerm,
        cwd: &Path,
        env: &[(String, String)],
        opened_by: &str,
        now_ms: i64,
        events: broadcast::Sender<StreamEvent>,
    ) -> Result<TermView, TermError> {
        if self.list(mate_id).len() >= MAX_PER_MATE {
            return Err(TermError::BadRequest(format!(
                "a mate can have {MAX_PER_MATE} terminals open; close one first"
            )));
        }
        let kind = req.kind.as_deref().unwrap_or("shell");
        let argv = command_for(kind, req.command.as_deref(), &default_shell())?;
        let size = PtySize {
            rows: req.rows.unwrap_or(30).clamp(2, 500),
            cols: req.cols.unwrap_or(100).clamp(10, 1000),
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|e| TermError::Spawn(e.to_string()))?;
        let mut cmd = CommandBuilder::new(&argv[0]);
        cmd.args(&argv[1..]);
        let cwd: PathBuf = if cwd.is_dir() {
            cwd.to_path_buf()
        } else {
            std::env::var_os(ttyl_setup::HOME_VAR)
                .map(PathBuf::from)
                .unwrap_or_else(|| "/".into())
        };
        cmd.cwd(&cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        for (k, v) in env {
            cmd.env(k, v);
        }
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| TermError::Spawn(format!("{}: {e}", argv[0])))?;
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| TermError::Spawn(e.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| TermError::Spawn(e.to_string()))?;
        let id = crate::util::new_id("t");
        let view = TermView {
            id: id.clone(),
            mate_id: mate_id.to_owned(),
            kind: kind.to_owned(),
            title: req
                .title
                .clone()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| default_title(kind, req.command.as_deref())),
            command: argv,
            cwd: cwd.display().to_string(),
            opened_by: opened_by.to_owned(),
            created_at: now_ms,
            exited: None,
        };
        let (out, _) = broadcast::channel(256);
        let term = Arc::new(Term {
            view: Mutex::new(view.clone()),
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            scrollback: Mutex::new(VecDeque::new()),
            out,
        });
        self.all.lock().unwrap().insert(id.clone(), term.clone());
        let _ = events.send(StreamEvent::Term { term: view.clone() });

        // ConPTY keeps its output open after the program exits, until the
        // pseudo console closes. Close it then, so the reader sees the end.
        #[cfg(windows)]
        {
            let term = term.clone();
            std::thread::Builder::new()
                .name(format!("term-{id}-exit"))
                .spawn(move || {
                    while matches!(term.child.lock().unwrap().try_wait(), Ok(None)) {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                    let master = term.master.lock().unwrap().take();
                    drop(master);
                })
                .map_err(|e| TermError::Spawn(e.to_string()))?;
        }

        // The pty is blocking: read it on its own thread.
        std::thread::Builder::new()
            .name(format!("term-{id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                #[cfg(windows)]
                let mut asked = false;
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            #[cfg(windows)]
                            let n = if asked {
                                n
                            } else {
                                let left = answer_cursor_query(&term, &mut buf[..n]);
                                asked = left.is_some();
                                left.unwrap_or(n)
                            };
                            // The read was ConPTY's question and nothing else.
                            #[cfg(windows)]
                            if n == 0 {
                                continue;
                            }
                            let chunk: Arc<[u8]> = Arc::from(&buf[..n]);
                            push_back(&mut term.scrollback.lock().unwrap(), &chunk);
                            let _ = term.out.send(chunk);
                        }
                    }
                }
                let code = term
                    .child
                    .lock()
                    .unwrap()
                    .wait()
                    .map(|s| s.exit_code() as i32)
                    .unwrap_or(-1);
                let note = format!("\r\n[exited with {code}]\r\n");
                push_back(&mut term.scrollback.lock().unwrap(), note.as_bytes());
                let _ = term.out.send(Arc::from(note.as_bytes()));
                let view = {
                    let mut v = term.view.lock().unwrap();
                    v.exited = Some(code);
                    v.clone()
                };
                let _ = events.send(StreamEvent::Term { term: view });
            })
            .map_err(|e| TermError::Spawn(e.to_string()))?;
        Ok(view)
    }

    /// Kills the program and forgets the terminal.
    pub fn close(
        &self,
        id: &str,
        events: &broadcast::Sender<StreamEvent>,
    ) -> Result<(), TermError> {
        let term = self
            .all
            .lock()
            .unwrap()
            .remove(id)
            .ok_or_else(|| TermError::NotFound(id.to_owned()))?;
        term.kill();
        let mate_id = term.view().mate_id;
        let _ = events.send(StreamEvent::TermClosed {
            id: id.to_owned(),
            mate_id,
        });
        Ok(())
    }

    /// Closes every terminal a mate has (the mate closed).
    pub fn close_mate(&self, mate_id: &str, events: &broadcast::Sender<StreamEvent>) {
        let ids: Vec<String> = self.list(mate_id).into_iter().map(|t| t.id).collect();
        for id in ids {
            let _ = self.close(&id, events);
        }
    }

    /// Kills everything (ttyld is stopping).
    pub fn close_all(&self) {
        for (_, t) in self.all.lock().unwrap().drain() {
            t.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn events() -> broadcast::Sender<StreamEvent> {
        broadcast::channel(64).0
    }

    #[test]
    fn commands_per_kind() {
        assert_eq!(
            command_for("shell", None, "/bin/zsh").unwrap(),
            ["/bin/zsh", "-l"]
        );
        assert_eq!(
            command_for("run", Some("bun dev"), "/bin/zsh").unwrap(),
            ["/bin/zsh", "-lc", "bun dev"]
        );
        assert!(command_for("run", Some("  "), "/bin/zsh").is_err());
        assert_eq!(
            command_for("shell", None, "pwsh.exe").unwrap(),
            ["pwsh.exe", "-NoLogo"]
        );
        assert_eq!(
            command_for("run", Some("bun dev"), "powershell.exe").unwrap(),
            ["powershell.exe", "-NoLogo", "-Command", "bun dev"]
        );
        assert_eq!(
            command_for("run", Some("bun dev"), "cmd.exe").unwrap(),
            ["cmd.exe", "/C", "bun dev"]
        );
        assert_eq!(
            command_for("nvim", Some("a.ts b.ts"), "sh").unwrap(),
            ["nvim", "a.ts", "b.ts"]
        );
        assert!(command_for("emacs", None, "sh").is_err());
        assert_eq!(
            default_title("run", Some("bun test --watch")),
            "bun test --watch"
        );
        assert_eq!(
            default_title("nvim", Some("src/lib/refs.ts")),
            "nvim refs.ts"
        );
        assert_eq!(default_title("shell", None), "Terminal");
    }

    #[test]
    fn scrollback_is_bounded() {
        let mut b = VecDeque::new();
        push_back(&mut b, &vec![b'a'; SCROLLBACK]);
        push_back(&mut b, b"xyz");
        assert_eq!(b.len(), SCROLLBACK);
        assert_eq!(b.back(), Some(&b'z'));
    }

    #[test]
    fn runs_a_command_and_reports_its_exit() {
        let terms = Terms::default();
        let ev = events();
        let mut rx = ev.subscribe();
        let dir = tempfile::tempdir().unwrap();
        let v = terms
            .open(
                "c_1",
                &OpenTerm {
                    kind: Some("run".into()),
                    // On Windows the shell is PowerShell.
                    command: Some(if cfg!(windows) {
                        "echo hello-$env:TTYL_MATE; pwd".into()
                    } else {
                        "echo hello-$TTYL_MATE; pwd".into()
                    }),
                    ..Default::default()
                },
                dir.path(),
                &[("TTYL_MATE".into(), "c_1".into())],
                "owner",
                1,
                ev.clone(),
            )
            .unwrap();
        assert_eq!(v.kind, "run");
        assert!(matches!(rx.try_recv(), Ok(StreamEvent::Term { .. })));
        // Wait for the exit event, then the scrollback has everything.
        let deadline = std::time::Instant::now() + SHELL_START;
        loop {
            if let Ok(StreamEvent::Term { term }) = rx.try_recv() {
                if term.exited.is_some() {
                    assert_eq!(term.exited, Some(0));
                    break;
                }
            }
            assert!(std::time::Instant::now() < deadline, "no exit event");
            std::thread::sleep(Duration::from_millis(20));
        }
        let (back, _) = terms.get(&v.id).unwrap().attach();
        let text = String::from_utf8_lossy(&back);
        assert!(text.contains("hello-c_1"), "{text}");
        let real = std::fs::canonicalize(dir.path()).unwrap();
        let real = real.display().to_string();
        // A shell prints Windows' canonical path without its `\\?\`.
        let real = real.trim_start_matches(r"\\?\");
        assert!(
            text.contains(real) || text.contains(&*dir.path().display().to_string()),
            "{text}"
        );
        assert_eq!(terms.list("c_1").len(), 1);
        terms.close(&v.id, &ev).unwrap();
        assert!(terms.list("c_1").is_empty());
        assert!(terms.get(&v.id).is_err());
    }

    #[test]
    fn a_shell_takes_input() {
        let terms = Terms::default();
        let ev = events();
        let dir = tempfile::tempdir().unwrap();
        let v = terms
            .open(
                "c_2",
                &OpenTerm::default(),
                dir.path(),
                &[],
                "owner",
                1,
                ev.clone(),
            )
            .unwrap();
        let t = terms.get(&v.id).unwrap();
        let (_, mut rx) = t.attach();
        t.resize(120, 40).unwrap();
        // PowerShell reads `$(...)` the same way; ConPTY's Enter is `\r`.
        let enter = if cfg!(windows) { "\r" } else { "\n" };
        t.write(format!("echo typed-$((40+2)){enter}").as_bytes())
            .unwrap();
        let mut seen = String::new();
        let deadline = std::time::Instant::now() + SHELL_START;
        while !seen.contains("typed-42") {
            match rx.try_recv() {
                Ok(chunk) => seen.push_str(&String::from_utf8_lossy(&chunk)),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
            assert!(std::time::Instant::now() < deadline, "no echo: {seen}");
        }
        terms.close_mate("c_2", &ev);
        assert!(terms.list("c_2").is_empty());
    }

    /// FLAKE-LOOP (temporary, removed before merge): a line typed as the
    /// shell opens, as the socket test does. How long until the first
    /// output, the prompt, the line read back, and its echo; up to 40 s.
    #[test]
    fn flake_loop_typeahead() {
        use std::io::Write as _;
        let started = std::time::Instant::now();
        let mut lines = Vec::new();
        for round in 0..12 {
            if started.elapsed() > Duration::from_secs(300) {
                break;
            }
            let terms = Terms::default();
            let ev = events();
            let dir = tempfile::tempdir().unwrap();
            let t0 = std::time::Instant::now();
            let v = terms
                .open(
                    "c_p",
                    &OpenTerm::default(),
                    dir.path(),
                    &[],
                    "owner",
                    1,
                    ev.clone(),
                )
                .unwrap();
            let t = terms.get(&v.id).unwrap();
            let (_, mut rx) = t.attach();
            let enter = if cfg!(windows) { "\r" } else { "\n" };
            t.write(format!("echo typed-$((40+2)){enter}").as_bytes())
                .unwrap();
            let mut seen = String::new();
            let (mut first, mut prompt, mut read, mut echo) = (None, None, None, None);
            while t0.elapsed() < Duration::from_secs(40) {
                match rx.try_recv() {
                    Ok(chunk) => {
                        first.get_or_insert(t0.elapsed());
                        seen.push_str(&String::from_utf8_lossy(&chunk));
                    }
                    Err(broadcast::error::TryRecvError::Lagged(_)) => {}
                    Err(_) => std::thread::sleep(Duration::from_millis(10)),
                }
                if prompt.is_none() && seen.contains("PS ") {
                    prompt = Some(t0.elapsed());
                }
                if read.is_none() && seen.contains("typed-$((40+2))") {
                    read = Some(t0.elapsed());
                }
                if seen.contains("typed-42") {
                    echo = Some(t0.elapsed());
                    break;
                }
            }
            let ms = |d: Option<Duration>| d.map_or("none".into(), |d| d.as_millis().to_string());
            let tail = if echo.is_none() {
                let n = seen.chars().count().saturating_sub(600);
                format!(" tail={:?}", seen.chars().skip(n).collect::<String>())
            } else {
                String::new()
            };
            lines.push(format!(
                "round {round}: first {} prompt {} read {} echo {}{tail}",
                ms(first),
                ms(prompt),
                ms(read),
                ms(echo)
            ));
            terms.close_mate("c_p", &ev);
        }
        let mut out = std::io::stdout().lock();
        for l in lines {
            writeln!(out, "FLAKE-LOOP typeahead {l}").unwrap();
        }
    }
}
