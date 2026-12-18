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
works on that kernel, a page with its controls, an internet relay, and tools.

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
| `/usr/local/sbin/undash-compositor` | starts `agl-compositor` with the renderer the page asked for: OpenGL on the virtio-gpu with `agl.gpu=1`, else pixman (software). The stock unit hard-codes `--use-pixman` |
| `/etc/systemd/system.conf.d/10-unkernel.conf` | `QT_QUICK_BACKEND=software` for all services: without a GPU, Qt's OpenGL path is Mesa's software rasteriser, about 540 MB and 15 s of CPU per app here, against 110 MB and 4 s. `agl.qt=gl` on the command line puts OpenGL back (the page does, in GPU mode) |
| masked units | `serial-getty@hvc0`, `serial-getty@ttyAMA0`, `getty@tty1` (devices that never appear); `auditd`, `audit-rules` (no audit in the kernel); `kuksa-can-provider` (no CAN bus: it restarts forever and each try costs seconds of emulated CPU); `systemd-coredump.socket`; `psplash-start@`, `psplash-systemd` (the boot splash is a fixed-size picture for another screen, cropped on this one; the page shows boot progress instead) |

The root file system is mounted read-only under an overlay kept in memory: a guest can write
anywhere, and every boot starts from the same image.

## Why no custom kernel

[wasmdroid](https://github.com/Aditya1404Sal/wasmdroid) and
[undroid](https://github.com/Albermonte/undroid) build their own kernel variant, because Android
needs binder and more. AGL's demo does not need one: stock unkernel carries systemd 259 to
`graphical.target`. A variant is necessary for things the stock kernel lacks, and undash builds one
for two of them, WiFi and CAN: [`kernel/`](../kernel) holds a Kconfig fragment (`agl.config`) and a
script that applies it to a tagged unkernel release and builds it in a pinned Docker image, which is
undroid's approach. The page loads that kernel when the site names one (`serve --kernel`,
`AGL_KERNEL_URL`); the initrd and everything else stay unkernel's. SELinux, audit and IPv6 are
still absent.

## Graphics: two modes

| | Software (`?gpu=0`, and always in Node) | GPU (the page's default) |
| --- | --- | --- |
| Compositor | pixman, on the emulated CPU | its OpenGL renderer, on the guest's virtio-gpu |
| Qt apps | Qt Quick's software backend | Qt Quick on OpenGL, through Mesa's `virtio_gpu` driver |
| Flutter apps | Mesa's software rasteriser: a frame takes minutes | OpenGL on the virtio-gpu: usable |
| Where it is drawn | in the guest | unkernel's virglrenderer (wasm) on the page's WebGL 2, so on the visitor's GPU |
| What is lost | Qt shader effects: some icons are not drawn | nothing known; WebGL refuses a few calls GLES allows ("the host dropped a call" in the log) |
| Guest memory in use, homescreen and launcher plus three apps | about 540 MB | about 700 MB |

Nothing in the image is specific to one mode: the page puts `agl.gpu=1 agl.qt=gl` on the kernel
command line when the browser has WebGL 2, `undash-compositor` and `kw-init` read it at boot.
Measured with Chromium's software WebGL (this project's test machine has no GPU); a real GPU should
only be faster, and has not been measured.

## Internet for the guest

Browsers cannot open TCP or UDP sockets, so the guest's network leaves through a relay: a
[Wisp](https://github.com/MercuryWorkshop/wisp-protocol) server (`net/relay.mjs`, on
`@mercuryworkshop/wisp-js`) that the page's server runs when started with `--net`. The guest runs
Linux's own TCP/IP stack with DHCP and DNS; its connections become streams on one WebSocket. TLS
from the guest stays end to end: the relay sees host names and ports, not HTTPS content.

`ping` works too, which unkernel's own backends do not offer. Its network stack has a hook for
ICMP echo to addresses beyond the gateway; undash patches the SDK's Wisp backend as it is served
(`lib/sdk-patch.mjs`, about 200 characters) so that hook asks the server's `/net/ping`, which sends
one real echo request and reports whether it was answered. The round-trip time `ping` prints
includes the trip through the browser and the relay.

A relay is a proxy on the server's address, so it is off by default and limited when on: pages of
the site's own origin only, public addresses only (no private, loopback, link-local, carrier-NAT or
multicast destinations, by name or by address), ports 53, 80, 443, 123, 8080 and 8443, three
connections per visitor, and 2 GiB per connection. [Put it on a website](hosting.md) lists the
settings.

## The page

`web/main.js` creates the machine with the SDK's `createKernel()`: 2 GiB of guest memory (falling
back to 1.5 and 1 GiB where the browser refuses) plus compressed swap, up to four CPUs when the page
is cross-origin isolated, a 1080x1920 display, the image URL from `/config.js`. Frames come from the
guest's virtio-gpu scanout and are drawn on a canvas. Pointer events go to the guest's absolute
pointer (tablet) device as 0..1 coordinates, through the letterbox the canvas is shown in, at most
one position per animation frame; keys go to the keyboard device. `window.undash` holds the machine
(`vm`), the console text (`log`) and the state, for tests and for the curious.

`web/panel.js` is the **Controls** dialog: what the machine is connected to, and a switch for each.

| Row | What the guest gets | From |
| --- | --- | --- |
| Internet | `eth0` with DHCP, DNS, TCP, UDP, ping | the relay above |
| Sound | an ALSA card (`kwsnd`) that PipeWire finds | Web Audio |
| Bluetooth | `hci0` for BlueZ, seeing the low-energy devices the visitor picks | Web Bluetooth (Chromium browsers) |
| USB device | a real device on the guest's USB hub | WebUSB (Chromium browsers) |
| WiFi | two simulated radios (`mac80211_hwsim`) in the kernel built by `kernel/`; `web/guest/wifi-ap.sh` makes the second one an access point | the Devices tab starts the access point and has connman join it |
| Graphics | GPU or software, and which GPU | see above |
| System | image, CPUs, memory in use, restart | |

## The boot, in order

1. The SDK starts the kernel (about 7 s to user space in Chromium).
2. unkernel's initramfs mounts the image and `exec`s `kw-init`.
3. `kw-init` runs unkernel's setup and `exec`s systemd.
4. systemd starts AGL's units. Most of the two minutes goes here, emulating arm64.
5. `seatd` hands the DRM device to `agl-compositor` (OpenGL on the virtio-gpu in GPU mode, else pixman).
6. `homescreen` and `launcher` map their surfaces; the canvas shows them.
