# Principles

One file, read in full when you apply any of them. Each heading says when it applies.

## Core

### Laziness protocol
Sizing a diff, or tempted to add a layer, option or abstraction. Make the smallest change that solves the problem. Put a repeated decision behind one source of truth. Fewer lines beat elegant boilerplate.

### Subtract before you add
Adding, refactoring or rewriting. Remove dead weight first, then build on the simpler base. Design for observed usage. No speculative guards, parsers or options. A reference with nothing new in it gets deleted, not stubbed.

### Foundational thinking
Before writing logic. Get the data shape right first: core types, every access pattern, structures that fit the common path. Scaffold (tests, shared types, CI) before features. Before two actors share state, ask what happens if the other writes it at the same time.

### Redesign from first principles
A new requirement meets an existing design. Ask what you would build if the requirement had been there from day one. Propagate it through types, docs and examples. Deliver it in small steps.

### Attack the premise
Two fixes sharing one assumption have both failed. Write the assumption down in one sentence and test it directly before the next fix.

### Experience first
Product or scope tradeoffs. Choose the person's delight over implementation convenience. Ship fewer things, finished. The next engineer reading the code is a user too.

### Build the lever
Non-trivial or repeated work. Do the first unit by hand, then write the script, codemod or check that does the rest and can be rerun. Applying this leaves a file in the diff.

## Architecture

### Model the domain
Stateful or heavily branching code. Use a state machine, typed model, table or discriminated union instead of scattered booleans and if/else chains. Don't force it on code that is clear and local.

### Boundary discipline
Validation and error handling. Parse and validate where data enters (CLI args, config, HTTP, the daemon socket, files). Trust the types inside. Keep business logic in pure functions.

### Type system discipline
Designing types or signatures in Rust, TypeScript or Swift. Make illegal states unrepresentable. Give primitives that mean different things different types. Derive types from the schema that owns the shape (`ttyl-api` for the wire, not a hand copy in the app).

### Make operations idempotent
Lifecycle steps, migrations, daemons, retries. Each run reads the current state and applies only the difference. Leftovers from a crashed run must be recognisable. Write to a temp path and rename into place.

### Separate before serializing shared state
Concurrent actors (mates, workers, threads) might write the same file, branch or key. Give each its own first. Lock only when one shared target is a real invariant.

### Migrate callers, then delete
A new internal API replaces an old one. Move every caller and delete the old API in the same change. No long-lived compatibility shims.

## Verification

### Prove it works
Before saying done. Check the real thing: run the feature, read the value, look at the screen. "It compiles" and a delegate's self-report are not proof. When a check passes too easily, suspect the check.

### Fix root causes
Debugging. Find the first place the system did something wrong and fix it there. A guard is a fix only if the state it handles is legitimate. Fix every instance of the pattern.

### Sequence verifiable units
Multi-step work and commit order. Small units, each ending in a check that passes before the next starts. The failing test lands before the fix.

### Test behaviour, not implementation
Writing or keeping a test. Assert what callers can observe. A test should fail when the behaviour breaks and keep passing when only internals change.

### Explain the number
Measuring speed, latency, size or an eval. Write what result would change your decision before running. Name what bounds the number. Rule out that it measured something else (cache, skipped work, errors, noise). Keep run count and spread next to the number.

## Team

### Guard the context window
Large outputs, long files, wide searches. Send bulk reading to a subagent and keep its conclusion. Cap files per phase.

### Never block on the person
Reversible work. Proceed, show the result, let the person correct. Ask only for the actions in huddle-mode's Autonomy list.

### One owner per thing
Every task, worktree, branch and PR has exactly one owning mate. Handing work off transfers ownership in writing (the brief). Two owners means none.

### Encode lessons in structure
You are about to write the same instruction a second time. Turn it into a lint, test, script or check. If it needs judgment, save it to project memory with an example of the failure.
