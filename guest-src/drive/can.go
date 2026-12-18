package main

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

const (
	dbcPath = "/usr/share/dbc/agl-vcar.dbc"
	canIf   = "can0"
)

// onCAN: the signals that travel as CAN frames in "can" mode: VSS name -> (DBC message, DBC signal).
var onCAN = map[string][2]string{
	"Vehicle.Speed": {"Vehicle_Status_1", "PT_VehicleSpeed"},
	"Vehicle.Powertrain.CombustionEngine.Speed":                {"Vehicle_Status_2", "PT_EngineSpeed"},
	"Vehicle.Body.Lights.DirectionIndicator.Left.IsSignaling":  {"Vehicle_Status_3", "PT_LeftTurnOn"},
	"Vehicle.Body.Lights.DirectionIndicator.Right.IsSignaling": {"Vehicle_Status_3", "PT_RightTurnOn"},
	"Vehicle.Body.Lights.Hazard.IsSignaling":                   {"Vehicle_Status_3", "PT_HazardOn"},
	"Vehicle.Powertrain.Transmission.SelectedGear":             {"Transmission", "Gear"},
}

// DBC signal and message, as far as encoding needs them.
type dbcSignal struct {
	Name      string
	Start     int
	Length    int
	BigEndian bool // @0 (Motorola); @1 is little endian (Intel)
	Signed    bool
	Factor    float64
	Offset    float64
}

type dbcMessage struct {
	ID      uint32
	Name    string
	DLC     int
	Signals []*dbcSignal
}

type dbc struct {
	ByName map[string]*dbcMessage
}

var (
	boRe = regexp.MustCompile(`^\s*BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)`)
	sgRe = regexp.MustCompile(`^\s*SG_\s+(\w+)\s*(?:[mM]\d*\s*)*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(\s*([^,\s]+)\s*,\s*([^)\s]+)\s*\)`)
)

// parseDBC reads the BO_ and SG_ lines of a DBC file.
func parseDBC(path string) (*dbc, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	db := &dbc{ByName: map[string]*dbcMessage{}}
	var cur *dbcMessage
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<16), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if m := boRe.FindStringSubmatch(line); m != nil {
			id, _ := strconv.ParseUint(m[1], 10, 32)
			dlc, _ := strconv.Atoi(m[3])
			// bit 31 marks an extended identifier in a DBC; the frames here are standard ones
			cur = &dbcMessage{ID: uint32(id), Name: m[2], DLC: dlc}
			db.ByName[cur.Name] = cur
			continue
		}
		if m := sgRe.FindStringSubmatch(line); m != nil && cur != nil {
			start, _ := strconv.Atoi(m[2])
			length, _ := strconv.Atoi(m[3])
			factor, e1 := strconv.ParseFloat(m[6], 64)
			offset, e2 := strconv.ParseFloat(m[7], 64)
			if e1 != nil || e2 != nil {
				return nil, fmt.Errorf("%s: bad scaling in %q", path, strings.TrimSpace(line))
			}
			cur.Signals = append(cur.Signals, &dbcSignal{Name: m[1], Start: start, Length: length,
				BigEndian: m[4] == "0", Signed: m[5] == "-", Factor: factor, Offset: offset})
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(line), "BO_") {
			cur = nil // a message line this parser does not understand: do not attach signals to the previous one
		}
	}
	return db, sc.Err()
}

// setBits writes the low `length` bits of raw into data at the signal's position.
func (s *dbcSignal) pack(data []byte, raw uint64) error {
	for i := 0; i < s.Length; i++ {
		var pos int
		if s.BigEndian {
			// DBC's Motorola numbering: the start bit is the most significant bit; the bits then run
			// down to bit 0 of a byte and go on at bit 7 of the next byte.
			pos = s.Start
			for k := 0; k < i; k++ {
				if pos%8 == 0 {
					pos += 15
				} else {
					pos--
				}
			}
			bit := (raw >> uint(s.Length-1-i)) & 1
			if err := setBit(data, pos, bit); err != nil {
				return err
			}
		} else {
			pos = s.Start + i
			if err := setBit(data, pos, (raw>>uint(i))&1); err != nil {
				return err
			}
		}
	}
	return nil
}

func setBit(data []byte, pos int, bit uint64) error {
	if pos < 0 || pos/8 >= len(data) {
		return fmt.Errorf("signal does not fit in the frame (bit %d of %d bytes)", pos, len(data))
	}
	if bit != 0 {
		data[pos/8] |= 1 << uint(pos%8)
	} else {
		data[pos/8] &^= 1 << uint(pos%8)
	}
	return nil
}

// raw gives the signal's raw integer for a physical value, like cantools: (value - offset) / factor,
// rounded half to even. A raw value that does not fit the signal is an error, as in cantools.
func (s *dbcSignal) raw(value float64) (uint64, error) {
	scaled := float64(value-s.Offset) / s.Factor
	if math.IsNaN(scaled) || math.IsInf(scaled, 0) {
		return 0, fmt.Errorf("signal %s: value %v cannot be encoded", s.Name, value)
	}
	r := math.RoundToEven(scaled)
	if s.Length >= 64 {
		return 0, fmt.Errorf("signal %s: %d bits are not supported", s.Name, s.Length)
	}
	if s.Signed {
		lim := math.Ldexp(1, s.Length-1)
		if r < -lim || r >= lim {
			return 0, fmt.Errorf("Signed integer value %.0f out of range.", r)
		}
		return uint64(int64(r)) & (1<<uint(s.Length) - 1), nil
	}
	if r < 0 {
		return 0, fmt.Errorf("can't convert negative int to unsigned")
	}
	if r >= math.Ldexp(1, s.Length) {
		return 0, fmt.Errorf("Unsigned integer value %.0f out of range.", r)
	}
	return uint64(r), nil
}

// Encode gives the frame data of a message; a signal not in values has the physical value 0 (so the
// raw value is whatever 0 maps to, not necessarily 0), as drive.py has it.
func (m *dbcMessage) Encode(values map[string]float64) ([]byte, error) {
	if m.DLC < 0 || m.DLC > 8 {
		return nil, fmt.Errorf("message %s: unsupported length %d", m.Name, m.DLC)
	}
	data := make([]byte, m.DLC)
	for _, s := range m.Signals {
		raw, err := s.raw(values[s.Name])
		if err == nil {
			err = s.pack(data, raw)
		}
		if err != nil {
			return nil, fmt.Errorf("message %s signal %s: %w", m.Name, s.Name, err)
		}
	}
	return data, nil
}

// CanOut encodes signals with the DBC and sends the frames; it starts what receives them.
type CanOut struct {
	db *dbc
	fd int
}

func run(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg != "" {
			return fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, msg)
		}
		return fmt.Errorf("%s %s: %v", name, strings.Join(args, " "), err)
	}
	return nil
}

func newCanOut() (*CanOut, error) {
	if _, err := os.Stat("/sys/class/net/" + canIf); err != nil {
		if err := run("ip", "link", "add", "dev", canIf, "type", "vcan"); err != nil {
			return nil, err
		}
	}
	if err := run("ip", "link", "set", "up", canIf); err != nil {
		return nil, err
	}
	// undash masks the provider on images for a kernel without CAN; lift that and start it
	mask := "/etc/systemd/system/kuksa-can-provider.service"
	if target, err := os.Readlink(mask); err == nil && target == "/dev/null" {
		os.Remove(mask)
		_ = run("systemctl", "daemon-reload")
	}
	_ = run("systemctl", "start", "--no-block", "kuksa-can-provider.service")

	db, err := parseDBC(dbcPath)
	if err != nil {
		return nil, err
	}
	for _, sm := range onCAN {
		if db.ByName[sm[0]] == nil {
			return nil, fmt.Errorf("%s: no message %s", dbcPath, sm[0])
		}
	}
	fd, err := unix.Socket(unix.AF_CAN, unix.SOCK_RAW, unix.CAN_RAW)
	if err != nil {
		return nil, fmt.Errorf("socket(AF_CAN): %w", err)
	}
	ifc, err := unix.NewIfreq(canIf)
	if err == nil {
		err = unix.IoctlIfreq(fd, unix.SIOCGIFINDEX, ifc)
	}
	if err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("%s: %w", canIf, err)
	}
	if err := unix.Bind(fd, &unix.SockaddrCAN{Ifindex: int(ifc.Uint32())}); err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("bind %s: %w", canIf, err)
	}
	// this end only writes: take no incoming frames into the socket's queue (an empty filter list)
	_ = unix.SetsockoptString(fd, unix.SOL_CAN_RAW, unix.CAN_RAW_FILTER, "")
	return &CanOut{db: db, fd: fd}, nil
}

// Frame is one CAN frame, ready to send.
type Frame struct {
	ID   uint32
	Data []byte
}

// Frames encodes the values (by VSS name, only names in onCAN) as one frame per DBC message, in the
// order the messages first appear. A frame that cannot be encoded comes back with an error; the
// frames before it are returned too.
func (c *CanOut) Frames(values []NV) ([]Frame, error) {
	byMessage := map[string]map[string]float64{}
	var order []string
	for _, nv := range values {
		sm, ok := onCAN[nv.Name]
		if !ok {
			return nil, fmt.Errorf("KeyError: %s", nv.Name)
		}
		if byMessage[sm[0]] == nil {
			byMessage[sm[0]] = map[string]float64{}
			order = append(order, sm[0])
		}
		byMessage[sm[0]][sm[1]] = nv.V.Float()
	}
	var frames []Frame
	for _, name := range order {
		m := c.db.ByName[name]
		if m == nil {
			return frames, fmt.Errorf("KeyError: %s", name)
		}
		data, err := m.Encode(byMessage[name])
		if err != nil {
			return frames, err
		}
		frames = append(frames, Frame{m.ID, data})
	}
	return frames, nil
}

// Send writes the frames to the bus. As in drive.py, a frame that cannot be encoded stops the rest
// (the ones before it have gone out).
func (c *CanOut) Send(values []NV) error {
	frames, encErr := c.Frames(values)
	for _, f := range frames {
		// struct can_frame: can_id (u32, host order), can_dlc (u8), 3 bytes padding, data[8]
		var buf [16]byte
		binary.NativeEndian.PutUint32(buf[0:4], f.ID)
		buf[4] = byte(len(f.Data))
		copy(buf[8:], f.Data)
		for {
			_, err := unix.Write(c.fd, buf[:])
			if err == syscall.EINTR {
				continue
			}
			if err != nil {
				return fmt.Errorf("write %s: %w", canIf, err)
			}
			break
		}
	}
	return encErr
}
