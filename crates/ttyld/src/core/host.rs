//! `GET /v1/host` (docs/HOSTS.md, "API changes"): this ttyld as a host,
//! from the machine's counters (crate::host), the agents' sign-in checks
//! and the mates open here.

use super::*;
use ttyl_api::api::HostView;

impl Core {
    /// This host's status. Runs commands (the counters, and the agents'
    /// status commands at most every [`crate::host::AGENTS_TTL`]): call it
    /// off the async threads.
    pub fn host(&self) -> HostView {
        let (mates, mates_working) = {
            let inner = self.lock();
            let open: Vec<_> = inner.live.values().filter(|l| !l.closing).collect();
            // In a turn, including one stalled or waiting on an ask.
            let working = open
                .iter()
                .filter(|l| {
                    matches!(
                        l.derived.status,
                        Status::Running | Status::Stalled | Status::Ask
                    )
                })
                .count();
            (open.len() as u32, working as u32)
        };
        crate::host::view(crate::host::Parts {
            name: crate::util::host_name(),
            sys: crate::host::sample(),
            agents: crate::host::agents(&self.host_agent_checks(), &self.usage()),
            mates,
            mates_working,
            settings: crate::host::Settings::load(&self.cfg.data_dir),
        })
    }

    /// `PATCH /v1/host`: the mode and maximum mates, from the owner or
    /// the hub (docs/HOSTS.md).
    pub fn set_host_settings(&self, req: ttyl_api::api::PatchHostSettings) -> Result<()> {
        let mut s = crate::host::Settings::load(&self.cfg.data_dir);
        if let Some(m) = req.mode {
            s.mode = m;
        }
        if let Some(n) = req.max_mates {
            if n == 0 {
                return Err(CoreError::BadRequest("max_mates must be at least 1".into()));
            }
            s.max_mates = n;
        }
        s.save(&self.cfg.data_dir)
            .map_err(|e| CoreError::Internal(e.into()))
    }

    fn host_agent_checks(&self) -> Vec<ttyl_setup::AgentCheck> {
        {
            let cache = self.host_agents.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((at, checks)) = cache.as_ref() {
                if at.elapsed() < crate::host::AGENTS_TTL {
                    return checks.clone();
                }
            }
        }
        let checks = ttyl_setup::check_coding_agents(&ttyl_setup::Env::current());
        *self.host_agents.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((std::time::Instant::now(), checks.clone()));
        checks
    }

    /// Puts agent checks in the cache, so tests never run the agents.
    #[cfg(test)]
    pub(crate) fn seed_host_agents(&self, checks: Vec<ttyl_setup::AgentCheck>) {
        *self.host_agents.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((std::time::Instant::now(), checks));
    }
}
