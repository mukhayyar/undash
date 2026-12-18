# Explore AGL

A tour of Automotive Grade Linux from the inside, for someone who has never touched it. Open the
demo (<https://agl.mukhayyar.my.id>, or [your own machine](localhost.md)), wait for the homescreen,
and type the commands into the console under the boot log. It is a root shell on the running
system. Nothing you do there is saved: reload the page and AGL is as it was.

Every command here was run on the Qt demo image of 2026-12-17 (AGL 22.91.0).

## 1. What am I running?

```sh
cat /etc/os-release        # Automotive Grade Linux 22.91.0 (walleye)
uname -a                   # the kernel is unkernel's, not AGL's: aarch64, in your browser tab
free -m                    # 2 GB of memory, a few hundred MB in use
```

AGL is a Linux distribution built with the Yocto Project. The image holds what a car's
infotainment computer would: no desktop, no package manager, one user interface.

## 2. Everything is a systemd service

```sh
systemctl list-units --type=service --state=running
```

The ones that make up what you see:

| Service | What it is |
| --- | --- |
| `agl-compositor` | the display server: a Wayland compositor that puts each app's window on the screen and decides which app is in front |
| `homescreen` | the bar at the top (Qt demo) |
| `launcher` | the grid of app icons |
| `applaunchd` | starts and tracks apps when the launcher asks |
| `kuksa-databroker` | the car's data: speed, temperatures, tyre pressures, as named signals |
| `agl-service-hvac`, `agl-service-radio`, `agl-service-audiomixer` | background services the apps talk to |
| `pipewire`, `wireplumber` | sound |
| `connman`, `bluetooth`, `ofono` | network, Bluetooth, telephony |

```sh
systemctl status agl-compositor homescreen launcher
journalctl -u homescreen -n 20        # an app's log
```

## 3. How an app is started

Apps are described by desktop files, and each runs as an instance of one systemd template:

```sh
ls /usr/share/applications                  # dashboard.desktop, hvac.desktop, ...
cat /usr/share/applications/hvac.desktop    # Name=HVAC, Exec=hvac, Icon=hvac
systemctl cat agl-app@hvac.service          # User=agl-driver, ExecStart=%i
```

Tap HVAC on the screen, then:

```sh
systemctl status agl-app@hvac.service       # active (running)
```

You can do what the launcher does from the shell:

```sh
systemctl start agl-app@dashboard.service   # the Dashboard app starts
systemctl stop  agl-app@dashboard.service
```

Apps run as the user `agl-driver`, not root, and can be given less than the rest of the system:

```sh
cat /usr/lib/systemd/system/agl-app@org.freedesktop.weston.wayland-terminal.service.d/no-network.conf
# PrivateNetwork=true: AGL starts its terminal app without any network.
```

(undash switches that one off, so that `ping` in the Weston Terminal app works; see
[How it works](how-it-works.md).)

## 4. The vehicle's data: KUKSA and VSS

A car's state is published as named signals from the
[Vehicle Signal Specification](https://covesa.global/vehicle-signal-specification/) (VSS):
`Vehicle.Speed`, `Vehicle.Cabin.HVAC.Station.Row1.Driver.Temperature`, and thousands more. AGL
runs the [Eclipse KUKSA](https://eclipse-kuksa.github.io/kuksa-website/) databroker to hold them.
Apps read and write signals instead of talking to the car's hardware.

Open the Dashboard app on the screen (it shows 0 KPH), then start the databroker's command line
with the Dashboard's own access token:

```sh
databroker-cli --server https://localhost:55555 --ca-cert /etc/kuksa-val/CA.pem \
  --token-file /etc/xdg/AGL/dashboard/dashboard.token
```

At its prompt:

```
get Vehicle.Speed
[get]  OK
Vehicle.Speed: 0.00 km/h

publish Vehicle.Speed 88
[publish]  OK  Error [Error { code: 403, reason: "forbidden", message: "Access was denied for Vehicle.Speed" }]

quit
```

Reading works; writing is refused. Each app has a token that says what it may do, and the
Dashboard may only read. A service that feeds data in holds a token that may write:

```sh
databroker-cli --server https://localhost:55555 --ca-cert /etc/kuksa-val/CA.pem \
  --token-file /etc/xdg/AGL/agl-vss-helper/agl-vss-helper.token
```

```
publish Vehicle.Speed 88
[publish]  OK

get Vehicle.Speed
Vehicle.Speed: 88.00 km/h
```

The value in the broker is now 88, and apps subscribed to the signal are told. (Whether the
Dashboard's needle follows was not checked when this page was written; look at the screen.) In a
real car a CAN bus feeds these signals through `kuksa-can-provider`; that service is off here,
because the kernel in the browser has no CAN bus.

```sh
ls /etc/xdg/AGL/*/*.token      # one token per app or service
```

## 5. The network

With the site's internet relay on (**Controls** → Internet says Connected):

```sh
ip addr show eth0              # 10.0.2.15, from DHCP
ping -c 3 1.1.1.1
curl -sI https://www.automotivelinux.org | head -1
ss -ltnp                       # who listens: the databroker on 55555, applaunchd on 50052, ...
```

AGL's services talk to each other over gRPC on those local ports.

## 6. The display

```sh
cat /etc/xdg/weston/weston.ini                 # the compositor's configuration
journalctl -u agl-compositor | grep -i renderer
```

`agl-compositor` is built on Weston's library. It adds a small protocol (`agl-shell`) through which
the homescreen says where the top bar goes and which app to bring to the front.

## Where to go next

- Switch to the **Flutter** demo (header, or **Controls** → System): the same services underneath,
  a different user interface.
- AGL's documentation, including its guides to the compositor and the application framework seen
  here: <https://docs.automotivelinux.org>.
- Build AGL yourself and boot your image in this page: [Run your own AGL image](your-image.md).
