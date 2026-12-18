# What works

Tested on 2026-12-17 and 18: AGL 22.91.0 "walleye" master snapshots
`agl-ivi-demo-qt-qemuarm64-20261217031559` and `agl-ivi-demo-flutter-qemuarm64-20261217035034`,
unkernel 0.3.0-261211, Node 24.24, and headless Chrome for Testing 159 on a 4-core arm64 server
**without a GPU** (WebGL ran on Chromium's software renderer). "Not tested" means exactly that.

Also run: a Raspberry Pi 4 image of the Flutter demo with an app store (AGL 20.0.4 "trout",
`agl-ivi-demo-flutter-raspberrypi4-64.rootfs.wic.xz`, Flutter 3.32.5), on the kernel from `kernel/`:
it boots to the homescreen and the app store opens; one unit fails at boot (`flatpak-repos-setup`).
It ships seatd without a unit, so `convert.sh` adds one.

**Room for installs.** AGL's changes normally live in the guest's memory, about 1 GB, which is too
little for a Flatpak runtime ("Delta requires 1.0 GB free space"). The page can give AGL a disk the
browser keeps in the site's private storage (OPFS): on by default (8 GB) for the image with an app
store, `?disk=N` for any image, `?disk=0` for none. It is erased at every start unless the address
has `keep=1`. Tested in a normal Chromium profile: that image's first-boot service installed the
GNOME 45 runtime's translations and pulled the runtime itself from Flathub (2.4 GB written) without
an error. In a private (incognito) window, where browsers keep such storage in memory, the same
run failed with write errors at about 1.4 GB: use a normal window for installs. The image's second
store, PensHub (`repo.agl-store.cyou`), did not resolve in DNS on 2026-12-18, so its tab stays empty.

**Flatpak apps.** Tested from Flathub on that image: FlipClock (GTK) and Curo Calculator (Flutter)
open and draw. Flutter and other GTK apps that use OpenGL need `GDK_GL=gles`, which the page sets
for all Flatpak apps at boot (`flatpak override --system --env=GDK_GL=gles`): without it they fail
with "Unable to create a GL context" and show a black window, because the graphics path offers
OpenGL ES, not desktop OpenGL. An app is small but its runtime is not (freedesktop 25.08: 253 MB
to download, 727 MB installed), so the first install takes minutes; the console and the status
line say what Flatpak is doing meanwhile.

**A compositor fault, patched at boot.** agl-compositor 0.0.24 (that image's) ends with a
segmentation fault in `ivi_layout_activate_by_surf()` when the home screen is activated while no
application surface is active: it reads `output->active->role` without checking `output->active`.
Seen once on the live site after a Flatpak app had been on top; the whole session restarts. The
page adds the missing check to the library before the compositor starts
([`web/guest/compositor-fix.sh`](../web/guest/compositor-fix.sh), only for that exact build, by
its SHA-256; `?compositorfix=0` leaves the file alone). The fault could not be reproduced on
demand, so the fix is proven against the crash address in the kernel's report, not against a
repeat of the crash; with it, store, Flatpak app, Home and store again work as before.

| | Status | Notes |
| --- | --- | --- |
| Boot to a shell (`?init=shell`, `check --shell`) | works | 1 to 7 s |
| systemd to `graphical.target` | works | `is-system-running` = `running`, no failed units, both images |
| Qt demo: homescreen, launcher | works | |
| Qt demo: HVAC, Dashboard, Mediaplayer, Navigation, Settings, Radio, Weston Terminal | open and draw | controls inside them barely exercised |
| Flutter demo: homescreen, its Home and Media pages | works in GPU mode | in software mode a frame takes minutes: not usable |
| Pointer and touch | works | |
| Keyboard | works | typed a command into Weston Terminal |
| GPU drawing (compositor and apps on WebGL 2) | works | default in browsers; only measured on software WebGL. WebGL refuses a few OpenGL calls of the Qt homescreen (logged, no visible effect seen) |
| Software drawing (`?gpu=0`, Node) | works | Qt's shader effects are missing: the top bar's icons and three launcher tiles are not drawn |
| Internet: DHCP, DNS, TCP, HTTPS, `ping` | works | through the site's relay; web and DNS ports only; no IPv6, no inbound connections |
| Sound | a card appears in AGL (`kwsnd`) | whether you hear AGL's audio was not tested: the test machine has no audio |
| Bluetooth (Web Bluetooth to `hci0`) | not tested | needs a Chromium browser on a machine with Bluetooth; low-energy devices only |
| USB devices (WebUSB) | hub appears in AGL | passing a real device not tested |
| KUKSA databroker, `databroker-cli` | works | read and publish a signal with the apps' tokens |
| WiFi (simulated) | yes, with the kernel from `kernel/` | `mac80211_hwsim`: connman scans, joins the simulated access point "undash" and gets an address by DHCP. It is a WiFi network inside the guest, not the host's WiFi; internet stays on the wired link |
| CAN, `vcan`, `kuksa-can-provider` | yes, with the kernel from `kernel/` | the simulator sends frames on `can0`; the provider decodes them with AGL's DBC file into the databroker; `candump`/`cansend` work. No WiFi and no CAN with unkernel's stock kernel |
| SELinux, audit, IPv6, kernel modules | no | not in the stock kernel |
| `systemctl poweroff` from the guest | unclear | did not finish within the test's time in one run |
| Firefox, Safari, phones, a real GPU | not tested | unkernel itself supports them; 2 GiB of guest memory may be too much for a phone (`?mem=1024`) |
| x86-64 and 32-bit ARM images | no | unkernel runs aarch64 user space only |

## Speed and memory

| | Measured |
| --- | --- |
| `undash check` to `running` (Node, software drawing) | about 70 s |
| Page to `graphical.target` (Chromium, 2 CPUs, GPU mode on software WebGL) | 1 min 20 s to 1 min 50 s |
| First start of a Qt app | about 7 s (Node, software drawing) |
| Guest memory in use: Qt homescreen, launcher and three apps | about 540 MB software, about 700 MB GPU mode |
| Guest memory in use: Flutter homescreen | about 690 MB |
| Image read during a boot | about 275 MiB of 1.1 GiB |

The server these were measured on was busy with other work, and has no GPU; a desktop with one
should do better, and that has not been measured. Not done yet, and would cut the cold boot:
restoring a snapshot of a booted system, masking demo services a showcase does not need.

## Known problems

- One boot of the Flutter image logged `erofs: failed to read inode meta block ... -4` (a block read
  over HTTP that was interrupted). The system came up; it did not appear in two later boots.
- Before the software backend and GPU mode, each Qt app used about 540 MB and the fourth one got
  the homescreen killed for memory. If you build an image without undash's files, you will see that.

## Report what you find

If you try another image, machine or browser, an issue with the output of
`undash check IMAGE --log boot.log` is the most useful thing you can send.
