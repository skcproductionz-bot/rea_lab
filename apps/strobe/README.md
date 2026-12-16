# Strobe

A 3D motion graphics app for making cinematic titles, loops and abstract animation. You build a scene from objects in a tree, copy them with cloners, push the copies around with effectors, decide where the effect happens with fields, animate anything with keyframes, and render PNG frames for your video editor.

It follows the ideas of tools like Cinema 4D's MoGraph as described in public manuals and open source projects (Blender, three.js, Godot). The code, name and look are original. Personal use only.

## Run it

You need Node.js 20 or newer (`brew install node` on a Mac, or the installer from nodejs.org on Windows).

```sh
git clone https://github.com/skcproductionz-bot/rea_lab.git
cd rea_lab
npm install
npm run strobe
```

### Make an app you can double-click

- **Mac (Apple Silicon):** `npm run strobe:mac`. The `.dmg` lands in `apps/strobe/release/`. It is not signed, so the first time, right-click Strobe.app, choose Open, then confirm.
- **Windows:** `cd apps/strobe && npm run build && npx electron-builder --win`. The installer lands in `apps/strobe/release/`.

## What is in this first version

| Area | What you get |
| --- | --- |
| Objects | Cube (with rounded corners), sphere, cylinder, cone, torus, plane, capsule, null groups. Drag in the object list to parent or reorder. |
| Splines | Circle, rectangle, star, polygon, helix, and 3D-ready text in three fonts. |
| Generators | **Cloner** (line, grid, circle, or over another object's surface), **Array** (rippling ring), **Extrude** (depth and bevel), **Sweep** (profile along a path, with grow-on), **Lathe**. |
| Effectors | **Plain**, **Random** (fixed or flowing noise), **Step**, **Wave**, **Delay**. Each can move, turn, grow and colour clones. |
| Fields | Sphere, box, linear ramp and noise, with soft edges and invert. Fields are objects you can move and animate. |
| Animation | A key diamond on every setting, autokey, smooth / eased / linear / hold keys, a timeline you can scrub, and draggable keys. |
| Look | Physically based materials (metal, roughness, clear coat, glass, glow), point, spot, sun and area lights with soft shadows, studio reflections, haze, a floor that can catch only shadows. |
| Output | Render one frame or every frame to PNG at any size, 2× supersampled or path traced for film-quality light, optionally with a transparent background. **Render view** (P) previews the path tracer in the viewport. Export the current frame as GLB. Save scenes as `.strobe` files; an autosave is kept too. |

Open **Examples** in the top bar to see each part working: a wave grid with a moving hot spot, a 3D title reveal, a glowing spiral and spikes scattered on a planet.

## How it works

**Everything is an object in one tree.** An object has a type, a name, a parent, its settings, and keyframes for any setting. The scene file is just that list as JSON.

**Each frame is built from scratch.** For frame *f*, Strobe reads every setting at *f* (blending between keys), then walks the tree and builds a three.js scene. Shapes come from a cache, so only settings that change cost anything. Because nothing depends on the previous frame, you can jump anywhere on the timeline and render frames in any order.

**Cloners make clones, effectors change them.** A cloner first lays out a list of clones (each a position, rotation, scale and colour). Then it runs its ticked effectors from top to bottom. For each clone, an effector works out a weight: its strength times the strongest of its fields at that clone's position in the world (1 if no field is ticked). It then moves, turns, grows or colours the clone by that weight. Delay is the odd one out: it looks at where the clones were a few frames ago and blends towards that, which gives a lag without any simulation.

**Clones are drawn with instancing.** All clones of one child share one mesh on the graphics card, so thousands of clones stay smooth. A cloner inside a cloner multiplies the instances.

**Sweep carries a frame along the path.** The path is sampled evenly, and a sideways direction is carried from point to point by the smallest turn (parallel transport), so the profile never flips. Start and Grow cut the path, which is how you draw a sweep on over time.

**Rendering uses a second, off-screen renderer** at the render size (twice the size for High quality, then scaled down for clean edges) and looks through the first visible Camera object. With Quality set to Path traced, it hands the scene to the shared path tracer in `shared/render/` instead, which averages hundreds of light paths per pixel for real soft shadows, bounced light, reflections and glass.

## Code map

```
src/types.js      every object type and its settings
src/scene.js      the scene document: tree edits, keyframes, save and load
src/mograph.js    cloner layouts, effectors and fields (plain maths, tested)
src/splines.js    spline curves, text outlines and the sweep mesh
src/build.js      turns the scene at a frame into three.js objects
src/render.js     off-screen frame rendering
src/ui/           object list, settings panel, timeline ruler
shared/motion/keyframes.js   keyframe tracks, shared with other apps
```

Tests: `npm test` from the repo root.
