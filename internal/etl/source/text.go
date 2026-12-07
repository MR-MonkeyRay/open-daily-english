// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"io"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

// textReader reproduces TextIOWrapper(encoding="utf-8", errors="replace")
// with its default universal-newline translation while retaining streaming.
type textReader struct {
	r       *bufio.Reader
	pending error
}

func newTextReader(r io.Reader) *textReader {
	return &textReader{r: bufio.NewReader(r)}
}

// readLine includes a translated trailing newline. A final unterminated line
// is returned with a nil error; EOF is reported by the following call.
func (r *textReader) readLine() (string, error) {
	if r.pending != nil {
		err := r.pending
		r.pending = nil
		return "", err
	}
	line := make([]byte, 0, 256)
	for {
		b, err := r.r.ReadByte()
		if err != nil {
			if len(line) == 0 {
				return "", err
			}
			if err != io.EOF {
				return "", err
			}
			r.pending = io.EOF
			return pystr.DecodeUTF8Replace(line), nil
		}
		switch b {
		case '\n':
			line = append(line, '\n')
			return pystr.DecodeUTF8Replace(line), nil
		case '\r':
			if next, peekErr := r.r.Peek(1); peekErr == nil && next[0] == '\n' {
				_, _ = r.r.ReadByte()
			}
			line = append(line, '\n')
			return pystr.DecodeUTF8Replace(line), nil
		default:
			line = append(line, b)
		}
	}
}
