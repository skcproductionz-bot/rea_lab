---
name: drive-rea-apps
description: Use when asked to make, change, render or export something in Kiln, Lathe, Strobe or Grain (the rea_lab apps) through the rea MCP tools or the rea command line, including batch jobs over many files.
---

# Driving the rea_lab apps

The `rea` MCP server talks to the four apps over a local control socket. Kiln is procedural 3D nodes, Lathe is modelling, rigging and animation, Strobe is motion graphics and Grain is video editing and grading.

## Work loop

1. `rea_apps` shows what is open. `rea_launch` opens an app; from the repo it builds first, so allow about 30 s.
2. `rea_commands` with a `filter` (for example `nodes.` or `export`) gives exact names and parameter schemas. Read them before the first call. Don't guess parameter names.
3. `rea_call` runs one command. Every result says what changed (ids, counts, paths, sizes). Use the ids it returns in later calls; names also work.
4. `rea_screenshot` after anything visible. Look at it before you say a change is done.
5. If something goes wrong, `undo` puts it back. Errors are plain sentences that say what to fix, so read them and correct the call. Don't retry the same call unchanged.

## Choosing the tool

- One or a few changes: `rea_call`.
- Many similar edits, or logic like loops and maths: `rea_script`. `api.call(command, params)` runs commands inside the app, and the internals are on `api` (Kiln `api.graph`, Lathe `api.scene`, Strobe `api.scene`, Grain `api.project`). Return a small JSON value, not whole objects.
- Long renders, exports, or the same steps over many files: `rea_batch`. It runs a hidden copy of the app and quits it at the end, so the user's open copy is left alone. The job format is in `tools/rea-mcp/README.md` (steps `call`, `open`, `script`, `screenshot`, `each`; `${vars}`). Example jobs are in `tools/rea-mcp/examples/`.

## AI generation (rough passes only)

- `rea_gen_models` lists what's ready (which services have keys) and this month's spend. `rea_generate` makes a picture, a rough GLB, a clip, voice, music or a sound effect.
- SKC's rule: paid AI is only for rough passes, such as blocking, base meshes, rigs and a quick look at an idea. Do the detailing and every art pass yourself in the apps, with free assets. Don't use AI to "improve" detail.
- Prefer the cheap defaults (`image` costs about $0.003, `model` about $0.02 with Trellis). Say the price before anything over a few cents.
- If a result has `needsApproval`, nothing was spent. Tell SKC the price, wait for a yes, then run again with `confirm: true`. Never set `confirm` without that yes.
- If a service has no key, say which one and the command to add it (`npm run rea -- gen key <service>`). Don't ask SKC to paste a key into chat.
- Generated 3D comes out as GLB files. Grain can take pictures, clips and audio directly with `importInto: "grain"`.

## Files

- Output paths must be absolute or start with `~/`. Folders are created as needed.
- Save the document (`document.save` with a path) when the user will want to reopen the work. Say where every file went.
- GLB exports from Kiln, Lathe and Strobe are optimised. `optimize` is `clean` by default (lossless, opens anywhere), or `compact` (much smaller, for three.js and web viewers; some desktop apps can't read it), or `off`. See `shared/io/README.md`.
- Grain reads media by path: `media.import` with `paths`, then `clips.place` with the media ids it returns.

## Per-app notes

- **Kiln:** `nodes.types` lists node types and their parameters. Build a chain with `nodes.add` and `input` (the upstream node), then `nodes.display` on the last node. `nodes.cook` returns point and polygon counts and bounds, which is a quick way to check the result without a screenshot. `scene.new` with `preset` (rocks, tower, fountain) gives working examples to learn from.
- **Lathe:** objects take `t`, `r` and `s` as [x, y, z]. `keys.set` keys channels at a frame. `mesh.info` lists faces with centres and normals, so pick faces by normal (the top face has normal [0, 1, 0]) before `mesh.edit` extrude or inset. Rigging: add `joint` objects with `parent`, then `rig.bind`. `playblast` writes an MP4.
- **Strobe:** `types.list` lists object types. Effectors link to the last cloner unless `link` says otherwise. Animate with `objects.set` plus `key: true` and `frame`. `render.settings` uses `w` and `h`, and quality is `draft`, `high` or `path` (path tracing is slow, so tell the user). `render.sequence` can take minutes, so prefer `rea_batch` for it.
- **Grain:** `project.info` gives media, tracks and clips. `color.grade` takes corrector settings such as `contrast`, `sat`, `temp`, `tint`, `liftM`, `gammaM` and `gainM`, plus wheels as [r, g, b]. `render` writes H.264 or HEVC `.mp4`, or ProRes `.mov`.

## Don't

- Don't type into the app window or click through menus. Use commands.
- Don't throw away the user's open work. `scene.new` and `project.new` skip the unsaved-changes question, so ask first, or use `rea_batch` for scratch work.
