// Static server for undash: cross-origin isolation (SharedArrayBuffer: several CPUs, zero-copy
// frames), the SDK's files, and the image either from a URL (AGL_IMAGE_URL: object storage with
// CORS and Range) or from a local file with Range requests (--image, for development).
//   node serve.mjs [--port 8080] [--image path/to/agl.erofs] [--kernel path/to/kernel.wasm] [--net]
//                  [--cpus 2] [--memory 3072] [--disk 8]
// --cpus, --memory (MiB) and --disk (GiB, kept in the browser's storage; 0 for none) set what the page
// gives AGL (or AGL_CPUS, AGL_MEMORY, AGL_DISK); a visitor's ?cpus=, ?mem= and ?disk= still win.
// --kernel (or AGL_KERNEL, or AGL_KERNEL_URL for one hosted elsewhere): a kernel to boot in place of the
// unkernel package's, such as the variant with WiFi and CAN that kernel/build.sh makes.
// --net (or UNDASH_NET=1) also runs the guest's internet relay (net/relay.mjs): off by default,
// because it is a proxy on this machine's address.
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { patchSdk } from "./lib/sdk-patch.mjs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", process.env.PORT ?? 8080));
const host = arg("--host", process.env.HOST ?? "127.0.0.1");
const image = resolve(arg("--image", process.env.AGL_IMAGE ?? join(root, "image", "agl.erofs")));
const imageUrl = process.env.AGL_IMAGE_URL || "/distros/agl.img";
const kernel = arg("--kernel", process.env.AGL_KERNEL) ? resolve(arg("--kernel", process.env.AGL_KERNEL)) : null;
const kernelUrl = process.env.AGL_KERNEL_URL || (kernel && existsSync(kernel) ? "/distros/kernel.wasm" : null);
// More images for the page's switch (?demo=NAME): AGL_IMAGES="qt=https://...,flutter=https://..."
const images = Object.fromEntries((process.env.AGL_IMAGES ?? "").split(",").map((e) => e.trim()).filter(Boolean).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
const size = (flag, env, lo, hi) => { const v = arg(flag, process.env[env]); if (v === undefined || v === "") return null; const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) { console.error(`undash: ${flag} (${env}) must be a number from ${lo} to ${hi}, got "${v}"`); process.exit(2); } return n; };
const guest = { cpus: size("--cpus", "AGL_CPUS", 1, 16), memory: size("--memory", "AGL_MEMORY", 512, 4096), disk: size("--disk", "AGL_DISK", 0, 64) };
const netOn = process.argv.includes("--net") || process.env.UNDASH_NET === "1";
let relay = null;
if (netOn) {
	const { createRelay } = await import("./net/relay.mjs");
	const own = host === "127.0.0.1" || host === "localhost" ? `http://127.0.0.1:${port},http://localhost:${port}` : "";
	relay = await createRelay({ ...process.env, UNDASH_ORIGINS: [process.env.UNDASH_ORIGINS, own].filter(Boolean).join(",") });
	console.log(`undash: internet relay on /wisp/ for ${[...relay.origins].join(", ") || "no origin (set UNDASH_ORIGINS)"}; ports ${relay.ports.join(", ")}`);
}
const patched = new Map();   // SDK path -> patched text, read once
const mounts = [
	["/sdk/", join(root, "node_modules", "unkernel", "dist")],
	["/vendor/maplibre/", join(root, "node_modules", "maplibre-gl", "dist")],   // the Drive tab's map
	["/", join(root, "web")],
];
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
	".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".py": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

function locate(path) {
	if (path === "/distros/agl.img") return image;
	if (path === "/distros/kernel.wasm") return kernel;
	for (const [prefix, dir] of mounts) {
		if (!path.startsWith(prefix)) continue;
		const rel = normalize(path.slice(prefix.length) || "index.html");
		if (rel.startsWith("..")) return null;
		return join(dir, rel);
	}
	return null;
}

const server = createServer((req, res) => {
	let path;
	try { path = decodeURIComponent(new URL(req.url, "http://x").pathname); }
	catch { res.writeHead(400, { "Content-Type": "text/plain" }).end("bad request"); return; }   // a malformed %-escape must not end the server
	if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain" }).end("method not allowed"); return; }
	if (path.includes("\0")) { res.writeHead(400, { "Content-Type": "text/plain" }).end("bad request"); return; }
	const file = locate(path);
	let st;
	try { st = file && statSync(file); } catch {}
	const head = {
		"Cross-Origin-Opener-Policy": "same-origin",
		"Cross-Origin-Embedder-Policy": "require-corp",
		"Cross-Origin-Resource-Policy": "same-origin",
		"Accept-Ranges": "bytes",
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer",
		"Cache-Control": "no-cache",
	};
	if (path === "/config.js") {
		res.writeHead(200, { ...head, "Content-Type": "text/javascript" }).end(`export default ${JSON.stringify({ image: process.env.AGL_IMAGE_URL || Object.values(images)[0] || imageUrl, images, kernel: kernelUrl, net: relay ? "/wisp/" : null, ...guest })};\n`);
		return;
	}
	if (path === "/net/ping") { if (relay) relay.ping(req, res, head); else res.writeHead(404, head).end("no relay"); return; }
	if (path === "/net/resolve") { if (relay) relay.resolve(req, res, head); else res.writeHead(404, head).end("no relay"); return; }
	if (path === "/healthz") { res.writeHead(200, { ...head, "Content-Type": "text/plain" }).end("ok"); return; }
	if (!st?.isFile()) { res.writeHead(404, head).end("not found"); return; }
	// The image and the SDK's files change only with a redeploy: let browsers and the CDN keep them,
	// revalidated by ETag. The page itself is always revalidated.
	const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
	head.ETag = etag;
	if (file === image || path.startsWith("/sdk/")) head["Cache-Control"] = "public, max-age=3600";
	if (req.headers["if-none-match"] === etag && !req.headers.range) { res.writeHead(304, head).end(); return; }
	head["Content-Type"] = types[extname(file)] ?? "application/octet-stream";
	if (path.startsWith("/sdk/") && !req.headers.range) {   // the SDK with undash's patch (lib/sdk-patch.mjs)
		const rel = path.slice(5);
		if (!patched.has(rel)) patched.set(rel, patchSdk(rel, readFileSync(file, "utf8")));
		const text = patched.get(rel);
		if (text !== null) { const body = Buffer.from(text); res.writeHead(200, { ...head, "Content-Length": body.length, ETag: `"p2-${etag.slice(1)}` }).end(req.method === "HEAD" ? undefined : body); return; }
	}
	let start = 0, end = st.size - 1, code = 200;
	const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
	if (m && (m[1] || m[2])) {
		if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
		else start = Math.max(0, st.size - Number(m[2]));
		if (start > end) { res.writeHead(416, { ...head, "Content-Range": `bytes */${st.size}` }).end(); return; }
		code = 206;
		head["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
	}
	head["Content-Length"] = end - start + 1;
	res.writeHead(code, head);
	if (req.method === "HEAD") { res.end(); return; }
	createReadStream(file, { start, end }).pipe(res);
});
// Slow or stuck clients must not hold the server's sockets.
server.headersTimeout = 15000; server.requestTimeout = 120000; server.maxHeadersCount = 64;
process.on("uncaughtException", (e) => console.error("undash: error", e?.stack ?? e));   // one bad request or socket does not end the site
server.on("upgrade", (req, socket, head) => {
	if (relay && new URL(req.url, "http://x").pathname === "/wisp/") relay.upgrade(req, socket, head);
	else socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
});
server.listen(port, host, () => console.log(`undash: http://${host}:${port}/  (image: ${process.env.AGL_IMAGE_URL ? imageUrl : image}; AGL gets ${guest.cpus ?? "up to 4"} CPU(s), ${guest.memory ?? 2048} MiB${guest.disk ? `, a ${guest.disk} GiB disk` : ""})`));
