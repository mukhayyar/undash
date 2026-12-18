# drive: the car feed, compiled

A Go port of [`web/guest/drive.py`](../../web/guest/drive.py) (which is the specification): reads the
simulated car's state as JSON lines on stdin and puts it into AGL's KUKSA databroker (`--via vss`) or
sends part of it as CAN frames on `can0` (`--via can`). Same command line, same stdout lines
(`drive: ready via=...`, `drive: state {...}`, `drive: skipped NAME (...)`, `drive: error ...`,
`drive: no-can ...`, `drive: busy, N older updates skipped so far`, `drive: stopped`).

Why: Python needs 20 s to over 100 s to start under emulation (kuksa_client and grpc imports); this
binary is ready in well under a second.

## Build

One static linux/arm64 binary, no cgo (Go 1.26 or newer; from the repository root):

```sh
cd guest-src/drive
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "-s -w" -o ../../web/guest/drive-arm64 .
gzip -9 -k -f ../../web/guest/drive-arm64        # drive-arm64.gz, for the page to ship
```

Tests (no guest needed): `go test ./...`

## Layout

| file | what |
|---|---|
| `main.go` | command line, the newest-line-only stdin reader, the main loop, `--demo`, the HVAC watcher |
| `signals.go` | `signals()`: the page's line to VSS names and values (rounding/quantising as in Python) |
| `kuksa.go` | `kuksa.val.v1` client: TLS with `/etc/kuksa-val/CA.pem`, `authorization: Bearer <token>`, data types from metadata (cached), `Set`/`Get` |
| `can.go` | DBC parser (`BO_`, `SG_`), frame encoder (Intel and Motorola bit numbering), `AF_CAN` raw socket, `can0`/provider set-up |
| `kuksa/val/v1/*.pb.go` | generated, committed, so building needs no protoc |
| `proto/` | the two proto files the code is generated from |
| `testdata/` | `agl-vcar.dbc` (from the AGL image), a synthetic DBC, and expectations made by drive.py's own `signals()` and by cantools |

Dependencies: `google.golang.org/grpc`, `google.golang.org/protobuf`, `golang.org/x/sys`.

## Regenerating the protobuf code

The protos are `kuksa/val/v1/types.proto` and `val.proto` of
[eclipse-kuksa/kuksa-proto](https://github.com/eclipse-kuksa/kuksa-proto) commit
`28bf76ae57085dad425eedd95bc7bd442e1314a7` (the one eclipse-kuksa/kuksa-databroker's `proto`
submodule points to), with only `option go_package` changed to `undash/drive/kuksa/val/v1;kuksav1`.

```sh
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.12
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.2
protoc -I proto -I <dir with google/protobuf/timestamp.proto> \
  --go_out=. --go_opt=module=undash/drive \
  --go-grpc_out=. --go-grpc_opt=module=undash/drive,require_unimplemented_servers=false \
  proto/kuksa/val/v1/types.proto proto/kuksa/val/v1/val.proto
```

## Where it differs from drive.py

- A name the broker does not know, or a value that does not fit its type, is skipped the same way; the text in
  the parentheses is the broker's reason (`not_found`) where Python prints the exception class
  (`VSSClientError`). A broker that does not answer (unavailable, timeout) is *not* a reason to give a name up
  for good: it is counted as an `error` and the values go out again with the next line.
- The HVAC watcher keeps what it got when some of the names are unknown to the broker; Python's
  `get_current_values` raises on the first unknown name and shows none.
- Every call has a 30 s limit. A line that is valid JSON but not an object, and fields of the wrong type,
  are ignored; Python would raise.
- When parking on stdin EOF, a name the broker lacks does not keep the others from being parked.
