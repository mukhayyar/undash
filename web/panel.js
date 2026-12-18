// The control panel: what the machine in this tab is connected to, and switches for it.
// Every row says plainly when this browser or this site cannot do it.
import {
	VirtualLeController, WebBluetoothCentral, createAudioOut, usbDeviceLabel, webBluetoothBlocker, webUsbBackend, webUsbBlocker,
} from "/sdk/web.mjs";

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const on = (name) => q.get(name) !== "0";
const withParam = (name, value) => { const u = new URL(location.href); if (value === null) u.searchParams.delete(name); else u.searchParams.set(name, value); return u.href; };
function row(id, { state, text, tone }) {
	const el = $(`row-${id}`);
	el.dataset.tone = tone ?? "";
	el.querySelector(".state").textContent = state;
	el.querySelector(".detail").textContent = text ?? "";
}
function action(id, label, fn, { hidden = false, disabled = false } = {}) {
	const b = $(`act-${id}`);
	b.textContent = label; b.hidden = hidden; b.disabled = disabled;
	b.onclick = fn ? async () => { b.disabled = true; try { await fn(); } catch (e) { console.warn(id, e); row(id, { state: "Error", text: String(e?.message ?? e), tone: "bad" }); } finally { b.disabled = false; } } : null;
}

/** Devices to pass to createKernel(), decided before the boot. Each is optional and never fatal. */
export function devices(log) {
	const d = { opts: {}, audio: null };
	if (on("sound")) {
		try {
			d.audio = createAudioOut({ onChange: () => soundRow(d.audio) });
			d.opts.sound = d.audio;
		} catch (e) { log(`sound: ${e?.message ?? e}`); }
	}
	if (on("bt") && !webBluetoothBlocker()) d.opts.bluetooth = true;
	if (on("usb") && !webUsbBlocker()) d.opts.usb = true;
	return d;
}

function soundRow(audio) {
	if (!audio) return row("sound", { state: "Off", text: on("sound") ? "This browser gave no audio output." : "Switched off with ?sound=0." });
	const s = audio.state;
	if (audio.muted) row("sound", { state: "Muted", text: "AGL's sound is silenced on this page." });
	else if (s === "waiting") row("sound", { state: "Click to hear", text: "AGL is playing; browsers start sound only after a click.", tone: "warn" });
	else if (s === "running" || s === "playing") row("sound", { state: "On", text: audio.playing ? "Playing AGL's audio." : "Ready: nothing is playing in AGL.", tone: "ok" });
	else row("sound", { state: "Ready", text: "A sound card is connected to AGL. Play something (Mediaplayer, Radio).", tone: "ok" });
	action("sound", audio.muted ? "Unmute" : s === "waiting" ? "Enable sound" : "Mute", () => { if (s === "waiting" && !audio.muted) return audio.resume(); audio.muted = !audio.muted; soundRow(audio); });
}

export function panel(vm, ctx) {
	const { config, images, demo, audio, gpu, relayUrl, cpus, log } = ctx;
	const sh = async (script, timeout = 20000) => { const r = await vm.exec("sh", ["-c", script], { user: "root", timeout }); return (r.stdout + r.stderr).trim(); };

	// Internet
	if (relayUrl) {
		row("net", { state: "Connected", text: "Through this site's relay: web and DNS ports, public addresses only.", tone: "ok" });
		action("net", "Test (ping 1.1.1.1)", async () => {
			row("net", { state: "Testing…", text: "ping -c 3 1.1.1.1 in AGL" });
			const out = await sh("ping -c 3 -W 3 1.1.1.1 2>&1 | tail -2");
			const m = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(out), t = /= [\d.]+\/([\d.]+)\//.exec(out);
			if (m && Number(m[2]) > 0) row("net", { state: "Online", text: `${m[2]} of ${m[1]} pings to 1.1.1.1 answered${t ? `, ${Math.round(Number(t[1]))} ms on average` : ""}.`, tone: "ok" });
			else row("net", { state: "No answer", text: out.slice(-160) || "ping printed nothing.", tone: "bad" });
		});
	} else if (config.net) {
		row("net", { state: "Off", text: "Switched off with ?net=0." });
		action("net", "Turn on (restarts AGL)", () => { location.href = withParam("net", null); });
	} else {
		row("net", { state: "Not available", text: "This site runs no relay, so AGL has no network (start the server with --net)." });
		action("net", "", null, { hidden: true });
	}

	// Sound
	soundRow(audio);
	if (!audio) action("sound", "", null, { hidden: true });

	// Bluetooth: an hci0 for AGL's BlueZ, with devices the visitor picks in the browser's chooser
	const btWhy = webBluetoothBlocker();
	if (btWhy || !vm.bluetooth) {
		row("bt", { state: "Not available", text: btWhy ? `${btWhy[0].toUpperCase()}${btWhy.slice(1)}.` : "Switched off with ?bt=0." });
		action("bt", "", null, { hidden: true });
	} else {
		let central = null;
		const show = (extra) => row("bt", { state: central ? "Adapter connected" : "Ready", text: extra ?? (central ? "AGL has a Bluetooth adapter (hci0). Devices you pick here show up in its scans." : "Pick a low-energy device and AGL gets an adapter that can see it."), tone: central ? "ok" : "" });
		show();
		action("bt", "Pair a device…", async () => {
			if (!central) { central = new WebBluetoothCentral(); await central.init(); await vm.bluetooth.attach(new VirtualLeController({ central })); }
			const dev = await central.requestDevice();
			show(dev ? `Shared ${dev.name ?? "a device"} with AGL. In AGL: Settings → Bluetooth, or bluetoothctl scan on.` : undefined);
		});
	}

	// USB
	const usbWhy = webUsbBlocker();
	if (usbWhy || !vm.usb) {
		row("usb", { state: "Not available", text: usbWhy ? `${usbWhy[0].toUpperCase()}${usbWhy.slice(1)}.` : "Switched off with ?usb=0." });
		action("usb", "", null, { hidden: true });
	} else {
		row("usb", { state: "Ready", text: "Pass a real USB device (serial adapter, development board) to AGL. Keyboards, storage and webcams are kept by the browser." });
		action("usb", "Connect a device…", async () => {
			const device = await navigator.usb.requestDevice({ filters: [] });
			await vm.usb.attach(webUsbBackend(device));
			row("usb", { state: "Connected", text: `${usbDeviceLabel?.(device) ?? device.productName ?? "USB device"} is plugged into AGL (lsusb shows it).`, tone: "ok" });
		});
	}

	// WiFi
	row("wifi", { state: "Not available", text: "unkernel's stock kernel is built without wireless support, so AGL has no WiFi device. Planned: a kernel variant with a simulated radio." });

	// Graphics
	const glRow = () => {
		const st = vm.gl?.status;
		if (!gpu) row("gfx", { state: "Software", text: "AGL draws on the emulated CPU. Slower, and Qt's shader effects (some icons) are missing." });
		else if (st?.state === "ready") row("gfx", { state: "GPU", text: (st.webgl ?? st.what ?? "WebGL 2").replace(/^ANGLE \((.*)\)$/, "$1").slice(0, 110), tone: "ok" });
		else if (st?.state === "error") row("gfx", { state: "GPU failed", text: `${st.error ?? "the renderer did not start"}; reload with software drawing.`, tone: "bad" });
		else row("gfx", { state: "GPU", text: "Starts when AGL's compositor does." });
		action("gfx", gpu ? "Use software drawing (restarts AGL)" : "Use the GPU (restarts AGL)", () => { location.href = withParam("gpu", gpu ? "0" : null); });
	};
	glRow();

	// System
	const names = Object.keys(images);
	let mem = "";
	const sysRow = () => row("sys", { state: demo ? demo[0].toUpperCase() + demo.slice(1) : "Running", text: `${cpus} CPU${cpus > 1 ? "s" : ""}${mem}. Nothing is saved: a restart begins from the same image.` });
	sysRow();
	action("sys", "Restart AGL", () => location.reload());
	const other = names.find((n) => n !== demo);
	const sw = $("act-sys2");
	if (other) { sw.hidden = false; sw.textContent = `Switch to the ${other[0].toUpperCase() + other.slice(1)} demo`; sw.onclick = () => { location.href = withParam("demo", other); }; }

	// Live figures while the panel is open
	const dialog = $("panel");
	let busy = false;
	setInterval(async () => {
		if (!dialog.open || busy) return;
		busy = true;
		try {
			glRow(); if (audio) soundRow(audio);
			const m = /^(\d+) (\d+)$/.exec(await sh("free -m | awk 'NR==2{print $3, $2}'", 8000));
			if (m) { mem = `, ${m[1]} of ${m[2]} MiB of memory in use`; sysRow(); }
		} catch {} finally { busy = false; }
	}, 4000);
	$("btn-panel").hidden = false;
	log("[undash] control panel ready");
}
