// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/http/httpproxy"
)

const (
	// DefaultUserAgent identifies the ETL honestly to upstream hosts.
	DefaultUserAgent = "OpenDailyEnglish-ETL (+https://github.com/MR-MonkeyRay/open-daily-english)"
	defaultTimeout   = 120 * time.Second
	downloadBufSize  = 128 * 1024
)

// Source identifies one upstream file and, for immutable URLs, its SHA-256.
// An empty SHA256 identifies a rolling source.
type Source struct {
	Name     string
	Filename string
	URL      string
	SHA256   string
}

const (
	ecdictBase = "https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a"
	cefrBase   = "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f"
)

// Manifest is the ordered upstream manifest. FetchAll preserves this order.
var Manifest = []Source{
	{Name: "ecdict", Filename: "ecdict.csv", URL: ecdictBase + "/ecdict.csv", SHA256: "d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc"},
	{Name: "ecdict_lemma", Filename: "lemma.en.txt", URL: ecdictBase + "/lemma.en.txt", SHA256: "e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc"},
	{Name: "cefrj", Filename: "cefrj.csv", URL: cefrBase + "/cefrj-vocabulary-profile-1.5.csv", SHA256: "b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498"},
	{Name: "octanove_c1c2", Filename: "octanove_c1c2.csv", URL: cefrBase + "/octanove-vocabulary-profile-c1c2-1.0.csv", SHA256: "18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380"},
	{Name: "manythings_cmn", Filename: "cmn-eng.zip", URL: "https://www.manythings.org/anki/cmn-eng.zip"},
}

// FetchOptions customizes fetching. The default client honors proxy environment
// variables and follows at most 20 redirects, matching HTTPX's defaults.
type FetchOptions struct {
	Client           *http.Client
	Timeout          time.Duration
	UserAgent        string
	ManyThingsSHA256 string
}

// FetchResult identifies the cached file and its observed digest.
type FetchResult struct {
	Source string
	Path   string
	SHA256 string
}

// FetchAll fetches every manifest source in order and stops at the first error.
func FetchAll(ctx context.Context, dataDir string, opts FetchOptions) ([]FetchResult, error) {
	results := make([]FetchResult, 0, len(Manifest))
	for _, src := range Manifest {
		result, err := Fetch(ctx, src, dataDir, opts)
		if err != nil {
			return nil, fmt.Errorf("fetch %s: %w", src.Name, err)
		}
		results = append(results, result)
	}
	return results, nil
}

// Fetch downloads one source after checking the cache and verifying its digest.
func Fetch(ctx context.Context, src Source, dataDir string, opts FetchOptions) (FetchResult, error) {
	dest := filepath.Join(dataDir, src.Filename)
	expected := src.SHA256
	rolling := expected == ""
	if rolling {
		expected = opts.ManyThingsSHA256
	}

	var cached *fileFingerprint
	if expected != "" {
		fp, err := fingerprint(dest)
		if err == nil {
			cached = &fp
		} else if !errors.Is(err, os.ErrNotExist) {
			return FetchResult{}, err
		}
	}
	if !rolling && cached != nil && cached.digest == expected {
		logSource("Cached", src, *cached)
		return FetchResult{Source: src.Name, Path: dest, SHA256: cached.digest}, nil
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return FetchResult{}, err
	}

	headers := make(http.Header)
	userAgent := strings.TrimSpace(opts.UserAgent)
	if userAgent == "" {
		userAgent = DefaultUserAgent
	}
	headers.Set("User-Agent", userAgent)
	metaPath := dest + ".etag.json"
	if rolling && fileExists(dest) && (expected == "" || cached != nil && cached.digest == expected) && fileExists(metaPath) {
		if err := loadValidators(metaPath, src.URL, headers); err != nil {
			return FetchResult{}, err
		}
	}

	requestCtx, cancelRequest := context.WithCancel(ctx)
	defer cancelRequest()
	req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, src.URL, nil)
	if err != nil {
		return FetchResult{}, err
	}
	req.Header = headers
	client, timeout, closeIdle := fetchClient(opts)
	defer closeIdle()
	resp, err := client.Do(req)
	if err != nil {
		return FetchResult{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	conditional := headers.Get("If-None-Match") != "" || headers.Get("If-Modified-Since") != ""
	if resp.StatusCode == http.StatusNotModified && conditional {
		if cached == nil {
			fp, fpErr := fingerprint(dest)
			if fpErr != nil {
				return FetchResult{}, fpErr
			}
			cached = &fp
		}
		logSource("Cached", src, *cached)
		return FetchResult{Source: src.Name, Path: dest, SHA256: cached.digest}, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return FetchResult{}, fmt.Errorf("GET %s: HTTP %s", src.URL, resp.Status)
	}

	part, err := os.CreateTemp(dataDir, src.Filename+".*.part")
	if err != nil {
		return FetchResult{}, err
	}
	partPath := part.Name()
	defer func() { _ = os.Remove(partPath) }()
	hash := sha256.New()
	body := io.Reader(resp.Body)
	if timeout > 0 {
		body = &timeoutReader{body: resp.Body, cancel: cancelRequest, timeout: timeout}
	}
	size, copyErr := io.CopyBuffer(io.MultiWriter(part, hash), body, make([]byte, downloadBufSize))
	if copyErr == nil {
		copyErr = part.Sync()
	}
	if closeErr := part.Close(); copyErr == nil {
		copyErr = closeErr
	}
	if copyErr != nil {
		return FetchResult{}, copyErr
	}
	observed := hex.EncodeToString(hash.Sum(nil))
	logSource("Downloaded", src, fileFingerprint{digest: observed, size: size})
	if expected != "" && observed != expected {
		return FetchResult{}, fmt.Errorf("SHA-256 mismatch for %s: expected %s, got %s", src.URL, expected, observed)
	}
	if err := ctx.Err(); err != nil {
		return FetchResult{}, err
	}
	if err := os.Rename(partPath, dest); err != nil {
		return FetchResult{}, err
	}
	if rolling {
		if err := saveValidators(metaPath, src.URL, resp.Header.Get("ETag"), resp.Header.Get("Last-Modified")); err != nil {
			return FetchResult{}, err
		}
	}
	return FetchResult{Source: src.Name, Path: dest, SHA256: observed}, nil
}

func logSource(action string, src Source, fp fileFingerprint) {
	log.Printf("%s %s: sha256=%s size=%d bytes", action, src.URL, fp.digest, fp.size)
}

type fileFingerprint struct {
	digest string
	size   int64
}

func fingerprint(path string) (fileFingerprint, error) {
	f, err := os.Open(path)
	if err != nil {
		return fileFingerprint{}, err
	}
	defer func() { _ = f.Close() }()
	hash := sha256.New()
	size, err := io.Copy(hash, f)
	if err != nil {
		return fileFingerprint{}, err
	}
	return fileFingerprint{digest: hex.EncodeToString(hash.Sum(nil)), size: size}, nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func loadValidators(path, sourceURL string, headers http.Header) error {
	data, err := os.ReadFile(path)
	if err != nil || !utf8.Valid(data) {
		return nil
	}
	var meta map[string]any
	if err := json.Unmarshal(data, &meta); err != nil {
		return nil
	}
	urlValue, ok := meta["url"].(string)
	if !ok || urlValue != sourceURL {
		return nil
	}
	for key, header := range map[string]string{"etag": "If-None-Match", "last_modified": "If-Modified-Since"} {
		value := meta[key]
		if !jsonTruthy(value) {
			continue
		}
		text, ok := value.(string)
		if !ok {
			return fmt.Errorf("invalid %s cache metadata: expected string", key)
		}
		headers.Set(header, text)
	}
	return nil
}

func saveValidators(path, sourceURL, etag, lastModified string) error {
	type metadata struct {
		URL          string  `json:"url"`
		ETag         *string `json:"etag"`
		LastModified *string `json:"last_modified"`
	}
	meta := metadata{URL: sourceURL}
	if etag != "" {
		meta.ETag = &etag
	}
	if lastModified != "" {
		meta.LastModified = &lastModified
	}
	data, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

func fetchClient(opts FetchOptions) (*http.Client, time.Duration, func()) {
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	if opts.Client != nil {
		return opts.Client, timeout, func() {}
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = proxyFromEnvironment
	transport.DialContext = (&net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second}).DialContext
	transport.TLSHandshakeTimeout = timeout
	transport.ResponseHeaderTimeout = timeout
	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(_ *http.Request, via []*http.Request) error {
			if len(via) > 20 {
				return errors.New("stopped after 20 redirects")
			}
			return nil
		},
	}
	return client, timeout, transport.CloseIdleConnections
}

func proxyFromEnvironment(req *http.Request) (*url.URL, error) {
	return selectProxy(req.URL, os.Getenv)
}

func selectProxy(target *url.URL, getenv func(string) string) (*url.URL, error) {
	firstSet := func(keys ...string) (key, value string) {
		for _, key := range keys {
			if value := getenv(key); value != "" {
				return key, value
			}
		}
		return "", ""
	}
	var key, raw string
	switch target.Scheme {
	case "http":
		key, raw = firstSet("HTTP_PROXY", "http_proxy")
	case "https":
		key, raw = firstSet("HTTPS_PROXY", "https_proxy")
	default:
		return nil, nil
	}
	if raw == "" {
		key, raw = firstSet("ALL_PROXY", "all_proxy")
	}
	if raw == "" {
		return nil, nil
	}

	_, noProxy := firstSet("NO_PROXY", "no_proxy")
	// Match bypass rules before parsing the selected value. A placeholder
	// keeps the matcher independent of any malformed or sensitive proxy URL.
	cfg := httpproxy.Config{
		HTTPProxy: "http://proxy.invalid", HTTPSProxy: "http://proxy.invalid",
		NoProxy: noProxy, CGI: getenv("REQUEST_METHOD") != "",
	}
	match, err := cfg.ProxyFunc()(target)
	if err != nil {
		return nil, fmt.Errorf("refusing to use %s in a CGI environment", key)
	}
	if match == nil {
		return nil, nil
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	proxy, err := url.Parse(raw)
	if err != nil || proxy.Hostname() == "" {
		// The underlying parse error may contain the entire proxy URL.
		return nil, fmt.Errorf("invalid proxy address in %s", key)
	}
	return proxy, nil
}

type timeoutReader struct {
	body    io.Reader
	cancel  context.CancelFunc
	timeout time.Duration
}

func (r *timeoutReader) Read(p []byte) (int, error) {
	timer := time.AfterFunc(r.timeout, r.cancel)
	n, err := r.body.Read(p)
	if !timer.Stop() {
		return 0, fmt.Errorf("read timeout after %s: %w", r.timeout, context.DeadlineExceeded)
	}
	return n, err
}
