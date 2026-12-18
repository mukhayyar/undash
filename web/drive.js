// The Simulator tab: a car on a street map in the page, driven by you or by itself along the
// map's roads (roads.js). Its speed, engine speed, gear, indicators, fuel, range, temperatures,
// tyre pressures and position go to AGL four times a second, through guest/drive.py, which puts
// them into the KUKSA databroker (directly, or as CAN frames). AGL's dashboard follows.
import { buildRoads, SPEEDS } from "./roads.js";
const $ = (id) => document.getElementById(id);
const DIR = "/run/undash";
const STYLE = "https://tiles.openfreemap.org/styles/liberty";   // OpenStreetMap data, no key needed
// name: [latitude, longitude, heading, a usual outside temperature in °C]; the car starts on the nearest road
const PLACES = {
	"Jakarta": [-6.18050, 106.82290, 0, 31], "Tokyo": [35.68124, 139.76712, 0, 17], "Berlin": [52.51628, 13.37770, 90, 11],
	"San Francisco": [37.79480, -122.39480, 225, 15], "London": [51.50070, -0.12460, 0, 12], "Yokohama": [35.45430, 139.63130, 45, 17],
};
const KY = 111320, RAD = Math.PI / 180;
const turnTo = (to, from) => ((to - from + 540) % 360) - 180;   // degrees, right positive
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// The cars. accel: km/h per second at full throttle from rest; k: engine rpm per km/h in top-ratio terms
// (rpm = km/h x gear ratio x k); mass in kg; cda: drag area in m2; tank in litres (kWh for the electric
// car); lpk: litres of fuel per kWh at the wheels; idle: litres an hour at idle; rated: a usual
// consumption per 100 km, used for the range until the car has driven a little; tyres: kPa cold.
const CARS = {
	sedan: { name: "Family sedan, 2.0 petrol", accel: 17, top: 205, gears: [3.6, 2.1, 1.4, 1.0, 0.78, 0.62], k: 38, idle: 750, red: 6200, mass: 1450, cda: 0.66, tank: 55, lpk: 0.30, idleLph: 0.8, rated: 7, tyres: [220, 216, 217, 222], colour: "#f2f3f5" },
	hatch: { name: "City hatchback, 1.2 petrol", accel: 12, top: 170, gears: [3.7, 2.1, 1.4, 1.03, 0.82], k: 41, idle: 800, red: 6000, mass: 1050, cda: 0.62, tank: 37, lpk: 0.29, idleLph: 0.6, rated: 5.5, tyres: [220, 220, 210, 210], colour: "#ffd166" },
	suv: { name: "SUV, 2.5 diesel", accel: 14, top: 190, gears: [4.0, 2.3, 1.5, 1.05, 0.8, 0.65], k: 30, idle: 700, red: 4500, mass: 2050, cda: 0.95, tank: 75, lpk: 0.25, idleLph: 0.9, rated: 8.5, tyres: [240, 240, 250, 250], colour: "#9db4c0" },
	sport: { name: "Sports coupé, 3.0 turbo petrol", accel: 30, top: 270, gears: [3.2, 2.0, 1.45, 1.1, 0.9, 0.72], k: 36, idle: 900, red: 7400, mass: 1550, cda: 0.60, tank: 60, lpk: 0.33, idleLph: 1.2, rated: 11, tyres: [230, 230, 250, 250], colour: "#ef476f" },
	ev: { name: "Electric hatchback, 58 kWh", ev: true, accel: 24, top: 160, gears: [1], k: 85, idle: 0, red: 14000, mass: 1650, cda: 0.60, tank: 58, rated: 16, tyres: [250, 250, 250, 250], colour: "#7ae582" },
};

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

export function drive(vm, { log, demo }) {
	const sh = async (script, opts = {}) => { const r = await vm.exec("sh", ["-c", script], { user: "root", timeout: 30000, ...opts }); return (r.stdout + r.stderr).trim(); };
	const note = (text, tone) => { $("drive-note").textContent = text; $("drive-note").dataset.tone = tone ?? ""; };
	const put = (id, text) => { const el = $(id); text = String(text); if (el.textContent !== text) el.textContent = text; };   // no DOM write when nothing changed
	const tip = (text) => put("drive-tip", text);
	const modes = { park: $("drive-park"), auto: $("drive-auto"), manual: $("drive-manual") };
	// x east and y north of the place's origin, in metres; heading in degrees clockwise from north
	const car = { x: 0, y: 0, lat: 0, lon: 0, heading: 0, speed: 0, rpm: 0, gear: 0, fuel: 70, left: false, right: false, hazard: false,
		rev: false, outside: 24, inside: 24, warm: 0, flat: 0, locks: [false, true], fuelling: false,
		units: 0, range: 0, use: null, tripKm: 0, tripUse: 0, coolant: 24, oil: 24, battemp: 24 };   // units: litres (or kWh) in the tank
	let spec = CARS.sedan, fuelRate = 20;   // fuelRate: how many times faster than real the tank empties
	let climate = null;   // what AGL's HVAC page has set, once the feed has read it
	const input = { gas: 0, brake: 0, steer: 0 };     // what the driver (or the autopilot) asks for
	const pedal = { gas: 0, brake: 0, steer: 0 };     // what the car does: pedals and wheel move, they do not jump
	const origin = { lat: 0, lon: 0, kx: KY };
	const toXY = ([lon, lat]) => [(lon - origin.lon) * origin.kx, (lat - origin.lat) * KY];
	const toLL = (x, y) => [origin.lon + x / origin.kx, origin.lat + y / KY];
	let mode = "park", via = "vss", feed = null, map = null, mapTried = false, mapReady = false;
	let roads = null, roadsAt = null, roadSrc = "openmaptiles", wantSnap = true, camB = 0;
	let ML = null, overview = false, destPin = null, carPin = null;

	// ---- the explanation of the path
	const showPath = () => $("drive-path").replaceChildren(...PATHS[via].map(([name, what]) => {
		const li = document.createElement("li"), div = document.createElement("div"), code = document.createElement("code"), small = document.createElement("small");
		code.textContent = name; small.textContent = what; div.append(code, small); li.append(div);
		return li;
	}));
	showPath();
	for (const r of document.querySelectorAll("#drive-via input")) r.onchange = () => { if (r.checked) { via = r.value; showPath(); stopFeed(); } };   // the next drive starts the feed on the new path
	// CAN needs a kernel that has it: say why the choice is off when it does not.
	sh("ip link add undash-probe type vcan 2>/dev/null && { ip link del undash-probe; echo yes; }").then((out) => {
		if (out.includes("yes")) return;
		$("drive-via-can").disabled = true;
		$("drive-can-why").textContent = "(this kernel has no CAN)";
	}).catch(() => {});

	// ---- places
	const place = $("drive-place");
	for (const name of Object.keys(PLACES)) place.append(new Option(name, name));
	const goTo = (name) => {
		const [lat, lon, heading, outside] = PLACES[name];
		Object.assign(origin, { lat, lon, kx: KY * Math.cos(lat * RAD) });
		Object.assign(car, { x: 0, y: 0, lat, lon, heading, speed: 0, outside, inside: outside, warm: 0, coolant: outside, oil: outside, battemp: outside });
		camB = heading; roads = null; route.pts = []; wantSnap = true; atlas.clear();
		route.goal = route.arrived = false; destPin?.remove(); $("drive-clear").hidden = true;
		$("car-outside").value = outside; $("car-outside-out").textContent = `${outside} °C`;
		if (map) map.jumpTo(camera());
		syncNav();
	};
	// AGL's Navigation app starts at the position in /etc/naviconfig.ini (it has no input for a live
	// position: it is itself the source of the position signals). Keep that file at the car, so that
	// opening Navigation shows the place the simulator is in.
	const navAt = { x: 1e9, y: 1e9 };
	function syncNav() {
		Object.assign(navAt, { x: car.x, y: car.y });
		const [lon, lat] = toLL(car.x, car.y);
		sh(`f=/etc/naviconfig.ini; [ -f $f ] && sed -i -E 's/("latitude":)[^,]*/\\1${lat.toFixed(5)}/; s/("longitude":)[^,]*/\\1${lon.toFixed(5)}/' $f`).catch(() => {});
	}

	// ---- the car's own switches
	$("car-refuel").onclick = () => { car.fuelling = !car.fuelling && car.fuel < 99.5; };
	const pickCar = (key) => {
		const level = car.units && spec.tank ? car.units / spec.tank : 0.7;
		spec = CARS[key] ?? CARS.sedan;
		Object.assign(car, { units: spec.tank * level, fuel: level * 100, gear: 0, rpm: 0, tripKm: 0, tripUse: 0, use: null });
		document.querySelector("#drive-car rect").setAttribute("fill", spec.colour);
		put("g-fuel-label", spec.ev ? "Battery" : "Fuel"); put("car-fuelrate-label", spec.ev ? "Energy is used" : "Fuel is used");
	};
	for (const [key, c] of Object.entries(CARS)) $("car-type").append(new Option(c.name, key));
	$("car-type").onchange = (e) => pickCar(e.target.value);
	$("car-fuelrate").onchange = (e) => { fuelRate = Number(e.target.value) || 1; };
	// The Flutter demo of AGL 20 (the image with the app store) shows a battery, not a fuel gauge: start in the electric car there.
	pickCar(demo === "app-market" ? "ev" : "sedan");
	$("car-type").value = demo === "app-market" ? "ev" : "sedan";
	$("car-puncture").onclick = (e) => { const on = e.currentTarget.getAttribute("aria-pressed") !== "true"; e.currentTarget.setAttribute("aria-pressed", String(on)); car.puncture = on; };
	for (const [i, id] of [[0, "car-lock-l"], [1, "car-lock-r"]]) $(id).onclick = (e) => { car.locks[i] = !car.locks[i]; e.currentTarget.setAttribute("aria-pressed", String(car.locks[i])); };
	$("car-outside").oninput = (e) => { car.outside = Number(e.target.value); $("car-outside-out").textContent = `${car.outside} °C`; };
	const showClimate = () => {
		const c = climate, parts = [];
		if (c.driver != null) parts.push(`driver ${c.driver} °C`);
		if (c.passenger != null) parts.push(`passenger ${c.passenger} °C`);
		if (c.fan != null) parts.push(`fan ${c.fan} %`);
		if (c.ac != null) parts.push(`A/C ${c.ac ? "on" : "off"}`);
		if (c.recirculation) parts.push("recirculating");
		if (c.front_defrost) parts.push("front defrost");
		if (c.rear_defrost) parts.push("rear defrost");
		put("car-climate", `Set on AGL's HVAC page: ${parts.join(", ") || "nothing yet"}. The cabin is at ${Math.round(car.inside)} °C and follows it; the fan decides how fast.`);
	};
	place.onchange = () => goTo(place.value);

	// ---- the route: the road ahead of the car, as points with the distance along it
	const route = { pts: [], s: 0, i: 0, wait: 0 };   // pts: { x, y, d, speed, stop }
	const at = (s) => {   // the point at distance s along the route
		const p = route.pts;
		let i = clamp(route.i, 0, p.length - 2);
		while (i < p.length - 2 && p[i + 1].d < s) i++;
		while (i > 0 && p[i].d > s) i--;
		const a = p[i], b = p[i + 1], t = clamp((s - a.d) / (b.d - a.d || 1), 0, 1);
		return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, i];
	};
	const bearing = (x0, y0, x1, y1) => (Math.atan2(x1 - x0, y1 - y0) / RAD + 360) % 360;
	/** Puts the car on the nearest road, facing along it, and starts a route there. */
	function seed() {
		const r = roads?.nearest(car.x, car.y, 500);
		if (!r) return false;
		const A = roads.nodes[r.a], B = roads.nodes[r.b], e = A.out.find((o) => o.to === r.b), back = B.out.find((o) => o.to === r.a);
		let fwd = Math.cos(turnTo(bearing(A.x, A.y, B.x, B.y), car.heading) * RAD) >= 0;
		if (fwd && !e.ok && back.ok) fwd = false; else if (!fwd && !back.ok && e.ok) fwd = true;
		const to = fwd ? B : A;
		if (Math.hypot(to.x - r.x, to.y - r.y) < 0.5) return false;
		route.pts = [{ x: r.x, y: r.y, d: 0, speed: e.speed }, { x: to.x, y: to.y, d: Math.hypot(to.x - r.x, to.y - r.y), speed: e.speed }];
		route.s = 0; route.i = 0; route.wait = 0;
		car.x = r.x; car.y = r.y; car.heading = camB = bearing(r.x, r.y, to.x, to.y);
		return true;
	}
	/** Plans further along the roads: mostly straight on, sometimes a turn, now and then a stop. */
	function extend() {
		const p = route.pts;
		if (!roads || p.length < 2) return;
		for (let guard = 0; !route.goal && guard < 60 && p.at(-1).d - route.s < 260; guard++) {
			const a = p.at(-2), b = p.at(-1), len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
			let next = null;
			const id = roads.nodeAt(b.x, b.y);
			if (id >= 0) {
				const ws = roads.ways(id, ux, uy);
				let total = 0;
				for (const w of ws) { w.w = (Math.abs(w.turn) < 25 ? 5 : Math.abs(w.turn) < 110 ? 1.4 : 0.2) * (w.speed <= 18 ? 0.12 : w.speed >= 40 ? 1.6 : 1); total += w.w; }
				let pick = Math.random() * total;
				next = ws.find((w) => (pick -= w.w) <= 0) ?? ws[0];
				// a stop only before some of the turns across a junction
				if (next) { b.stop = ws.length >= 3 && Math.abs(next.turn) > 60 && Math.random() < 0.25; const n = roads.nodes[next.to]; next = { x: n.x, y: n.y, speed: next.speed }; }
			} else {   // the network was rebuilt from other tiles: rejoin the road under this point
				const r = roads.nearest(b.x, b.y, 10);
				const n = r && [r.a, r.b].map((k) => roads.nodes[k]).map((n) => ({ n, dot: ((n.x - b.x) * ux + (n.y - b.y) * uy) / (Math.hypot(n.x - b.x, n.y - b.y) || 1) })).sort((p, q) => q.dot - p.dot)[0];
				if (n && n.dot > 0.2) next = { x: n.n.x, y: n.n.y, speed: b.speed };
			}
			if (!next || Math.hypot(next.x - b.x, next.y - b.y) < 0.05) break;
			p.push({ ...next, d: b.d + Math.hypot(next.x - b.x, next.y - b.y) });
		}
		while (p.length > 3 && p[1].d < route.s - 30) { p.shift(); route.i = Math.max(0, route.i - 1); }
	}
	/** The autopilot on roads: a speed for the road, less before bends and stops; indicators before turns. */
	function autoRoad(dt) {
		extend();
		const p = route.pts, s = route.s, end = p.at(-1).d, A = 3;   // A: how hard it likes to brake, m/s²
		const here = at(s);
		let limit = p[here[2] + 1].speed, turn = 0;
		const dirs = [];
		for (let k = 0; k <= 22 && s + 5 * k + 5 <= end; k++) { const a = at(s + 5 * k), b = at(s + 5 * k + 5); dirs.push(bearing(a[0], a[1], b[0], b[1])); }
		for (let k = 2; k < dirs.length; k++) {
			const th = turnTo(dirs[k], dirs[k - 2]), abs = Math.abs(th);
			const vc = abs > 70 ? 13 : abs > 45 ? 19 : abs > 25 ? 29 : abs > 12 ? 44 : 0;
			if (vc) limit = Math.min(limit, 3.6 * Math.sqrt((vc / 3.6) ** 2 + 2 * A * Math.max(0, 5 * k - 6)));
			if (!turn && abs > 32 && 5 * k <= 45) turn = Math.sign(th);
		}
		const stopIn = (dist) => { limit = Math.min(limit, 3.6 * Math.sqrt(2 * A * Math.max(0, dist - 2.5))); };
		if (car.fuelling) limit = 0;   // pull up to refuel
		if (route.goal || end - s < 60) stopIn(end - s - 3);   // the destination, or nothing planned further (the map is still loading)
		for (const pt of p) {
			if (!pt.stop) continue;
			const dist = pt.d - s;
			if (dist < -1) { pt.stop = false; continue; }
			if (dist > 110) break;
			stopIn(dist);
			if (car.speed < 1.5 && dist < 7) { route.wait += dt; if (route.wait > 0.5) { pt.stop = false; route.wait = 0; } }
			break;
		}
		const gap = limit - car.speed;
		if (route.goal && !route.arrived && end - s < 6 && car.speed < 1.5) { route.arrived = true; tip("You have arrived."); }
		input.gas = gap > 0 ? clamp(gap / 7, 0.1, 1) : 0;
		input.brake = gap < -1.5 ? clamp(-gap / 12, 0.15, 1) : (limit < 1 && car.speed < 3 ? 0.5 : 0);
		car.left = turn < 0; car.right = turn > 0; car.hazard = false;
	}
	function followRoute(dt) {
		route.s = Math.min(route.pts.at(-1).d, route.s + Math.max(0, car.speed) / 3.6 * dt);
		const a = at(route.s - 2.5), b = at(route.s + 2.5), c = at(route.s - 1.5), d = at(route.s + 4.5);
		route.i = at(route.s)[2];
		car.x = (a[0] + b[0]) / 2; car.y = (a[1] + b[1]) / 2;   // rounds the corners a little, as a car does
		if (Math.hypot(d[0] - c[0], d[1] - c[1]) > 0.5) car.heading = (car.heading + turnTo(bearing(c[0], c[1], d[0], d[1]), car.heading) * Math.min(1, dt * 7) + 360) % 360;
	}
	let autoT = 0;
	function autoTimed(dt) {   // no map, so no roads: a loop of about a minute
		autoT = (autoT + dt) % 64;
		const t = autoT;
		const target = t < 4 ? 0 : t < 16 ? 50 : t < 22 ? 30 : t < 40 ? 100 : t < 52 ? 60 : 0;
		const gap = target - car.speed;
		input.gas = gap > -1 ? clamp(gap / 25 + (target > 0 ? 0.12 : 0), 0, 1) : 0;
		input.brake = gap < -3 || (target === 0 && car.speed > 0) ? clamp(-gap / 30, 0.15, 1) : 0;
		const turning = (t > 16 && t < 21) ? 1 : (t > 44 && t < 49) ? -1 : 0;
		input.steer = turning * 0.5;
		car.right = turning > 0; car.left = turning < 0; car.hazard = t > 60;
	}

	// ---- the map (optional: without it the car still drives and AGL still follows)
	// A chase view: the camera follows behind the car, tilted towards the horizon, with the car in the
	// lower part of the picture so that more of the road ahead shows. It swings round a little later
	// than the car turns, which is what makes a turn look like one.
	const camera = () => ({ center: toLL(car.x, car.y), bearing: camB, pitch: 62, zoom: 18.3 - Math.min(1.1, Math.abs(car.speed) / 100),
		padding: { top: Math.round($("drive-view").clientHeight * 0.42), bottom: 0, left: 0, right: 0 } });
	// Every road the map has shown since the place was chosen, in metres: what a route to a destination
	// is found on. The roads round the car are added as it drives and the ones under the overview as it
	// is moved about, so the car and the destination need not be on the screen together.
	const atlas = new Map();
	function harvest(feats) {
		if (atlas.size > 150000) atlas.clear();
		for (const f of feats) {
			const cls = f.properties?.class, g = f.geometry;
			if (!SPEEDS[cls] || !g) continue;
			for (const line of g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []) {
				if (line.length < 2) continue;
				const xy = line.map(toXY), a = xy[0], b = xy.at(-1);
				const key = `${Math.round(a[0])},${Math.round(a[1])},${Math.round(b[0])},${Math.round(b[1])},${xy.length}`;
				if (!atlas.has(key)) atlas.set(key, { properties: { class: cls, oneway: f.properties.oneway }, geometry: { type: "LineString", coordinates: xy } });
			}
		}
	}
	const look = () => { try { return map.querySourceFeatures(roadSrc, { sourceLayer: "transportation" }); } catch { return []; } };
	function refreshRoads() {
		if (!mapReady) return false;
		const feats = look();
		if (!feats.length) return false;
		harvest(feats);
		const built = buildRoads(feats, toXY, (x, y) => Math.abs(x - car.x) < 900 && Math.abs(y - car.y) < 900);
		if (built.size < 2) return false;
		roads = built; roadsAt = { x: car.x, y: car.y };
		return true;
	}
	// ---- a destination: the quickest way there along the roads the map has loaded
	// The map's own gestures (drag, zoom) are for the overview only; the chase view moves by itself.
	const hands = (on) => { for (const h of ["dragPan", "scrollZoom", "doubleClickZoom", "touchZoomRotate"]) map?.[h]?.[on ? "enable" : "disable"](); for (const h of ["boxZoom", "dragRotate", "keyboard", "touchPitch"]) map?.[h]?.disable(); };
	function setOverview(on) {
		if (!mapReady || on === overview) return;
		overview = on;
		$("drive-overview").setAttribute("aria-pressed", String(on));
		$("drive-overview").textContent = on ? "Back to the car" : "Choose a destination";
		$("drive-car").hidden = on;
		hands(on);
		if (on) {
			carPin ??= new ML.Marker({ element: Object.assign(document.createElement("div"), { className: "car-pin" }) });
			carPin.setLngLat(toLL(car.x, car.y)).addTo(map);
			map.easeTo({ center: toLL(car.x, car.y), zoom: 14.6, pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 600 });
			tip("Click a place on the map: the car drives there. Drag the map to go further; the car need not stay in view.");
		} else { carPin?.remove(); map.jumpTo(camera()); tip(""); }
	}
	$("drive-overview").onclick = () => { if (!mapReady) return note("The map has not loaded yet.", "bad"); setOverview(!overview); };
	function setDest([x, y]) {
		harvest(look());
		const all = buildRoads([...atlas.values()], (p) => p);   // every road seen so far, not only those on the screen
		const from = all.nearest(car.x, car.y, 300), to = all.nearest(x, y, 300);
		if (!from || !to) return tip(to ? "No road known near the car yet. Try again in a moment." : "No road near that place.");
		// leave along the road the car is on, in the direction it faces, and arrive at the nearer end of the road clicked
		const A = all.nodes[from.a], B = all.nodes[from.b];
		const ahead = Math.cos(turnTo(bearing(A.x, A.y, B.x, B.y), car.heading) * RAD) >= 0 ? from.b : from.a;
		const last = to.t < 0.5 ? to.a : to.b;
		const ids = all.path(ahead, last) ?? all.path(ahead === from.a ? from.b : from.a, last);
		if (!ids) return tip("No way there on the roads seen so far. Drag the map from the car towards the place, so the roads between load, and click again.");
		const pts = [{ x: from.x, y: from.y, d: 0, speed: 30 }];
		const add = (px, py, speed) => { const p = pts.at(-1), len = Math.hypot(px - p.x, py - p.y); if (len > 0.05) pts.push({ x: px, y: py, d: p.d + len, speed }); };
		for (let i = 0; i < ids.length; i++) {
			const n = all.nodes[ids[i]], e = i ? all.nodes[ids[i - 1]].out.find((o) => o.to === ids[i]) : null;
			add(n.x, n.y, e?.speed ?? 30);
		}
		add(to.x, to.y, 30);
		if (pts.length < 2) return tip("The car is already there.");
		Object.assign(route, { pts, s: 0, i: 0, wait: 0, goal: true, arrived: false });
		Object.assign(car, { x: from.x, y: from.y });
		destPin ??= new ML.Marker({ color: "#2f6bff" });
		destPin.setLngLat(toLL(to.x, to.y)).addTo(map);
		$("drive-clear").hidden = false;
		const km = pts.at(-1).d / 1000;
		setOverview(false);
		routeLine(true);
		if (mode === "park") setMode("auto");
		const msg = `Driving to the place you chose: ${km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`} along the roads.`;
		if (mode === "auto") { how = msg; note(msg, "ok"); } else note(`The way to the place you chose is on the map (${km.toFixed(1)} km). Choose Auto drive to have the car take it.`, "ok");
	}
	function clearDest() {
		route.goal = false; route.arrived = false;
		destPin?.remove();
		$("drive-clear").hidden = true;
		if (mode === "auto") note("The car drives itself along the streets on the map: it slows for bends and indicates before it turns.", "ok");
	}
	$("drive-clear").onclick = clearDest;
	const routeLine = (on) => {
		const src = mapReady && map.getSource("undash-route");
		if (!src) return;
		const coords = [];
		if (on && route.pts.length > 1) {
			const h = at(route.s), far = route.goal ? Infinity : route.s + 220;
			coords.push(toLL(h[0], h[1]));
			for (let i = h[2] + 1; i < route.pts.length && route.pts[i].d < far; i++) coords.push(toLL(route.pts[i].x, route.pts[i].y));
		}
		src.setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords.length > 1 ? coords : [] } });
	};
	async function showMap() {
		if (mapTried || new URLSearchParams(location.search).get("map") === "0") return;
		mapTried = true;
		try {
			const maplibregl = await loadMapLibre();
			ML = maplibregl;
			map = new maplibregl.Map({ container: "drive-map", style: STYLE, attributionControl: false, maxPitch: 75, minZoom: 14, ...camera() });
			hands(false);
			map.on("click", (e) => { if (overview || mode === "auto") setDest(toXY([e.lngLat.lng, e.lngLat.lat])); });
			map.on("error", (e) => log(`drive map: ${e?.error?.message ?? e}`));
			map.on("styleimagemissing", () => {});
			map.once("load", () => {
				const layers = map.getStyle().layers;
				roadSrc = layers.find((l) => l["source-layer"] === "transportation")?.source ?? roadSrc;
				for (const l of layers) {
					// buildings would stand between the camera and the car; shop and office signs are clutter at this height
					if (l.type === "fill-extrusion") map.setPaintProperty(l.id, "fill-extrusion-opacity", 0.22);
					if (l["source-layer"] === "poi") map.setLayoutProperty(l.id, "visibility", "none");
				}
				map.addSource("undash-route", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [] } } });
				map.addLayer({ id: "undash-route", type: "line", source: "undash-route", layout: { "line-cap": "round", "line-join": "round" },
					paint: { "line-color": "#2f6bff", "line-opacity": 0.5, "line-width": 9 } }, layers.find((l) => l.type === "symbol")?.id);
				mapReady = true;
			});
			let seenAt = 0;   // in the overview, note the roads of every tile that arrives while the map is dragged
			map.on("sourcedata", () => { if (overview && mapReady && performance.now() - seenAt > 400) { seenAt = performance.now(); harvest(look()); } });
			map.on("idle", () => {   // tiles are in: the roads can be read
				if (!mapReady) return;
				if (overview) harvest(look());
				if (!roads || wantSnap) refreshRoads();
				if (wantSnap && roads && mode === "park" && seed()) { wantSnap = false; map.jumpTo(camera()); }
			});
			$("drive-attrib").innerHTML = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
		} catch (e) {
			map = null;
			note(`No map (${e?.message ?? e}); the car still drives and AGL still follows.`, "bad");
		}
	}
	$("btn-drive").addEventListener("click", () => {
		showMap().then(() => map?.resize());
		// start the feed now, so that it is ready when the car first moves
		if (!feed && !feedP) feedP = startFeed().catch(() => {}).finally(() => { feedP = null; });
	});

	// ---- the feed into AGL
	async function startFeed() {
		// The feed is a compiled program (guest-src/drive, Go): ready in under a second, where the Python
		// one (drive.py, same behaviour, kept as the fallback) needs 20 to 100 s to start under emulation.
		let cmd = null;
		const broker = await sh(`mkdir -p ${DIR}; systemctl is-active kuksa-databroker; uname -m`);
		if (!/^active/m.test(broker)) throw new Error("AGL's signal broker (kuksa-databroker) is not running yet; try again in a moment");
		if (/aarch64/.test(broker)) try {
			let have = await sh(`[ -x ${DIR}/drive ] && echo yes`);
			if (have !== "yes") {
				const gz = new Uint8Array(await (await fetch("/guest/drive-arm64.gz")).arrayBuffer());
				have = await sh(`gunzip > ${DIR}/drive.new && chmod 755 ${DIR}/drive.new && mv ${DIR}/drive.new ${DIR}/drive; [ -x ${DIR}/drive ] && echo yes`, { input: gz, timeout: 120000 });
			}
			if (have.endsWith("yes")) cmd = [`${DIR}/drive`];
		} catch (e) { log(`drive: compiled feed not used (${e?.message ?? e})`); }
		if (!cmd) {
			const src = await (await fetch("/guest/drive.py")).text();
			await sh(`cat > ${DIR}/drive.py`, { input: src });
			cmd = ["python3", "-u", `${DIR}/drive.py`];
		}
		// ahead of whatever else AGL is doing (an install, an app starting): the car's values are small and must be on time
		const proc = await vm.spawn("nice", ["-n", "-10", ...cmd, "--via", via], { pty: false, user: "root" });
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
					if (line.startsWith("drive: state ")) { try { climate = JSON.parse(line.slice(13)); showClimate(); } catch {} }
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
		if (!f || f.dead || f.pending) return;   // parked too: the feed stays up (starting Python again takes seconds), only changes are sent on
		f.pending = true;
		const line = { speed: Math.round(car.speed), rpm: Math.round(car.rpm), gear: car.gear, left: car.left, right: car.right, hazard: car.hazard,
			fuel: Math.round(car.fuel), range: Math.round(car.range), lat: car.lat, lon: car.lon, heading: Math.round(car.heading),
			outside: Math.round(car.outside), inside: Math.round(car.inside), locks: car.locks,
			...(spec.ev ? { battemp: Math.round(car.battemp) } : { coolant: Math.round(car.coolant), oil: Math.round(car.oil) }),
			tyres: spec.tyres.map((t, i) => Math.round(t + car.warm * (i < 2 ? 14 : 11) - (i === 0 ? car.flat : 0))) };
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
	const HOW = {
		manual: "You drive. Click the map, then use the arrow keys or W A S D.",
		roads: "The car drives itself along the streets on the map: it slows for bends and indicates before it turns.",
		loop: "The car drives itself: it speeds up, cruises, turns and stops (no roads to follow: the map has not loaded).",
	};
	let how = "", feedP = null;
	// The feed takes Python a few seconds to start inside AGL: the car drives at once, AGL joins in when it is ready.
	function ensureFeed() {
		if (feed || feedP) return note(how, "ok");
		note(`${how} Telling AGL starts in a few seconds…`);
		feedP = startFeed().then(() => { if (mode !== "park") note(how, "ok"); }, (e) => { if (mode !== "park") note(`${how} AGL is not being told (${e?.message ?? e}).`, "bad"); })
			.finally(() => { feedP = null; });
	}
	function setMode(next) {
		if (next === mode) return;
		if (next === "park") {
			setPressed("park");
			Object.assign(car, { speed: 0, rpm: 0, gear: 0, left: false, right: false, hazard: false, rev: false });
			Object.assign(input, { gas: 0, brake: 0, steer: 0 });
			Object.assign(pedal, { gas: 0, brake: 0, steer: 0 });
			if (!route.goal) routeLine(false);
			tip("");
			note("Parked, engine off.");
		} else {
			Object.assign(car, { left: false, right: false, hazard: false, rev: false });
			Object.assign(input, { gas: 0, brake: 0, steer: 0 });
			let onRoads = false;
			if (next === "auto") { if (!roads) refreshRoads(); onRoads = route.goal && route.pts.length > 1 ? true : seed(); autoT = 0; }
			else if (!route.goal) routeLine(false);
			setPressed(next);
			how = next === "manual" ? HOW.manual : onRoads ? HOW.roads : HOW.loop;
			ensureFeed();
			if (next === "manual") $("drive-map").focus();
		}
		showIndicators();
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
	const backToRoad = () => {
		if (mode !== "manual") return;
		if (!roads) refreshRoads();
		const speed = car.speed;
		if (seed()) { car.speed = Math.min(Math.abs(speed), 30); car.rev = false; pedal.steer = 0; } else tip("No road found near the car yet.");
		$("drive-map").focus();
	};
	$("drive-reset").onclick = backToRoad;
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
		if (k === "q") { if (!e.repeat) indicate("left"); } else if (k === "e") { if (!e.repeat) indicate("right"); } else if (k === "h") { if (!e.repeat) indicate("hazard"); }
		else if (k === "r") { if (!e.repeat) backToRoad(); }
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
	let infoAt = 0, speedWas = 0;
	let last = performance.now(), blinkT = 0, slow = 0, mapAt = 0, checkAt = 0, lineAt = 0, offRoad = false, revHold = 0, autoSteer = false;
	function step(now) {
		const dt = Math.min(0.3, (now - last) / 1000);
		last = now;
		if (mode !== "park") {
			const routed = mode === "auto" && roads && route.pts.length > 1;
			if (routed) autoRoad(dt); else if (mode === "auto") autoTimed(dt);
			autoSteer = routed;
			// pedals and wheel move towards what is asked: quick, but not instant
			if (car.fuel <= 0) input.gas = 0;   // an empty tank
			speedWas = car.speed;
			pedal.gas += (input.gas - pedal.gas) * Math.min(1, dt * 7);
			pedal.brake += (input.brake - pedal.brake) * Math.min(1, dt * 12);
			pedal.steer += (input.steer - pedal.steer) * Math.min(1, dt * (input.steer === 0 || input.steer * pedal.steer < 0 ? 7 : 3.4));
			// forwards and backwards. Holding the brake at a standstill selects reverse; accelerating out of it selects drive.
			if (mode === "manual" && !car.rev && Math.abs(car.speed) < 0.3 && input.brake && !input.gas) { revHold += dt; if (revHold > 0.4) car.rev = true; } else revHold = 0;
			if (car.rev) {
				const a = -pedal.brake * 9 + pedal.gas * 30 + 1.2;   // here the brake key drives backwards and the accelerator stops
				car.speed = clamp(car.speed + a * dt, -25, 0);
				if (car.speed === 0 && input.gas && !input.brake) car.rev = false;
			} else {
				let a = pedal.gas * spec.accel * (1 - car.speed / (spec.top + 5)) - pedal.brake * 32 - 0.5 - 0.00016 * car.speed ** 2;
				if (offRoad && car.speed > 25) a -= (car.speed - 25) * 0.9;   // grass and kerbs slow a car down
				car.speed = clamp(car.speed + a * dt, 0, spec.top);
			}
			const v = Math.abs(car.speed), ms = v / 3.6;
			if (car.speed < 0 || car.rev) car.gear = -1;
			else if (v < 0.5) car.gear = 0;
			else {
				if (car.gear < 1) car.gear = 1;
				car.gear = Math.min(car.gear, spec.gears.length);
				const r = v * spec.gears[car.gear - 1] * spec.k;
				if (r > spec.red * (0.42 + 0.45 * pedal.gas) && car.gear < spec.gears.length) car.gear++;
				else if (r < 1350 && car.gear > 1) car.gear--;
			}
			const ratio = car.gear > 0 ? spec.gears[car.gear - 1] : spec.gears[0];
			const target = Math.max(spec.idle + (v < 3 && !spec.ev ? 2400 * pedal.gas : 0), v * ratio * spec.k);
			car.rpm += (Math.min(spec.red, target) - car.rpm) * Math.min(1, dt * 6);
			if (routed) followRoute(dt);
			else {
				// steering as a car's: the front wheels turn up to 34°, less the faster it goes (what the tyres can hold)
				const yaw = pedal.steer * Math.min(ms * 0.25, 6.5 / Math.max(ms, 0.1)) / RAD;   // degrees per second
				car.heading = (car.heading + yaw * dt * (car.speed < 0 ? -1 : 1) + 360) % 360;
				const metres = car.speed / 3.6 * dt, h = car.heading * RAD;
				car.x += metres * Math.sin(h); car.y += metres * Math.cos(h);
			}
			[car.lon, car.lat] = toLL(car.x, car.y);
			// Fuel. The power the car needs: rolling resistance and air drag at this speed, plus what speeding
			// up takes. A petrol or diesel engine burns fuel for that power and a little at idle, and none on
			// the overrun (foot off, in gear, above a crawl); the electric car draws that power from the
			// battery and puts some back when it slows.
			const accel = dt > 0 ? (car.speed - speedWas) / 3.6 / dt : 0;   // m/s2
			const kW = ((spec.mass * 9.81 * 0.012 + 0.6 * spec.cda * ms * ms) * ms + Math.max(0, spec.mass * accel * ms)) / 1000 / 0.9;
			const perHour = spec.ev ? kW / 0.9 + 0.5 + Math.min(0, spec.mass * accel * ms / 1000 * 0.6)
				: pedal.gas < 0.03 && v > 15 && accel <= 0 ? 0 : spec.idleLph + kW * spec.lpk;
			car.units = clamp(car.units - perHour * dt / 3600 * fuelRate, 0, spec.tank);
			car.fuel = car.units / spec.tank * 100;
			car.tripKm += ms * dt / 1000; car.tripUse += perHour * dt / 3600;
			// Temperatures: the engine warms towards 90 °C (the thermostat's), quicker under load, the oil
			// after it towards about 100; a battery warms a little with the current drawn.
			car.coolant += (90 - car.coolant) * dt / (150 / (1 + kW / 15));
			car.oil += (car.coolant + 8 + Math.min(12, kW / 8) - car.oil) * dt / 120;
			car.battemp += (Math.min(45, car.outside + 4 + kW / 4) - car.battemp) * dt / 200;
			const now100 = v > 3 ? perHour / v * 100 : null;
			car.use = now100 === null ? null : (car.use ?? now100) + (now100 - (car.use ?? now100)) * Math.min(1, dt * 1.5);
			// The average starts from the car's usual figure and moves to what this trip uses (the first
			// 2 km count as driven at the usual figure), so pulling away does not make the range jump.
			const avg = clamp((car.tripUse + spec.rated * 0.02) / (car.tripKm + 2) * 100, spec.rated * 0.4, spec.rated * 4);
			car.avg = avg; car.range = car.units / avg * 100;
			car.warm += (Math.min(1, v / 90) - car.warm) * dt / 240;                 // tyres warm up over minutes
			// the cabin: towards what AGL's HVAC page asks for, as fast as its fan blows; below the outside
			// temperature only with the A/C on. Until the page has been read: a plain 22 °C.
			if (!climate) car.inside += (22 - car.inside) * dt / 90;
			else {
				const set = ((climate.driver ?? 22) + (climate.passenger ?? climate.driver ?? 22)) / 2, fan = clamp((climate.fan ?? 30) / 100, 0, 1);   // no fan value yet: a gentle automatic one
				const goal = fan === 0 ? car.outside + 2 : (set < car.outside && climate.ac === false ? car.outside : set);
				car.inside += (goal - car.inside) * dt / (fan === 0 ? 400 : 25 + 90 * (1 - fan));
			}
			camB = (camB + turnTo(car.heading, camB) * Math.min(1, dt * 3.2) + 360) % 360;
			if (now - checkAt > 500) {   // twice a second: keep the roads around the car known, and notice leaving them
				checkAt = now;
				const far = !roadsAt || Math.hypot(car.x - roadsAt.x, car.y - roadsAt.y) > 140;
				if (mapReady && (far || (routed && route.pts.at(-1).d - route.s < 150))) refreshRoads();
				if (mode === "auto" && roads && route.pts.length < 2) seed();
				offRoad = mode === "manual" && !!roads && !roads.nearest(car.x, car.y, 13);
				if (!overview) tip(car.fuelling ? (Math.abs(car.speed) < 1 ? (spec.ev ? "Charging…" : "Refuelling…") : `Stopping to ${spec.ev ? "charge" : "refuel"}`)
					: car.fuel <= 0 ? (spec.ev ? "The battery is empty. Press Charge." : "Out of fuel. Press Refuel.") : car.fuel < 10 ? (spec.ev ? "Battery low" : "Fuel low")
					: mode === "auto" ? (route.arrived ? "You have arrived." : "") : car.rev ? "Reverse" : offRoad ? "Off the road. Press R to go back to it." : "");
				if (Math.hypot(car.x - navAt.x, car.y - navAt.y) > 150) syncNav();
				if (climate) showClimate();
			}
			if (routed && now - lineAt > 600) { lineAt = now; routeLine(true); }
			// the map follows every frame on a fast machine; where frames are slow, a few times a second
			slow += ((dt > 0.05 ? 1 : 0) - slow) * 0.05;
			if (map && !$("drive").hidden && (slow < 0.5 || now - mapAt > 250)) { mapAt = now; if (overview) carPin?.setLngLat(toLL(car.x, car.y)); else map.jumpTo(camera()); }
		} else {
			car.inside += (car.outside - car.inside) * dt / 300;   // parked, engine off: the cabin drifts back to the outside
			for (const k of ["coolant", "oil", "battemp"]) car[k] += (car.outside - car[k]) * dt / 900;   // and the engine cools
			car.warm += (0 - car.warm) * dt / 300;
		}
		// the things that happen parked or not: fuel going in, a tyre going down
		if (car.fuelling && Math.abs(car.speed) < 1) { car.units = Math.min(spec.tank, car.units + spec.tank * 0.09 * dt); car.fuel = car.units / spec.tank * 100; if (car.units >= spec.tank) car.fuelling = false; }
		if (mode === "park") car.range = car.units / (car.avg ?? spec.rated) * 100;
		car.flat += ((car.puncture ? 125 : 0) - car.flat) * dt / (car.puncture ? 9 : 3);
		put("car-refuel", car.fuelling ? (spec.ev ? "Stop charging" : "Stop refuelling") : spec.ev ? "Charge" : "Refuel");
		if (!$("drive").hidden && now - infoAt > 400) {
			infoAt = now;
			const u = spec.ev ? "kWh" : "L";
			put("car-fuel-info", `${spec.ev ? "Battery" : "Tank"}: ${car.units.toFixed(1)} of ${spec.tank} ${u}. `
				+ `Using ${mode === "park" ? "nothing (engine off)" : car.use === null ? (spec.ev ? "0.5 kW standing" : `${spec.idleLph} L an hour at idle`) : `${Math.max(0, car.use).toFixed(1)} ${u}/100 km now`}`
				+ `, ${(car.avg ?? spec.rated).toFixed(1)} on average. ${spec.ev ? `Battery ${Math.round(car.battemp)} °C` : `Coolant ${Math.round(car.coolant)} °C, oil ${Math.round(car.oil)} °C`}. Range ${Math.round(car.range)} km${fuelRate > 1 ? ` (at real consumption; the ${spec.ev ? "battery" : "tank"} is emptying ${fuelRate} times faster)` : ""}. Trip ${car.tripKm.toFixed(1)} km.`);
		}
		blinkT += dt;
		const blink = blinkT % 0.7 < 0.35;
		$("car-l").dataset.on = (car.left || car.hazard) && blink ? "1" : "0";
		$("car-r").dataset.on = (car.right || car.hazard) && blink ? "1" : "0";
		if (!$("drive").hidden) {
			const icon = $("drive-car");
			icon.style.setProperty("--turn", `${clamp(turnTo(car.heading, camB), -40, 40).toFixed(1)}deg`);
			icon.dataset.brake = mode !== "park" && (car.rev ? pedal.gas : pedal.brake) > 0.1 ? "1" : "0";
			put("g-speed", Math.round(Math.abs(car.speed)));
			put("g-rpm", mode === "park" ? 0 : Math.round(car.rpm / 20) * 20);
			put("g-gear", mode === "park" ? "P" : car.gear < 0 ? "R" : car.gear === 0 ? "N" : spec.ev ? "D" : car.gear);
			put("g-fuel", Math.round(car.fuel));
		}
		requestAnimationFrame(step);
	}
	goTo(place.value);
	requestAnimationFrame(step);
	setPressed("park");
	$("btn-drive").hidden = false;
	return { car, route, get map() { return map; }, get roads() { return roads; }, feedReady: () => !!feed };   // for tests and the curious (undash.drive)
}
