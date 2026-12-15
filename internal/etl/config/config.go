// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package config loads the configuration for the standalone ode-etl command.
package config

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config/dbcommon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/source"
)

const (
	// ModeSeed publishes the embedded seed corpus.
	ModeSeed = "seed"
	// ModeIncremental refreshes the corpus without pruning.
	ModeIncremental = "incremental"
	// ModeFull refreshes the corpus and prunes obsolete rows.
	ModeFull = "full"
)

// Config is the validated ode-etl configuration.
type Config struct {
	Database DatabaseSettings `json:"database"`
	ETL      JobSettings      `json:"etl"`
}

// DatabaseSettings holds the writer credentials and TLS configuration.
// TLS can be assigned directly to mysql.Config.TLS; nil disables TLS.
// The password and runtime TLS configuration are not serialized to JSON.
type DatabaseSettings struct {
	Host         string      `json:"host"`
	Port         int         `json:"port"`
	Name         string      `json:"name"`
	User         string      `json:"user"`
	Password     string      `json:"-"`
	PasswordFile string      `json:"password_file"`
	TLS          *tls.Config `json:"-"`
}

// JobSettings holds the batch execution parameters. Nil pointers mean unset.
type JobSettings struct {
	Mode                string            `json:"mode"`
	DataDir             string            `json:"data_dir"`
	InitSchema          bool              `json:"init_schema"`
	VerifyAfterImport   bool              `json:"verify_after_import"`
	MaxUpstreamWords    *int              `json:"max_upstream_words"`
	MaxUpstreamExamples *int              `json:"max_upstream_examples"`
	KaikkiJSONLPath     *string           `json:"kaikki_jsonl_path"`
	HTTPUserAgent       *string           `json:"http_user_agent"`
	UpstreamSHA256      map[string]string `json:"upstream_sha256"`
}

// DefaultPath finds the default config without resolving relative paths.
func DefaultPath() string {
	return defaultConfigPath("/etc/open-daily-english")
}

func defaultConfigPath(containerDir string) string {
	if st, err := os.Stat(containerDir); err == nil && st.IsDir() {
		return filepath.Join(containerDir, "etl.yaml")
	}
	const active = "deployments/configs/etl.yaml"
	if _, err := os.Stat(active); err == nil {
		return active
	}
	return "deployments/configs/etl.example.yaml"
}

// ValidMode reports whether mode is an exact supported spelling.
func ValidMode(mode string) bool {
	return mode == ModeSeed || mode == ModeIncremental || mode == ModeFull
}

// Load reads a UTF-8 YAML file and validates it in the same order as ode-etl.
// Relative file references are interpreted from the process working directory.
func Load(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrInvalid) {
		return Config{}, fmt.Errorf("ETL configuration file not found: %s", path)
	}
	if err != nil {
		return Config{}, invalidFile(path, err)
	}
	raw, err := decodeYAML(data)
	if err != nil {
		return Config{}, invalidFile(path, err)
	}

	root, ok := raw.(*mapping)
	if raw == nil {
		root = &mapping{}
	} else if !ok {
		return Config{}, errors.New("Top-level YAML root must be a mapping") //nolint:staticcheck // Preserve established CLI error wording.
	}
	if err := root.validate("", rootFields); err != nil {
		return Config{}, err
	}
	db, err := loadDatabase(root.section("database"))
	if err != nil {
		return Config{}, err
	}
	job, err := loadJob(root.section("etl"))
	if err != nil {
		return Config{}, err
	}
	return Config{Database: db, ETL: job}, nil
}

type fileError struct {
	message string
	cause   error
}

func (e *fileError) Error() string { return e.message }
func (e *fileError) Unwrap() error { return e.cause }

func invalidFile(path string, cause error) error {
	return &fileError{message: "Invalid ETL configuration file: " + path, cause: cause}
}

var (
	rootFields = map[string]string{"database": "dict", "etl": "dict"}
	dbFields   = map[string]string{
		"host": "str", "port": "int", "name": "str", "user": "str",
		"password": "str", "password_file": "str", "tls": "dict",
	}
	tlsFields = map[string]string{"mode": "str", "ca_file": "str", "server_name": "str"}
	jobFields = map[string]string{
		"mode": "str", "data_dir": "str", "init_schema": "bool", "verify_after_import": "bool",
		"max_upstream_words": "int", "max_upstream_examples": "int", "kaikki_jsonl_path": "str",
		"http_user_agent": "str", "manythings_sha256": "str", "upstream_sha256": "dict",
	}
	typeLabels   = map[string]string{"dict": "a mapping", "str": "a string", "int": "an integer", "bool": "a boolean"}
	dbPortMax    = big.NewInt(65535)
	sha256Digest = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func (m *mapping) validate(prefix string, fields map[string]string) error {
	var unknown, nulls []string
	for _, key := range m.keys {
		name, isString := key.(string)
		if !isString || fields[name] == "" {
			unknown = append(unknown, prefix+pythonKey(key))
		}
		if m.values[key] == nil {
			nulls = append(nulls, prefix+name)
		}
	}
	if len(unknown) > 0 {
		slices.Sort(unknown)
		return fmt.Errorf("Unknown configuration keys: %s", strings.Join(unknown, ", ")) //nolint:staticcheck // Preserve established CLI error wording.
	}
	if len(nulls) > 0 {
		slices.Sort(nulls)
		return fmt.Errorf("Configuration fields must not be null (%s); comment out unused optional keys instead", strings.Join(nulls, ", ")) //nolint:staticcheck // Preserve established CLI error wording.
	}
	for _, key := range m.keys {
		name := key.(string) // Non-string keys already failed the unknown-key check.
		if want, got := fields[name], pythonType(m.values[key]); want != got {
			return fmt.Errorf("%s%s must be %s, got %s", prefix, name, typeLabels[want], got)
		}
	}
	return nil
}

// field is used after validate has checked all present fields.
func field[T any](m *mapping, key string, fallback T) T {
	if v, present := m.values[key]; present {
		return v.(T)
	}
	return fallback
}

func (m *mapping) section(key string) *mapping {
	return field(m, key, &mapping{})
}

func loadDatabase(raw *mapping) (DatabaseSettings, error) {
	if err := raw.validate("database.", dbFields); err != nil {
		return DatabaseSettings{}, err
	}
	port := 3306
	if value := field[*big.Int](raw, "port", nil); value != nil {
		if value.Sign() <= 0 || value.Cmp(dbPortMax) > 0 {
			return DatabaseSettings{}, fmt.Errorf("database.port out of range: %s", value)
		}
		port = int(value.Int64())
	}

	db := DatabaseSettings{
		Host:         strip(field(raw, "host", "127.0.0.1")),
		Port:         port,
		Name:         strip(field(raw, "name", "open_daily_english")),
		User:         strip(field(raw, "user", "ode_etl_rw")),
		Password:     field(raw, "password", ""),
		PasswordFile: field(raw, "password_file", ""),
	}
	for _, f := range []struct{ name, value string }{{"host", db.Host}, {"name", db.Name}, {"user", db.User}} {
		if f.value == "" {
			return DatabaseSettings{}, fmt.Errorf("database.%s must be non-empty", f.name)
		}
	}

	var err error
	db.Password, err = loadPassword(db.Password, db.PasswordFile)
	if err != nil {
		return DatabaseSettings{}, err
	}
	db.TLS, err = loadTLS(raw.section("tls"), db.Host)
	if err != nil {
		return DatabaseSettings{}, err
	}
	return db, nil
}

func loadPassword(password, path string) (string, error) {
	if path == "" {
		return password, nil
	}
	if password != "" {
		return "", errors.New("database.password and database.password_file cannot both be set")
	}
	b, err := os.ReadFile(path)
	if err == nil && !utf8.Valid(b) {
		err = errors.New("invalid UTF-8")
	}
	if err != nil {
		return "", &fileError{message: "Cannot read database.password_file " + pythonRepr(path), cause: err}
	}
	password = dbcommon.TrimPasswordNewline(string(b))
	if password == "" {
		return "", fmt.Errorf("database.password_file %s is empty", pythonRepr(path))
	}
	return password, nil
}

func loadTLS(raw *mapping, host string) (*tls.Config, error) {
	if err := raw.validate("database.tls.", tlsFields); err != nil {
		return nil, err
	}
	mode := field(raw, "mode", "disabled")
	switch mode {
	case "disabled", "skip-verify":
		for _, key := range []string{"ca_file", "server_name"} {
			if _, present := raw.values[key]; present {
				return nil, fmt.Errorf("database.tls.%s requires database.tls.mode verify-full", key)
			}
		}
		if mode == "disabled" {
			return nil, nil
		}
		// Verification is deliberately disabled by the operator in this mode.
		return &tls.Config{MinVersion: tls.VersionTLS12, ServerName: host, InsecureSkipVerify: true}, nil
	case "verify-full":
		var roots *x509.CertPool
		if path := field(raw, "ca_file", ""); path != "" {
			var err error
			roots, err = loadRootCAs(path)
			if err != nil {
				return nil, err
			}
		}
		return dbcommon.VerifyFullTLS(host, field(raw, "server_name", ""), roots), nil
	default:
		return nil, fmt.Errorf("Invalid database.tls.mode %s: use disabled, skip-verify, or verify-full", pythonRepr(mode)) //nolint:staticcheck // Preserve established CLI error wording.
	}
}

func loadRootCAs(path string) (*x509.CertPool, error) {
	roots, err := readPEMBundle(path)
	if err != nil {
		return nil, &fileError{message: "Cannot load PEM certificates from database.tls.ca_file " + pythonRepr(path), cause: err}
	}
	if roots == nil {
		return nil, fmt.Errorf("database.tls.ca_file %s contains no PEM certificates", pythonRepr(path))
	}
	return roots, nil
}

// readPEMBundle rejects malformed certificate blocks rather than silently
// trusting a partially loaded bundle. A CRL-only bundle can parse, but does
// not provide a root certificate.
func readPEMBundle(path string) (*x509.CertPool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var roots *x509.CertPool
	loaded := false
	// Split at the beginning of PEM blocks so pem.Decode cannot skip a
	// malformed block to find a later well-formed one.
	const begin = "-----BEGIN "
	for remaining := data; len(remaining) > 0; {
		if !bytes.HasPrefix(remaining, []byte(begin)) {
			_, next, _ := bytes.Cut(remaining, []byte("\n"))
			remaining = next
			continue
		}
		blockData := remaining
		remaining = nil
		if end := bytes.Index(blockData[len(begin):], []byte("\n"+begin)); end >= 0 {
			end += len(begin) + 1 // Keep the separator newline with the previous block.
			blockData, remaining = blockData[:end], blockData[end:]
		}
		block, _ := pem.Decode(blockData)
		if block == nil {
			return nil, errors.New("malformed PEM block")
		}
		switch block.Type {
		case "CERTIFICATE", "X509 CERTIFICATE":
			cert, err := x509.ParseCertificate(block.Bytes)
			if err != nil {
				return nil, err
			}
			if roots == nil {
				roots = x509.NewCertPool()
			}
			roots.AddCert(cert)
			loaded = true
		case "X509 CRL":
			if _, err := x509.ParseRevocationList(block.Bytes); err != nil {
				return nil, err
			}
			loaded = true
		case "TRUSTED CERTIFICATE":
			return nil, errors.New("OpenSSL-specific TRUSTED CERTIFICATE block; use a CERTIFICATE block")
		}
	}
	if !loaded {
		return nil, errors.New("no certificate or CRL PEM block")
	}
	return roots, nil
}

func loadJob(raw *mapping) (JobSettings, error) {
	if err := raw.validate("etl.", jobFields); err != nil {
		return JobSettings{}, err
	}
	mode := strip(field(raw, "mode", ModeSeed))
	if !ValidMode(mode) {
		return JobSettings{}, fmt.Errorf("Unsupported etl.mode %s; expected ['full', 'incremental', 'seed']", pythonRepr(mode)) //nolint:staticcheck // Preserve established CLI error wording.
	}
	maxWords, err := jobLimit(raw, "max_upstream_words")
	if err != nil {
		return JobSettings{}, err
	}
	maxExamples, err := jobLimit(raw, "max_upstream_examples")
	if err != nil {
		return JobSettings{}, err
	}
	legacyDigest, hasLegacyDigest := raw.values["manythings_sha256"].(string)
	if hasLegacyDigest && !sha256Digest.MatchString(legacyDigest) {
		return JobSettings{}, errors.New("etl.manythings_sha256 must be 64 lowercase hexadecimal characters")
	}
	digests, err := loadUpstreamSHA256(raw.section("upstream_sha256"))
	if err != nil {
		return JobSettings{}, err
	}
	if hasLegacyDigest {
		if current, present := digests["manythings_cmn"]; present && current != legacyDigest {
			return JobSettings{}, errors.New("etl.manythings_sha256 and etl.upstream_sha256.manythings_cmn must match when both are set")
		}
		digests["manythings_cmn"] = legacyDigest
	}

	job := JobSettings{
		Mode:                mode,
		DataDir:             cleanPath(field(raw, "data_dir", "/work/data")),
		InitSchema:          field(raw, "init_schema", true),
		VerifyAfterImport:   field(raw, "verify_after_import", true),
		MaxUpstreamWords:    maxWords,
		MaxUpstreamExamples: maxExamples,
		UpstreamSHA256:      digests,
	}
	if path := field(raw, "kaikki_jsonl_path", ""); path != "" {
		p := cleanPath(path)
		job.KaikkiJSONLPath = &p
	}
	if agent := field(raw, "http_user_agent", ""); agent != "" {
		value := strip(agent)
		job.HTTPUserAgent = &value
	}
	return job, nil
}

func loadUpstreamSHA256(raw *mapping) (map[string]string, error) {
	rolling := make(map[string]string)
	for _, upstream := range source.Manifest {
		if upstream.SHA256 == "" {
			rolling[upstream.Name] = "str"
		} else if _, present := raw.values[upstream.Name]; present {
			return nil, fmt.Errorf("etl.upstream_sha256 source %s is pinned in the manifest", pythonRepr(upstream.Name))
		}
	}
	if err := raw.validate("etl.upstream_sha256.", rolling); err != nil {
		return nil, err
	}
	digests := make(map[string]string, len(raw.keys))
	for _, key := range raw.keys {
		name := key.(string)
		value := field(raw, name, "")
		if !sha256Digest.MatchString(value) {
			return nil, fmt.Errorf("etl.upstream_sha256.%s must be 64 lowercase hexadecimal characters", name)
		}
		digests[name] = value
	}
	return digests, nil
}

func jobLimit(raw *mapping, name string) (*int, error) {
	value := field[*big.Int](raw, name, nil)
	if value == nil {
		return nil, nil
	}
	if value.Sign() <= 0 {
		return nil, fmt.Errorf("etl.%s must be a positive integer", name)
	}
	n := int(value.Int64())
	if !value.IsInt64() || int64(n) != value.Int64() {
		return nil, fmt.Errorf("etl.%s exceeds the Go integer range", name)
	}
	return &n, nil
}

// strip follows Python str.strip, including the four extra ASCII separators.
func strip(s string) string {
	return strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r >= 0x1c && r <= 0x1f })
}

// cleanPath follows POSIX pathlib.Path: keep ".." (which can follow a symlink)
// and preserve a double leading slash, rather than using filepath.Clean.
func cleanPath(path string) string {
	root := ""
	if strings.HasPrefix(path, "/") {
		root = "/"
		if strings.HasPrefix(path, "//") && !strings.HasPrefix(path, "///") {
			root = "//"
		}
	}
	parts := strings.FieldsFunc(path, func(r rune) bool { return r == '/' })
	parts = slices.DeleteFunc(parts, func(part string) bool { return part == "." })
	if root == "" && len(parts) == 0 {
		return "."
	}
	return root + strings.Join(parts, "/")
}
