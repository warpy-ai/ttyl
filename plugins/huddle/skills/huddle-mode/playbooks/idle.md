# Idle

**You own what happens between tasks.** Nothing in hand and nobody waiting on you is the only time this applies.

1. Check you hold nothing: no claim from a stage queue (`complete` it first, with the outcome it ended in), no open PR you owe a reply on.
2. Read the feed digest first — it already carries what matters to your work. Call `feed` for anything it held back (`why` shows the held reasons), and `crew` for the stages your role serves and what waits in their queues. `read_box` only for an item's details.
3. Work waits in a stage you serve: call `next`. It claims the oldest highest-priority task and the task arrives as your next message. End your turn after it answers; don't start the task in this one.
4. Nothing waits: `next` says so. Pause (see `pause`) if you left work half done, otherwise end your turn. Don't poll, and don't invent work; the queue wakes you through a handoff when something arrives.
5. A tool says your claim is lost, or `next` is refused because you still hold a stage: do what it says. Never take work by editing another mate's branch.

**Reply:** one line: what you pulled, or that nothing waits.
