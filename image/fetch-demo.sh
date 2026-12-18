#!/bin/bash
# fetch-demo.sh [NAME] [OUT]
# Downloads a ready-to-boot image (already prepared and packed as erofs) from the one the live demo
# site serves: no conversion needed, "undash serve OUT" runs it. NAME is qt (default) or another
# name the site lists; OUT defaults to work/agl-NAME.erofs. UNDASH_SITE picks another site.
set -eu
site=${UNDASH_SITE:-https://agl.mukhayyar.my.id}
name=${1:-qt}
out=${2:-work/agl-$name.erofs}
url=$(curl -fsS "$site/config.js" | node -e '
	let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
		const c = JSON.parse(s.replace(/^\s*export default\s*/, "").replace(/;\s*$/, ""));
		const u = (c.images ?? {})[process.argv[1]] ?? (process.argv[1] === "qt" ? c.image : undefined);
		if (!u) { console.error(`fetch-demo.sh: the site has no image named "${process.argv[1]}" (it has: ${Object.keys(c.images ?? {}).join(", ") || "one unnamed image"})`); process.exit(1); }
		console.log(u);
	});' "$name")
mkdir -p "$(dirname "$out")"
echo "fetch-demo.sh: $url -> $out"
curl -fL -C - --retry 5 -o "$out" "$url"
echo "fetch-demo.sh: done. Next: node bin/undash.mjs serve $out"
