// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"bufio"
	"fmt"
	"io"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

var textLineLimit = 16 << 20

// textReader reproduces TextIOWrapper(encoding="utf-8", errors="replace")
// with its default universal-newline translation while retaining streaming.
type textReader struct {
	r       *bufio.Reader
	pending error
	line    int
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
	r.line++
	line := make([]byte, 0, min(256, textLineLimit+1))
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
			line = appendLineBytes(line, []byte{'\n'}, textLineLimit+1)
			return pystr.DecodeUTF8Replace(line), nil
		case '\r':
			if next, peekErr := r.r.Peek(1); peekErr == nil && next[0] == '\n' {
				_, _ = r.r.ReadByte()
			}
			line = appendLineBytes(line, []byte{'\n'}, textLineLimit+1)
			return pystr.DecodeUTF8Replace(line), nil
		default:
			if len(line) == textLineLimit {
				return "", lineLimitError(r.line, textLineLimit)
			}
			line = appendLineBytes(line, []byte{b}, textLineLimit+1)
		}
	}
}

// appendLineBytes assumes the caller has checked the length. Cap growth as
// well, so the backing buffer does not overshoot the configured limit.
func appendLineBytes(line, fragment []byte, limit int) []byte {
	if needed := len(line) + len(fragment); needed > cap(line) {
		next := make([]byte, len(line), min(limit, max(needed, 2*cap(line))))
		copy(next, line)
		line = next
	}
	return append(line, fragment...)
}

func lineLimitError(line, limit int) error {
	return fmt.Errorf("line %d exceeds %d bytes", line, limit)
}
