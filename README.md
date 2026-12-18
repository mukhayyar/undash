# undash

**Run an Automotive Grade Linux image in a browser tab.** Live: **https://agl.mukhayyar.my.id**

<p align="center">
  <img src="docs/flutter.png" width="30%" alt="AGL's Flutter demo: gauges for RPM, speed and fuel, tyre pressures, a navigation bar">
  <img src="docs/homescreen.png" width="30%" alt="AGL's Qt demo homescreen: launcher, media player, HVAC, navigation, phone, radio and settings tiles">
</p>
<p align="center"><em>AGL's two demo interfaces, both running in a browser tab: Flutter (left) and Qt (right).</em></p>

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

## The two demos

AGL publishes two demo systems with the same services underneath and a different interface on top.
Both run here, and the page has a switch between them.

| | Flutter demo | Qt demo |
| --- | --- | --- |
| AGL image | `agl-ivi-demo-flutter` | `agl-ivi-demo-qt` |
| Interface | one Flutter app (`flutter-ics-homescreen`): dashboard, HVAC, media, settings | a Qt homescreen and launcher, each app its own program |
| Try it | <https://agl.mukhayyar.my.id/?demo=flutter> (the site's default) | <https://agl.mukhayyar.my.id/?demo=qt> |
| Drawing | needs the GPU mode (WebGL 2) | GPU mode, or software |
| Ready-to-boot image | [agl-flutter erofs, 1.2 GB](https://agl-img.mukhayyar.my.id/distros/agl-flutter-0a5e8ba1eda77d86.erofs) | [agl-qt erofs, 1.1 GB](https://agl-img.mukhayyar.my.id/distros/agl-qt-71f701e6c979b11f.erofs) |
| Get it | `image/fetch-demo.sh flutter work/agl-flutter.erofs` | `image/fetch-demo.sh qt work/agl-qt.erofs` |
| Built from | [AGL's snapshot](https://download.automotivelinux.org/AGL/snapshots/master/latest/qemuarm64/deploy/images/qemuarm64/) `agl-ivi-demo-flutter-qemuarm64-20261217035034.ext4.xz` | the same place, `agl-ivi-demo-qt-qemuarm64-20261217031559.ext4.xz` |

The ready-to-boot images are AGL's own files after `undash prepare` and `image/build-erofs.sh`,
nothing else. A browser without WebGL 2 gets the Qt demo, because the Flutter one cannot draw there;
for the same reason `undash check` (Node, no GPU) only reports that the Flutter image boots.

<p align="center">
  <img src="docs/apps.png" width="80%" alt="Seven screens of the Qt demo: launcher, HVAC, dashboard, media player, navigation, settings, radio">
</p>
<p align="center">
  <img src="docs/page-hvac.png" width="62%" alt="The undash page: AGL's HVAC app on the left, the Linux boot console on the right">
</p>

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
| [Explore AGL](docs/explore.md) | a guided tour for learners: services, how apps start, vehicle signals, all from the console |
| [Run your own AGL image](docs/your-image.md) | which images work, building one, `prepare` / `check` / `serve`, troubleshooting |
| [Put it on a website](docs/hosting.md) | what the host must provide, Cloudflare R2, Docker, embedding |
| [How it works](docs/how-it-works.md) | what undash changes in an image and why, the page, the boot |
| [What works](docs/compatibility.md) | tested images and features, known gaps |

## Quick start

Needs Node 24.20+, `git` and `curl`. No root. ([The tutorial](docs/localhost.md) goes step by step;
to start from AGL's own files or your build instead, see [Run your own AGL image](docs/your-image.md).)

```sh
git clone https://github.com/mukhayyar/undash && cd undash && npm install

image/fetch-demo.sh qt work/agl.erofs      # a ready-to-boot image, 1.1 GB (or: flutter)

node bin/undash.mjs check work/agl.erofs --screenshot home.png
#   undash: Automotive Grade Linux 22.91.0 (walleye) answers after 16 s
#   undash: system is running after 69 s; agl-compositor=active homescreen=active launcher=active
#   undash: screenshot home.png (1080x1920)

node bin/undash.mjs serve work/agl.erofs --net    # open http://127.0.0.1:8080/
```

`check` exits 0 when systemd reports the system `running`, so it works as a smoke test in CI.

## What to expect

Measured on 2026-12-18 with AGL 22.91.0 (walleye) on unkernel 0.3.0-261211, on a 4-core arm64
server without a GPU ([What works](docs/compatibility.md) has the full table):

- Both of AGL's demo images run: `agl-ivi-demo-qt` and `agl-ivi-demo-flutter`. systemd reaches
  `graphical.target` with no failed units; apps open and respond to the pointer and keyboard.
- AGL draws on the visitor's GPU through WebGL 2 where the browser has it, in software elsewhere.
  The Flutter demo needs the GPU mode.
- With the site's relay on, AGL has internet access: `ping 1.1.1.1` and `curl` work in its terminal.
- A **Controls** dialog on the page shows and switches internet, sound, Bluetooth, USB and graphics.
- A cold boot takes one and a half to two minutes. User space is emulated, so it is slow next to
  QEMU with KVM; it is for looking at a build and learning AGL, not for benchmarks.
- No WiFi and no CAN bus yet: both need a kernel variant.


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
