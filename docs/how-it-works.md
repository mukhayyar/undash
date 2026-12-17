# How it works

```
browser tab
└─ page (web/main.js)              canvas, pointer and keyboard, console
   └─ unkernel SDK (/sdk/)         Linux 7.3 as WebAssembly + kwemu, an aarch64 emulator with a JIT
      ├─ kernel + base initramfs   comes with the SDK
      └─ block device  ⇐ HTTP Range requests ⇐  agl.erofs on object storage
           └─ AGL root file system: systemd → seatd → agl-compositor → homescreen, launcher, apps
```

unkernel provides the kernel and runs unmodified arm64 programs on it. AGL provides everything
else. undash is the small layer in between: a few files added to the image so that AGL's own boot
works on that kernel, a page, and tools.

## What `prepare` changes in an image

unkernel boots a "distro image": a file system labelled `kwroot` that says what it is and starts
unkernel's helpers. `image/convert.sh` makes an AGL root file system into one with `debugfs`, so it
needs no root and no mount. Every change is a file added; no AGL file is edited or removed.

| Added | Why |
| --- | --- |
| label `kwroot`, `/usr/lib/kw-distro`, `/usr/lib/kw-image` | how unkernel's initramfs finds and names the image |
| `/usr/local/sbin/kw-init` | PID 1. Runs unkernel's early setup, then `exec`s AGL's systemd (with `agl.init=systemd` on the kernel command line), or stays as a small supervisor with a shell (`?init=shell`) |
| `kw-console.service`, `kw-tty.service` | the shell on the page's console, and the service behind the SDK's `vm.exec()` |
| `/usr/local/sbin/poweroff`, `reboot` | work in shell mode, where there is no systemd to ask |
| `/etc/fstab` (replaced) | the stock one mounts `/var/volatile` with an SELinux context; this kernel has no SELinux, and the failed mount would stop `local-fs.target` |
| `agl-compositor.service.d/10-unkernel.conf` | the stock unit waits for `/dev/tty0`, switches to VT 7 and takes `tty7`. This kernel has no virtual terminals; the drop-in clears those lines |
| `seatd.service.d/10-unkernel.conf` | `SEATD_VTBOUND=0`: without it seatd refuses to hand the DRM device to a client that is not on the active VT |
| `/etc/xdg/weston/weston.ini` (replaced) | one output, `Virtual-1`, not rotated; the page's display is 1080x1920 portrait already |
| masked units | `serial-getty@hvc0`, `serial-getty@ttyAMA0`, `getty@tty1` (devices that never appear); `auditd`, `audit-rules` (no audit in the kernel); `kuksa-can-provider` (no CAN bus: it restarts forever and each try costs seconds of emulated CPU); `systemd-coredump.socket` |

The root file system is mounted read-only under an overlay kept in memory: a guest can write
anywhere, and every boot starts from the same image.

## Why no custom kernel

[wasmdroid](https://github.com/Aditya1404Sal/wasmdroid) and
[undroid](https://github.com/Albermonte/undroid) build their own kernel variant, because Android
needs binder and more. AGL's demo does not need one: stock unkernel carries systemd 259 to
`graphical.target`. A variant becomes necessary for things the stock kernel lacks: CAN (`vcan`),
SELinux, audit, IPv6. undroid's approach (a Kconfig fragment and patches against a tagged unkernel
release, built in a pinned Docker image) is the one to follow when that day comes.

## The page

`web/main.js` creates the machine with the SDK's `createKernel()`: 2 GiB of guest memory (falling
back to 1.5 and 1 GiB where the browser refuses), up to four CPUs when the page is cross-origin
isolated, a 1080x1920 display, the image URL from `/config.js`. Frames come from the guest's
virtio-gpu scanout and are drawn on a canvas. Pointer events go to the guest's absolute pointer
(tablet) device as 0..1 coordinates, through the letterbox the canvas is shown in; keys go to the
keyboard device. `window.undash` holds the machine (`vm`), the console text (`log`) and the state,
for tests and for the curious.

## The boot, in order

1. The SDK starts the kernel (about 7 s to user space in Chromium).
2. unkernel's initramfs mounts the image and `exec`s `kw-init`.
3. `kw-init` runs unkernel's setup and `exec`s systemd.
4. systemd starts AGL's units. Most of the two minutes goes here, emulating arm64.
5. `seatd` hands the DRM device to `agl-compositor` (software rendering, `--use-pixman`).
6. `homescreen` and `launcher` map their surfaces; the canvas shows them.
