# rea-mcp

An [MCP](https://modelcontextprotocol.io) server that lets Claude Code drive Kiln, Lathe, Strobe and Grain on your Mac, plus `rea`, a command line for the same thing. Both talk to the control socket each app opens on start (see [shared/automation](../../shared/automation/README.md)).

![The four apps after being driven through their control sockets](docs/demo.jpg)

## Set it up (once)

From the `rea_lab` folder:

```sh
npm install
```

Claude Code picks the server up by itself when you start it inside `rea_lab`, because the repo has a `.mcp.json`. To use it from any folder instead:

```sh
claude mcp add rea --scope user -- node /Users/aryan/claude/rea_lab/tools/rea-mcp/server.js
```

Check with `claude mcp list` (it should show `rea`), or `/mcp` inside Claude Code.

## What Claude gets

| Tool | What it does |
| --- | --- |
| `rea_apps` | Which apps are open |
| `rea_launch` | Open an app (builds from the repo first) and wait until it takes commands |
| `rea_commands` | An app's commands, with descriptions and parameter schemas |
| `rea_call` | Run one command, e.g. Kiln `nodes.add` `{"type":"grid"}` |
| `rea_script` | Run JavaScript inside an app with `api` in scope, for batch edits |
| `rea_screenshot` | A picture of the app window, so Claude can check its work |

Things to ask Claude, once an app is open:

- "In Kiln, scatter 200 rocks on a noisy hill and export it as a GLB to ~/Desktop/hill.glb."
- "In Lathe, make a cube, extrude its top face twice, add a two-joint chain, bind it and key a wave over 48 frames, then playblast to ~/Movies/test.mp4."
- "In Strobe, make a 6 by 6 cloner of rounded cubes with a wave effector, a blue metal material, and render frames 0 to 60 to ~/Renders/wave."
- "In Grain, import everything in ~/Footage/trip, lay the clips end to end with half-second dissolves, warm up the grade a little and render a 1080p MP4."

## The command line

```sh
npm run rea -- apps
npm run rea -- launch strobe
npm run rea -- commands kiln nodes.
npm run rea -- call kiln nodes.add '{"type":"sphere","params":{"r":1}}'
npm run rea -- script lathe 'return api.scene.nodes.length'
npm run rea -- screenshot grain ~/Desktop/grain.png
npm run rea -- batch tools/rea-mcp/examples/kiln-presets.json
```

## Batch jobs (no window)

`rea batch job.json` starts a fresh copy of the app with no window, runs the steps in the file, saves what they make, and quits the app. A copy you have open is left alone, so you can keep working while a long render runs. If the batch is stopped (Ctrl+C), the hidden app notices within two seconds and quits too.

![Outputs of the four example jobs: a Strobe render, a Lathe playblast frame, and a clip before and after a Grain grade](docs/batch-demo.jpg)

A job names one app and a list of steps:

```json
{
  "vars": { "out": "out/kiln" },
  "app": "kiln",
  "steps": [
    { "each": ["rocks", "tower", "fountain"], "as": "preset", "steps": [
      { "call": "scene.new", "params": { "preset": "${preset}" } },
      { "call": "export", "params": { "format": "glb", "path": "${out}/${preset}.glb" } }
    ] }
  ]
}
```

| Step | What it does |
| --- | --- |
| `{ "call": "export", "params": {...} }` | Runs one command, the same ones `rea commands <app>` lists |
| `{ "open": "scene.kiln" }` | Opens a document |
| `{ "script": "return api.graph.nodes.length" }` | Runs JavaScript in the app (a string, or a list of lines) |
| `{ "screenshot": "out/window.png" }` | Saves a picture of the hidden window |
| `{ "each": "shots/*.kiln", "as": "shot", "steps": [...] }` | Repeats steps for each item in a list, or each file a pattern matches |

- `${name}` in any text is filled in from `vars`, from `--set name=value` on the command line, or from the built-ins: `jobDir`, `cwd`, `home` and `date`. Inside `each`, `${shot}` is the item, plus `${shot_name}` (file name), `${shot_stem}` (without extension) and `${shot_index}` (1, 2, 3...).
- Relative `path`, `folder` and `paths` values are taken from the job file's folder. `~/` is your home folder.
- A step that fails stops the job and says which step it was. Add `"continueOnError": true` to go on to the next job.
- A step waits up to 30 minutes. Give a slow one `"timeout": 3600` (seconds).
- Several apps in one file: `{ "jobs": [ { "app": "kiln", "steps": [...] }, { "app": "strobe", "steps": [...] } ] }`.
- Options: `--show` shows the window while it runs, `--keep-open` leaves the app open afterwards, `--json` prints the full report.

Examples in [examples/](examples/): `kiln-presets.json` (three scenes to GLB), `kiln-each-file.json` (every `.kiln` in a folder to OBJ), `strobe-render.json` (a still and 24 frames), `lathe-playblast.json` (an MP4 and a GLB) and `grain-grade-render.json` (import, grade and render; run it with `--set clip=/path/to/clip.mp4`).

Claude can run jobs too, through the `rea_batch` tool.

## AI generation (rough passes)

`npm run rea -- gen ...` and the `rea_generate` tool make rough assets with fal.ai, Hugging Face, Meshy and ElevenLabs, with a $25 monthly cap and a yes needed for any job over $2. Setup, prices and the rule about what AI is for: [gen/README.md](gen/README.md).

## How it works

`client.js` reads `~/.rea/control/*.json` (skipping files whose app has quit), connects to the app's port on 127.0.0.1, sends the token, then sends one JSON request per line. `server.js` wraps that in nine MCP tools using the official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). `launch.js` runs `npm run <app>` in the repo (or `open -a /Applications/<App>.app`) and waits for the app's discovery file. Logs of launched apps go to `~/.rea/logs/`. `batch.js` runs job files: it gives each batch its own control folder, starts the apps with `REA_HEADLESS=1` (no window shown, no Dock icon, animation not slowed down while hidden), and ends with `app.quit`.

## Tests

`npm test` from the repo root runs `test/mcp.test.js`: it starts `server.js` the way Claude Code does, against a stand-in app, and calls each tool. `test/batch.test.js` checks job files, variables, paths and loops, and runs a whole batch against the stand-in.
