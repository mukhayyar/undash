// The Drive tab: a car you drive on a street map in the page. Its speed, engine speed, gear,
// indicators, fuel and position go to AGL four times a second, through guest/drive.py, which
// puts them into the KUKSA databroker (directly, or as CAN frames). AGL's dashboard follows.
const $ = (id) => document.getElementById(id);
const DIR = "/run/undash";
const STYLE = "https://tiles.openfreemap.org/styles/liberty";   // OpenStreetMap data, no key needed
const PLACES = {
	"Jakarta": [-6.17539, 106.82715, 90], "Tokyo": [35.68124, 139.76712, 0], "Berlin": [52.51628, 13.37770, 90],
	"San Francisco": [37.79480, -122.39480, 225], "London": [51.50070, -0.12460, 0], "Yokohama": [35.45430, 139.63130, 45],
};
const GEARS = [3.6, 2.1, 1.4, 1.0, 0.78, 0.62], K_RPM = 38, IDLE = 750, REDLINE = 6200;

const PATHS = {
	vss: [
		["this page", "the car model: where it is, how fast, which gear; sent four times a second"],
		["drive.py, inside AGL", "takes the values and writes them to the broker over gRPC, with a token that may write"],
		["KUKSA databroker", "holds every vehicle signal by its VSS name: Vehicle.Speed, Vehicle.Powertrain.CombustionEngine.Speed, …"],
		["the dashboard", "subscribes to the names it shows and redraws when a value arrives"],
	],
	can: [
		["this page", "the car model: where it is, how fast, which gear; sent four times a second"],
		["drive.py, inside AGL", "encodes speed, engine speed, gear and indicators as CAN frames with /usr/share/dbc/agl-vcar.dbc"],
		["can0", "a virtual CAN bus; candump can0 in the console shows the frames"],
		["kuksa-can-provider", "decodes each frame with the same DBC file and maps signals to VSS names (dbc2vss in /usr/share/vss/vss.json)"],
		["KUKSA databroker", "holds the signals; fuel and position, which the DBC does not carry, go here directly"],
		["the dashboard", "subscribes to the names it shows and redraws when a value arrives"],
	],
};

function loadMapLibre() {
	return new Promise((resolve, reject) => {
		if (globalThis.maplibregl) return resolve(globalThis.maplibregl);
		const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/vendor/maplibre/maplibre-gl.css" });
		const js = Object.assign(document.createElement("script"), { src: "/vendor/maplibre/maplibre-gl.js" });
		js.onload = () => resolve(globalThis.maplibregl);
		js.onerror = () => reject(new Error("the map library did not load"));
		document.head.append(css, js);
	});
}

export function drive(vm, { log }) {
	const sh = async (script, opts = {}) => { const r = await vm.exec("sh", ["-c", script], { user: "root", timeout: 30000, ...opts }); return (r.stdout + r.stderr).trim(); };
	const note = (text, tone) => { $("drive-note").textContent = text; $("drive-note").dataset.tone = tone ?? ""; };
	const modes = { park: $("drive-park"), auto: $("drive-auto"), manual: $("drive-manual") };
	const car = { lat: 0, lon: 0, heading: 0, speed: 0, rpm: 0, gear: 0, fuel: 70, left: false, right: false, hazard: false };
	const input = { gas: 0, brake: 0, steer: 0 };
	let mode = "park", via = "vss", busy = false, feed = null, map = null, mapTried = false;

	// ---- the explanation of the path
	const showPath = () => $("drive-path").replaceChildren(...PATHS[via].map(([name, what]) => {
		const li = document.createElement("li"), div = document.createElement("div"), code = document.createElement("code"), small = document.createElement("small");
		code.textContent = name; small.textContent = what; div.append(code, small); li.append(div);
		return li;
	}));
	showPath();
	for (const r of document.querySelectorAll("#drive-via input")) r.onchange = () => { if (r.checked) { via = r.value; showPath(); } };
	// CAN needs a kernel that has it: say why the choice is off when it does not.
	sh("ip link add undash-probe type vcan 2>/dev/null && { ip link del undash-probe; echo yes; }").then((out) => {
		if (out.includes("yes")) return;
		$("drive-via-can").disabled = true;
		$("drive-can-why").textContent = "(this kernel has no CAN)";
	}).catch(() => {});

	// ---- places
	const place = $("drive-place");
	for (const name of Object.keys(PLACES)) place.append(new Option(name, name));
	const goTo = (name) => { [car.lat, car.lon, car.heading] = PLACES[name]; car.speed = 0; if (map) map.jumpTo(camera()); };
	place.onchange = () => goTo(place.value);
	[car.lat, car.lon, car.heading] = PLACES[place.value];

	// ---- the map (optional: without it the car still drives and AGL still follows)
	// A chase view: the camera looks along the car's heading, tilted towards the horizon, with the car
	// in the lower part of the picture so that more of the road ahead shows.
	const camera = () => ({ center: [car.lon, car.lat], bearing: car.heading, pitch: 68, zoom: 18.3 - Math.min(1.2, Math.abs(car.speed) / 120),
		padding: { top: Math.round($("drive-view").clientHeight * 0.42), bottom: 0, left: 0, right: 0 } });
	async function showMap() {
		if (mapTried || new URLSearchParams(location.search).get("map") === "0") return;
		mapTried = true;
		try {
			const maplibregl = await loadMapLibre();
			map = new maplibregl.Map({ container: "drive-map", style: STYLE, interactive: false, attributionControl: false, maxPitch: 75, ...camera() });
			map.on("error", (e) => log(`drive map: ${e?.error?.message ?? e}`));
			$("drive-attrib").innerHTML = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
		} catch (e) {
			map = null;
			note(`No map (${e?.message ?? e}); the car still drives and AGL still follows.`, "bad");
		}
	}
	$("btn-drive").addEventListener("click", () => { showMap().then(() => map?.resize()); });

	// ---- the feed into AGL
	async function startFeed() {
		note("Starting the feed inside AGL (Python takes a few seconds here)…");
		const src = await (await fetch("/guest/drive.py")).text();
		const pre = await sh(`mkdir -p ${DIR} && cat > ${DIR}/drive.py && systemctl is-active kuksa-databroker`, { input: src });
		if (!/^active/m.test(pre)) throw new Error("AGL's signal broker (kuksa-databroker) is not running yet; try again in a moment");
		const proc = await vm.spawn("python3", ["-u", `${DIR}/drive.py`, "--via", via], { pty: false, user: "root" });
		const f = { proc, writer: proc.stdin.getWriter(), ready: false, via, dead: false, pending: false };
		proc.stderr.cancel?.().catch(() => {});
		(async () => {   // its status lines
			const reader = proc.stdout.getReader(), dec = new TextDecoder();
			let text = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				text += dec.decode(value, { stream: true });
				let i;
				while ((i = text.indexOf("\n")) >= 0) {
					const line = text.slice(0, i); text = text.slice(i + 1);
					log(line);
					if (line.startsWith("drive: ready")) { f.ready = true; f.via = /via=(\w+)/.exec(line)?.[1] ?? via; }
					if (line.startsWith("drive: no-can")) note("CAN did not start in AGL, so the values go straight to the broker.", "bad");
					if (line.startsWith("drive: error")) note(`AGL refused a value: ${line.slice(13)}`, "bad");
				}
			}
			f.dead = true;
			if (feed === f) { feed = null; if (mode !== "park") { note("The feed inside AGL stopped. Choose a mode to start it again.", "bad"); setPressed("park"); } }
		})().catch(() => { f.dead = true; });
		const t0 = Date.now();
		while (!f.ready && !f.dead && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 300));
		if (!f.ready) { try { proc.kill(); } catch {} throw new Error("the feed did not start within a minute"); }
		feed = f;
	}
	async function stopFeed() {
		const f = feed;
		feed = null;
		if (!f) return;
		try { await f.writer.close(); } catch {}
		setTimeout(() => { try { if (!f.dead) f.proc.kill(); } catch {} }, 4000);
	}
	setInterval(() => {   // four lines a second; never queue behind a slow guest
		const f = feed;
		if (!f || f.dead || f.pending || mode === "park") return;
		f.pending = true;
		const line = { speed: Math.round(car.speed), rpm: Math.round(car.rpm), gear: car.gear, left: car.left, right: car.right, hazard: car.hazard,
			fuel: Math.round(car.fuel), lat: car.lat, lon: car.lon, heading: Math.round(car.heading) };
		f.writer.write(`${JSON.stringify(line)}\n`).catch(() => { f.dead = true; }).finally(() => { f.pending = false; });
	}, 250);

	// ---- modes
	const setPressed = (name) => {
		mode = name;
		for (const [n, b] of Object.entries(modes)) b.setAttribute("aria-pressed", String(n === name));
		$("drive-manual-controls").hidden = name !== "manual";
		$("drive-pad").hidden = name !== "manual";
		place.disabled = name !== "park";
		for (const r of document.querySelectorAll("#drive-via input")) r.disabled = name !== "park" || (r.value === "can" && !!$("drive-can-why").textContent);
	};
	async function setMode(next) {
		if (busy || next === mode) return;
		busy = true;
		for (const b of Object.values(modes)) b.disabled = true;
		try {
			if (next === "park") {
				setPressed("park");
				Object.assign(car, { speed: 0, rpm: 0, gear: 0, left: false, right: false, hazard: false });
				Object.assign(input, { gas: 0, brake: 0, steer: 0 });
				await stopFeed();
				note("Parked. Nothing is sent to AGL.");
			} else {
				let told = true, why = "";
				if (!feed) { try { await startFeed(); } catch (e) { told = false; why = String(e?.message ?? e); } }
				Object.assign(car, { left: false, right: false, hazard: false });
				setPressed(next);
				autoT = 0;
				const how = next === "auto" ? "The car drives itself: it speeds up, cruises, turns and stops, over and over." : "You drive. Click the map, then use the arrow keys or W A S D.";
				if (told) note(how, "ok"); else note(`${how} AGL is not being told (${why}).`, "bad");
				if (next === "manual") $("drive-map").focus();
			}
			showIndicators();
		} catch (e) {
			note(`Could not start: ${e?.message ?? e}`, "bad");
		} finally {
			busy = false;
			for (const b of Object.values(modes)) b.disabled = false;
		}
	}
	modes.park.onclick = () => setMode("park");
	modes.auto.onclick = () => setMode("auto");
	modes.manual.onclick = () => setMode("manual");

	// ---- controls
	const showIndicators = () => {
		for (const k of ["left", "right", "hazard"]) $(`drive-${k}`).setAttribute("aria-pressed", String(car[k]));
	};
	const indicate = (key) => {
		car[key] = !car[key];
		if (car[key]) for (const other of ["left", "right", "hazard"]) if (other !== key) car[other] = false;
		showIndicators();
	};
	for (const k of ["left", "right", "hazard"]) $(`drive-${k}`).onclick = () => indicate(k);
	const keys = new Set();
	const KEYMAP = { ArrowUp: "gas", w: "gas", ArrowDown: "brake", s: "brake", " ": "brake", ArrowLeft: "left", a: "left", ArrowRight: "right", d: "right" };
	const readKeys = () => {
		input.gas = keys.has("gas") ? 1 : 0; input.brake = keys.has("brake") ? 1 : 0;
		input.steer = (keys.has("right") ? 1 : 0) - (keys.has("left") ? 1 : 0);
	};
	const view = $("drive-view");
	view.addEventListener("keydown", (e) => {
		if (mode !== "manual" || e.ctrlKey || e.metaKey || e.altKey) return;
		const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
		if (k === "q") indicate("left"); else if (k === "e") indicate("right"); else if (k === "h") indicate("hazard");
		else if (KEYMAP[k]) { keys.add(KEYMAP[k]); readKeys(); } else return;
		e.preventDefault();
	});
	view.addEventListener("keyup", (e) => { const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; if (KEYMAP[k]) { keys.delete(KEYMAP[k]); readKeys(); } });
	view.addEventListener("focusout", () => { keys.clear(); readKeys(); });
	for (const [id, what] of [["pad-gas", "gas"], ["pad-brake", "brake"], ["pad-left", "left"], ["pad-right", "right"]]) {
		const b = $(id);
		const hold = (on) => (e) => { if (on) { keys.add(what); b.dataset.held = ""; b.setPointerCapture?.(e.pointerId); } else { keys.delete(what); delete b.dataset.held; } readKeys(); e.preventDefault(); };
		b.addEventListener("pointerdown", hold(true));
		for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(ev, hold(false));
	}
	$("drive-map").addEventListener("pointerdown", () => $("drive-map").focus());

	// ---- the car model, every animation frame
	let autoT = 0, last = performance.now(), blinkT = 0, slow = 0, mapAt = 0;
	function autopilot(dt) {   // a loop of about a minute: targets for speed and steering
		autoT = (autoT + dt) % 64;
		const t = autoT;
		const target = t < 4 ? 0 : t < 16 ? 50 : t < 22 ? 30 : t < 40 ? 100 : t < 52 ? 60 : 0;
		const gap = target - car.speed;
		input.gas = gap > -1 ? Math.max(0, Math.min(1, gap / 25 + (target > 0 ? 0.12 : 0))) : 0;
		input.brake = gap < -3 || (target === 0 && car.speed > 0) ? Math.max(0.15, Math.min(1, -gap / 30)) : 0;
		const turning = (t > 16 && t < 21) ? 1 : (t > 44 && t < 49) ? -1 : 0;
		input.steer = turning * 0.55;
		car.right = turning > 0; car.left = turning < 0; car.hazard = t > 60;
	}
	function step(now) {
		const dt = Math.min(0.3, (now - last) / 1000);
		last = now;
		if (mode !== "park") {
			if (mode === "auto") autopilot(dt);
			const reversing = car.speed < 0 || (car.speed === 0 && input.brake && !input.gas && mode === "manual" && car.reverseArmed);
			if (car.speed === 0 && !input.brake) car.reverseArmed = true;   // brake released at a standstill: the next brake press reverses
			if (input.gas) car.reverseArmed = false;
			if (reversing) {
				car.speed = input.brake ? Math.max(-20, car.speed - 9 * dt) : Math.min(0, car.speed + (input.gas ? 30 : 6) * dt);
			} else {
				let a = input.gas * 12 * (1 - car.speed / 215) - input.brake * 34 - 0.6 - 0.00018 * car.speed ** 2;
				car.speed = Math.max(0, Math.min(210, car.speed + a * dt));
			}
			const v = Math.abs(car.speed);
			if (car.speed < 0) car.gear = -1;
			else if (v < 0.5) car.gear = 0;
			else {
				if (car.gear < 1) car.gear = 1;
				const r = v * GEARS[car.gear - 1] * K_RPM;
				if (r > 3400 + 2000 * input.gas && car.gear < GEARS.length) car.gear++;
				else if (r < 1500 && car.gear > 1) car.gear--;
			}
			const ratio = car.gear > 0 ? GEARS[car.gear - 1] : GEARS[0];
			const target = Math.max(IDLE + (v < 3 ? 2400 * input.gas : 0), v * ratio * K_RPM);
			car.rpm += (Math.min(REDLINE, target) - car.rpm) * Math.min(1, dt * 6);
			// steering: tighter when slow, and none when standing
			const yaw = input.steer * Math.min(1, v / 8) * (62 / (1 + v / 45));   // degrees per second
			car.heading = (car.heading + yaw * dt * (car.speed < 0 ? -1 : 1) + 360) % 360;
			const metres = car.speed / 3.6 * dt, h = car.heading * Math.PI / 180;
			car.lat += metres * Math.cos(h) / 111320;
			car.lon += metres * Math.sin(h) / (111320 * Math.cos(car.lat * Math.PI / 180));
			car.fuel = Math.max(0, car.fuel - (0.002 + 0.02 * input.gas) * dt);
			// the map follows every frame on a fast machine; where frames are slow, a few times a second
			slow += ((dt > 0.05 ? 1 : 0) - slow) * 0.05;
			if (map && !$("drive").hidden && (slow < 0.5 || now - mapAt > 250)) { mapAt = now; map.jumpTo(camera()); }
		}
		blinkT += dt;
		const blink = blinkT % 0.7 < 0.35;
		$("car-l").dataset.on = (car.left || car.hazard) && blink ? "1" : "0";
		$("car-r").dataset.on = (car.right || car.hazard) && blink ? "1" : "0";
		if (!$("drive").hidden) {
			$("g-speed").textContent = Math.round(Math.abs(car.speed));
			$("g-rpm").textContent = mode === "park" ? 0 : Math.round(car.rpm / 20) * 20;
			$("g-gear").textContent = mode === "park" ? "P" : car.gear < 0 ? "R" : car.gear === 0 ? "N" : car.gear;
			$("g-fuel").textContent = Math.round(car.fuel);
		}
		requestAnimationFrame(step);
	}
	requestAnimationFrame(step);
	setPressed("park");
	$("btn-drive").hidden = false;
}
