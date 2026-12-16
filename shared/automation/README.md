# Automation: the control socket

Every REA app (Kiln, Lathe, Strobe, Grain) can be driven from outside: by the `rea` command line, by your own scripts, and by Claude Code through [`tools/rea-mcp`](../../tools/rea-mcp/README.md).

## How it works

```
Claude Code ──MCP──▶ rea-mcp ──┐
rea CLI / scripts ─────────────┼──TCP 127.0.0.1──▶ app main process ──executeJavaScript──▶ page: window.__rea.call()
                               │                    (control-server.cjs)                    (registry.js + src/automation.js)
                     ~/.rea/control/<app>.json  (port + token, written by the app on start)
```

1. When an app starts, its main process calls `startControl()` from `control-server.cjs`. That opens a server on **127.0.0.1 only**, on a random free port, and writes `~/.rea/control/<app>.json` with the port and a random token. The file is readable only by you (mode 600) and is removed when the app quits.
2. A client connects, sends `{"id":0,"method":"auth","params":{"token":"…"}}`, then sends one JSON object per line: `{"id":1,"method":"nodes.add","params":{"type":"grid"}}`. Each reply is `{"id":1,"result":…}` or `{"id":1,"error":{"code":"…","message":"…"}}`.
3. A few methods run in the main process: `app.info`, `app.focus`, `app.screenshot`, `script.run`, `document.open`, plus Grain's `media.import` and `lut.load` (they read files). Everything else is passed to the page.
4. In the page, each app's `src/automation.js` lists its commands with `exposeAutomation()` from `registry.js`. A command has a description, a small JSON Schema for its parameters, and a `run` function that uses the same functions as the app's buttons, so **undo, autosave and the on-screen view stay in step**. Calls run one at a time.
5. A command that writes a file declares `writes: 'file'` (its `path` parameter) or `writes: 'folder'` (its `folder` parameter). The main process makes the path absolute, creates its folder and allows that one path, exactly as if you had picked it in a save dialog. Paths must be absolute or start with `~/`.

`commands.list` returns every command with its schema, so tools never need a hard-coded list.

## Turning it off

Start an app with `REA_CONTROL=0` to skip the socket. `REA_CONTROL_DIR` moves the discovery folder (the tests and `rea batch` use this).

## Headless

Start an app with `--headless` or `REA_HEADLESS=1` and its window stays hidden (and on a Mac it gets no Dock icon). Rendering, exports and screenshots still work, because the page keeps running at full speed. `app.quit` closes an app without the unsaved-changes question. If `REA_PARENT_PID` is set, the app quits by itself when that process ends, so a stopped batch never leaves a hidden app behind. `rea batch` (in `tools/rea-mcp`) uses all three.

## Adding a command

In `apps/<app>/src/automation.js`, add an entry:

```js
'nodes.rename': {
  description: 'Rename a node.',                        // what Claude reads to decide when to use it
  params: params({ node: S.ref('Node id or name'), name: S.str('New name') }),
  run: ({ node: ref, name }) => { const nd = node(ref); nd.name = name; done(); return summary(nd); },
},
```

Return plain data that says what happened (the new object, a path and a size). Throw an `Error` with a plain-language message when something is wrong; it reaches the caller as the error message. Then add a line to the test for that app if the logic is more than a pass-through.

## Files

| File | Runs in | What it does |
| --- | --- | --- |
| `control-server.cjs` | Electron main process (bundled to `apps/<app>/dist/control.cjs` at build) | Socket, token, discovery file, main-process methods, write permissions |
| `registry.js` | The page (bundled into `dist/app.js`) | `exposeAutomation`, schema helpers `S` and `params`, argument checks, JSON encoding |
| `apps/<app>/src/automation.js` | The page | That app's commands |
