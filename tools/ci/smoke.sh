#!/usr/bin/env bash
# CI smoke test: starts each app headless and runs tools/ci/smoke-job.json through `rea batch`.
# Linux runners have no GPU and no setuid sandbox, so a stand-in `npm` starts Electron with
# software WebGL (SwiftShader) and --no-sandbox. On a Mac you never need this: use `npm run rea -- batch`.
# Needs the apps built first (npm run <app>:build) and a display (xvfb-run).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
shim="$(mktemp -d)"
cat > "$shim/npm" <<SHIM
#!/usr/bin/env bash
# "npm run <app>" -> Electron with CI flags
exec "$repo/node_modules/.bin/electron" "$repo/apps/\$2" --no-sandbox --ignore-gpu-blocklist --use-angle=swiftshader --enable-unsafe-swiftshader
SHIM
chmod +x "$shim/npm"
rm -rf "$repo/tools/ci/out"
PATH="$shim:$PATH" node "$repo/tools/rea-mcp/cli.js" batch "$repo/tools/ci/smoke-job.json"
for f in kiln-rocks.glb lathe-demo.glb strobe-wave.png kiln.png lathe.png strobe.png grain.png; do
  test -s "$repo/tools/ci/out/$f" || { echo "missing output: $f"; exit 1; }
done
echo "Smoke test passed: all four apps started headless and made their files."
