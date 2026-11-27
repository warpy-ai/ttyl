// The demo's pull requests for the side panel's PR tab (components/PullTab.tsx),
// so the tab can be tried and screenshotted without GitHub.

import type { IssueDetail, PullDetail } from './types.ts'

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

const PATCH_STORE = `@@ -38,9 +38,17 @@ export function useMates(bridge: Bridge) {
   const [mates, setMates] = useState<MateView[]>([])
   useEffect(() => bridge.onMates(setMates), [bridge])
-  return mates
+  // A mate whose pull request merged settles on its own.
+  const settled = mates.filter((m) => m.prs?.some((p) => p.state === 'merged'))
+  useEffect(() => {
+    for (const m of settled) {
+      if (m.settled_since) continue
+      void bridge.api('PATCH', \`/v1/mates/\${m.id}\`, { settle: true })
+    }
+  }, [settled.map((m) => m.id).join(' ')])
+  return mates
 }
 
 export function useMessages(bridge: Bridge, id: string) {`

const PATCH_PRS = `@@ -0,0 +1,14 @@
+//! Settles a mate when the pull request it opened merges.
+
+use ttyl_api::api::PrState;
+
+pub async fn poll(core: &Core) -> anyhow::Result<()> {
+    for pr in core.open_prs()? {
+        match core.github()?.pull_state(&pr.repo, pr.number, pr.etag.as_deref()).await {
+            PullCheck::Now { state: PrState::Merged, .. } => core.settle(&pr.mate_id)?,
+            PullCheck::Now { state, etag, .. } => core.set_pr(&pr, state, etag)?,
+            _ => {}
+        }
+    }
+    Ok(())
+}`

const PATCH_TEST = `@@ -210,6 +210,12 @@ async fn settles_on_merge() {
     let pr = core.link_pr(&mate, "o/r", 7).unwrap();
-    assert_eq!(pr.state, PrState::Open);
+    assert_eq!(pr.state, PrState::Open);
+    gh.merge("o/r", 7);
+    poll(&core).await.unwrap();
+    let m = core.mate(&mate).unwrap();
+    assert!(m.settled_since.is_some());
+    assert_eq!(m.status, Status::Waiting);
 }`

export function demoPull(repo: string, n: number): PullDetail | null {
  if (n === 404 || n === 12) return null
  const merged = n === 71
  return {
    repo,
    number: n,
    url: `https://github.com/${repo}/pull/${n}`,
    title: merged ? 'Inbox: Needs you, Working, Later, Settled' : 'Settle a mate when its pull request merges',
    body: merged
      ? 'Adds the inbox stack (⌘0) and the pill island.'
      : [
          '## What',
          '',
          'A mate that opened a PR settles on its own once the PR **merges**.',
          '',
          '| Change | Files |',
          '|---|---|',
          '| Poll GitHub with an ETag, so an unchanged PR costs nothing | `core/prs.rs` |',
          '| PR chips in the box header, coloured by state (`open \\| merged`) | `views/Box.tsx` |',
          '| `mate_prs` table | migration `0042` |',
          '',
          '> [!NOTE]',
          '> Closed without merging leaves the mate as it was.',
          '',
          '## Testing',
          '',
          '- [x] `cargo test -p ttyld prs::`',
          '- [x] `bun test src`',
          '- [ ] Try it on a real repository',
          '',
          '```diff',
          '- assert_eq!(m.status, Status::Running);',
          '+ assert_eq!(m.status, Status::Waiting);',
          '```',
        ].join('\n'),
    state: merged ? 'merged' : 'open',
    author: 'ttyl-codes[bot]',
    head: merged ? 'claude/inbox' : 'claude/settle-on-merge',
    base: 'main',
    head_sha: 'a1b2c3d',
    created_at: minutesAgo(180),
    updated_at: minutesAgo(12),
    additions: 214,
    deletions: 31,
    changed_files: 3,
    commits: 4,
    mergeable: true,
    mergeable_state: merged ? 'clean' : 'unstable',
    checks: merged
      ? [{ name: 'test (macos)', status: 'completed', conclusion: 'success' }]
      : [
          { name: 'test (macos)', status: 'completed', conclusion: 'failure', url: 'https://github.com/warpy-ai/clippy/actions' },
          { name: 'clippy', status: 'in_progress' },
          { name: 'typecheck', status: 'completed', conclusion: 'success' },
          { name: 'Vercel – site', status: 'completed', conclusion: 'success' },
        ],
    files: [
      { path: 'app/src/lib/store.ts', status: 'modified', additions: 9, deletions: 1, patch: PATCH_STORE },
      { path: 'crates/ttyld/src/core/prs.rs', status: 'added', additions: 14, deletions: 0, patch: PATCH_PRS },
      { path: 'crates/ttyld/src/core/tests.rs', status: 'modified', additions: 6, deletions: 1, patch: PATCH_TEST },
    ],
    timeline: [
      { kind: 'review', author: 'reviewer', state: 'changes_requested', body: 'The poll runs for every PR on every tick. Can it skip merged ones?', created_at: minutesAgo(95) },
      { kind: 'line', author: 'reviewer', path: 'crates/ttyld/src/core/prs.rs', line: 8, body: 'Keep the `etag` even when the state is unchanged.', created_at: minutesAgo(94) },
      { kind: 'comment', author: 'lucas', body: 'Looks right to me once #76 skips merged PRs.', created_at: minutesAgo(40) },
    ],
    can_act: true,
  }
}

export function demoIssue(repo: string, n: number): IssueDetail | null {
  if (n !== 12) return null
  return {
    repo,
    number: n,
    url: `https://github.com/${repo}/issues/${n}`,
    title: 'Tray icon vanishes after the Mac sleeps',
    body: 'After waking from sleep the menu bar icon is gone until ttyl restarts.\n\nSeen on macOS 26.1 with two screens. `ttyld` keeps running.',
    state: 'open',
    state_reason: null,
    author: 'lucas',
    labels: ['bug', 'macOS'],
    assignees: [],
    created_at: minutesAgo(60 * 26),
    updated_at: minutesAgo(30),
    comments: [{ kind: 'comment', author: 'reviewer', body: 'Same here. It comes back if you open Settings.', created_at: minutesAgo(30) }],
    can_act: true,
  }
}
