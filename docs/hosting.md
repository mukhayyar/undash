# Put it on a website

The page is static files (18 MB with the unkernel SDK). The image is one large file that the browser
reads in pieces as the guest needs them. So a deployment has two parts: **somewhere to put the
image**, and **somewhere to serve the page**. Nothing runs on a server.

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
