package main

import (
	"encoding/json"
	"os"
	"strconv"
	"testing"
)

type sigCase struct {
	Line    map[string]any `json:"line"`
	Signals []struct {
		Name  string `json:"name"`
		Type  string `json:"type"`
		Value any    `json:"value"`
	} `json:"signals"`
}

// The expectations come from drive.py's own signals() (testdata/signals_cases.json, made by
// work/tools/run/gen_testdata.py).
func TestSignalsMatchPython(t *testing.T) {
	raw, err := os.ReadFile("testdata/signals_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []sigCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for i, c := range cases {
		got := signals(Line(c.Line))
		if len(got) != len(c.Signals) {
			t.Errorf("case %d %v: got %d signals %v, want %d", i, c.Line, len(got), got, len(c.Signals))
			continue
		}
		for j, want := range c.Signals {
			g := got[j]
			if g.Name != want.Name {
				t.Errorf("case %d %v: signal %d is %s, want %s", i, c.Line, j, g.Name, want.Name)
				continue
			}
			switch want.Type {
			case "bool":
				if g.V.K != kBool || g.V.B != want.Value.(bool) {
					t.Errorf("case %d %v: %s = %+v, want bool %v", i, c.Line, g.Name, g.V, want.Value)
				}
			case "int":
				if g.V.K != kInt || float64(g.V.I) != want.Value.(float64) {
					t.Errorf("case %d %v: %s = %+v, want int %v", i, c.Line, g.Name, g.V, want.Value)
				}
			case "float":
				f, _ := strconv.ParseFloat(want.Value.(string), 64)
				if g.V.K != kFloat || g.V.F != f {
					t.Errorf("case %d %v: %s = %+v, want float %v", i, c.Line, g.Name, g.V, want.Value)
				}
			}
		}
	}
	t.Logf("%d lines compared with Python", len(cases))
}

func TestSignalsOddInput(t *testing.T) {
	// what Python would crash on is left out here
	got := signals(Line{"speed": nil, "rpm": "fast", "tyres": "x", "locks": 3, "gear": 2.0})
	if len(got) != 1 || got[0].Name != "Vehicle.Powertrain.Transmission.SelectedGear" {
		t.Fatalf("got %v", got)
	}
}

func TestPyFloat(t *testing.T) {
	for f, want := range map[float64]string{52: "52.0", -6.1754: "-6.1754", 0.1: "0.1", 1e16: "1e+16", 1e-5: "1e-05", 123456789.5: "123456789.5", 0: "0.0", 22.5: "22.5"} {
		if got := pyFloat(f); got != want {
			t.Errorf("pyFloat(%v) = %q, want %q", f, got, want)
		}
	}
}
