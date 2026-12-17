// Static server for undash: cross-origin isolation (SharedArrayBuffer: several CPUs, zero-copy
// frames), the SDK's files, and the image either from a URL (AGL_IMAGE_URL: object storage with
// CORS and Range) or from a local file with Range requests (--image, for development).
//   node serve.mjs [--port 8080] [--image path/to/agl.erofs]
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", process.env.PORT ?? 8080));
const host = arg("--host", process.env.HOST ?? "127.0.0.1");
const image = resolve(arg("--image", process.env.AGL_IMAGE ?? join(root, "image", "agl.erofs")));
const imageUrl = process.env.AGL_IMAGE_URL || "/distros/agl.img";
const mounts = [
	["/sdk/", join(root, "node_modules", "unkernel", "dist")],
	["/", join(root, "web")],
];
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
	".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };

function locate(path) {
	if (path === "/distros/agl.img") return image;
	for (const [prefix, dir] of mounts) {
		if (!path.startsWith(prefix)) continue;
		const rel = normalize(path.slice(prefix.length) || "index.html");
		if (rel.startsWith("..")) return null;
		return join(dir, rel);
	}
	return null;
}

createServer((req, res) => {
	const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
	const file = locate(path);
	let st;
	try { st = file && statSync(file); } catch {}
	const head = {
		"Cross-Origin-Opener-Policy": "same-origin",
		"Cross-Origin-Embedder-Policy": "require-corp",
		"Cross-Origin-Resource-Policy": "same-origin",
		"Accept-Ranges": "bytes",
		"Cache-Control": "no-cache",
	};
	if (path === "/config.js") {
		res.writeHead(200, { ...head, "Content-Type": "text/javascript" }).end(`export default ${JSON.stringify({ image: imageUrl })};\n`);
		return;
	}
	if (path === "/healthz") { res.writeHead(200, { ...head, "Content-Type": "text/plain" }).end("ok"); return; }
	if (!st?.isFile()) { res.writeHead(404, head).end("not found"); return; }
	// The image and the SDK's files change only with a redeploy: let browsers and the CDN keep them,
	// revalidated by ETag. The page itself is always revalidated.
	const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
	head.ETag = etag;
	if (file === image || path.startsWith("/sdk/")) head["Cache-Control"] = "public, max-age=3600";
	if (req.headers["if-none-match"] === etag && !req.headers.range) { res.writeHead(304, head).end(); return; }
	head["Content-Type"] = types[extname(file)] ?? "application/octet-stream";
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
}).listen(port, host, () => console.log(`undash: http://${host}:${port}/  (image: ${process.env.AGL_IMAGE_URL ? imageUrl : image})`));
