# Grain

A video editor and colour grading app for your own films and cinematics, in the spirit of DaVinci Resolve, with its own name, look and code. Three pages: **Edit** to cut, **Color** to grade, **Deliver** to render.

## Run it

You need Node.js 20 or newer (on a Mac: `brew install node`, or the installer from nodejs.org; on Windows: the installer from nodejs.org).

```sh
git clone https://github.com/skcproductionz-bot/rea_lab.git
cd rea_lab
npm install
npm run grain
```

`npm install` also downloads a copy of FFmpeg for your computer (the `ffmpeg-static` package), which Grain uses to read media, make preview copies and render. If that download is blocked, install FFmpeg yourself (`brew install ffmpeg` on a Mac) and Grain will find it.

## Make Grain.app

```sh
npm run grain:mac
```

The `.dmg` lands in `apps/grain/release/`. It is not signed with an Apple developer certificate, so the first time, right-click Grain.app, choose Open, then confirm. On Windows, `npx electron-builder --win` inside `apps/grain` makes an installer the same way.

## What it does

- **Media pool:** import video, audio and stills (button, Cmd+I, or drop files on the window). Files Chromium can't play, such as ProRes, DNxHR or MKV, get an H.264 preview copy in the background; renders still use the original.
- **Timeline:** as many video and audio tracks as you like. Drag to move (overwrites what it lands on), drag edges to trim, Ripple mode closes gaps, blade tool and Cmd+B cut, Cmd+T dissolves, snapping, in/out marks, linked audio and video.
- **Inspector:** zoom, position, opacity, fades and dissolve length for video; volume and fades for audio.
- **Color:** a node tree per clip (Source, Corrector, HSL Key, LUT, Black & White, Mixer), lift/gamma/gain/offset wheels, Y/R/G/B curves, contrast, saturation, hue, temperature and tint, .cube LUT loading, grade copy/paste, export a grade as a .cube, and waveform, RGB parade, vectorscope and histogram scopes.
- **Deliver:** H.264 or H.265 MP4, or ProRes 422 HQ MOV, at timeline size, 4K, 1080p or 720p, whole timeline or in to out, with the audio mixed from your original files.

## How it works

- **Times are whole frames.** Every clip stores where it starts on the timeline, where it starts in its file, and how long it is, all in frames, so cuts never drift (`shared/timeline/timeline.js`).
- **A grade is a function.** Each colour node turns a colour into another colour, so a whole tree is one function from the original pixel to the graded one. Grain samples that function on a 33×33×33 grid, a 3D look-up table, and the graphics card applies it to every pixel with WebGL2 (`shared/color/`, `src/player.js`). Preview and render use the same table, so the render matches the viewer.
- **Playback** keeps one video element per clip on screen, synced to the timeline clock, and parks the next clip on its first frame a moment before each cut.
- **Rendering** puts every frame exactly in place, draws it offscreen at the export size, and pipes the raw pixels to FFmpeg, which encodes them and builds the audio mix from the original files with a filter graph.

Built from public documentation and open source projects (Kdenlive and MLT, Shotcut, OpenColorIO, Natron, FFmpeg). Nothing proprietary was decompiled or copied.
