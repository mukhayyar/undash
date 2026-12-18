// A road network made from the street map's own vector tiles, so that the simulator's car can
// start on a road, follow roads by itself and find its way back to one. No routing service: the
// lines come from MapLibre (querySourceFeatures on the "transportation" layer) for the tiles the
// map has loaded, in metres east and north of an origin.
//
// Tiles cut every line at their borders, so the same road arrives in pieces: vertices closer than
// a metre become one node, and a piece that ends without a neighbour is joined to the piece lying
// on top of it (see `across`).

/** Roads a car may use, with the speed in km/h the self-driving car keeps on them. */
export const SPEEDS = { motorway: 90, trunk: 70, primary: 60, secondary: 50, tertiary: 40, minor: 30, service: 18 };
const CELL = 2, GRID = 40, OFF = 32768;

/**
 * @param features GeoJSON features of the transportation layer
 * @param toXY     ([lon, lat]) => [x, y] in metres
 * @param keep     (x, y) => boolean: whether a line starting here is near enough to matter
 */
export function buildRoads(features, toXY, keep = () => true) {
	const nodes = [];            // { x, y, out: [{ to, len, speed, ok }] }
	const cells = new Map();     // 2 m cells -> node ids
	const grid = new Map();      // 40 m cells -> [a, b] node pairs, for "what is near this point"
	const key = (cx, cy) => (cx + OFF) * 65536 + (cy + OFF);
	const nodeAt = (x, y, make) => {
		const cx = Math.round(x / CELL), cy = Math.round(y / CELL);
		for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
			for (const id of cells.get(key(cx + i, cy + j)) ?? []) {
				const n = nodes[id];
				if ((n.x - x) ** 2 + (n.y - y) ** 2 < 0.81) return id;
			}
		}
		if (!make) return -1;
		const id = nodes.push({ x, y, out: [] }) - 1;
		const k = key(cx, cy);
		if (!cells.has(k)) cells.set(k, []);
		cells.get(k).push(id);
		return id;
	};
	const link = (a, b, speed, okAB, okBA) => {
		const A = nodes[a], B = nodes[b];
		if (A.out.some((e) => e.to === b)) return;
		const len = Math.hypot(B.x - A.x, B.y - A.y);
		A.out.push({ to: b, len, speed, ok: okAB });
		B.out.push({ to: a, len, speed, ok: okBA });
		const x0 = Math.floor(Math.min(A.x, B.x) / GRID), x1 = Math.floor(Math.max(A.x, B.x) / GRID);
		const y0 = Math.floor(Math.min(A.y, B.y) / GRID), y1 = Math.floor(Math.max(A.y, B.y) / GRID);
		if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return;   // an absurdly long piece: not worth indexing
		for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
			const k = key(i, j);
			if (!grid.has(k)) grid.set(k, []);
			grid.get(k).push([a, b]);
		}
	};
	for (const f of features) {
		const p = f.properties ?? {}, speed = SPEEDS[p.class];
		if (!speed) continue;
		const g = f.geometry;
		const lines = g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : [];
		const oneway = Number(p.oneway) || 0;
		for (const line of lines) {
			if (line.length < 2) continue;
			const first = toXY(line[0]);
			if (!keep(first[0], first[1])) continue;
			let prev = nodeAt(first[0], first[1], true);
			for (let i = 1; i < line.length; i++) {
				const [x, y] = toXY(line[i]);
				const id = nodeAt(x, y, true);
				if (id !== prev) link(prev, id, speed, oneway !== -1, oneway !== 1);
				prev = id;
			}
		}
	}

	/** The nearest point on a road within `radius` metres: { a, b, t, x, y, d } or null. */
	// (a function declaration: the stitching below uses it)
	function nearest(x, y, radius, skip) {
		let best = null;
		const r = Math.ceil(radius / GRID), cx = Math.floor(x / GRID), cy = Math.floor(y / GRID);
		for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
			for (const [a, b] of grid.get(key(cx + i, cy + j)) ?? []) {
				if (skip && skip(a, b)) continue;
				const A = nodes[a], B = nodes[b], dx = B.x - A.x, dy = B.y - A.y;
				const t = Math.max(0, Math.min(1, ((x - A.x) * dx + (y - A.y) * dy) / (dx * dx + dy * dy || 1)));
				const px = A.x + dx * t, py = A.y + dy * t, d = Math.hypot(px - x, py - y);
				if (d <= radius && (!best || d < best.d)) best = { a, b, t, x: px, y: py, d };
			}
		}
		return best;
	}

	/**
	 * Where a car that arrived at node `at` travelling in direction (ux, uy) may go next:
	 * [{ to, speed, turn }] with turn in degrees (left negative), never back the way it came
	 * unless that is the only way. `branches` is how many ways there were to choose from.
	 */
	function ways(at, ux, uy) {
		const n = nodes[at];
		const all = n.out.map((e) => {
			const m = nodes[e.to], dx = (m.x - n.x) / (e.len || 1), dy = (m.y - n.y) / (e.len || 1);
			return { to: e.to, speed: e.speed, ok: e.ok, turn: Math.atan2(ux * dy - uy * dx, ux * dx + uy * dy) * -180 / Math.PI };
		});
		const ahead = all.filter((w) => Math.abs(w.turn) < 150);
		const legal = ahead.filter((w) => w.ok);
		if (legal.length) return legal;
		if (ahead.length) return ahead;
		// A piece cut at a tile border: carry on along the piece of the same road that lies over it.
		const over = nearest(n.x, n.y, 2.5, (a, b) => a === at || b === at);
		if (over) {
			const c = [over.a, over.b].map((id) => {
				const m = nodes[id], len = Math.hypot(m.x - n.x, m.y - n.y) || 1;
				return { to: id, speed: n.out[0]?.speed ?? 30, ok: true, dot: ((m.x - n.x) * ux + (m.y - n.y) * uy) / len, len };
			}).filter((w) => w.dot > 0.5 && w.len > 1).sort((p, q) => q.dot - p.dot)[0];
			if (c) return [{ ...c, turn: 0 }];
		}
		return all;   // a dead end: turn round
	}
	// Join the pieces tiles cut apart: a piece that ends within 2.5 m of another road, without being
	// connected to it, continues on that road.
	for (let id = 0, n = nodes.length; id < n; id++) {
		const node = nodes[id];
		if (node.out.length !== 1) continue;
		const over = nearest(node.x, node.y, 2.5, (a, b) => a === id || b === id);
		if (!over) continue;
		const e = nodes[over.a].out.find((o) => o.to === over.b), back = nodes[over.b].out.find((o) => o.to === over.a);
		if (over.a !== id) link(id, over.a, e.speed, back.ok, e.ok);
		if (over.b !== id) link(id, over.b, e.speed, e.ok, back.ok);
	}

	/**
	 * The quickest way from node `from` to node `to` (A*, by driving time): node ids, or null.
	 * One-way streets are kept to; `anyWay` ignores them.
	 */
	function path(from, to, anyWay = false) {
		const T = nodes[to], cost = new Map([[from, 0]]), prev = new Map(), heap = [[0, from]];
		const h = (id) => Math.hypot(nodes[id].x - T.x, nodes[id].y - T.y) / 25;   // seconds at 90 km/h: never too much
		const push = (item) => { let i = heap.push(item) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
		const pop = () => {
			const top = heap[0], end = heap.pop();
			if (heap.length) {
				heap[0] = end;
				for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; }
			}
			return top;
		};
		const done = new Set();
		while (heap.length) {
			const [, id] = pop();
			if (id === to) { const out = [to]; for (let k = to; k !== from;) { k = prev.get(k); out.push(k); } return out.reverse(); }
			if (done.has(id)) continue;
			done.add(id);
			const c = cost.get(id);
			for (const e of nodes[id].out) {
				if (!e.ok && !anyWay) continue;
				const nc = c + e.len / (e.speed / 3.6) + 0.5;   // half a second for every node: fewer needless turns
				if (nc < (cost.get(e.to) ?? Infinity)) { cost.set(e.to, nc); prev.set(e.to, id); push([nc + h(e.to), e.to]); }
			}
		}
		return anyWay ? null : path(from, to, true);
	}
	return { nodes, nodeAt: (x, y) => nodeAt(x, y, false), nearest, ways, path, size: nodes.length };
}
