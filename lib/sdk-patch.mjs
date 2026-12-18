// A patch to the unkernel SDK's files as they are served: the Wisp network backend gets a `ping`
// method, the hook unkernel's network stack offers for ICMP echo beyond the gateway (js/core/net.ts:
// "neither built-in backend has ping"). With it, an echo request from the guest (ping 1.1.1.1) asks
// this site's /net/ping, which sends one real ICMP echo. Without the relay, nothing changes.
// The anchors are exact text of unkernel 0.3.0-261211; another version that lacks them is served
// unpatched (ping then answers "administratively prohibited", everything else works).
const PING = "ping(h,ms){return fetch(new URL('/net/ping?host='+encodeURIComponent(h),self.location.origin),{signal:AbortSignal.timeout(ms)}).then(r=>r.ok?r.json():null).then(j=>!!(j&&j.alive)).catch(()=>false)},";
const anchors = {
	// the kernel's Web Worker, inlined and minified in web.mjs
	"web.mjs": "lookup(e){if(Vt(e))return Promise.resolve([e]);if(t.lookup)return t.lookup(e);",
	// the same backend for a kernel on the page's own thread
	"_chunks/core.mjs": "lookup(name) {\n\t\t\tif (isIPv4(name)) return Promise.resolve([name]);\n\t\t\tif (opts.lookup) return opts.lookup(name);",
};

/** The file's text with the patch, or null when `rel` (a path under the SDK's dist/) is not patched. */
export function patchSdk(rel, text) {
	const anchor = anchors[rel];
	if (!anchor) return null;
	const at = text.indexOf(anchor);
	if (at < 0 || text.indexOf(anchor, at + 1) >= 0) return null;   // absent or ambiguous: leave it alone
	return text.slice(0, at) + PING + text.slice(at);
}
export const patchedFiles = Object.keys(anchors);
