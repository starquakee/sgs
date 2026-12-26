#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
node -e 'if (process.versions.node.split(".")[0] !== "22") throw Error("Use Node 22")'
while IFS= read -r -d '' path; do
  case "$path" in
    *.js|*.mjs) node --check "$path" ;;
    *.css) node -e 'const vite=require("node:module").createRequire(require.resolve("vite",{paths:["apps/core"]})); vite("postcss").parse(require("node:fs").readFileSync(process.argv[1],"utf8"))' "$path" ;;
  esac
done < <(git diff --name-only --diff-filter=ACMR -z HEAD -- apps/core/sgs tests/sgs)
node --test --test-reporter=dot tests/sgs/*.test.mjs
