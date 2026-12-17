#!/bin/bash
# fetch.sh OUT_DIR [URL]
# Downloads AGL's prebuilt qemuarm64 demo root file system (agl-ivi-demo-qt, .ext4.xz) into
# OUT_DIR/agl-qt.ext4.xz. AGL's download server gives each connection only about 15 KB/s, so this
# fetches 8 MiB ranges 16 at a time, each resumed until complete, then checks the xz stream.
set -u
out=${1:?usage: fetch.sh OUT_DIR [URL]}
U=${2:-https://download.automotivelinux.org/AGL/snapshots/master/latest/qemuarm64/deploy/images/qemuarm64/agl-ivi-demo-qt-qemuarm64.ext4.xz}
SIZE=$(curl -sSIL "$U" | tr -d '\r' | awk 'tolower($1)=="content-length:"{n=$2} END{print n}')
[ -n "$SIZE" ] || { echo "fetch.sh: no Content-Length for $U" >&2; exit 1; }
CH=$((8*1024*1024))
mkdir -p "$out/parts"
N=$(( (SIZE + CH - 1) / CH ))
one() {
  i=$1; s=$((i*CH)); e=$((s+CH-1)); [ $e -lt $SIZE ] || e=$((SIZE-1)); want=$((e-s+1)); f=$(printf '%s/p%04d' "$out/parts" $i)
  for try in $(seq 1 40); do
    have=$(stat -c %s "$f" 2>/dev/null || echo 0)
    [ "$have" -eq "$want" ] && return 0
    [ "$have" -gt "$want" ] && { rm -f "$f"; have=0; }
    curl -sS -L --connect-timeout 20 --speed-limit 500 --speed-time 60 -r $((s+have))-$e "$U" >> "$f" 2>/dev/null
  done
  echo "chunk $i failed" >&2; return 1
}
export -f one; export U SIZE CH out
seq 0 $((N-1)) | xargs -P 16 -I{} bash -c 'one {}'
cat "$out"/parts/p* > "$out/agl-qt.ext4.xz"
got=$(stat -c %s "$out/agl-qt.ext4.xz")
echo "assembled $got of $SIZE bytes"
[ "$got" -eq "$SIZE" ] && xz -t "$out/agl-qt.ext4.xz" && echo "XZ INTEGRITY OK" && rm -rf "$out/parts" && xz -l "$out/agl-qt.ext4.xz"
