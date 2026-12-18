#!/usr/bin/env python3
# undash drive feed: puts a simulated car's values into AGL's vehicle signals, so that the
# dashboards (Flutter homescreen, Qt Dashboard) move. The page's Drive tab starts it inside AGL
# and writes one JSON object per line to its stdin, a few times a second:
#
#   {"speed": 52.0, "rpm": 2300, "gear": 3, "left": false, "right": false, "hazard": false,
#    "fuel": 69, "range": 297, "lat": -6.1754, "lon": 106.8272, "heading": 90,
#    "outside": 31, "inside": 24, "tyres": [222, 218, 219, 224], "locks": [false, true]}
#
# The other direction: what is set on AGL's own screens (the HVAC page) is read from the broker
# and printed as lines "drive: state {...}", which the page uses for its cabin temperature.
#
# By hand, without the page:  python3 -u drive.py --demo [--via can]   (drives a loop on its own)
#
# Two ways in, the second being the one a real car uses:
#
#   --via vss   this script -> KUKSA databroker (gRPC, VSS signal names) -> apps
#   --via can   this script -> CAN frames on can0, encoded with /usr/share/dbc/agl-vcar.dbc
#                 -> kuksa-can-provider (decodes them with the same DBC, maps signals to VSS
#                    names through the dbc2vss entries of /usr/share/vss/vss.json)
#                 -> databroker -> apps
#
# "can" needs a kernel with CAN (vcan). Signals the DBC does not carry (fuel, range, position)
# go to the databroker directly in both modes.
import asyncio, json, math, os, subprocess, sys, time
from pathlib import Path
from kuksa_client.grpc import Datapoint
from kuksa_client.grpc.aio import VSSClient

TOKEN = "/etc/xdg/AGL/agl-vss-helper/agl-vss-helper.token"   # may write every signal
CA = "/etc/kuksa-val/CA.pem"
DBC, CAN_IF = "/usr/share/dbc/agl-vcar.dbc", "can0"
IDLE = 750


def signals(v):
    """The values of one line, by VSS name (only what the line carries)."""
    out = {}
    if "speed" in v:
        out["Vehicle.Speed"] = float(round(abs(v["speed"])))
    if "rpm" in v:
        out["Vehicle.Powertrain.CombustionEngine.Speed"] = int(v["rpm"] / 20) * 20
    if "gear" in v:
        out["Vehicle.Powertrain.Transmission.SelectedGear"] = int(v["gear"])
    hazard = bool(v.get("hazard"))
    if "left" in v or "hazard" in v:
        out["Vehicle.Body.Lights.DirectionIndicator.Left.IsSignaling"] = bool(v.get("left")) or hazard
        out["Vehicle.Body.Lights.DirectionIndicator.Right.IsSignaling"] = bool(v.get("right")) or hazard
        out["Vehicle.Body.Lights.Hazard.IsSignaling"] = hazard
    if "fuel" in v:
        # The level and the range go to the fuel signals and to the traction-battery ones: AGL's
        # dashboards differ in which they show (the Flutter demo of AGL 20 shows a battery).
        metres = int(v.get("range", v["fuel"] * 4.3) * 1000)
        out["Vehicle.Powertrain.FuelSystem.RelativeLevel"] = int(v["fuel"])
        out["Vehicle.Powertrain.FuelSystem.Range"] = metres
        out["Vehicle.Powertrain.TractionBattery.StateOfCharge.Current"] = float(round(v["fuel"]))
        out["Vehicle.Powertrain.TractionBattery.Range"] = metres
    if "coolant" in v:
        out["Vehicle.Powertrain.CombustionEngine.ECT"] = float(v["coolant"])
        out["Vehicle.OBD.CoolantTemperature"] = float(v["coolant"])
    if "oil" in v:
        out["Vehicle.Powertrain.CombustionEngine.EOT"] = float(v["oil"])
    if "battemp" in v:
        out["Vehicle.Powertrain.TractionBattery.Temperature.Average"] = float(v["battemp"])
    if "outside" in v:
        out["Vehicle.Exterior.AirTemperature"] = float(v["outside"])
    if "inside" in v:
        out["Vehicle.Cabin.HVAC.AmbientAirTemperature"] = float(v["inside"])
    for side, on in zip(("DriverSide", "PassengerSide"), v.get("locks", ())):
        out[f"Vehicle.Cabin.Door.Row2.{side}.IsChildLockActive"] = bool(on)
    for wheel, kpa in zip(("Row1.Wheel.Left", "Row1.Wheel.Right", "Row2.Wheel.Left", "Row2.Wheel.Right"), v.get("tyres", ())):
        out[f"Vehicle.Chassis.Axle.{wheel}.Tire.Pressure"] = int(kpa)
    if "lat" in v and "lon" in v:
        out["Vehicle.CurrentLocation.Latitude"] = round(float(v["lat"]), 6)
        out["Vehicle.CurrentLocation.Longitude"] = round(float(v["lon"]), 6)
    if "heading" in v:
        out["Vehicle.CurrentLocation.Heading"] = float(round(v["heading"] % 360))
    return out


# The signals that travel as CAN frames in "can" mode: VSS name -> (DBC message, DBC signal).
ON_CAN = {
    "Vehicle.Speed": ("Vehicle_Status_1", "PT_VehicleSpeed"),
    "Vehicle.Powertrain.CombustionEngine.Speed": ("Vehicle_Status_2", "PT_EngineSpeed"),
    "Vehicle.Body.Lights.DirectionIndicator.Left.IsSignaling": ("Vehicle_Status_3", "PT_LeftTurnOn"),
    "Vehicle.Body.Lights.DirectionIndicator.Right.IsSignaling": ("Vehicle_Status_3", "PT_RightTurnOn"),
    "Vehicle.Body.Lights.Hazard.IsSignaling": ("Vehicle_Status_3", "PT_HazardOn"),
    "Vehicle.Powertrain.Transmission.SelectedGear": ("Transmission", "Gear"),
}


class CanOut:
    """Encodes signals with the DBC and sends the frames; starts what receives them."""

    def __init__(self):
        import can, cantools
        if not os.path.exists(f"/sys/class/net/{CAN_IF}"):
            subprocess.run(["ip", "link", "add", "dev", CAN_IF, "type", "vcan"], check=True, capture_output=True)
        subprocess.run(["ip", "link", "set", "up", CAN_IF], check=True, capture_output=True)
        # undash masks the provider on images for a kernel without CAN; lift that and start it
        mask = Path("/etc/systemd/system/kuksa-can-provider.service")
        if mask.is_symlink() and os.readlink(mask) == "/dev/null":
            mask.unlink()
            subprocess.run(["systemctl", "daemon-reload"], check=False)
        subprocess.run(["systemctl", "start", "--no-block", "kuksa-can-provider.service"], check=False)
        self.can = can
        self.db = cantools.database.load_file(DBC)
        self.bus = can.Bus(interface="socketcan", channel=CAN_IF)

    def send(self, values):
        by_message = {}
        for name, value in values.items():
            message, signal = ON_CAN[name]
            by_message.setdefault(message, {})[signal] = value
        for name, part in by_message.items():
            message = self.db.get_message_by_name(name)
            data = {s.name: 0 for s in message.signals} | part   # every signal of the frame
            self.bus.send(self.can.Message(arbitration_id=message.frame_id, is_extended_id=False,
                                           data=message.encode(data, strict=False)))


async def demo_lines():
    """--demo: a car that speeds up, cruises and stops, for ever."""
    t0 = time.monotonic()
    while True:
        await asyncio.sleep(0.25)
        t = (time.monotonic() - t0) % 60
        speed = 110 * max(0.0, math.sin(t / 60 * math.pi)) ** 0.7
        gear = 0 if speed < 1 else min(6, 1 + int(speed // 22))
        rpm = IDLE if gear == 0 else 1400 + (speed % 22) / 22 * 2600
        yield {"speed": speed, "rpm": rpm, "gear": gear, "left": 20 < t < 24, "right": 40 < t < 44, "hazard": False}


# What AGL's HVAC page sets, by the short name the page knows it under.
WATCH = {
    "driver": "Vehicle.Cabin.HVAC.Station.Row1.Driver.Temperature",
    "passenger": "Vehicle.Cabin.HVAC.Station.Row1.Passenger.Temperature",
    "fan": "Vehicle.Cabin.HVAC.Station.Row1.Driver.FanSpeed",
    "ac": "Vehicle.Cabin.HVAC.IsAirConditioningActive",
    "recirculation": "Vehicle.Cabin.HVAC.IsRecirculationActive",
    "front_defrost": "Vehicle.Cabin.HVAC.IsFrontDefrosterActive",
    "rear_defrost": "Vehicle.Cabin.HVAC.IsRearDefrosterActive",
    "volume": "Vehicle.Cabin.Infotainment.Media.Volume",
}


async def watch(client):
    """Prints the HVAC settings whenever they change (asked for every 1.5 s)."""
    last, names = None, list(WATCH.values())
    while True:
        state = {}
        for get in (client.get_current_values, client.get_target_values):   # a set value is a "target"
            try:
                got = await get(names)
            except Exception:
                continue
            for short, name in WATCH.items():
                if got.get(name) is not None and got[name].value is not None:
                    state[short] = got[name].value
        if state and state != last:
            last = state
            print("drive: state " + json.dumps(state), flush=True)
        await asyncio.sleep(1.5)


async def stdin_lines():
    """The page's lines, newest only. A line is the car's whole state, so when this script is slower
    than the page (a busy guest: an install running, a slow broker call), the lines that queued up
    meanwhile are old news: sending them one by one would show the past, later and later. A thread
    reads stdin and keeps the last line; the loop takes that one and the rest are dropped."""
    import threading
    loop = asyncio.get_running_loop()
    fresh = asyncio.Event()
    slot = {"line": None, "end": False, "dropped": 0}
    lock = threading.Lock()

    def reader():
        for line in sys.stdin:
            with lock:
                if slot["line"] is not None:
                    slot["dropped"] += 1
                slot["line"] = line
            loop.call_soon_threadsafe(fresh.set)
        slot["end"] = True   # the page closed it: stop
        loop.call_soon_threadsafe(fresh.set)

    threading.Thread(target=reader, daemon=True).start()
    told = 0
    while True:
        await fresh.wait()
        fresh.clear()
        with lock:
            line, slot["line"] = slot["line"], None
            dropped = slot["dropped"]
        if dropped >= told + 200:   # say it now and then, not every time
            told = dropped
            print(f"drive: busy, {dropped} older updates skipped so far", flush=True)
        if line is not None:
            try:
                yield json.loads(line)
            except ValueError:
                pass
        elif slot["end"]:
            return


async def main():
    via = sys.argv[sys.argv.index("--via") + 1] if "--via" in sys.argv else "vss"
    client = VSSClient("localhost", 55555, root_certificates=Path(CA), tls_server_name="localhost",
                       token=Path(TOKEN).read_text().strip(), ensure_startup_connection=True)
    await client.connect()
    can_out = None
    if via == "can":
        try:
            can_out = CanOut()
        except Exception as e:   # no CAN in this kernel: say so and go on without
            print(f"drive: no-can {type(e).__name__}: {e}", flush=True)
            via = "vss"
    print(f"drive: ready via={via}", flush=True)
    watcher = asyncio.create_task(watch(client))

    sent, errors, refused = {}, 0, set()
    async for line in (demo_lines() if "--demo" in sys.argv else stdin_lines()):
        values = signals(line)
        try:
            if can_out:
                can_out.send({k: values[k] for k in ON_CAN if k in values})   # periodic, as on a real bus
                values = {k: v for k, v in values.items() if k not in ON_CAN}
            changed = {k: v for k, v in values.items() if sent.get(k) != v and k not in refused}
            if changed:
                try:
                    await client.set_current_values({k: Datapoint(v) for k, v in changed.items()})
                except Exception:
                    # one name this image's broker does not have fails the whole call: find it, go on without it
                    for k, v in changed.items():
                        try:
                            await client.set_current_values({k: Datapoint(v)})
                        except Exception as e:
                            refused.add(k)
                            print(f"drive: skipped {k} ({type(e).__name__})", flush=True)
                sent.update(changed)
        except Exception as e:
            errors += 1
            if errors <= 5:
                print(f"drive: error {type(e).__name__}: {str(e)[:200]}", flush=True)

    watcher.cancel()
    # the page closed the feed: parked, engine off
    parked = signals({"speed": 0, "rpm": 0, "gear": 0, "left": False, "right": False, "hazard": False})
    try:
        if can_out:
            can_out.send({k: parked[k] for k in ON_CAN})
        await client.set_current_values({k: Datapoint(v) for k, v in parked.items()})
    except Exception:
        pass
    print("drive: stopped", flush=True)


asyncio.run(main())
