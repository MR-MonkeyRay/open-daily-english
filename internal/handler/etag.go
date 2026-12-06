package handler

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

type renderBuffer struct {
	http.ResponseWriter
	body bytes.Buffer
}

func (w *renderBuffer) Write(p []byte) (int, error) { return w.body.Write(p) }

func renderResponse(w http.ResponseWriter, r *http.Request, format string, env lexicon.Envelope, opts formatter.Options) {
	if w.Header().Get("Cache-Control") == "no-store" {
		_ = formatter.Render(w, format, env, opts)
		return
	}

	buf := renderBuffer{ResponseWriter: w}
	if err := formatter.Render(&buf, format, env, opts); err != nil {
		writeServerError(w, r, http.StatusInternalServerError, "Response Encoding Error", "response encoding", err)
		return
	}
	// Hash the representation, not the input: negotiation and projection can
	// change the media type or bytes independently of the edition or dataset.
	h := sha256.New()
	h.Write([]byte(w.Header().Get("Content-Type")))
	h.Write([]byte{0})
	h.Write(buf.body.Bytes())
	tag := fmt.Sprintf(`"%x"`, h.Sum(nil))
	w.Header().Set("ETag", tag)
	// The gateway may apply gzip. Keep the same Vary dimensions on 200 and 304.
	w.Header().Add("Vary", "Accept-Encoding")
	if matchesETag(r.Header.Values("If-None-Match"), tag) {
		w.Header().Del("Content-Type")
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", strconv.Itoa(buf.body.Len()))
		return
	}
	_, _ = w.Write(buf.body.Bytes())
}

func matchesETag(values []string, tag string) bool {
	list := strings.Trim(strings.Join(values, ","), " \t")
	if list == "*" {
		return true
	}
	for list != "" {
		list = strings.TrimLeft(list, " \t,")
		list = strings.TrimPrefix(list, "W/")
		if !strings.HasPrefix(list, `"`) {
			break
		}
		// Commas inside opaque tags are part of the tag, not separators.
		opaque, rest, ok := strings.Cut(list[1:], `"`)
		if !ok {
			break
		}
		rest = strings.TrimLeft(rest, " \t")
		if rest != "" && rest[0] != ',' {
			break
		}
		if opaque == tag[1:len(tag)-1] {
			return true
		}
		list = rest
	}
	return false
}
