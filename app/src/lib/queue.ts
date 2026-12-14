// Actions on a message waiting behind a mate's running turn, shared by the
// bar's queue strip and a panel's queued row (#750). The endpoints are ttyld's.

import type { Bridge } from './bridge.ts'
import type { QueuedMessage } from './types.ts'
import { fromPath, type Pending } from './attach.ts'

type Api = Pick<Bridge, 'api'>

/** Send now stops the turn and sends it; Steer gives it to the running turn; Remove drops it. */
export function queueAction(bridge: Api, mateId: string, qid: string, how: 'now' | 'steer' | 'remove'): Promise<unknown> {
  if (how === 'remove') return bridge.api('DELETE', `/v1/mates/${mateId}/queue/${qid}`)
  return bridge.api('POST', `/v1/mates/${mateId}/queue/${qid}/${how}`)
}

/** Takes a queued message out of the queue and returns it, to edit. */
export const takeBack = (bridge: Api, mateId: string, qid: string): Promise<QueuedMessage> =>
  bridge.api<QueuedMessage>('DELETE', `/v1/mates/${mateId}/queue/${qid}`)

/** What a panel hands its line to edit: the mate's id, the text and the files that went with it. */
export const EDIT_EVENT = 'ttyl:edit-queued'
export type EditDetail = { id: string; text: string; attached: Pending[]; /** Set by the line that took it. */ taken?: boolean }

/**
 * Puts a taken-back message in the mate's panel line, ahead of what is already typed there.
 * `taken` is false when no line is mounted (an approval hides it): the caller keeps it in the draft.
 */
export function editInPanel(mateId: string, text: string, paths: string[] = []): { taken: boolean; detail: EditDetail } {
  const detail: EditDetail = { id: mateId, text, attached: paths.map(fromPath) }
  window.dispatchEvent(new CustomEvent<EditDetail>(EDIT_EVENT, { detail }))
  return { taken: !!detail.taken, detail }
}
