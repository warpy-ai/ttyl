// A call's mode (views/Call.tsx): `@call`, or `@unhinged`, where the mates
// roast you while they answer. What you send in an `@unhinged` call goes
// with that tone (`SendMessage.tone`); ttyld hands its note to each mate's
// agent ahead of your words, the same for Claude, Codex and ACP mates, and
// keeps your message as you wrote it. The roast ends the moment the call
// goes back to `@call` or ends.

import type { Tone } from './types.ts'

export type CallMode = 'call' | 'unhinged'

/** The tone what you send goes with while call `mode` is on (null: no call). */
export function callTone(mode: CallMode | null): Tone | undefined {
  return mode === 'unhinged' ? 'unhinged' : undefined
}
