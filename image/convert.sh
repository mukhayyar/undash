#!/bin/bash
# convert.sh IMAGE.ext4 OVERLAY_DIR [IMAGE_ID]
# Turns a stock AGL qemuarm64 ext4 root file system into an unkernel distro image, in place,
# without root: label kwroot, /usr/lib/kw-distro, a kw-init the base execs as PID 1, poweroff/reboot
# wrappers, and (for agl.init=systemd) units for the console shell and the SDK's terminal server,
# with the serial gettys masked (they wait for dev-*.device units that never appear).
set -euo pipefail
img=$1 ov=$2 id=${3:-agl-custom}
PATH=/usr/sbin:/sbin:$PATH
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
printf 'agl\n' > "$tmp/kw-distro"
printf '%s\n' "$id" > "$tmp/kw-image"
e2label "$img" kwroot
cmds=$tmp/cmds
put() { # put SRC DEST MODE
	printf 'rm %s\nwrite %s %s\nsif %s mode %s\nsif %s uid 0\nsif %s gid 0\n' "$2" "$1" "$2" "$2" "$3" "$2" "$2" >> "$cmds"
}
link() { printf 'rm %s\nsymlink %s %s\n' "$1" "$1" "$2" >> "$cmds"; } # link NAME TARGET
: > "$cmds"
# Only directories that are missing: debugfs leaks an inode when asked to mkdir one that exists,
# which would make a second run of this script corrupt the image.
for d in /usr/local /usr/local/sbin /etc/systemd /etc/systemd/system /etc/systemd/system/multi-user.target.wants /etc/systemd/system/agl-compositor.service.d /etc/systemd/system/seatd.service.d /etc/systemd/system.conf.d /etc/systemd/system/agl-app@org.freedesktop.weston.wayland-terminal.service.d; do
	debugfs -R "stat $d" "$img" 2>/dev/null | grep -q 'Type: directory' || printf 'mkdir %s\n' "$d" >> "$cmds"
done
put "$tmp/kw-distro" /usr/lib/kw-distro 0100644
put "$tmp/kw-image" /usr/lib/kw-image 0100644
put "$ov/kw-init" /usr/local/sbin/kw-init 0100755
put "$ov/kw-poweroff" /usr/local/sbin/poweroff 0100755
put "$ov/kw-poweroff" /usr/local/sbin/reboot 0100755
put "$ov/kw-console.service" /etc/systemd/system/kw-console.service 0100644
put "$ov/kw-tty.service" /etc/systemd/system/kw-tty.service 0100644
put "$ov/fstab" /etc/fstab 0100644
put "$ov/agl-compositor-unkernel.conf" /etc/systemd/system/agl-compositor.service.d/10-unkernel.conf 0100644
put "$ov/weston.ini" /etc/xdg/weston/weston.ini 0100644
put "$ov/seatd-unkernel.conf" /etc/systemd/system/seatd.service.d/10-unkernel.conf 0100644
put "$ov/system-unkernel.conf" /etc/systemd/system.conf.d/10-unkernel.conf 0100644
put "$ov/undash-compositor" /usr/local/sbin/undash-compositor 0100755
put "$ov/terminal-network.conf" /etc/systemd/system/agl-app@org.freedesktop.weston.wayland-terminal.service.d/zz-unkernel.conf 0100644
link /etc/systemd/system/multi-user.target.wants/kw-console.service /etc/systemd/system/kw-console.service
# An image with seatd but no unit for it (AGL 20 "trout" for Raspberry Pi): bring our own, or the
# compositor, which is not root, gets no seat and exits.
if debugfs -R 'stat /usr/bin/seatd' "$img" 2>/dev/null | grep -q 'Type: regular' &&
	! debugfs -R 'stat /usr/lib/systemd/system/seatd.service' "$img" 2>/dev/null | grep -q 'Type: regular'; then
	put "$ov/seatd.service" /etc/systemd/system/seatd.service 0100644
	link /etc/systemd/system/multi-user.target.wants/seatd.service /etc/systemd/system/seatd.service
fi
link /etc/systemd/system/multi-user.target.wants/kw-tty.service /etc/systemd/system/kw-tty.service
# No audit subsystem in the kernel; core dumps of a crash-looping service cost seconds of emulated CPU
# each. psplash draws a fixed-size picture made for another screen, cropped on this one; the page
# shows its own boot progress instead.
for u in serial-getty@hvc0.service serial-getty@ttyAMA0.service getty@tty1.service auditd.service audit-rules.service systemd-coredump.socket kuksa-can-provider.service psplash-start@.service psplash-start.service psplash-systemd.service; do
	link /etc/systemd/system/$u /dev/null
done
debugfs -w -f "$cmds" "$img" > "$tmp/log" 2>&1 || true
grep -v -E '^debugfs( 1\.|:)|File not found by ext2_lookup|^Allocated inode|already exists|^$' "$tmp/log" || true
debugfs -R 'ls -l /usr/local/sbin' "$img" 2>/dev/null | awk '{print $2, $NF}' | grep -E 'kw-init|poweroff|reboot'
debugfs -R 'cat /usr/lib/kw-distro' "$img" 2>/dev/null
# A check of the result, where this host's e2fsprogs knows the image's features (AGL images use
# orphan_file, e2fsprogs 1.47+); an older one can write the files above but not check them.
if out=$(e2fsck -fn "$img" 2>&1); then
	echo "$out" | tail -1
elif echo "$out" | grep -q 'unsupported feature'; then
	echo "convert.sh: not checked: this e2fsck is too old for the image's features ($(e2fsck -V 2>&1 | head -1))"
else
	echo "$out" | tail -5 >&2
	echo "convert.sh: e2fsck found problems in $img" >&2
	exit 1
fi
echo "label: $(e2label "$img")"
