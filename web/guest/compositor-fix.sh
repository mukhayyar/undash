#!/bin/sh
# agl-compositor 0.0.24 ends with a segmentation fault when the background (the home screen) is
# activated while no application surface is active: ivi_layout_activate_by_surf() reads
# output->active->role without checking output->active. That is the state after a window that
# AGL's shell does not manage (a Flatpak app) was on top, so "Home" then restarts the whole
# session. This adds the missing check to the library in place: a branch to five instructions put
# in the padding after the code, where a missing active surface takes the ordinary path. Only this
# exact build is touched (checked by its SHA-256); prints what it did.
f=/usr/lib/agl-compositor/libexec_compositor.so.0.0.24
[ -f "$f" ] || { echo "compositor-fix: not this compositor"; exit 0; }
sum=$(sha256sum "$f" | cut -d' ' -f1)
[ "$sum" = 67486344e9416f4e4f99a2b5235db852af1b068fb4c96adf1fe5314b046bc23e ] && { echo "compositor-fix: already applied"; exit 0; }
[ "$sum" = b0e54da7dfe70932d832612e7b825ead79326a71ccf885e8ddb10000dd32530b ] || { echo "compositor-fix: another build, left alone"; exit 0; }
cp -p "$f" "$f.new" || exit 1
put() { printf "$2" | dd of="$f.new" bs=1 seek="$1" conv=notrunc 2>/dev/null; }
put 96 '\060'; put 104 '\060'                 # the code segment grows by the new instructions
put 60296 '\042\060\000\024'                  # 0xeb88: b 0x1ac10
put 109584 '\040\374\371\264\000\140\100\271\037\044\000\161\300\374\371\124\335\317\377\027'
#   0x1ac10: cbz x0, 0xeb94 ; ldr w0, [x0, #96] ; cmp w0, #9 ; b.eq 0xebb4 ; b 0xeb94
mv "$f.new" "$f" && echo "compositor-fix: applied ($(sha256sum "$f" | cut -c1-16))"
