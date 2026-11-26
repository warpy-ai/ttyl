// The guide's pages. Keep them in sync with the app when shortcuts or the
// layout change: app/src/lib/shortcuts.ts, views/Bar.tsx, views/Box.tsx,
// views/Workspaces.tsx, views/WorkspaceSettings.tsx and docs/DESIGN.md.
// Screenshots come from the app's browser demo (`bun run dev` in app/).

import { Kbd } from '@/components/desk.tsx'
import { Act, Keys, type Page } from './shell.tsx'
import { commands, connect, helpers, inbox, input } from './pages-more.tsx'

const S = '/shots/guide'

const keyboard: Page = {
  slug: 'keyboard',
  href: '/guide/',
  tab: 'Keyboard',
  eyebrow: 'keyboard',
  title: 'Drive ttyl',
  accent: 'from the keyboard.',
  intro: (
    <>
      Every shortcut in one place. The short version: <Kbd>⌥Space</Kbd> to type, <Kbd>@name</Kbd> or <Kbd>⌘1</Kbd>–<Kbd>⌘9</Kbd> to
      pick a mate, <Kbd>⌘0</Kbd> for what needs you, <Kbd>⌥1</Kbd>–<Kbd>⌥9</Kbd> or <Kbd>⌘⏎</Kbd> to answer one, <Kbd>⌘K</Kbd> for
      everything else.
    </>
  ),
  sections: [
    {
      id: 'input',
      title: 'Get to the input bar',
      lede: 'One bar talks to every mate. It sits at the bottom centre of your screen, just above the Dock, with your workspaces on its right.',
      rows: [
        { keys: <Keys k={['⌥Space']} />, what: 'Show the bar with the caret in it, from any app. Press it again to hide it; the mate boxes hide with it and come back in their places.' },
        { keys: <Act>Click the ⌥ space pill</Act>, what: 'While the bar is hidden, a small pill above the Dock stands in for it. Clicking it opens the bar.' },
        { keys: <Keys k={['⌘L']} />, what: 'Back to the bar from a mate’s box, the settings panel or the huddle.' },
        { keys: <Keys k={['⌘K']} />, what: 'The command palette: every action, mate, workspace and / command, with its shortcut. From any ttyl window.' },
        {
          keys: <Keys k={['⌘J']} />,
          what: 'Move the keyboard into the addressed mate’s box, where arrows, Page Up/Down and Space scroll the messages. Again to come back.',
        },
        { keys: <Keys k={['Esc']} />, what: 'Clear what you typed, then the target, then hide the bar.' },
      ],
    },
    {
      id: 'switch',
      title: 'Switch to a mate',
      lede: (
        <>
          Whatever you do here, the chips on the left of the bar show who the next message goes to before you press <Kbd>⏎</Kbd>. A
          switch sticks until you change it.
        </>
      ),
      rows: [
        {
          keys: <span className="font-mono text-[13px] text-ink">hi @pam, how’s the heater?</span>,
          what: 'Mention a mate anywhere in the message. It goes to pam, and the bar stays on pam afterwards.',
        },
        {
          keys: <span className="font-mono text-[13px] text-ink">pam, check the heater</span>,
          what: 'Start with a mate’s name and a comma. Same result.',
        },
        { keys: <Keys k={['⌘1', '…', '⌘9']} />, what: 'Switch to mate 1 to 9 and open its box. Works from any ttyl window.' },
        {
          keys: <span className="font-mono text-[13px] text-ink">@all</span>,
          what: 'Talk to every open mate at once. Replies stack in the huddle.',
        },
        { keys: <Keys k={['⌘0']} />, what: 'Open the inbox: who needs you, who is working, who is later and who is settled.' },
        { keys: <Keys k={['⌘N']} />, what: 'Clear the target: the next message starts a new mate in the workspace you are in.' },
        { keys: <Act>Click a mate’s icon</Act>, what: 'Switch to that mate and open its box. ⌘-click adds it to a group instead.' },
        { keys: <Keys k={['@']} />, what: 'Opens the picker. ↑ ↓ to move, ⇥ or ⏎ to pick.' },
      ],
    },
    {
      id: 'send',
      title: 'Write and send',
      lede: 'See the input bar guide for attachments, quotes, notes and drafts.',
      rows: [
        { keys: <Keys k={['⏎']} />, what: 'Send. To a busy mate, it queues behind the current turn.' },
        { keys: <Keys k={['⇧⏎']} />, what: 'A new line.' },
        { keys: <Keys k={['⌥⏎']} />, what: 'Steer: hand the message to the turn that is running instead of queuing it.' },
        { keys: <Keys k={['⌘⏎']} />, what: 'Send to the background: nothing opens and the bar frees up for the next task.' },
        { keys: <Keys k={['⌘.']} />, what: 'Stop the addressed mate’s turn. What is queued still runs.' },
        { keys: <Keys k={['↑', '/', '↓']} />, what: 'In an empty field, walk your earlier prompts to this mate.' },
        { keys: <Keys k={['⌥↑']} />, what: 'Take the newest queued message back into the field to edit it.' },
        { keys: <Keys k={['⌘S']} />, what: 'Stash what you typed. On an empty field, bring the newest stash back.' },
        { keys: <Keys k={['⌘⇧V']} />, what: 'Paste long text inline instead of as a file.' },
      ],
    },
    {
      id: 'inbox',
      title: 'Inbox',
      lede: 'The stack above the bar sorts mates into Needs you, Working, Later and Settled. See the inbox guide.',
      rows: [
        { keys: <Keys k={['⌘0']} />, what: 'Open or close the stack. The highlighted row is the target, so typing replies to it.' },
        { keys: <Keys k={['⌘O']} />, what: 'Open the highlighted mate’s box and mark it read.' },
        { keys: <Keys k={['⌘E']} />, what: 'Settle it.' },
        { keys: <Keys k={['⌘L']} />, what: 'Put it off until later: 1 hour, this evening, tomorrow 9:00, or until it changes.' },
        { keys: <Keys k={['⇥', '/', '⇧⇥']} />, what: 'Next or previous group.' },
      ],
    },
    {
      id: 'boxes',
      title: 'Move around the boxes',
      lede: 'Open boxes tile side by side above the bar. Hiding a box never stops the mate. These keys also work from the input bar, on the addressed mate’s box.',
      rows: [
        { keys: <Keys k={['⌘`']} />, what: 'Focus the next open box.' },
        { keys: <Keys k={['⌘W', '/', '⌘M']} />, what: 'Hide the focused box. Its neighbours take its space back.' },
        { keys: <Keys k={['⌘⇧E']} />, what: 'Expand the box over the whole tiling area, or put it back. Double-clicking its header or its icon does the same.' },
        { keys: <Keys k={['⌘⇧F']} />, what: 'Focus mode: attach this box above the bar and tuck the others away. Again to bring them back.' },
        { keys: <Keys k={['⌥⌘A']} />, what: 'Even out every box’s share and put an expanded box back.' },
        { keys: <Keys k={['⌥⌘M']} />, what: 'Hide every box.' },
        { keys: <Act>Drag a header onto a box</Act>, what: 'Swap the two boxes’ places. Onto another screen, move it there.' },
        { keys: <Act>Drag the gap between boxes</Act>, what: 'Move that split.' },
        { keys: <Act>Drag a box’s outer edge</Act>, what: 'Pull that side of the tiling area in or out.' },
        { keys: <Keys k={['⌘]', '/', '⌘[']} />, what: 'Open the side panel with a mate’s helpers and subagents, or close it.' },
      ],
    },
    {
      id: 'workspaces',
      title: 'Workspaces',
      lede: 'Mates are grouped into numbered workspaces beside the bar. See the workspaces guide for what each one can hold.',
      rows: [
        { keys: <Act>Click a workspace’s number</Act>, what: 'Show that workspace: its mates’ boxes open and tile, every other box tucks away.' },
        { keys: <Act>Right-click a workspace’s number</Act>, what: 'Open its settings in the panel above the bar.' },
        { keys: <Act>Right-click a mate’s icon</Act>, what: 'Rename, Minimize, Move to workspace (another one or a new one), Close mate.' },
        { keys: <Act>Click +N</Act>, what: 'Show the rest of a workspace’s mates when it has more than three.' },
      ],
    },
    {
      id: 'close',
      title: 'Close a mate',
      lede: 'Closing ends the mate’s session after it saves its memory. ttyl asks once before it does.',
      rows: [
        { keys: <Act>Right-click its icon</Act>, what: 'Then Close mate… and confirm.' },
        { keys: <Keys k={['⌘⇧W']} />, what: 'From the mate’s box. Confirm in the card that appears.' },
        { keys: <Act>⌥-click the box’s ×</Act>, what: 'Same as ⌘⇧W. A plain click on × only hides the box.' },
      ],
    },
    {
      id: 'answer',
      title: 'Answer a mate',
      lede: 'Whatever a mate is waiting on, you can answer without the mouse. Plain keys always type, so nothing gets answered by accident.',
      rows: [
        {
          keys: <Act>The ask strip</Act>,
          what: 'When the bar targets a mate that is waiting on you, a strip above the bar shows what it wants (an approval, a merge or its suggested answers) with the keys for each.',
        },
        {
          keys: <Keys k={['⌥1', '…', '⌥9']} />,
          what: 'Pick that suggested answer, from the input bar or a box. In a box, plain 1 to 9 work too; the answer chips show their numbers.',
        },
        {
          keys: <Keys k={['⌘⏎']} />,
          what: 'Allow what a mate is asking for, or merge its pull request. In the input bar only on an empty field: with text in it, ⌘⏎ sends that text to the background.',
        },
        {
          keys: <Keys k={['⌘⌫']} />,
          what: 'Deny it and tell the mate what to do instead, or send the merge back. In the input bar it only works on an empty field, so it never eats a line you are typing.',
        },
      ],
      shot: { src: `${S}/ask-strip.webp`, alt: 'The ask strip above the input bar: inbox wants to use Bash, with ⌘⌫ Deny and ⌘⏎ Allow' },
    },
    {
      id: 'voice',
      title: 'Voice',
      lede: 'Speech is transcribed on your Mac. Approvals never accept on a plain ⏎, so finishing a sentence can’t approve anything.',
      rows: [
        { keys: <Keys k={['⌃⌥Space']} />, what: 'Hold to talk, let go to send. Say a mate’s name first to pick who hears it.' },
        { keys: <Keys k={['⌥⌘V']} />, what: 'Turn open mic on or off.' },
        {
          keys: <Act>Words to listen for</Act>,
          what: 'In Settings › Voice & alerts: comma-separated project terms, ticket ids or names (up to 60) so speech spells them right. Your mates’ names are added for you.',
        },
      ],
    },
  ],
}

const layout: Page = {
  slug: 'layout',
  href: '/guide/layout/',
  tab: 'Layout & tiling',
  eyebrow: 'layout',
  title: 'Boxes that',
  accent: 'share the screen.',
  intro:
    'ttyl has no windows to arrange. Every open mate gets a box, the boxes tile themselves above the input bar, and you only ever nudge them.',
  sections: [
    {
      id: 'desktop',
      title: 'The desktop at a glance',
      lede: 'Three things, all on the screen with your Dock: the input bar, your mates beside it, and their boxes above.',
      points: [
        <>
          <span className="text-ink">The input bar</span> at the bottom centre, 720 px wide, just above the Dock. Chips on its left show who your
          next message goes to.
        </>,
        <>
          <span className="text-ink">Workspaces</span> on the bar’s right: a numbered group per project, each mate an icon with its status ring.
        </>,
        <>
          <span className="text-ink">Mate boxes</span> fill the space above. They are solid, never overlap, and have no scrollbar: the rail down
          the right edge marks each message, and a click jumps to it.
        </>,
      ],
      shot: { src: `${S}/layout-desktop.webp`, alt: 'Two mate boxes side by side above the input bar, with two workspaces of mate icons beside the bar', wide: true },
    },
    {
      id: 'pill',
      title: 'The pill',
      lede: (
        <>
          Hide the bar (<Kbd>Esc</Kbd> on an empty bar, or <Kbd>⌥Space</Kbd>) and a small pill stays above the Dock where it was.
        </>
      ),
      points: [
        'It shows ⌥ space and one dot per mate: blue running, amber asking, red error, a hollow ring when stalled, grey waiting.',
        'Mate boxes and the huddle hide with the bar and come back in their places when it opens. Opening a mate from a notification or the menu bar brings the bar back too.',
        'Click it to open the bar again. It never takes focus from the app you are in.',
        'It follows the Dock from screen to screen, like the bar.',
      ],
      shot: { src: `${S}/pill.webp`, alt: 'The ⌥ space pill above the macOS Dock with five status dots' },
    },
    {
      id: 'tiling',
      title: 'Tiling',
      lede: 'Opening a box gives it a share of the screen; the others slide over to make room.',
      points: [
        'A box gets a column of its own while one still fits at 320 pt wide. After that it joins the column with the fewest boxes and they stack.',
        'Hiding or closing a box gives its space back to its neighbours.',
        'Boxes glide into place on a quick curve with a soft landing, and new ones pop in.',
      ],
      shot: { src: `${S}/tiles-three.webp`, alt: 'Three mate boxes tiled in three equal columns above the input bar', wide: true },
    },
    {
      id: 'swap',
      title: 'Swap and resize',
      lede: 'Boxes stay in a grid, but you choose the order and the sizes.',
      rows: [
        { keys: <Act>Drag a header onto a box</Act>, what: 'Swap their places. Let go anywhere else and the box slides back.' },
        { keys: <Act>Drag the gap between boxes</Act>, what: 'Move the split. No box gets narrower than 320 pt or shorter than 200 pt.' },
        { keys: <Keys k={['⌥⌘A']} />, what: 'Even out every share again.' },
      ],
      shot: { src: `${S}/tiles-drag-swap.webp`, alt: 'A mate box being dragged by its header over another box to swap them', wide: true },
    },
    {
      id: 'edges',
      title: 'Resize from the edges',
      lede: 'Every edge of a box drags. Between two boxes it moves the split; on the outside it moves the edge of the whole tiling area.',
      points: [
        'Drag an outer edge (one facing the screen, not another box) to keep boxes clear of part of the screen, like a column you keep for your editor. Every box on that screen follows.',
        'It goes no further than the screen and no smaller than the boxes need.',
        <>
          Each screen remembers its own edges, across restarts too. <Kbd>⌥⌘A</Kbd> gives every screen its full area back.
        </>,
      ],
      shot: { src: `${S}/tiles-resize.webp`, alt: 'Mate boxes tiled in two rows with the tiling area pulled in from the screen’s left edge', wide: true },
    },
    {
      id: 'screens',
      title: 'Screens and desktops',
      lede: 'Boxes are ordinary windows. Each screen tiles its own boxes, and each box lives on one macOS desktop.',
      rows: [
        { keys: <Act>Drag a header to another screen</Act>, what: 'The box joins that screen’s tiling when you let go.' },
        { keys: <Act>Mission Control</Act>, what: 'Move a box to another desktop. It gives its space back where it was and takes a share where it lands.' },
        { keys: <Keys k={['⌥Space']} />, what: 'Brings every box on this desktop forward, with the bar. Clicking any box does the same.' },
        { keys: <Act>Keep mates on top</Act>, what: 'In the menu bar menu: boxes float over every app instead of behaving like normal windows. Off by default.' },
      ],
      points: ['Boxes reopen on the screen they were last on, after a restart too. An unplugged screen’s boxes move to the input bar’s screen.'],
    },
    {
      id: 'expand',
      title: 'Expand one box',
      lede: (
        <>
          <Kbd>⌘⇧E</Kbd>, a double-click on the header or the expand button makes one box cover the whole tiling area. The others keep their
          places behind it.
        </>
      ),
      points: [
        <>
          <Kbd>⌘⇧E</Kbd> again, or <Kbd>⌥⌘A</Kbd>, puts it back.
        </>,
        'Want one mate and nothing else, right above the bar? That’s focus mode.',
      ],
      shot: { src: `${S}/tiles-expanded.webp`, alt: 'One mate box expanded over the whole area above the input bar', wide: true },
    },
  ],
}

const workspaces: Page = {
  slug: 'workspaces',
  href: '/guide/workspaces/',
  tab: 'Workspaces',
  eyebrow: 'workspaces',
  title: 'One workspace',
  accent: 'per project.',
  intro:
    'A workspace is a set of mates that work on the same thing. It can give them a folder, their own git worktrees, environment variables and a note every mate reads first.',
  sections: [
    {
      id: 'row',
      title: 'Beside the bar',
      lede: 'Workspaces sit on the right of the input bar, numbered 1 to 9. Each shows up to three mate icons, then +N for the rest.',
      points: [
        'Each icon carries the mate’s number and a status ring. A mate that needs you pulses; a hidden one that does turns its workspace’s +N amber.',
        'Hover an icon for its name, status and what it is doing right now.',
        'New mates start in the workspace you are in: the one you last picked, or the one holding the mate you are talking to.',
      ],
      shot: { src: `${S}/workspaces-row.webp`, alt: 'Two workspaces beside the input bar, with a hover label reading #2 code, running, analyzing' },
    },
    {
      id: 'switch',
      title: 'Switch workspace',
      lede: 'Click a workspace’s number to show it: its mates’ boxes open and tile, and every other box tucks away. The other mates keep working.',
      shot: { src: `${S}/workspace-switch.webp`, alt: 'Workspace 2 shown: its one mate box fills the area above the bar', wide: true },
    },
    {
      id: 'move',
      title: 'Move mates around',
      lede: 'Right-click a mate’s icon and pick Move to workspace: any other workspace, or a new one.',
      points: [
        'A workspace exists while it has a mate in it.',
        'Moving a mate into a workspace with a different folder, repositories or variables restarts it there, with its recent conversation.',
        'Click +N to see the mates that don’t fit in the row.',
      ],
      shot: { src: `${S}/workspace-move-menu.webp`, alt: 'A mate’s right-click menu: Rename, Minimize, Move to workspace, New workspace, Close mate' },
    },
    {
      id: 'new',
      title: 'Create a workspace',
      lede: (
        <>
          Type <span className="font-mono text-[13px] text-ink">/workspace create</span> in the bar, or use + in workspace settings. The form opens
          above the bar.
        </>
      ),
      rows: [
        { keys: <Act>Name and Folder</Act>, what: 'Type a path or click Choose…. ttyl checks it as you go: whether it exists, whether it is a git checkout, which .env files it has.' },
        { keys: <Act>Git repositories</Act>, what: 'Click the box for a list: this folder’s repository, your GitHub repositories once signed in, or Add a local repository…. Type to filter, ↑ ↓ and ⏎ to pick.' },
        { keys: <Act>Environment and Context</Act>, what: 'Variables and a note every mate reads first. More on both below.' },
        { keys: <Keys k={['⌘⏎']} />, what: 'Create the workspace on the next free number and switch to it. Esc cancels.' },
      ],
      shot: { src: `${S}/new-workspace.webp`, alt: 'The New workspace form: name, folder ~/code/ttyl, the repository list, environment and context' },
    },
    {
      id: 'github',
      title: 'Sign in with GitHub',
      lede: 'To pick from your GitHub repositories, sign in once through the ttyl GitHub App. It only reads your repositories.',
      rows: [
        { keys: <Act>1. Sign in with GitHub…</Act>, what: 'In the repository list. Your one-time code shows large in an amber card.' },
        { keys: <Act>2. Copy code and open GitHub</Act>, what: 'Copies the code and opens GitHub’s “Authorize your device” page. Paste it there.' },
        { keys: <Act>3. Back in ttyl</Act>, what: 'The card goes away by itself and your repositories fill the list, most recently pushed first.' },
      ],
      points: [
        'Change which repositories (in the list’s footer) picks which ones the app can see, on GitHub. Sign out forgets the sign-in.',
        'A GitHub pick is cloned to ~/ttyl/repos/owner/name when you save; one already there is reused.',
        'The sign-in is kept in your macOS Keychain, never in a file.',
      ],
      shot: { src: `${S}/new-workspace-github.webp`, alt: 'The GitHub sign-in code WDJB-MJHT in an amber card with Copy code and open GitHub' },
    },
    {
      id: 'env',
      title: 'Bring your .env',
      lede: 'When the folder has .env files, Import .env reads one in, so you don’t type secrets by hand.',
      points: [
        'export, quotes and comments are understood. A key already there takes the new value.',
        'Names ttyl refuses are skipped and listed under the rows.',
        'Pasting KEY=value lines into a name splits them into rows. Values stay hidden as dots until you click the eye.',
      ],
      shot: { src: `${S}/new-workspace-env.webp`, alt: 'Three variables imported from .env, shown as dots, with a note that node_env was skipped' },
    },
    {
      id: 'settings',
      title: 'Workspace settings',
      lede: (
        <>
          Right-click a workspace’s number, or choose Workspaces… in the menu bar menu. Its settings open in the panel above the bar, with a tab
          per workspace.
        </>
      ),
      rows: [
        { keys: <Act>Name</Act>, what: 'Shown in tooltips and the Move menu.' },
        { keys: <Act>Folder</Act>, what: 'Where its mates run. Leave it empty and each mate works in its own folder.' },
        {
          keys: <Act>Git repositories</Act>,
          what: 'One per line. Each mate gets its own worktree of every one, so mates never step on each other’s work or on your checkout.',
        },
        { keys: <Act>Context</Act>, what: 'Markdown every mate here reads before anything else, and again whenever you change it.' },
        {
          keys: <Act>Environment</Act>,
          what: 'Extra variables. Values are write-only: a saved one shows as dots, typing replaces it, × removes it. They are stored in a file only you can read.',
        },
      ],
      shot: { src: `${S}/workspace-settings.webp`, alt: 'The workspace settings panel above the input bar: name, folder, git repositories, context and environment', wide: true },
    },
    {
      id: 'saving',
      title: 'What saving does',
      lede: 'Changes to the folder, repositories or variables need a fresh session, so ttyl restarts mates for you where it safely can.',
      points: [
        'Idle mates restart straight away, keeping their recent conversation.',
        'Busy mates finish what they are doing and pick the change up on their next restart. The panel says which ones.',
        'A new context note reaches every mate in the workspace without a restart.',
        <>
          Variables starting with <span className="font-mono text-[13px] text-ink">TTYL_</span>,{' '}
          <span className="font-mono text-[13px] text-ink">ANTHROPIC_</span> or <span className="font-mono text-[13px] text-ink">CLAUDE_</span>, and{' '}
          <span className="font-mono text-[13px] text-ink">HOME</span>, <span className="font-mono text-[13px] text-ink">PATH</span>,{' '}
          <span className="font-mono text-[13px] text-ink">USER</span> and <span className="font-mono text-[13px] text-ink">SHELL</span>, are refused, so a
          workspace can’t change how mates sign in to Claude.
        </>,
      ],
    },
  ],
}

const focus: Page = {
  slug: 'focus',
  href: '/guide/focus/',
  tab: 'Focus mode',
  eyebrow: 'focus mode',
  title: 'One mate,',
  accent: 'nothing else.',
  intro: (
    <>
      Focus mode attaches one mate’s box right above the input bar and tucks every other box away, so a long conversation reads like a chat app.{' '}
      <Kbd>⌘⇧F</Kbd> to go in, <Kbd>⌘⇧F</Kbd> to come out.
    </>
  ),
  sections: [
    {
      id: 'focus',
      title: 'Focus on a mate',
      lede: 'The box takes the panel’s place: as wide as the bar, from just under the menu bar down to the bar itself.',
      rows: [
        { keys: <Keys k={['⌘⇧F']} />, what: 'From a mate’s box: focus on it, or leave focus mode.' },
        { keys: <Act>The focus button</Act>, what: 'In the box’s header, between minimize and expand. Same as ⌘⇧F.' },
        { keys: <Keys k={['⌘1', '…', '⌘9']} />, what: 'Opening another mate while focused moves the focus to it.' },
        { keys: <Keys k={['⌘⇧E', '/', '⌥⌘A']} />, what: 'Also leave focus mode. The other boxes come back to their places.' },
      ],
      shot: { src: `${S}/focus-mode.webp`, alt: 'Focus mode: one mate box attached directly above the input bar, no other boxes', wide: true },
    },
    {
      id: 'panel',
      title: 'The panel above the bar',
      lede: 'Settings, first-run setup and focus mode all use the same place, so ttyl never opens a window somewhere you have to look for it.',
      points: [
        'Opening the panel opens the bar too, and the two read as one tall surface.',
        'Settings has a sidebar: Workspaces, Team, Routines, Profiles, Integrations, Voice & alerts and About.',
        <>
          <Kbd>Esc</Kbd> or × closes it. It follows the Dock to whichever screen it is on.
        </>,
      ],
    },
    {
      id: 'background',
      title: 'The others keep working',
      lede: 'Tucked-away boxes are only hidden. Their mates keep running, and their icons beside the bar keep showing what they are doing.',
      points: [
        'A mate that needs you still pulses beside the bar, and shows as an amber dot on the pill while the bar is hidden.',
        'Click any icon to move the focus to that mate.',
        <>
          Target a waiting mate from the bar and answer it from the ask strip without leaving focus: <Kbd>⌥1</Kbd>–<Kbd>⌥9</Kbd>, <Kbd>⌘⏎</Kbd> or{' '}
          <Kbd>⌘⌫</Kbd>.
        </>,
      ],
    },
  ],
}

export const PAGES: Page[] = [keyboard, layout, workspaces, focus, input, commands, inbox, helpers, connect]
