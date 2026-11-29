//! The coding agents a mate can run on. A mate's model names its agent:
//! `opus` runs on Claude Code, `codex` on Codex's default model,
//! `codex/gpt-5.5` on that Codex model, `gemini` on Gemini CLI. The worker
//! starts each through its own protocol (channel/src/agents.ts; keep the ids
//! and commands in step).

use std::path::{Path, PathBuf};

use ttyl_api::api::AgentView;

pub struct Agent {
    pub id: &'static str,
    pub label: &'static str,
    pub maker: &'static str,
    pub command: &'static str,
}

pub const AGENTS: &[Agent] = &[
    Agent {
        id: "claude",
        label: "Claude Code",
        maker: "Anthropic",
        command: "claude",
    },
    Agent {
        id: "codex",
        label: "Codex",
        maker: "OpenAI",
        command: "codex",
    },
    Agent {
        id: "antigravity",
        label: "Antigravity",
        maker: "Google",
        command: "agy",
    },
    Agent {
        id: "gemini",
        label: "Gemini CLI",
        maker: "Google",
        command: "gemini",
    },
    Agent {
        id: "opencode",
        label: "OpenCode",
        maker: "SST",
        command: "opencode",
    },
    Agent {
        id: "cursor",
        label: "Cursor",
        maker: "Anysphere",
        command: "cursor-agent",
    },
    Agent {
        id: "copilot",
        label: "GitHub Copilot",
        maker: "GitHub",
        command: "copilot",
    },
    Agent {
        id: "goose",
        label: "Goose",
        maker: "Block",
        command: "goose",
    },
    Agent {
        id: "qwen",
        label: "Qwen Code",
        maker: "Alibaba",
        command: "qwen",
    },
    Agent {
        id: "kimi",
        label: "Kimi Code",
        maker: "Moonshot AI",
        command: "kimi",
    },
];

pub fn by_id(id: &str) -> Option<&'static Agent> {
    AGENTS.iter().find(|a| a.id == id)
}

/// The agent a mate's model runs on; Claude Code when it names none.
pub fn agent_of(model: Option<&str>) -> &'static Agent {
    let head = model.map(|m| m.split_once('/').map_or(m, |(a, _)| a));
    head.and_then(by_id).unwrap_or(&AGENTS[0])
}

/// Whether a mate's model runs on an agent other than Claude Code.
pub fn other_agent(model: Option<&str>) -> bool {
    let Some(m) = model else { return false };
    let head = m.split_once('/').map_or(m, |(a, _)| a);
    by_id(head).is_some_and(|a| a.id != "claude")
}

/// Checks a model as the owner typed it: a Claude alias or model id, an
/// agent (`codex`), or an agent and its model (`codex/gpt-5.5`).
pub fn check_model(m: &str) -> Result<String, String> {
    let model_ok = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-._[]:".contains(c))
    };
    let lower_ok =
        |s: &str| model_ok(s) && !s.chars().any(|c| c.is_ascii_uppercase()) && !s.contains(':');
    let ok = match m.split_once('/') {
        Some((agent, model)) => {
            by_id(agent).is_some_and(|a| a.id != "claude") && model_ok(model) && m.len() <= 80
        }
        None => lower_ok(m) && m.chars().next().is_some_and(|c| c.is_ascii_lowercase()),
    };
    if ok {
        Ok(m.to_owned())
    } else {
        Err(format!(
            "`{m}` isn't a model: use opus, sonnet, haiku, a model id, or an agent such as codex or codex/<model>"
        ))
    }
}

/// Folders installers put command-line tools in, beyond PATH.
fn search_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for d in [
        ".local/bin",
        ".bun/bin",
        ".npm-global/bin",
        ".opencode/bin",
        ".cargo/bin",
    ] {
        dirs.push(home.join(d));
    }
    dirs.push("/opt/homebrew/bin".into());
    dirs.push("/usr/local/bin".into());
    dirs
}

fn find(command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    dirs.iter().map(|d| d.join(command)).find(|p| {
        std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
}

/// Every agent, and whether it is installed on this Mac.
pub fn list(home: &Path, claude: &str) -> Vec<AgentView> {
    let dirs = search_dirs(home);
    AGENTS
        .iter()
        .map(|a| {
            let path = if a.id == "claude" && claude.contains('/') {
                Path::new(claude).exists().then(|| PathBuf::from(claude))
            } else {
                find(a.command, &dirs)
            };
            AgentView {
                id: a.id.into(),
                label: a.label.into(),
                maker: a.maker.into(),
                installed: path.is_some(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_name_their_agent() {
        for ok in [
            "opus",
            "claude-sonnet-4-5",
            "codex",
            "codex/gpt-5.5",
            "gemini/gemini-2.5-pro",
            "opencode/anthropic:claude",
        ] {
            assert!(check_model(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "Opus",
            "nope/gpt",
            "claude/opus",
            "codex/",
            "codex/a b",
            "/x",
            "codex/gpt/5",
        ] {
            assert!(check_model(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn lists_every_agent() {
        let l = list(Path::new("/nonexistent"), "/nonexistent/claude");
        assert_eq!(l.len(), AGENTS.len());
        assert!(!l[0].installed);
        assert!(other_agent(Some("codex/gpt-5.5")) && other_agent(Some("gemini")));
        assert!(!other_agent(Some("opus")) && !other_agent(None));
    }
}
