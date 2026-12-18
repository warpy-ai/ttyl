// Chat with, switched from the keyboard (Mod+Shift+0, R6): Mates and router
// or Router only for one workspace. Router only needs Crew, so switching to
// it turns Crew on, as the New workspace form does.

import type { Bridge } from './bridge.ts'
import type { ChatWith, PutWorkspace, WorkspaceView } from './types.ts'

/** The mode the key switches to. */
export const otherChatWith = (w: Pick<WorkspaceView, 'chat_with'> | undefined): ChatWith => (w?.chat_with === 'router' ? 'mates' : 'router')

/** What the key saves: the other mode, and Crew on when it is Router only. */
export const chatWithBody = (w: Pick<WorkspaceView, 'chat_with' | 'crew'>): PutWorkspace => {
  const chat_with = otherChatWith(w)
  return chat_with === 'router' && !w.crew ? { chat_with, crew: true } : { chat_with }
}

export async function toggleChatWith(bridge: Pick<Bridge, 'api'>, workspace: number, w: WorkspaceView | undefined): Promise<void> {
  if (!w) return
  await bridge.api('PUT', `/v1/workspaces/${workspace}`, chatWithBody(w))
}
