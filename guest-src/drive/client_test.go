package main

import (
	"context"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	kv1 "undash/drive/kuksa/val/v1"
)

// fakeBroker knows a few signals with declared types and remembers what is set.
type fakeBroker struct {
	kv1.UnimplementedVALServer
	mu     sync.Mutex
	types  map[string]kv1.DataType
	values map[string]*kv1.Datapoint
	target map[string]*kv1.Datapoint
	sets   int
}

func (b *fakeBroker) Get(_ context.Context, r *kv1.GetRequest) (*kv1.GetResponse, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	resp := &kv1.GetResponse{}
	for _, e := range r.Entries {
		dt, ok := b.types[e.Path]
		if !ok {
			resp.Errors = append(resp.Errors, &kv1.DataEntryError{Path: e.Path, Error: &kv1.Error{Code: 404, Reason: "not_found"}})
			continue
		}
		entry := &kv1.DataEntry{Path: e.Path}
		switch e.View {
		case kv1.View_VIEW_METADATA:
			entry.Metadata = &kv1.Metadata{DataType: dt}
		case kv1.View_VIEW_CURRENT_VALUE:
			entry.Value = b.values[e.Path]
		case kv1.View_VIEW_TARGET_VALUE:
			entry.ActuatorTarget = b.target[e.Path]
		}
		resp.Entries = append(resp.Entries, entry)
	}
	return resp, nil
}

func (b *fakeBroker) Set(_ context.Context, r *kv1.SetRequest) (*kv1.SetResponse, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.sets++
	resp := &kv1.SetResponse{}
	for _, u := range r.Updates {
		if _, ok := b.types[u.Entry.Path]; !ok {
			resp.Errors = append(resp.Errors, &kv1.DataEntryError{Path: u.Entry.Path, Error: &kv1.Error{Code: 404, Reason: "not_found"}})
			continue
		}
		b.values[u.Entry.Path] = u.Entry.Value
	}
	return resp, nil
}

func startBroker(t *testing.T) (*Client, *fakeBroker) {
	t.Helper()
	b := &fakeBroker{values: map[string]*kv1.Datapoint{}, target: map[string]*kv1.Datapoint{}, types: map[string]kv1.DataType{
		"Vehicle.Speed": kv1.DataType_DATA_TYPE_FLOAT,
		"Vehicle.Powertrain.CombustionEngine.Speed":            kv1.DataType_DATA_TYPE_UINT16,
		"Vehicle.Powertrain.Transmission.SelectedGear":         kv1.DataType_DATA_TYPE_INT8,
		"Vehicle.Powertrain.FuelSystem.RelativeLevel":          kv1.DataType_DATA_TYPE_UINT8,
		"Vehicle.Powertrain.FuelSystem.Range":                  kv1.DataType_DATA_TYPE_UINT32,
		"Vehicle.Cabin.Door.Row2.DriverSide.IsChildLockActive": kv1.DataType_DATA_TYPE_BOOLEAN,
		"Vehicle.CurrentLocation.Latitude":                     kv1.DataType_DATA_TYPE_DOUBLE,
		"Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure":   kv1.DataType_DATA_TYPE_UINT16,
		"Vehicle.Cabin.HVAC.Station.Row1.Driver.Temperature":   kv1.DataType_DATA_TYPE_INT8,
	}}
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := grpc.NewServer()
	kv1.RegisterVALServer(srv, b)
	go srv.Serve(lis)
	t.Cleanup(srv.Stop)
	conn, err := grpc.NewClient(lis.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return newClient(conn), b
}

func TestSetUsesDeclaredTypes(t *testing.T) {
	c, b := startBroker(t)
	err := c.Set(context.Background(), []NV{
		{"Vehicle.Speed", fv(52)},
		{"Vehicle.Powertrain.CombustionEngine.Speed", iv(2300)},
		{"Vehicle.Powertrain.Transmission.SelectedGear", iv(-1)},
		{"Vehicle.Powertrain.FuelSystem.RelativeLevel", iv(69)},
		{"Vehicle.Powertrain.FuelSystem.Range", iv(297000)},
		{"Vehicle.Cabin.Door.Row2.DriverSide.IsChildLockActive", bv(true)},
		{"Vehicle.CurrentLocation.Latitude", fv(-6.1754)},
		{"Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure", iv(222)},
	})
	if err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if v := b.values["Vehicle.Speed"].GetFloat(); v != 52 {
		t.Errorf("speed float = %v (%v)", v, b.values["Vehicle.Speed"])
	}
	if v := b.values["Vehicle.Powertrain.CombustionEngine.Speed"]; v.GetUint32() != 2300 || v.Value.(*kv1.Datapoint_Uint32) == nil {
		t.Errorf("rpm = %v", v)
	}
	if v := b.values["Vehicle.Powertrain.Transmission.SelectedGear"]; v.GetInt32() != -1 {
		t.Errorf("gear = %v", v)
	}
	if v := b.values["Vehicle.Powertrain.FuelSystem.RelativeLevel"]; v.GetUint32() != 69 {
		t.Errorf("fuel = %v", v)
	}
	if v := b.values["Vehicle.Cabin.Door.Row2.DriverSide.IsChildLockActive"]; !v.GetBool() {
		t.Errorf("lock = %v", v)
	}
	if v := b.values["Vehicle.CurrentLocation.Latitude"]; v.GetDouble() != -6.1754 {
		t.Errorf("lat = %v", v)
	}
	if v := b.values["Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure"]; v.GetUint32() != 222 {
		t.Errorf("tyre = %v", v)
	}
}

func TestUnknownNameIsRefusedNotFatal(t *testing.T) {
	c, b := startBroker(t)
	ctx := context.Background()
	err := c.Set(ctx, []NV{{"Vehicle.Speed", fv(10)}, {"Vehicle.Nope.Nothing", iv(1)}})
	r, ok := err.(*Refusal)
	if !ok || r.Reason != "not_found" {
		t.Fatalf("batch with an unknown name: %v", err)
	}
	// alone: refused; the known one alone: fine
	if _, ok := c.Set(ctx, []NV{{"Vehicle.Nope.Nothing", iv(1)}}).(*Refusal); !ok {
		t.Error("unknown name alone must be a refusal")
	}
	if err := c.Set(ctx, []NV{{"Vehicle.Speed", fv(10)}}); err != nil {
		t.Error(err)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.values["Vehicle.Speed"].GetFloat() != 10 {
		t.Error("the known name was not written")
	}
}

func TestMetadataAskedOnce(t *testing.T) {
	c, b := startBroker(t)
	for i := 0; i < 3; i++ {
		if err := c.Set(context.Background(), []NV{{"Vehicle.Speed", fv(float64(i))}}); err != nil {
			t.Fatal(err)
		}
	}
	if len(c.types) != 1 || b.sets != 3 {
		t.Errorf("types cached %d, sets %d", len(c.types), b.sets)
	}
}

func TestOutOfRangeIsRefused(t *testing.T) {
	c, _ := startBroker(t)
	if _, ok := c.Set(context.Background(), []NV{{"Vehicle.Powertrain.FuelSystem.RelativeLevel", iv(300)}}).(*Refusal); !ok {
		t.Error("300 does not fit a uint8")
	}
}

func TestReadCurrentAndTarget(t *testing.T) {
	c, b := startBroker(t)
	name := "Vehicle.Cabin.HVAC.Station.Row1.Driver.Temperature"
	b.values[name] = &kv1.Datapoint{Value: &kv1.Datapoint_Int32{Int32: 21}}
	b.target[name] = &kv1.Datapoint{Value: &kv1.Datapoint_Int32{Int32: 23}}
	got, err := c.Read(context.Background(), []string{name, "Vehicle.Unknown"}, false)
	if err != nil || got[name].GetInt32() != 21 || len(got) != 1 {
		t.Fatalf("current: %v %v", got, err)
	}
	got, err = c.Read(context.Background(), []string{name}, true)
	if err != nil || got[name].GetInt32() != 23 {
		t.Fatalf("target: %v %v", got, err)
	}
}

func TestBearerHeader(t *testing.T) {
	md, _ := bearer{"abc"}.GetRequestMetadata(context.Background())
	if md["authorization"] != "Bearer abc" {
		t.Errorf("%v", md)
	}
	if !(bearer{}).RequireTransportSecurity() {
		t.Error("the token must only go over TLS")
	}
}

func TestStateJSON(t *testing.T) {
	got := stateJSON([]string{"driver", "ac", "volume"}, map[string]string{"driver": "22", "ac": "true", "volume": pyFloat(10)})
	if got != `{"driver": 22, "ac": true, "volume": 10.0}` {
		t.Error(got)
	}
}

func TestNewestLineOnly(t *testing.T) {
	s := newSlot()
	pr, pw := ioPipe()
	go s.read(pr)
	// 450 lines in one go, before the consumer looks: only the last is yielded, the busy line follows
	var sb strings.Builder
	for i := 1; i <= 450; i++ {
		sb.WriteString(`{"speed": ` + itoa(i) + "}\n")
	}
	pw.Write([]byte(sb.String()))
	time.Sleep(200 * time.Millisecond)
	pw.Close()
	var seen []float64
	s.lines(func(l Line) { seen = append(seen, l["speed"].(float64)) })
	if len(seen) == 0 || seen[len(seen)-1] != 450 {
		t.Fatalf("last line seen: %v", seen)
	}
	if len(seen) > 5 {
		t.Errorf("%d lines were handled, expected only the newest", len(seen))
	}
}

func TestSameState(t *testing.T) {
	a := map[string]string{"x": "1", "y": "2"}
	if !sameState(a, map[string]string{"y": "2", "x": "1"}) || sameState(a, map[string]string{"x": "1"}) || sameState(a, map[string]string{"x": "1", "y": "3"}) {
		t.Error("sameState")
	}
}
