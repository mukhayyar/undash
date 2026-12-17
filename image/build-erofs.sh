#!/bin/bash
# build-erofs.sh IMAGE.ext4 OUT.erofs
# Packs a converted ext4 image (convert.sh) as a zstd-compressed erofs image labelled kwroot, which
# is what the page streams: about a third of the bytes, read lazily with Range requests.
# Needs root to loop-mount (sudo) and Docker for a mkfs.erofs with zstd; capped at 2 CPUs and 3 GB.
set -euo pipefail
img=$(realpath "$1") out=$(realpath -m "$2")
mnt=$(mktemp -d)
trap 'sudo umount "$mnt" 2>/dev/null || true; rmdir "$mnt"' EXIT
sudo mount -o loop,ro,noload "$img" "$mnt"
mkdir -p "$(dirname "$out")"
sudo nice -n 15 docker run --rm --cpus=2 --memory=3g --memory-swap=3g \
	-v "$mnt:/src:ro" -v "$(dirname "$out"):/out" debian:trixie-slim sh -ec "
	apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends erofs-utils >/dev/null 2>&1
	mkfs.erofs --quiet -zzstd,level=12 -C131072 -Efragments -L kwroot -T ${SOURCE_DATE_EPOCH:-1797476159} /out/$(basename "$out") /src
	chown $(id -u):$(id -g) /out/$(basename "$out")"
ls -la "$out"
