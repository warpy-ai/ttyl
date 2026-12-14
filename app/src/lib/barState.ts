// Whether the workspace bar (Mod+K) is out of sight. While it is, what
// arrives for "the input" (a Finder drop, a snapshot) goes to the focused
// panel's own line instead (views/InlineComposer.tsx, #697).

let away = true

export const barAway = () => away
export const setBarAway = (v: boolean) => void (away = v)
