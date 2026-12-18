# Contributing to undash

Thanks for wanting to help. undash runs Automotive Grade Linux (AGL) in a browser tab so that people can try it, learn it and show their own images without flashing a board. Fixes, docs, new image recipes and bug reports are all useful.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to help

- **Report a bug.** Use the bug report form. The console log from the page is the most useful thing you can attach.
- **Tell us about an AGL image.** If your own image boots, or does not, open an "AGL image report": it helps the next person.
- **Improve the docs.** If a step in [`docs/`](docs/) confused you, it will confuse someone else. Small fixes are welcome.
- **Send code.** See below.

Not sure whether something is worth doing? Open an issue first and ask.

## Set up

You need Node.js 24.20 or newer and a recent Chrome, Edge or Firefox.

```sh
git clone https://github.com/mukhayyar/undash.git
cd undash
npm install
npm run serve        # then open the address it prints
```

The first start downloads an AGL image. [`docs/localhost.md`](docs/localhost.md) has the details, including how to set CPUs, memory and storage, and [`docs/your-image.md`](docs/your-image.md) shows how to run an image you built yourself.

## Where things live

| Path | What it is |
| --- | --- |
| `web/` | The page: boot, console, devices panel, driving simulator |
| `web/guest/` | Scripts and small programs that run inside AGL |
| `guest-src/drive/` | Go source of the signal feed (KUKSA and CAN) |
| `net/` | The internet relay the guest's network goes through |
| `serve.mjs`, `bin/` | The local server and the `undash` command |
| `image/`, `kernel/` | How images and the kernel variant are prepared |
| `docs/` | Guides |

[`docs/how-it-works.md`](docs/how-it-works.md) explains how the pieces fit.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Keep the change focused: one fix or one feature per pull request.
3. Check it:
   ```sh
   npm run check                 # checks the installation
   node --check web/main.js      # syntax check, for each JavaScript file you edited
   ```
   Then boot AGL in the browser and try the thing you changed. If you touched the Go feed, run `go test ./...` in `guest-src/drive/` and rebuild it as its README describes.
4. Update the docs when behaviour changes.
5. Open a pull request and fill in the template. Say what you tested and on which image (Qt, Flutter or App Market), and what you could not test.

### Style

- Plain JavaScript modules, no build step for the page. Match the code around you.
- Explain *why* in comments when it is not obvious; the code already says what.
- Write commit messages that say what changed for the person using it.

### Please be careful with

- **The relay (`net/`).** It is a proxy that runs on someone's server. Do not widen what it can reach (private addresses, new ports, mail ports) without discussing it in an issue first.
- **Large files.** Images, kernels and build outputs do not belong in the repository.
- **Secrets.** Never commit tokens, keys or `.env` files.

## Security problems

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md).

## Changes to AGL itself

undash is not an official Automotive Grade Linux product. AGL is built with the Yocto Project, and changes to AGL (layers, recipes, apps) go through the project's own review at [gerrit.automotivelinux.org](https://gerrit.automotivelinux.org/gerrit/admin/repos). The [AGL documentation](https://docs.automotivelinux.org/) explains how to build and contribute.

## Licence

undash is released under the [MIT License](LICENSE). By contributing you agree that your contribution is licensed the same way.
