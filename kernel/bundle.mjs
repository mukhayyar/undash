#!/usr/bin/env node
// Make the kernel file the page loads from the kernels kernel/build.sh built: the single-CPU
// kernel with unkernel's release initramfs, command line and data disk template (taken from the
// installed unkernel package, so they match the SDK), and the patch to the multi-CPU kernel.
//
//   node kernel/bundle.mjs [SRC_DIR] [-o OUT.wasm]     (defaults: work/unkernel, work/unkernel-agl.wasm)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const o = args.indexOf("-o");
const out = resolve(o >= 0 ? args.splice(o, 2)[1] : join(root, "work", "unkernel-agl.wasm"));
const src = resolve(args[0] ?? join(root, "work", "unkernel"));

const release = await WebAssembly.compile(readFileSync(join(root, "node_modules", "unkernel", "dist", "unkernel.wasm")));
const section = (name) => { const [s] = WebAssembly.Module.customSections(release, name); return s ? new Uint8Array(s) : null; };
const tmp = mkdtempSync(join(tmpdir(), "undash-bundle-"));
const initrd = section("unkernel.initrd"), cmdline = section("unkernel.cmdline"), datadisk = section("unkernel.datadisk");
if (!initrd) throw new Error("the installed unkernel package has no bundled initramfs");
writeFileSync(join(tmp, "base.cpio.gz"), initrd);
const cmd = [join(src, "kernel", "tools", "bundle.mjs"), join(src, "vendor/build/kernel/vmlinux32.wasm"), join(tmp, "base.cpio.gz"), "-o", out,
	"--smp", join(src, "vendor/build/kernel-smp/vmlinux32.wasm")];
if (cmdline) cmd.push("--cmdline", new TextDecoder().decode(cmdline));
if (datadisk) { writeFileSync(join(tmp, "kwdata.kwsparse.gz"), datadisk); cmd.push("--datadisk", join(tmp, "kwdata.kwsparse.gz")); }
execFileSync(process.execPath, cmd, { stdio: "inherit" });
console.log(`${out}: ${statSync(out).size} bytes`);
