// The first post's conversation replay: a backlog session goes to a mate, the
// mate waits until its own transcript is quiet, and the owner moves a session
// to another mate. It reuses Replay (replay.tsx); the mates and lines are a
// made-up sample.

import { t } from '@/i18n.ts'
import { Replay, type Scene } from './replay.tsx'

export function AssignReplay() {
  const mates = [
    { n: 1, name: 'ui', tint: 'var(--tint-1)' },
    { n: 2, name: 'daemon', tint: 'var(--tint-2)' },
  ]
  const scenes: Scene[] = [
    {
      title: t('pick up a session'),
      mates,
      steps: [
        { kind: 'status', mate: 2, status: 'running' },
        { kind: 'say', mate: 2, text: t('Running the migration tests.') },
        { kind: 'note', text: t('you drag “migrate the sessions table” from the backlog onto daemon') },
        { kind: 'say', mate: 2, text: t('Got it. I’ll move in as soon as these tests finish.') },
        { kind: 'pause', ms: 700 },
        { kind: 'status', mate: 2, status: 'waiting' },
        { kind: 'say', mate: 2, text: t('Wrapped up my session. Opening the new one: 41 messages, last touched Monday.') },
      ],
    },
    {
      title: t('wait for a quiet transcript'),
      mates,
      steps: [
        { kind: 'note', text: t('the session was started in Claude Code, outside ttyl') },
        { kind: 'status', mate: 2, status: 'waiting' },
        { kind: 'say', mate: 2, text: t('That transcript changed 4 minutes ago. I’ll wait until it has been quiet for 10, so we never write to it at the same time.') },
        { kind: 'note', text: t('ten quiet minutes later') },
        { kind: 'status', mate: 2, status: 'running' },
        { kind: 'say', mate: 2, text: t('Quiet now. Resuming the real conversation, in the folder it ran in.') },
      ],
    },
    {
      title: t('give it to someone else'),
      mates,
      steps: [
        { kind: 'note', text: t('you move “migrate the sessions table” from daemon to ui') },
        { kind: 'status', mate: 2, status: 'running' },
        { kind: 'say', mate: 2, text: t('Wrapping up before I hand it over. The outcome goes in my journal.') },
        { kind: 'status', mate: 2, status: 'waiting' },
        { kind: 'status', mate: 1, status: 'running' },
        { kind: 'say', mate: 1, text: t('Received “migrate the sessions table” with its whole history. Reading it now.') },
      ],
    },
  ]
  return <Replay label={t('sessions change hands')} scenes={scenes} />
}
