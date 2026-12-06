//! The desktop's own tools: opening links, files and folders, the
//! clipboard, and a terminal window for a command. Each operation lists the
//! commands that do it on each system, in the order they are tried; macOS
//! runs what the app always ran, Linux the freedesktop tools, and Windows
//! its one-line equivalents where it has them.

use std::ffi::OsStr;
use std::io::{self, ErrorKind, Write};
use std::path::Path;
use std::process::{Command, ExitStatus, Stdio};

/// What `open` shows.
pub enum Open<'a> {
    /// A link, a file or a folder, in the app that opens it.
    Item(&'a OsStr),
    /// A file, shown in its folder.
    Reveal(&'a Path),
    /// A text file, in the text editor.
    Edit(&'a Path),
}

/// Every other Unix uses the freedesktop tools, as Linux does.
#[derive(Clone, Copy)]
enum Os {
    Mac,
    Linux,
    Windows,
}

const HOST: Os = if cfg!(target_os = "macos") {
    Os::Mac
} else if cfg!(windows) {
    Os::Windows
} else {
    Os::Linux
};

pub fn open(what: Open) -> Result<(), String> {
    first(open_commands(what, HOST), |c| c.spawn().map(drop))
}

/// `open`, and an error when nothing could open it.
pub fn open_and_wait(what: Open) -> Result<(), String> {
    first(open_commands(what, HOST), |c| {
        let status = c.status()?;
        succeeded(c, status)
    })
}

pub fn copy(bytes: &[u8]) -> Result<(), String> {
    first(copy_commands(HOST), |c| {
        let mut child = c.stdin(Stdio::piped()).spawn()?;
        child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("no stdin"))?
            .write_all(bytes)?;
        let status = child.wait()?;
        succeeded(c, status)
    })
}

pub fn paste() -> Result<String, String> {
    first(paste_commands(HOST), |c| {
        let out = c.output()?;
        succeeded(c, out.status)?;
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    })
}

/// Opens a terminal window running `command`, so installs and sign-ins
/// happen where the owner can see and answer them.
pub fn run_in_terminal(command: &str) -> Result<(), String> {
    let terminal = std::env::var_os("TERMINAL");
    first(terminal_commands(command, HOST, terminal.as_deref()), |c| {
        c.spawn().map(drop)
    })
}

fn open_commands(what: Open, os: Os) -> Vec<Command> {
    let command = match (os, what) {
        (Os::Mac, Open::Item(item)) => cmd("open", &[item]),
        (Os::Mac, Open::Reveal(file)) => cmd("open", &[OsStr::new("-R"), file.as_os_str()]),
        (Os::Mac, Open::Edit(file)) => cmd("open", &[OsStr::new("-e"), file.as_os_str()]),
        (Os::Linux, Open::Item(item)) => cmd("xdg-open", &[item]),
        (Os::Linux, Open::Reveal(file)) => cmd("xdg-open", &[file.parent().unwrap_or(file)]),
        (Os::Linux, Open::Edit(file)) => cmd("xdg-open", &[file]),
        (Os::Windows, Open::Item(item)) => cmd("explorer", &[item]),
        (Os::Windows, Open::Reveal(file)) => {
            cmd("explorer", &[OsStr::new("/select,"), file.as_os_str()])
        }
        (Os::Windows, Open::Edit(file)) => cmd("notepad", &[file]),
    };
    vec![command]
}

fn copy_commands(os: Os) -> Vec<Command> {
    match os {
        Os::Mac => vec![Command::new("pbcopy")],
        Os::Linux => vec![
            Command::new("wl-copy"),
            cmd("xclip", &["-selection", "clipboard"]),
        ],
        Os::Windows => vec![Command::new("clip")],
    }
}

fn paste_commands(os: Os) -> Vec<Command> {
    match os {
        Os::Mac => vec![Command::new("pbpaste")],
        Os::Linux => vec![
            cmd("wl-paste", &["--no-newline"]),
            cmd("xclip", &["-selection", "clipboard", "-o"]),
        ],
        Os::Windows => Vec::new(),
    }
}

fn terminal_commands(command: &str, os: Os, terminal: Option<&OsStr>) -> Vec<Command> {
    match os {
        Os::Mac => {
            let escaped = command.replace('\\', "\\\\").replace('"', "\\\"");
            let script = format!("tell application \"Terminal\" to do script \"{escaped}\"");
            vec![cmd(
                "osascript",
                &[
                    "-e",
                    script.as_str(),
                    "-e",
                    "tell application \"Terminal\" to activate",
                ],
            )]
        }
        Os::Linux => {
            // The shell stays once the command is done, as in a Terminal window.
            let script = format!("{command}\nexec \"${{SHELL:-sh}}\"");
            let sh = |program: &OsStr, flag: Option<&str>| {
                let mut c = Command::new(program);
                c.args(flag).args(["sh", "-c", script.as_str()]);
                c
            };
            let mut list = vec![sh(OsStr::new("xdg-terminal-exec"), None)];
            list.extend(
                terminal
                    .filter(|t| !t.is_empty())
                    .map(|t| sh(t, Some("-e"))),
            );
            list.push(sh(OsStr::new("x-terminal-emulator"), Some("-e")));
            list.push(sh(OsStr::new("gnome-terminal"), Some("--")));
            list
        }
        Os::Windows => Vec::new(),
    }
}

fn cmd<S: AsRef<OsStr>>(program: &str, args: &[S]) -> Command {
    let mut c = Command::new(program);
    c.args(args);
    c
}

fn succeeded(c: &Command, status: ExitStatus) -> io::Result<()> {
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "{} failed",
            c.get_program().to_string_lossy()
        )))
    }
}

/// The first of `commands` that `run` gets through, or every failure.
fn first<T>(
    commands: Vec<Command>,
    mut run: impl FnMut(&mut Command) -> io::Result<T>,
) -> Result<T, String> {
    if commands.is_empty() {
        return Err("not supported on this platform yet".into());
    }
    let mut failures = Vec::new();
    for mut c in commands {
        match run(&mut c) {
            Ok(v) => return Ok(v),
            Err(e) if e.kind() == ErrorKind::NotFound => failures.push(format!(
                "{} isn't installed",
                c.get_program().to_string_lossy()
            )),
            Err(e) => failures.push(e.to_string()),
        }
    }
    Err(failures.join("; "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(commands: Vec<Command>) -> Vec<Vec<String>> {
        commands
            .iter()
            .map(|c| {
                std::iter::once(c.get_program())
                    .chain(c.get_args())
                    .map(|a| a.to_string_lossy().into_owned())
                    .collect()
            })
            .collect()
    }

    const FILE: &str = "/home/me/Downloads/a b.txt";

    fn item() -> Open<'static> {
        Open::Item(OsStr::new("https://example.com/?a=1&b=2"))
    }

    #[test]
    fn macos_runs_what_the_app_always_ran() {
        let file = Path::new(FILE);
        assert_eq!(
            argv(open_commands(item(), Os::Mac)),
            [["open", "https://example.com/?a=1&b=2"]]
        );
        assert_eq!(
            argv(open_commands(Open::Reveal(file), Os::Mac)),
            [["open", "-R", FILE]]
        );
        assert_eq!(
            argv(open_commands(Open::Edit(file), Os::Mac)),
            [["open", "-e", FILE]]
        );
        assert_eq!(argv(copy_commands(Os::Mac)), [["pbcopy"]]);
        assert_eq!(argv(paste_commands(Os::Mac)), [["pbpaste"]]);
        assert_eq!(
            argv(terminal_commands(r#"echo "hi" \o/"#, Os::Mac, None)),
            [[
                "osascript",
                "-e",
                r#"tell application "Terminal" to do script "echo \"hi\" \\o/""#,
                "-e",
                r#"tell application "Terminal" to activate"#,
            ]]
        );
    }

    #[test]
    fn linux_uses_the_freedesktop_tools() {
        let file = Path::new(FILE);
        assert_eq!(
            argv(open_commands(item(), Os::Linux)),
            [["xdg-open", "https://example.com/?a=1&b=2"]]
        );
        assert_eq!(
            argv(open_commands(Open::Reveal(file), Os::Linux)),
            [["xdg-open", "/home/me/Downloads"]],
            "no file manager selects a file, so its folder opens"
        );
        assert_eq!(
            argv(open_commands(Open::Edit(file), Os::Linux)),
            [["xdg-open", FILE]]
        );
        assert_eq!(
            argv(copy_commands(Os::Linux)),
            vec![vec!["wl-copy"], vec!["xclip", "-selection", "clipboard"]]
        );
        assert_eq!(
            argv(paste_commands(Os::Linux)),
            vec![
                vec!["wl-paste", "--no-newline"],
                vec!["xclip", "-selection", "clipboard", "-o"]
            ]
        );
    }

    #[test]
    fn linux_terminal_tries_the_desktops_choice_first() {
        let script = "tmux attach -t 'ttyl-1'\nexec \"${SHELL:-sh}\"";
        let run = |terminal: Option<&str>| {
            argv(terminal_commands(
                "tmux attach -t 'ttyl-1'",
                Os::Linux,
                terminal.map(OsStr::new),
            ))
        };
        assert_eq!(
            run(Some("foot")),
            vec![
                vec!["xdg-terminal-exec", "sh", "-c", script],
                vec!["foot", "-e", "sh", "-c", script],
                vec!["x-terminal-emulator", "-e", "sh", "-c", script],
                vec!["gnome-terminal", "--", "sh", "-c", script],
            ]
        );
        assert_eq!(run(None), run(Some("")));
        assert_eq!(run(None).len(), 3);
    }

    #[test]
    fn windows_has_one_liners_or_says_not_yet() {
        let file = Path::new(r"C:\Users\me\Downloads\a b.txt");
        assert_eq!(
            argv(open_commands(item(), Os::Windows)),
            [["explorer", "https://example.com/?a=1&b=2"]]
        );
        assert_eq!(
            argv(open_commands(Open::Reveal(file), Os::Windows)),
            [["explorer", "/select,", r"C:\Users\me\Downloads\a b.txt"]]
        );
        assert_eq!(
            argv(open_commands(Open::Edit(file), Os::Windows)),
            [["notepad", r"C:\Users\me\Downloads\a b.txt"]]
        );
        assert_eq!(argv(copy_commands(Os::Windows)), [["clip"]]);
        assert!(paste_commands(Os::Windows).is_empty());
        assert!(terminal_commands("ls", Os::Windows, None).is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn falls_through_to_the_next_tool() {
        let missing = Command::new("ttyl-no-such-tool");
        let failing = Command::new("false");
        let working = Command::new("true");
        let status = |c: &mut Command| {
            let s = c.status()?;
            succeeded(c, s)
        };
        assert_eq!(first(vec![missing, failing, working], status), Ok(()));
        assert_eq!(
            first(
                vec![Command::new("ttyl-no-such-tool"), Command::new("false")],
                status
            ),
            Err("ttyl-no-such-tool isn't installed; false failed".into())
        );
        assert_eq!(
            first(Vec::new(), status),
            Err("not supported on this platform yet".into())
        );
    }
}
