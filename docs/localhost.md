# Run it on your own machine

From nothing to AGL in a browser tab on `localhost`. About five minutes, most of it one download.

## What you need

| | |
| --- | --- |
| A computer | Linux, 8 GB of memory or more. macOS and Windows with WSL 2 should work the same way and have not been tried |
| [Node.js](https://nodejs.org/) 24.20 or newer | `node --version` to check |
| `git` and `curl` | |
| A browser | Chrome or Edge 137+ (tested with Chromium); Firefox 153+ and Safari 27+ should work |
| 2 GB of free disk | for the image |

Nothing needs root, Docker, QEMU or a board.

## 1. Get undash

```sh
git clone https://github.com/mukhayyar/undash
cd undash
npm install
```

`npm install` brings one package: [unkernel](https://github.com/pithings/unkernel), the Linux kernel
compiled to WebAssembly (18 MB).

## 2. Get an AGL image

The quick way: download the image the live demo uses. It is already prepared (1.1 GB).

```sh
image/fetch-demo.sh qt work/agl-qt.erofs          # or: flutter work/agl-flutter.erofs
```

Other ways, when you want to start from AGL's own files or from your build, are in
[Run your own AGL image](your-image.md). They add one step (`undash prepare`) and need `xz` and
e2fsprogs.

## 3. Start it

```sh
node bin/undash.mjs serve work/agl-qt.erofs --net
# undash: internet relay on /wisp/ for http://127.0.0.1:8080, http://localhost:8080; ports 53, 80, 443, 123, 8080, 8443
# undash: http://127.0.0.1:8080/  (image: .../work/agl-qt.erofs)
```

`--net` gives AGL internet access through your machine (public addresses, web and DNS ports). Leave
it out and AGL runs without a network.

Open **http://127.0.0.1:8080/** in the browser.

## 4. What you should see

1. A dark panel on the left that says "Starting Automotive Grade Linux…" with the service systemd is
   starting right now, and the Linux console scrolling on the right.
2. After one to two minutes, the AGL homescreen: a bar on top (Launcher, Mediaplayer, HVAC,
   Navigation, the clock) and a grid of app icons.
3. Click an icon. The first start of an app takes a few seconds; after that, switching is quick.

Things to try:

- **Controls** (top right): test the internet connection, switch sound, pass a Bluetooth or USB
  device to AGL, see whether your GPU is in use, switch between the Qt and Flutter demos.
- **HVAC**: drag the fan slider, tap the temperatures.
- **Dashboard**, **Settings**, **Radio**, **Mediaplayer**, **Navigation**.
- The **console** under the log is a root shell on the same system. Type `uname -a`,
  `systemctl status homescreen`, `free -m` or `ping -c 3 1.1.1.1` and press Enter.
  [Explore AGL](explore.md) is a guided tour from there.
- **Fullscreen** (top right) shows only the AGL display.

To stop: close the tab (that is the whole machine), and Ctrl-C in the terminal for the server.
Nothing is saved between runs: every boot starts from the same image.

## 5. Check it without a browser (optional)

```sh
node bin/undash.mjs check work/agl-qt.erofs --screenshot home.png
# undash: Automotive Grade Linux 22.91.0 (walleye) answers after 16 s
# undash: system is running after 69 s; agl-compositor=active homescreen=active launcher=active
# undash: screenshot .../home.png (1080x1920)
```

This boots the same image in Node and writes a screenshot of the display. It is the test to run
after changing anything.

## Useful to know

- **Use `127.0.0.1` or `localhost`, not your LAN address.** Browsers allow the page several CPUs
  only on localhost or over HTTPS. Over `http://192.168.x.y` it still boots, on one CPU, slowly.
  To show it to other people, see [Put it on a website](hosting.md).
- **Another port:** `node bin/undash.mjs serve work/agl-qt.erofs --port 9000`.
- **CPU, memory and storage** for AGL are options of the command:

  ```sh
  node serve.mjs --image image/agl.erofs --cpus 2 --memory 3072 --disk 8
  ```

  `--cpus` is the number of CPUs (1 to 16; the default is half of the visitor's cores, at most 4),
  `--memory` the guest's memory in MiB (512 to 4096, default 2048: a 32-bit guest cannot use more
  than 4 GiB) and `--disk` a disk in GiB that the browser keeps in the site's storage (default
  none; without it, what AGL writes lives in its memory, about 1 GB). With Docker, set `AGL_CPUS`,
  `AGL_MEMORY` and `AGL_DISK`. It all runs in the visitor's browser, so these are what their
  machine is asked for, not your server. A visitor can still override them in the address.
- **Page options** go in the URL: `?init=shell` (a shell in seconds, no UI), `?mem=3072` (guest
  memory in MiB), `?cpus=2`, `?gpu=0` (software drawing), `?net=0`, `?sound=0`, `?demo=flutter`.
- **Change the page:** edit `web/main.js`, `web/index.html` or `web/style.css` and reload. No build step.
- **Change what goes into an image:** the files are in `image/overlay/`, added by
  `image/convert.sh` ([How it works](how-it-works.md)). Run `undash prepare` again, then `check`.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `SyntaxError` or `ERR_MODULE_NOT_FOUND` when starting | Node is older than 24.20, or `npm install` was not run |
| "This browser cannot run it" | Update the browser; it needs a WebAssembly feature called JSPI |
| The page stays on "Downloading the kernel…" | Open the browser's developer console (F12) and look for a red line; a blocked request to `/sdk/` or `/distros/` is the usual cause |
| The log scrolls, but the left panel never shows AGL | Wait for "Reached target Graphical Interface" in the log. If it never comes, run `undash check IMAGE --log boot.log` and read the end of `boot.log` |
| The tab crashes or says "out of memory" | Close other heavy tabs, or try `?mem=1536` |
| It is slow | It emulates an ARM computer inside a browser tab; expect a patient tablet, not a desktop. Open **Controls** and check that Graphics says GPU: software drawing is much slower. `?cpus=4` if your machine has 8 or more cores |
| Icons are missing in the Qt demo | Graphics is in software mode (`?gpu=0`, or the browser has no WebGL 2): Qt's shader effects are not drawn there |
| `fetch-demo.sh` fails | The demo site may have moved its image; take AGL's own file instead ([Run your own AGL image](your-image.md)) |
