# shared/render: the path tracer

![Same scene, real-time on the left, path traced on the right](before-after.png)

A progressive GPU path tracer that Kiln, Lathe and Strobe share. It renders the same three.js scenes the apps
already build, so there is nothing to convert or export.

## Use it

- **Kiln, Lathe, Strobe:** press **Render view** in the viewport toolbar (shortcut **P** in Kiln and Strobe,
  **V** in Lathe). The view starts grainy and cleans up while the camera stays still. Orbit and it restarts.
  The counter in the corner shows samples per pixel; it stops at 1,024 so the laptop can rest.
- **Strobe final frames:** Scene › Render › Quality › **Path traced (film quality)**. Set samples per pixel
  (256 is a good default, 1,024 for hero shots) and light bounces, then use Render… as before.

## How it works

1. **Flatten** (`scene-pack.js`). Every visible mesh is turned into world-space triangles, with its normals,
   vertex colours and a row in a material table (base colour, roughness, metalness, emission, glass,
   clearcoat, opacity). Clones (instanced meshes) are expanded and skinned meshes are posed. Lights go into a
   light table. Helpers, grids and gizmos are skipped because apps keep them on layer 1 or draw them as lines.
2. **Sort** (`bvh.js`). The triangles are grouped into a BVH, a tree of nested boxes, using the surface area
   heuristic to choose good splits. A ray then tests a few dozen boxes instead of every triangle.
3. **Upload.** The tree, triangles, materials and lights are packed into float textures 2,048 texels wide.
4. **Trace** (`shaders.js`). A fragment shader runs once per pixel per sample. It fires a camera ray, finds
   the closest hit by walking the BVH, adds light aimed straight at a randomly chosen lamp (with a shadow ray),
   then picks a bounce direction from the material: diffuse, GGX glossy reflection, clearcoat, or glass
   refraction chosen by the Fresnel amount. It repeats for up to 8 bounces, ending weak paths early
   (Russian roulette). Each result is added to a running sum in a float texture.
5. **Show.** The sum divided by the sample count is the image. It goes through the same ACES filmic curve
   and sRGB conversion as the apps' normal renderer.

Light units follow three.js, and the built-in studio lighting is calibrated against three.js's
RoomEnvironment, so a scene keeps its brightness when you switch renderers (checked within about 2% for sun,
point, spot and area lights).

## What it does not do yet

These are on the roadmap, in roughly this order: a denoiser, image textures and normal maps, HDRI
environment maps, linear EXR output for Grain, motion blur, volumes, and splitting the BVH into per-object
trees so moving one object doesn't rebuild everything. Shadow-catcher floors (Strobe's "shadow only") are
left out of path-traced renders for now, and haze/fog is ignored.

Learned from public sources: *Physically Based Rendering* (Pharr, Jakob, Humphreys), Walter et al. 2007 on
rough glass, Heitz on GGX, and the open source projects Blender Cycles and three-gpu-pathtracer. No code was
copied.
