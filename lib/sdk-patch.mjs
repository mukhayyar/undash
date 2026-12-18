// A patch to the unkernel SDK's files as they are served. It changes the Wisp network backend in
// two places, both for ICMP echo (ping) from the guest:
//
// - a `ping` method, the hook unkernel's network stack offers for echo beyond the gateway
//   (js/core/net.ts: "neither built-in backend has ping"): an echo request from the guest asks
//   this site's /net/ping, which sends one real ICMP echo;
// - `lookup` asks this site's /net/resolve for a name's real address first. The backend's own
//   lookup gives every name a stand-in address (198.18.x.x) that it maps back to the name when
//   the guest connects, which works for TCP and not for ping. Its code stays as the fallback
//   (the method __kwFake), used when the site has no /net/resolve or the name has no address.
//
// The anchors are exact text of unkernel 0.3.0-261211; another version that lacks them is served
// unpatched (ping then answers "administratively prohibited", everything else works).
const site = "self.location.origin";
const PING = `ping(h,ms){return fetch(new URL('/net/ping?host='+encodeURIComponent(h),${site}),{signal:AbortSignal.timeout(ms)}).then(r=>r.ok?r.json():null).then(j=>!!(j&&j.alive)).catch(()=>false)},`;
const resolve = (n) => `return fetch(new URL('/net/resolve?name='+encodeURIComponent(${n}),${site}),{signal:AbortSignal.timeout(6000)}).then(r=>r.ok?r.json():null).then(j=>j&&j.ip?[j.ip]:this.__kwFake(${n})).catch(()=>this.__kwFake(${n}))},__kwFake(${n}){`;
const anchors = {
	// the kernel's Web Worker, inlined and minified in web.mjs: [anchor, the lookup's parameter]
	"web.mjs": ["lookup(e){if(Vt(e))return Promise.resolve([e]);if(t.lookup)return t.lookup(e);", "e"],
	// the same backend for a kernel on the page's own thread
	"_chunks/core.mjs": ["lookup(name) {\n\t\t\tif (isIPv4(name)) return Promise.resolve([name]);\n\t\t\tif (opts.lookup) return opts.lookup(name);", "name"],
};

/** The file's text with the patch, or null when `rel` (a path under the SDK's dist/) is not patched. */
export function patchSdk(rel, text) {
	if (!anchors[rel]) return null;
	const [anchor, param] = anchors[rel];
	const at = text.indexOf(anchor);
	if (at < 0 || text.indexOf(anchor, at + 1) >= 0) return null;   // absent or ambiguous: leave it alone
	return text.slice(0, at) + PING + anchor + resolve(param) + text.slice(at + anchor.length);
}
export const patchedFiles = Object.keys(anchors);
