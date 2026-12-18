// drive: undash's feed from a simulated car into AGL's vehicle signals. A Go port of
// web/guest/drive.py (which is the specification): one JSON object per line on stdin ->
// KUKSA databroker (gRPC), or, with --via can, CAN frames on can0. Status lines on stdout.
//
//	drive [--via vss|can] [--demo]
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	kv1 "undash/drive/kuksa/val/v1"
)

const idle = 750

var stdout = struct {
	sync.Mutex
}{}

// say prints one status line (a single write, so lines never mix).
func say(format string, a ...any) {
	stdout.Lock()
	defer stdout.Unlock()
	fmt.Fprintf(os.Stdout, format+"\n", a...)
}

// pyFloat formats a float like Python's repr().
func pyFloat(f float64) string {
	switch {
	case math.IsNaN(f):
		return "nan"
	case math.IsInf(f, 1):
		return "inf"
	case math.IsInf(f, -1):
		return "-inf"
	}
	a := math.Abs(f)
	if a != 0 && (a < 1e-4 || a >= 1e16) {
		s := strconv.FormatFloat(f, 'e', -1, 64) // 1e-05, 1.5e+16: two exponent digits at least, as Python
		return s
	}
	s := strconv.FormatFloat(f, 'f', -1, 64)
	if !strings.ContainsAny(s, ".") {
		s += ".0"
	}
	return s
}

// ---- the stdin feed: the newest line only

// slot holds the newest line the reader has seen; older ones are dropped and counted.
type slot struct {
	mu      sync.Mutex
	line    []byte
	have    bool
	end     bool
	dropped int
	fresh   chan struct{}
}

func newSlot() *slot { return &slot{fresh: make(chan struct{}, 1)} }

func (s *slot) notify() {
	select {
	case s.fresh <- struct{}{}:
	default:
	}
}

func (s *slot) read(r io.Reader) {
	br := bufio.NewReaderSize(r, 1<<16)
	for {
		line, err := br.ReadBytes('\n')
		if len(line) > 0 {
			s.mu.Lock()
			if s.have {
				s.dropped++
			}
			s.line, s.have = line, true
			s.mu.Unlock()
			s.notify()
		}
		if err != nil {
			break
		}
	}
	s.mu.Lock()
	s.end = true // the page closed it: stop
	s.mu.Unlock()
	s.notify()
}

// lines yields the page's lines, newest only. A line is the car's whole state, so when this program
// is slower than the page (a busy guest: an install running, a slow broker call), the lines that
// queued up meanwhile are old news: sending them one by one would show the past, later and later.
func (s *slot) lines(yield func(Line)) {
	told := 0
	for {
		<-s.fresh
		s.mu.Lock()
		line, have := s.line, s.have
		s.line, s.have = nil, false
		dropped, end := s.dropped, s.end
		s.mu.Unlock()
		if dropped >= told+200 { // say it now and then, not every time
			told = dropped
			say("drive: busy, %d older updates skipped so far", dropped)
		}
		if have {
			var v any
			if json.Unmarshal(line, &v) == nil {
				if obj, ok := v.(map[string]any); ok {
					yield(Line(obj))
				} else {
					yield(Line{}) // valid JSON that is no object: nothing to send
				}
			}
		} else if end {
			return
		}
	}
}

// demoLines: --demo: a car that speeds up, cruises and stops, for ever.
func demoLines(yield func(Line)) {
	t0 := time.Now()
	for {
		time.Sleep(250 * time.Millisecond)
		t := pyMod(time.Since(t0).Seconds(), 60)
		speed := 110 * math.Pow(math.Max(0, math.Sin(t/60*math.Pi)), 0.7)
		gear := 0
		if speed >= 1 {
			gear = int(math.Min(6, float64(1+int(math.Floor(speed/22)))))
		}
		rpm := float64(idle)
		if gear != 0 {
			rpm = 1400 + pyMod(speed, 22)/22*2600
		}
		yield(Line{"speed": speed, "rpm": rpm, "gear": float64(gear), "left": 20 < t && t < 24, "right": 40 < t && t < 44, "hazard": false})
	}
}

// ---- the HVAC watcher

// What AGL's HVAC page sets, by the short name the page knows it under (in this order).
var watchNames = []struct{ short, name string }{
	{"driver", "Vehicle.Cabin.HVAC.Station.Row1.Driver.Temperature"},
	{"passenger", "Vehicle.Cabin.HVAC.Station.Row1.Passenger.Temperature"},
	{"fan", "Vehicle.Cabin.HVAC.Station.Row1.Driver.FanSpeed"},
	{"ac", "Vehicle.Cabin.HVAC.IsAirConditioningActive"},
	{"recirculation", "Vehicle.Cabin.HVAC.IsRecirculationActive"},
	{"front_defrost", "Vehicle.Cabin.HVAC.IsFrontDefrosterActive"},
	{"rear_defrost", "Vehicle.Cabin.HVAC.IsRearDefrosterActive"},
	{"volume", "Vehicle.Cabin.Infotainment.Media.Volume"},
}

// jsonOf is Python's json.dumps of the value of a datapoint, and a comparable form of it.
func jsonOf(dp *kv1.Datapoint) (text string, ok bool) {
	switch x := dp.Value.(type) {
	case *kv1.Datapoint_String_:
		b, _ := json.Marshal(x.String_)
		return string(b), true
	case *kv1.Datapoint_Bool:
		return strconv.FormatBool(x.Bool), true
	case *kv1.Datapoint_Int32:
		return strconv.FormatInt(int64(x.Int32), 10), true
	case *kv1.Datapoint_Int64:
		return strconv.FormatInt(x.Int64, 10), true
	case *kv1.Datapoint_Uint32:
		return strconv.FormatUint(uint64(x.Uint32), 10), true
	case *kv1.Datapoint_Uint64:
		return strconv.FormatUint(x.Uint64, 10), true
	case *kv1.Datapoint_Float:
		return pyFloat(float64(x.Float)), true
	case *kv1.Datapoint_Double:
		return pyFloat(x.Double), true
	}
	return "", false // arrays: the HVAC page has none
}

// stateJSON renders a state as json.dumps does: {"a": 1, "b": true}.
func stateJSON(keys []string, vals map[string]string) string {
	var b strings.Builder
	b.WriteByte('{')
	for i, k := range keys {
		if i > 0 {
			b.WriteString(", ")
		}
		kb, _ := json.Marshal(k)
		b.Write(kb)
		b.WriteString(": ")
		b.WriteString(vals[k])
	}
	b.WriteByte('}')
	return b.String()
}

// sameState compares two states as Python compares dicts: by content, not by order.
func sameState(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || w != v {
			return false
		}
	}
	return true
}

// watch prints the HVAC settings whenever they change (asked for every 1.5 s).
func watch(ctx context.Context, c *Client) {
	names := make([]string, len(watchNames))
	for i, w := range watchNames {
		names[i] = w.name
	}
	var last map[string]string
	for {
		var keys []string
		vals := map[string]string{}
		for _, target := range []bool{false, true} { // a set value is a "target", and wins
			got, err := c.Read(ctx, names, target)
			if err != nil {
				continue
			}
			for _, w := range watchNames {
				if dp, ok := got[w.name]; ok {
					if text, ok := jsonOf(dp); ok {
						if _, seen := vals[w.short]; !seen {
							keys = append(keys, w.short)
						}
						vals[w.short] = text
					}
				}
			}
		}
		if len(keys) > 0 {
			if last == nil || !sameState(last, vals) {
				last = vals
				say("drive: state %s", stateJSON(keys, vals))
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(1500 * time.Millisecond):
		}
	}
}

// ---- main

func main() {
	via := "vss"
	demo := false
	for i, a := range os.Args[1:] {
		if a == "--via" && i+2 < len(os.Args) {
			via = os.Args[i+2]
		}
		if a == "--demo" {
			demo = true
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dctx, dcancel := context.WithTimeout(ctx, 150*time.Second)
	client, err := dial(dctx)
	dcancel()
	if err != nil {
		fmt.Fprintf(os.Stderr, "drive: %v\n", err)
		os.Exit(1)
	}
	defer client.Close()

	var canOut *CanOut
	if via == "can" {
		canOut, err = newCanOut()
		if err != nil { // no CAN in this kernel: say so and go on without
			say("drive: no-can %s: %v", errName(err), err)
			canOut, via = nil, "vss"
		}
	}
	say("drive: ready via=%s", via)
	go watch(ctx, client)

	sent := map[string]Val{}
	errors := 0
	refused := map[string]bool{}
	handle := func(line Line) {
		values := signals(line)
		if canOut != nil {
			var onCan, rest []NV
			for _, nv := range values {
				if _, ok := onCAN[nv.Name]; ok {
					onCan = append(onCan, nv)
				} else {
					rest = append(rest, nv)
				}
			}
			if err := canOut.Send(onCan); err != nil { // periodic, as on a real bus
				errors++
				if errors <= 5 {
					say("drive: error %s: %s", errName(err), cut(err.Error(), 200))
				}
				return
			}
			values = rest
		}
		var changed []NV
		for _, nv := range values {
			if old, ok := sent[nv.Name]; (!ok || old != nv.V) && !refused[nv.Name] {
				changed = append(changed, nv)
			}
		}
		if len(changed) == 0 {
			return
		}
		err := client.Set(ctx, changed)
		if err == nil {
			for _, nv := range changed {
				sent[nv.Name] = nv.V
			}
			return
		}
		// one name this image's broker does not have fails the whole call: find it, go on without it
		for _, nv := range changed {
			err := client.Set(ctx, []NV{nv})
			if err == nil {
				sent[nv.Name] = nv.V
				continue
			}
			if r, ok := err.(*Refusal); ok {
				refused[nv.Name] = true
				say("drive: skipped %s (%s)", nv.Name, cut(r.Reason, 120))
				continue
			}
			// the broker did not answer: not the name's fault, try again with the next line
			errors++
			if errors <= 5 {
				say("drive: error %s: %s", errName(err), cut(err.Error(), 200))
			}
		}
	}

	if demo {
		demoLines(handle) // never ends: the process is stopped from outside
		return
	}
	s := newSlot()
	go s.read(os.Stdin)
	s.lines(handle)

	cancel() // the watcher
	// the page closed the feed: parked, engine off
	parked := signals(Line{"speed": 0.0, "rpm": 0.0, "gear": 0.0, "left": false, "right": false, "hazard": false})
	pctx, pcancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer pcancel()
	if canOut != nil {
		var onCan []NV
		for _, nv := range parked {
			if _, ok := onCAN[nv.Name]; ok {
				onCan = append(onCan, nv)
			}
		}
		_ = canOut.Send(onCan)
	}
	if client.Set(pctx, parked) != nil {
		for _, nv := range parked { // one name the broker lacks must not keep the rest from being parked
			if !refused[nv.Name] {
				_ = client.Set(pctx, []NV{nv})
			}
		}
	}
	say("drive: stopped")
}

// errName is the name of the kind of error, as the page shows it after "drive: error".
func errName(err error) string {
	switch {
	case os.IsNotExist(err):
		return "FileNotFoundError"
	case os.IsPermission(err):
		return "PermissionError"
	}
	return "OSError"
}

func cut(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}
