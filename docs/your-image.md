# Run your own AGL image

## Which images work

unkernel runs **aarch64 (arm64) user space** on its own kernel. So what undash needs from an AGL
build is the root file system of an arm64 machine. The kernel, boot loader and device tree in the
build are not used.

| Image | Status |
| --- | --- |
| `qemuarm64`, `*.ext4` or `*.ext4.xz` (e.g. `agl-ivi-demo-qt-qemuarm64.ext4.xz`) | **tested**, the reference |
| other arm64 machines' `*.ext4` (`virtio-aarch64`, `generic-arm64`, ...) | should work the same way; not tested |
| arm64 `*.wic`, `*.wic.xz`, `*.wic.zst` (`raspberrypi4`, `raspberrypi5`, ...) | `prepare` extracts the largest ext4 partition (tested on a synthetic disk image only); board images may start services for hardware that is not there |
| `agl-ivi-demo-flutter` | not tested yet |
| `qemux86-64`, `intel-corei7-64` (`.wic`, `.vmdk`, `.ext4`) | **not supported**: x86-64 user space |
| 32-bit `qemuarm`, RISC-V | **not supported** |
| ISO | AGL does not produce ISO images for arm64; use the `.ext4.xz` |

The CPU the image is built for must be within ARMv8.0-A with the common extensions (AES, SHA, CRC32,
LSE atomics); `qemuarm64`'s Cortex-A57 tuning is.

## Get an image

**Ready-made.** AGL's CI publishes images at
<https://download.automotivelinux.org/AGL/> (`release/<name>/<version>/qemuarm64/deploy/images/qemuarm64/`
and `snapshots/master/latest/...`). `image/fetch.sh DIR [URL]` downloads one in parallel ranges,
because that server gives each connection only a few KB/s.

**Your own build.** Follow AGL's
[Building an AGL image](https://docs.automotivelinux.org/en/master/#01_Getting_Started/02_Building_AGL_Image/01_Build_Process_Overview/)
guide and pick the `qemuarm64` machine:

```sh
repo init -u https://gerrit.automotivelinux.org/gerrit/AGL/AGL-repo && repo sync
source meta-agl/scripts/aglsetup.sh -m qemuarm64 -b build agl-demo agl-devel   # -h lists machines and features
bitbake agl-ivi-demo-qt
# the image: build/tmp/deploy/images/qemuarm64/agl-ivi-demo-qt-qemuarm64.ext4.xz
```

`agl-devel` gives root a login without a password, which `check` and the page's console use.
A Yocto build needs about 100 GB of disk and hours; undash only needs its result.

Below, `undash` stands for `node bin/undash.mjs` in a checkout of this repository.

## prepare

```sh
undash prepare IMAGE [-o OUT.ext4] [--erofs OUT.erofs] [--id NAME]
```

Decompresses the image, takes the root file system out of a disk image if it is one, and adds a few
files so that it boots on unkernel ([How it works](how-it-works.md) lists them). It needs no root,
and running it again on its own output is safe. The original file is not changed.

`--erofs` also packs a zstd-compressed erofs image: about a fifth of the size (5.3 GiB to 1.1 GiB for
the Qt demo), which is what you want to host. That step loop-mounts the image, so it needs `sudo`,
and Docker for an `mkfs.erofs` with zstd. Both forms boot the same way.

## check

```sh
undash check IMAGE [--timeout 300] [--screenshot OUT.png] [--log boot.log] [--shell] [--mem 2048]
```

Boots the image headless in Node and reports:

```
undash: Automotive Grade Linux 22.91.0 (walleye) answers after 16 s
undash: system is running after 101 s; agl-compositor=active homescreen=active launcher=active
undash: failed units:            (only when there are some)
  my-broken.service
undash: screenshot home.png (1080x1920)
```

Exit status 0: systemd says `running`. 1: `degraded` (some unit failed), or the system did not come
up within `--timeout` seconds. `--log` keeps the whole console, including systemd's status lines.
`--shell` skips systemd and only checks that the image's shell starts (a few seconds), which tells a
broken image from a broken service. `--screenshot` waits 45 more seconds for the homescreen to draw
(`--settle N` changes that).

In CI (an untested sketch for GitHub Actions; Node runs the same wasm on any runner):

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 24 }
- run: git clone --depth 1 https://github.com/mukhayyar/undash && npm ci --prefix undash
- run: node undash/bin/undash.mjs prepare build/tmp/deploy/images/qemuarm64/agl-ivi-demo-qt-qemuarm64.ext4.xz -o agl.ext4
- run: node undash/bin/undash.mjs check agl.ext4 --screenshot home.png --log boot.log
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: undash, path: "home.png\nboot.log" }
```

## serve

```sh
undash serve IMAGE [--port 8080] [--host 127.0.0.1]
```

Serves the page with that image. Browsers give the page the features it needs (several CPUs) only on
`http://127.0.0.1` / `localhost` or over HTTPS, so to show it to others see [Put it on a website](hosting.md).

Page options, as URL parameters: `?init=shell` (no systemd), `?mem=3072` (guest memory, MiB),
`?cpus=2`, `?gl=0`, `?distro=URL` (another image), `?append=...` (extra kernel command line).
The console under the display is a root shell: type a command and press Enter.

## A kernel with WiFi and CAN

unkernel's stock kernel has no WiFi and no CAN. For the simulator's CAN path and the Devices tab's
WiFi row, use the variant this repository builds: the same kernel source and configuration with
`mac80211_hwsim` (two simulated WiFi radios), `vcan` and the CAN protocols switched on
([`kernel/agl.config`](../kernel/agl.config)).

```sh
# ready-made (14 MB), the one the live site uses:
curl -fLo work/unkernel-agl.wasm https://agl-img.mukhayyar.my.id/kernels/unkernel-agl-d474a7dc9e84260b.wasm

# or build it: Docker, about two hours the first time (it builds unkernel's toolchain), 3 GB of memory
kernel/build.sh && node kernel/bundle.mjs            # -> work/unkernel-agl.wasm

node bin/undash.mjs check agl.ext4 --kernel work/unkernel-agl.wasm
node bin/undash.mjs serve agl.ext4 --kernel work/unkernel-agl.wasm --net
```

On a hosted site, set `AGL_KERNEL_URL` (or `undash export --kernel-url URL`). Without a kernel of
your own everything else works as before; the page says "this kernel has no CAN" and the WiFi row
says there is no radio. The kernel is GPL-2.0; `kernel/` holds everything needed to rebuild it.

Inside AGL, with this kernel:

```sh
ip link add dev can0 type vcan && ip link set up can0     # a CAN bus (the simulator does this itself)
cansend can0 123#DEADBEEF; candump can0
iw dev                                                     # wlan0 and wlan1, two radios that hear each other
connmanctl scan wifi && connmanctl services                # after "Start access point" in the Devices tab
```

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| `check`: "the guest's terminal server did not answer" | The image does not reach `basic.target`. Run with `--log boot.log` and read it; try `--shell`. If `--shell` fails too, the image is not arm64 or has no working `/bin/sh`. |
| `system is degraded` | Some unit failed; they are listed. Services that need hardware unkernel does not have (CAN, audit, SELinux, IPv6, kernel modules) fail; mask them as `image/convert.sh` does for the demo's. |
| The display stays black, `agl-compositor` not active | The compositor unit asks for something undash's drop-in does not cover. `journalctl -u agl-compositor -u seatd` in the console says what. |
| The UI is sideways or the wrong size | Your `weston.ini` rotates or sets a mode; undash replaces `/etc/xdg/weston/weston.ini` with a portrait 1080x1920 one. Edit `image/overlay/weston.ini` and the size in `web/main.js`, then `prepare` again. |
| `convert.sh: not checked: this e2fsck is too old` | Harmless: AGL images use an ext4 feature that e2fsprogs before 1.47 cannot check. The files were written. |
| The page says the browser cannot run it | It needs JSPI: Chrome or Edge 137+, Firefox 153+, Safari 27+. |
| The page boots on 1 CPU only | The page is not cross-origin isolated: use `undash serve` or send the headers in [hosting](hosting.md). |
