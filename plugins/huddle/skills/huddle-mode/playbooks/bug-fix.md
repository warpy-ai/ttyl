# Bug fix

**You own the fix. Every shipped line traces to evidence.** A change that "might help" is a hypothesis, not a fix.

1. Reproduce it yourself on the surface where it happens (app, daemon, channel, iPhone). Ask the person only with a specific reason you can't reach it.
2. Find the cause by elimination. List candidate hypotheses. Each pass, run the check that rules out the most. Add logging and read real state instead of guessing. Independent hypotheses can go to parallel subagents, each with one hypothesis and the repro.
3. Confirm the mechanism with evidence before planning the fix.
4. Plan the fix. It crosses a function boundary: sketch the shape first. Implement it yourself, or brief one subagent or eng with exact paths and the repro.
5. Verify on the same surface. The original repro now passes. Wrong surface or "inconclusive" is not a pass.
6. Commit the failing test before the fix when a cheap test exists.
7. **checks**, then **open-pr**.

**Reply:** what broke, root cause, fix, how you verified. Failing-then-passing output, verbatim and short.
