# rea_lab

SKC's personal app-recreation lab: original, free desktop versions of creative apps, for personal use only (never shared or sold). Explain things in plain language; SKC is learning.

## Ground rules

- Study apps only from public sources: official docs, SDKs, public APIs, open source projects, visible behaviour.
- Never decompile or crack proprietary binaries whose licence forbids it, and never bypass DRM, licensing or paywalls.
- Copy features, not branding, assets or code. Every app has its own name, icon and look (Kiln, Lathe, Strobe, Grain).
- Never put API keys or account details in the repo. Ask SKC before using any paid service.
- Paid AI (fal.ai, Hugging Face, Meshy, ElevenLabs, through `rea gen`) is only for rough passes: blocking, base meshes, rigs, a quick look at an idea. Detailing, design and every art pass are done locally in the apps with free open-source assets. Spend is capped at $25 a month, and any job over $2 needs SKC's yes first. See `tools/rea-mcp/gen/README.md`.

## Layout

- `apps/<app>/`: one Electron desktop app per folder. `main.cjs` is the main process (window, menus, dialogs, file writes); `src/app.js` is the page; `src/automation.js` lists the app's commands for the control socket.
- `shared/`: code every app reuses (geometry, node graph, mesh ops, animation curves, three.js UI, exporters, path tracer, colour grading, timeline, automation). Put anything two apps need here, not in an app.
- `tools/rea-mcp/`: the MCP server, the `rea` command line, and `rea batch`.
- `tools/ci/`: the headless smoke test CI runs.

Stack: Electron 45, plain JavaScript (ES modules) bundled with esbuild, three.js. No TypeScript, no UI framework.

## Commands

```sh
npm install                 # once, from the repo root (npm workspaces)
npm test                    # all unit tests (node --test), a few seconds
npm run kiln                # build and open an app: kiln, lathe, strobe, grain
npm run kiln:build          # build only
npm run kiln:mac            # make apps/kiln/release/Kiln-<version>-arm64.dmg
npm run rea -- apps         # which apps are open; see tools/rea-mcp/README.md
npm run rea -- batch tools/rea-mcp/examples/kiln-presets.json   # headless job
```

After changing an app, run `npm test` and build that app. For a visible change, open the app and look (or use `rea_screenshot`).

## Driving the apps

The `rea` MCP server (`.mcp.json`) gives Claude Code tools to drive the four apps: `rea_launch`, `rea_commands`, `rea_call`, `rea_script`, `rea_screenshot`, `rea_batch`, and `rea_gen_models` and `rea_generate` for AI rough passes. Read `.claude/skills/drive-rea-apps/SKILL.md` before using them. Each app opens a token-protected socket on 127.0.0.1 (discovery file in `~/.rea/control/`). Output paths must be absolute or start with `~/`.

## Conventions

- Every new feature ships as its own pull request with a short demo (a screenshot, GIF or rendered file) and a plain "how it works" note.
- Every user-facing action gets an automation command too, so Claude and batch jobs can use it. See `.claude/skills/add-rea-command/SKILL.md`.
- Pure logic (geometry, curves, timeline, grading) lives in `shared/` with unit tests in `shared/test/` or `apps/<app>/test/`.
- Undo: commands that change the document go through the app's normal undo path, so Cmd+Z works after automation too.
- Writing files: the main process only writes paths the user chose in a dialog, or paths a command marked `writes: 'file' | 'folder'`. Don't add other ways to write files.
- Keep code comments short and plain. README sections explain how to run things on a Mac first (SKC uses an Apple silicon Mac).

## CI

`.github/workflows/ci.yml` runs on every push and PR: `npm test`, a build of all four apps, and `tools/ci/smoke.sh`, which starts each app headless under Xvfb and runs `tools/ci/smoke-job.json`. `.github/workflows/mac-apps.yml` builds unsigned `.dmg` files on a `v*` tag or by hand from the Actions tab.
