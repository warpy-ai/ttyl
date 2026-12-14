import { expect, test } from 'bun:test'
import { isGitPush } from '../src/tools.ts'

// A worker whose claim was taken away must not push (#561, #657); the hooks
// of every agent use this one check.
test('isGitPush finds a push however it is spelled', () => {
  for (const c of ['git push', 'git push origin HEAD', 'git -C repo push -u origin x', 'cd a && git push --force-with-lease']) expect(isGitPush(c)).toBe(true)
})

test('isGitPush leaves other commands and non-commands alone', () => {
  for (const c of ['git status', 'git log --oneline', 'echo pushing', 'git pull', '', undefined, 42, null]) expect(isGitPush(c)).toBe(false)
})
