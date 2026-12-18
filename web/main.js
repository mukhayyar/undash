// Boots the AGL demo image on unkernel in this page: the kernel in a Web Worker, a virtio-gpu whose
// 3D runs on the page's WebGL2, and the scanout drawn into the canvas. Keys and the pointer go to
// the guest's evdev devices while the canvas has the focus.
import {
	BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, checkSupport, createKernel, domCodeToLinux, wispBackend,
} from "/sdk/web.mjs";
import config from "/config.js";
import { devices, panel } from "/panel.js";
import { drive } from "/drive.js";

const q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const statusEl = $("status"), consoleEl = $("console"), canvas = $("screen"), wrap = $("screen-wrap");
const ctx = canvas.getContext("2d");
const WIDTH = 1080, HEIGHT = 1920;   // the AGL demo homescreen is a portrait 1080p layout

// What tests and the curious read: window.undash.vm once booted, .log for the console text.
const AGL = window.undash = { vm: null, log: "", frames: 0, state: "starting", error: null };

function status(text, state) {
	statusEl.textContent = text;
	if (state) statusEl.dataset.state = state; else delete statusEl.dataset.state;
	AGL.state = state ?? "starting";
}

// The console as plain text: escape sequences dropped, carriage returns and backspaces applied
// roughly (enough for a boot log and a shell; it is not a terminal emulator).
const decoder = new TextDecoder();
let pendingText = "";
function consoleWrite(bytes) {
	let s = decoder.decode(bytes, { stream: true });
	s = s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>78]/g, "");
	s = s.replace(/\r\n/g, "\n").replace(/[^\n]*\r(?!\n)/g, "").replace(/.\x08/g, "").replace(/[\x00-\x08\x0b-\x1f]/g, "");
	AGL.log = (AGL.log + s).slice(-400_000);
	pendingText += s;
	bootProgress(s);
}

// Flatpak at work, said in plain words. An install is quiet for minutes (an app is small, the runtime
// it needs is hundreds of MB), and AGL's store shows little: the console and the status line say that
// something is being downloaded, how much is written, and when it is done.
async function watchInstalls(vm) {
	const probe = `[ -d /var/lib/flatpak ] && command -v flatpak >/dev/null || { echo none; exit 0; }
u=$(systemctl is-active flatpak-repos-setup.service 2>/dev/null)
w=$(ps -eo comm,args | awk '$1 == "flatpak" && ($3 == "install" || $3 == "update") { $1 = ""; print; exit }' | cut -c2-120)
p=$([ -n "$w" ] && echo 1 || echo 0)
k=$(df -k /var/lib/flatpak | awk 'NR==2 {print $3}')
n=$(ls /var/lib/flatpak/app /var/lib/flatpak/runtime 2>/dev/null | grep -c -v -e '^$' -e ':$')
echo "$u|$p|$k|$n|$w"`;
	const say = (text) => consoleWrite(new TextEncoder().encode(`\n[undash] ${text}\n`));
	const list = async () => (await vm.exec("sh", ["-c", "ls /var/lib/flatpak/app /var/lib/flatpak/runtime 2>/dev/null | grep -v -e '^$' -e ':$' | sort"], { user: "root", timeout: 20000 })).stdout.split("\n").filter(Boolean);
	let busy = false, used = null, startUsed = 0, quiet = 0, saidAt = 0, before = [];
	for (;;) {
		await new Promise((r) => setTimeout(r, busy ? 5000 : 8000));
		let out;
		try { out = (await vm.exec("sh", ["-c", probe], { user: "root", timeout: 20000 })).stdout.trim(); } catch { continue; }
		if (out === "none") return;
		const [unit, proc, kb, , what] = out.split("|");
		const now = Number(kb) || 0, grew = used !== null && now - used > 512;
		const firstBoot = unit === "activating", active = firstBoot || proc === "1" || grew;
		used = now;
		if (active && !busy) {
			busy = true; startUsed = now - (grew ? 512 : 0); quiet = 0; saidAt = 0;
			try { before = await list(); } catch { before = []; }
			say(firstBoot ? "Flatpak: this image is downloading its shared runtimes from Flathub (first start; several minutes). AGL is usable meanwhile."
				: `Flatpak: an install is running${what ? ` (${what})` : ""}. An app is small, but the runtime it needs can be 250 MB or more: the first install takes minutes.`);
		}
		if (!busy) continue;
		quiet = active ? 0 : quiet + 1;
		const mb = Math.max(0, Math.round((now - startUsed) / 1024));
		if (quiet < 3) {
			status(`AGL is running. Flatpak is ${firstBoot ? "installing the image's runtimes" : "downloading and installing"}: ${mb} MB written…`, "ok");
			if (performance.now() - saidAt > 30000) { saidAt = performance.now(); if (mb > 0) say(`Flatpak: still working, ${mb} MB written so far.`); }
			continue;
		}
		busy = false;
		let added = [];
		try { const after = await list(); added = after.filter((a) => !before.includes(a)); } catch {}
		say(`Flatpak: finished (${mb} MB written).${added.length ? ` New: ${added.join(", ")}.` : " Nothing new was installed: if you expected an app, the install failed or was cancelled."}`);
		status("AGL is running.", "ok");
	}
}

// The boot overlay: systemd's latest status line, until the graphical session is up. (The image's
// own boot splash is off: it is a fixed-size picture that does not fit this display.)
const bootEl = $("boot");
let bootDone = false;
function bootProgress(text) {
	if (bootDone) return;
	const steps = text.match(/(?:\[\s*OK\s*\] |Starting )[^\n]{3,70}/g);
	if (steps) $("boot-step").textContent = steps.at(-1).replace(/^\[\s*OK\s*\] /, "").replace(/\.+$/, "");
	if (/Welcome to|systemd\[1\]|Starting /.test(text)) $("boot-title").textContent = "Starting Automotive Grade Linux…";
	if (/Reached target Graphical Interface|Started homescreen|Started .*[Hh]ome ?screen/.test(AGL.log)) bootFinished("AGL is running.");
}
function bootFinished(message) {
	if (bootDone) return;
	bootDone = true;
	bootEl.hidden = true;
	status(message, "ok");
}
bootEl.addEventListener("click", () => bootFinished("AGL is running."));   // an image that never says so
function flushConsole() {
	if (!pendingText) return;
	const atEnd = consoleEl.scrollTop + consoleEl.clientHeight >= consoleEl.scrollHeight - 30;
	consoleEl.append(pendingText);
	pendingText = "";
	const extra = consoleEl.textContent.length - 200_000;
	if (extra > 0) consoleEl.textContent = consoleEl.textContent.slice(extra + 20_000);
	if (atEnd) consoleEl.scrollTop = consoleEl.scrollHeight;
}

// Several images (config.images, name -> URL): a switch in the header; ?demo=NAME picks one.
const images = config.images ?? {};
// Without ?demo, the site's default image; except that the Flutter demo cannot draw without the GPU
// mode, so a browser without WebGL 2 (or ?gpu=0, ?gl=0) gets the Qt one when the site has it.
const canGpu = q.get("gl") !== "0" && q.get("gpu") !== "0" && (() => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } })();
let fallback = Object.keys(images).find((n) => images[n] === config.image) ?? Object.keys(images)[0];
const FLUTTER = ["flutter", "app-market"];   // images whose interface is Flutter
if (FLUTTER.includes(fallback) && !canGpu && "qt" in images) fallback = "qt";
const demo = q.get("demo") in images ? q.get("demo") : fallback;
if (Object.keys(images).length > 1) {
	const nav = $("demos");
	for (const name of Object.keys(images)) {
		const a = document.createElement("a");
		const u = new URL(location.href); u.searchParams.set("demo", name);
		a.href = u.href; a.textContent = { qt: "Qt", flutter: "Flutter", "app-market": "App Market" }[name] ?? name;
		if (name === demo) a.setAttribute("aria-current", "true");
		nav.append(a);
	}
	nav.hidden = false;
}

async function boot() {
	const support = await checkSupport();
	if (!support.ok) {
		status(`This browser cannot run it: ${support.problems.join("; ")}`, "error");
		return;
	}
	const isolated = globalThis.crossOriginIsolated === true;
	const wantGl = q.get("gl") !== "0";
	const cpus = isolated ? Math.max(1, Math.min(Number(q.get("cpus")) || config.cpus || Math.min(4, (navigator.hardwareConcurrency || 2) >> 1), 16)) : 1;
	// GPU drawing (the default where the browser has WebGL 2): AGL's compositor and its OpenGL apps
	// render through the guest's virtio-gpu on this machine's GPU. ?gpu=0: everything in software.
	const hasWebGl2 = (() => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } })();
	const gpu = wantGl && hasWebGl2 && q.get("gpu") !== "0";
	const gpuMode = gpu ? ` agl.gpu=1${q.get("qt") === "software" ? "" : " agl.qt=gl"}` : "";
	const dev = devices((m) => console.warn(m));
	const mode = q.get("init") === "shell" ? "" : ` agl.init=systemd${gpuMode}`;
	const extra = q.get("append") ? ` ${q.get("append")}` : "";
	// Internet for the guest, when this site runs a relay (config.net) and ?net=0 does not say no.
	const useWorker = q.get("worker") !== "0";
	const relayUrl = config.net && q.get("net") !== "0" ? Object.assign(new URL(config.net, location.href), { protocol: location.protocol === "https:" ? "wss:" : "ws:" }).href : null;
	const net = !relayUrl ? undefined : useWorker ? { kind: "net", backend: { kind: "wisp", servers: [relayUrl] } } : wispBackend(relayUrl);
	AGL.net = relayUrl;
	// A disk for AGL's changes (unkernel's "data disk"): without one they live in the guest's memory,
	// about 1 GB, too little for a Flatpak runtime. The browser keeps the disk in this site's private
	// storage (OPFS), outside the guest's memory; it holds only what AGL writes. It is erased at every
	// start, so a restart still begins from the image, unless ?keep=1 asks to keep the changes.
	// On by default (8 GiB) for the image with an app store, which needs the room; ?disk=N gives any
	// image an N GiB disk, ?disk=0 none.
	const wantDisk = q.has("disk") ? Number(q.get("disk")) || 0 : config.disk ?? (demo === "app-market" ? 8 : 0);
	const diskGiB = !wantDisk || !useWorker || typeof navigator.storage?.getDirectory !== "function" ? 0 : Math.max(1, Math.min(wantDisk, 64));
	const keep = diskGiB > 0 && q.get("keep") === "1";
	const diskName = `undash-${(demo || "image").replace(/[^a-z0-9]/g, "")}`;
	if (diskGiB && !keep) { try { await (await navigator.storage.getDirectory()).removeEntry("kwdisk", { recursive: true }); } catch {} }
	AGL.disk = { gib: diskGiB, keep };
	status("Downloading the kernel and starting Linux…");
	const boot = (disks) => createKernel({
		...(disks ? { disks } : {}),
		distro: q.get("distro") || images[demo] || config.image,
		// The site's own kernel (WiFi and CAN: kernel/), unless ?kernel=stock asks for unkernel's.
		...(config.kernel && q.get("kernel") !== "stock" ? { kernel: new URL(config.kernel, location.href).href, kernelFetch: { cache: "default" } } : {}),
		cmdline: `console=hvc0 rdinit=/init kw.user=root${mode}${extra}`,
		memoryMiB: Number(q.get("mem")) || config.memory || 2048,
		memoryFallbackMiB: [1536, 1024],
		// Compressed swap in memory: under pressure the guest slows down instead of killing apps.
		zram: q.get("zram") !== "0",
		worker: useWorker,
		net,
		...dev.opts,
		cpus,
		display: { width: WIDTH, height: HEIGHT, dpi: 96 },
		gl: wantGl,
		gpu: wantGl,
		shm: true,
		log: (m) => { console.log(m); consoleWrite(new TextEncoder().encode(`${m}\n`)); },
	});
	let vm;
	try { vm = await boot(diskGiB ? [{ kind: "data", template: "bundled", backend: "opfs", name: diskName, size: diskGiB * 2 ** 30 }] : null); }
	catch (e) {
		if (!diskGiB) throw e;
		console.warn(`undash: no disk for AGL's changes (${e?.message ?? e}); they stay in memory`);
		AGL.disk = { gib: 0, keep: false };
		vm = await boot(null);
	}
	AGL.vm = vm;
	vm.onOutput(consoleWrite);
	if (!mode) { $("boot-title").textContent = "Shell mode: the AGL interface is not started."; $("boot-note").textContent = "Use the console. Click here to see the display anyway."; bootEl.querySelector(".spinner").hidden = true; }
	const up = mode ? null : "The AGL shell is running (no interface in shell mode).";
	if (up) { bootDone = true; status(up, "ok"); } else status(`Linux is booting AGL (${vm.stats().cpus ?? 1} CPU${(vm.stats().cpus ?? 1) > 1 ? "s" : ""})…`);
	vm.exited.then(({ kind, code, reason }) => status(`The machine stopped: ${kind}${reason ? `, ${reason}` : ""} (code ${code}). Reload to boot again.`, kind === "halt" && code === 0 ? undefined : "error"));

	// Draw: the virtio-gpu scanout when a GL client owns it, else the plain framebuffer.
	let image = null;
	function draw() {
		flushConsole();
		let drew = false;
		try {
			const r = vm.gl?.gpu?.drawFrame(ctx);
			if (r === null || r === undefined) {
				const f = vm.frame();
				if (f) {
					if (canvas.width !== f.width || canvas.height !== f.height) { canvas.width = f.width; canvas.height = f.height; image = null; }
					image ??= new ImageData(f.width, f.height);
					image.data.set(f.data);
					ctx.putImageData(image, 0, 0);
					drew = true;
				}
			} else drew = r === true || wrap.hasAttribute("data-live");
		} catch (e) { console.warn("draw", e); }
		if (drew) {
			AGL.frames++;
			wrap.setAttribute("data-live", "");
		}
		requestAnimationFrame(draw);
	}
	requestAnimationFrame(draw);
	wireInput(vm);
	fixups(vm);
	try { panel(vm, { config, images, demo, disk: AGL.disk, audio: dev.audio, gpu, relayUrl, cpus: vm.stats().cpus ?? cpus, log: (m) => console.log(m) }); }
	catch (e) { console.warn("panel", e); }
	{ try { globalThis.undash.drive = drive(vm, { demo, log: (m) => console.log(m) }); } catch (e) { console.warn("drive", e); } }
}

// Settings a newer image carries in its files (image/overlay/), applied at boot to an image built
// before them, so that the page and the image need not be released together.
async function fixups(vm) {
	if (q.get("init") === "shell") return;
	// WiFi (the kernel variant only): keep AGL's connman off the radio that becomes the access point,
	// before connman starts; the access point itself starts once AGL is up.
	const wifi = await fetch("/guest/wifi-ap.sh").then((r) => r.ok ? r.text() : "").catch(() => "");
	const term = "/run/systemd/system/agl-app@org.freedesktop.weston.wayland-terminal.service.d";
	const script = `[ -e /etc/systemd/system/agl-app@org.freedesktop.weston.wayland-terminal.service.d/zz-unkernel.conf ] && exit 0
mkdir -p ${term} && printf '[Service]\\nPrivateNetwork=false\\n' > ${term}/zz-unkernel.conf && systemctl daemon-reload`;
	// Key repeat only after a long hold (see image/overlay/weston.ini); before the compositor starts.
	const keys = `grep -q '^\\[keyboard\\]' /etc/xdg/weston/weston.ini || printf '\\n[keyboard]\\nrepeat-delay=1500\\nrepeat-rate=8\\n' >> /etc/xdg/weston/weston.ini`;
	for (let i = 0; i < 60; i++) {   // the terminal server starts during the boot
		try {
			if (wifi) await vm.exec("sh", ["-c", "mkdir -p /run/undash && cat > /run/undash/wifi-ap.sh && chmod +x /run/undash/wifi-ap.sh && /run/undash/wifi-ap.sh prepare"], { user: "root", timeout: 15000, input: wifi });
			// agl-osk-injectd (an on-screen keyboard helper in some images) needs /dev/uinput, which this kernel
			// lacks: it would restart every two seconds for ever. Stop it for this boot.
			const osk = "[ -e /dev/uinput ] || { systemctl cat agl-osk-injectd.service >/dev/null 2>&1 && systemctl mask --runtime --now agl-osk-injectd.service >/dev/null 2>&1; }";
			// Memory: this kernel cannot move pages to make a large block, and its graphics driver needs
			// blocks of 512 KB (a draw's command buffer). After a big download most memory is file cache in
			// small pieces, the allocation fails ("page allocation failure: order:7") and the app's window
			// stays black. Keep more memory free, and when large blocks run out, give the file cache back.
			const mem = `sysctl -qw vm.min_free_kbytes=131072 2>/dev/null
systemctl is-active -q undash-mem.service 2>/dev/null || systemd-run --quiet --unit undash-mem --description "undash: keep large memory blocks free" sh -c 'while sleep 10; do set -- $(grep Normal /proc/buddyinfo); shift 4; [ $(( \${8:-0} + \${9:-0} + \${10:-0} + \${11:-0} )) -lt 12 ] && { sync; echo 1 > /proc/sys/vm/drop_caches; }; done' 2>/dev/null`;
			// Flatpak apps drawn with GTK and OpenGL (every Flutter app: Curo, jrpn15) ask for desktop OpenGL,
			// which the graphics path here does not offer (it is OpenGL ES on WebGL): "Unable to create a GL
			// context", and the window stays black. Asking GTK for OpenGL ES makes them draw.
			// A fault in agl-compositor 0.0.24 (see guest/compositor-fix.sh): "Home" with no application
			// surface active ends the compositor and with it the session. The fix is applied to the file;
			// a compositor that had already started is started again once, this early in the boot.
			if (q.get("compositorfix") !== "0") try {
				const fix = await (await fetch(new URL("guest/compositor-fix.sh", location.href))).text();
				const r = await vm.exec("sh", ["-c", `out=$(sh -s); echo "$out"; case "$out" in *"applied ("*) case $(systemctl is-active agl-compositor.service) in active|activating) echo "compositor started again"; systemctl restart agl-compositor.service;; esac;; esac`], { user: "root", timeout: 60000, input: fix });
				const said = (r.stdout + r.stderr).trim();
				if (/applied \(/.test(said)) console.log(`[undash] ${said.replace(/\n/g, "; ")}`);
			} catch (e) { console.warn("[undash] compositor fix:", e.message); }
			// Installs wait for the car: the image's first-boot runtime download unpacks gigabytes and kept
			// both CPUs busy for minutes (load 8), so that the dashboard got each value seconds late. It
			// and any other Flatpak install now run at the lowest priority; they take what is left over.
			const flat = `command -v flatpak >/dev/null && flatpak override --system --env=GDK_GL=gles 2>/dev/null
for u in flatpak-repos-setup flatpak-system-helper; do systemctl cat $u.service >/dev/null 2>&1 || continue; mkdir -p /run/systemd/system/$u.service.d; printf '[Service]\\nNice=19\\nCPUSchedulingPolicy=idle\\nIOSchedulingClass=idle\\n' > /run/systemd/system/$u.service.d/undash-low.conf; done
systemctl daemon-reload 2>/dev/null
for p in $(pgrep -f 'setup-flatpak-repos|flatpak-system-helper|^flatpak |ostree'); do renice -n 19 -p $p >/dev/null 2>&1; chrt -i -p 0 $p 2>/dev/null; done; true`;
			await vm.exec("sh", ["-c", `${keys}\n${osk}\n${mem}\n${flat}\n${script}`], { user: "root", timeout: 30000 });
			watchInstalls(vm);
			return;
		}
		catch { await new Promise((r) => setTimeout(r, 3000)); }
	}
}

function wireInput(vm) {
	// The canvas is letterboxed in its box (object-fit: contain): map through the drawn area,
	// to the normalised position the absolute pointer takes.
	const point = (e) => {
		const r = canvas.getBoundingClientRect();
		const scale = Math.min(r.width / canvas.width, r.height / canvas.height);
		const x = (e.clientX - r.left - (r.width - canvas.width * scale) / 2) / scale;
		const y = (e.clientY - r.top - (r.height - canvas.height * scale) / 2) / scale;
		// moveTo() takes 0..1 from the picture's left and top edges, not pixels.
		return [Math.max(0, Math.min(1, x / canvas.width)), Math.max(0, Math.min(1, y / canvas.height))];
	};
	// Position and buttons both go to the absolute (tablet) device, so a click lands where the pointer is.
	const buttons = [BTN_LEFT, BTN_MIDDLE, BTN_RIGHT];
	// At most one position per animation frame: a mouse reports up to 1000 moves a second, and every
	// one the guest receives is emulated work that delays the click that follows.
	let pendingMove = null;
	const flushMove = () => { if (pendingMove) { vm.evdev.moveTo(...pendingMove); pendingMove = null; } };
	canvas.addEventListener("pointermove", (e) => {
		if (!pendingMove) requestAnimationFrame(flushMove);
		pendingMove = point(e);
	});
	canvas.addEventListener("pointerdown", (e) => {
		canvas.focus();
		canvas.setPointerCapture(e.pointerId);
		pendingMove = null;
		vm.evdev.moveTo(...point(e));
		if (buttons[e.button] !== undefined) vm.evdev.tabletButton(buttons[e.button], true);
		e.preventDefault();
	});
	canvas.addEventListener("pointerup", (e) => { flushMove(); if (buttons[e.button] !== undefined) vm.evdev.tabletButton(buttons[e.button], false); });
	canvas.addEventListener("contextmenu", (e) => e.preventDefault());
	canvas.addEventListener("wheel", (e) => { vm.evdev.tabletWheel(e.deltaY > 0 ? -1 : 1); e.preventDefault(); }, { passive: false });
	const key = (down) => (e) => {
		const code = domCodeToLinux(e.code);
		if (code === undefined) return;
		vm.evdev.key(code, down);
		e.preventDefault();
	};
	canvas.addEventListener("keydown", key(true));
	canvas.addEventListener("keyup", key(false));

	$("console-form").addEventListener("submit", (e) => {
		e.preventDefault();
		const input = $("console-input");
		vm.write(`${input.value}\n`);
		input.value = "";
	});
	$("console-input").addEventListener("keydown", (e) => {
		if (e.ctrlKey && e.key.length === 1 && /[a-z]/i.test(e.key)) {   // Ctrl-C, Ctrl-D, ...
			vm.write(String.fromCharCode(e.key.toUpperCase().charCodeAt(0) - 64));
			e.preventDefault();
		}
	});
}

// The tools beside the screen: one of Drive, Devices, Console at a time.
const tabs = [...document.querySelectorAll('.tabs [role="tab"]')];
function showTab(tab) {
	for (const t of tabs) {
		const on = t === tab;
		t.setAttribute("aria-selected", String(on));
		t.tabIndex = on ? 0 : -1;
		$(t.getAttribute("aria-controls")).hidden = !on;
	}
	if (tab.id === "btn-console") consoleEl.scrollTop = consoleEl.scrollHeight;
}
for (const t of tabs) {
	t.addEventListener("click", () => showTab(t));
	t.addEventListener("keydown", (e) => {
		if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
		const shown = tabs.filter((x) => !x.hidden);
		const next = shown[(shown.indexOf(t) + (e.key === "ArrowRight" ? 1 : shown.length - 1)) % shown.length];
		showTab(next); next.focus();
	});
}
$("btn-full").addEventListener("click", () => wrap.requestFullscreen?.());
setInterval(flushConsole, 250);   // while the tab's frames are paused

boot().catch((e) => {
	console.error(e);
	AGL.error = String(e?.stack ?? e);
	status(`Boot failed: ${e?.message ?? e}`, "error");
});
