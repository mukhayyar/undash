# Security Policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

1. Go to the [Security tab](https://github.com/mukhayyar/undash/security/advisories/new) of this repository and choose **Report a vulnerability**.
2. Describe what you found, how to reproduce it, and what an attacker could do with it.

If that form is not available to you, contact the maintainer through the details on [github.com/mukhayyar](https://github.com/mukhayyar) and say only that you have a security report; details can follow privately.

You can expect a first reply within 7 days. Once a fix is ready you will be told, and you will be credited in the advisory unless you prefer otherwise. Please give a reasonable time to fix the problem before you publish it.

## Supported versions

Only the latest commit on `main` is supported, along with the live demo built from it. There are no maintained older releases.

## What is in scope

undash runs Linux inside the visitor's own browser tab, so the guest system is a sandbox on the visitor's machine. The parts that run on a server are the ones that matter most:

- **The internet relay (`net/relay.mjs`).** It forwards the guest's network traffic. A report is in scope if a visitor can use it to reach private or internal addresses, the host itself, cloud metadata addresses or blocked ports, to get around the origin check, or to exceed the connection and data limits.
- **The file server (`serve.mjs`).** Path traversal, crashes from crafted requests, or serving files outside the web directory.
- **The page (`web/`).** Script injection or anything that lets one visitor affect another.
- **The container and deploy files** (`Dockerfile`, `docker-compose.yml`, `deploy/`), if their defaults expose more than they should.

[`docs/hosting.md`](docs/hosting.md) describes what a visitor is meant to be able to reach, and what not.

## What is out of scope

- Getting root inside the AGL guest. The demo images give you a root shell on purpose; that system lives in your own browser tab.
- Vulnerabilities in AGL, the Linux kernel, unkernel or other upstream projects. Please report those to the project concerned. If undash's configuration makes one of them worse, that part is in scope.
- Denial of service by sending a very large amount of traffic.
- Problems that need a visitor to change their own browser's security settings.

## Testing rules

- Test against your own copy (`npm run serve`) whenever you can.
- If you test the live demo, keep it light: no load testing, no attempts to reach other people's systems through the relay, and stop as soon as you have shown the problem.
- Do not access, change or delete data that is not yours.
