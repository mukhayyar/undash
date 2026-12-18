#!/usr/bin/env node
// undash: run an Automotive Grade Linux image in a browser tab, on unkernel.
//   undash prepare IMAGE [-o OUT.ext4] [--erofs OUT.erofs] [--id NAME]
//   undash check   IMAGE [--timeout 300] [--screenshot OUT.png] [--shell]
//   undash serve   IMAGE [--port 8080] [--host 127.0.0.1]
//   undash export  DIR --image-url URL
// IMAGE for prepare: an AGL aarch64 root file system as .ext4, .ext4.xz/.zst/.gz, or a .wic disk
// image (also compressed) whose largest Linux partition is the root file system.
import { spawnSync } from "node:child_process";
import { closeSync, cpSync, createWriteStream, existsSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { patchSdk, patchedFiles } from "../lib/sdk-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, args = [];
for (let i = 0; i < rest.length; i++) {
	const a = rest[i];
	if (a === "--shell") flags.shell = true;
	else if (a === "--net") flags.net = true;
	else if (a === "-o") flags.out = rest[++i];
	else if (a.startsWith("--")) flags[a.slice(2)] = rest[++i];
	else args.push(a);
}
const die = (msg) => { console.error(`undash: ${msg}`); process.exit(2); };
const run = (bin, argv, opts = {}) => {
	const r = spawnSync(bin, argv, { stdio: "inherit", ...opts });
	if (r.error) die(`${bin}: ${r.error.message}`);
	if (r.status !== 0) die(`${bin} ${argv.join(" ")} failed (exit ${r.status})`);
};
const usage = () => {
	console.log(`undash: run an Automotive Grade Linux image in a browser tab

  undash prepare IMAGE [-o OUT.ext4] [--erofs OUT.erofs] [--id NAME]
      Turn AGL's aarch64 root file system (.ext4, .wic; .xz/.zst/.gz) into an image unkernel boots.
      --erofs also packs a compressed erofs (smaller and faster to stream; needs sudo and Docker).
  undash check IMAGE [--timeout 300] [--screenshot OUT.png] [--shell]
      Boot it headless in Node, wait for systemd, list failed units. Exit 0 when the system is
      "running", 1 when "degraded" or it did not come up. --shell: no systemd, only a shell.
  undash serve IMAGE [--port 8080] [--host 127.0.0.1] [--net] [--cpus N] [--memory MiB] [--disk GiB]
      --cpus, --memory and --disk set what AGL gets in the browser (defaults: up to 4 CPUs,
      2048 MiB, no disk). A disk is kept in the browser's storage and gives room for installs.
      Serve the page with this image at http://HOST:PORT/. --net gives the guest internet
      access through a relay in this server (public addresses, web and DNS ports only).
  undash export DIR --image-url URL [--images NAME=URL,NAME=URL] [--relay wss://HOST/wisp/]
      Write the page as static files for any web host; the image stays at URL (see docs/hosting.md).`);
};

/** Decompress by extension into `out`, or return the path unchanged. */
function decompressed(src, out) {
	const tools = { ".xz": ["xz", ["-dc", "-T0"]], ".zst": ["zstd", ["-dc"]], ".gz": ["gzip", ["-dc"]] };
	const ext = Object.keys(tools).find((e) => src.endsWith(e));
	if (!ext) return src;
	console.log(`undash: decompressing ${basename(src)}`);
	const fd = openSync(out, "w");
	const [bin, argv] = tools[ext];
	const r = spawnSync(bin, [...argv, src], { stdio: ["ignore", fd, "inherit"] });
	closeSync(fd);
	if (r.status !== 0) die(`${bin} failed on ${src}`);
	return out;
}

/** The byte range of the root file system in a disk image, or null for a bare file system. */
function rootPartition(file) {
	const fd = openSync(file, "r");
	const rd = (off, len) => { const b = Buffer.alloc(len); readSync(fd, b, 0, len, off); return b; };
	try {
		if (rd(1080, 2).readUInt16LE(0) === 0xef53) return null;   // ext2/3/4 superblock magic: no partition table
		const mbr = rd(0, 512);
		if (mbr.readUInt16LE(510) !== 0xaa55) die(`${file} is neither an ext4 file system nor a partitioned disk image`);
		const parts = [];
		if (rd(512, 8).toString("latin1") === "EFI PART") {
			const h = rd(512, 92);
			const first = Number(h.readBigUInt64LE(72)), count = h.readUInt32LE(80), size = h.readUInt32LE(84);
			for (let i = 0; i < count; i++) {
				const e = rd(first * 512 + i * size, size);
				if (e.subarray(0, 16).every((x) => x === 0)) continue;
				const start = Number(e.readBigUInt64LE(32)), end = Number(e.readBigUInt64LE(40));
				parts.push({ start: start * 512, size: (end - start + 1) * 512 });
			}
		} else {
			for (let i = 0; i < 4; i++) {
				const e = mbr.subarray(446 + i * 16, 462 + i * 16);
				if (e[4] === 0) continue;
				parts.push({ start: e.readUInt32LE(8) * 512, size: e.readUInt32LE(12) * 512 });
			}
		}
		const ext = parts.filter((p) => rd(p.start + 1080, 2).readUInt16LE(0) === 0xef53).sort((a, b) => b.size - a.size);
		if (!ext.length) die(`${file}: no ext4 partition found (${parts.length} partition(s))`);
		return ext[0];
	} finally { closeSync(fd); }
}

async function prepare() {
	const src = args[0] ? resolve(args[0]) : die("prepare: which image?");
	if (!existsSync(src)) die(`${src}: no such file`);
	const out = resolve(flags.out ?? basename(src).replace(/\.(xz|zst|gz)$/, "").replace(/\.(ext4|wic|img)$/, "") + ".undash.ext4");
	if (out === src) die("the output would overwrite the input; pass -o");
	const raw = decompressed(src, out);
	const part = rootPartition(raw);
	if (part) {
		console.log(`undash: disk image; root file system at byte ${part.start}, ${(part.size / 2 ** 20).toFixed(0)} MiB`);
		const tmp = `${out}.part`;
		run("dd", [`if=${raw}`, `of=${tmp}`, "bs=1M", "iflag=skip_bytes,count_bytes", `skip=${part.start}`, `count=${part.size}`, "status=none"]);
		run("mv", [tmp, out]);
	} else if (raw !== out) run("cp", ["--sparse=always", raw, out]);
	const id = flags.id ?? `agl-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
	run(join(root, "image", "convert.sh"), [out, join(root, "image", "overlay"), id]);
	console.log(`undash: ${out} is ready (${(statSync(out).size / 2 ** 20).toFixed(0)} MiB). Next: undash check ${out}`);
	if (flags.erofs) {
		run(join(root, "image", "build-erofs.sh"), [out, resolve(flags.erofs)]);
		console.log(`undash: ${resolve(flags.erofs)} is the image to host and serve.`);
	}
}

/** RGBA to a PNG file (no dependencies). */
function writePng(file, { width, height, data }) {
	const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
	const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
	const chunk = (type, body) => { const b = Buffer.alloc(12 + body.length); b.writeUInt32BE(body.length, 0); b.write(type, 4, "latin1"); body.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + body.length)), 8 + body.length); return b; };
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
	const rows = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(rows, y * (width * 4 + 1) + 1);
	writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
}

async function check() {
	const image = args[0] ? resolve(args[0]) : die("check: which image?");
	if (!existsSync(image)) die(`${image}: no such file`);
	const { createKernel } = await import("unkernel");
	const deadline = Date.now() + Number(flags.timeout ?? 300) * 1000;
	const log = flags.log ? createWriteStream(resolve(flags.log)) : null;
	const t0 = Date.now();
	const vm = await createKernel({
		distro: image,
		kernel: flags.kernel ? resolve(flags.kernel) : undefined,   // default: the unkernel package's
		cmdline: `console=hvc0 rdinit=/init kw.user=root${flags.shell ? "" : " agl.init=systemd"}`,
		memoryMiB: Number(flags.mem ?? 2048),
		display: { width: 1080, height: 1920 },
		gpu: true,
		log: (m) => log?.write(`${m}\n`),
	});
	vm.onOutput((b) => log?.write(b));
	const sh = async (script, timeout = 60_000) => (await vm.exec("sh", ["-c", script], { user: "root", timeout })).stdout.trim();
	let state = "no answer", failed = "", release = "";
	try {
		// The terminal server starts with basic.target: retry until it answers.
		for (;;) {
			try { release = await sh(". /etc/os-release; echo \"$PRETTY_NAME\"", 20_000); break; }
			catch (e) { if (Date.now() > deadline) throw new Error(`the guest's terminal server did not answer: ${e.message}`); }
		}
		console.log(`undash: ${release || "the guest"} answers after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
		if (flags.shell) state = "running";
		else {
			for (;;) {
				state = await sh("systemctl is-system-running || true");
				if (!["initializing", "starting", ""].includes(state) || Date.now() > deadline) break;
				await new Promise((r) => setTimeout(r, 3000));
			}
			failed = await sh("systemctl --failed --plain --no-legend --no-pager | awk '{print $1}'");
			const units = await sh("for u in agl-compositor homescreen launcher; do printf '%s=%s ' $u \"$(systemctl is-active $u)\"; done");
			console.log(`undash: system is ${state} after ${((Date.now() - t0) / 1000).toFixed(0)} s; ${units}`);
			if (failed) console.log(`undash: failed units:\n${failed.split("\n").map((u) => `  ${u}`).join("\n")}`);
		}
		if (flags.screenshot) {
			if (!flags.shell) await new Promise((r) => setTimeout(r, Number(flags.settle ?? 45) * 1000));   // let the homescreen draw
			const frame = vm.frame();
			if (frame) { writePng(resolve(flags.screenshot), frame); console.log(`undash: screenshot ${resolve(flags.screenshot)} (${frame.width}x${frame.height})`); }
			else console.log("undash: no screenshot: nothing has drawn on the display");
		}
	} catch (e) {
		console.error(`undash: ${e.message}`);
		state = "failed";
	}
	vm.stop();
	log?.end();
	process.exit(state === "running" ? 0 : 1);
}

function serve() {
	const image = args[0] ? resolve(args[0]) : die("serve: which image?");
	if (!existsSync(image)) die(`${image}: no such file`);
	const argv = [join(root, "serve.mjs"), "--image", image];
	if (flags.port) argv.push("--port", flags.port);
	if (flags.host) argv.push("--host", flags.host);
	if (rest.includes("--net")) argv.push("--net");
	if (flags.kernel) argv.push("--kernel", resolve(flags.kernel));
	for (const f of ["cpus", "memory", "disk"]) if (flags[f] !== undefined) argv.push(`--${f}`, flags[f]);
	run(process.execPath, argv);
}

/** The page as plain files: web/, the unkernel SDK under sdk/, config.js, and a _headers file. */
function exportSite() {
	const dir = args[0] ? resolve(args[0]) : die("export: which directory?");
	const url = flags["image-url"] ?? die("export: --image-url URL (where the image is hosted) is required");
	const sdk = join(root, "node_modules", "unkernel", "dist");
	if (!existsSync(sdk)) die("the unkernel package is not installed: run npm install");
	mkdirSync(dir, { recursive: true });
	cpSync(join(root, "web"), dir, { recursive: true });
	cpSync(sdk, join(dir, "sdk"), { recursive: true });
	mkdirSync(join(dir, "vendor", "maplibre"), { recursive: true });
	for (const f of ["maplibre-gl.js", "maplibre-gl.css"]) cpSync(join(root, "node_modules", "maplibre-gl", "dist", f), join(dir, "vendor", "maplibre", f));
	// --images qt=URL,flutter=URL adds the page's switch between several images.
	const images = Object.fromEntries((flags.images ?? "").split(",").filter(Boolean).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
	// --relay wss://host/wisp/ : an internet relay for the guest (a server running "serve.mjs --net").
	writeFileSync(join(dir, "config.js"), `export default ${JSON.stringify({ image: url, images, kernel: flags["kernel-url"] ?? null, net: flags.relay ?? null })};\n`);
	for (const rel of patchedFiles) {   // the SDK with undash's ping hook (lib/sdk-patch.mjs)
		const text = patchSdk(rel, readFileSync(join(sdk, rel), "utf8"));
		if (text !== null) writeFileSync(join(dir, "sdk", rel), text);
	}
	// Read by Cloudflare Pages and Netlify; on other hosts set these two headers yourself.
	writeFileSync(join(dir, "_headers"), "/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n");
	console.log(`undash: wrote ${dir} (page, SDK, config.js for ${url}, _headers)`);
}

if (cmd === "prepare") await prepare();
else if (cmd === "export") exportSite();
else if (cmd === "check") await check();
else if (cmd === "serve") serve();
else { usage(); process.exit(cmd && cmd !== "help" && cmd !== "--help" ? 2 : 0); }
