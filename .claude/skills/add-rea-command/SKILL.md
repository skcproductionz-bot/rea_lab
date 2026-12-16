---
name: add-rea-command
description: Use when adding or changing an automation command in a rea_lab app (apps/*/src/automation.js), or when a new app feature needs to be reachable from Claude, scripts and rea batch.
---

# Adding a control-socket command to a rea_lab app

Every user-facing feature should also be a command, so Claude, `rea_script` and `rea batch` can use it. The full guide is in `shared/automation/README.md`. This is the checklist.

## Steps

1. **Find the app's own function** for the feature in `apps/<app>/src/app.js`. A command calls the same code the UI does. Don't write a second version of the logic. If the UI function opens a dialog or asks a question, give it an optional argument (for example a path, or `force`) so automation can skip the dialog. Keep the UI path unchanged.
2. **Pass it in** through the context object at the bottom of `app.js`, where `register<App>Automation({...})` is called.
3. **Add the entry** in `apps/<app>/src/automation.js`:
   - `description`: one plain sentence. Claude reads it to decide when to use the command, so name the units and defaults.
   - `params: params({...})` with the `S` helpers (`S.str`, `S.num`, `S.int`, `S.bool`, `S.vec3`, `S.arr`, `S.oneOf`, `S.ref`, `S.map`, and `S.opt(...)` for optional). Arguments are checked against this before `run`.
   - `writes: 'file'` (uses `params.path`) or `writes: 'folder'` (uses `params.folder`) if it writes to disk. The main process then allows exactly that path. Never add another way to write files.
   - `run`: returns plain data that says what happened (ids, counts, path and bytes). Throw `new Error('...')` with a message that tells the caller what to fix.
4. **Undo:** a command that changes the document commits an undo step the same way the UI does (copy a neighbouring command), so `undo` reverts it.
5. **Main-process-only work** (reading files by path, ffmpeg, probing media) goes in `methods` in `apps/<app>/main.cjs`, as Grain's `media.import` does.

## Check it

1. `npm test` (add a unit test when the logic is more than a pass-through).
2. `npm run <app>:build`.
3. Try it for real: `npm run <app>`, then `npm run rea -- commands <app> <name>` and `npm run rea -- call <app> <name> '{...}'`. Try a bad argument too, and look with `npm run rea -- screenshot <app> /tmp/x.png`.
4. If it writes files, run it once headless in a small job with `npm run rea -- batch job.json`.
5. If the command is useful in CI, add a step to `tools/ci/smoke-job.json`.
