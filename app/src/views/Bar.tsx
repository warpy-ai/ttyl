// The input bar: one text field for every mate. Shows who a message goes
// to as chips before it is sent (docs/DESIGN.md, "Input bar").

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Bridge, RouteMove } from "../lib/bridge.ts";
import { hint, keyIndex, keyLabel, matches } from "../lib/keys.ts";
import { Glyph } from "../lib/glyphs.tsx";
import { Tile } from "../components/Tile.tsx";
import { useShownView } from "../lib/pane-view.ts";
import MatrixOrb from "../components/rare/matrix-orb.tsx";
import {
  chipped,
  matesIn,
  movable,
  route,
  routedTo,
  routeKeysLive,
  routeLine,
  ROUTE_KEYS_MS,
  switchTo,
  targetIds,
  toRequest,
  workspaceSlug,
  WORKSPACE_WORD,
  type Route,
  type SentRoute,
  type Target,
} from "../lib/routing.ts";
import {
  givable,
  proposalKey,
  proposalLine,
  shownProposal,
  withProposal,
} from "../lib/routing.ts";
import { Proposal } from "../components/Proposal.tsx";
import {
  label,
  useMessages,
  useWorkspaceList,
  type DaemonState,
} from "../lib/store.ts";
import { callTone, type CallMode } from "../lib/call.ts";
import { callFrames } from "../lib/useCall.ts";
import { inRoster, projectName, rosterCalls } from "../lib/roster.ts";
import { keyOf, mateOnKey, projectRoster } from "../lib/project.ts";
import { MAX_KEYED, optionIndex, pendingAsk, type Ask } from "../lib/asks.ts";
import type {
  Attention,
  ArchivedMate,
  MateView,
  QueuedMessage,
  RouteView,
  SendResult,
  SessionView,
  SubagentView,
  UndoneRoute,
  UsageView,
} from "../lib/types.ts";
import { statusLabel } from "../lib/status.ts";
import { meterOf, resetLabel, windowLabel } from "../lib/usage.ts";
import { promptHistory, remember, step, type Recall } from "../lib/history.ts";
import {
  addAll,
  fromPath,
  isLongPaste,
  pasteFile,
  quoteBlock,
  sizeLabel,
  upload,
  type Pending,
} from "../lib/attach.ts";
import {
  allCommands,
  matchCommands,
  onCommandsChanged,
  parseCommand,
  type CommandContext,
  type CommandForm,
} from "../lib/commands.ts";
import { runningOf } from "../lib/commands-builtin.ts";
import { agentView, loadAgents, say, useAgents } from "../lib/agents.ts";
import { defaultModel, loadDefaults, useDefaults } from "../lib/defaults.ts";
import { ModelPick } from "../components/ModelPick.tsx";
import { HostPick } from "../components/HostPick.tsx";
import { HostsPanel } from "./HostsPanel.tsx";
import { hostName, multiHost, useHosts } from "../lib/hosts.ts";
import { watchPlugins } from "../lib/commands-plugins.ts";
import { PluginsSubmenu } from "../components/PluginsSubmenu.tsx";
import { setClaudeMates } from "../lib/commands-claude.ts";
import { NewWorkspace } from "./NewWorkspace.tsx";
import { Palette } from "./Palette.tsx";
import {
  ago,
  backgroundNote,
  groupMates,
  laterChoices,
  mergeSettled,
  needsYouCount,
  settledRows,
  type LaterChoice,
} from "../lib/inbox.ts";
import { Inbox, inboxRows, rowId, type InboxRow } from "./Inbox.tsx";
import { paletteActions, type PaletteAction } from "../lib/palette.ts";
import { useRuns } from "../lib/team.ts";
import {
  backlogActions,
  pickUp,
  pickupActions,
  useBacklog,
} from "../lib/backlog.ts";
import {
  close as closePrompt,
  EMPTY,
  open as openPrompt,
  syncOptions,
  type Prompt,
  type Slot,
} from "../lib/prompt.ts";
import {
  addNote,
  compose,
  draftKey,
  forTargets,
  isEmpty,
  loadDrafts,
  loadStash,
  pruneDrafts,
  saveDrafts,
  saveStash,
  stash,
  stashLabel,
  switchDraft,
  type Draft,
  type Note,
  type Stashed,
} from "../lib/drafts.ts";
import { Thumb } from "../components/Thumb.tsx";
import {
  decide,
  meter,
  pruneReview,
  SEND_WINDOW_MS,
  type FollowUp,
  type ReviewItem,
  type VoiceMode,
} from "../lib/voice.ts";
import { t, tn, tx } from "../lib/i18n/index.ts";
import { RESERVED_NAMES } from "../lib/names.ts";
import {
  hashQuery,
  insertLink,
  linkedFooter,
  matchLinkables,
  mateLinkables,
  subagentLinkables,
  type Linkable,
} from "../lib/linkables.ts";
import {
  aimedMessage,
  browserAim,
  browserTile,
  onBrowserAim,
} from "../lib/browser.ts";
import { tintVar } from "../lib/glyphs.tsx";

interface Props {
  bridge: Bridge;
  state: DaemonState;
  target: Target[];
  setTarget(t: Target[]): void;
  /** The workspace new mates join. */
  workspace?: number;
  setWorkspace?(n: number): void;
  /** Whether a mate's card is on screen: its own question shows there, so the strip stays away (the keys still answer). */
  shows?(id: string): boolean;
  /** The box with the focus ring: Mod+K's panel views act on it. */
  ringed?: string | null;
  /** The workspace's call, when on: what you send with no name goes to everyone in it, in its tone. */
  call?: CallMode | null;
}

interface Option {
  key: string;
  insert: string;
  render: React.ReactNode;
  hint?: string;
  /** A mention (`@name`), a slash command's name, one of its arguments, or a `#` link. */
  kind?: "mention" | "command" | "arg" | "link";
  link?: Linkable;
}

/** The field's tallest (styles.css, `.bar textarea`), and one line of it (22px plus 5px above and below). */
const TEXT_MAX_H = 220;
const TEXT_ONE_LINE_H = 32;

/** The box keys the input bar applies to the addressed mate's box. */
const BOX_KEYS = [
  "addressed-keyboard",
  "addressed-minimize",
  "addressed-hide",
  "addressed-expand",
  "addressed-focus",
  "addressed-archive",
  "addressed-sessions",
] as const;

function Chip({
  t: to,
  open,
  followUp,
}: {
  t: Target;
  open: MateView[];
  followUp?: FollowUp | null;
}) {
  if (to.kind === "all") return <span className="chip new">all</span>;
  if (to.kind === "workspace")
    return (
      <span className="chip new">
        {tn(
          to.ids.length,
          "workspace {ws} · {n} mate",
          "workspace {ws} · {n} mates",
          { ws: to.n },
        )}
      </span>
    );
  if (to.kind === "new")
    return (
      <span className="chip new">
        {!to.name && to.workspace
          ? t("new in workspace {n}", { n: to.workspace })
          : t("new: {name}", { name: to.name })}
      </span>
    );
  const c = open.find((x) => x.id === to.id);
  if (!c) return <span className="chip closed">{t("archived")}</span>;
  return (
    <span className="chip">
      <Tile mate={c} emoji={false} />
      {c.name ?? <span className="mono">#{c.number}</span>}
      {followUp?.mateId === c.id && followUp.until > Date.now() && (
        <svg
          key={followUp.until}
          className="follow"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          aria-label={t("Still listening for follow-ups")}
        >
          <circle
            cx="6"
            cy="6"
            r="4.5"
            style={{ animationDuration: `${followUp.until - Date.now()}ms` }}
          />
        </svg>
      )}
      {c.status === "ask" && (
        <span
          className="askdot"
          title={t("Waiting on an approval; your message queues behind it")}
        />
      )}
    </span>
  );
}

export function Bar({
  bridge,
  state,
  target,
  setTarget,
  workspace = 1,
  setWorkspace = () => {},
  shows = () => false,
  ringed = null,
  call = null,
}: Props) {
  // ---- drafts: one per mate, kept across restarts (docs/DESIGN.md, "Drafts") ----
  const key = draftKey(target);
  const lastKey = useRef(key);
  const drafts = useRef<Map<string, Draft> | null>(null);
  const firstDraft = useRef<Draft | undefined>(undefined);
  if (!drafts.current) {
    // The field starts with the draft you left for whoever it talks to.
    drafts.current = loadDrafts();
    firstDraft.current = drafts.current.get(key);
    drafts.current.delete(key);
  }
  const [text, setText] = useState(() => firstDraft.current?.text ?? "");
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const open = state.mates;
  const openRef = useRef(open);
  openRef.current = open;

  // ---- attachments: Finder drops by path, pastes saved by ttyld ----
  const [attached, setAttached] = useState<Pending[]>(
    () => firstDraft.current?.attached ?? [],
  );
  const [dropOver, setDropOver] = useState(false);
  const attachedRef = useRef(attached);
  attachedRef.current = attached;
  /** Pastes still being saved; a send waits for them. */
  const uploads = useRef(new Set<Promise<unknown>>());
  const [saving, setSaving] = useState(0);

  useEffect(
    () =>
      bridge.onFileDrop((ev) => {
        if (ev.kind === "over") return setDropOver(true);
        setDropOver(false);
        if (ev.kind === "drop" && ev.paths.length) {
          input.current?.focus();
          for (const rawPath of ev.paths) {
            const p = bridge
              .stageAttachment(rawPath)
              .then((stagedPath) =>
                setAttached((a) => addAll(a, [fromPath(stagedPath)])),
              )
              .catch((e) => setError(String((e as Error).message ?? e)))
              .finally(() => {
                uploads.current.delete(p);
                setSaving(uploads.current.size);
              });
            uploads.current.add(p);
          }
          setSaving(uploads.current.size);
        }
      }),
    [bridge],
  );

  // A snapshot (both ⇧ in any app) comes in as an image attachment.
  useEffect(
    () =>
      bridge.onSnapshot((path) => {
        setAttached((a) => addAll(a, [fromPath(path)]));
        input.current?.focus();
      }),
    [bridge],
  );

  // Text selected in a reply comes in as a quote, addressed to that mate.
  useEffect(
    () =>
      bridge.onQuote(({ mateId, text: q, note }) => {
        const m = ctx.current.open.find((c) => c.id === mateId);
        const mine = lastKey.current === `mate:${mateId}`;
        if (note !== undefined) {
          // A note waits in the strip and goes with your next message.
          setNotes((list) => addNote(list, { mateId, quote: q, note }));
        } else {
          const block = quoteBlock(q, m ? label(m) : undefined);
          // Another mate's draft swaps in first; the quote goes on top of it.
          if (mine) setText((t) => block + t);
          else inject.current = { text: block, attached: [] };
        }
        if (!mine) setTarget([{ kind: "mate", id: mateId }]);
        requestAnimationFrame(() => {
          const el = input.current;
          if (el)
            (el.focus(),
              el.setSelectionRange(el.value.length, el.value.length));
        });
      }),
    [bridge],
  );

  function attachFiles(files: File[]) {
    for (const file of files) {
      const p = upload(bridge, file)
        .then((a) => setAttached((list) => addAll(list, [a])))
        .catch((e) => setError(String((e as Error).message ?? e)))
        .finally(() => {
          uploads.current.delete(p);
          setSaving(uploads.current.size);
        });
      uploads.current.add(p);
    }
    setSaving(uploads.current.size);
  }

  // ---- the `+` menu: files and photos (Mod+U), folders, / commands, plugins ----
  /** The open menu's highlighted row, or null when it is shut. */
  const [plus, setPlus] = useState<number | null>(null);
  const plusRef = useRef<HTMLButtonElement>(null);
  const plusMenu = useRef<HTMLDivElement>(null);
  /** The `Plugins ›` submenu: shut, open on hover, or open with the keyboard in its search. */
  const [sub, setSub] = useState<null | "hover" | "keys">(null);
  const subMenu = useRef<HTMLDivElement>(null);
  const subClose = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The demo has no native picker: a plain file input stands in. */
  const fileInput = useRef<HTMLInputElement>(null);

  function closePlus(refocus = true) {
    setPlus(null);
    setSub(null);
    if (refocus) requestAnimationFrame(() => input.current?.focus());
  }

  async function pickAttachments(folders: boolean) {
    closePlus(false);
    // Clicked straight away: a browser only opens its picker inside the gesture.
    if (!folders && bridge.demo) return fileInput.current?.click();
    try {
      const paths = await bridge.pickFiles(folders);
      if (paths?.length)
        setAttached((a) =>
          addAll(
            a,
            paths.map((p) =>
              folders ? { ...fromPath(p), kind: "folder" } : fromPath(p),
            ),
          ),
        );
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
    input.current?.focus();
  }

  /** A `/` in the field opens the command menu. A draft goes to the stash first (Mod+S brings it back). */
  function startCommand() {
    closePlus(false);
    if (!text.startsWith("/")) {
      if (hasDraft()) {
        setStashList((l) => stash(l, { text, attached }));
        setAttached([]);
        setRecall(null);
        setCmdNote(
          t("Your draft is stashed. {key} on an empty field brings it back.", {
            key: keyLabel("Mod+S"),
          }),
        );
      }
      setText("/");
    }
    requestAnimationFrame(() => {
      const el = input.current;
      if (el)
        (el.focus(), el.setSelectionRange(el.value.length, el.value.length));
    });
  }

  const plusItems: {
    id: string;
    label: string;
    key?: string;
    sub?: boolean;
    icon: React.ReactNode;
    run(): void;
  }[] = [
    {
      id: "files",
      label: t("Add files or photos"),
      key: hint("attach-files"),
      icon: <PlusIcon kind="files" />,
      run: () => void pickAttachments(false),
    },
    {
      id: "folder",
      label: t("Add folder"),
      icon: <PlusIcon kind="folder" />,
      run: () => void pickAttachments(true),
    },
    {
      id: "commands",
      label: t("Slash commands"),
      key: "/",
      icon: <PlusIcon kind="commands" />,
      run: startCommand,
    },
    {
      id: "plugins",
      label: t("Plugins"),
      icon: <PlusIcon kind="plugins" />,
      sub: true,
      run: () => openSub("keys"),
    },
  ];
  const pluginsAt = plusItems.findIndex((i) => i.sub);

  function openSub(how: "hover" | "keys") {
    clearTimeout(subClose.current);
    setPlus(pluginsAt);
    setSub((s) => (how === "keys" || !s ? how : s));
  }

  /** Moving off `Plugins ›` shuts the submenu after a beat, so a diagonal move into it keeps it open. */
  function leaveSub() {
    clearTimeout(subClose.current);
    subClose.current = setTimeout(() => setSub(null), 300);
  }

  function backFromSub() {
    clearTimeout(subClose.current);
    setSub(null);
    setPlus(pluginsAt);
    plusMenu.current?.focus();
  }
  useEffect(() => () => clearTimeout(subClose.current), []);

  // The menu takes the keyboard while it is open; a click anywhere else shuts it.
  const plusOpen = plus !== null;
  useEffect(() => {
    if (!plusOpen) return;
    plusMenu.current?.focus();
    const outside = (e: PointerEvent) => {
      const at = e.target as Node;
      if (
        !plusRef.current?.contains(at) &&
        !plusMenu.current?.contains(at) &&
        !subMenu.current?.contains(at)
      )
        (setPlus(null), setSub(null));
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [plusOpen]);

  function plusKey(e: React.KeyboardEvent) {
    const n = plusItems.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSub(null);
      setPlus((i) => ((i ?? 0) + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if (
      e.key === "Enter" ||
      (e.key === "ArrowRight" && plusItems[plus ?? 0]?.sub)
    ) {
      e.preventDefault();
      plusItems[plus ?? 0]?.run();
    } else if (e.key === "ArrowLeft" && sub) {
      e.preventDefault();
      setSub(null);
    } else if (e.key === "Escape") {
      e.preventDefault();
      // The first Esc shuts the submenu, the next the menu.
      if (sub) setSub(null);
      else closePlus();
    } else if (e.key === "Tab") {
      closePlus(false);
    }
  }

  // ---- drafts, the stash, notes and context ----
  const textRef = useRef(text);
  textRef.current = text;
  /** A quote, or an undone message, waiting for the next target's draft to load. */
  const inject = useRef<Draft | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [contextIds, setContextIds] = useState<string[]>([]);
  /** Links picked from the `#` menu; the ones still in the text go with the message. */
  const [linked, setLinked] = useState<Linkable[]>([]);
  /** Set by typing, pasting or a `#` pick: edits to the same draft keep its links. */
  const keepLinks = useRef(false);
  const [stashList, setStashList] = useState<Stashed[]>(() => loadStash());
  const [stashOpen, setStashOpen] = useState(false);
  // ---- plan usage: the meter, and "send when limits reset" ----
  const [usage, setUsage] = useState<UsageView | null>(null);
  useEffect(() => {
    bridge
      .api<UsageView>("GET", "/v1/usage")
      .then(setUsage, () => setUsage(null));
    return bridge.onEvent((ev) => {
      if (ev.type === "usage") setUsage(ev.usage);
    });
  }, [bridge]);
  const limitedUntil =
    usage?.limited_until && usage.limited_until > Date.now()
      ? usage.limited_until
      : null;
  /** With a limit hit, ⏎ holds the message until the reset (click the chip to send now instead). */
  const [atReset, setAtReset] = useState(true);
  useEffect(() => {
    if (!limitedUntil) setAtReset(true);
  }, [limitedUntil]);

  // Switching who the bar talks to swaps in that mate's draft.
  useLayoutEffect(() => {
    if (lastKey.current === key) return;
    const s = switchDraft(drafts.current!, lastKey.current, key, {
      text: textRef.current,
      attached: attachedRef.current,
    });
    drafts.current = s.drafts;
    lastKey.current = key;
    const add = inject.current;
    inject.current = null;
    setText(add ? add.text + s.next.text : s.next.text);
    setAttached(add ? addAll(s.next.attached, add.attached) : s.next.attached);
    setRecall(null);
  }, [key]);

  // What's in the field is saved a moment after you stop typing.
  useEffect(() => {
    const t = setTimeout(() => {
      let all = new Map(drafts.current!);
      if (state.connected && open.length) all = pruneDrafts(all, open);
      const cur = { text, attached };
      if (!isEmpty(cur)) all.set(key, cur);
      saveDrafts(all);
    }, 400);
    return () => clearTimeout(t);
  }, [text, attached, key, open, state.connected]);

  useEffect(() => saveStash(stashList), [stashList]);

  // Notes and context for archived mates go away.
  useEffect(() => {
    if (!state.connected) return;
    const ids = new Set(open.map((c) => c.id));
    setNotes((l) =>
      l.every((n) => ids.has(n.mateId))
        ? l
        : l.filter((n) => ids.has(n.mateId)),
    );
    setContextIds((l) =>
      l.every((id) => ids.has(id)) ? l : l.filter((id) => ids.has(id)),
    );
  }, [open, state.connected]);

  // A mate's icon dragged onto the bar (Workspaces.tsx) joins as context.
  useEffect(() => {
    const onDrop = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!id) return;
      setContextIds((l) => (l.includes(id) ? l : [...l, id]));
      input.current?.focus();
    };
    window.addEventListener("ttyl:context", onDrop);
    return () => window.removeEventListener("ttyl:context", onDrop);
  }, []);

  /** Mod+S: stash what's in the field, or bring the newest stash back. */
  function stashKey() {
    if (hasDraft()) {
      setStashList((l) => stash(l, { text, attached }));
      setText("");
      setAttached([]);
      setRecall(null);
      setCmdNote(
        t("Stashed. {key} on an empty field brings it back, anywhere.", {
          key: keyLabel("Mod+S"),
        }),
      );
      return;
    }
    const [top, ...rest] = stashList;
    if (!top)
      return setCmdNote(
        t("Nothing stashed. {key} with a draft in the field stashes it.", {
          key: keyLabel("Mod+S"),
        }),
      );
    restoreStash(top, rest);
  }

  function restoreStash(
    s: Stashed,
    rest = stashList.filter((x) => x.id !== s.id),
  ) {
    // Whatever is in the field swaps into the stash, so nothing is lost.
    const cur = { text, attached };
    setStashList(isEmpty(cur) ? rest : stash(rest, cur));
    setText(s.text);
    setAttached(s.attached);
    setStashOpen(false);
    requestAnimationFrame(() => {
      const el = input.current;
      if (el)
        (el.focus(), el.setSelectionRange(el.value.length, el.value.length));
    });
  }

  // ---- slash commands and the model picker ----
  const [form, setForm] = useState<CommandForm | null>(null);
  const [cmdNote, setCmdNote] = useState<string | null>(null);
  /** The next new mate's model: `null` is the default agent's, `''` Claude Code on the profile's model. */
  const [newModel, setNewModel] = useState<string | null>(null);
  const [modelMenu, setModelMenu] = useState(false);
  /** The hub's hosts; with more than one, where the next new mate runs (`''` is here, docs/HOSTS.md). */
  const hosts = useHosts(bridge);
  const [newHost, setNewHost] = useState("");
  const hostRefs = useMemo(
    () => hosts.peers.map((p) => ({ id: p.id, name: p.name })),
    [hosts.peers],
  );
  // A host that went away takes the choice with it.
  useEffect(() => {
    if (newHost && !hosts.peers.some((p) => p.id === newHost)) setNewHost("");
  }, [hosts.peers, newHost]);
  /** Which agents this Mac has and their models, asked again when the model menu opens. */
  const agents = useAgents();
  useEffect(() => {
    if (modelMenu) void loadAgents(bridge);
  }, [modelMenu, bridge]);
  const defaults = useDefaults();
  useEffect(() => void loadDefaults(bridge), [modelMenu, bridge]);
  const [, setCommandsVersion] = useState(0);
  // ---- one prompt over the bar (docs/PROJECTS-PHASE-6.md, 6.0) ----
  const [slot, setSlot] = useState<Slot>(EMPTY);
  const prompt = slot.prompt;
  /** Opens `p` in place of the prompt or palette that is open. */
  const show = (p: Prompt) => (
    setPalette(false),
    setSlot((s) => openPrompt(s, p))
  );
  /** Closes `p` if it is still the one open: a roster that loses focus late never closes the next. */
  const dismiss = (p: Prompt) =>
    setSlot((s) => (s.prompt === p ? closePrompt(s) : s));
  // Mod+K from any ttyl window opens the palette here; again closes it. It
  // closes the open prompt first, as Esc would, so the prompt never comes back.
  const [palette, setPalette] = useState(false);
  const paletteOpen = useRef(palette);
  paletteOpen.current = palette;
  useEffect(
    () =>
      bridge.onPalette(() => {
        if (!paletteOpen.current) setSlot(closePrompt);
        setPalette(!paletteOpen.current);
      }),
    [bridge],
  );

  // ---- the inbox stack (Mod+0, docs/DESIGN.md "Inbox") ----
  const inbox = prompt?.kind === "inbox";
  const [expanded, setExpanded] = useState<Set<Attention>>(
    () => new Set(["needs_you"]),
  );
  const [sel, setSel] = useState<string | null>(null);
  const [archivedList, setArchivedList] = useState<ArchivedMate[]>([]);
  const [settledList, setSettledList] = useState<SessionView[]>([]);
  useEffect(
    () =>
      bridge.onEvent(
        (ev) =>
          ev.type === "session" &&
          setSettledList((l) => mergeSettled(l, ev.session)),
      ),
    [bridge],
  );
  const [laterMenu, setLaterMenu] = useState<{
    choices: LaterChoice[];
    active: number;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const groups = useMemo(
    () => groupMates(open, now, settledList),
    [open, now, settledList],
  );
  const settled = useMemo(
    () => settledRows(settledList, open),
    [settledList, open],
  );
  const rows = useMemo(
    () => inboxRows(groups, settled, archivedList, expanded),
    [groups, settled, archivedList, expanded],
  );
  const needsYou = needsYouCount(open, now);
  const oneMate =
    target.length === 1 && target[0]!.kind === "mate" ? target[0]!.id : null;
  const shownView = useShownView(oneMate);
  const viewHint =
    shownView === "terminal"
      ? t("The terminal takes your keys when you click into it")
      : shownView === "nvim"
        ? t("nvim takes your keys when you click into it")
        : null;
  const selIndex = useRef(0);

  function selectRow(row: InboxRow | undefined) {
    if (!row) return setSel(null);
    setSel(rowId(row));
    if (row.kind !== "archived") setTarget([{ kind: "mate", id: row.mate.id }]);
  }

  function openInbox() {
    setNow(Date.now());
    setLaterMenu(null);
    bridge
      .api<ArchivedMate[]>("GET", "/v1/archived")
      .then(setArchivedList, () => setArchivedList([]));
    bridge
      .api<SessionView[]>("GET", "/v1/sessions/settled")
      .then(setSettledList, () => setSettledList([]));
    const g = groupMates(ctx.current.open, Date.now(), settledList);
    const first: Attention = g.needs_you.length
      ? "needs_you"
      : g.working.length
        ? "working"
        : "needs_you";
    const exp = new Set<Attention>(["needs_you", first]);
    setExpanded(exp);
    selectRow(inboxRows(g, [], [], exp)[0]);
    show({ kind: "inbox" });
    input.current?.focus();
  }

  function closeInbox() {
    setSlot((s) => (s.prompt?.kind === "inbox" ? closePrompt(s) : s));
    setLaterMenu(null);
  }

  // Mod+0 from any ttyl window toggles the stack here.
  const inboxRef = useRef({ inbox, openInbox, closeInbox });
  inboxRef.current = { inbox, openInbox, closeInbox };
  useEffect(
    () =>
      bridge.onInbox(() =>
        inboxRef.current.inbox
          ? inboxRef.current.closeInbox()
          : inboxRef.current.openInbox(),
      ),
    [bridge],
  );

  // A row that leaves the list (answered, read, archived) hands the
  // selection to the one that took its place.
  useEffect(() => {
    if (!inbox) return;
    const i = rows.findIndex((r) => rowId(r) === sel);
    if (i >= 0) return void (selIndex.current = i);
    if (rows.length)
      selectRow(rows[Math.min(selIndex.current, rows.length - 1)]);
    else setSel(null);
  }, [inbox, rows, sel]);

  function moveSel(by: number) {
    if (!rows.length) return;
    const i = rows.findIndex((r) => rowId(r) === sel);
    selectRow(
      rows[Math.max(0, Math.min(rows.length - 1, (i < 0 ? 0 : i) + by))],
    );
  }

  /** ⇥: on to the next group that has rows, opening it. */
  function nextGroup(back: boolean) {
    const order: Attention[] = ["needs_you", "working", "later", "settled"];
    const cur = rows.find((r) => rowId(r) === sel);
    const at = cur?.kind === "mate" ? order.indexOf(cur.group) : cur ? 3 : -1;
    for (let k = 1; k <= 4; k++) {
      const g = order[(at + (back ? -k : k) + 8) % 4]!;
      const has =
        groups[g].length ||
        (g === "settled" && settled.length + archivedList.length);
      if (!has) continue;
      const exp = new Set(expanded).add(g);
      setExpanded(exp);
      const first = inboxRows(groups, settled, archivedList, exp).find((r) =>
        r.kind === "mate" ? r.group === g : g === "settled",
      );
      return selectRow(first);
    }
  }

  function toggleGroup(g: Attention) {
    const exp = new Set(expanded);
    if (exp.has(g)) exp.delete(g);
    else exp.add(g);
    setExpanded(exp);
  }

  const selRow = rows.find((r) => rowId(r) === sel);

  async function inboxAction(what: "open" | "settle" | "reopen", row = selRow) {
    if (!row) return;
    try {
      if (row.kind === "archived") {
        const m = await bridge.api<MateView>(
          "POST",
          `/v1/mates/${row.archived.id}/reopen`,
        );
        setArchivedList((l) => l.filter((c) => c.id !== row.archived.id));
        setTarget([{ kind: "mate", id: m.id }]);
        return void bridge.openBox(m.id, { focus: false });
      }
      if (row.kind === "session") {
        // A mate's settled session is its current one: its next message
        // wakes it there. Any other is resumed first.
        if (what === "settle") return;
        if (row.mate.session !== row.session.id)
          await bridge.api(
            "POST",
            `/v1/mates/${row.mate.id}/sessions/${row.session.id}/resume`,
          );
        setTarget([{ kind: "mate", id: row.mate.id }]);
        return void bridge.openBox(row.mate.id, { focus: false });
      }
      const id = row.mate.id;
      if (what === "open") void bridge.openBox(id, { focus: false });
      await bridge.api("PATCH", `/v1/mates/${id}`, {
        read: true,
        ...(what === "settle" && row.mate.later_until != null
          ? { later: "off" }
          : {}),
      });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  function startLater() {
    if (selRow?.kind !== "mate") return;
    const choices = laterChoices(Date.now());
    if (selRow.mate.later_until != null)
      choices.unshift({ label: t("Back now"), req: "off" });
    setLaterMenu({ choices, active: 0 });
  }

  async function pickLater(i: number) {
    const c = laterMenu?.choices[i];
    setLaterMenu(null);
    if (!c || selRow?.kind !== "mate") return;
    try {
      await bridge.api("PATCH", `/v1/mates/${selRow.mate.id}`, {
        later: c.req,
      });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  /** The stack's keys; true when one was used. */
  function inboxKey(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (laterMenu) {
      const n = laterMenu.choices.length;
      const pick = keyIndex(e, "later-pick");
      if (pick >= 0 && pick < n) return (void pickLater(pick), true);
      // → and ↓ move forward, ← and ↑ back.
      const move = keyIndex(e, "later-move");
      if (move >= 0)
        return (
          setLaterMenu({
            ...laterMenu,
            active: (laterMenu.active + (move < 2 ? 1 : n - 1)) % n,
          }),
          true
        );
      if (matches(e, "later-choose"))
        return (void pickLater(laterMenu.active), true);
      if (matches(e, "later-close")) return (setLaterMenu(null), true);
      return false;
    }
    const move = keyIndex(e, "inbox-move");
    if (move >= 0) return (moveSel(move === 1 ? 1 : -1), true);
    const group = keyIndex(e, "inbox-group");
    if (group >= 0) return (nextGroup(group === 1), true);
    if (matches(e, "inbox-open")) return (void inboxAction("open"), true);
    if (matches(e, "inbox-settle")) return (void inboxAction("settle"), true);
    if (matches(e, "inbox-later")) return (startLater(), true);
    // ⏎ on an empty field opens the row (or reopens an archived mate).
    if (matches(e, "inbox-enter") && !hasDraft() && selRow) {
      return (
        void inboxAction(selRow.kind === "archived" ? "reopen" : "open"),
        true
      );
    }
    if (matches(e, "inbox-close") && !text) return (closeInbox(), true);
    return false;
  }
  useEffect(
    () => onCommandsChanged(() => setCommandsVersion((v) => v + 1)),
    [],
  );
  // Plugin commands and skills join the slash menu as /<plugin>:<name>.
  useEffect(() => watchPlugins(bridge), [bridge]);
  // Claude Code's own commands (/compact, /goal…), as the open sessions report them.
  useEffect(() => setClaudeMates(open), [open]);
  const wsList = useWorkspaceList(bridge);
  const workspaceNumbers = [
    ...new Set([1, ...wsList.keys(), ...open.map((c) => c.workspace ?? 1)]),
  ].sort((a, b) => a - b);
  /** Project `n`'s roster in Mod-key order (lib/project.ts). */
  const rosterOf = (n: number) => projectRoster(n, wsList.get(n)?.lead, open);
  /** A roster picker's key for mate `c`: its Mod key in project `n`, without the Mod. */
  const pickKey = (n: number) => {
    const rows = rosterOf(n);
    return (c: MateView) => {
      const k = keyOf(rows, c.id);
      return k ? hint("pick", k - 1) : undefined;
    };
  };
  useEffect(() => {
    if (!cmdNote) return;
    const t = setTimeout(() => setCmdNote(null), 4000);
    return () => clearTimeout(t);
  }, [cmdNote]);

  // ---- voice (docs/DESIGN.md, "Voice") ----
  const [vmode, setVmode] = useState<VoiceMode>("off");
  const [live, setLive] = useState(false);
  const [levels, setLevels] = useState<number[]>([]);
  const [partial, setPartial] = useState("");
  const [pending, setPending] = useState<{ route: Route; id: number } | null>(
    null,
  );
  const [review, setReview] = useState<ReviewItem[]>([]);
  const [followUp, setFollowUp] = useState<FollowUp | null>(null);
  const [modelNote, setModelNote] = useState<string | null>(null);
  // Push to talk released, transcript not back yet: the orb shows it thinking.
  const [transcribing, setTranscribing] = useState(false);
  const wasLive = useRef(false);
  const ctx = useRef({ open, target, followUp, vmode, call });
  ctx.current = { open, target, followUp, vmode, call };
  const sendRef = useRef<(r: Route, spoken?: boolean) => Promise<void>>(
    async () => {},
  );

  useEffect(() => {
    bridge
      .voiceState()
      .then((s) => {
        setVmode(s.mode);
        setLive(s.live);
      })
      .catch(() => {});
    return bridge.onVoice((ev) => {
      switch (ev.kind) {
        case "state":
          setVmode(ev.mode);
          setLive(ev.live);
          if (wasLive.current && !ev.live && ev.mode === "push_to_talk")
            setTranscribing(true);
          if (ev.live) setTranscribing(false);
          wasLive.current = ev.live;
          if (!ev.live) setLevels([]);
          if (ev.live) setModelNote(null);
          return;
        case "level":
          return setLevels((l) => [...l.slice(-31), ev.level]);
        case "partial":
          return setPartial(ev.text);
        case "model":
          return setModelNote(
            ev.progress >= 1
              ? null
              : t("Downloading the speech model… {pct}%", {
                  pct: Math.round(ev.progress * 100),
                }),
          );
        case "error":
          setModelNote(null);
          setTranscribing(false);
          return setError(ev.message);
        case "final": {
          setPartial("");
          setTranscribing(false);
          const { open, target, followUp, call } = ctx.current;
          const d = decide(
            ev.text,
            ev.mode,
            open,
            target,
            followUp,
            Date.now(),
            !!call,
          );
          if (d.kind === "countdown") {
            setText(ev.text);
            setPending({ route: d.route, id: Date.now() });
          } else if (d.kind === "send") {
            if (d.followUp) setFollowUp(d.followUp);
            void sendRef.current(d.route, true);
          } else if (d.kind === "review") {
            setReview((items) =>
              pruneReview(
                [...items, { id: Date.now(), text: ev.text, at: Date.now() }],
                Date.now(),
              ),
            );
          }
        }
      }
    });
  }, [bridge]);

  // Silence transcribes to nothing and may never send a final.
  useEffect(() => {
    if (!transcribing) return;
    const t = setTimeout(() => setTranscribing(false), 8000);
    return () => clearTimeout(t);
  }, [transcribing]);

  // The send window: a voice transcript sends itself unless you act.
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => {
      setPending(null);
      void sendRef.current(pending.route, true);
    }, SEND_WINDOW_MS);
    return () => clearTimeout(t);
  }, [pending]);

  useEffect(() => {
    if (!review.length) return;
    const t = setInterval(
      () => setReview((items) => pruneReview(items, Date.now())),
      1000,
    );
    return () => clearInterval(t);
  }, [review.length > 0]);

  useEffect(() => {
    if (!followUp) return;
    const t = setTimeout(() => setFollowUp(null), followUp.until - Date.now());
    return () => clearTimeout(t);
  }, [followUp]);

  function micDown(e: React.PointerEvent<HTMLButtonElement>) {
    e.preventDefault();
    setError(null);
    if (e.altKey) {
      void bridge
        .voiceSetMode(vmode === "open_mic" ? "push_to_talk" : "open_mic")
        .catch((err) => setError(String(err)));
      return;
    }
    if (vmode === "open_mic") {
      void bridge.voiceSetMode("push_to_talk");
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    void bridge.voicePtt(true).catch((err) => setError(String(err)));
  }
  function micUp() {
    if (vmode !== "open_mic") void bridge.voicePtt(false).catch(() => {});
  }

  // Speech recognition learns the open mates' names, so "pam, …" routes.
  const mateNames = open.flatMap((c) => (c.name ? [c.name] : [])).join(",");
  useEffect(
    () =>
      void bridge
        .voiceSetMates(mateNames ? mateNames.split(",") : [])
        .catch(() => {}),
    [bridge, mateNames],
  );

  const wsRefs = useMemo(
    () =>
      workspaceNumbers.map((n) => ({ n, name: wsList.get(n)?.name ?? null })),
    [workspaceNumbers.join(","), wsList],
  );
  const typed = useMemo(
    () =>
      route(text, open, target, {
        workspaces: wsRefs,
        active: workspace,
        hosts: hostRefs,
      }),
    [text, open, target, wsRefs, workspace, hostRefs],
  );
  // The browser panel has the person's attention: the message goes to its page's comments.
  const aim = useSyncExternalStore(onBrowserAim, browserAim);
  const aimed =
    aim && aim.ws === workspace && !text.startsWith("/") ? aim : null;
  const r = pending?.route ?? typed;
  // What the targeted mate is waiting on you for (an approval, a merge or a
  // question with options), so it can be answered without leaving the bar.
  const askMate =
    target.length === 1 && target[0]!.kind === "mate"
      ? open.find((c) => c.id === (target[0] as { id: string }).id)
      : undefined;
  const askMessages = useMessages(bridge, askMate?.id ?? "");
  const ask: Ask | null = askMate
    ? pendingAsk(askMate.id, state.approvals, state.merges, askMessages)
    : null;
  // Your messages waiting behind its running turn.
  const queued = askMate?.queued ?? [];

  // ---- ↑ recalls earlier prompts: the mate's own history, or this bar's ----
  const [recall, setRecall] = useState<Recall | null>(null);
  const [barHistory, setBarHistory] = useState<string[]>([]);
  const history = useMemo(() => {
    if (!askMate) return barHistory;
    // Queued messages aren't history yet; they're in the queue strip.
    const waiting = new Set(queued.map((q) => q.id));
    return promptHistory(askMessages.filter((m) => !waiting.has(m.id)));
  }, [askMate?.id, askMessages, barHistory, queued]);
  useEffect(() => setRecall(null), [askMate?.id]);

  /** Takes a queued message back into the field to edit. */
  async function editQueued(q: QueuedMessage) {
    if (!askMate) return;
    setError(null);
    try {
      const back = await bridge.api<QueuedMessage>(
        "DELETE",
        `/v1/mates/${askMate.id}/queue/${q.id}`,
      );
      setText((t) => (t.trim() ? `${back.text}\n${t}` : back.text));
      input.current?.focus();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  async function queueAction(
    q: QueuedMessage,
    how: "now" | "steer" | "remove",
  ) {
    if (!askMate) return;
    setError(null);
    try {
      if (how === "now" || how === "steer")
        await bridge.api(
          "POST",
          `/v1/mates/${askMate.id}/queue/${q.id}/${how}`,
        );
      else await bridge.api("DELETE", `/v1/mates/${askMate.id}/queue/${q.id}`);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  // ---- the last route: its chip, Mod+Z and Mod+R (docs/PROJECTS-PHASE-4.md, 4.5) ----
  /** The bar's last routed send; `open` shows the mate's box once ttyld decides. */
  const [lastRoute, setLastRoute] = useState<
    (SentRoute & { open: boolean }) | null
  >(null);
  const lastRouteRef = useRef(lastRoute);
  lastRouteRef.current = lastRoute;
  // The chip goes after 30 seconds; Mod+K keeps both moves until the next send.
  const [, setChipGone] = useState(0);
  useEffect(() => {
    const left = lastRoute ? lastRoute.at + ROUTE_KEYS_MS - Date.now() : 0;
    if (left <= 0) return;
    const id = setTimeout(() => setChipGone((n) => n + 1), left);
    return () => clearTimeout(id);
  }, [lastRoute]);
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        const last = lastRouteRef.current;
        if (ev.type !== "route" || !last || ev.route.id !== last.route.id)
          return;
        const to = routedTo(ev.route);
        if (
          last.route.state === "deciding" &&
          ev.route.state === "delivered" &&
          last.open &&
          to
        )
          void bridge.openBox(to, { focus: false });
        setLastRoute({ ...last, route: ev.route });
      }),
    [bridge],
  );

  /** Takes a route's message back into the field, addressed to nobody so ⏎ routes it again. */
  async function undoRoute(r: RouteView) {
    setError(null);
    try {
      const back = await bridge.api<UndoneRoute>(
        "POST",
        `/v1/routes/${r.id}/undo`,
      );
      if (lastRouteRef.current?.route.id === r.id) setLastRoute(null);
      const files = back.attachments ?? [];
      if (target.length) {
        inject.current = { text: back.text, attached: files };
        setTarget([]);
      } else {
        setText((cur) => (cur.trim() ? `${back.text}\n${cur}` : back.text));
        setAttached((a) => addAll(a, files));
      }
      setCmdNote(t("Undone. Your message is back in the field."));
      requestAnimationFrame(() => {
        const el = input.current;
        if (el)
          (el.focus(), el.setSelectionRange(el.value.length, el.value.length));
      });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  /** Sends a route's message to mate `id` instead, on a new route. */
  async function reassignRoute(r: RouteView, id: string) {
    setError(null);
    try {
      // A proposal goes to a mate there is through its accept (4.6).
      const move = r.state === "proposed" ? "accept" : "reassign";
      const next = await bridge.api<RouteView>(
        "POST",
        `/v1/routes/${r.id}/${move}`,
        { mate_id: id },
      );
      setLastRoute(
        chipped(next) ? { route: next, at: Date.now(), open: true } : null,
      );
      void bridge.openBox(id, { focus: false });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
    input.current?.focus();
  }

  /** The roster a route's message can go to instead: its project's mates but the one it's with. */
  function reassignList(r: RouteView): PaletteAction[] {
    const from = routedTo(r);
    const n = r.workspace ?? workspace;
    const keyFor = pickKey(n);
    return rosterOf(n)
      .map((row) => row.mate)
      .filter((c) => c.id !== from)
      .map((c) => ({
        id: `reassign:${c.id}`,
        group: "Mates" as const,
        label: label(c),
        hint: c.role ?? statusLabel(c.status),
        keys: keyFor(c),
        run: () => void reassignRoute(r, c.id),
      }));
  }

  const moveRef = useRef<(r: RouteView, move: RouteMove) => void>(() => {});
  moveRef.current = (r, move) => {
    if (move === "undo") (setPalette(false), void undoRoute(r));
    else show({ kind: "reassign", route: r });
  };
  // A route chip's menu in a box.
  useEffect(
    () => bridge.onAskRoute(({ route: r, move }) => moveRef.current(r, move)),
    [bridge],
  );
  /** The last route while an undo or a reassign may apply to it. */
  const movableRoute =
    lastRoute && movable(lastRoute.route) ? lastRoute.route : null;
  const routeChip =
    lastRoute &&
    chipped(lastRoute.route) &&
    Date.now() - lastRoute.at < ROUTE_KEYS_MS
      ? lastRoute.route
      : null;
  const nameOfMate = (id: string) => {
    const c = open.find((x) => x.id === id);
    return c ? label(c) : t("a closed mate");
  };

  // ---- proposed mates: the card, ⏎, 1–9 and Esc (docs/PROJECTS-PHASE-4.md, 4.6) ----
  /** Open proposals of a new mate, oldest first. */
  const [proposals, setProposals] = useState<RouteView[]>([]);
  /** The proposal Mod+K "Answer the proposal…" put on the card. */
  const [pickedProposal, setPickedProposal] = useState<string | null>(null);
  useEffect(() => {
    // An older ttyld has none.
    const list = (which: string) =>
      bridge
        .api<RouteView[]>("GET", `/v1/routes/${which}`)
        .catch(() => [] as RouteView[]);
    const load = () =>
      void Promise.all([list("proposed"), list("asking")]).then(([p, a]) =>
        setProposals([...p, ...a]),
      );
    load();
    const offConn = bridge.onConnection((up) => up && load());
    const off = bridge.onEvent(
      (ev) =>
        ev.type === "route" && setProposals((l) => withProposal(l, ev.route)),
    );
    return () => (off(), offConn());
  }, [bridge]);
  const proposal = shownProposal(proposals, workspace, pickedProposal);
  const otherProposals = proposals.filter((r) => r.id !== proposal?.id);
  const wsNames = useMemo(
    () => new Map([...wsList.values()].map((w) => [w.n, w.name] as const)),
    [wsList],
  );

  /** An answer to the card on its way: another ⏎ or Esc before it lands does nothing. */
  const cardBusy = useRef(false);

  /** ⏎ on the card: the proposed mate starts and gets the message. */
  async function acceptProposal(r: RouteView) {
    if (cardBusy.current) return;
    cardBusy.current = true;
    setError(null);
    try {
      const done = await bridge.api<RouteView>(
        "POST",
        `/v1/routes/${r.id}/accept`,
        {},
      );
      setProposals((l) => l.filter((x) => x.id !== r.id));
      setLastRoute(
        chipped(done) ? { route: done, at: Date.now(), open: true } : null,
      );
      const to = routedTo(done);
      if (to) void bridge.openBox(to, { focus: false });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      cardBusy.current = false;
    }
    input.current?.focus();
  }

  /**
   * Esc on the card: your message goes back in the field; a mate's handoff
   * is declined, and it hears so; an import's proposed mate is declined.
   */
  async function putBack(r: RouteView) {
    if (cardBusy.current) return;
    cardBusy.current = true;
    setError(null);
    try {
      if (!r.from && givable(r)) return await undoRoute(r);
      await bridge.api<UndoneRoute>("POST", `/v1/routes/${r.id}/undo`);
      setProposals((l) => l.filter((x) => x.id !== r.id));
      const p =
        r.decision && "propose" in r.decision ? r.decision.propose : null;
      setCmdNote(
        r.from
          ? t("Declined. {name} hears that nobody got it.", {
              name: nameOfMate(r.from),
            })
          : t("Declined. {name} won’t start.", { name: p?.name ?? "" }),
      );
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      cardBusy.current = false;
    }
  }

  /** 1–9 on the card: the mate on that key in the proposal's project gets the message instead. */
  function giveTo(r: RouteView, n: number): boolean {
    const c = mateOnKey(rosterOf(r.workspace ?? workspace), n);
    if (c) void reassignRoute(r, c.id);
    return !!c;
  }

  /** Mod+K "Answer the proposal…": the ones the card isn't showing. */
  function proposalList(): PaletteAction[] {
    return otherProposals.map((r) => ({
      id: `proposal:${r.id}`,
      group: "Mates" as const,
      label: proposalLine(r),
      hint: r.from
        ? t("from {name}", { name: nameOfMate(r.from) })
        : givable(r)
          ? r.text
          : t("from the import into {project}", {
              project: projectName(r.workspace ?? 1, wsNames),
            }),
      run: () => setPickedProposal(r.id ?? null),
    }));
  }

  async function answerAsk(how: "yes" | "no" | number) {
    if (!ask || !askMate) return;
    setError(null);
    try {
      if (ask.kind === "approval" && typeof how === "string") {
        await bridge.api("POST", `/v1/approvals/${ask.approval.id}`, {
          behavior: how === "yes" ? "allow" : "deny",
        });
      } else if (ask.kind === "merge" && typeof how === "string") {
        await bridge.api(
          "POST",
          `/v1/merges/${ask.merge.id}`,
          how === "yes"
            ? { action: "merge" }
            : { action: "decline", note: null },
        );
      } else if (ask.kind === "memory_pass" && typeof how === "string") {
        await bridge.api("POST", `/v1/memory-passes/${ask.pass.id}`, {
          action: how === "yes" ? "accept" : "reject",
        });
      } else if (ask.kind === "options" && typeof how === "number") {
        const o = ask.options[how];
        if (!o) return;
        // The box's answer buttons, shown in the bar.
        await bridge.api("POST", "/v1/messages", {
          targets: { all: false, ids: [askMate.id], names: [] },
          text: o,
          new_name: null,
          via: "box",
        });
        setSent(`→ ${label(askMate)}: ${o}`);
        setTimeout(() => setSent(null), 1500);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  const archivedSticky = target.some(
    (t) => t.kind === "mate" && !open.some((c) => c.id === t.id),
  );

  // Mention autocomplete: an @word being typed, at the start or mid-sentence.
  const mention = /(?:^|\s)@([\w-]*(?::[\w-]*)?)$/.exec(text);
  // Only the leading run of mentions can start a new mate.
  const leadingRun = /^(?:\s*@[\w:-]+\s+)*\s*@[\w-]*$/.test(text);
  const slashName = /^\/(\S*)$/.exec(text);
  const slashArgs = /^\/(\S+)\s+([\s\S]*)$/.exec(text);
  // `#` links: mates, helpers, and the addressed mate's named subagents.
  const hash = slashName || slashArgs ? null : hashQuery(text);
  const hashOwner =
    hash === null
      ? null
      : (open.find((c) =>
          target.some((x) => x.kind === "mate" && x.id === c.id),
        ) ?? null);
  const [subs, setSubs] = useState<{
    mate: string;
    list: SubagentView[];
  } | null>(null);
  const hashOpen = hash !== null;
  // Asked again each time the menu opens, so subagents started since show up.
  useEffect(() => {
    if (!hashOwner) return;
    let live = true;
    bridge
      .api<SubagentView[]>("GET", `/v1/mates/${hashOwner.id}/subagents`)
      .catch(() => [] as SubagentView[])
      .then((list) => live && setSubs({ mate: hashOwner.id, list }));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hashOwner?.id, hashOpen]);
  const options: Option[] = useMemo(() => {
    if (slashName) {
      return matchCommands(slashName[1]!.toLowerCase()).map((c) => ({
        key: `cmd:${c.name}`,
        insert: c.name,
        kind: "command" as const,
        render: (
          <>
            <span className="mono">/{c.name}</span>
            {c.usage && <span className="dim mono usage">{c.usage}</span>}
          </>
        ),
        hint: c.description,
      }));
    }
    if (slashArgs) {
      const cmd = allCommands().find(
        (c) => c.name === slashArgs[1]!.toLowerCase(),
      );
      if (!cmd?.complete) return [];
      const typedArgs = slashArgs[2]!;
      return cmd
        .complete(typedArgs, commandContext())
        .filter((a) => a.value.trim() !== typedArgs.trim())
        .map((a) => ({
          key: `arg:${a.value}`,
          insert: `/${cmd.name} ${a.value}`,
          kind: "arg" as const,
          render: <span className="mono">{a.label}</span>,
          hint: a.hint,
        }));
    }
    if (hash !== null) {
      const all = [
        ...mateLinkables([...open, ...state.helpers]),
        ...(hashOwner && subs?.mate === hashOwner.id
          ? subagentLinkables(subs.list, hashOwner)
          : []),
      ];
      return matchLinkables(all, hash).map((l) => ({
        key: l.key,
        insert: l.token,
        kind: "link" as const,
        link: l,
        render: (
          <>
            <span className="mono">{l.token}</span>
            {l.title !== l.token && <> {l.title}</>}
          </>
        ),
        hint: l.hint,
      }));
    }
    if (!mention) return [];
    const q = mention[1]!.toLowerCase();
    const out: Option[] = open
      .filter(
        (c) => !q || c.name?.startsWith(q) || String(c.number).startsWith(q),
      )
      .map((c) => ({
        key: c.id,
        insert: c.name ?? String(c.number),
        render: (
          <>
            <Glyph slot={c.slot} size={16} />
            <span className="mono">#{c.number}</span>{" "}
            {c.name ?? <span className="dim">{t("unnamed")}</span>}
          </>
        ),
        hint: statusLabel(c.status),
      }));
    if ("all".startsWith(q) && open.length)
      out.push({
        key: "all",
        insert: "all",
        render: <>all</>,
        hint: tn(open.length, "{n} mate", "{n} mates"),
      });
    // `@call` on its own turns the workspace into a call.
    if ("call".startsWith(q) && /^\s*@[\w-]*$/.test(text))
      out.push({
        key: "call",
        insert: "call",
        render: <>call</>,
        hint: t("a call with this workspace"),
      });
    if (call && "unhinged".startsWith(q) && /^\s*@[\w-]*$/.test(text))
      out.push({
        key: "unhinged",
        insert: "unhinged",
        render: <>unhinged</>,
        hint: t("the mates roast you, in this call only"),
      });
    // `@workspace:2` reaches every mate in workspace 2. Typing `@w`, a
    // workspace's number after `workspace:`, or its name offers them.
    if (q) {
      const ref = q.startsWith(`${WORKSPACE_WORD}:`)
        ? q.slice(WORKSPACE_WORD.length + 1)
        : null;
      const word = ref === null && `${WORKSPACE_WORD}:`.startsWith(q);
      for (const n of workspaceNumbers) {
        const name = wsList.get(n)?.name ?? null;
        const slug = name ? workspaceSlug(name) : "";
        const hit =
          word ||
          (ref !== null
            ? !ref ||
              String(n).startsWith(ref) ||
              (!!slug && slug.startsWith(ref))
            : !!slug && slug.startsWith(q));
        if (!hit) continue;
        const count = matesIn(open, n).length;
        out.push({
          key: `ws:${n}`,
          insert: `${WORKSPACE_WORD}:${n}`,
          render: (
            <>
              <span className="mono">workspace:{n}</span>{" "}
              {name && <span className="dim">{name}</span>}
            </>
          ),
          hint: count
            ? tn(count, "{n} mate", "{n} mates")
            : t("empty · starts a mate"),
        });
      }
    }
    if (
      leadingRun &&
      q &&
      /^[a-z][a-z0-9-]*$/.test(q) &&
      !open.some((c) => c.name === q) &&
      !RESERVED_NAMES.includes(q) &&
      q !== WORKSPACE_WORD
    )
      out.push({
        key: "new",
        insert: q,
        render: tx("new mate named {name}", { name: <b>{q}</b> }),
        hint:
          workspaceNumbers.length > 1
            ? t("in {ws} · @{name}:2 for another workspace", {
                ws: workspace,
                name: q,
              })
            : undefined,
      });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mention?.[1],
    leadingRun,
    open,
    text,
    wsList,
    workspace,
    hash,
    hashOwner,
    subs,
    state.helpers,
  ]);

  /** Whether ↑↓ moved in the menu since it last changed. */
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    setActive(0);
    setMoved(false);
  }, [options.length]);
  // Text swapped in whole (another draft, history, a stash, a send) drops the picked links.
  useEffect(() => {
    if (!keepLinks.current) setLinked([]);
    keepLinks.current = false;
  }, [text]);
  // The menu is a prompt too: it opens over what is typed, and once Esc or
  // Mod+K shuts it, it stays shut until the text changes.
  const hasOptions = options.length > 0;
  useEffect(
    () => setSlot((s) => syncOptions(s, text, hasOptions)),
    [text, hasOptions],
  );
  const menu = prompt?.kind === "options" && hasOptions;
  // A long menu scrolls; keep the picked row in sight.
  useEffect(() => {
    document
      .querySelector(".bar-float .popover .row.active")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  // The field grows up to TEXT_MAX_H, over the boxes (Window.tsx keeps
  // their room fixed); past one line the bar lifts off them (`.expanded`).
  const [tall, setTall] = useState(false);
  useEffect(() => {
    const t = input.current;
    if (!t) return setTall(false);
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, TEXT_MAX_H)}px`;
    setTall(t.scrollHeight > TEXT_ONE_LINE_H);
  }, [text]);

  function pick(o: Option) {
    if (o.kind === "command") setText(`/${o.insert} `);
    else if (o.kind === "arg")
      setText(o.insert.endsWith(" ") ? o.insert : `${o.insert}`);
    else if (o.kind === "link" && o.link) {
      const l = o.link;
      keepLinks.current = true;
      setText(insertLink(text, o.insert));
      setLinked((ls) => [...ls.filter((x) => x.key !== l.key), l]);
    } else setText(text.replace(/@[\w-]*(?::[\w-]*)?$/, `@${o.insert} `));
    input.current?.focus();
  }

  /** The mates a command or the model picker acts on. */
  function addressed(): string[] {
    const ts = text.startsWith("/") ? target : r.targets;
    if (ts.some((t) => t.kind === "all")) return open.map((c) => c.id);
    return targetIds(ts).filter((id) => open.some((c) => c.id === id));
  }

  async function chooseModel(model: string | null) {
    const ids = addressed();
    if (!ids.length)
      return setNewModel(model ?? (defaultModel(defaults) ? "" : null));
    for (const id of ids)
      await bridge.api("PATCH", `/v1/mates/${id}`, { model: model ?? "" });
  }

  function commandContext(): CommandContext {
    return {
      bridge,
      state,
      targets: addressed(),
      async send(line) {
        const ids = addressed();
        // A command goes to the sticky target (`addressed`).
        await bridge.api<SendResult>("POST", "/v1/messages", {
          targets: { all: false, ids, names: [] },
          text: line,
          new_name: null,
          via: "sticky",
        });
        setSent(
          `→ ${ids.map((id) => label(open.find((c) => c.id === id)!)).join(", ")}`,
        );
        setTimeout(() => setSent(null), 1500);
      },
      openForm: (f) => setForm(f),
      workspaces: workspaceNumbers,
      active: workspace,
      setWorkspace,
      chooseModel,
      hosts: hosts.peers.map((p) => ({
        id: p.id,
        name: p.name,
        online: p.online,
      })),
      hereName: hosts.here?.name,
      chooseHost: (id) => setNewHost(id),
      openHosts: () => show({ kind: "hosts" }),
    };
  }

  /** Runs a `/command` line. False when the line isn't one. */
  async function runCommand(line: string): Promise<boolean> {
    const parsed = parseCommand(line);
    if (!parsed) return false;
    const cmd = allCommands().find((c) => c.name === parsed.name);
    setError(null);
    if (!cmd) {
      setError(
        t(
          "There's no /{name} command. Type / to see them, or start with \\ to send the line as text.",
          { name: parsed.name },
        ),
      );
      return true;
    }
    setBusy(true);
    try {
      const out = await cmd.run(parsed.args, commandContext());
      setText("");
      if (out?.error) setError(out.error);
      if (out?.note) setCmdNote(out.note);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
    return true;
  }

  function paletteList() {
    const focus = () => requestAnimationFrame(() => input.current?.focus());
    const names = new Map(
      [...wsList.values()].flatMap((w) =>
        w.name ? [[w.n, w.name] as const] : [],
      ),
    );
    const roster = rosterCalls(bridge, names);
    const say = (done: Promise<string>) =>
      void done.then(setCmdNote, (e) =>
        setError(String((e as Error).message ?? e)),
      );
    return paletteActions(
      {
        mates: open,
        workspaces: workspaceNumbers,
        active: workspace,
        commands: allCommands(),
        runs,
        backlog: backlog.length,
        names,
        picks: new Map([...wsList.values()].map((w) => [w.n, w.lead])),
        lastRoute: movableRoute && routeLine(movableRoute, nameOfMate),
        proposals: otherProposals.length,
        panel: open.find((m) => m.id === ringed),
        peers: hosts.peers.length,
      },
      {
        talkTo: (m) => targetMate(m),
        openBox: (m) => void bridge.openBox(m.id, { focus: true }),
        stop: (m) =>
          void bridge.api("POST", `/v1/mates/${m.id}/stop`).then(
            () => setCmdNote(`Stopped ${label(m)}.`),
            (e) => setError(String((e as Error).message ?? e)),
          ),
        archive: (m) => void bridge.askArchive(m.id),
        sessions: (m) => void bridge.askSessions(m.id),
        reassignRun: (r) =>
          r.active && show({ kind: "move", session: r.active }),
        pickUp: () => show({ kind: "pickup", session: null }),
        // An explicit new mate: with no target, the router picks one.
        newMate: () => (setTarget([{ kind: "new", name: "" }]), focus()),
        everyMate: () => (setTarget([{ kind: "all" }]), focus()),
        inbox: () => openInbox(),
        hosts: () => show({ kind: "hosts" }),
        switchWorkspace: (n) => (
          setWorkspace(n),
          setCmdNote(t("In workspace {n}: new mates start here.", { n })),
          focus()
        ),
        newWorkspace: () => void runCommand("/workspace create"),
        workspaceSettings: (n) => void bridge.showManage("workspaces", n),
        inboxColumn: () => void bridge.toggleInboxColumn(),
        arrange: () => void bridge.arrangeBoxes(),
        browser: () =>
          void bridge.openBox(browserTile(workspace), { focus: true }),
        minimizeAll: () => void bridge.minimizeAll(),
        cycle: () => void bridge.cycleBoxes(),
        view: (m, view) => void bridge.askView(m.id, view),
        settings: (t) =>
          void bridge.showManage(t, t === "workspaces" ? workspace : undefined),
        setup: () => void bridge.showOnboarding(),
        importProjects: () => void bridge.showImport(),
        command: (name) => {
          setText(`/${name} `);
          focus();
        },
        makeGlobal: (m) => say(roster.makeGlobal(m)),
        invite: (m, n) => say(roster.invite(m, n)),
        uninvite: (m, n) => say(roster.uninvite(m, n)),
        // Its box shows the new session, and the next line you type goes to it.
        startIn: (m, n) =>
          say(roster.startIn(m, n).then((note) => (targetMate(m), note))),
        openMemory: (of) =>
          void bridge
            .openMemory(of)
            .catch((e) => setError(String((e as Error).message ?? e))),
        journal: (m) => void bridge.openJournal(m.id),
        makeLead: (m, n) => say(roster.makeLead(m, n)),
        setRole: (m) => void bridge.askRole(m.id),
        newRoutine: (m) =>
          void bridge.showManage("workspaces", m.workspace ?? 1, {
            mate: m.name!,
          }),
        undoRoute: () => movableRoute && moveRef.current(movableRoute, "undo"),
        reassignRoute: () =>
          movableRoute && moveRef.current(movableRoute, "reassign"),
        answerProposal: () => show({ kind: "answer" }),
        openProject: (n) => void bridge.showProject(n),
      },
    );
  }

  // ---- a session or a run's step to another mate (docs/PROJECTS-PHASE-4.md, 4.7) ----
  /** The newest runs, for Mod+K's "Reassign the current step of …". */
  const runs = useRuns(bridge);
  // A box's session menu or the huddle's run row.
  useEffect(
    () => bridge.onAskReassign((s) => show({ kind: "move", session: s })),
    [bridge],
  );

  /** Gives session `s`, with its messages, to mate `c`. Its mate wraps it up first when it is working in it. */
  async function reassignSession(s: SessionView, c: MateView) {
    setError(null);
    try {
      const now = await bridge.api<SessionView>(
        "POST",
        `/v1/sessions/${s.id}/reassign`,
        { mate_id: c.id },
      );
      const from = open.find((x) => x.id === now.mate_id);
      setCmdNote(
        now.mate_id === c.id || !from
          ? t("Reassigned “{title}” to {name}.", {
              title: s.title,
              name: label(c),
            })
          : t("{from} wraps up “{title}” first, then it goes to {name}.", {
              from: label(from),
              title: s.title,
              name: label(c),
            }),
      );
      void bridge.openBox(c.id, { focus: false });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
    input.current?.focus();
  }

  /** The mates a session can go to: its project's roster but the mate that has it. */
  function sessionReassignList(s: SessionView): PaletteAction[] {
    const n = s.workspace ?? workspace;
    const keyFor = pickKey(n);
    return rosterOf(n)
      .map((row) => row.mate)
      .filter((c) => c.id !== s.mate_id)
      .map((c) => ({
        id: `move:${c.id}`,
        group: "Mates" as const,
        label: label(c),
        hint: c.role ?? statusLabel(c.status),
        keys: keyFor(c),
        run: () => void reassignSession(s, c),
      }));
  }

  // ---- a backlog session to a mate (docs/PROJECTS-PHASE-5.md, 5.4) ----
  /** The active project's backlog, for Mod+K's "Pick up from the backlog…". */
  const backlog = useBacklog(bridge, workspace);
  // The pickup closes when the project changes: its list was that project's.
  useEffect(
    () => setSlot((s) => (s.prompt?.kind === "pickup" ? closePrompt(s) : s)),
    [workspace],
  );

  /** Mate `c` picks `s` up, and moves in once it is idle. */
  async function pickUpSession(s: SessionView, c: MateView) {
    setError(null);
    try {
      await pickUp(bridge, s, c);
      setCmdNote(
        t("{name} picked up “{title}”.", { name: label(c), title: s.title }),
      );
      void bridge.openBox(c.id, { focus: false });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
    input.current?.focus();
  }

  /** Mod+1–Mod+9: the current project's mate on that key; a key with no mate says so. */
  function targetKey(k: number) {
    const c = mateOnKey(rosterOf(workspace), k);
    if (c) return targetMate(c);
    setCmdNote(
      t("No mate on {key} in {project}.", {
        key: hint("mate", k - 1)!,
        project: projectName(workspace, wsNames),
      }),
    );
    input.current?.focus();
  }

  /** Alt+Mod+1–Alt+Mod+9: the project at position `k`, so the keys close up when one is deleted. */
  function switchProject(k: number) {
    const n = workspaceNumbers[k - 1];
    if (n === undefined)
      return setCmdNote(
        t("There's no workspace {n}. /workspace create makes one.", { n: k }),
      );
    setWorkspace(n);
    setCmdNote(t("In workspace {n}: new mates start here.", { n }));
  }

  const numberKeyRef = useRef({ targetKey, switchProject });
  numberKeyRef.current = { targetKey, switchProject };
  useEffect(
    () =>
      bridge.onNumberKey((which, n) =>
        which === "mate"
          ? numberKeyRef.current.targetKey(n)
          : numberKeyRef.current.switchProject(n),
      ),
    [bridge],
  );

  function targetMate(c: MateView) {
    setTarget([{ kind: "mate", id: c.id }]);
    // The caret stays in the field: keep typing to the mate at once.
    input.current?.focus();
    void bridge
      .openBox(c.id, { focus: false })
      .then(() => input.current?.focus());
  }

  /** Stops whichever addressed mates are working (Mod+. or the ■ button). */
  async function stopAddressed() {
    const ids = runningOf(addressed(), open);
    if (!ids.length) return;
    setError(null);
    try {
      await Promise.all(
        ids.map((id) => bridge.api("POST", `/v1/mates/${id}/stop`)),
      );
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  /** `spoken` marks a voice transcript, so replies to it can talk back. */
  /** `steer` hands it to a mate mid-turn instead of queueing it (⌥⏎). */
  /** `background` (Mod+Enter) opens nothing: the mate works unseen and the bar
   * is free for the next thing. */
  async function send(
    via: Route = r,
    spoken = false,
    steer = false,
    background = false,
  ) {
    if (!spoken && via === typed && text.startsWith("/") && !busy) {
      if (await runCommand(text)) return;
    }
    if (aimed && via === typed && !spoken) {
      const body = text.trim();
      if (!body) return;
      setText("");
      void bridge.browserSend(aimed.ws, aimedMessage(aimed, body));
      return;
    }
    if (via.mode) {
      setText("");
      void bridge.showCall(via.mode);
      return;
    }
    if (call && !via.targets.length)
      via = {
        ...via,
        targets: [
          { kind: "workspace", n: workspace, ids: callers.map((c) => c.id) },
        ],
      };
    const toIds = targetIds(via.targets);
    const toAll = via.targets.some((t) => t.kind === "all");
    const withNotes = forTargets(notes, toIds, toAll);
    const extras = withNotes.length > 0 || contextIds.length > 0;
    if (
      busy ||
      (!via.text.trim() &&
        !extras &&
        !attachedRef.current.length &&
        !uploads.current.size) ||
      (archivedSticky && via === typed)
    )
      return;
    setBusy(true);
    setError(null);
    setPending(null);
    try {
      // A paste still saving goes with the message once it is saved.
      if (uploads.current.size) await Promise.all([...uploads.current]);
      if (!via.text.trim() && !extras && !attachedRef.current.length) return;
      // In a call, what you share goes with what you say, so every mate it reaches sees it.
      const frames = call
        ? await callFrames(bridge, workspace, attachedRef.current.length)
        : [];
      const files = [
        ...attachedRef.current,
        ...frames.map((path) => ({ path })),
      ];
      // New mates join the workspace you are in (or the one `@name:N`
      // named), on the model picked for them.
      const base = toRequest(via, workspace);
      const contextMates = contextIds.flatMap((id) =>
        open.filter((c) => c.id === id),
      );
      if (extras) base.text = compose(via.text, withNotes, contextMates, toIds);
      const footer = linkedFooter(via.text, linked);
      if (footer) base.text = `${base.text}\n\n${footer}`;
      const hold = limitedUntil != null && atReset && !steer;
      const req = {
        ...base,
        new_model: newModel,
        attachments: files.map((a) => ({ path: a.path })),
        ...(steer ? { steer: true } : {}),
        ...(hold ? { at_reset: true } : {}),
        tone: callTone(call),
      };
      // A new mate on another host (`@linux-box`, `/host`, the host button):
      // it starts there first, then the message goes to it (docs/HOSTS.md).
      const lone = !base.targets.all && !base.targets.ids.length;
      const onHost = lone && !call ? (via.host ?? newHost) : "";
      const made = onHost
        ? await bridge.api<MateView>("POST", "/v1/mates", {
            ...(base.new_name ? { name: base.new_name } : {}),
            workspace: base.new_workspace ?? workspace,
            ...(newModel !== null ? { model: newModel } : {}),
            host: onHost,
          })
        : null;
      const res = await bridge.api<SendResult>(
        "POST",
        "/v1/messages",
        made
          ? {
              ...req,
              targets: { all: false, ids: [made.id], names: [] },
              new_name: null,
              new_workspace: null,
              route: undefined,
              via: "new",
            }
          : req,
      );
      if (res.created.length || made) setNewModel(null);
      if (made) setNewHost("");
      if (spoken)
        void bridge
          .speechExpect(res.deliveries.map((d) => d.msg_id))
          .catch(() => {});
      const names = res.deliveries.map((d) => {
        const c =
          open.find((x) => x.id === d.mate_id) ??
          (made?.id === d.mate_id ? made : undefined);
        return c
          ? label(c)
          : req.new_name
            ? t("new: {name}", { name: req.new_name })
            : t("new mate");
      });
      // A routed message's chip shows above the field, and the field stays
      // free; any other send ends the last route's chip.
      setLastRoute(
        res.route
          ? { route: res.route, at: Date.now(), open: !background }
          : null,
      );
      if (res.route) {
        // ttyld decides; the chip follows its route event.
      } else if (background) {
        const created =
          made ??
          (res.created.length
            ? await bridge
                .api<MateView>("GET", `/v1/mates/${res.created[0]}`)
                .catch(() => null)
            : null);
        setSent(
          backgroundNote(
            created ? [label(created)] : names,
            created?.workspace,
            created?.number,
          ),
        );
      } else {
        setSent(
          hold
            ? t("→ {names} at {time}", {
                names: names.join(", "),
                time: resetLabel(limitedUntil + 60_000),
              })
            : `→ ${names.join(", ")}`,
        );
      }
      if (!res.route) setTimeout(() => setSent(null), background ? 3000 : 1500);
      setText("");
      setAttached([]);
      setRecall(null);
      if (withNotes.length)
        setNotes((l) => l.filter((n) => !withNotes.includes(n)));
      setContextIds([]);
      setLinked([]);
      setBarHistory((h) => remember(h, via.text));
      if (background) {
        // Sent off: tuck away any box that was showing, and free the bar.
        for (const d of res.deliveries) {
          if (open.find((c) => c.id === d.mate_id)?.window?.open)
            void bridge.hideBox(d.mate_id);
        }
        setTarget([]);
        return;
      }
      // Naming a mate switches the input to them (and keeps it there).
      const next = switchTo(via);
      if (next) setTarget(next);
      // In a call the replies come back in its transcript, so nothing opens over the stage.
      if (call) return;
      if (res.group) {
        bridge.showHuddle();
      } else if (res.deliveries[0]) {
        const id = res.deliveries[0].mate_id;
        bridge.openBox(id, { focus: false });
        if (res.created.length || made) setTarget([{ kind: "mate", id }]);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  sendRef.current = send;

  /** Something to send: text, or files waiting in the strip. */
  function hasDraft() {
    return !!text.trim() || attachedRef.current.length > 0;
  }

  function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (matches(e, "paste-inline")) {
      // Mod+Shift+V: paste inline, however long (a long Mod+V paste goes as a file).
      e.preventDefault();
      const el = e.currentTarget;
      void bridge.pasteText().then((t) => {
        if (!t) return;
        const start = el.selectionStart;
        const end = el.selectionEnd;
        keepLinks.current = true;
        setText((cur) => cur.slice(0, start) + t + cur.slice(end));
      });
      return;
    }
    if (pending) {
      // Esc cancels a voice send; any other key edits it instead.
      setPending(null);
      if (e.key === "Escape") {
        e.preventDefault();
        setText("");
        return;
      }
      if (matches(e, "send")) {
        e.preventDefault();
        return void send(pending.route);
      }
      return;
    }
    if (inbox && inboxKey(e)) return e.preventDefault();
    if (ask) {
      // ⌥1–9 picks an option; Mod+Enter allows or merges; Mod+Backspace (on an empty field)
      // denies or sends a merge back. Plain keys always type.
      if (ask.kind === "options" && matches(e, "ask-option")) {
        const i = optionIndex(e.nativeEvent.code, ask.options.length);
        if (i !== null) return (e.preventDefault(), void answerAsk(i));
      }
      if (ask.kind !== "options") {
        // With text in the field Mod+Enter sends it (below), to the
        // background or not, so finishing a sentence never approves anything.
        if (matches(e, "ask-yes") && !hasDraft())
          return (e.preventDefault(), void answerAsk("yes"));
        if (matches(e, "ask-no") && !text)
          return (e.preventDefault(), void answerAsk("no"));
      }
    }
    // A proposed mate's card, with the field empty: ⏎ starts it, 1–9 gives
    // the message to that mate, Esc puts it back.
    if (proposal && !menu && !attachedRef.current.length) {
      const k = proposalKey(e, text, givable(proposal));
      if (k === "accept" && proposal.state === "proposed")
        return (e.preventDefault(), void acceptProposal(proposal));
      if (k === "back") return (e.preventDefault(), void putBack(proposal));
      if (typeof k === "number" && giveTo(proposal, k))
        return e.preventDefault();
    }
    if (menu) {
      // Esc shuts the menu and keeps what you typed; a second Esc clears it.
      if (matches(e, "menu-close"))
        return (e.preventDefault(), setSlot(closePrompt));
      const move = keyIndex(e, "menu-move");
      if (move === 1)
        return (
          e.preventDefault(),
          setMoved(true),
          setActive((a) => (a + 1) % options.length)
        );
      if (move === 0)
        return (
          e.preventDefault(),
          setMoved(true),
          setActive((a) => (a - 1 + options.length) % options.length)
        );
      // `#12` then ⏎ sends: the number may mean a pull request or an issue.
      // ⇥, or ↑↓ first, picks the mate.
      const numberOnly =
        hash !== null && /^\d+$/.test(hash) && e.key === "Enter" && !moved;
      if (matches(e, "menu-pick") && !numberOnly) {
        e.preventDefault();
        return pick(options[active]!);
      }
    }
    // Mod+U: files or photos for the next message, as the `+` menu's first row.
    if (matches(e, "attach-files"))
      return (e.preventDefault(), void pickAttachments(false));
    // Mod+S stashes the draft; on an empty field it brings the newest back.
    if (matches(e, "stash")) return (e.preventDefault(), stashKey());
    // With the field empty, for 30 seconds after a routed send, Mod+Z undoes
    // its route and Mod+R reassigns it. Otherwise Mod+Z undoes typing as usual.
    const move = matches(e, "route-undo")
      ? "undo"
      : matches(e, "route-reassign")
        ? "reassign"
        : null;
    if (move && lastRoute && routeKeysLive(lastRoute, text, Date.now())) {
      e.preventDefault();
      return moveRef.current(lastRoute.route, move);
    }
    // Otherwise Mod+R gives the card's proposal to a mate you pick by name.
    if (
      matches(e, "proposal-reassign") &&
      proposal &&
      givable(proposal) &&
      !text
    )
      return (e.preventDefault(), moveRef.current(proposal, "reassign"));
    // Mod+. stops the addressed mate, as in a terminal.
    if (matches(e, "stop")) return (e.preventDefault(), void stopAddressed());
    // ⌥↑ takes the newest queued message back to edit.
    if (matches(e, "edit-queued") && queued.length) {
      e.preventDefault();
      return void editQueued(queued[queued.length - 1]!);
    }
    // ↑ and ↓ in an empty field (or on a recalled prompt) walk the history.
    const back = keyIndex(e, "history");
    if (back >= 0 && (!text || text === recall?.text)) {
      const next = step(history, text ? recall : null, back === 0);
      if (next) {
        e.preventDefault();
        setText(next.text);
        setRecall(next.index < 0 ? null : next);
        return;
      }
    }
    // Mod+0 is the inbox. Mod+1–Mod+9 and Alt+Mod+1–Alt+Mod+9 go on to the window's handler,
    // which hands them back here from anywhere (lib/shortcuts.ts).
    if (matches(e, "inbox"))
      return (e.preventDefault(), inbox ? closeInbox() : openInbox());
    // The box shortcuts act on the addressed mate's box from here too
    // (docs/SPEC.md, "Keyboard shortcuts"): Mod+J moves the keyboard to it,
    // Mod+M / Mod+W minimize it, Mod+Shift+E expands, Mod+Shift+F focus mode, Mod+Shift+W archive,
    // Mod+Shift+S its session switcher.
    const box = BOX_KEYS.find((k) => matches(e, k));
    if (box) {
      const [only] = target;
      if (target.length !== 1 || only?.kind !== "mate") return;
      e.preventDefault();
      const id = only.id;
      if (box === "addressed-keyboard")
        void bridge.openBox(id, { focus: true });
      else if (box === "addressed-minimize" || box === "addressed-hide")
        void bridge.hideBox(id);
      else if (box === "addressed-expand") void bridge.toggleExpand(id);
      else if (box === "addressed-focus") void bridge.toggleFocus(id);
      else if (box === "addressed-sessions") void bridge.askSessions(id);
      else void bridge.askArchive(id);
      return;
    }
    if (matches(e, "new")) {
      e.preventDefault();
      return setTarget([]);
    }
    // The background send (Mod+Enter, or Alt+Mod+Enter when Mod+Enter sends): nothing opens.
    if (matches(e, "background")) {
      e.preventDefault();
      if (hasDraft()) return void send(r, false, false, true);
      return;
    }
    if (matches(e, "steer")) {
      e.preventDefault();
      return void send(r, false, true);
    }
    if (matches(e, "newline")) return;
    if (matches(e, "send")) {
      e.preventDefault();
      return void send();
    }
    if (matches(e, "clear")) {
      e.preventDefault();
      if (text) setText("");
      else if (target.length) setTarget([]);
      else void bridge.hideHuddle().then(() => bridge.hideCall());
      return;
    }
    if (matches(e, "untarget") && !text && target.length) {
      e.preventDefault();
      setTarget(target.slice(0, -1));
    }
  }

  // In open mic, an idle bar shows who is still listening for a follow-up.
  const listeningTo: Target[] =
    followUp && !text && !pending && open.some((c) => c.id === followUp.mateId)
      ? [{ kind: "mate", id: followUp.mateId }]
      : [];
  // While you talk, chips follow the partial transcript ("research …").
  const heard =
    live && partial && !text
      ? route(partial, open, vmode === "open_mic" ? [] : target, {
          voice: true,
          active: workspace,
        }).targets
      : null;
  const shown = heard ?? (listeningTo.length ? listeningTo : r.targets);
  // No target: in a project with mates the router picks one ("auto"),
  // in an empty one a new mate starts.
  const routes = open.some((c) => !c.parent && inRoster(c, workspace));
  const callers = open.filter((c) => !c.parent && inRoster(c, workspace));
  // A mate you pick in a call reads it alone; the rest of the call doesn't.
  const only = call
    ? open.filter((c) => targetIds(r.targets).includes(c.id))
    : [];
  // A call starts addressed to everyone in it, not the mate you last wrote to.
  const inCall = call !== null;
  useEffect(() => {
    if (inCall) setTarget([]);
  }, [inCall]);
  // In a call its mode chip leads, then whoever a name picks out.
  // The host the line's new mate starts on, when it starts one somewhere else.
  const newMateHost =
    !call && !r.mode && r.targets.every((x) => x.kind === "new")
      ? (r.host ?? newHost)
      : "";
  const chips = call
    ? [{ kind: "call" } as const, ...(r.mode ? [] : shown)]
    : r.mode
      ? [{ kind: "call" } as const]
      : shown.length
        ? shown
        : [
            routes && !newMateHost
              ? ({ kind: "auto" } as const)
              : ({ kind: "new", name: "" } as const),
          ];
  const one =
    r.targets.length === 1 && r.targets[0]!.kind === "mate"
      ? open.find((c) => c.id === (r.targets[0] as { id: string }).id)
      : undefined;
  const first = r.targets[0];
  const wsOnly =
    r.targets.length === 1 && first?.kind === "workspace" ? first : null;
  const placeholder = aimed
    ? "thread" in aimed
      ? t("Reply on comment {n}…", { n: aimed.thread.n })
      : t("Comment on {what}…", { what: aimed.pick.selector })
    : call && !r.targets.length
      ? t("Type to everyone in the call…")
      : one
        ? one.status === "running"
          ? t("Message {name}…  {key} steers", {
              key: keyLabel("Alt+Enter"),
              name: label(one),
            })
          : t("Message {name}…", { name: label(one) })
        : r.targets.some((x) => x.kind === "all")
          ? t("Message every mate…")
          : wsOnly
            ? t("Message every mate in workspace {n}…", { n: wsOnly.n })
            : routes && !r.targets.length
              ? t("Ask this project…  @ picks a mate, / for commands")
              : t("Ask a new mate…  @ picks one, / for commands");
  // In a call the seats and the transcript show your voice, so the field stays free to type.
  const listening = live && !text && !call;
  /** The pill's top tray: attachments, notes and context going with the message. */
  const tray =
    notes.length > 0 ||
    contextIds.length > 0 ||
    attached.length > 0 ||
    saving > 0;

  return (
    <div
      className="bar-wrap"
      // A click on the bar while another app is in front brings ttyl
      // forward and gives the bar the keyboard, so you can type at once.
      onMouseDownCapture={() => {
        if (!document.hasFocus()) void bridge.focusBar();
      }}
    >
      {/* Menus float above the bar and everything on it: they cover the
          cards for a moment instead of pushing them up. */}
      <div className="bar-float">
        {inbox && (
          <Inbox
            groups={groups}
            settled={settled}
            archived={archivedList}
            expanded={expanded}
            selected={sel}
            now={now}
            later={laterMenu}
            onSelect={(row) => (selectRow(row), input.current?.focus())}
            onOpen={(row) =>
              void inboxAction(row.kind === "archived" ? "reopen" : "open", row)
            }
            onToggle={toggleGroup}
            onLater={(i) => void pickLater(i)}
            hosts={hosts}
          />
        )}
        {prompt?.kind === "hosts" && (
          <HostsPanel
            hosts={hosts}
            mates={open}
            now={now}
            onPick={(m) => (
              dismiss(prompt),
              setTarget([{ kind: "mate", id: m.id }]),
              bridge.openBox(m.id, { focus: false }),
              input.current?.focus()
            )}
            onClose={() => (dismiss(prompt), input.current?.focus())}
            onSettings={() => (
              dismiss(prompt),
              void bridge.showManage("hosts")
            )}
          />
        )}
        {palette && (
          <Palette
            actions={paletteList()}
            onClose={(ran) => {
              setPalette(false);
              if (!ran) input.current?.focus();
            }}
          />
        )}
        {prompt?.kind === "reassign" && (
          // Mod+R: the project's roster, 1–9 or a name, then ⏎.
          <Palette
            key="reassign"
            actions={reassignList(prompt.route)}
            placeholder={
              prompt.route.state === "proposed"
                ? t("Give it to… 1–9 or a name, then ⏎")
                : t("Reassign to… 1–9 or a name, then ⏎")
            }
            digits
            onClose={(ran) => {
              dismiss(prompt);
              if (!ran) input.current?.focus();
            }}
          />
        )}
        {prompt?.kind === "answer" && (
          // Mod+K "Answer the proposal…": the picked one goes on the card.
          <Palette
            key="answer"
            actions={proposalList()}
            placeholder={t("Which proposal? It goes on the card")}
            onClose={() => {
              dismiss(prompt);
              input.current?.focus();
            }}
          />
        )}
        {prompt?.kind === "move" && (
          // A session's new mate: its project's roster, 1–9 or a name, then ⏎.
          <Palette
            key="move"
            actions={sessionReassignList(prompt.session)}
            placeholder={t("Reassign “{title}” to… 1–9 or a name, then ⏎", {
              title: prompt.session.title,
            })}
            digits
            onClose={(ran) => {
              dismiss(prompt);
              if (!ran) input.current?.focus();
            }}
          />
        )}
        {prompt?.kind === "pickup" && !prompt.session && (
          // Mod+K "Pick up from the backlog…": newest first, typed to filter.
          <Palette
            key="pickup-list"
            actions={backlogActions(backlog, Date.now(), (s) =>
              show({ kind: "pickup", session: s }),
            )}
            placeholder={t("Pick up which session? Type to filter, then ⏎")}
            onClose={(ran) => {
              dismiss(prompt);
              if (!ran) input.current?.focus();
            }}
          />
        )}
        {prompt?.kind === "pickup" && prompt.session && (
          // Its project's roster, 1–9 or a name, then ⏎.
          <Palette
            key="pickup"
            actions={pickupActions(
              rosterOf(prompt.session.workspace ?? 1),
              (s, c) => void pickUpSession(s, c),
              prompt.session,
            )}
            placeholder={t("Who picks up “{title}”? 1–9 or a name, then ⏎", {
              title: prompt.session.title,
            })}
            digits
            onClose={(ran) => {
              dismiss(prompt);
              if (!ran) input.current?.focus();
            }}
          />
        )}
        {menu && (
          <div className="popover glass" role="listbox">
            {options.map((o, i) => (
              <div
                key={o.key}
                className={`row${i === active ? " active" : ""}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(o);
                }}
              >
                {o.render}
                {o.hint && <span className="dim">{o.hint}</span>}
              </div>
            ))}
          </div>
        )}
        {stashOpen && stashList.length > 0 && !menu && (
          <div
            className="popover stash-list glass"
            role="listbox"
            aria-label={t("Stashed drafts")}
            onMouseLeave={() => setStashOpen(false)}
          >
            {stashList.map((s) => (
              <div
                key={s.id}
                className="row"
                role="option"
                aria-selected={false}
                onMouseDown={(e) => (e.preventDefault(), restoreStash(s))}
              >
                <span>{stashLabel(s)}</span>
                <span className="dim">{ago(s.at, Date.now())}</span>
                <button
                  className="icon-btn"
                  aria-label={t("Delete this stashed draft")}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setStashList((l) => l.filter((x) => x.id !== s.id));
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {error && (
        <div className="bar-error glass">
          {error}
          {/archive a mate/.test(error) && (
            <ArchiveSuggestions
              bridge={bridge}
              open={open}
              onArchived={() => setError(null)}
            />
          )}
        </div>
      )}
      {review.length > 0 && (
        <div className="review" aria-label={t("Heard, not sent")}>
          {review.map((i) => (
            <button
              key={i.id}
              className="chip heard"
              title={t("Nobody was named. Click to send it.")}
              onClick={() => {
                setReview((items) => items.filter((x) => x.id !== i.id));
                void send(
                  route(i.text, open, target, {
                    voice: true,
                    active: workspace,
                  }),
                  true,
                );
              }}
            >
              “{i.text}”
            </button>
          ))}
        </div>
      )}
      {form?.kind === "workspace" && (
        <NewWorkspace
          bridge={bridge}
          name={form.name}
          onDone={(n) => {
            setForm(null);
            if (n) {
              setWorkspace(n);
              setCmdNote(
                t(
                  "Workspace {n} created. New mates start there; @name:{n} starts one from anywhere.",
                  { n },
                ),
              );
            }
            input.current?.focus();
          }}
        />
      )}
      {cmdNote && !form && !modelMenu && (
        <div className="cmd-note glass">{cmdNote}</div>
      )}
      {queued.length > 0 && askMate && !menu && (
        <QueueStrip
          items={queued}
          mate={askMate}
          onNow={(q) => void queueAction(q, "now")}
          onSteer={(q) => void queueAction(q, "steer")}
          onEdit={(q) => void editQueued(q)}
          onRemove={(q) => void queueAction(q, "remove")}
        />
      )}
      {ask && askMate && !menu && !shows(askMate.id) && (
        <AskStrip ask={ask} mate={askMate} onAnswer={answerAsk} />
      )}
      {/* The card and the chip belong to the project, not to a key: the
          palette hides them while it is open, and they show again after. */}
      {proposal && !menu && !palette && (
        <Proposal
          r={proposal}
          from={
            proposal.from ? open.find((c) => c.id === proposal.from) : undefined
          }
          project={projectName(proposal.workspace ?? 1, wsNames)}
          keys={!text && !attached.length}
          onAccept={() => void acceptProposal(proposal)}
          onGive={() => moveRef.current(proposal, "reassign")}
          onBack={() => void putBack(proposal)}
        />
      )}
      {routeChip && !palette && (
        <RouteStrip
          r={routeChip}
          line={routeLine(routeChip, nameOfMate)}
          keys={routeKeysLive(lastRoute, text, Date.now())}
          onMove={(move) => moveRef.current(routeChip, move)}
        />
      )}
      <div className="bar-line">
        {plus !== null && (
          <div
            ref={plusMenu}
            className="popover plus-menu glass"
            role="menu"
            aria-label={t("Add to the message")}
            tabIndex={-1}
            onKeyDown={plusKey}
          >
            {plusItems.map((item, i) => (
              <div
                key={item.id}
                className={`row${i === plus ? " active" : ""}${item.sub && sub ? " open" : ""}`}
                role="menuitem"
                aria-haspopup={item.sub ? "menu" : undefined}
                aria-expanded={item.sub ? sub !== null : undefined}
                onMouseEnter={() =>
                  item.sub ? openSub("hover") : (setPlus(i), sub && leaveSub())
                }
                onMouseDown={(e) => (e.preventDefault(), item.run())}
              >
                <span className="plus-icon">{item.icon}</span>
                <span>{item.label}</span>
                {item.key && <kbd className="dim">{item.key}</kbd>}
                {item.sub && (
                  <svg
                    className="plus-chevron"
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="m3.5 2 3 3-3 3" />
                  </svg>
                )}
              </div>
            ))}
          </div>
        )}
        {plus !== null && sub && (
          <PluginsSubmenu
            bridge={bridge}
            anchor={plusMenu}
            boxRef={subMenu}
            focus={sub === "keys"}
            onBack={backFromSub}
            onManage={(tab) => (closePlus(false), void bridge.showManage(tab))}
            onPointerEnter={() => clearTimeout(subClose.current)}
          />
        )}
        <div
          className={`bar glass${dropOver ? " drop-over" : ""}${tall || tray ? " expanded" : ""}`}
          data-expanded={tall || tray ? "" : undefined}
          // In a browser (the demo), files arrive as HTML drops instead.
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files"))
              (e.preventDefault(), setDropOver(true));
          }}
          onDragLeave={() => setDropOver(false)}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            setDropOver(false);
            attachFiles([...e.dataTransfer.files]);
          }}
        >
          {/* What goes with the message, docked on top of the field. */}
          {tray && (
            <div className="bar-tray">
              {(notes.length > 0 || contextIds.length > 0) && (
                <NotesStrip
                  notes={notes}
                  context={contextIds.flatMap((id) =>
                    open.filter((c) => c.id === id),
                  )}
                  open={open}
                  onRemoveNote={(n) =>
                    setNotes((l) => l.filter((x) => x.id !== n.id))
                  }
                  onRemoveContext={(id) =>
                    setContextIds((l) => l.filter((x) => x !== id))
                  }
                />
              )}
              {(attached.length > 0 || saving > 0) && (
                <AttachStrip
                  bridge={bridge}
                  items={attached}
                  saving={saving}
                  onRemove={(a) =>
                    setAttached((list) => list.filter((x) => x.path !== a.path))
                  }
                />
              )}
            </div>
          )}
          <div className="bar-row">
            <button
              ref={plusRef}
              className={`plus-btn${plus !== null ? " on" : ""}`}
              title={t("Add files, a folder, a command or plugins")}
              aria-label={t("Add")}
              aria-haspopup="menu"
              aria-expanded={plus !== null}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => (plus === null ? setPlus(0) : closePlus())}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                aria-hidden
              >
                <path d="M7 2.5v9M2.5 7h9" />
              </svg>
            </button>
            {sent ? (
              <div className="sent-flash" style={{ flex: 1 }}>
                {sent}
              </div>
            ) : listening ? (
              <div className="listening" aria-live="polite">
                <VoiceOrb
                  state="listening"
                  level={levels.length ? meter(levels, 1)[0] : 0}
                />
                <span className="partial">{partial || t("Listening…")}</span>
              </div>
            ) : transcribing && !text ? (
              <div className="listening" aria-live="polite">
                <VoiceOrb state="thinking" />
                <span className="partial">
                  {t("Transcribing on this Mac…")}
                </span>
              </div>
            ) : (
              <textarea
                ref={input}
                rows={1}
                autoFocus
                value={text}
                placeholder={placeholder}
                // The hint never wraps: an empty bar stays one line tall.
                wrap={text ? "soft" : "off"}
                onChange={(e) => {
                  keepLinks.current = true;
                  setText(e.target.value);
                }}
                onKeyDown={onKey}
                onPaste={(e) => {
                  // A screenshot or copied file attaches; text pastes as usual,
                  // except a very long paste, which goes as a text file
                  // (Mod+Shift+V pastes it inline anyway).
                  const files = [...e.clipboardData.files];
                  if (files.length) {
                    e.preventDefault();
                    return attachFiles(files);
                  }
                  const pasted = e.clipboardData.getData("text/plain");
                  if (isLongPaste(pasted)) {
                    e.preventDefault();
                    attachFiles([pasteFile(pasted)]);
                  }
                }}
                spellCheck
                aria-label={t("Message")}
              />
            )}
            {runningOf(addressed(), open).length > 0 && (
              <button
                className="stop-btn"
                title={t("Stop ({key}). Messages queued behind it still run.", {
                  key: keyLabel("Mod+."),
                })}
                aria-label={t("Stop")}
                onClick={() => void stopAddressed()}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                  <rect
                    x="1"
                    y="1"
                    width="8"
                    height="8"
                    rx="1.5"
                    fill="currentColor"
                  />
                </svg>
              </button>
            )}
            <button
              className={`mic${call ? " in-call" : ""}${live && !call ? " live" : ""}${vmode === "open_mic" ? " open" : ""}`}
              title={
                vmode === "open_mic"
                  ? t("Open mic is on. Click to turn it off.")
                  : t(
                      "Hold to talk (or hold {key}). {alt}-click for open mic.",
                      { key: keyLabel("Ctrl+Alt+Space"), alt: keyLabel("Alt") },
                    )
              }
              aria-label={
                vmode === "open_mic" ? t("Open mic on") : t("Hold to talk")
              }
              aria-pressed={live}
              onPointerDown={micDown}
              onPointerUp={micUp}
              onPointerCancel={micUp}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              </svg>
            </button>
          </div>
          {pending && (
            <div
              key={pending.id}
              className="sendbar"
              style={{ animationDuration: `${SEND_WINDOW_MS}ms` }}
            />
          )}
          {bridge.demo && (
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attachFiles([...(e.target.files ?? [])]);
                e.target.value = "";
                input.current?.focus();
              }}
            />
          )}
        </div>
        {/* The quiet rail under the pill: who it goes to, the plan's usage, the model. */}
        <div className="bar-rail">
          <div className="rail-left">
            {aimed ? (
              <div className="chips">
                <span className="chip browser-chip">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
                  </svg>
                  {t("browser")}
                </span>
                {"thread" in aimed ? (
                  <span className="chip browser-chip">
                    <span
                      className="browser-chip-pin"
                      style={{
                        background: ((m) => (m ? tintVar(m.slot) : "#ececee"))(
                          open.find((c) => c.id === aimed.thread.by),
                        ),
                      }}
                    >
                      {aimed.thread.n}
                    </span>
                    <span className="mono">{aimed.thread.selector}</span>
                  </span>
                ) : (
                  <span className="chip browser-chip">
                    <span className="mono">{aimed.pick.selector}</span>
                  </span>
                )}
              </div>
            ) : (
              <div className="chips">
                {chips.map((c, i) =>
                  c.kind === "call" ? (
                    call ? (
                      <button
                        key="call"
                        type="button"
                        className="chip call-mode mono"
                        aria-label={t("Switch between call and unhinged")}
                        title={t("Switch between call and unhinged")}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          void bridge.showCall(
                            call === "unhinged" ? "call" : "unhinged",
                          )
                        }
                      >
                        @{call}
                      </button>
                    ) : (
                      <span key="call" className="chip new">
                        {t("call")}
                      </span>
                    )
                  ) : c.kind === "auto" ? (
                    <span
                      key="auto"
                      className="chip new"
                      title={t(
                        "No mate named: ttyld picks one in this project. {key} New mate starts one.",
                        { key: keyLabel("Mod+K") },
                      )}
                    >
                      {t("auto")}
                    </span>
                  ) : c.kind === "new" && !c.name ? (
                    <span key="new" className="chip new">
                      {t("new")}
                    </span>
                  ) : (
                    <Chip key={i} t={c} open={open} followUp={followUp} />
                  ),
                )}
                {newMateHost && (
                  <span
                    className="chip new host-chip"
                    title={t("The new mate runs on {host}", {
                      host: hostName(hosts, newMateHost),
                    })}
                  >
                    {t("on {host}", { host: hostName(hosts, newMateHost) })}
                  </span>
                )}
                {archivedSticky && (
                  <span className="chip closed">{t("archived")}</span>
                )}
              </div>
            )}
            {needsYou > 0 && !inbox && (
              <button
                className="ib-count mono"
                title={t("What needs you ({key})", { key: keyLabel("Mod+0") })}
                onMouseDown={(e) => (e.preventDefault(), openInbox())}
              >
                {tn(needsYou, "{n} needs you", "{n} need you")}{" "}
                <kbd>{keyLabel("Mod+0")}</kbd>
              </button>
            )}
            {viewHint && <span className="view-hint">{viewHint}</span>}
            {stashList.length > 0 && !inbox && (
              <button
                className="stash-count mono"
                title={t(
                  "Stashed drafts. {key} on an empty field brings the newest back.",
                  { key: keyLabel("Mod+S") },
                )}
                aria-expanded={stashOpen}
                onMouseDown={(e) => (
                  e.preventDefault(),
                  setStashOpen((o) => !o)
                )}
              >
                {t("{n} stashed", { n: stashList.length })}
              </button>
            )}
          </div>
          {call ? (
            <div className="rail-right call-reach dim">
              {only.length
                ? t("Only {names} reads this", {
                    names: only.map(label).join(", "),
                  })
                : tn(
                    callers.length,
                    "Your mate hears and reads this",
                    "All {n} mates hear and read this",
                  )}
            </div>
          ) : (
            <div className="rail-right">
              {aimed ? (
                <span className="browser-chip-note">
                  {t("Everyone on this panel sees it")}
                </span>
              ) : (
                <>
                  <UsageMeter
                    usage={usage}
                    atReset={atReset}
                    onToggle={() => setAtReset((v) => !v)}
                  />
                  {multiHost(hosts) && !addressed().length && (
                    <HostPick
                      hosts={hosts}
                      current={newHost}
                      onPick={(id) => (
                        setNewHost(id),
                        setCmdNote(
                          t("The next new mate runs on {host}.", {
                            host: hostName(hosts, id),
                          }),
                        )
                      )}
                      onOpenChange={setModelMenu}
                      returnFocus={() => input.current?.focus()}
                    />
                  )}
                  <ModelPick
                    agents={agents}
                    current={(() => {
                      const ids = addressed();
                      if (!ids.length)
                        return newModel === null
                          ? defaultModel(defaults)
                          : newModel || null;
                      return open.find((c) => c.id === ids[0])?.model ?? null;
                    })()}
                    forNew={!addressed().length}
                    mate={(() => {
                      const ids = addressed();
                      return ids.length === 1
                        ? (open.find((c) => c.id === ids[0]) ?? null)
                        : null;
                    })()}
                    onSettings={(patch) => {
                      const ids = addressed();
                      for (const id of ids)
                        void bridge
                          .api("PATCH", `/v1/mates/${id}`, patch)
                          .catch((e) =>
                            setError(String((e as Error).message ?? e)),
                          );
                    }}
                    onOpenChange={setModelMenu}
                    returnFocus={() => input.current?.focus()}
                    onPick={(m) =>
                      void chooseModel(m).catch((e) =>
                        setError(String((e as Error).message ?? e)),
                      )
                    }
                  />
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {modelNote && <div className="voice-note dim">{modelNote}</div>}
      {!state.connected && (
        <div className="dim" style={{ fontSize: 12, paddingTop: 4 }}>
          {t("Can't reach ttyld. Is it running?")}
        </div>
      )}
    </div>
  );
}

/** The `+` menu's row icons. */
function PlusIcon({
  kind,
}: {
  kind: "files" | "folder" | "commands" | "plugins";
}) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {kind === "files" ? (
        <path d="M10.5 5.5 6 10a1.6 1.6 0 0 0 2.3 2.3l5-5a3 3 0 0 0-4.3-4.3l-5 5a4.4 4.4 0 0 0 6.2 6.2L14 10.5" />
      ) : kind === "folder" ? (
        <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.5 1.7h4.7A1.5 1.5 0 0 1 14 6.2v5.3a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
      ) : kind === "commands" ? (
        <>
          <rect x="2" y="2.5" width="12" height="11" rx="2.5" />
          <path d="m9.5 5-3 6" />
        </>
      ) : (
        <path d="M6 2.5h4v2.2a1.3 1.3 0 1 0 2.5 0V2.5H14V7h-2.2a1.3 1.3 0 1 0 0 2.5H14v4H9.5v-2.2a1.3 1.3 0 1 0-2.5 0v2.2H2.5V9h2.2a1.3 1.3 0 1 0 0-2.5H2.5v-4z" />
      )}
    </svg>
  );
}

/** Notes on replies and mates dragged in as context, sent with the next message. */
function NotesStrip({
  notes,
  context,
  open,
  onRemoveNote,
  onRemoveContext,
}: {
  notes: Note[];
  context: MateView[];
  open: MateView[];
  onRemoveNote(n: Note): void;
  onRemoveContext(id: string): void;
}) {
  const who = (id: string) => {
    const m = open.find((c) => c.id === id);
    return m ? label(m) : t("a mate");
  };
  return (
    <div
      className="notes-strip glass"
      aria-label={t("Goes with your next message")}
    >
      {notes.map((n) => (
        <span key={n.id} className="note-chip" title={n.quote}>
          <span className="dim">
            {t("On {name}:", { name: who(n.mateId) })}
          </span>
          <span className="q">
            “{n.quote.length > 40 ? `${n.quote.slice(0, 38)}…` : n.quote}”
          </span>
          {n.note && <span className="n">{n.note}</span>}
          <button
            className="icon-btn"
            aria-label={t("Remove this note")}
            onClick={() => onRemoveNote(n)}
          >
            ×
          </button>
        </span>
      ))}
      {context.map((m) => (
        <span
          key={m.id}
          className="note-chip ctx"
          title={t("The mate you message reads {name}'s box first", {
            name: label(m),
          })}
        >
          <Glyph slot={m.slot} size={14} />
          <span className="dim">{t("Context:")}</span>
          <span className="mono">#{m.number}</span> {m.name ?? t("unnamed")}
          <button
            className="icon-btn"
            aria-label={t("Remove {name} as context", { name: label(m) })}
            onClick={() => onRemoveContext(m.id)}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

function AttachStrip({
  bridge,
  items,
  saving,
  onRemove,
}: {
  bridge: Bridge;
  items: Pending[];
  saving: number;
  onRemove(a: Pending): void;
}) {
  return (
    <div className="attach-strip glass" aria-label={t("Attached")}>
      {items.map((a) => (
        <span
          key={a.path}
          className={a.kind === "image" ? "attachment image" : "attachment"}
          title={a.path}
        >
          <Thumb bridge={bridge} a={a} {...(a.thumb ? { src: a.thumb } : {})} />
          {a.kind !== "image" && <span className="name">{a.name}</span>}
          {a.kind !== "image" && sizeLabel(a) && (
            <span className="dim size">{sizeLabel(a)}</span>
          )}
          <button
            className="icon-btn"
            aria-label={t("Remove {name}", { name: a.name })}
            onClick={() => onRemove(a)}
          >
            ×
          </button>
        </span>
      ))}
      {saving > 0 && (
        <span className="dim saving">
          {saving > 1
            ? t("Saving {n} pastes…", { n: saving })
            : t("Saving the paste…")}
        </span>
      )}
    </div>
  );
}

/** Shown first in the queue strip; the rest fold into "+N more". */
const QUEUE_SHOWN = 3;

/** Your messages waiting behind the mate's running turn (docs/DESIGN.md, "Queued messages"). */
/**
 * The plan usage meter: quiet until a window is half used. With a limit
 * hit it says when it resets, and whether ⏎ holds messages until then.
 */
function UsageMeter({
  usage,
  atReset,
  onToggle,
}: {
  usage: UsageView | null;
  atReset: boolean;
  onToggle(): void;
}) {
  const m = meterOf(usage);
  if (!m) return null;
  const tip = m.lines.join("\n");
  if (m.level === "limited" && usage?.limited_until) {
    const at = resetLabel(usage.limited_until);
    return (
      <button
        className={`usage-meter limited${atReset ? " holding" : ""}`}
        title={`${tip}\n\n${atReset ? t("Messages wait and go when it resets. Click to send now instead.") : t("Messages go now. Click to hold them until it resets.")}`}
        aria-pressed={atReset}
        onMouseDown={(e) => (e.preventDefault(), onToggle())}
      >
        <span className="dot" />
        {atReset
          ? t("Sends at {time}", { time: at })
          : t("Limit until {time}", { time: at })}
      </button>
    );
  }
  const used = m.used ?? 0;
  return (
    <span
      className={`usage-meter ${m.level}`}
      title={tip}
      aria-label={t("{window} usage {pct}%", {
        window: windowLabel(m.window.kind),
        pct: used,
      })}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        <circle
          cx="7"
          cy="7"
          r="5.5"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.2"
          strokeWidth="2"
        />
        <circle
          cx="7"
          cy="7"
          r="5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray={`${(used / 100) * 34.56} 34.56`}
          transform="rotate(-90 7 7)"
          strokeLinecap="round"
        />
      </svg>
      <span className="mono">{used}%</span>
    </span>
  );
}

/**
 * The last routed message's chip, above the field for 30 seconds: where
 * ttyld sent it, and its undo and reassign. The keys show while they act.
 */
function RouteStrip({
  r,
  line,
  keys,
  onMove,
}: {
  r: RouteView;
  line: string;
  keys: boolean;
  onMove(move: RouteMove): void;
}) {
  return (
    <div className="route-strip glass" aria-live="polite">
      <span className="text" title={line}>
        {line}
      </span>
      {movable(r) && (
        <>
          <button
            className="chip answer"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onMove("undo")}
            title={t("Take it back into the field")}
          >
            {keys && <kbd className="key">{keyLabel("Mod+Z")}</kbd>}
            {t("Undo")}
          </button>
          <button
            className="chip answer"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onMove("reassign")}
            title={t("Send it to another mate instead")}
          >
            {keys && <kbd className="key">{keyLabel("Mod+R")}</kbd>}
            {t("Reassign…")}
          </button>
        </>
      )}
    </div>
  );
}

function QueueStrip({
  items,
  mate,
  onNow,
  onSteer,
  onEdit,
  onRemove,
}: {
  items: QueuedMessage[];
  mate: MateView;
  onNow(q: QueuedMessage): void;
  onSteer(q: QueuedMessage): void;
  onEdit(q: QueuedMessage): void;
  onRemove(q: QueuedMessage): void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, QUEUE_SHOWN);
  const newest = items[items.length - 1];
  return (
    <div
      className="queue-strip glass"
      aria-label={t("Queued for {name}", { name: label(mate) })}
    >
      {shown.map((q) => (
        <div key={q.id} className="queued">
          <span
            className="label dim"
            title={
              q.hold_until ? t("Held until your plan limit resets") : undefined
            }
          >
            {q.hold_until
              ? t("at {time}", { time: resetLabel(q.hold_until) })
              : t("queued")}
          </span>
          {/* Your own words, as plain text. */}
          <span className="text" title={q.text}>
            {q.text}
          </span>
          <button
            className="chip answer"
            onClick={() => onNow(q)}
            title={t("Stop the current turn and send this next")}
          >
            {t("Send now")}
          </button>
          {!q.hold_until && (
            <button
              className="chip answer"
              onClick={() => onSteer(q)}
              title={t("Give it to the current turn without stopping it")}
            >
              {t("Steer")}
            </button>
          )}
          <button
            className="chip answer"
            onClick={() => onEdit(q)}
            title={
              q === newest
                ? t("Edit ({key})", { key: keyLabel("Alt+↑") })
                : t("Edit")
            }
          >
            {q === newest && <kbd className="key">{keyLabel("Alt+↑")}</kbd>}
            {t("Edit")}
          </button>
          <button
            className="icon-btn"
            aria-label={t("Remove from the queue")}
            title={t("Remove")}
            onClick={() => onRemove(q)}
          >
            ×
          </button>
        </div>
      ))}
      {items.length > QUEUE_SHOWN && (
        <button className="more dim" onClick={() => setAll(!all)}>
          {all
            ? t("Show fewer")
            : t("+{n} more", { n: items.length - QUEUE_SHOWN })}
        </button>
      )}
    </div>
  );
}

/** The targeted mate's open question, approval or merge, with its keys. */
function AskStrip({
  ask,
  mate,
  onAnswer,
}: {
  ask: Ask;
  mate: MateView;
  onAnswer(how: "yes" | "no" | number): void;
}) {
  const who = (
    <span className="who">
      <Glyph slot={mate.slot} size={14} /> {mate.name ?? `#${mate.number}`}
    </span>
  );
  if (ask.kind === "options") {
    return (
      <div
        className="ask-strip glass"
        aria-label={t("{name} asks", { name: label(mate) })}
      >
        {who}
        {ask.options.map((o, i) => (
          <button
            key={o}
            className="chip answer"
            onClick={() => onAnswer(i)}
            title={i < MAX_KEYED ? hint("ask-option", i) : undefined}
          >
            {i < MAX_KEYED && (
              <kbd className="key">{hint("ask-option", i)}</kbd>
            )}
            {o}
          </button>
        ))}
      </div>
    );
  }
  const approval = ask.kind === "approval";
  const pass = ask.kind === "memory_pass";
  return (
    <div
      className="ask-strip glass"
      role="alertdialog"
      aria-label={t("{name} is waiting on you", { name: label(mate) })}
    >
      {who}
      {/* Plain text only: these fields come from the session. */}
      <span className="what">
        {ask.kind === "approval" ? (
          <>
            {tx("wants to use {tool}", {
              tool: <span className="mono">{ask.approval.tool_name}</span>,
            })}
          </>
        ) : ask.kind === "merge" ? (
          <>
            {tx("asks you to merge {pr}", {
              pr: (
                <span className="mono">{`${ask.merge.repo}#${ask.merge.number}`}</span>
              ),
            })}
          </>
        ) : (
          t("proposes tidying the project memory")
        )}
      </span>
      <button className="chip answer" onClick={() => onAnswer("no")}>
        <kbd className="key">{keyLabel("Mod+Backspace")}</kbd>
        {approval ? t("Deny") : pass ? t("Reject") : t("Not yet")}
      </button>
      <button className="chip answer primary" onClick={() => onAnswer("yes")}>
        <kbd className="key">{keyLabel("Mod+Enter")}</kbd>
        {approval ? t("Allow") : pass ? t("Accept") : t("Merge")}
      </button>
    </div>
  );
}

/** Rare UI's matrix orb, drawn in the bar's text colour so it sits on the glass. */
function VoiceOrb({
  state,
  level,
}: {
  state: "listening" | "thinking";
  level?: number;
}) {
  const color = useMemo(
    () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--text")
        .trim() || "#888",
    [],
  );
  return (
    <MatrixOrb
      state={state}
      level={level}
      size={32}
      dots={7}
      color={color}
      showLabel={false}
      labels={{ listening: t("Listening"), thinking: t("Transcribing") }}
      className="voice-orb"
    />
  );
}

/** When nine sessions run and none is idle, offer the mates that have waited longest. */
function ArchiveSuggestions({
  bridge,
  open,
  onArchived,
}: {
  bridge: Bridge;
  open: MateView[];
  onArchived(): void;
}) {
  const idle = open
    .filter((c) => c.status === "waiting")
    .sort((a, b) => a.status_since - b.status_since)
    .slice(0, 3);
  if (!idle.length) return null;
  return (
    <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
      {idle.map((c) => (
        <button
          key={c.id}
          className="chip answer"
          title={t("Archive this mate (it saves its memory first)")}
          onClick={async () => {
            await bridge
              .api("POST", `/v1/mates/${c.id}/archive`)
              .catch(() => {});
            onArchived();
          }}
        >
          <Glyph slot={c.slot} size={16} />{" "}
          {t("archive {name}", { name: label(c) })}
        </button>
      ))}
    </div>
  );
}
