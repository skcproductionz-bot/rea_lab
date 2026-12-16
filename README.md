# rea_lab

Personal creative tools, built for fun and personal use. One repo, one shared engine, one folder per desktop app.

```
shared/          engine and UI every app reuses
  core/          geometry model, node graph (dirty flags + cached cooking), Point Script language, noise
  nodes/         the procedural geometry node library
  mesh/          polygon modelling: extrude, inset, bevel, loop cut, edge loops
  anim/          keyframe curves (auto, flat, linear, step) and named animation channels
  ui/            three.js viewport, node network editor, settings panel, timeline, graph editor, dark theme
  io/            OBJ, STL, GLB and ZIP writers, GLB optimiser (glTF-Transform), canvas-to-video playblast recorder
  render/        progressive GPU path tracer (BVH, physically based materials) used by Kiln, Lathe and Strobe
  color/         colour grading maths, .cube LUTs and grade node types
  timeline/      the editing timeline model (tracks, clips, cuts, trims, dissolves, audio mix)
  automation/    the control socket every app opens, so scripts and Claude can drive it
  test/          engine tests (npm test)
apps/
  kiln/          Kiln: node-based procedural 3D, in the spirit of Houdini (Electron desktop app)
  lathe/         Lathe: modelling, rigging and animation, in the spirit of Maya (Electron desktop app)
  strobe/        Strobe: 3D motion graphics with cloners, effectors, fields and keyframes (Electron desktop app)
  grain/         Grain: video editing and colour grading, in the spirit of DaVinci Resolve (Electron desktop app)
tools/
  rea-mcp/       MCP server and `rea` command line: Claude Code drives the apps through it
  ci/            headless smoke test that CI runs
```

## Let Claude drive the apps

Open an app, start Claude Code in this folder, and ask in plain words ("In Kiln, scatter rocks on a hill and export a GLB to my Desktop"). Claude finds the `rea` MCP server through `.mcp.json`, reads each app's command list, makes the change, and takes a screenshot to check it. Each app opens a local control socket on start (127.0.0.1 only, with a password file in `~/.rea/control/`); `REA_CONTROL=0` turns it off. Setup and examples: [tools/rea-mcp/README.md](tools/rea-mcp/README.md). How the socket works and how to add a command: [shared/automation/README.md](shared/automation/README.md).

For renders and exports with no window, write a job file and run `npm run rea -- batch job.json` (examples in [tools/rea-mcp/examples](tools/rea-mcp/examples)).

Every 3D app has a **Render view** button that switches the viewport to the path tracer, for film-quality light, shadows, glass and reflections. See [shared/render/README.md](shared/render/README.md).

`shared/motion/` holds keyframe tracks (smooth, eased, linear and hold interpolation) that any animated app can use.

## Run Lathe

```sh
npm install
npm run lathe        # run it
npm run lathe:mac    # build Lathe.app as a .dmg in apps/lathe/release/
```

See [apps/lathe/README.md](apps/lathe/README.md) for what it does and how it works.

## Run Grain (video editor)

```sh
npm install
npm run grain
```

`npm run grain:mac` makes Grain.app. Details in [apps/grain/README.md](apps/grain/README.md).

## Run Kiln on your Mac

You need Node.js 20 or newer (`brew install node`, or the installer from nodejs.org).

```sh
git clone https://github.com/skcproductionz-bot/rea_lab.git
cd rea_lab
npm install
npm run kiln
```

## Make a Kiln.app you can double-click

```sh
npm run kiln:mac
```

The app lands in `apps/kiln/release/` as a `.dmg`. It is not signed with an Apple developer certificate, so the first time you open it, right-click Kiln.app and choose Open, then confirm.

## Using Kiln

- Tab or right-click in the network adds a node. Drag from a node's teal output dot to another node's input dot to wire them.
- The round flag on a node picks what the viewport shows. Only the changed node and those after it recook.
- File menu: New, Open, Save (`.kiln` files), Export GLB / OBJ / STL, and an OBJ sequence of every frame for animation.
- Point Script runs code once per point: `@P.y += sin(@P.x * 4 + @Time) * 0.2;`. The full list is under Help › How Kiln Works.

## How it was built

Kiln follows the design of node-based procedural tools as described in public documentation and open source code (SideFX's public HDK and VEX docs, Blender Geometry Nodes, the Houdini Engine plugins). No proprietary software was decompiled or copied; the code, name and look are original.

## Run Strobe

Same setup as Kiln, then:

```sh
npm run strobe        # opens the app
npm run strobe:mac    # builds Strobe.dmg into apps/strobe/release/
```

On Windows the same `npm run strobe` works; to make an installer run `npx electron-builder --win` inside `apps/strobe`. See [apps/strobe/README.md](apps/strobe/README.md) for how to use it.

## Tests

```sh
npm test
```

GitHub Actions runs the tests on every push and pull request, builds all four apps, and starts each one headless to check it can still be driven (`.github/workflows/ci.yml`). To get Mac `.dmg` files without building them yourself, open the **Actions** tab, pick **Mac apps**, and click **Run workflow** (or push a tag like `v0.3.0`). The files appear under the run's **Artifacts**.

## Working with Claude Code

`CLAUDE.md` tells Claude how this repo is laid out and the project's rules. Two project skills in `.claude/skills/` teach it how to drive the apps (`drive-rea-apps`) and how to add a new command to an app (`add-rea-command`).
