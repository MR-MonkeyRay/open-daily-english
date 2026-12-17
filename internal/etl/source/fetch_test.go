// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func digest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestManifestMatchesPythonOrder(t *testing.T) {
	want := []Source{
		{Name: "ecdict", Filename: "ecdict.csv", URL: "https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv", SHA256: "d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc"},
		{Name: "ecdict_lemma", Filename: "lemma.en.txt", URL: "https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/lemma.en.txt", SHA256: "e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc"},
		{Name: "cefrj", Filename: "cefrj.csv", URL: "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/cefrj-vocabulary-profile-1.5.csv", SHA256: "b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498"},
		{Name: "octanove_c1c2", Filename: "octanove_c1c2.csv", URL: "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/octanove-vocabulary-profile-c1c2-1.0.csv", SHA256: "18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380"},
		{Name: "manythings_cmn", Filename: "cmn-eng.zip", URL: "https://www.manythings.org/anki/cmn-eng.zip"},
		{Name: "cc_cedict", Filename: "cedict_1_0_ts_utf-8_mdbg.txt.gz", URL: "https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz"},
		{Name: "tatoeba_eng_tags", Filename: "eng_tags.tsv.bz2", URL: "https://downloads.tatoeba.org/exports/per_language/eng/eng_tags.tsv.bz2"},
		{Name: "tatoeba_eng_cmn_links", Filename: "eng-cmn_links.tsv.bz2", URL: "https://downloads.tatoeba.org/exports/per_language/eng/eng-cmn_links.tsv.bz2"},
		{Name: "tatoeba_cmn_sentences", Filename: "cmn_sentences_detailed.tsv.bz2", URL: "https://downloads.tatoeba.org/exports/per_language/cmn/cmn_sentences_detailed.tsv.bz2"},
		{Name: "tatoeba_eng_sentences", Filename: "eng_sentences_detailed.tsv.bz2", URL: "https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences_detailed.tsv.bz2"},
		{Name: "tatoeba_cmn_tags", Filename: "cmn_tags.tsv.bz2", URL: "https://downloads.tatoeba.org/exports/per_language/cmn/cmn_tags.tsv.bz2"},
		{Name: "kaikki_zh_proverb", Filename: "kaikki-zh-proverb.jsonl", URL: "https://kaikki.org/dictionary/Chinese/pos-proverb/kaikki.org-dictionary-Chinese-by-pos-proverb.jsonl"},
		{Name: "chinese_poetry_lunyu", Filename: "lunyu.json", URL: "https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/b8594f81a89752241442f2ce267d6f66f96704ee/%E8%AE%BA%E8%AF%AD/lunyu.json", SHA256: "bc336a3839706377892719db44c48a09794a493190535a42bf1c7d4c4233e96c"},
	}
	leggeSHA256 := []string{
		"7119009e3c7501e5dec78c1b24b18f9b202c46bd6a33f408f03e024c05f87609", "d6728c35767debf8f58afdb5764e5e5edddfda51ec5b37fa3097d36ec32a1e36",
		"f3474fb519414cea742235a4220f8857d577bfd2af27d689d1b302d26bf5f2ff", "5728137c91ffb58c733dfadea5ac9383591eaff069f2dc51fca35dcf4d3894bc",
		"6635290851d95a2cc0ec319c831656e8b9f9330f9dbf46be059051fb905fccdf", "d27b2dd7836119558c48bec3e25f4f91afe3dcc984594230d692936bc7d90e03",
		"3bf45301387b6e32e2a367718b6b212d7c85740980a17637affda6b8ed5cb496", "50efe5831079f0391f40558abf6cb346073296f439e4c42efe34ce4534a7e1b2",
		"891d3ceb923421f18fc257b640cd8746a87c9dfc7b6f5c1d8a2eff8f5641a96d", "8d77483e7ed2ed40d212bd3ec253928f188f891a618e6e025914db6951d91b83",
		"bff35debb5b14048b1d1ad7cded6e5d6926c21752c0ba4b074e6a8db12a08d93", "f211f62cb87bbf98c1b507f3ff08df9ae9e917135381fdf4b24781d39338e882",
		"901e5c0046ff5c717c98a2c5e404b5fb02bbb1aa4f6f2ec403166c4ba97d18bc", "405cbf1afe04811a52dc8d1eddfd24b19001ed3d7110dd04e076e20d5b2c262f",
		"11e4947af0acc8e32f63dd893374f8b119c5c0f08aded8d731bf994a8776067c", "756d7fc06e0fb67b6e95c707dc50d1996461d41a5f0947a36df5c79bd659e551",
		"51254b71eee467f10da5833d54b016f43c9edf68698e7ef954bd4907267268de", "c5074cd1ef69a121dd5ceb3576d07004b0eb7b40cffc021dfad532aa07238390",
		"e1fbe0d70ed404075b525daa98085853f1fa690a23015fe86c150659e286c79b", "6c613a4b39c254f70176e079b91424d92d1b729a452e875f1c2684fd642478c6",
	}
	for i, digest := range leggeSHA256 {
		chapter := i + 1
		want = append(want, Source{Name: "legge_analects_" + strconv.Itoa(chapter), Filename: "legge-analects-chapter-" + strconv.Itoa(chapter) + ".xhtml", URL: leggeBase + "/chapter-" + strconv.Itoa(chapter) + ".xhtml", SHA256: digest})
	}
	if !slices.Equal(Manifest, want) {
		t.Fatalf("Manifest = %#v, want %#v", Manifest, want)
	}
}

func TestFetchPinnedSuccessAndCachedHit(t *testing.T) {
	content := []byte("word,definition\nsample,test data\n")
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = w.Write(content)
	}))
	t.Cleanup(server.Close)
	src := Source{Name: "test", Filename: "corpus.csv", URL: server.URL, SHA256: digest(content)}
	dir := t.TempDir()

	got, err := Fetch(t.Context(), src, dir, FetchOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got.Path != filepath.Join(dir, src.Filename) || got.SHA256 != src.SHA256 {
		t.Fatalf("Fetch() = %#v", got)
	}
	if info, err := os.Stat(got.Path); err != nil {
		t.Fatal(err)
	} else if mode := info.Mode().Perm(); mode != 0o644 {
		t.Fatalf("cached file mode = %o, want 644", mode)
	}
	server.Close()
	if _, err := Fetch(t.Context(), src, dir, FetchOptions{}); err != nil {
		t.Fatalf("cached Fetch: %v", err)
	}
	if calls.Load() != 1 {
		t.Fatalf("HTTP calls = %d, want 1", calls.Load())
	}
}

func TestFetchDigestMismatchPreservesDestinationAndRemovesPart(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "different")
	}))
	t.Cleanup(server.Close)
	dir := t.TempDir()
	dest := filepath.Join(dir, "corpus.csv")
	if err := os.WriteFile(dest, []byte("previous cache"), 0o600); err != nil {
		t.Fatal(err)
	}
	src := Source{Name: "test", Filename: "corpus.csv", URL: server.URL, SHA256: digest([]byte("expected"))}
	_, err := Fetch(t.Context(), src, dir, FetchOptions{})
	if err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("Fetch error = %v", err)
	}
	got, _ := os.ReadFile(dest)
	if string(got) != "previous cache" {
		t.Fatalf("destination = %q", got)
	}
	parts, _ := filepath.Glob(filepath.Join(dir, "*.part"))
	if len(parts) != 0 {
		t.Fatalf("leftover parts: %v", parts)
	}
}

func TestFetchRollingETag304Reuse(t *testing.T) {
	content := zipBody(t, "cached")
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if calls.Load() == 1 {
			w.Header().Set("ETag", `"current"`)
			w.Header().Set("Last-Modified", "Wed, 21 Oct 2015 07:28:00 GMT")
			_, _ = w.Write(content)
			return
		}
		if r.Header.Get("If-None-Match") != `"current"` || r.Header.Get("If-Modified-Since") == "" {
			t.Errorf("conditional headers = %#v", r.Header)
		}
		w.WriteHeader(http.StatusNotModified)
	}))
	t.Cleanup(server.Close)
	src := Source{Name: "rolling", Filename: "corpus.zip", URL: server.URL}
	dir := t.TempDir()
	first, err := Fetch(t.Context(), src, dir, FetchOptions{})
	if err != nil {
		t.Fatal(err)
	}
	second, err := Fetch(t.Context(), src, dir, FetchOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if first.SHA256 != second.SHA256 || second.SHA256 != digest(content) {
		t.Fatalf("digests = %q, %q", first.SHA256, second.SHA256)
	}
}

func TestFetchRollingPinMismatchDoesNotSendValidators(t *testing.T) {
	content := zipBody(t, "replacement")
	src := Source{Name: "manythings_cmn", Filename: "corpus.zip", URL: "https://example.test/corpus.zip"}
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if got := r.Header.Get("If-None-Match"); got != "" {
			t.Errorf("If-None-Match = %q", got)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(content))}, nil
	})
	dir := t.TempDir()
	dest := filepath.Join(dir, "corpus.zip")
	if err := os.WriteFile(dest, []byte("stale"), 0o600); err != nil {
		t.Fatal(err)
	}
	meta := `{"url":"` + src.URL + `","sha256":"` + digest([]byte("stale")) + `","etag":"\"stale\""}`
	if err := os.WriteFile(dest+".etag.json", []byte(meta), 0o600); err != nil {
		t.Fatal(err)
	}
	opts := FetchOptions{Client: &http.Client{Transport: transport}, RollingSHA256: map[string]string{src.Name: digest(content)}}
	if _, err := Fetch(t.Context(), src, dir, opts); err != nil {
		t.Fatal(err)
	}
}

func TestRollingMetadataIgnoresFalsyValidators(t *testing.T) {
	const upstream = "https://example.test/corpus.zip"
	sidecar := writeInput(t, "corpus.zip.etag.json", `{"url":"`+upstream+`","sha256":"matching","etag":0,"last_modified":[]}`)
	headers := make(http.Header)
	if err := loadValidators(sidecar, upstream, "matching", headers); err != nil || len(headers) != 0 {
		t.Fatalf("headers = %v, error = %v", headers, err)
	}
}

func TestFetchRollingPinRejectsChangedUpstream(t *testing.T) {
	transport := roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("changed upstream"))}, nil
	})
	dir := t.TempDir()
	src := Source{Name: "cc_cedict", Filename: "corpus.txt", URL: "https://example.test/corpus.txt"}
	dest := filepath.Join(dir, src.Filename)
	if err := os.WriteFile(dest, []byte("previous cache"), 0o600); err != nil {
		t.Fatal(err)
	}
	opts := FetchOptions{Client: &http.Client{Transport: transport}, RollingSHA256: map[string]string{
		"manythings_cmn": digest([]byte("changed upstream")),
		"cc_cedict":      digest([]byte("pinned version")),
	}}
	_, err := Fetch(t.Context(), src, dir, opts)
	if err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("Fetch error = %v", err)
	}
	got, readErr := os.ReadFile(dest)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if string(got) != "previous cache" {
		t.Fatalf("destination = %q", got)
	}
	delete(opts.RollingSHA256, src.Name)
	opts.RollingSHA256["manythings_cmn"] = digest([]byte("another archive"))
	if _, err := Fetch(t.Context(), src, dir, opts); err != nil {
		t.Fatalf("unrelated rolling pin affected unpinned source: %v", err)
	}
}

func TestFetchCancellationMidBodyRemovesPart(t *testing.T) {
	started := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher := w.(http.Flusher)
		_, _ = w.Write(make([]byte, 128*1024))
		flusher.Flush()
		close(started)
		<-r.Context().Done()
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	dir := t.TempDir()
	done := make(chan error, 1)
	go func() {
		_, err := Fetch(ctx, Source{Name: "test", Filename: "corpus.csv", URL: server.URL}, dir, FetchOptions{})
		done <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("server did not start sending the response")
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		parts, _ := filepath.Glob(filepath.Join(dir, "*.part"))
		if len(parts) == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("partial file was not created before cancellation")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("Fetch error = %v", err)
	}
	parts, _ := filepath.Glob(filepath.Join(dir, "*.part"))
	if len(parts) != 0 {
		t.Fatalf("leftover parts: %v", parts)
	}
}

func TestFetchReadTimeoutCancelsStalledRequestWithoutDeadlock(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "start")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan error, 1)
	dir := t.TempDir()
	go func() {
		_, err := Fetch(ctx, Source{Name: "test", Filename: "corpus.csv", URL: server.URL}, dir, FetchOptions{Timeout: 100 * time.Millisecond})
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "read timeout") {
			t.Fatalf("Fetch error = %v", err)
		}
	case <-ctx.Done():
		t.Fatal("read timeout deadlocked until parent context deadline")
	}
}

func TestFetchSendsUserAgent(t *testing.T) {
	for _, tc := range []struct{ name, configured, want string }{
		{name: "default", want: DefaultUserAgent},
		{name: "override", configured: "corpus-test/1", want: "corpus-test/1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			userAgent := make(chan string, 1)
			content := []byte(tc.name)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				userAgent <- r.UserAgent()
				_, _ = w.Write(content)
			}))
			t.Cleanup(server.Close)
			_, err := Fetch(t.Context(), Source{Name: tc.name, Filename: tc.name, URL: server.URL, SHA256: digest(content)}, t.TempDir(), FetchOptions{UserAgent: tc.configured})
			if err != nil {
				t.Fatal(err)
			}
			if got := <-userAgent; got != tc.want {
				t.Fatalf("User-Agent = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestFetchAllStartsInManifestOrder(t *testing.T) {
	var urls []string
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		urls = append(urls, r.URL.String())
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("wrong digest")), Request: r}, nil
	})
	_, err := FetchAll(t.Context(), t.TempDir(), FetchOptions{Client: &http.Client{Transport: transport}})
	if err == nil {
		t.Fatal("FetchAll succeeded with the wrong digest")
	}
	if len(urls) != 1 || urls[0] != Manifest[0].URL {
		t.Fatalf("requested URLs = %v", urls)
	}
}

func TestFetchProxyErrorsDoNotExposeCredentials(t *testing.T) {
	for _, tc := range []struct{ scheme, key string }{
		{"https", "HTTPS_PROXY"}, {"https", "https_proxy"},
		{"http", "HTTP_PROXY"}, {"http", "http_proxy"},
		{"https", "ALL_PROXY"}, {"https", "all_proxy"},
	} {
		t.Run(tc.key, func(t *testing.T) {
			for _, key := range []string{
				"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy",
				"ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "REQUEST_METHOD",
			} {
				t.Setenv(key, "")
			}
			t.Setenv(tc.key, "http://user:s3cret@[bad")
			src := Source{Name: "corpus", Filename: "corpus.csv", URL: tc.scheme + "://upstream.invalid/corpus"}
			_, err := Fetch(t.Context(), src, t.TempDir(), FetchOptions{})
			if err == nil || !strings.Contains(err.Error(), "invalid proxy address in "+tc.key) {
				t.Fatal("Fetch did not name the invalid proxy variable")
			}
			if strings.Contains(err.Error(), "s3cret") || strings.Contains(err.Error(), "@[bad") {
				t.Fatal("Fetch exposed the proxy value")
			}
		})
	}
}

func TestProxyNoProxyBypass(t *testing.T) {
	for _, proxyKey := range []string{"HTTPS_PROXY", "ALL_PROXY"} {
		for _, tc := range []struct {
			rule, host string
			bypass     bool
		}{
			{"*.example.org", "sub.example.org", true},
			{"*.example.org", "example.org", false},
			{".example.org", "sub.example.org", true},
			{".example.org", "example.org", false},
			{"10.0.0.0/8", "10.3.1.2", true},
			{"10.0.0.0/8", "192.0.2.2", false},
			{"", "127.0.0.1", true},
		} {
			t.Run(proxyKey+"/"+tc.rule+"/"+tc.host, func(t *testing.T) {
				values := map[string]string{proxyKey: "proxy.example:8080", "NO_PROXY": tc.rule}
				target := &url.URL{Scheme: "https", Host: tc.host}
				proxy, err := selectProxy(target, func(key string) string { return values[key] })
				if err != nil {
					t.Fatal(err)
				}
				if (proxy == nil) != tc.bypass || proxy != nil && proxy.String() != "http://proxy.example:8080" {
					t.Fatalf("proxy = %v, bypass = %v", proxy, tc.bypass)
				}
			})
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func zipBody(t *testing.T, content string) []byte {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	member, err := z.Create("corpus.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(member, content); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestFetchRejectsNon200Responses(t *testing.T) {
	for _, status := range []int{http.StatusCreated, http.StatusNoContent, http.StatusPartialContent, http.StatusNotModified} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(status)
			}))
			t.Cleanup(server.Close)
			src := Source{Name: "test", Filename: "corpus.csv", URL: server.URL}
			dest := writeInput(t, src.Filename, "previous")
			_, err := Fetch(t.Context(), src, filepath.Dir(dest), FetchOptions{})
			if err == nil || !strings.Contains(err.Error(), "HTTP "+strconv.Itoa(status)) {
				t.Fatalf("Fetch error = %v", err)
			}
			assertFileContents(t, dest, "previous")
		})
	}
}

func TestFetchRedirectLimits(t *testing.T) {
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("followed a downgrade to HTTP")
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(plain.Close)
	tls := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, plain.URL, http.StatusFound)
	}))
	t.Cleanup(tls.Close)
	src := Source{Name: "test", Filename: "corpus.csv", URL: tls.URL}
	_, err := Fetch(t.Context(), src, t.TempDir(), FetchOptions{Client: tls.Client()})
	if err == nil || !strings.Contains(err.Error(), "refusing redirect") {
		t.Fatalf("TLS redirect error = %v", err)
	}

	chain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, err := strconv.Atoi(r.URL.Query().Get("remaining"))
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if n == 0 {
			_, _ = io.WriteString(w, "done")
			return
		}
		http.Redirect(w, r, "/?remaining="+strconv.Itoa(n-1), http.StatusFound)
	}))
	t.Cleanup(chain.Close)
	src.URL = chain.URL + "/?remaining=20"
	if _, err := Fetch(t.Context(), src, t.TempDir(), FetchOptions{}); err != nil {
		t.Fatal(err)
	}
	src.URL = chain.URL + "/?remaining=21"
	if _, err := Fetch(t.Context(), src, t.TempDir(), FetchOptions{}); err == nil || !strings.Contains(err.Error(), "after 20 redirects") {
		t.Fatalf("redirect error = %v", err)
	}
}

func TestFetchLimitsDecodedDownloadBytes(t *testing.T) {
	const limit = 1024
	for _, n := range []int{limit, limit + 1} {
		t.Run(strconv.Itoa(n), func(t *testing.T) {
			body := strings.Repeat("a", n)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Accept-Encoding") != "gzip" {
					t.Error("default client did not negotiate gzip")
				}
				w.Header().Set("Content-Encoding", "gzip")
				gz := gzip.NewWriter(w)
				_, writeErr := io.WriteString(gz, body)
				if err := gz.Close(); err != nil || writeErr != nil {
					t.Errorf("writing gzip: %v, %v", writeErr, err)
				}
			}))
			t.Cleanup(server.Close)
			dest := writeInput(t, "corpus.csv", "previous")
			src := Source{Name: "test", Filename: filepath.Base(dest), URL: server.URL}
			_, err := Fetch(t.Context(), src, filepath.Dir(dest), FetchOptions{downloadBytes: limit})
			if n == limit {
				if err != nil {
					t.Fatal(err)
				}
				assertFileContents(t, dest, body)
			} else {
				if err == nil || !strings.Contains(err.Error(), "download exceeds 1024 bytes") {
					t.Fatalf("Fetch error = %v", err)
				}
				assertFileContents(t, dest, "previous")
			}
		})
	}
}

func TestFetchOverallDeadlineDuringActiveDownload(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tick := time.NewTicker(5 * time.Millisecond)
		defer tick.Stop()
		for {
			if _, err := io.WriteString(w, "more data"); err != nil {
				return
			}
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
				return
			case <-tick.C:
			}
		}
	}))
	t.Cleanup(server.Close)
	dest := writeInput(t, "corpus.csv", "previous")
	src := Source{Name: "test", Filename: filepath.Base(dest), URL: server.URL}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	_, err := Fetch(ctx, src, filepath.Dir(dest), FetchOptions{Timeout: time.Second, downloadTime: 100 * time.Millisecond})
	if !errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
		t.Fatalf("download deadline error = %v, parent = %v", err, ctx.Err())
	}
	assertFileContents(t, dest, "previous")
}

func TestFetchRejectsInvalidZIPBeforeReplace(t *testing.T) {
	previous := zipBody(t, "previous")
	dest := writeInput(t, "corpus.zip", string(previous))
	const previousMeta = "{}"
	sidecar := dest + ".etag.json"
	if err := os.WriteFile(sidecar, []byte(previousMeta), 0o600); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("ETag", "`bad`")
		_, _ = io.WriteString(w, "upstream error page")
	}))
	t.Cleanup(server.Close)
	src := Source{Name: "test", Filename: filepath.Base(dest), URL: server.URL}
	_, err := Fetch(t.Context(), src, filepath.Dir(dest), FetchOptions{})
	if err == nil || !strings.Contains(err.Error(), "invalid ZIP download") {
		t.Fatalf("Fetch error = %v", err)
	}
	assertFileContents(t, dest, string(previous))
	assertFileContents(t, sidecar, previousMeta)
	parts, err := filepath.Glob(dest + ".*.part")
	if err != nil || len(parts) != 0 {
		t.Fatalf("parts = %v, error = %v", parts, err)
	}
}

func TestFetchIgnoresUnboundRollingValidators(t *testing.T) {
	oldBody, replacedBody := zipBody(t, "old"), zipBody(t, "replacement")
	for _, change := range []string{"cached file changed", "legacy metadata lacks digest"} {
		t.Run(change, func(t *testing.T) {
			dest := writeInput(t, "corpus.zip", string(oldBody))
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("If-None-Match") != "" || r.Header.Get("If-Modified-Since") != "" {
					t.Error("sent validators for a different or unknown digest")
				}
				_, _ = w.Write(replacedBody)
			}))
			t.Cleanup(server.Close)
			meta := map[string]string{"url": server.URL, "etag": `"old"`, "last_modified": "Wed, 21 Oct 2015 07:28:00 GMT"}
			if change == "cached file changed" {
				meta["sha256"] = digest(oldBody)
				if err := os.WriteFile(dest, zipBody(t, "locally edited"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			data, err := json.Marshal(meta)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(dest+".etag.json", data, 0o600); err != nil {
				t.Fatal(err)
			}
			src := Source{Name: "test", Filename: filepath.Base(dest), URL: server.URL}
			if _, err := Fetch(t.Context(), src, filepath.Dir(dest), FetchOptions{}); err != nil {
				t.Fatal(err)
			}
			assertFileContents(t, dest, string(replacedBody))
		})
	}
}

func TestFetchReplacesMetadataSymlinkWithoutWritingThroughIt(t *testing.T) {
	body := zipBody(t, "new")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("ETag", `"new"`)
		_, _ = w.Write(body)
	}))
	t.Cleanup(server.Close)
	dest := writeInput(t, "corpus.zip", "stale")
	target := writeInput(t, "unrelated", "leave intact")
	metaPath := dest + ".etag.json"
	if err := os.Symlink(target, metaPath); err != nil {
		t.Fatal(err)
	}
	src := Source{Name: "test", Filename: filepath.Base(dest), URL: server.URL}
	if _, err := Fetch(t.Context(), src, filepath.Dir(dest), FetchOptions{}); err != nil {
		t.Fatal(err)
	}
	assertFileContents(t, target, "leave intact")
	info, err := os.Lstat(metaPath)
	if err != nil {
		t.Fatal(err)
	}
	if !info.Mode().IsRegular() {
		t.Fatalf("metadata has mode %v", info.Mode())
	}
	data, err := os.ReadFile(metaPath)
	if err != nil {
		t.Fatal(err)
	}
	var meta map[string]string
	if err := json.Unmarshal(data, &meta); err != nil || meta["sha256"] != digest(body) || meta["etag"] != `"new"` {
		t.Fatalf("metadata = %v, error = %v", meta, err)
	}
}

func TestFetchRemovesOnlyStalePartsForItsSource(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	for name, age := range map[string]time.Duration{
		"corpus.csv.stale.part": 25 * time.Hour,
		"corpus.csv.fresh.part": time.Hour,
		"other.csv.stale.part":  25 * time.Hour,
	} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, now.Add(-age), now.Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if _, err := os.Stat(filepath.Join(dir, "corpus.csv.stale.part")); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("stale part still exists or could not be checked: %v", err)
		}
		_, _ = io.WriteString(w, "new")
	}))
	t.Cleanup(server.Close)
	src := Source{Name: "test", Filename: "corpus.csv", URL: server.URL}
	if _, err := Fetch(t.Context(), src, dir, FetchOptions{}); err != nil {
		t.Fatal(err)
	}
	assertFileContents(t, filepath.Join(dir, "corpus.csv.fresh.part"), "")
	assertFileContents(t, filepath.Join(dir, "other.csv.stale.part"), "")
}

func assertFileContents(t *testing.T, path, want string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil || string(data) != want {
		t.Fatalf("%s contents = %q, want %q (error: %v)", path, data, want, err)
	}
}
