# The driving simulator

The page's **Simulator** tab drives a car on a real street map and tells AGL about it, so the
dashboards move: speed, engine speed, gear, indicators, fuel and range, cabin and outside
temperature, tyre pressures, child locks and the car's position. It is also a working example of
how a value gets from a car's CAN bus to an app on the screen.

## Using it

| | |
| --- | --- |
| **Auto drive** | the car follows the streets of the map by itself: it keeps a speed that suits the road, slows for bends and indicates before it turns. **Choose a destination** shows the map from above: click a place and the car takes the quickest way there along the roads; in the driving view a click on the map does the same |
| **Drive it yourself** | arrow keys or W A S D (on a touch screen: the buttons on the map). Hold brake at a standstill to reverse. Q and E indicate, H is the hazard lights, R puts the car back on the nearest road |
| **Parked** | engine off; nothing is sent to AGL |
| **Start in** | Jakarta, Tokyo, Berlin, San Francisco, London or Yokohama. The car starts on the nearest road |
| **Refuel** | the car stops (Auto drive pulls up by itself) and the tank fills; the dashboard's fuel gauge and range follow. An empty tank stops the engine |
| **Puncture the front left tyre** | its pressure falls on AGL's Home page; press again to repair |
| **Child lock** | the two rear-door locks on AGL's Home page |
| **Outside** | the outside temperature |

It works in the other direction too. Open the **HVAC** page in AGL and set a temperature and the
fan: the simulator reads what you set and its cabin temperature moves towards it, faster with more
fan, and below the outside temperature only with the A/C on. AGL's Home page shows the result as
"Inside".

AGL's **Navigation** app opens at the place the simulator's car is in (undash keeps
`/etc/naviconfig.ini` at the car's position). The app has no input for a live position: in AGL it
is the navigation app that *produces* the position signals, so its marker does not follow the car.

## How a value reaches the dashboard

There are two paths, and the tab lets you choose. The second is the one a real car uses.

```
 the page (car model)                 4 lines of JSON a second
        │
        ▼
 drive.py, inside AGL  ───────────────────────────────┐  "Straight to the signal broker"
        │  "As CAN frames"                            │
        ▼                                             │
 can0 (a virtual CAN bus)                             │
        │  frames encoded with /usr/share/dbc/agl-vcar.dbc
        ▼                                             │
 kuksa-can-provider                                   │
        │  decodes with the same DBC, maps signals    │
        │  to VSS names (dbc2vss in /usr/share/vss/vss.json)
        ▼                                             ▼
 KUKSA databroker  (gRPC, 127.0.0.1:55555, every signal by its VSS name)
        │
        ▼
 the dashboard (subscribes to the names it shows)
```

- **DBC** is the file format that says how values are packed into CAN frames: which frame id, which
  bits, what scale. AGL ships one for its virtual car, `agl-vcar.dbc`. Speed is the signal
  `PT_VehicleSpeed` in the frame `Vehicle_Status_1`.
- **VSS** (the COVESA Vehicle Signal Specification) gives every value a name that does not depend on
  the car: `Vehicle.Speed`, `Vehicle.Powertrain.CombustionEngine.Speed`.
- **kuksa-can-provider** joins the two: `vss.json` has, for each VSS name, a `dbc2vss` entry naming
  the DBC signal it comes from.
- **KUKSA databroker** holds the current value of every signal. Apps subscribe; providers write.
  Each needs a token that says what it may do (`/etc/xdg/AGL/*/`*.token).

Watch it happen, in the page's console while the car drives through CAN:

```sh
candump can0                                   # the raw frames
journalctl -fu kuksa-can-provider              # the provider, counting what it forwards
grep -n PT_VehicleSpeed /usr/share/dbc/agl-vcar.dbc
```

The signals the DBC does not carry (fuel, range, temperatures, tyre pressures, position) go to the
broker directly in both modes.

## The same thing by hand

`drive.py` is an ordinary script; the page copies it to `/run/undash/drive.py`. Without the page:

```sh
python3 -u /run/undash/drive.py --demo             # drives a loop on its own
python3 -u /run/undash/drive.py --demo --via can   # the same, as CAN frames
echo '{"speed": 88, "rpm": 3000, "gear": 4, "fuel": 40}' | python3 -u /run/undash/drive.py
```

It is in the repository as [`web/guest/drive.py`](../web/guest/drive.py): about 200 lines, the
shortest complete example here of writing vehicle signals from your own program.

## WiFi and CAN need undash's kernel

The CAN path needs a kernel with CAN, and the **Devices** tab's WiFi row needs simulated WiFi
radios. unkernel's stock kernel has neither. [`kernel/`](../kernel) builds a variant that has both
(`mac80211_hwsim`, `vcan` and the CAN protocols); the live site uses it. See
[Run your own AGL image](your-image.md#a-kernel-with-wifi-and-can).

## What it is not

The car model is a simple one (one car, no traffic, no collisions), and the roads come from the
map's own tiles, so a road may end where a tile has not loaded yet; the car then stops and waits.
Map: [MapLibre GL JS](https://maplibre.org/) with tiles from [OpenFreeMap](https://openfreemap.org/),
data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
