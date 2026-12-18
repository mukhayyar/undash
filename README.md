# undash

**Run an Automotive Grade Linux image in a browser tab.** Live: **https://agl.mukhayyar.my.id**

<p align="center">
  <img src="docs/homescreen.png" width="30%" alt="The AGL demo homescreen: launcher, media player, HVAC, navigation, phone, radio and settings tiles">
  <img src="docs/page-hvac.png" width="62%" alt="The undash page: AGL's HVAC app on the left, the Linux boot console on the right">
</p>

You built [Automotive Grade Linux](https://www.automotivelinux.org/) (AGL), or downloaded one of its
ready-made images. undash boots that image without QEMU, a board or a VM: in Node for an automated
check, or in a web page anyone can open:

```sh
undash prepare agl-ivi-demo-qt-qemuarm64.ext4.xz -o agl.ext4   # make the image bootable here
undash check   agl.ext4 --screenshot home.png                  # boot it headless, report, screenshot
undash serve   agl.ext4                                        # the page, at http://127.0.0.1:8080/
```

(`undash` is `node bin/undash.mjs` in a checkout of this repository; it is not on npm yet.)

It runs on [unkernel](https://github.com/pithings/unkernel), a real Linux kernel compiled to
WebAssembly that runs unmodified aarch64 programs. The AGL user space is the real one: systemd, the
AGL compositor, the Qt homescreen, PipeWire, the KUKSA databroker. Nothing is streamed from a server.

undash is an independent project, not affiliated with or endorsed by the Linux Foundation or the
Automotive Grade Linux project. "Automotive Grade Linux" and "AGL" are their marks.

## Where is everything?

This repository is small on purpose; the two big parts are not in it.

| Part | What it is | Where it lives | Size |
| --- | --- | --- | --- |
| Linux kernel and arm64 emulator | Linux 7.3 compiled to WebAssembly, by the unkernel project | the `unkernel` npm package (`npm install` fetches it) | 18 MB |
| AGL | the real root file system: systemd, the compositor, the Qt apps | one image file, on object storage or your disk | 1.1 GB |
| undash | the page, the image converter, the `undash` tool, these docs | this repository | 2 MB |

When the page opens, the kernel starts inside the tab, mounts the image over HTTP (reading only the
blocks it needs), and runs AGL's own `systemd`. AGL's programs are unmodified arm64 binaries;
unkernel translates them to WebAssembly as they run. [How it works](docs/how-it-works.md) has the
details, including every file undash adds to an image and why.

## Documentation

| | |
| --- | --- |
| [Run it on your own machine](docs/localhost.md) | the tutorial: from `git clone` to AGL on `localhost` in five minutes |
| [Run your own AGL image](docs/your-image.md) | which images work, building one, `prepare` / `check` / `serve`, troubleshooting |
| [Put it on a website](docs/hosting.md) | what the host must provide, Cloudflare R2, Docker, embedding |
| [How it works](docs/how-it-works.md) | what undash changes in an image and why, the page, the boot |
| [What works](docs/compatibility.md) | tested images and features, known gaps |

## Quick start

Needs Linux with Node 24.20+, `xz`, and e2fsprogs (`debugfs`, `e2label`). No root.

```sh
git clone https://github.com/mukhayyar/undash && cd undash && npm install

# AGL's ready-made demo for QEMU aarch64 (679 MiB; their server is slow, this fetches in parallel)
image/fetch.sh work
node bin/undash.mjs prepare work/agl-qt.ext4.xz -o work/agl.ext4

node bin/undash.mjs check work/agl.ext4 --screenshot home.png
#   undash: Automotive Grade Linux 22.91.0 (walleye) answers after 16 s
#   undash: system is running after 101 s; agl-compositor=active homescreen=active launcher=active
#   undash: screenshot home.png (1080x1920)

node bin/undash.mjs serve work/agl.ext4       # open http://127.0.0.1:8080/
```

`check` exits 0 when systemd reports the system `running`, so it works as a smoke test in CI.

## What to expect

Measured on 2026-12-17 with AGL 22.91.0 (walleye) `agl-ivi-demo-qt` for qemuarm64 on unkernel
0.3.0-261211, on a 4-core arm64 server:

- systemd reaches `graphical.target` with no failed units; the homescreen and launcher draw, and
  tapping a tile opens the app (HVAC tested).
- A cold boot takes about 100 s in Node and 2 to 2.5 minutes in Chromium. User space is emulated, so
  it is slow next to QEMU with KVM; it is for looking at a build, not for benchmarks.
- The page reads the image lazily: a boot to the homescreen fetched 275 MiB of the 1.1 GiB erofs image.
- Rendering is in software. No sound, guest network or CAN bus yet ([What works](docs/compatibility.md)).

## Credits

- [unkernel](https://github.com/pithings/unkernel) by Pooya Parsa: the kernel, the emulator and the SDK.
- [Automotive Grade Linux](https://www.automotivelinux.org/): the image, unchanged apart from the files
  [How it works](docs/how-it-works.md) lists. The screenshots show AGL's demo UI.
- [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid) and [undroid](https://github.com/Albermonte/undroid),
  which run Android on unkernel and showed the way.

## License

MIT ([LICENSE](LICENSE)), except `image/overlay/kw-init`, which derives from unkernel's Debian
`kw-init` (GPL-2.0-or-later). `deploy/r2-put.mjs` is adapted from wasmdroid (MIT). The `unkernel` npm
package is `MIT AND GPL-2.0-only`. An AGL image holds AGL's packages, each under its own license; AGL
publishes an SPDX manifest beside each image. If you host an image, you distribute those packages.
