#!/usr/bin/env bash
# Refreshes items-data.json, the item list bundled for the panel search
# autocomplete, from warframe.market. Usage: ./update-items.sh
set -euo pipefail
cd "$(dirname "$0")"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

curl -sSf --max-time 60 -H 'Language: en' https://api.warframe.market/v2/items -o "$tmp"
node -e '
  const { compactItemList } = require("./item-search.js");
  const pairs = compactItemList(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).data);
  if (!pairs) { console.error("Unexpected item list; items-data.json left as is."); process.exit(1); }
  require("fs").writeFileSync("items-data.json", JSON.stringify(pairs) + "\n");
  console.log(`items-data.json: ${pairs.length} items`);
' "$tmp"
