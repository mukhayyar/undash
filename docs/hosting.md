# Put it on a website

The page is static files (18 MB with the unkernel SDK). The image is one large file that the browser
reads in pieces as the guest needs them. So a deployment has two parts: **somewhere to put the
image**, and **somewhere to serve the page**. AGL itself runs in the visitor's tab; the only thing
a server can add is the optional internet relay below.

`undash` below stands for `node bin/undash.mjs` in a checkout of this repository.

## What the hosts must do

| | Requirement | Why |
| --- | --- | --- |
| Page | HTTPS (or `localhost`) | browsers require it for the features below |
| Page | `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` | "cross-origin isolation": without it the guest gets one CPU instead of up to four |
| Page | served at the root of a host name (`https://agl.example.org/`, not `/agl/`) | the page loads `/sdk/...` and `/config.js` |
| Image | HTTP `Range` requests | the image is read lazily: a boot to the homescreen fetched 275 MiB of 1.1 GiB, in about 415 requests |
| Image | CORS for the page's origin, when the image is on another host | see the rule below |

## 1. Host the image

Use the erofs form (`undash prepare IMAGE --erofs agl.erofs`): a fifth of the size.

Any object storage or web server with Range and CORS works. With **Cloudflare R2** (no charge for
download traffic; each range request counts as one Class B operation):

1. Create a bucket, and give it a public custom domain (bucket → Settings → Custom Domains), e.g.
   `agl-img.example.org`.
2. Set its CORS policy (bucket → Settings → CORS policy):

   ```json
   [{
     "AllowedOrigins": ["https://agl.example.org"],
     "AllowedMethods": ["GET", "HEAD"],
     "AllowedHeaders": ["range", "if-match", "if-none-match", "if-range"],
     "ExposeHeaders": ["Content-Range", "Content-Length", "ETag", "Accept-Ranges"],
     "MaxAgeSeconds": 86400
   }]
   ```

3. Upload, with an R2 API token's S3 credentials:

   ```sh
   R2_ENDPOINT=https://<account id>.r2.cloudflarestorage.com R2_ACCESS_KEY=... R2_SECRET_KEY=... \
     node deploy/r2-put.mjs <bucket> agl.erofs distros/agl-<version>.erofs --if-changed
   ```

Give each image a new name (a version or a hash) instead of overwriting: browsers and CDNs cache
ranges, and a guest reading two versions of one file system will not boot.

Check it the way the browser will ask (expect `206`, `content-range`, and your origin echoed):

```sh
curl -sD- -o /dev/null -H 'Origin: https://agl.example.org' -H 'Range: bytes=1024-2047' \
  https://agl-img.example.org/distros/agl-<version>.erofs
```

## 2. Serve the page

### Static files, on any host

```sh
undash export site --image-url https://agl-img.example.org/distros/agl-<version>.erofs
```

`site/` holds the page, the SDK and a `config.js` naming the image. Upload it to any static host and
make the host send the two headers above. `site/_headers` already says so in the format Cloudflare
Pages and Netlify read (not tried on those two; the export itself is tested with a plain static
server sending the two headers). For nginx:

```nginx
add_header Cross-Origin-Opener-Policy same-origin always;
add_header Cross-Origin-Embedder-Policy require-corp always;
```

### Docker, behind Traefik

This is how <https://agl.mukhayyar.my.id> runs: a 256 MB container that serves the page; the image
comes from R2.

```sh
cat > .env <<'END'
UNDASH_HOST=agl.example.org
AGL_IMAGE_URL=https://agl-img.example.org/distros/agl-<version>.erofs
# optional: several images, with a switch on the page (?demo=NAME)
# AGL_IMAGES=qt=https://agl-img.example.org/distros/agl-qt.erofs,flutter=https://agl-img.example.org/distros/agl-flutter.erofs
# optional: internet for the guest, see below
# UNDASH_NET=1
END
docker compose up -d --build
```

`docker-compose.yml` assumes a Traefik proxy on an external Docker network named `coolify` with a
certificate resolver named `letsencrypt` (a [Coolify](https://coolify.io) host has both); rename
them for your proxy. Create the DNS record for the host name **before** starting, or the first
certificate request fails and Traefik waits before it tries again.

### Node, behind your own TLS proxy

```sh
AGL_IMAGE_URL=https://agl-img.example.org/distros/agl-<version>.erofs HOST=127.0.0.1 PORT=8080 node serve.mjs
```

`serve.mjs` sends the headers itself. Without `AGL_IMAGE_URL` it serves a local image file
(`--image FILE`) with Range support, which is fine for a LAN demo and too heavy for a public one.

## Internet for the guest (optional)

Off by default. With it, AGL in the visitor's tab gets a network: `ping`, `curl`, DNS.

```sh
UNDASH_NET=1 UNDASH_ORIGINS=https://agl.example.org AGL_IMAGE_URL=... node serve.mjs    # or: UNDASH_NET=1 in .env for Docker
```

This runs a relay inside the page's server (`/wisp/`, a WebSocket; `/net/ping`). **It is a proxy on
your server's address**: whatever a visitor's guest connects to, the destination sees your server.
The limits it ships with, and the settings that change them:

| Limit | Default | Setting |
| --- | --- | --- |
| Who may connect | pages whose `Origin` is listed | `UNDASH_ORIGINS` (comma-separated; Docker sets it to the site) |
| Destinations | public addresses only: nothing private, loopback, link-local, carrier-NAT (Tailscale) or multicast, by name or address | not configurable |
| Destination ports | 53, 80, 443, 123, 8080, 8443 | `UNDASH_NET_PORTS` |
| Connections | 3 per visitor address, 40 in all | `UNDASH_NET_PER_CLIENT`, `UNDASH_NET_CLIENTS` |
| Streams per connection | 96 | `UNDASH_NET_STREAMS` |
| Data per connection | 2048 MiB, both directions | `UNDASH_NET_MIB` |
| Ping | 4 a second per visitor, public IPv4 only | |

`Origin` is sent by browsers and can be forged by other programs, so treat the relay as reachable by
anyone and keep the port list short. Do not add 25, 465 or 587 (mail). The reverse proxy in front
must pass WebSocket upgrades (Traefik and nginx with the usual `Upgrade` headers do), and must be on
a private address or the visitor's address cannot be told from the proxy's.

A static host (`undash export`) cannot run the relay; point the page at one running elsewhere with
`undash export ... --relay wss://relay.example.org/wisp/`, and list the static site's origin in that
server's `UNDASH_ORIGINS`. (Not tried: a relay on another host than the page.)

## Embedding in another page

```html
<iframe src="https://agl.example.org/" allow="cross-origin-isolated; fullscreen"
        style="width: 100%; aspect-ratio: 16 / 10; border: 0"></iframe>
```

A browser rule to know about: a frame is cross-origin isolated only when the page around it is too.
Inside an ordinary page the guest therefore boots on one CPU, which is slower. If that matters,
link to the page (or open it in a new tab) from a screenshot instead. Not tested: the embedded case.

For a link that shows something specific: `?init=shell` boots to a shell in seconds without the UI;
`?distro=URL` boots another image (its host must allow the page's origin); `?mem=3072`, `?cpus=2`.

## Before you publish an image

- **Licenses.** An AGL image contains GPL and LGPL software. Hosting it is distributing it, with the
  same duties as shipping it any other way (license texts, source on request). Yocto writes the
  manifests and the SPDX documents next to the image.
- **Secrets.** Everything in the image is downloadable by anyone, including keys, tokens and Wi-Fi
  passwords baked into a build. The demo's root account has no password; that is fine here because
  the guest runs in the visitor's own browser tab and has no network, and not fine for an image you
  also flash to hardware.
- **Size.** Visitors download a few hundred MiB on first use. Say so on the page that links to it.

## What a visitor can and cannot reach

AGL runs in the visitor's browser: its Linux, its root shell and its files are on their machine,
not on your server. Being root in that AGL gives nothing on the host. Your server does two things
only: it hands out static files, and (with `--net`) it relays the guest's internet traffic. The
relay is the part to keep tight, because it connects out from your server's address:

- **Where it may connect.** Public addresses only, on web and DNS ports (`UNDASH_NET_PORTS`). The
  name is resolved first and the resulting address is checked, so a public name that points at
  `127.0.0.1` or at a Docker network is refused too. The same check runs a second time at the
  socket itself, so a mistake in the first one still opens nothing.
- **Your own address.** Put the server's public addresses in `UNDASH_NET_DENY`
  (`UNDASH_NET_DENY=203.0.113.7`): otherwise a visitor could reach the other sites on the machine
  from the inside, where a proxy may trust the source.
- **Who may use it.** Pages of your site (`UNDASH_ORIGINS`). A program that is not a browser can
  forge that header, so the limits above never depend on it; what such a program gets is a slow
  proxy to public web sites, capped at 3 connections per address, 40 in all and 2 GiB each
  (`UNDASH_NET_PER_CLIENT`, `UNDASH_NET_CLIENTS`, `UNDASH_NET_MIB`). Lower them, or leave the relay
  off (`UNDASH_NET=0`), if that traffic from your address worries you.
- **The container.** It runs as an unprivileged user with no capabilities, a read-only file
  system, and CPU, memory and process limits (see `docker-compose.yml`).

Checked on 2026-12-18 against the live site with a hand-written client: loopback, Docker and VPN
addresses, the cloud metadata address, decimal and hexadecimal spellings of `127.0.0.1`, IPv6
forms, public names that resolve to private addresses, and ports 22 and 25 were all refused; path
traversal and malformed requests to the file server returned 400 or 404.
