// Boots the AGL demo image on unkernel in this page: the kernel in a Web Worker, a virtio-gpu whose
// 3D runs on the page's WebGL2, and the scanout drawn into the canvas. Keys and the pointer go to
// the guest's evdev devices while the canvas has the focus.
import {
	BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, checkSupport, createKernel, domCodeToLinux,
} from "/sdk/web.mjs";
import config from "/config.js";

const q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const statusEl = $("status"), consoleEl = $("console"), canvas = $("screen"), wrap = $("screen-wrap");
const ctx = canvas.getContext("2d");
const WIDTH = 1080, HEIGHT = 1920;   // the AGL demo homescreen is a portrait 1080p layout

// What tests and the curious read: window.AGL.vm once booted, .log for the console text.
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
}
function flushConsole() {
	if (!pendingText) return;
	const atEnd = consoleEl.scrollTop + consoleEl.clientHeight >= consoleEl.scrollHeight - 30;
	consoleEl.append(pendingText);
	pendingText = "";
	const extra = consoleEl.textContent.length - 200_000;
	if (extra > 0) consoleEl.textContent = consoleEl.textContent.slice(extra + 20_000);
	if (atEnd) consoleEl.scrollTop = consoleEl.scrollHeight;
}

async function boot() {
	const support = await checkSupport();
	if (!support.ok) {
		status(`This browser cannot run it: ${support.problems.join("; ")}`, "error");
		return;
	}
	const isolated = globalThis.crossOriginIsolated === true;
	const wantGl = q.get("gl") !== "0";
	const cpus = isolated ? Math.max(1, Math.min(Number(q.get("cpus")) || Math.min(4, (navigator.hardwareConcurrency || 2) >> 1), 16)) : 1;
	const mode = q.get("init") === "shell" ? "" : " agl.init=systemd";
	const extra = q.get("append") ? ` ${q.get("append")}` : "";
	status("Downloading the kernel and starting Linux…");
	const vm = await createKernel({
		distro: q.get("distro") || config.image,
		cmdline: `console=hvc0 rdinit=/init kw.user=root${mode}${extra}`,
		memoryMiB: Number(q.get("mem")) || 2048,
		memoryFallbackMiB: [1536, 1024],
		worker: q.get("worker") !== "0",
		cpus,
		display: { width: WIDTH, height: HEIGHT, dpi: 96 },
		gl: wantGl,
		gpu: wantGl,
		shm: true,
		log: (m) => { console.log(m); consoleWrite(new TextEncoder().encode(`${m}\n`)); },
	});
	AGL.vm = vm;
	vm.onOutput(consoleWrite);
	status(`Linux is booting AGL (${vm.stats().cpus ?? 1} CPU${(vm.stats().cpus ?? 1) > 1 ? "s" : ""})…`);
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
			if (!wrap.hasAttribute("data-live")) { wrap.setAttribute("data-live", ""); status("AGL is running.", "ok"); }
		}
		requestAnimationFrame(draw);
	}
	requestAnimationFrame(draw);
	wireInput(vm);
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
	canvas.addEventListener("pointermove", (e) => vm.evdev.moveTo(...point(e)));
	canvas.addEventListener("pointerdown", (e) => {
		canvas.focus();
		canvas.setPointerCapture(e.pointerId);
		vm.evdev.moveTo(...point(e));
		if (buttons[e.button] !== undefined) vm.evdev.tabletButton(buttons[e.button], true);
		e.preventDefault();
	});
	canvas.addEventListener("pointerup", (e) => { if (buttons[e.button] !== undefined) vm.evdev.tabletButton(buttons[e.button], false); });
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

$("btn-console").addEventListener("click", (e) => {
	const main = document.querySelector("main");
	const off = main.dataset.console !== "off";
	main.dataset.console = off ? "off" : "on";
	e.currentTarget.setAttribute("aria-pressed", String(!off));
});
$("btn-full").addEventListener("click", () => wrap.requestFullscreen?.());
setInterval(flushConsole, 250);   // while the tab's frames are paused

boot().catch((e) => {
	console.error(e);
	AGL.error = String(e?.stack ?? e);
	status(`Boot failed: ${e?.message ?? e}`, "error");
});
