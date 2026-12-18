package main

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

type encCase struct {
	DBC     string             `json:"dbc"`
	Message string             `json:"message"`
	Values  map[string]float64 `json:"values"`
	Data    string             `json:"data"`
	Error   string             `json:"error"`
}

// Every message of the AGL DBC and of a synthetic one (signed, little and big endian, odd widths,
// offsets), with random values, against the bytes cantools makes (strict=False).
func TestEncodeMatchesCantools(t *testing.T) {
	raw, err := os.ReadFile("testdata/encode_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []encCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	dbs := map[string]*dbc{}
	for _, f := range []string{"agl-vcar.dbc", "synthetic.dbc"} {
		d, err := parseDBC("testdata/" + f)
		if err != nil {
			t.Fatal(err)
		}
		dbs[f] = d
	}
	ok, bad := 0, 0
	for i, c := range cases {
		m := dbs[c.DBC].ByName[c.Message]
		if m == nil {
			t.Fatalf("case %d: no message %s in %s", i, c.Message, c.DBC)
		}
		data, err := m.Encode(c.Values)
		switch {
		case c.Error != "":
			if err == nil {
				t.Errorf("case %d %s %v: cantools says %q, we encoded %x", i, c.Message, c.Values, c.Error, data)
			}
			bad++
		case err != nil:
			t.Errorf("case %d %s %v: %v, cantools has %s", i, c.Message, c.Values, err, c.Data)
		case hex.EncodeToString(data) != c.Data:
			t.Errorf("case %d %s %v: got %x, cantools %s", i, c.Message, c.Values, data, c.Data)
		default:
			ok++
		}
	}
	t.Logf("%d frames equal to cantools, %d out-of-range values refused like cantools", ok, bad)
}

type canCase struct {
	Line   map[string]any `json:"line"`
	Frames []struct {
		ID      uint32 `json:"id"`
		Message string `json:"message"`
		Data    string `json:"data"`
		Error   string `json:"error"`
	} `json:"frames"`
}

// drive.py's CanOut.send on whole lines: which frames, in which order, with which bytes.
func TestFramesMatchPython(t *testing.T) {
	raw, err := os.ReadFile("testdata/can_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []canCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	db, err := parseDBC("testdata/agl-vcar.dbc")
	if err != nil {
		t.Fatal(err)
	}
	c := &CanOut{db: db}
	n := 0
	for i, cc := range cases {
		var onCan []NV
		for _, nv := range signals(Line(cc.Line)) {
			if _, ok := onCAN[nv.Name]; ok {
				onCan = append(onCan, nv)
			}
		}
		frames, err := c.Frames(onCan)
		failAt := -1
		for j, want := range cc.Frames {
			if want.Error != "" {
				failAt = j
				break
			}
		}
		if failAt < 0 && err != nil {
			t.Errorf("case %d %v: %v", i, cc.Line, err)
			continue
		}
		if failAt >= 0 && err == nil {
			t.Errorf("case %d %v: Python fails at frame %d (%s), we did not", i, cc.Line, failAt, cc.Frames[failAt].Error)
			continue
		}
		wantN := len(cc.Frames)
		if failAt >= 0 {
			wantN = failAt // what went out before the failing frame
		}
		if len(frames) != wantN {
			t.Errorf("case %d %v: %d frames, want %d", i, cc.Line, len(frames), wantN)
			continue
		}
		for j := 0; j < wantN; j++ {
			if frames[j].ID != cc.Frames[j].ID || hex.EncodeToString(frames[j].Data) != cc.Frames[j].Data {
				t.Errorf("case %d %v: frame %d = %x#%x, Python %x#%s", i, cc.Line, j, frames[j].ID, frames[j].Data, cc.Frames[j].ID, cc.Frames[j].Data)
			}
			n++
		}
	}
	t.Logf("%d frames from %d lines equal to Python+cantools", n, len(cases))
}

// Two frames worked out by hand, so the test does not rest on cantools alone.
//
//	Vehicle_Status_1 (id 1001): PT_VehicleSpeed 7|15@0+ factor 0.015625. 52 km/h -> raw 3328 = 0x0D00.
//	  Motorola, start bit 7 = MSB: the 15 bits fill bit 7..0 of byte 0 and bit 7..1 of byte 1, so the
//	  frame is raw<<1 over two bytes = 0x1A00 -> 1a 00 00 00 00 00 00 00.
//	Vehicle_Status_2 (id 985): PT_EngineSpeed 23|16@0+ factor 0.25, 2300 rpm -> raw 9200 = 0x23F0 in
//	  bytes 2,3 (big endian). PT_FuelLevelPct (8|8@1+, factor 0.392157) and PT_FuelLevelLow are 0.
//	Transmission (id 532): Gear 7|8@0+ factor 1 offset -1: gear 3 -> raw 4.
func TestHandWorkedFrames(t *testing.T) {
	db, err := parseDBC("testdata/agl-vcar.dbc")
	if err != nil {
		t.Fatal(err)
	}
	c := &CanOut{db: db}
	frames, err := c.Frames([]NV{
		{"Vehicle.Speed", fv(52)},
		{"Vehicle.Powertrain.CombustionEngine.Speed", iv(2300)},
		{"Vehicle.Powertrain.Transmission.SelectedGear", iv(3)},
		{"Vehicle.Body.Lights.DirectionIndicator.Left.IsSignaling", bv(true)},
		{"Vehicle.Body.Lights.Hazard.IsSignaling", bv(false)},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []struct {
		id   uint32
		data string
	}{{1001, "1a00000000000000"}, {985, "000023f000000000"}, {532, "0400000000000000"}, {986, "0200000000000000"}}
	if len(frames) != len(want) {
		t.Fatalf("got %d frames", len(frames))
	}
	for i, w := range want {
		if frames[i].ID != w.id || hex.EncodeToString(frames[i].Data) != w.data {
			t.Errorf("frame %d = %d#%x, want %d#%s", i, frames[i].ID, frames[i].Data, w.id, w.data)
		}
	}
}

func TestParseDBC(t *testing.T) {
	db, err := parseDBC("testdata/agl-vcar.dbc")
	if err != nil {
		t.Fatal(err)
	}
	m := db.ByName["Vehicle_Status_1"]
	if m == nil || m.ID != 1001 || m.DLC != 8 || len(m.Signals) != 1 {
		t.Fatalf("Vehicle_Status_1 = %+v", m)
	}
	s := m.Signals[0]
	if s.Name != "PT_VehicleSpeed" || s.Start != 7 || s.Length != 15 || !s.BigEndian || s.Signed || s.Factor != 0.015625 || s.Offset != 0 {
		t.Fatalf("signal = %+v", s)
	}
	if g := db.ByName["Transmission"].Signals[0]; g.Offset != -1 {
		t.Fatalf("Gear = %+v", g)
	}
}
