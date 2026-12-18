package main

import (
	"io"
	"strconv"
)

func ioPipe() (*io.PipeReader, *io.PipeWriter) { return io.Pipe() }
func itoa(i int) string                        { return strconv.Itoa(i) }
