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
| **Car** | five cars with their own engine, gearbox, weight, tank and tyres: a family sedan, a city hatchback, a diesel SUV, a sports coupé and an electric hatchback (no gears, charges instead of refuelling, wins energy back when it slows) |
| **Fuel is used** | as in a real car, or 20 (the default) or 100 times faster, so that the gauge moves while you watch |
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

### How fuel is worked out

The tank holds litres, not a percentage. Each moment the model works out the power the car needs
(rolling resistance and air drag at its speed, plus what speeding up takes for a car of its weight)
and burns fuel for it, with a little more for idling and none on the overrun (foot off the
accelerator, in gear). Below the map you see the litres left, the consumption now and on average
in L/100 km, and the range, which is the fuel left divided by what this trip has actually used,
as a real trip computer does. Hard acceleration and speed cost fuel; a steady 50 km/h is cheap.
Under 10 % the map says so; an empty tank stops the engine until you refuel. AGL's dashboard gets
the level and the range, on the fuel signals and on the traction-battery ones
(`Vehicle.Powertrain.TractionBattery.StateOfCharge.Current` and `.Range`): the Flutter demo of
AGL 20 shows a battery, so that image starts in the electric car.

The engine has temperatures too: the coolant warms towards 90 °C, quicker under load, the oil
follows towards about 100 °C, and both cool when the car is parked. They go to
`Vehicle.Powertrain.CombustionEngine.ECT` and `.EOT` and `Vehicle.OBD.CoolantTemperature`; the
electric car sends `TractionBattery.Temperature.Average` instead.

## How a value reaches the dashboard

The program inside AGL that takes the page's values is compiled: [`guest-src/drive`](../guest-src/drive)
(Go, one static binary, 4 MB compressed, sent into the guest when the Simulator tab opens). It
replaced a Python script of the same behaviour ([`web/guest/drive.py`](../web/guest/drive.py), kept
as the fallback and as the specification), because Python needs 20 to 100 seconds to start under
emulation: measured on a busy guest, the feed was ready 102 s after opening the tab with Python and
14 s with the compiled one (0.6 s of that is the program, the rest is sending it in). It stays up
while the car is parked, always takes the newest state and drops what queued behind it, and runs
ahead of installs, which get the lowest priority.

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
