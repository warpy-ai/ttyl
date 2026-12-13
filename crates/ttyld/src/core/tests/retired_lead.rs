//! With Crew on, the router chat stands in for a lead that works no stage
//! (#578): the router skips it and the workspace view names it, and
//! turning Crew off brings it back.

use super::crew_queue::team_on;
use super::*;
use crate::core::router::{self, Routed};
use ttyl_api::api::{PatchWorkspace, RouteRule};

fn retired(f: &Fixture) -> Option<String> {
    crate::core::roster::retired_lead(&f.core.lock(), 1).map(|l| l.rec.id.clone())
}

fn routable(f: &Fixture) -> Vec<String> {
    router::routable(&f.core.lock(), 1)
        .iter()
        .map(|l| l.rec.id.clone())
        .collect()
}

fn crew(f: &Fixture, on: bool) {
    f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET crew = ?1 WHERE n = 1", [on as i64])
        .unwrap();
}

#[tokio::test]
async fn with_crew_on_a_lead_that_works_no_stage_is_retired_and_comes_back_when_it_is_off() {
    let f = fixture();
    let lead = in_ws(&f.core, "lead", None, 1);
    let pm = in_ws(&f.core, "pm", None, 1);
    // Crew off: the lead is the lead, and the router places with it.
    assert_eq!(retired(&f), None);
    assert_eq!(f.core.workspace(1).unwrap().retired_lead, None);
    assert_eq!(routable(&f), [lead.id.clone(), pm.id.clone()]);

    team_on(&f);
    assert_eq!(retired(&f), Some(lead.id.clone()));
    assert_eq!(
        f.core.workspace(1).unwrap().retired_lead,
        Some(lead.id.clone())
    );
    assert_eq!(routable(&f), std::slice::from_ref(&pm.id));
    // pm is the only mate the router places with now, so a routed
    // message goes straight to it, not to the lead.
    match f.core.route_now(1, "ship it", &[]).unwrap() {
        Routed::To(RouteRule::OnlyMate, id) => assert_eq!(id, pm.id),
        _ => panic!("expected pm as the only mate"),
    }

    crew(&f, false);
    assert_eq!(retired(&f), None);
    assert_eq!(f.core.workspace(1).unwrap().retired_lead, None);
    assert_eq!(routable(&f), [lead.id, pm.id]);
}

#[tokio::test]
async fn a_lead_that_works_a_stage_stays() {
    let f = fixture();
    let lead = in_ws(&f.core, "lead", None, 1);
    let pm = in_ws(&f.core, "pm", None, 1);
    team_on(&f);
    assert_eq!(retired(&f), Some(lead.id.clone()));
    // The owner picks pm to lead: pm works triage, so nobody is retired.
    f.core
        .patch_workspace(
            1,
            PatchWorkspace {
                lead: Some(Some(pm.id.clone())),
            },
        )
        .unwrap();
    assert_eq!(retired(&f), None);
    assert_eq!(routable(&f), [lead.id, pm.id]);
}
