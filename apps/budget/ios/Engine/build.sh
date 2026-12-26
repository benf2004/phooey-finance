#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
ESBUILD=../node_modules/.bin/esbuild
[ -x "$ESBUILD" ] || ESBUILD=../../../node_modules/.bin/esbuild
if ! [ -x "$ESBUILD" ]; then
  echo "error: Install the root and budget npm dependencies before building Budget."
  exit 1
fi
"$ESBUILD" Engine/bridge.ts --bundle --define:import.meta.url=undefined --define:import.meta.env.BASE_URL='"/"' --platform=browser --target=safari18 --format=iife --global-name=BudgetEngine --minify --legal-comments=inline --outfile="$1"
icons=../../../packages/shared/icons
resources=$(dirname "$1")
cp "$icons/PhooeyFluent.ttf" "$resources/"
cp "$icons/names.json" "$resources/CategoryIcons.json"
cp "$icons/search.json" "$resources/CategorySearch.json"
