// The guest's way to the internet: a Wisp relay (TCP and UDP streams over one WebSocket) and an
// ICMP echo endpoint, both for the page this server serves and nobody else.
//
// A relay is a proxy on your server's address, so everything here is a limit:
//   - only pages from the allowed origins may connect (browsers send Origin; other clients can
//     forge it, which is why the limits below do not depend on it);
//   - no private, loopback, link-local, carrier-NAT or multicast destinations, by name or by
//     address: the relay cannot reach this machine, its Docker networks or a VPN;
//   - only the listed destination ports (web and DNS by default; no mail, no SSH);
//   - a few connections per client address, a cap on streams, and a byte budget per connection.
import { Resolver } from "node:dns/promises";
import { spawn } from "node:child_process";
import net from "node:net";
import dgram from "node:dgram";

const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" ? Number(v) : d);

/** Public unicast IPv4 only. */
const resolver = new Resolver({ timeout: 3000, tries: 1 });

export function publicIPv4(host) {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (!m) return false;
	const [a, b, c] = m.slice(1).map(Number);
	if (m.slice(1).some((x) => Number(x) > 255)) return false;
	if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
	if (a === 100 && b >= 64 && b <= 127) return false;          // carrier-grade NAT, Tailscale
	if (a === 169 && b === 254) return false;                    // link-local, cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return false;
	if (a === 192 && b === 168) return false;
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
	if (a === 198 && (b === 18 || b === 19)) return false;
	if (a === 198 && b === 51 && c === 100) return false;
	if (a === 203 && b === 0 && c === 113) return false;
	return true;
}

export async function createRelay(env = process.env, log = console.log) {
	const { server: wisp, logging } = await import("@mercuryworkshop/wisp-js/server");
	logging.set_level(logging.WARN);
	const ports = (env.UNDASH_NET_PORTS ?? "53,80,443,123,8080,8443").split(",").map((p) => Number(p.trim())).filter(Boolean);
	Object.assign(wisp.options, {
		port_whitelist: ports,
		allow_private_ips: false,
		allow_loopback_ips: false,
		allow_udp_streams: true,
		// Per connection (one visitor's machine). A package manager fetches many files at once from
		// one host (Flatpak from dl.flathub.org): 24 per host stalled its downloads ("throttled").
		stream_limit_total: num(env.UNDASH_NET_STREAMS, 256),
		stream_limit_per_host: num(env.UNDASH_NET_STREAMS_PER_HOST, 128),
		dns_result_order: "ipv4first",
		parse_real_ip: false,
		wisp_motd: null,
	});
	// A second lock under the library's own filter, at the socket itself: this process opens outgoing
	// connections only for the relay, so every one of them must go to a public address that is not on
	// the deny list (UNDASH_NET_DENY: this server's own public addresses, so that the relay cannot
	// reach the sites on it from the inside). A bug in the filter above then still opens nothing.
	const deny = new Set((env.UNDASH_NET_DENY ?? "").split(",").map((a) => a.trim()).filter(Boolean));
	const allowed = (host) => {
		host = String(host ?? "").replace(/^::ffff:/i, "");
		if (net.isIPv4(host)) return publicIPv4(host) && !deny.has(host);
		if (net.isIPv6(host)) return /^[23][0-9a-f]{3}:/i.test(host) && !/^2002:|^2001:0?:|^2001:db8:/i.test(host) && !deny.has(host);   // global unicast only
		return false;   // a name: the relay always connects by address
	};
	if (!net.Socket.prototype.connect.undash) {
		const tcp = net.Socket.prototype.connect;
		net.Socket.prototype.connect = function (...args) {
			const o = Array.isArray(args[0]) ? args[0][0] : args[0];
			const host = typeof o === "object" && o !== null ? (o.path ? null : o.host ?? "localhost") : typeof o === "number" || /^\d+$/.test(String(o)) ? (typeof args[1] === "string" ? args[1] : "localhost") : null;
			if (!allowed(host)) { log(`relay: socket to ${host ?? "a local path"} denied`); process.nextTick(() => this.destroy(new Error("destination not allowed"))); return this; }
			return tcp.apply(this, args);
		};
		net.Socket.prototype.connect.undash = true;
		const udp = dgram.Socket.prototype.connect, send = dgram.Socket.prototype.send;
		dgram.Socket.prototype.connect = function (port, address, cb) {
			if (typeof address !== "string" || !allowed(address)) throw new Error("destination not allowed");
			return udp.call(this, port, address, cb);
		};
		dgram.Socket.prototype.send = function (...args) {
			// send(msg, port, address) or send(msg, offset, length, port, address): an address here must pass too
			const address = typeof args[2] === "string" ? args[2] : typeof args[4] === "string" ? args[4] : null;
			if (address !== null && !allowed(address)) throw new Error("destination not allowed");
			return send.apply(this, args);
		};
	}
	const origins = new Set((env.UNDASH_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean));
	const maxPerClient = num(env.UNDASH_NET_PER_CLIENT, 3), maxTotal = num(env.UNDASH_NET_CLIENTS, 40);
	const budget = num(env.UNDASH_NET_MIB, 2048) * 2 ** 20;   // bytes per connection, both directions
	const clients = new Map();   // address -> open connections
	let total = 0;

	// Behind a reverse proxy on a private address, the visitor is the last X-Forwarded-For entry
	// the proxy added; a direct client's own header is not believed.
	const clientOf = (req) => {
		const peer = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
		const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean).at(-1);
		return fwd && !publicIPv4(peer) ? fwd : peer;
	};
	const originOk = (req) => origins.has(req.headers.origin ?? "");

	function upgrade(req, socket, head) {
		const refuse = (code, why) => { socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); log(`relay: refused ${clientOf(req)}: ${why}`); };
		if (!originOk(req)) return refuse("403 Forbidden", `origin ${req.headers.origin ?? "(none)"}`);
		const who = clientOf(req);
		if (total >= maxTotal) return refuse("503 Service Unavailable", "relay full");
		if ((clients.get(who) ?? 0) >= maxPerClient) return refuse("429 Too Many Requests", "too many connections");
		clients.set(who, (clients.get(who) ?? 0) + 1); total++;
		let bytes = 0, over = false;
		const count = (n) => { bytes += n; if (bytes > budget && !over) { over = true; log(`relay: ${who} used its ${budget / 2 ** 20} MiB; closing`); socket.destroy(); } };
		socket.on("data", (d) => count(d.length));
		const write = socket.write.bind(socket);
		socket.write = (chunk, ...rest) => { if (chunk?.length) count(chunk.length); return write(chunk, ...rest); };
		socket.once("close", () => { total--; const n = (clients.get(who) ?? 1) - 1; if (n > 0) clients.set(who, n); else clients.delete(who); });
		wisp.routeRequest(req, socket, head);
	}

	// One ICMP echo to a public IPv4 address, at most 4 a second per client and 8 at a time.
	const pings = new Map(); let pinging = 0;
	function ping(req, res, head) {
		const json = (code, body) => res.writeHead(code, { ...head, "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
		const host = new URL(req.url, "http://x").searchParams.get("host") ?? "";
		const fetchSite = req.headers["sec-fetch-site"];
		if (!(originOk(req) || fetchSite === "same-origin")) return json(403, { error: "origin" });
		if (!publicIPv4(host)) return json(400, { error: "a public IPv4 address only" });
		const who = clientOf(req), now = Date.now();
		const recent = (pings.get(who) ?? []).filter((t) => now - t < 1000);
		if (recent.length >= 4 || pinging >= 8) return json(429, { error: "slow down" });
		recent.push(now); pings.set(who, recent);
		if (pings.size > 5000) pings.clear();
		pinging++;
		const t0 = performance.now();
		const p = spawn("ping", ["-c", "1", "-W", "2", "-n", host], { stdio: "ignore" });
		const timer = setTimeout(() => p.kill("SIGKILL"), 3500);
		const done = (alive) => { clearTimeout(timer); pinging--; json(200, { alive, ms: Math.round(performance.now() - t0) }); };
		p.once("error", () => done(false));
		p.once("exit", (code) => done(code === 0));
	}
	// A name's first public IPv4 address, for the guest's DNS (so that ping NAME reaches the real
	// host; without this the guest gets a stand-in address that only TCP through the relay understands).
	async function resolveName(req, res, head) {
		const json = (code, body) => res.writeHead(code, { ...head, "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
		const name = (new URL(req.url, "http://x").searchParams.get("name") ?? "").toLowerCase().replace(/\.$/, "");
		if (!(originOk(req) || req.headers["sec-fetch-site"] === "same-origin")) return json(403, { error: "origin" });
		if (name.length > 253 || !/^(?=.*[a-z])[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))+$/.test(name)) return json(400, { error: "a host name with a dot" });
		const who = clientOf(req), now = Date.now();
		const recent = (lookups.get(who) ?? []).filter((t) => now - t < 1000);
		if (recent.length >= 20) return json(429, { error: "slow down" });
		recent.push(now); lookups.set(who, recent);
		if (lookups.size > 5000) lookups.clear();
		let ip = null;
		try { ip = (await resolver.resolve4(name)).find(publicIPv4) ?? null; } catch {}
		json(200, { ip });
	}
	const lookups = new Map();
	return { upgrade, ping, resolve: resolveName, ports, origins };
}
