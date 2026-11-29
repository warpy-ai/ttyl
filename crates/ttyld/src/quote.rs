//! Code quotes for `ttyl ask`: a file, a line range or piped text turned
//! into the Markdown a mate reads, so an editor (ttyl.nvim) or a shell can
//! ask about exactly the lines it points at.

use std::path::Path;

/// An inclusive, 1-based line range, as editors number lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lines {
    pub start: usize,
    pub end: usize,
}

impl Lines {
    /// Parses `42`, `42-51`, `42:51` or `42,51`.
    pub fn parse(s: &str) -> Result<Self, String> {
        let s = s.trim();
        let (a, b) = match s.find(['-', ':', ',']) {
            Some(i) => (&s[..i], &s[i + 1..]),
            None => (s, s),
        };
        let num = |v: &str| {
            v.trim()
                .parse::<usize>()
                .ok()
                .filter(|n| *n >= 1)
                .ok_or_else(|| format!("`{s}` isn't a line range like 42 or 42-51"))
        };
        let (start, end) = (num(a)?, num(b)?);
        if end < start {
            return Err(format!("`{s}` ends before it starts"));
        }
        Ok(Self { start, end })
    }

    fn label(self) -> String {
        if self.start == self.end {
            format!("line {}", self.start)
        } else {
            format!("lines {}–{}", self.start, self.end)
        }
    }
}

/// The fence language for a path, from its extension; empty when unknown.
pub fn lang_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "rs" => "rust",
        "ts" | "mts" | "cts" => "ts",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "js",
        "jsx" => "jsx",
        "py" => "python",
        "go" => "go",
        "swift" => "swift",
        "lua" => "lua",
        "rb" => "ruby",
        "java" => "java",
        "kt" => "kotlin",
        "c" | "h" => "c",
        "cc" | "cpp" | "hpp" => "cpp",
        "sh" | "bash" | "zsh" => "sh",
        "fish" => "fish",
        "json" => "json",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        "md" => "markdown",
        "html" => "html",
        "css" => "css",
        "sql" => "sql",
        _ => "",
    }
}

/// Cuts `lines` out of `text`. Errors when the range starts past the end.
pub fn slice(text: &str, lines: Lines) -> Result<String, String> {
    let all: Vec<&str> = text.lines().collect();
    if lines.start > all.len() {
        return Err(format!(
            "the file has {} lines, so {} is past the end",
            all.len(),
            lines.label()
        ));
    }
    let end = lines.end.min(all.len());
    Ok(all[lines.start - 1..end].join("\n"))
}

/// What a quote says about where it came from.
#[derive(Debug, Clone, Default)]
pub struct Source<'a> {
    /// Shown as written (relative paths stay relative).
    pub path: Option<&'a str>,
    pub lines: Option<Lines>,
    /// Fence language; `None` guesses from `path`.
    pub lang: Option<&'a str>,
}

/// Builds the message: the quote first, then the question. A fence longer
/// than any backtick run in the code keeps the quote intact.
pub fn message(question: &str, code: &str, src: &Source) -> String {
    let question = question.trim();
    let code = code.trim_end_matches('\n');
    if code.trim().is_empty() {
        return question.to_owned();
    }
    let lang = src
        .lang
        .unwrap_or_else(|| src.path.map(|p| lang_for(Path::new(p))).unwrap_or(""));
    let head = match (src.path, src.lines) {
        (Some(p), Some(l)) => format!("From `{p}`, {}:", l.label()),
        (Some(p), None) => format!("From `{p}`:"),
        (None, _) => "About this:".to_owned(),
    };
    let longest = code.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat(longest.max(2) + 1);
    let mut out = format!("{head}\n\n{fence}{lang}\n{code}\n{fence}");
    if !question.is_empty() {
        out.push_str("\n\n");
        out.push_str(question);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        assert_eq!(Lines::parse("42").unwrap(), Lines { start: 42, end: 42 });
        assert_eq!(Lines::parse("42-51").unwrap(), Lines { start: 42, end: 51 });
        assert_eq!(Lines::parse("42:51").unwrap(), Lines { start: 42, end: 51 });
        assert_eq!(Lines::parse(" 3,4 ").unwrap(), Lines { start: 3, end: 4 });
        assert!(Lines::parse("0").is_err());
        assert!(Lines::parse("9-3").is_err());
        assert!(Lines::parse("x").is_err());
    }

    #[test]
    fn slices_and_clamps() {
        let text = "a\nb\nc\nd";
        assert_eq!(slice(text, Lines { start: 2, end: 3 }).unwrap(), "b\nc");
        assert_eq!(slice(text, Lines { start: 3, end: 99 }).unwrap(), "c\nd");
        assert!(slice(text, Lines { start: 5, end: 6 }).is_err());
    }

    #[test]
    fn builds_a_quote_then_the_question() {
        let m = message(
            "why is this skipped?",
            "const x = 1\n",
            &Source {
                path: Some("app/src/lib/refs.ts"),
                lines: Some(Lines { start: 42, end: 51 }),
                lang: None,
            },
        );
        assert_eq!(
            m,
            "From `app/src/lib/refs.ts`, lines 42–51:\n\n```ts\nconst x = 1\n```\n\nwhy is this skipped?"
        );
    }

    #[test]
    fn fence_outgrows_backticks_in_the_code() {
        let m = message("", "let s = ```x```;", &Source::default());
        assert!(m.starts_with("About this:\n\n````\n"), "{m}");
        assert!(m.ends_with("\n````"), "{m}");
    }

    #[test]
    fn no_code_is_just_the_question() {
        assert_eq!(message(" hi ", "  \n", &Source::default()), "hi");
    }
}
