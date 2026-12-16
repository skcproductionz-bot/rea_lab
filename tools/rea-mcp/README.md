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
```

## How it works

`client.js` reads `~/.rea/control/*.json` (skipping files whose app has quit), connects to the app's port on 127.0.0.1, sends the token, then sends one JSON request per line. `server.js` wraps that in six MCP tools using the official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). `launch.js` runs `npm run <app>` in the repo (or `open -a /Applications/<App>.app`) and waits for the app's discovery file. Logs of launched apps go to `~/.rea/logs/`.

## Tests

`npm test` from the repo root runs `test/mcp.test.js`: it starts `server.js` the way Claude Code does, against a stand-in app, and calls each tool.
