// Frames exchanged with ttyld over the hub WebSocket. Mirrors
// crates/ttyl-api/src/channel.rs; keep the two in step.

export const PROTOCOL_VERSION = 1

export type ChannelState = 'working' | 'blocked' | 'done'
export type Behavior = 'allow' | 'deny' | 'always'
export type EventKind = 'chat' | 'routine' | 'system' | 'handoff'

export type ChannelFrame =
  | { type: 'hello'; mate_id: string; secret: string; version: number; daemon_pid?: number }
  | { type: 'reply'; req: number; text: string; msg_id?: string; options?: string[]; speak?: string }
  | { type: 'set_status'; req: number; state: ChannelState; note?: string; emoji?: string }
  | { type: 'pass'; req: number; msg_id: string; reason?: string }
  | { type: 'suggest_name'; req: number; name: string }
  | { type: 'send_file'; req: number; name: string; data_b64: string }
  | { type: 'artifact'; req: number; path: string; title?: string; data_b64: string }
  | { type: 'preview'; req: number; name: string; data_b64: string; theme?: Theme }
  | { type: 'notify'; req: number; title?: string; body: string }
  | { type: 'show_box'; req: number; mate?: string }
  | { type: 'studio'; req: number; open?: string; note?: string }
  | { type: 'read_box'; req: number; mate: string; limit?: number; session?: string }
  | { type: 'crew'; req: number }
  | { type: 'recall'; req: number; query: string; scope?: RecallScope }
  | { type: 'consult'; req: number; mate: string; question: string }
  | { type: 'handoff'; req: number; to: string; task: string; context?: string; needs?: string[]; keep?: boolean; epoch?: number; cwd?: string }
  | { type: 'wait'; req: number; needs?: string[]; minutes?: number; note?: string; epoch?: number }
  | { type: 'request_merge'; req: number; pr: string; summary: string; epoch?: number }
  | { type: 'next'; req: number; epoch?: number }
  | { type: 'delegate'; req: number; epoch?: number; assignments: CrewAssignment[] }
  | { type: 'feed'; req: number; why?: boolean }
  | { type: 'complete'; req: number; epoch?: number; note?: string; outcome?: 'done' | 'failed' | 'blocked' }
  | { type: 'start_branch'; req: number; name: string }
  | { type: 'build_slot'; req: number; action: 'acquire' | 'release'; command?: string; token?: string }
  | { type: 'browser'; req: number; call: BrowserCall }
  | { type: 'call'; req: number; call: CallAction }
  | {
      type: 'search'
      req: number
      id: string
      query: string
      status: 'searching' | 'done'
      sources?: { title: string; url: string }[]
    }
  | {
      type: 'permission_request'
      request_id: string
      tool_name: string
      description: string
      input_preview: string
      folder?: string
      changes?: string
      reaches?: string
    }
  | { type: 'rate_limit'; req: number; kind?: string; status: string; utilization?: number; resets_at?: number }

/** A file, folder or image the owner sent; `content` lists its path too. */
export interface Attachment {
  name: string
  path: string
  kind: 'image' | 'file' | 'folder'
  size: number
}

export interface EventMeta {
  mate_id: string
  msg_id: string
  kind: EventKind
  sender: string
  group?: string
  recipients?: string
  /** A handoff's sender, e.g. `#1 pm`. */
  from?: string
  /** The run (chain of handoffs) the message belongs to. */
  run?: string
  /** The epoch of the claim this message hands over (#561), sent back with tool calls. */
  epoch?: string
}

export type Theme = 'light' | 'dark'

/**
 * One call on the workspace's shared browser (ttyld's browser.rs). `tab`
 * left out is the caller's latest open tab.
 */
export type BrowserCall =
  | { action: 'tabs' }
  | { action: 'open'; url: string }
  | { action: 'navigate'; tab?: string; url: string }
  | { action: 'go'; tab?: string; to: 'back' | 'forward' | 'reload' }
  | { action: 'snapshot'; tab?: string }
  | {
      action: 'act'
      tab?: string
      kind: 'click' | 'hover' | 'type' | 'press' | 'select' | 'scroll'
      ref?: string
      text?: string
    }
  | { action: 'screenshot'; tab?: string; full_page?: boolean }
  | { action: 'console'; tab?: string }
  | { action: 'evaluate'; tab?: string; expression: string }
  | { action: 'wait_for'; tab?: string; text: string; timeout_ms?: number }
  | { action: 'close'; tab?: string }
  | { action: 'marks'; tab?: string }
  | { action: 'mark'; tab?: string; kind: BrowserMark; ref?: string; points?: [number, number][]; text?: string }
  | { action: 'reply'; id: number; text?: string; resolve?: boolean }

/** What a mate or the person leaves on a page in the shared browser. */
export type BrowserMark = 'comment' | 'note' | 'stroke' | 'box' | 'circle' | 'arrow' | 'text' | 'artboard'

/** A place on the call's whiteboard or shared screen, as fractions (0 to 1) of its width and height. */
export interface CallPt {
  x: number
  y: number
}

/** What a mate does to the call it is in (ttyld's core/call.rs). */
export type CallAction =
  | { action: 'look' }
  | { action: 'note'; at: CallPt; text: string; title?: string }
  | { action: 'arrow'; from: CallPt; to: CallPt }
  | { action: 'point'; on: 'board' | 'screen'; at: CallPt; label?: string }

/** What a call action did, with each shared feed's latest frame (JPEG) when it looked. */
export interface CallAnswer {
  text: string
  jpegs?: string[]
}

/** What a browser call did, with a PNG when it took one. */
export interface BrowserAnswer {
  text: string
  png_b64?: string
}

/**
 * What a `preview` saw (ttyld's `PreviewAnswer`): the page as the Mac's frame
 * draws it and its console, or why this machine can't render one.
 */
export type PreviewAnswer =
  | {
      png_b64: string
      width: number
      height: number
      content_height: number
      clipped: boolean
      timed_out: boolean
      ms: number
      console: ConsoleEntry[]
      /** The grants the page's bridge calls need, which the app asks the person for. */
      grants?: ArtifactGrant[]
    }
  | { unavailable: string }

/** What a page may do through the app's bridge: message its mate, or keep state. */
export type ArtifactGrant = 'message' | 'state'

export interface ConsoleEntry {
  /** `bridge`: a call to the app's bridge that the app would refuse. */
  kind: 'exception' | 'console' | 'rejection' | 'csp' | 'resource' | 'navigation' | 'bridge'
  level: 'error' | 'warn'
  message: string
  /** In the mate's file; absent for a diagram. */
  line?: number
  column?: number
  directive?: string
  blocked?: string
  /** Learned from a second load with the origin opened up (the real frame says "Script error."). */
  diagnose?: boolean
}

/** The artifact version a publish made, or the latest one when the file had not changed. */
export interface ArtifactAck {
  id: string
  version: number
  title: string
}

export type DaemonFrame =
  | { type: 'welcome'; mate_id: string; model_generation?: number }
  | { type: 'event'; content: string; meta: EventMeta; attachments?: Attachment[] }
  | { type: 'permission_verdict'; request_id: string; behavior: Behavior }
  /** The mate's effort level and permission mode: on welcome and on change. */
  | { type: 'settings'; effort?: string | null; permission_mode: PermissionMode }
  /**
   * End the running turn. With `keep_background` (a send now, a wrap-up out
   * of time) the commands the agent left running keep running and their
   * endings still start a turn; without it (the owner's stop) they stop.
   */
  | { type: 'stop'; keep_background?: boolean }
  /** Drop a message still waiting behind the running turn. */
  | { type: 'unqueue'; msg_id: string }
  /** Move a waiting message to the front and stop the running turn. */
  | { type: 'send_now'; msg_id: string }
  /** Hand a message to the running turn, which takes it in as it goes. */
  | { type: 'steer'; msg_id: string }
  /** Stop one of the mate's subagents (its task id). */
  | { type: 'stop_subagent'; task_id: string }
  /** The mate's claim was taken away: block `git push` until a new claim's event (#657). */
  | { type: 'claim_lost'; epoch?: number }
  /** The claim held now, sent on connect so a restarted worker learns its epoch (#910). */
  | { type: 'claim'; epoch: number }
  /**
   * Compact the conversation now, while its prompt cache is warm: a turn of
   * its own, behind any running one, with no reply. A `turn_usage` with
   * `compaction` answers it. An agent that can't compact ignores it.
   */
  | { type: 'compact' }
  /** `artifact` is set on the ack of an artifact publish. */
  | { type: 'ack'; req: number; ok: boolean; error?: string; artifact?: ArtifactAck }
  /** A successful ack carrying text back to the tool (read_box, recall, consult). */
  | { type: 'answer'; req: number; text: string }
  /** What a preview rendered; a failure is an ack. */
  | { type: 'preview'; req: number; answer: PreviewAnswer }
  /** What a browser call did; a refusal is an ack. */
  | { type: 'browser'; req: number; text: string; png_b64?: string }
  /** What a call action did; a refusal is an ack. */
  | { type: 'call'; req: number; text: string; jpegs?: string[] }

/** What a recall searches: each takes in the one before it. */
export type RecallScope = 'mine' | 'project' | 'team'

/** What a mate may do without asking (ttyld's `PermissionMode`). */
export type PermissionMode = 'ask' | 'accept_edits' | 'plan' | 'auto'

/** The owner's controls over the running turn, its queue and its settings. */
export type Control = Extract<DaemonFrame, { type: 'stop' | 'unqueue' | 'send_now' | 'steer' | 'settings' | 'stop_subagent' | 'compact' }>

/** Frames that get an ack, without the `req` the hub client adds. */
export type Request =
  | { type: 'reply'; text: string; msg_id?: string; options?: string[]; speak?: string }
  | { type: 'set_status'; state: ChannelState; note?: string; emoji?: string }
  | { type: 'pass'; msg_id: string; reason?: string }
  | { type: 'suggest_name'; name: string }
  | { type: 'send_file'; name: string; data_b64: string }
  /** `path` is absolute and resolved: it names the artifact across versions. */
  | { type: 'artifact'; path: string; title?: string; data_b64: string }
  /** Renders a page or a diagram as the Mac's frame would; `name`'s extension says which. */
  | { type: 'preview'; name: string; data_b64: string; theme?: Theme }
  | { type: 'notify'; title?: string; body: string }
  | { type: 'show_box'; mate?: string }
  /** The games in the mate's folders, or one thing in them opened in its Studio tab (site/src/docs/content/studio.md). */
  | { type: 'studio'; open?: string; note?: string }
  | { type: 'read_box'; mate: string; limit?: number; session?: string }
  /** Reads the crew map and who works each stage now (docs/crew.md). */
  | { type: 'crew' }
  /** Searches what mates know, in the mate's project (docs/PROJECTS-PHASE-3.md, 3.5). */
  | { type: 'recall'; query: string; scope?: RecallScope }
  /**
   * Asks another mate in the project a question (docs/PROJECTS-PHASE-4.md,
   * 4.8): ttyld answers from what it knows, never with a turn in its box.
   */
  | { type: 'consult'; mate: string; question: string }
  /** `keep`: the sender goes on with its own task after this one. */
  | { type: 'handoff'; to: string; task: string; context?: string; needs?: string[]; keep?: boolean }
  /** The task held waits until `needs` ended or for `minutes`; the mate is free meanwhile. */
  | { type: 'wait'; needs?: string[]; minutes?: number; note?: string }
  | { type: 'request_merge'; pr: string; summary: string }
  /** Done with the claimed stage without handing off (#561). */
  | { type: 'next' }
  | { type: 'delegate'; assignments: CrewAssignment[] }
  /** What the Crew Feed held for this mate (#667). */
  | { type: 'feed'; why?: boolean }
  | { type: 'complete'; note?: string; outcome?: 'done' | 'failed' | 'blocked' }
  /** One branch across every worktree the mate has. */
  | { type: 'start_branch'; name: string }
  /** A machine-wide slot for a heavy build (#825): `granted:<token>` or `wait:<running>/<most>`. */
  | { type: 'build_slot'; action: 'acquire' | 'release'; command?: string; token?: string }
  /** Drives the workspace's shared browser. */
  | { type: 'browser'; call: BrowserCall }
  /** Looks at or marks the call in the mate's workspace. */
  | { type: 'call'; call: CallAction }
  /** Helpers: mates of their own that take part of this mate's work. */
  | { type: 'start_helper'; task: string; name?: string; model?: string; agent_type?: string }
  | { type: 'message_helper'; helper: string; text: string }
  | { type: 'close_helper'; helper: string }
  /** The messages waiting behind the running turn, and any dropped on request. */
  | { type: 'queue'; waiting: string[]; dropped?: string[] }
  /** The slash commands the session can run, without the slash. */
  | { type: 'commands'; names: string[] }
  /**
   * The permission mode the agent really runs in, in ttyl's terms (`null`
   * when none of its modes is one of ttyl's): sent once its session is up
   * and after each switch, so the chip never claims one the agent isn't in.
   */
  | { type: 'mode_applied'; mode: PermissionMode | null }
  /** The model id the session reported at init (`claude-opus-5-5`), for the footer. */
  | { type: 'model_applied'; model: string | null }
  | { type: 'model_dispatch'; msg_id: string; waiting: string[] }
  | { type: 'model_access_denied'; msg_id: string; waiting: string[] }
  /** That turn failed because its agent isn't signed in; the app offers the sign-in. */
  | { type: 'signed_out'; msg_id: string }
  /**
   * An id of the agent's own the worker made or took up: Claude's session,
   * Codex's thread or an ACP session. ttyld keeps it, so an import never
   * takes ttyl's own sessions for the owner's.
   */
  | { type: 'native_id'; agent: string; id: string }
  /** Claude Code's plan usage changed (the SDK's `rate_limit_event`), as it came. */
  | { type: 'rate_limit'; kind?: string; status: string; utilization?: number; resets_at?: number }
  /**
   * What a turn's model requests read and wrote, when the turn ends: the
   * conversation's size after it (`context`) and how long the agent's
   * prompt cache keeps it (`cache_ttl_ms`), when the agent says. ttyld
   * compacts a long idle conversation before that cache lapses. `cost_usd`
   * is what the turn cost in dollars, when the agent says: the daily budget's input (#825).
   */
  | ({ type: 'turn_usage'; context?: number; cache_ttl_ms?: number; compaction?: 'done' | 'failed'; cost_usd?: number } & TurnTokens)
  /** A web search the mate ran; sent again with the same id when it ends. */
  | { type: 'search'; id: string; query: string; status: 'searching' | 'done'; sources?: { title: string; url: string }[] }
  /**
   * The running turn, live (src/activity.ts): `turn` is the owner message it
   * answers. The first frame of a turn has neither entries nor draft; then
   * `entries` add steps, `updates` change earlier ones by id, `draft` replaces the text being written
   * (null clears it), `plan` replaces the turn's plan, and `done` ends the turn.
   */
  | { type: 'activity'; turn: string; entries?: SubagentEntry[]; updates?: StepUpdate[]; draft?: ActivityDraft | null; plan?: PlanItem[]; done?: boolean; queued_at?: number }
  /**
   * What a running step (a tool call, by its id) printed since the last
   * frame. ttyld keeps a tail per step for whoever opens it; it never goes on
   * the event stream.
   */
  | { type: 'step_output'; id: string; chunk: string }
  /**
   * A tool call's input as the model writes it (src/step-input.ts, #839):
   * `append` is what `field` gained since the last frame, `path` the file
   * the call is for once it is known; `field: 'path'` is that alone. `end`
   * comes once, when the call's result came or the turn stopped before it.
   */
  | { type: 'step_input'; id: string; tool: string; path?: string; field: string; append: string; end?: 'done' | 'failed' }
  /**
   * A tool call is running (src/busy.ts): sent every minute while one is
   * open, `tool` the oldest open one, `since` when it started (Unix ms),
   * `working` whether its processes used CPU since the last beat. `tool:
   * null` once none is open. ttyld's watchdog doesn't count a beat as a
   * sign of life, only a working tool as a reason to wait.
   */
  | { type: 'busy'; tool: string | null; since: number | null; working: boolean }
  /**
   * The background commands the agent left running when a turn ended, as a
   * whole list that replaces the last one (src/background.ts), and the
   * `background_done` events turns have since taken up. Sent at the end of
   * a turn, and again after a reconnect while any runs.
   */
  | { type: 'background'; running: BackgroundCommand[]; answered?: string[] }
  /**
   * One of those commands ended: `text` goes in the box as a system event
   * under `msg_id`, which the worker made, so sending it again changes
   * nothing. The worker holds the event itself and starts its turn.
   */
  | { type: 'background_done'; msg_id: string; id: string; text: string }
  /**
   * One of Claude Code's subagents: sent when it starts and on each change,
   * with only the fields that changed. `entries` add to its transcript.
   */
  | {
      type: 'subagent'
      id: string
      status?: SubagentStatus
      description?: string
      /** The subagent type, e.g. `general-purpose` or a plugin's agent. */
      agent_type?: string
      /** The name the Agent call gave it, which SendMessage reaches it by. */
      name?: string
      prompt?: string
      background?: boolean
      /** The subagent that started this one. */
      parent?: string
      tokens?: number
      tool_uses?: number
      duration_ms?: number
      last_tool?: string
      /** A one-line progress summary. */
      summary?: string
      /** Its final report, or why it failed. */
      result?: string
      started_at?: number
      ended_at?: number
      entries?: SubagentEntry[]
    }

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'stopped'

/** What one turn's model requests read and wrote, in tokens. */
export interface TurnTokens {
  /** Input read fresh: neither from the prompt cache nor written to it. */
  input: number
  cache_read: number
  /** Input written to the prompt cache: fresh too, and Claude bills it above plain input. */
  cache_write: number
  output: number
}

/** A command the agent runs in the background, which outlived the turn that started it. */
export interface BackgroundCommand {
  /** The agent's own id for it: Claude Code's task id, Codex's item id. */
  id: string
  /** The command line, as the agent ran it. */
  command: string
  /** When it started (Unix ms). */
  started_at: number
}

/** One line of a subagent's transcript. */
export interface SubagentEntry {
  kind: 'text' | 'tool' | 'error' | 'thinking'
  text: string
  /** Unix milliseconds. */
  at: number
  /** A tool step's call id, which later updates and its output name. */
  id?: string
  status?: StepStatus
  /** A command's exit code, once it exited. */
  exit_code?: number
  /** Unix milliseconds, once the step finished. */
  ended_at?: number
  /** What a tool step does, when its agent says so. Without it the app reads the kind off `text`. */
  tool_kind?: ToolKind
  /** A command step's whole command line. */
  input?: string
  /** What a command step printed, stdout and stderr as its agent gives them, once the call ended. */
  output?: string
  /** An edit step's change, capped: what the inline diff card shows (#840). */
  edit?: StepEdit
}

/** One replaced piece of a file: `old` is empty for text written whole. */
export interface EditPair {
  old: string
  new: string
}

/** What an edit step changed, as far as it fits the caps (src/edit-diff.ts). */
export interface StepEdit {
  /** The call wrote the whole file (`Write`): its one pair has no `old`. */
  write?: boolean
  edits: EditPair[]
  /** Edits left out, or text cut, to fit. */
  cut?: boolean
}

/** What a tool step does, in ttyl's words. */
export type ToolKind = 'run' | 'read' | 'edit' | 'search' | 'fetch'

/** Where a tool step stands. */
export type StepStatus = 'running' | 'done' | 'failed'

/** What changed about an earlier step of the running turn, found by `id`. */
export interface StepUpdate {
  id: string
  status?: StepStatus
  exit_code?: number
  ended_at?: number
  /** What a command step printed, sent when its call ends. */
  output?: string
  /** The step's line, once the call's whole input is known (it went out as the tool's name). */
  text?: string
  /** A command step's whole command, with `text`. */
  input?: string
  /** An edit step's change, once its call's whole input is known (#840). */
  edit?: StepEdit
}

/** One item of the plan an agent keeps for its turn: a Claude todo, a Codex plan step, an ACP plan entry. */
export interface PlanItem {
  text: string
  state: PlanState
}

export type PlanState = 'todo' | 'running' | 'done'

/** The text or thinking a mate is writing right now, as it streams. */
export interface ActivityDraft {
  kind: 'text' | 'thinking'
  text: string
}

/** Senders the channel accepts events from. Anything else is dropped. */
export const TRUSTED_SENDERS = new Set(['owner', 'ttyld', 'mate'])

interface CrewAssignment {
  task_id?: string
  instructions: string
}
