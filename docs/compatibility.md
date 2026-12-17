# What works

Tested on 2026-12-17: AGL 22.91.0 "walleye" master snapshot `agl-ivi-demo-qt-qemuarm64-20261217031559`,
unkernel 0.3.0-261211, Node 24.24, and headless Chrome for Testing 159 with software GL on a 4-core
arm64 server. "Not tested" means exactly that: nobody has looked yet.

| | Status | Notes |
| --- | --- | --- |
| Boot to a shell (`?init=shell`, `check --shell`) | works | 1 to 7 s |
| systemd to `graphical.target` | works | `is-system-running` = `running`, no failed units |
| agl-compositor on DRM | works | 1080x1920, pixman (software) |
| Qt homescreen and launcher | works | |
| Touch / pointer | works | tapping the HVAC tile opens the HVAC app |
| Root shell in the page's console, `vm.exec()` | works | |
| KUKSA databroker, applaunchd, PipeWire processes | start | not exercised further |
| Other apps (Dashboard, Mediaplayer, Navigation, Settings, Weston Terminal, ...) | not tested | |
| Keyboard into apps | not tested | wired to the guest's keyboard device |
| Sound | no | the page does not connect the guest's audio yet |
| Guest network | no | unkernel can route it through a relay; the page does not set one up |
| CAN, `vcan`, `kuksa-can-provider` | no | not in the stock kernel; needs a kernel variant |
| SELinux, audit, IPv6, kernel modules | no | not in the stock kernel |
| GPU-accelerated clients | not tested | the compositor runs in software |
| `systemctl poweroff` from the guest | unclear | did not finish within the test's time in one run |
| Flutter demo (`agl-ivi-demo-flutter`) | not tested | |
| Firefox, Safari, phones | not tested | unkernel itself supports them; 2 GiB of guest memory may be too much for a phone (`?mem=1024`) |
| x86-64 and 32-bit ARM images | no | unkernel runs aarch64 user space only |

## Speed

| | Time |
| --- | --- |
| `undash check` to `running` (Node) | about 100 s |
| Page to `graphical.target` (Chromium, 2 CPUs) | 2 min to 2 min 30 s |
| HVAC app after a tap | under 80 s (not measured more closely) |

The server these were measured on was busy with other work; a desktop should do better. Ideas that
would cut the cold boot, none done yet: restoring a snapshot of a booted system (wasmdroid does
this), masking demo services a given showcase does not need, a display smaller than 1080x1920.

## Report what you find

If you try another image, machine or browser, an issue with the output of
`undash check IMAGE --log boot.log` is the most useful thing you can send.
