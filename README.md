# undash

**Automotive Grade Linux, booted in a browser tab.**

undash runs the stock [Automotive Grade Linux](https://www.automotivelinux.org/) (AGL) IVI demo image —
systemd, the AGL compositor, the Qt homescreen and launcher, PipeWire, the KUKSA databroker — on
[unkernel](https://github.com/pithings/unkernel), a real Linux kernel compiled to WebAssembly.
Nothing is streamed from a server: the car's dashboard runs on your device.

undash is an independent project. It is not affiliated with, endorsed or sponsored by the Linux
Foundation or the Automotive Grade Linux project. "Automotive Grade Linux" and "AGL" are their marks.

## What works

Measured on 2026-12-17 with AGL 22.91.0 (walleye, `agl-ivi-demo-qt`, qemuarm64 snapshot 20261217031559)
on unkernel 0.3.0-261211 (Linux 7.3.8), in Chromium 159 and in Node 24:

- systemd 259 runs as PID 1 and reaches `graphical.target`; `systemctl is-system-running` says `running`,
  with no failed units.
- `agl-compositor` drives the display through DRM/KMS (virtio-gpu, 1080x1920, software compositing), and
  the homescreen and launcher draw on it.
- A root shell on the console, and the SDK's `exec()`/`spawn()` through `kwbox tty serve`.
- A cold boot takes about 2 to 2.5 minutes in the browser (2 CPUs) and about 1.5 minutes in Node.

Not there yet: see [Limits](#limits).

## How it works

unkernel's kernel is native WebAssembly; user programs are unmodified aarch64 binaries on its CPU
emulator. AGL publishes a prebuilt aarch64 root file system for QEMU, so undash does not rebuild AGL
(a Yocto build needs 100 GB and hours). It adapts that image and boots it on the stock unkernel
kernel:

| AGL expects | unkernel has | What `image/convert.sh` does |
| --- | --- | --- |
| `/sbin/init` is systemd, started by the boot loader | a base initramfs that mounts the image under an overlay and execs `/usr/local/sbin/kw-init` | adds a `kw-init` that runs unkernel's early setup, then execs systemd (`agl.init=systemd`), or stays a plain supervisor with a shell |
| serial gettys on `ttyAMA0` and `hvc0` | no udev-tagged console device units | masks them; `kw-console.service` gives the console its shell, `kw-tty.service` the SDK's terminal server |
| SELinux: `rootcontext=` on `/var/volatile` | no SELinux | an `fstab` without it (the stock one fails `local-fs.target`) |
| a virtual terminal (`/dev/tty0`, `chvt 7`, `TTYPath=/dev/tty7`) for the compositor | no VT layer | a drop-in removing those; `SEATD_VTBOUND=0` so seatd activates a client without a VT |
| a landscape panel rotated 90 degrees | any display size | a `weston.ini` for a native 1080x1920 output |
| the audit subsystem, a CAN bus | neither | masks `auditd`, `audit-rules` and `kuksa-can-provider` (they only crash-loop) |

The page (`web/`) boots the kernel in a Web Worker with the virtio-gpu device, draws the scanout into
a canvas, and sends pointer and key events to the guest's evdev devices. The image is an erofs file
read lazily with HTTP Range requests, so a visit downloads only what the boot reads.

## Build the image

Needs Linux, Node 24.20+, e2fsprogs, and for the erofs step sudo and Docker.

```sh
npm install
image/fetch.sh work                        # AGL's agl-ivi-demo-qt-qemuarm64.ext4.xz (679 MB; their server is slow)
xz -dc work/agl-qt.ext4.xz > work/agl.ext4 # 5.3 GB
image/convert.sh work/agl.ext4 image/overlay agl-qt-<date>-kw1
image/build-erofs.sh work/agl.ext4 image/agl.erofs
```

Try it without a browser:

```sh
npx unkernel --distro work/agl.ext4 --user root --display=1080x1920 --gpu --append "agl.init=systemd"
```

## Run the page

```sh
node serve.mjs --image image/agl.erofs     # http://127.0.0.1:8080/
```

The server sets the cross-origin isolation headers the page needs for several CPUs. URL options:
`?init=shell` (no systemd, just a shell), `?mem=3072`, `?cpus=2`, `?gl=0`, `?distro=URL`.

To host it, put the image on object storage that answers Range requests and sends CORS headers for
your site (`deploy/r2-put.mjs` uploads to Cloudflare R2), and start the server with
`AGL_IMAGE_URL=https://.../agl.erofs` (`docker-compose.yml` has Traefik labels).

## Limits

- The cold boot is slow (minutes): everything in user space is emulated. A pre-booted snapshot, as
  wasmdroid does for Android, is the planned fix.
- Rendering is in software (AGL's own qemuarm64 setting, `--use-pixman`); apps do not use the page's GPU yet.
- No network in the guest yet (the page passes no Wisp proxy), no sound, no CAN bus, no SELinux, no IPv6.
- Changes are kept in memory and lost on reload.
- Needs a browser with JSPI: Chrome or Edge 137+, Firefox 153+, Safari 27+.

## Credits

- [unkernel](https://github.com/pithings/unkernel) by Pooya Parsa: the kernel, the emulator and the SDK.
- [Automotive Grade Linux](https://www.automotivelinux.org/): the image, unmodified apart from the files above.
- [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid) and [undroid](https://github.com/Albermonte/undroid),
  which run Android on unkernel and showed the way: a custom PID 1, virtio-gpu, images on R2, snapshots.

## License

MIT ([LICENSE](LICENSE)) for this repository, except `image/overlay/kw-init`, which derives from
unkernel's Debian `kw-init` and is GPL-2.0-or-later. `deploy/r2-put.mjs` is adapted from wasmdroid (MIT).
The `unkernel` npm package is `MIT AND GPL-2.0-only`. The AGL image holds AGL's packages, each under
its own license; AGL publishes their sources and an SPDX manifest beside the image.
