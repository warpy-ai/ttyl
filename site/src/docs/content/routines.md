---
title: Routines
description: Send a prompt to a named mate on a schedule, so the morning brief or the PR sweep is waiting for you.
---

A routine is a profile, a mate name, a schedule and a prompt. When it fires, ttyl sends the prompt to the mate with that name, starting it in the routine's profile if it isn't open. Because a routine owns its mate's name, `morning-brief` is the same mate every day and picks up where it left off.

## Add one

In the app: **Routines…** in the menu bar menu, or **Settings › Routines**. Pick the mate name, then **When** (Weekdays, Every day, Once a week, Every hour, or Custom cron); the line under it reads the schedule back in words.

From the CLI:

```sh
ttyl routines add morning-brief "0 8 * * 1-5" "Summarise my inbox and calendar"
ttyl routines add pr-sweep @hourly "Which of my PRs need me?" --profile code
ttyl routines                 # each one's next run and last result
ttyl routines run <id>        # now, ignoring the schedule
ttyl routines off <id>        # pause; `on` resumes
ttyl routines rm <id>
```

## Schedules

Five-field cron in your Mac's **local time**, or a shorthand:

```text
┌ minute (0-59)
│ ┌ hour (0-23)
│ │ ┌ day of month (1-31)
│ │ │ ┌ month (1-12)
│ │ │ │ ┌ weekday (0-6, Sunday = 0)
0 8 * * 1-5        weekdays at 08:00
30 17 * * 5        Fridays at 17:30
*/15 9-18 * * *    every 15 minutes, 09:00-18:59
@hourly  @daily  @weekly  @monthly
```

## What happens on a run

- The prompt reaches the mate labelled `routine`. If the mate is busy, it waits in the queue.
- The reply lands in that mate's box and notifies you: `morning-brief is ready`.
- A routine reply leads with the outcome ("3 PRs need you, 1 is blocked on CI"), since you read it cold. One that finds nothing worth your time says so in a line and doesn't notify.
- Routines never wait on a question: they do the safe part, report what's left and end.

## Limits

- A run missed by more than **two hours** (the Mac was asleep, or ttyld was off) is skipped, not fired late.
- At most **30 routine runs a day per profile**, so a schedule typo can't eat your plan's limits.
- A skipped run says why in the routine's last result and in a notification.
