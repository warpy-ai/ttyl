//! The `browser_*` tools: a mate's call on its workspace's shared browser
//! (browser.rs), run off the hub's reader.

use ttyl_api::channel::{BrowserCall, DaemonFrame};

use super::{sessions, Core};
use crate::browser::Caller;

impl Core {
    /// Every workspace's shared browser, for the app's browser panel.
    pub fn browsers(&self) -> &crate::browser::Browsers {
        &self.browsers
    }

    /// The person's comment or reply in the browser panel, for the mates
    /// on that page.
    pub(super) fn tell_from_browser(&self, to: &[String], text: &str) {
        let mut inner = self.lock();
        for id in to {
            if inner.live.get(id).is_some_and(|l| !l.closing) {
                if let Err(e) = self.deliver_from(&mut inner, id, "browser", text) {
                    tracing::warn!(mate = %id, "could not pass on a browser comment: {e}");
                }
            }
        }
    }

    /// Answers a mate's browser call; `None` when `conn` is no longer its channel.
    pub async fn on_browser(
        &self,
        mate_id: &str,
        conn: u64,
        req: u64,
        call: BrowserCall,
    ) -> Option<DaemonFrame> {
        self.touch_channel(mate_id, conn)?;
        let (ws, label) = {
            let inner = self.lock();
            let label = inner.live.get(mate_id)?.label();
            let ws = sessions::workspace_of(&inner.db, mate_id).ok().flatten()?;
            (ws, label)
        };
        let caller = Caller {
            id: mate_id.to_owned(),
            label,
        };
        Some(match self.browsers.call(ws, &caller, call).await {
            Ok(a) => DaemonFrame::Browser {
                req,
                text: a.text,
                png_b64: a.png_b64,
            },
            Err(e) => DaemonFrame::Ack {
                req,
                ok: false,
                error: Some(e),
                artifact: None,
            },
        })
    }
}
