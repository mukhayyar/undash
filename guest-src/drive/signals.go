package main

import (
	"math"
	"strconv"
)

// kind is the Python type a value has in drive.py's signals(): float, int or bool.
type kind uint8

const (
	kFloat kind = iota
	kInt
	kBool
)

// Val is one signal value.
type Val struct {
	K kind
	F float64
	I int64
	B bool
}

func fv(f float64) Val { return Val{K: kFloat, F: f} }
func iv(i int64) Val   { return Val{K: kInt, I: i} }
func bv(b bool) Val    { return Val{K: kBool, B: b} }

// Float is the value as a float64 (what the DBC encoder and the type conversion work from).
func (v Val) Float() float64 {
	switch v.K {
	case kInt:
		return float64(v.I)
	case kBool:
		if v.B {
			return 1
		}
		return 0
	}
	return v.F
}

// NV is a named value. Slices of these keep drive.py's dict order.
type NV struct {
	Name string
	V    Val
}

// Line is one decoded stdin line (a JSON object).
type Line map[string]any

// num reads a number the way Python's float()/int() would take it. A JSON number or a bool.
func num(v Line, key string) (float64, bool) {
	switch x := v[key].(type) {
	case float64:
		return x, true
	case bool:
		if x {
			return 1, true
		}
		return 0, true
	}
	return 0, false
}

// truthy is Python's bool(x) for a decoded JSON value.
func truthy(x any) bool {
	switch t := x.(type) {
	case nil:
		return false
	case bool:
		return t
	case float64:
		return t != 0
	case string:
		return t != ""
	case []any:
		return len(t) > 0
	case map[string]any:
		return len(t) > 0
	}
	return true
}

// trunc is Python's int(x) (towards zero).
func trunc(x float64) int64 { return int64(math.Trunc(x)) }

// pyRound is Python's round(x) (half to even).
func pyRound(x float64) float64 {
	r := math.RoundToEven(x)
	if r == 0 {
		return 0 // Python's round() gives the int 0, so float() of it is +0.0, never -0.0
	}
	return r
}

// round6 is Python's round(x, 6): correctly rounded from the exact binary value.
func round6(x float64) float64 {
	r, err := strconv.ParseFloat(strconv.FormatFloat(x, 'f', 6, 64), 64)
	if err != nil {
		return x
	}
	return r
}

// pyMod is Python's x % m for m > 0 (the result has the sign of m).
func pyMod(x, m float64) float64 {
	r := math.Mod(x, m)
	if r == 0 {
		return 0
	}
	if r < 0 {
		r += m
	}
	return r
}

// signals gives the values of one line, by VSS name, in the order drive.py produces them (only
// what the line carries). A field of a type Python would choke on is left out, not fatal.
func signals(v Line) []NV {
	var out []NV
	add := func(name string, val Val) { out = append(out, NV{name, val}) }
	has := func(k string) bool { _, ok := v[k]; return ok }

	if x, ok := num(v, "speed"); ok {
		add("Vehicle.Speed", fv(pyRound(math.Abs(x))))
	}
	if x, ok := num(v, "rpm"); ok {
		add("Vehicle.Powertrain.CombustionEngine.Speed", iv(trunc(x/20)*20))
	}
	if x, ok := num(v, "gear"); ok {
		add("Vehicle.Powertrain.Transmission.SelectedGear", iv(trunc(x)))
	}
	hazard := truthy(v["hazard"])
	if has("left") || has("hazard") {
		add("Vehicle.Body.Lights.DirectionIndicator.Left.IsSignaling", bv(truthy(v["left"]) || hazard))
		add("Vehicle.Body.Lights.DirectionIndicator.Right.IsSignaling", bv(truthy(v["right"]) || hazard))
		add("Vehicle.Body.Lights.Hazard.IsSignaling", bv(hazard))
	}
	if fuel, ok := num(v, "fuel"); ok {
		// The level and the range go to the fuel signals and to the traction-battery ones: AGL's
		// dashboards differ in which they show (the Flutter demo of AGL 20 shows a battery).
		rng, have := num(v, "range")
		if !have {
			rng = fuel * 4.3
		}
		metres := trunc(rng * 1000)
		add("Vehicle.Powertrain.FuelSystem.RelativeLevel", iv(trunc(fuel)))
		add("Vehicle.Powertrain.FuelSystem.Range", iv(metres))
		add("Vehicle.Powertrain.TractionBattery.StateOfCharge.Current", fv(pyRound(fuel)))
		add("Vehicle.Powertrain.TractionBattery.Range", iv(metres))
	}
	if x, ok := num(v, "coolant"); ok {
		add("Vehicle.Powertrain.CombustionEngine.ECT", fv(x))
		add("Vehicle.OBD.CoolantTemperature", fv(x))
	}
	if x, ok := num(v, "oil"); ok {
		add("Vehicle.Powertrain.CombustionEngine.EOT", fv(x))
	}
	if x, ok := num(v, "battemp"); ok {
		add("Vehicle.Powertrain.TractionBattery.Temperature.Average", fv(x))
	}
	if x, ok := num(v, "outside"); ok {
		add("Vehicle.Exterior.AirTemperature", fv(x))
	}
	if x, ok := num(v, "inside"); ok {
		add("Vehicle.Cabin.HVAC.AmbientAirTemperature", fv(x))
	}
	if locks, ok := v["locks"].([]any); ok {
		for i, side := range []string{"DriverSide", "PassengerSide"} {
			if i >= len(locks) {
				break
			}
			add("Vehicle.Cabin.Door.Row2."+side+".IsChildLockActive", bv(truthy(locks[i])))
		}
	}
	if tyres, ok := v["tyres"].([]any); ok {
		for i, wheel := range []string{"Row1.Wheel.Left", "Row1.Wheel.Right", "Row2.Wheel.Left", "Row2.Wheel.Right"} {
			if i >= len(tyres) {
				break
			}
			if kpa, ok := num(Line{"k": tyres[i]}, "k"); ok {
				add("Vehicle.Chassis.Axle."+wheel+".Tire.Pressure", iv(trunc(kpa)))
			}
		}
	}
	lat, okLat := num(v, "lat")
	lon, okLon := num(v, "lon")
	if okLat && okLon {
		add("Vehicle.CurrentLocation.Latitude", fv(round6(lat)))
		add("Vehicle.CurrentLocation.Longitude", fv(round6(lon)))
	}
	if x, ok := num(v, "heading"); ok {
		add("Vehicle.CurrentLocation.Heading", fv(pyRound(pyMod(x, 360))))
	}
	return out
}

// lookup finds a name in a slice of named values.
func lookup(vs []NV, name string) (Val, bool) {
	for _, nv := range vs {
		if nv.Name == name {
			return nv.V, true
		}
	}
	return Val{}, false
}
