# Lathe

Lathe is a desktop app for modelling, rigging and animating in 3D, in the spirit of the big character and animation suites. It's an original build for personal use, with its own name, look and code.

## Run it

You need Node.js 20 or newer (`brew install node` on a Mac, or the installer from nodejs.org on Windows).

```sh
git clone https://github.com/skcproductionz-bot/rea_lab.git
cd rea_lab
npm install
npm run lathe
```

On a Mac, `npm run lathe:mac` builds `Lathe.app` into `apps/lathe/release/` as a `.dmg`. It isn't signed, so the first time you open it, right-click it, choose Open and confirm. On Windows, `npm run lathe` works the same way. To build a Windows installer, add a `"win"` target to `apps/lathe/package.json` and run `npx electron-builder --win` from `apps/lathe`.

## What's in version 0.1

| Area | What you can do |
| --- | --- |
| Scene | Outliner tree with drag-to-parent, rename, show/hide, groups, duplicate, undo/redo, save/open `.lathe` files, autosave |
| Modelling | Cube, sphere, cylinder, plane and torus. Vertex, edge and face modes. Move, rotate and scale gizmos for objects and components. Extrude, inset, bevel, loop cut, edge loop select and delete faces, plus an "Adjust last" slider for each |
| Rigging | Joint tool (click to place a chain), bind skin with automatic weights, unbind |
| Animation | Set key (S), auto key, a timeline with key ticks, a graph editor with Auto, Flat, Linear and Step tangents, play and step |
| Cameras | Add a camera from the view, set the focal length, look through it |
| Output | **Render view** (V) path-traces the viewport for film-quality light and shadows. Playblast to MP4 (or WebM), GLB export with meshes, skeleton, skin weights, cameras and animation, OBJ export |

## How it works

- **Scene tree.** Every object stores a translate, a rotate (in degrees) and a scale relative to its parent. Its place in the world comes from multiplying those down the tree, which is why moving a parent carries its children.
- **Meshes.** A mesh is a list of points and a list of faces, each face being a loop of point numbers. Extrude copies a face's points, pushes them out along the face normal, and builds a wall of four-sided faces on every outer edge. Loop cut walks from one quad to the next across opposite edges and splits each one. Bevel slides each corner along its neighbouring edges and fills the gap with a new face. All of these live in `shared/mesh/polyops.js`, so the other apps can use them too.
- **Skinning.** Binding records where every joint is (its "bind pose"). Each point gets up to four joints, weighted by how close it is to each bone, with the weights adding up to 1. When a joint turns, each point moves by the weighted blend of its joints' movements since the bind pose.
- **Keys and curves.** A key is a frame and a value. Between two keys, Lathe draws a smooth curve from each key's slope (a cubic Hermite spline). "Auto" picks slopes that never overshoot, "Flat" eases in and out, "Linear" draws straight lines and "Step" holds until the next key. See `shared/anim/curves.js`.
- **Playblast.** Lathe renders every frame through the chosen camera into a hidden canvas and records it with the browser's video encoder, at the scene's frame rate.
- **GLB.** Lathe rebuilds the scene as three.js objects, samples every animated object once per frame, and writes them out with three.js's glTF exporter. The result passes the official glTF validator, and opens in Unity, Unreal, Godot and Blender.

- **Render view.** The shared path tracer (`shared/render/`) reads the same three.js scene the viewport draws, skipping helpers on layer 1, and refines the image while the camera holds still.

## Not yet

FBX export, smooth (subdivision) preview, paintable weights, IK handles, constraints, materials and textures, and moving several objects with one gizmo are next. Each will come as its own pull request.

## Tests

`npm test` at the repo root runs the shared engine tests and Lathe's scene and skinning tests.
