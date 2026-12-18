#!/usr/bin/env bash
# Build unkernel's kernel with kernel/agl.config added (WiFi through mac80211_hwsim, CAN), inside
# the container of kernel/Dockerfile. Run from the undash checkout:
#
#   kernel/build.sh [SRC_DIR]     (default SRC_DIR: work/unkernel)
#
# SRC_DIR is a clone of github.com/pithings/unkernel at the tag of the unkernel package in
# package.json (the kernel must match the SDK). Output: SRC_DIR/vendor/build/kernel{,-smp}/
# vmlinux32.wasm; kernel/bundle.mjs then makes the file the page loads. The first run builds a
# patched LLVM linker (about 1 h 40 min on two cores) and both kernels.
# DOCKER="sudo docker" and CPUS=2 MEM=3g JOBS=2 in the environment change the defaults.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="$(realpath "${1:-$here/../work/unkernel}")"
docker=${DOCKER:-docker}
$docker build -q -f "$here/Dockerfile" -t undash-kernel-build "$here" >/dev/null
$docker run --rm --name undash-kbuild --cpus="${CPUS:-2}" --memory="${MEM:-3g}" --memory-swap="${MEM:-3g}" \
	--user "$(id -u):$(id -g)" -e HOME=/tmp/home -e JOBS="${JOBS:-2}" \
	-v "$src:/src" -v "$here/agl.config:/agl.config:ro" -w /src undash-kernel-build nice -n 15 bash -ec '
	mkdir -p $HOME
	git config --global --add safe.directory "*"
	git config --global user.name undash; git config --global user.email undash@localhost
	k=vendor/src/linux-wasm-kernel
	base=$(sed -n "s/^LINUX_BASE=//p" kernel/build.sh)
	repo=$(sed -n "s/^LINUX_REPO=.*:-\(.*\)}\"$/\1/p" kernel/build.sh)
	if [ ! -e $k/.git ]; then   # as build.sh prepares it: the base commit, then the series
		mkdir -p $k && git -C $k init -q && git -C $k remote add origin "$repo"
		git -C $k fetch -q --depth 1 origin "$base" && git -C $k checkout -q --detach FETCH_HEAD
		git -C $k am -q $(sed "s|^|$PWD/kernel/patches/linux/|" kernel/patches/linux/series)
		git -C $k checkout -q -b kw-arm64-user
	fi
	if ! git -C $k log --format=%s "$base..HEAD" | grep -qx "undash: WiFi (mac80211_hwsim) and CAN"; then
		# the stock choices that agl.config reverses (FW_LOADER: selected by cfg80211)
		sed -i -E "/^# CONFIG_(WIRELESS|WLAN|FW_LOADER) is not set$/d" $k/arch/wasm/configs/kw_defconfig
		cat /agl.config >> $k/arch/wasm/configs/kw_defconfig
		git -C $k commit -q -am "undash: WiFi (mac80211_hwsim) and CAN"
	fi
	kernel/build.sh kernel
	kernel/build.sh smp
	ls -la vendor/build/kernel/vmlinux32.wasm vendor/build/kernel-smp/vmlinux32.wasm
'
