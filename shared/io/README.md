# shared/io: file writers

| File | What it writes |
| --- | --- |
| `export.js` | OBJ, binary STL and GLB (through three.js), and a store-only ZIP |
| `playblast.js` | A canvas recorded to MP4 or WebM |
| `optimize.js` | Smaller GLBs, with [glTF-Transform](https://gltf-transform.dev) (MIT) and [meshoptimizer](https://github.com/zeux/meshoptimizer) (MIT) |
| `optimize-client.js` | The page's side of `optimize.js` |

## Smaller GLB files

Every GLB that Kiln, Lathe and Strobe export goes through `optimizeGLB` first. There are three levels:

| Level | What it does | Opens in |
| --- | --- | --- |
| `clean` (default) | Lossless. Merges duplicate meshes and materials, joins vertices that three.js wrote separately for each triangle, drops keyframes a straight line already gives, and removes unused data. Empty objects, joints and cameras you made stay. | Everything that opens GLB: Blender, Unity, Unreal, Godot, web viewers |
| `compact` | `clean`, plus one shared mesh for repeated copies (GPU instancing), 16-bit positions and normals, and meshopt compression | three.js, Babylon.js and most web viewers. Some desktop apps can't read meshopt yet, so use `clean` for those. |
| `off` | The file exactly as three.js wrote it | Everything |

![Each pair: the original GLB on the left and the compact one on the right, drawn by three.js. They match.](docs/glb-optimise.jpg)

Sizes from the built-in examples:

| Scene | Original | clean | compact |
| --- | --- | --- | --- |
| Kiln "rocks" (16,921 polygons) | 747 KB | 747 KB | 180 KB (76% smaller) |
| Lathe demo (skinned arm and animation) | 75 KB | 34 KB (54% smaller) | 15 KB (79% smaller) |
| Strobe "wave" (cloner) | 72 KB | 30 KB (58% smaller) | 24 KB (67% smaller) |

All of them pass the Khronos glTF Validator with no errors.

**In the apps:** File > Export GLB uses `clean`. File > Export Compact GLB (web viewers) uses `compact` (in Kiln it is under File > Export). **From Claude or a batch job:** pass `optimize` to the `export` command, for example `{ "format": "glb", "path": "~/out.glb", "optimize": "compact" }`. The result reports `bytes` and `unoptimizedBytes`.

**How it works:** the page makes the GLB with three.js as before, then hands the bytes to the main process. There `optimize.js` (bundled to `dist/optimize.mjs` at build) reads the file into a glTF-Transform document, runs the steps for the level, and writes it back. The page itself can't run it: glTF-Transform's texture tools compile code at load time, which the apps' security policy blocks. If the result would be bigger, which can happen with tiny scenes, the original is kept. Tests: `shared/test/optimize.test.js`.
