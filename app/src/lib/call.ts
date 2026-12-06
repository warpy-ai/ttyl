// A call's mode (views/Call.tsx): `@call`, or `@unhinged`, where the mates
// roast you while they answer. The tone rides on each message you send in
// the call, so it works the same for Claude, Codex and ACP mates and ends
// the moment the call goes back to `@call` or ends.

export type CallMode = 'call' | 'unhinged'

export const UNHINGED_NOTE =
  '(Call tone: @unhinged. The owner switched this call to roast mode. Answer what they asked and do the work as well as ever, ' +
  'but roast them while you do it: playful, dry and short, about how they run this project (vague asks, scope creep, PRs left open). ' +
  'Never cruel, nothing outside the work. This holds only for messages that carry this note.)'

/** The text a mate gets for what you send while call `mode` is on (null: no call). */
export function callText(text: string, mode: CallMode | null): string {
  return mode === 'unhinged' && text.trim() ? `${UNHINGED_NOTE}\n\n${text}` : text
}
