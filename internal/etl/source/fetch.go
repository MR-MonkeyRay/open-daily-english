// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"archive/zip"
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

	"github.com/google/renameio/v2"
	"golang.org/x/net/http/httpproxy"
)

const (
	// DefaultUserAgent identifies the ETL honestly to upstream hosts.
	DefaultUserAgent = "OpenDailyEnglish-ETL (+https://github.com/MR-MonkeyRay/open-daily-english)"
	defaultTimeout   = 120 * time.Second
	downloadBufSize  = 128 * 1024
	maxDownloadBytes = 2 << 30
	maxDownloadTime  = 30 * time.Minute
	stalePartAge     = 24 * time.Hour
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
	leggeBase  = "https://raw.githubusercontent.com/standardebooks/confucius_analects_james-legge/236b8cad1d7688a3d67507a3dfa044a8b9f54fc3/src/epub/text"
)

// Manifest is the ordered upstream manifest. FetchAll preserves this order.
var Manifest = manifest()

func manifest() []Source {
	sources := []Source{
		{Name: "ecdict", Filename: "ecdict.csv", URL: ecdictBase + "/ecdict.csv", SHA256: "d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc"},
		{Name: "ecdict_lemma", Filename: "lemma.en.txt", URL: ecdictBase + "/lemma.en.txt", SHA256: "e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc"},
		{Name: "cefrj", Filename: "cefrj.csv", URL: cefrBase + "/cefrj-vocabulary-profile-1.5.csv", SHA256: "b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498"},
		{Name: "octanove_c1c2", Filename: "octanove_c1c2.csv", URL: cefrBase + "/octanove-vocabulary-profile-c1c2-1.0.csv", SHA256: "18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380"},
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
	leggeSHA256 := [...]string{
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
		sources = append(sources, Source{
			Name: fmt.Sprintf("legge_analects_%d", chapter), Filename: fmt.Sprintf("legge-analects-chapter-%d.xhtml", chapter),
			URL: fmt.Sprintf("%s/chapter-%d.xhtml", leggeBase, chapter), SHA256: digest,
		})
	}
	return sources
}

// FetchOptions customizes fetching. The default client honors proxy environment
// variables. All downloads follow at most 20 redirects without downgrading HTTPS.
type FetchOptions struct {
	Client        *http.Client
	Timeout       time.Duration
	UserAgent     string
	RollingSHA256 map[string]string

	// Test overrides; zero uses the production limits.
	downloadBytes int64
	downloadTime  time.Duration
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
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return FetchResult{}, err
	}
	if err := cleanStaleParts(dataDir, src.Filename); err != nil {
		return FetchResult{}, err
	}
	dest := filepath.Join(dataDir, src.Filename)
	metaPath := dest + ".etag.json"
	expected := src.SHA256
	rolling := expected == ""
	if rolling {
		expected = opts.RollingSHA256[src.Name]
	}

	var cached *fileFingerprint
	if expected != "" || fileExists(metaPath) {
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

	headers := make(http.Header)
	userAgent := strings.TrimSpace(opts.UserAgent)
	if userAgent == "" {
		userAgent = DefaultUserAgent
	}
	headers.Set("User-Agent", userAgent)
	if rolling && cached != nil && (expected == "" || cached.digest == expected) {
		if err := loadValidators(metaPath, src.URL, cached.digest, headers); err != nil {
			return FetchResult{}, err
		}
	}

	total := opts.downloadTime
	if total <= 0 {
		total = maxDownloadTime
	}
	requestCtx, cancelRequest := context.WithTimeout(ctx, total)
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
		logSource("Cached", src, *cached)
		return FetchResult{Source: src.Name, Path: dest, SHA256: cached.digest}, nil
	}
	if resp.StatusCode != http.StatusOK {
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
	limit := opts.downloadBytes
	if limit <= 0 {
		limit = maxDownloadBytes
	}
	size, copyErr := copyDownload(io.MultiWriter(part, hash), body, limit)
	if copyErr == nil {
		// CreateTemp makes the file 0600; cached corpora are not secret and the
		// sidecar metadata is 0644, so give the archive the same mode.
		copyErr = part.Chmod(0o644)
	}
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
	if strings.HasSuffix(dest, ".zip") {
		z, err := zip.OpenReader(partPath)
		if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
			return FetchResult{}, fmt.Errorf("invalid ZIP download for %s: %w", src.URL, err)
		}
		if err := z.Close(); err != nil {
			return FetchResult{}, err
		}
	}
	if err := requestCtx.Err(); err != nil {
		return FetchResult{}, err
	}
	if err := os.Rename(partPath, dest); err != nil {
		return FetchResult{}, err
	}
	if rolling {
		if err := saveValidators(metaPath, src.URL, observed, resp.Header.Get("ETag"), resp.Header.Get("Last-Modified")); err != nil {
			return FetchResult{}, err
		}
	}
	return FetchResult{Source: src.Name, Path: dest, SHA256: observed}, nil
}

func copyDownload(dst io.Writer, body io.Reader, limit int64) (int64, error) {
	size, err := io.CopyBuffer(dst, io.LimitReader(body, limit), make([]byte, downloadBufSize))
	if err != nil || size < limit {
		return size, err
	}
	// Probe for overflow without writing or hashing the surplus byte.
	var extra [1]byte
	n, err := io.ReadFull(body, extra[:])
	if n != 0 {
		return size, fmt.Errorf("download exceeds %d bytes", limit)
	}
	if errors.Is(err, io.EOF) {
		err = nil
	}
	return size, err
}

func cleanStaleParts(dir, filename string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	cutoff := time.Now().Add(-stalePartAge)
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, filename+".") || !strings.HasSuffix(name, ".part") ||
			len(name) < len(filename)+len("..part") || entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.ModTime().Before(cutoff) {
			continue
		}
		path := filepath.Join(dir, name)
		if err := os.Remove(path); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return err
		}
		log.Printf("Removed stale download part %s", path)
	}
	return nil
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

func loadValidators(path, sourceURL, digest string, headers http.Header) error {
	data, err := os.ReadFile(path)
	if err != nil || !utf8.Valid(data) {
		return nil
	}
	var meta map[string]any
	if err := json.Unmarshal(data, &meta); err != nil {
		return nil
	}
	urlValue, ok := meta["url"].(string)
	if !ok || urlValue != sourceURL || meta["sha256"] != digest {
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

func saveValidators(path, sourceURL, digest, etag, lastModified string) error {
	type metadata struct {
		URL          string  `json:"url"`
		SHA256       string  `json:"sha256"`
		ETag         *string `json:"etag"`
		LastModified *string `json:"last_modified"`
	}
	meta := metadata{URL: sourceURL, SHA256: digest}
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
	pf, err := renameio.NewPendingFile(path, renameio.WithStaticPermissions(0o644), renameio.WithTempDir(filepath.Dir(path)))
	if err != nil {
		return err
	}
	defer func() { _ = pf.Cleanup() }()
	if _, err := pf.Write(data); err != nil {
		return err
	}
	return pf.CloseAtomicallyReplace()
}

func fetchClient(opts FetchOptions) (*http.Client, time.Duration, func()) {
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	var client http.Client
	closeIdle := func() {}
	if opts.Client != nil {
		client = *opts.Client
	} else {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.Proxy = proxyFromEnvironment
		transport.DialContext = (&net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second}).DialContext
		transport.TLSHandshakeTimeout = timeout
		transport.ResponseHeaderTimeout = timeout
		client.Transport = transport
		closeIdle = transport.CloseIdleConnections
	}
	checkRedirect := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 20 {
			return errors.New("stopped after 20 redirects")
		}
		if len(via) > 0 && via[len(via)-1].URL.Scheme == "https" && req.URL.Scheme != "https" {
			return errors.New("refusing redirect from HTTPS to a non-HTTPS URL")
		}
		if checkRedirect != nil {
			return checkRedirect(req, via)
		}
		return nil
	}
	return &client, timeout, closeIdle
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
