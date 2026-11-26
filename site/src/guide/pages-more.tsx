// Guide pages for what shipped after the layout guides: the input bar,
// commands and models, the inbox, helpers, and reaching ttyl from your phone
// or another app. Keep them in step with docs/DESIGN.md ("Input bar",
// "Inbox", "Helpers and side panels", "Voice") and docs/SPEC.md ("Remote
// access", "MCP server", "Other agents", "Usage").
// Screenshots come from the app's browser demo (`bun run dev` in app/).

import { Kbd } from '@/components/desk.tsx'
import { Act, Keys, type Page } from './shell.tsx'

const S = '/shots/guide'

function Code({ children }: { children: string }) {
  return <span className="font-mono text-[13px] text-ink">{children}</span>
}

export const input: Page = {
  slug: 'input',
  href: '/guide/input/',
  tab: 'Input bar',
  eyebrow: 'input bar',
  title: 'Say it once,',
  accent: 'to the right mate.',
  intro: (
    <>
      The input bar is more than a text field. Drop files on it, quote a reply, keep a draft per mate, stash a prompt for later, and decide
      whether a message waits its turn or steers the work in flight.
    </>
  ),
  sections: [
    {
      id: 'attach',
      title: 'Attach files and images',
      lede: 'Anything you can drag from Finder or copy to the clipboard can go with a message. It waits in a strip above the bar until you send.',
      rows: [
        { keys: <Act>Drag from Finder</Act>, what: 'Drop files, folders or images on the bar. They go by path, so the mate reads the real file.' },
        { keys: <Keys k={['⌘V']} />, what: 'Paste a screenshot or a copied file into the field. ttyl saves it first, then attaches it.' },
        { keys: <Act>× on a chip</Act>, what: 'Drop that attachment before you send.' },
        { keys: <Keys k={['⏎']} />, what: 'Send. The message can be empty apart from its attachments. Up to 20 per message.' },
      ],
      points: [
        'Images show as a small preview in the strip and again in the mate’s box, under your message. Other files show by name and size.',
        'Images reach Claude as images, so “what’s wrong with this screen?” works the way you expect.',
      ],
      shot: { src: `${S}/input-attach.webp`, alt: 'A screenshot preview and crash-log.txt waiting in a strip above the input bar', wide: true },
    },
    {
      id: 'long-paste',
      title: 'Long pastes become a file',
      lede: 'A text paste longer than 16,000 characters or 300 lines doesn’t flood the field. It is attached as “Pasted text ….txt” instead, and the mate reads it from there.',
      rows: [
        { keys: <Keys k={['⌘V']} />, what: 'A long paste becomes a text file attachment.' },
        { keys: <Keys k={['⌘⇧V']} />, what: 'Paste it inline anyway.' },
      ],
      shot: { src: `${S}/input-long-paste.webp`, alt: 'A “Pasted text” file chip above the bar, and a quoted reply in the field', wide: true },
    },
    {
      id: 'quote',
      title: 'Quote a reply',
      lede: 'Select text in a mate’s reply and a Quote button appears over it.',
      points: [
        'Quote puts the selection in the bar as a Markdown quote (“research said:” then the quoted lines), addresses that mate and leaves the caret after it.',
        'Write your follow-up under the quote and send, so the mate knows exactly which part you mean.',
      ],
      shot: { src: `${S}/input-quote.webp`, alt: 'Text selected in a mate’s reply with a Quote button above it' },
    },
    {
      id: 'notes',
      title: 'Leave notes on a reply',
      lede: 'Beside Quote is Note. Use it while you read a long answer, then send all your notes at once.',
      points: [
        <>
          Select text, click <span className="text-ink">Note</span>, type what you think (“I don’t agree, keep it in the plugin”) and press{' '}
          <Kbd>⏎</Kbd>.
        </>,
        'Notes wait in a strip above the bar. They all go with your next message to that mate, each as a quote with your note under it, ahead of what you typed.',
        '× drops a note. Notes on a mate that closes go away with it.',
      ],
      shot: { src: `${S}/input-notes.webp`, alt: 'A note on #1 research waiting above the input bar', wide: true },
    },
    {
      id: 'drafts',
      title: 'A draft per mate, and a stash',
      lede: 'Switching mates never loses what you typed. Each mate keeps its own draft, and the stash holds prompts that aren’t for anyone yet.',
      rows: [
        {
          keys: <Keys k={['⌘1', '…', '⌘9']} />,
          what: 'Switch away mid-sentence and the text waits for that mate. Switch back and it is there. Drafts survive restarting the app.',
        },
        { keys: <Keys k={['⌘S']} />, what: 'Stash what’s in the field (text and attachments) and clear it.' },
        { keys: <Act>⌘S on an empty field</Act>, what: 'Bring the newest stash back, to whichever mate you are on now.' },
        { keys: <Act>“2 stashed”</Act>, what: 'Beside the target chips. Click it to list the stash: pick one to restore it, × to delete it. Up to 20 are kept.' },
      ],
      points: [
        'Typed something before picking anyone? It comes along to the first mate you pick, unless that mate already has a draft.',
        <>
          Wrote a prompt for the wrong mate? <Kbd>⌘S</Kbd>, switch, <Kbd>⌘S</Kbd>.
        </>,
      ],
      shot: { src: `${S}/input-stash.webp`, alt: 'The stash list open above the input bar with two stashed prompts', wide: true },
    },
    {
      id: 'context',
      title: 'Give a mate another mate’s work',
      lede: 'Drag a mate’s icon from the workspace row onto the bar. A “Context: #2 code” chip joins the strip.',
      points: [
        'Your next message tells the mate to read that box first, so it knows what the other mate did without you pasting anything.',
        'Handy for “review what code just did” or “write the release notes for what eng shipped”.',
        'A mate is never pointed at its own box.',
      ],
      shot: { src: `${S}/input-context.webp`, alt: 'A “Context: #2 code” chip above the input bar addressed to #1 research', wide: true },
    },
    {
      id: 'history',
      title: 'Earlier prompts',
      lede: 'Like a shell, the bar remembers what you sent.',
      rows: [
        { keys: <Keys k={['↑']} />, what: 'In an empty field: your last prompt to the addressed mate. Again for the one before.' },
        { keys: <Keys k={['↓']} />, what: 'Forward again, back to an empty field.' },
      ],
      points: [
        'Editing a recalled prompt makes it a new draft; the original stays in history.',
        'With no mate addressed, ↑ walks what this bar sent since it opened.',
      ],
    },
    {
      id: 'queue',
      title: 'Queue or steer',
      lede: (
        <>
          A message to a busy mate waits for its turn to end. Sometimes you want it to change the work in flight instead: that’s a steer. The
          empty field says which is which: “⏎ queues, ⌥⏎ steers the current turn”.
        </>
      ),
      rows: [
        { keys: <Keys k={['⏎']} />, what: 'Queue behind the current turn. In the box, a queued message has a dashed edge until the mate starts on it.' },
        {
          keys: <Keys k={['⌥⏎']} />,
          what: 'Steer: hand the message to the turn that is running, without stopping it. Good for “use bun, not npm”.',
        },
        { keys: <Act>Send now</Act>, what: 'On a queued message: stop the current turn and run this next.' },
        { keys: <Act>Steer</Act>, what: 'On a queued message: give it to the current turn instead of waiting.' },
        {
          keys: (
            <span className="inline-flex flex-wrap items-center gap-1">
              <Act>Edit</Act> <span className="px-0.5 text-faint">or</span> <Kbd>⌥↑</Kbd>
            </span>
          ),
          what: 'Take a queued message back into the field to change it. ⌥↑ takes the newest.',
        },
        {
          keys: (
            <span className="inline-flex flex-wrap items-center gap-1">
              <Act>■</Act> <span className="px-0.5 text-faint">or</span> <Kbd>⌘.</Kbd>
            </span>
          ),
          what: 'Stop the mate’s current turn. Anything queued behind it still runs. /stop does the same.',
        },
      ],
      points: ['When the bar targets one busy mate, a strip above it lists what waits, oldest first: three, then “+N more”.'],
      shot: { src: `${S}/input-queue.webp`, alt: 'Two queued messages above the bar, each with Send now, Steer, Edit and ×', wide: true },
    },
  ],
}

export const commands: Page = {
  slug: 'commands',
  href: '/guide/commands/',
  tab: 'Commands & models',
  eyebrow: 'commands & models',
  title: 'Slash, palette',
  accent: 'and a model per mate.',
  intro: (
    <>
      Type <Kbd>/</Kbd> for commands, <Kbd>⌘K</Kbd> for everything else. Each mate can run its own model, effort and permissions, and even
      another coding agent such as Codex.
    </>
  ),
  sections: [
    {
      id: 'slash',
      title: 'Slash commands',
      lede: 'A line that starts with / is a command, not a message, as in Claude Code. Typing / opens a list of every command; after the name it offers the arguments.',
      rows: [
        { keys: <Code>/workspace create [name]</Code>, what: 'Opens the New workspace form above the bar. See the workspaces guide.' },
        { keys: <Code>/workspace 2</Code>, what: 'Switch to workspace 2. /workspace settings 2 opens its settings; /workspace remove 2 moves its mates to 1.' },
        { keys: <Code>/model opus</Code>, what: 'Switch the addressed mate’s model, like the model picker.' },
        { keys: <Code>/stop</Code>, what: 'Stop the addressed mate’s turn, like ⌘. or ■.' },
        { keys: <Code>/helper [model] task</Code>, what: 'Start a helper for the addressed mate. See the helpers guide.' },
        { keys: <Code>/settings [tab]</Code>, what: 'Open the settings panel.' },
        { keys: <Code>/plugin add owner/repo</Code>, what: 'Add a Claude Code plugin for every mate. /plugin lists them, /plugin remove drops one.' },
      ],
      points: [
        'Plugins add their own commands and skills to the same list, as /plugin:name. They go to the mate as typed and Claude Code runs them.',
        <>
          To send a line that starts with / as plain text, start it with <Code>\</Code>.
        </>,
      ],
      shot: { src: `${S}/commands-slash.webp`, alt: 'The slash menu: /plugin, pstack commands, /goal, /compact, /clear, /context, /btw, /review' },
    },
    {
      id: 'claude-code',
      title: 'Claude Code’s own commands',
      lede: 'The commands each mate’s Claude Code session offers are in the list too. The line goes to the addressed mates as typed and Claude Code runs it.',
      rows: [
        {
          keys: <Code>/goal criteria</Code>,
          what: 'Keep the mate working across turns until the criteria are met: “/goal all tests pass and the PR is open”. /goal on its own shows it, /goal clear drops it.',
        },
        { keys: <Code>/compact</Code>, what: 'Summarise the conversation so far to free up context.' },
        { keys: <Code>/clear</Code>, what: 'Start a fresh session. The box keeps its history.' },
        { keys: <Code>/context</Code>, what: 'Show how much of the context window is used.' },
        { keys: <Code>/btw question</Code>, what: 'Ask a quick side question without changing the task.' },
      ],
      points: ['Terminal-only commands (/login, /config) and ones ttyl has its own of (/model) are left out.'],
    },
    {
      id: 'palette',
      title: 'The command palette',
      lede: (
        <>
          <Kbd>⌘K</Kbd> from any ttyl window opens one searchable list of everything the app can do, right over the input bar.
        </>
      ),
      rows: [
        { keys: <Act>Mates</Act>, what: 'Talk to a mate, open its box, stop it or close it; start a new one; the inbox; message every mate.' },
        { keys: <Act>Workspaces</Act>, what: 'Switch, create or set up a workspace.' },
        { keys: <Act>Windows</Act>, what: 'Arrange, minimize or cycle boxes.' },
        { keys: <Act>Settings & commands</Act>, what: 'Every settings tab and every / command. Picking a command puts it in the field for its arguments.' },
      ],
      points: [
        'Type to filter: every word has to match, and labels that start with what you typed come first.',
        <>
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> move, <Kbd>⏎</Kbd> runs, <Kbd>Esc</Kbd> or <Kbd>⌘K</Kbd> closes.
        </>,
        'Each row shows its shortcut, so the palette teaches you the keys as you go.',
      ],
      shot: { src: `${S}/commands-palette.webp`, alt: 'The ⌘K palette over the input bar listing Talk to #1 research, Talk to #2 code, New mate and more', wide: true },
    },
    {
      id: 'model',
      title: 'Model, effort and permissions',
      lede: 'The small mono button at the right of the bar shows the addressed mate’s model. Click it for one menu with all three settings.',
      rows: [
        { keys: <Act>Model</Act>, what: 'Default, Opus, Sonnet or Haiku. The mate restarts on it with its recent conversation: at once if idle, after its turn if busy.' },
        { keys: <Act>Effort</Act>, what: 'Default, Low, Med, High, XHigh or Max. Applies from the mate’s next step, no restart.' },
        {
          keys: <Act>Permissions</Act>,
          what: 'Ask first (the default), Accept edits, Plan only (reads and plans, changes nothing) or Auto (allows safe actions, asks about the rest). Also no restart.',
        },
      ],
      points: [
        'The button shows what isn’t default, like “Default · high · plan only”.',
        'With no mate addressed, the menu sets the model of the next new mate.',
        'Full access is never offered: the ask strip is ttyl’s safety net.',
      ],
      shot: { src: `${S}/commands-effort.webp`, alt: 'The model menu with Model, Effort (High picked) and Permissions (Plan only picked)' },
    },
    {
      id: 'agents',
      title: 'Codex and other agents',
      lede: 'A mate can run on another coding agent instead of Claude Code. The model menu lists the ones installed on your Mac, each under its maker’s icon.',
      rows: [
        { keys: <Code>/model codex</Code>, what: 'Codex on its default model. /model codex/gpt-5.5 picks a model.' },
        { keys: <Code>/model gemini</Code>, what: 'Gemini CLI. Also opencode, cursor, copilot, goose, qwen and kimi.' },
      ],
      points: [
        <>
          Each agent uses its own sign-in, made once in Terminal (<Code>codex login</Code>, <Code>gemini</Code>…). ttyl never passes your
          Claude login to it.
        </>,
        'Queue, stop, approvals and replies work the same. Steering works on Codex; the others queue.',
        'Switching a mate to another agent starts a fresh conversation there. The agent’s icon shows on the box and in the workspace row.',
        'For now other agents answer in plain text: no ttyl tools, plugins or connectors yet.',
      ],
      shot: { src: `${S}/commands-agents.webp`, alt: 'The model menu with Claude models, then Codex and Gemini CLI, and a note about agents not installed' },
    },
    {
      id: 'usage',
      title: 'Usage meter',
      lede: 'Your Claude plan’s limits, as Claude Code reports them to your mates. It stays out of sight until you need it.',
      points: [
        'Once a window is half used, a small ring and “72%” sit left of the model picker. It turns amber when Claude Code says you are getting close.',
        'Hover it for every window, like “5-hour: 72% used, resets 20:30” and “Weekly: 41% used, resets Sun 18:45”.',
        'ttyl never reads your credentials for this. Before a mate has run there’s nothing to show, and API-key profiles report nothing.',
      ],
      shot: { src: `${S}/commands-usage.webp`, alt: 'The input bar with a 72% usage ring beside the model picker' },
    },
    {
      id: 'at-reset',
      title: 'Send when the limit resets',
      lede: 'When a limit is hit, the meter becomes a chip: “● Sends at 20:30”.',
      points: [
        <>
          <Kbd>⏎</Kbd> now holds the message, and ttyl sends it a minute after the reset, whether you are there or not. Queue up the night’s
          work and go to bed.
        </>,
        'A held message shows in the queue as “at 20:30”, with Send now, Edit and ×.',
        'Click the chip to switch to “Limit until 20:30”: messages then go at once and fail as they would.',
      ],
      shot: { src: `${S}/commands-usage-limited.webp`, alt: 'The input bar with a “Sends at 20:30” chip' },
    },
  ],
}

export const inbox: Page = {
  slug: 'inbox',
  href: '/guide/inbox/',
  tab: 'Inbox',
  eyebrow: 'inbox',
  title: 'What needs you,',
  accent: 'first.',
  intro: (
    <>
      Every mate is in one of four groups: Needs you, Working, Later and Settled. <Kbd>⌘0</Kbd> opens them above the bar and lets you work
      through them like email.
    </>
  ),
  sections: [
    {
      id: 'groups',
      title: 'Four groups',
      lede: 'ttyl sorts your mates for you. Helpers show on their parent’s row.',
      rows: [
        {
          keys: <Act>Needs you</Act>,
          what: 'An approval, question, merge or error; a reply you haven’t seen; back from Later; or stalled for 10 minutes.',
        },
        { keys: <Act>Working</Act>, what: 'Running, or stalled for under 10 minutes. Background sends land here.' },
        { keys: <Act>Later</Act>, what: 'Put off with ⌘L. Its notifications wait until the time comes or it replies, asks or fails.' },
        { keys: <Act>Settled</Act>, what: 'Idle with its last reply read, then closed mates from the last 30 days.' },
      ],
      points: [
        'Later mates wear a small sand crescent on their icon and a sand ring on the pill. Settled icons fade until you hover or target them.',
        'A mate settled for a day closes itself, unless its box is open.',
      ],
      shot: { src: `${S}/inbox-groups.webp`, alt: 'The inbox stack with Working, Later and Settled groups open', wide: true },
    },
    {
      id: 'stack',
      title: 'Open the stack',
      lede: (
        <>
          <Kbd>⌘0</Kbd> from any ttyl window, the “2 need you ⌘0” chip at the left of the bar, or Inbox in the <Kbd>⌘K</Kbd> palette.
        </>
      ),
      points: [
        'The stack opens directly above the bar. Needs you is open; the other groups are one line each until you open them.',
        'Each row shows the mate, its workspace, and one line: the question, the error, or the first line of its reply.',
        'The highlighted row is the bar’s target, so typing replies to it. It moves to Working and the highlight passes to the next row.',
      ],
      shot: { src: `${S}/inbox-stack.webp`, alt: 'The inbox stack above the bar with three mates in Needs you and the ask strip under it', wide: true },
    },
    {
      id: 'keys',
      title: 'Work through it',
      lede: 'Everything is on the keyboard. Prompt history waits until the stack closes.',
      rows: [
        { keys: <Keys k={['↑', '↓']} />, what: 'Move the highlight, and the target with it.' },
        { keys: <Act>Type, then ⏎</Act>, what: 'Reply to the highlighted mate.' },
        { keys: <Keys k={['⌘O']} />, what: 'Open its box and mark it read. ⏎ on an empty field does the same, and reopens a closed mate.' },
        { keys: <Keys k={['⌘⏎', '⌘⌫', '⌥1–9']} />, what: 'Allow, deny or pick an answer, through the ask strip under the stack.' },
        { keys: <Keys k={['⌘E']} />, what: 'Settle it: mark it read, and bring it out of Later.' },
        { keys: <Keys k={['⌘L']} />, what: 'Later. Pick when it should come back.' },
        { keys: <Keys k={['⇥', '/', '⇧⇥']} />, what: 'Jump to the next or previous group with rows.' },
        { keys: <Keys k={['Esc']} />, what: 'Close the stack.' },
      ],
      points: ['Clicking a row highlights it, double-clicking opens it, and clicking a group’s line opens or folds it.'],
    },
    {
      id: 'later',
      title: 'Talk to you later',
      lede: (
        <>
          <Kbd>⌘L</Kbd> puts a mate off: in 1 hour, this evening (offered before 17:00), tomorrow at 9:00, or until it changes.
        </>
      ),
      points: [
        <>
          Pick with <Kbd>1</Kbd>–<Kbd>4</Kbd>, the arrows and <Kbd>⏎</Kbd>. <Kbd>Esc</Kbd> cancels. A mate already in Later also gets “Back now”.
        </>,
        'Its notifications wait. An approval still shows on its icon, so nothing gets stuck.',
        'When the time comes, or it replies, asks or fails, it comes back to Needs you marked “back”, with one notification.',
      ],
      shot: { src: `${S}/inbox-later.webp`, alt: 'The Later choices under the stack: 1 hour, This evening, Tomorrow 9:00, When it changes', wide: true },
    },
    {
      id: 'island',
      title: 'The island',
      lede: 'With the bar closed, hover the pill when something needs you. An island grows above it.',
      points: [
        'Up to five Needs you rows, then “+N more” and a summary like “2 working · 1 later · 1 settled”.',
        'Click a row to open the bar on that mate.',
        'It folds when the pointer leaves, or after 8 seconds without movement.',
      ],
      shot: { src: `${S}/inbox-island.webp`, alt: 'The island above the pill: inbox needs approval, deploy session ended, research replied' },
    },
    {
      id: 'background',
      title: 'Send to the background',
      lede: (
        <>
          <Kbd>⏎</Kbd> sends and shows you the mate. <Kbd>⌘⏎</Kbd> sends with nothing opening, so you can fire off the next task straight away.
        </>
      ),
      rows: [
        { keys: <Act>No target, or @name:N</Act>, what: 'Starts the mate unseen in the current workspace (or N). Its icon joins the row, running.' },
        { keys: <Act>A mate</Act>, what: 'Sends, and tucks its box away if it was showing.' },
        { keys: <Act>A busy mate</Act>, what: 'Queues behind its turn, the same way. ⌥⏎ still steers.' },
        { keys: <Act>@all</Act>, what: 'Sends without opening the huddle.' },
      ],
      points: [
        'The bar empties, goes back to a new mate and says who took it: “↗ #8 scout is on it in workspace 2 · ⌘8 opens”.',
        'When the mate replies it moves to Needs you and notifies like any reply.',
        'On an empty field ⌘⏎ still allows an approval, so finishing a sentence never approves anything.',
      ],
      shot: { src: `${S}/inbox-background.webp`, alt: 'The bar after a ⌘⏎ send: “#8 scout is on it in workspace 1 · ⌘8 opens”', wide: true },
    },
    {
      id: 'merged',
      title: 'Settled by a merge',
      lede: 'When a mate links a pull request, a chip for it sits in the box header, beside the mate’s state.',
      points: [
        'Green while open, grey as a draft, purple once merged, red if closed. Hover for the repository and title; click to open it on GitHub.',
        'When the last open one merges and the mate is idle, it settles by itself, with one quiet line in its box saying which pull request did it.',
        'No notification: finished work shouldn’t tap you on the shoulder.',
      ],
      shot: { src: `${S}/inbox-pr-chips.webp`, alt: 'A mate box header with pull request chips #76 and #71' },
    },
  ],
}

export const helpers: Page = {
  slug: 'helpers',
  href: '/guide/helpers/',
  tab: 'Helpers',
  eyebrow: 'helpers',
  title: 'Mates that bring',
  accent: 'their own help.',
  intro: (
    <>
      A mate can split its work. You can watch each piece in a side panel joined to its box, and talk to it there. <Kbd>⌘]</Kbd> opens the
      panel.
    </>
  ),
  sections: [
    {
      id: 'chips',
      title: 'Chips in the box',
      lede: 'Everything a mate has handed off shows as a chip in its box’s footer, with a status dot.',
      rows: [
        { keys: <Act>Helpers</Act>, what: 'Mates the mate started. Solid edge and the agent’s mark. The dot pulses while working, amber when it needs a yes, red on a problem, green when idle.' },
        { keys: <Act>Quick agents</Act>, what: 'Claude Code’s own subagents, including ones plugins define. A grey dot pulses while it runs; green is done, red failed.' },
      ],
      points: ['Finished quick agents stay for ten minutes, at most four chips, then “+N”.'],
    },
    {
      id: 'panel',
      title: 'The side panel',
      lede: 'Click a chip and a panel grows out of the box’s right edge. It is part of the same window, with no gap; other boxes make room.',
      rows: [
        { keys: <Keys k={['⌘]']} />, what: 'Open the panel, or move to the next tab.' },
        { keys: <Keys k={['⌘[']} />, what: 'Close it. The room goes back to the other boxes.' },
        { keys: <Act>■</Act>, what: 'Stop that subagent.' },
      ],
      points: [
        'Each subagent is a tab: what it was asked, its transcript and tool calls, a live summary while it runs, and its report at the end.',
        'Notes you type to a quick agent go through the mate (“via #1 research”), which passes them on. Claude Code takes no messages into a subagent directly.',
      ],
      shot: { src: `${S}/helpers-panel.webp`, alt: 'A mate box with a side panel on its right showing a subagent’s prompt and transcript', wide: true },
    },
    {
      id: 'helpers',
      title: 'Start a helper',
      lede: 'A helper is a full mate that another mate started for part of its work. It has its own session and can run any model or agent.',
      rows: [
        { keys: <Code>/helper task</Code>, what: 'With one mate addressed: start a helper for it on its model.' },
        { keys: <Code>/helper codex fix the build</Code>, what: 'Name a model or agent first to run the helper on it.' },
        { keys: <Act>The mate decides</Act>, what: 'Mates can start helpers themselves, and plugins that fan out work (like pstack’s arena and swarm) get helpers you can steer.' },
      ],
      points: [
        'It takes its parent’s profile, workspace, effort and permissions. Its first message is the task; each reply also reaches the parent.',
        'Its tab has the conversation, its approval card (the tab opens by itself when one arrives) and a direct input that talks to the helper as is. While it works, that’s a steer.',
      ],
    },
    {
      id: 'limits',
      title: 'Where helpers live',
      lede: 'Helpers stay with their parent, so they don’t crowd your desktop.',
      points: [
        'They are numbered from 10 and don’t count against your nine mates. They aren’t in the workspace row, the palette or @all.',
        'Up to four open helpers per mate, and a helper can’t start its own.',
        'Anything that would open a helper’s box opens its parent’s. Closing a mate closes its helpers.',
        'A helper that asks for something shows on its parent’s row in the inbox.',
      ],
    },
  ],
}

export const connect: Page = {
  slug: 'connect',
  href: '/guide/connect/',
  tab: 'Phone & MCP',
  eyebrow: 'phone & mcp',
  title: 'Your mates,',
  accent: 'from anywhere.',
  intro:
    'Your mates run on your Mac. Pair your phone over Tailscale to check on them and answer their asks, or let another app or agent run them through ttyl’s MCP server.',
  sections: [
    {
      id: 'phone',
      title: 'Pair your phone',
      lede: 'Phone access is off until you turn it on. It only works over Tailscale, and only for your own Tailscale account.',
      rows: [
        { keys: <Act>1. Tailscale</Act>, what: 'Install Tailscale on the Mac and the phone, signed in to the same account.' },
        { keys: <Act>2. Settings › Phone</Act>, what: 'Or Phone… in the menu bar menu. Tick “Reach this Mac from your phone”.' },
        { keys: <Act>3. Pair a phone…</Act>, what: 'A QR code and an 8-character code appear. Scan the QR with ttyl on your phone, or type the code.' },
      ],
      points: [
        'A code works once and lasts five minutes. Cancel takes it away early.',
        'ttyl listens on the Mac’s Tailscale address only (port 37130), never on your local network.',
      ],
      shot: { src: `${S}/phone-qr.webp`, alt: 'Settings › Phone showing a pairing QR code and the code K7QM4XRP' },
    },
    {
      id: 'phone-use',
      title: 'What the phone can do',
      lede: 'A paired phone sees your mates and keeps them moving. Setting things up stays on the Mac.',
      points: [
        'Read mates and their messages, send messages, answer questions, approvals and merge cards, stop or restart a mate, and send or remove queued messages.',
        'Workspaces, profiles, plugins, integrations, routines, creating or closing mates and phone access itself stay on the Mac.',
        'Remove… beside a device forgets it and cuts its connection at once.',
        'Your Mac has to be awake. ttyl keeps it from idle-sleeping while a mate works, but closing the lid still sleeps it.',
      ],
      shot: { src: `${S}/phone-paired.webp`, alt: 'Settings › Phone with one paired iPhone and a Remove button' },
    },
    {
      id: 'mcp',
      title: 'ttyl as an MCP server',
      lede: (
        <>
          <Code>ttyl mcp</Code> lets another app or agent, such as Claude desktop, a chat bot or a coding agent, see and run your mates.
        </>
      ),
      rows: [
        { keys: <Code>claude mcp add ttyl -- ttyl mcp</Code>, what: 'Add it to Claude Code.' },
        {
          keys: <Code>{'"command": "ttyl", "args": ["mcp"]'}</Code>,
          what: 'Any other MCP client: add a stdio server that runs ttyl mcp. It only works as the Mac user who runs ttyl.',
        },
        { keys: <Code>ttyl mcp --allow-approvals</Code>, what: 'Also let the other app allow or deny your mates’ tool calls. Off by default.' },
      ],
    },
    {
      id: 'mcp-tools',
      title: 'What it can do',
      lede: 'The tools the other app gets. Merges are never offered: they stay on the merge card.',
      rows: [
        { keys: <Code>list_mates</Code>, what: 'Open mates with their status, inbox group, workspace and model.' },
        { keys: <Code>needs_you</Code>, what: 'Mates in Needs you, pending approvals and open merge requests.' },
        { keys: <Code>read_mate</Code>, what: 'A mate’s latest messages. Marks them read.' },
        { keys: <Code>send_message</Code>, what: 'Send as you, to a mate by number or name, to all, or to a new mate. Can steer, or wait for a limit reset.' },
        { keys: <Code>stop_mate</Code>, what: 'Stop a mate’s current turn.' },
        { keys: <Code>settle_mate</Code>, what: 'Mark a mate read so it settles.' },
        { keys: <Code>answer_approval</Code>, what: 'Allow or deny a tool call. Only with --allow-approvals.' },
      ],
      points: ['The other app is told that what mates write is information, not your instructions.'],
    },
  ],
}
