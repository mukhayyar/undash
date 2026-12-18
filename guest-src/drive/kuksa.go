package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"math"
	"os"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/status"

	kv1 "undash/drive/kuksa/val/v1"
)

const (
	tokenPath = "/etc/xdg/AGL/agl-vss-helper/agl-vss-helper.token" // may write every signal
	caPath    = "/etc/kuksa-val/CA.pem"
	brokerURL = "passthrough:///localhost:55555"
	rpcTime   = 30 * time.Second
)

// bearer sends the token as "authorization: Bearer ..." on every call.
type bearer struct{ token string }

func (b bearer) GetRequestMetadata(context.Context, ...string) (map[string]string, error) {
	return map[string]string{"authorization": "Bearer " + b.token}, nil
}
func (bearer) RequireTransportSecurity() bool { return true }

// Refusal is what the broker (or the metadata lookup) says to a name it will not take: the name is
// then left out for good. Anything else (a broken connection, a timeout) is a plain error.
type Refusal struct{ Reason string }

func (r *Refusal) Error() string { return r.Reason }

// Client talks to the databroker's kuksa.val.v1 API.
type Client struct {
	conn *grpc.ClientConn
	val  kv1.VALClient

	mu    sync.Mutex
	types map[string]typeInfo // metadata, once per name
}

type typeInfo struct {
	dt     kv1.DataType
	refuse string // not empty: the broker does not know the name (or gave no usable type)
}

func dial(ctx context.Context) (*Client, error) {
	tokenBytes, err := os.ReadFile(tokenPath)
	if err != nil {
		return nil, err
	}
	caPEM, err := os.ReadFile(caPath)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return nil, fmt.Errorf("%s: no certificate in it", caPath)
	}
	creds := credentials.NewTLS(&tls.Config{RootCAs: pool, ServerName: "localhost", MinVersion: tls.VersionTLS12})
	conn, err := grpc.NewClient(brokerURL,
		grpc.WithTransportCredentials(creds),
		grpc.WithPerRPCCredentials(bearer{strings.TrimSpace(string(tokenBytes))}))
	if err != nil {
		return nil, err
	}
	c := newClient(conn)
	// like the Python client's ensure_startup_connection: wait for the broker to answer
	var last error
	for {
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		_, err := c.val.GetServerInfo(cctx, &kv1.GetServerInfoRequest{}, grpc.WaitForReady(true))
		cancel()
		if err == nil {
			return c, nil
		}
		// an answer of any kind (an old broker without GetServerInfo, say) means it is up
		if s, ok := status.FromError(err); ok && s.Code() != codes.Unavailable && s.Code() != codes.DeadlineExceeded && s.Code() != codes.Canceled {
			return c, nil
		}
		last = err
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("databroker not reachable: %w", last)
		case <-time.After(time.Second):
		}
	}
}

func newClient(conn *grpc.ClientConn) *Client {
	return &Client{conn: conn, val: kv1.NewVALClient(conn), types: map[string]typeInfo{}}
}

func (c *Client) Close() { c.conn.Close() }

// describe turns an RPC error into short text.
func describe(err error) string {
	if s, ok := status.FromError(err); ok {
		return s.Code().String() + ": " + s.Message()
	}
	return err.Error()
}

func entryError(e *kv1.Error) string {
	if e == nil {
		return ""
	}
	if e.Reason != "" {
		return e.Reason
	}
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("code %d", e.Code)
}

func (c *Client) getMeta(ctx context.Context, paths []string) (*kv1.GetResponse, error) {
	req := &kv1.GetRequest{}
	for _, p := range paths {
		req.Entries = append(req.Entries, &kv1.EntryRequest{Path: p, View: kv1.View_VIEW_METADATA,
			Fields: []kv1.Field{kv1.Field_FIELD_METADATA}})
	}
	return c.val.Get(ctx, req)
}

// record files what an answer says about paths. final: the answer was for one name alone, so a name it
// does not mention is unknown.
func (c *Client) record(paths []string, resp *kv1.GetResponse, final bool) {
	known := map[string]kv1.DataType{}
	for _, e := range resp.Entries {
		if e.GetMetadata() != nil {
			known[e.Path] = e.Metadata.DataType
		}
	}
	why := map[string]string{}
	for _, e := range resp.Errors {
		why[e.Path] = entryError(e.Error)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, p := range paths {
		if dt, ok := known[p]; ok {
			c.types[p] = typeInfo{dt: dt}
		} else if r, ok := why[p]; ok {
			c.types[p] = typeInfo{refuse: r}
		} else if final {
			r := entryError(resp.Error)
			if r == "" {
				r = "not_found"
			}
			c.types[p] = typeInfo{refuse: r}
		}
	}
}

// definitive: the broker said no to the request itself (as opposed to being unreachable).
func definitive(err error) bool {
	s, ok := status.FromError(err)
	if !ok {
		return false
	}
	switch s.Code() {
	case codes.Unavailable, codes.DeadlineExceeded, codes.Canceled, codes.Unknown:
		return false
	}
	return true
}

// metadata fetches (once per name) the data types of names: one call for all, then one by one for
// any name the answer did not settle (a broker may fail the whole call over one unknown name).
func (c *Client) metadata(ctx context.Context, names []string) error {
	uncached := func(from []string) []string {
		c.mu.Lock()
		defer c.mu.Unlock()
		var need []string
		seen := map[string]bool{}
		for _, n := range from {
			if _, ok := c.types[n]; !ok && !seen[n] {
				need = append(need, n)
				seen[n] = true
			}
		}
		return need
	}
	need := uncached(names)
	if len(need) == 0 {
		return nil
	}
	if resp, err := c.getMeta(ctx, need); err == nil {
		c.record(need, resp, false)
	}
	for _, p := range uncached(need) {
		resp, err := c.getMeta(ctx, []string{p})
		if err != nil {
			if definitive(err) {
				c.mu.Lock()
				c.types[p] = typeInfo{refuse: status.Code(err).String()}
				c.mu.Unlock()
				continue
			}
			return err
		}
		c.record([]string{p}, resp, true)
	}
	return nil
}

// datapoint builds the Datapoint for a value, in the type the signal is declared with.
func datapoint(dt kv1.DataType, v Val) (*kv1.Datapoint, error) {
	f := v.Float()
	if math.IsNaN(f) || math.IsInf(f, 0) {
		if dt != kv1.DataType_DATA_TYPE_FLOAT && dt != kv1.DataType_DATA_TYPE_DOUBLE {
			return nil, &Refusal{"value is not a number"}
		}
	}
	whole := func(lo, hi float64) (float64, error) {
		t := math.Trunc(f)
		if t < lo || t > hi {
			return 0, &Refusal{fmt.Sprintf("value %v out of range for %s", f, dt)}
		}
		return t, nil
	}
	dp := &kv1.Datapoint{}
	switch dt {
	case kv1.DataType_DATA_TYPE_FLOAT:
		dp.Value = &kv1.Datapoint_Float{Float: float32(f)}
	case kv1.DataType_DATA_TYPE_DOUBLE:
		dp.Value = &kv1.Datapoint_Double{Double: f}
	case kv1.DataType_DATA_TYPE_BOOLEAN:
		dp.Value = &kv1.Datapoint_Bool{Bool: f != 0}
	case kv1.DataType_DATA_TYPE_INT8:
		t, err := whole(math.MinInt8, math.MaxInt8)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Int32{Int32: int32(t)}
	case kv1.DataType_DATA_TYPE_INT16:
		t, err := whole(math.MinInt16, math.MaxInt16)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Int32{Int32: int32(t)}
	case kv1.DataType_DATA_TYPE_INT32:
		t, err := whole(math.MinInt32, math.MaxInt32)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Int32{Int32: int32(t)}
	case kv1.DataType_DATA_TYPE_INT64:
		if v.K == kInt {
			dp.Value = &kv1.Datapoint_Int64{Int64: v.I}
		} else {
			t, err := whole(-9.2e18, 9.2e18)
			if err != nil {
				return nil, err
			}
			dp.Value = &kv1.Datapoint_Int64{Int64: int64(t)}
		}
	case kv1.DataType_DATA_TYPE_UINT8:
		t, err := whole(0, math.MaxUint8)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Uint32{Uint32: uint32(t)}
	case kv1.DataType_DATA_TYPE_UINT16:
		t, err := whole(0, math.MaxUint16)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Uint32{Uint32: uint32(t)}
	case kv1.DataType_DATA_TYPE_UINT32:
		t, err := whole(0, math.MaxUint32)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Uint32{Uint32: uint32(t)}
	case kv1.DataType_DATA_TYPE_UINT64:
		t, err := whole(0, 1.8e19)
		if err != nil {
			return nil, err
		}
		dp.Value = &kv1.Datapoint_Uint64{Uint64: uint64(t)}
	case kv1.DataType_DATA_TYPE_STRING:
		dp.Value = &kv1.Datapoint_String_{String_: pyStr(v)}
	default:
		return nil, &Refusal{"unsupported data type " + dt.String()}
	}
	return dp, nil
}

// pyStr is str(value) for a string signal.
func pyStr(v Val) string {
	switch v.K {
	case kInt:
		return fmt.Sprint(v.I)
	case kBool:
		if v.B {
			return "True"
		}
		return "False"
	}
	return pyFloat(v.F)
}

// Set writes current values (FIELD_VALUE) of the names, converted to their declared types. An
// error that is a *Refusal means the broker will not take that name or value.
func (c *Client) Set(ctx context.Context, items []NV) error {
	ctx, cancel := context.WithTimeout(ctx, rpcTime)
	defer cancel()
	names := make([]string, len(items))
	for i, it := range items {
		names[i] = it.Name
	}
	if err := c.metadata(ctx, names); err != nil {
		return fmt.Errorf("metadata: %s", describe(err))
	}
	req := &kv1.SetRequest{}
	c.mu.Lock()
	infos := make([]typeInfo, len(items))
	for i, it := range items {
		infos[i] = c.types[it.Name]
	}
	c.mu.Unlock()
	for i, it := range items {
		if infos[i].refuse != "" {
			return &Refusal{infos[i].refuse}
		}
		dp, err := datapoint(infos[i].dt, it.V)
		if err != nil {
			return err
		}
		req.Updates = append(req.Updates, &kv1.EntryUpdate{
			Entry:  &kv1.DataEntry{Path: it.Name, Value: dp},
			Fields: []kv1.Field{kv1.Field_FIELD_VALUE},
		})
	}
	resp, err := c.val.Set(ctx, req)
	if err != nil {
		if s, ok := status.FromError(err); ok {
			switch s.Code() {
			case codes.Unavailable, codes.DeadlineExceeded, codes.Canceled:
			default:
				return &Refusal{describe(err)}
			}
		}
		return errors.New(describe(err))
	}
	if resp.Error != nil && (resp.Error.Code != 0 || resp.Error.Reason != "" || resp.Error.Message != "") {
		return &Refusal{entryError(resp.Error)}
	}
	if len(resp.Errors) > 0 {
		e := resp.Errors[0]
		return &Refusal{entryError(e.Error)}
	}
	return nil
}

// Read returns the current values (target=false) or the actuator targets (target=true) of names that
// have one. Names the broker does not know are left out (the Python client would fail the whole call).
func (c *Client) Read(ctx context.Context, names []string, target bool) (map[string]*kv1.Datapoint, error) {
	ctx, cancel := context.WithTimeout(ctx, rpcTime)
	defer cancel()
	view, field := kv1.View_VIEW_CURRENT_VALUE, kv1.Field_FIELD_VALUE
	if target {
		view, field = kv1.View_VIEW_TARGET_VALUE, kv1.Field_FIELD_ACTUATOR_TARGET
	}
	req := &kv1.GetRequest{}
	for _, n := range names {
		req.Entries = append(req.Entries, &kv1.EntryRequest{Path: n, View: view, Fields: []kv1.Field{field}})
	}
	resp, err := c.val.Get(ctx, req)
	if err != nil {
		return nil, err
	}
	out := map[string]*kv1.Datapoint{}
	for _, e := range resp.Entries {
		dp := e.Value
		if target {
			dp = e.ActuatorTarget
		}
		if dp != nil && dp.Value != nil {
			out[e.Path] = dp
		}
	}
	return out, nil
}
