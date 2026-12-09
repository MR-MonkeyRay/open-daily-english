package config_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
)

func TestListenAddr(t *testing.T) {
	for _, tc := range []struct {
		host string
		want string
	}{
		{host: "127.0.0.1", want: "127.0.0.1:10621"},
		{host: "::1", want: "[::1]:10621"},
		{want: ":10621"},
	} {
		cfg := config.ServerConfig{Host: tc.host, Port: config.DefaultAPIPort}
		if got := cfg.ListenAddr(); got != tc.want {
			t.Errorf("ListenAddr() with host %q = %q, want %q", tc.host, got, tc.want)
		}
	}
}

func TestDatabaseMySQLConfig(t *testing.T) {
	cfg := config.Default().Database
	cfg.Host = "::1"
	cfg.Password = "p@ss/w:ord?"
	cfg.Name = "db@/:?% name"
	cfg.ConnectTimeout = 3 * time.Second
	cfg.ReadTimeout = 4 * time.Second
	cfg.WriteTimeout = 6 * time.Second

	parsed := mysqlConfig(t, cfg)
	if parsed.Net != "tcp" || parsed.Addr != "[::1]:3306" {
		t.Errorf("parsed network/address = %q/%q, want tcp/[::1]:3306", parsed.Net, parsed.Addr)
	}
	if parsed.User != cfg.User || parsed.Passwd != cfg.Password {
		t.Error("database credentials did not round-trip")
	}
	if parsed.DBName != cfg.Name {
		t.Errorf("parsed database name = %q, want %q", parsed.DBName, cfg.Name)
	}
	if !parsed.ParseTime || parsed.Loc != time.UTC {
		t.Error("driver configuration must use parseTime and UTC")
	}
	dsn := parsed.FormatDSN()
	_, query, _ := strings.Cut(dsn[strings.LastIndexByte(dsn, '/'):], "?")
	params, err := url.ParseQuery(query)
	if err != nil || params.Get("charset") != "utf8mb4" {
		t.Error("driver configuration must use utf8mb4")
	}
	if parsed.Timeout != cfg.ConnectTimeout || parsed.ReadTimeout != cfg.ReadTimeout || parsed.WriteTimeout != cfg.WriteTimeout {
		t.Error("database timeouts did not round-trip")
	}
}

func TestDatabaseMySQLConfigNonpositiveTimeouts(t *testing.T) {
	cfg := config.Default().Database
	cfg.ConnectTimeout = 0
	cfg.ReadTimeout = -time.Second
	cfg.WriteTimeout = -2 * time.Second

	parsed := mysqlConfig(t, cfg)
	if parsed.Timeout != cfg.ConnectTimeout || parsed.ReadTimeout != cfg.ReadTimeout || parsed.WriteTimeout != cfg.WriteTimeout {
		t.Error("explicit nonpositive database timeouts did not round-trip")
	}
}

func TestLoadDatabasePasswordFile(t *testing.T) {
	const secret = "file-p@ss/w:ord?"
	tests := []struct {
		name        string
		contents    string
		inline      string
		missingFile bool
		want        string
		wantErr     string
	}{
		{name: "LF", contents: secret + "\n", want: secret},
		{name: "CRLF", contents: secret + "\r\n", want: secret},
		{name: "only final newline trimmed", contents: " " + secret + " \n\r\n", want: " " + secret + " \n"},
		{name: "non-UTF-8 bytes preserved", contents: "pass\xff\n", want: "pass\xff"},
		{name: "no newline", contents: secret + "\r", want: secret + "\r"},
		{name: "conflicting inline password", contents: secret, inline: "inline-secret", wantErr: "cannot both be set"},
		{name: "missing", missingFile: true, wantErr: "read database.password_file"},
		{name: "empty", wantErr: "is empty"},
		{name: "only newline", contents: "\r\n", wantErr: "is empty"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			passwordPath := filepath.Join(dir, "password")
			if !tc.missingFile {
				writeTestFile(t, passwordPath, []byte(tc.contents))
			}
			cfg, err := loadDatabase(t, fmt.Sprintf("  password: %q\n  password_file: %q\n", tc.inline, passwordPath))
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("config.Load() did not report %q", tc.wantErr)
				}
				if strings.Contains(err.Error(), secret) || (tc.inline != "" && strings.Contains(err.Error(), tc.inline)) {
					t.Error("config error discloses a password")
				}
				if tc.inline == "" && !strings.Contains(err.Error(), passwordPath) {
					t.Error("config error omits the password file path")
				}
				return
			}
			if err != nil {
				t.Fatalf("config.Load() failed: %v", err)
			}
			if got := mysqlConfig(t, cfg).Passwd; got != tc.want {
				t.Error("driver password does not match the password file after trimming one final newline")
			}
		})
	}
}

func TestLoadDatabaseTLSModes(t *testing.T) {
	for _, tc := range []struct {
		name      string
		settings  string
		wantTLS   bool
		skip      bool
		verifying bool
	}{
		{name: "omitted"},
		{name: "disabled", settings: "  tls: {mode: disabled}\n"},
		{
			name: "skip-verify", settings: "  tls: {mode: skip-verify}\n",
			wantTLS: true, skip: true,
		},
		{
			name:     "verify-full with system roots and default server name",
			settings: "  host: db.example.test\n  tls: {mode: verify-full}\n",
			wantTLS:  true, verifying: true,
		},
		{
			name:     "verify-full with empty overrides",
			settings: "  host: db.example.test\n  tls: {mode: verify-full, ca_file: '', server_name: ''}\n",
			wantTLS:  true, verifying: true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := loadDatabase(t, tc.settings)
			if err != nil {
				t.Fatalf("config.Load() failed: %v", err)
			}
			parsed := mysqlConfig(t, cfg)
			if (parsed.TLS != nil) != tc.wantTLS {
				t.Fatalf("parsed TLS enabled = %v, want %v", parsed.TLS != nil, tc.wantTLS)
			}
			if parsed.AllowFallbackToPlaintext {
				t.Error("driver unexpectedly allows plaintext fallback")
			}
			if tc.wantTLS && parsed.TLS.InsecureSkipVerify != tc.skip {
				t.Errorf("TLS InsecureSkipVerify = %v, want %v", parsed.TLS.InsecureSkipVerify, tc.skip)
			}
			if tc.verifying {
				if parsed.TLS.RootCAs != nil {
					t.Error("verify-full RootCAs is non-nil, want nil (system roots)")
				}
				if got, want := parsed.TLS.ServerName, cfg.Host; got != want {
					t.Errorf("verify-full ServerName = %q, want %q", got, want)
				}
				if got, want := parsed.TLS.MinVersion, uint16(tls.VersionTLS12); got != want {
					t.Errorf("verify-full MinVersion = %#x, want %#x", got, want)
				}
			}
		})
	}
}

func TestLoadDatabaseTLSCA(t *testing.T) {
	const serverName = "mysql.example.test"
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("ecdsa.GenerateKey() failed: %v", err)
	}
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	tmpl := &x509.Certificate{
		Subject:               pkix.Name{CommonName: serverName},
		DNSNames:              []string{serverName},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.Add(time.Hour),
		BasicConstraintsValid: true,
		IsCA:                  true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("x509.CreateCertificate() failed: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("x509.ParseCertificate() failed: %v", err)
	}
	path := filepath.Join(t.TempDir(), "ca.pem")
	bundle := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), []byte("-----BEGIN CERTIFICATE-----\ninvalid\n")...)
	writeTestFile(t, path, bundle)

	cfg, err := loadDatabase(t, fmt.Sprintf("  tls: {mode: verify-full, ca_file: %q, server_name: %q}\n", path, serverName))
	if err != nil {
		t.Fatalf("config.Load() failed: %v", err)
	}
	got := mysqlConfig(t, cfg).TLS
	if got == nil || got.RootCAs == nil || got.ServerName != serverName {
		t.Fatal("verify-full did not load the custom CA and server name")
	}
	if _, err := cert.Verify(x509.VerifyOptions{Roots: got.RootCAs, DNSName: got.ServerName, CurrentTime: now}); err != nil {
		t.Errorf("loaded CA and server name did not verify the certificate: %v", err)
	}
}

func TestLoadDatabaseTLSValidation(t *testing.T) {
	dir := t.TempDir()
	invalidPEM := filepath.Join(dir, "invalid.pem")
	writeTestFile(t, invalidPEM, []byte("not a certificate"))
	missingPEM := filepath.Join(dir, "missing.pem")
	for _, tc := range []struct {
		name     string
		settings string
		want     string
		path     string
		cause    error
	}{
		{name: "unknown mode", settings: "  tls: {mode: preferred}\n", want: "invalid database.tls.mode"},
		{name: "empty mode", settings: "  tls: {mode: ''}\n", want: "invalid database.tls.mode"},
		{name: "CA with default mode", settings: "  tls: {ca_file: /ca.pem}\n", want: "require database.tls.mode verify-full"},
		{name: "server name with skip-verify", settings: "  tls: {mode: skip-verify, server_name: mysql.test}\n", want: "require database.tls.mode verify-full"},
		{name: "empty CA option with disabled", settings: "  tls: {mode: disabled, ca_file: ''}\n", want: "require database.tls.mode verify-full"},
		{name: "invalid PEM", settings: fmt.Sprintf("  tls: {mode: verify-full, ca_file: %q}\n", invalidPEM), want: "contains no valid PEM certificates", path: invalidPEM},
		{name: "missing PEM", settings: fmt.Sprintf("  tls: {mode: verify-full, ca_file: %q}\n", missingPEM), want: "read database.tls.ca_file", path: missingPEM, cause: os.ErrNotExist},
		{name: "unknown option", settings: "  tls: {unknown_option: true}\n", want: "unknown_option"},
		{name: "null TLS", settings: "  tls: null\n", want: `"database.tls" must not be null`},
		{name: "null TLS mode", settings: "  tls: {mode: null}\n", want: `"database.tls.mode" must not be null`},
		{name: "null CA", settings: "  tls: {ca_file: null}\n", want: `"database.tls.ca_file" must not be null`},
		{name: "null server name", settings: "  tls: {server_name: null}\n", want: `"database.tls.server_name" must not be null`},
		{name: "null password file", settings: "  password_file: null\n", want: `"database.password_file" must not be null`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := loadDatabase(t, tc.settings)
			if err == nil || !strings.Contains(err.Error(), tc.want) ||
				(tc.path != "" && !strings.Contains(err.Error(), tc.path)) {
				t.Errorf("config.Load() error = %v, want %q and path %q", err, tc.want, tc.path)
			}
			if tc.cause != nil && !errors.Is(err, tc.cause) {
				t.Errorf("config.Load() error = %v, want wrapped %v", err, tc.cause)
			}
		})
	}
}

func loadDatabase(t *testing.T, settings string) (config.DatabaseConfig, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "api.yaml")
	body := "# Use defaults\n"
	if settings != "" {
		body = "database:\n" + settings
	}
	writeTestFile(t, path, []byte(body))
	cfg, err := config.Load(path)
	return cfg.Database, err
}

func writeTestFile(t *testing.T, path string, contents []byte) {
	t.Helper()
	if err := os.WriteFile(path, contents, 0o600); err != nil {
		t.Fatalf("os.WriteFile(%q) failed: %v", path, err)
	}
}

func mysqlConfig(t *testing.T, cfg config.DatabaseConfig) *mysql.Config {
	t.Helper()
	parsed, err := cfg.MySQLConfig()
	if err != nil {
		t.Fatal("could not construct typed driver configuration")
	}
	return parsed
}

func TestDatabaseTLSProfilesDoNotShareServerName(t *testing.T) {
	first, err := loadDatabase(t, "  tls: {mode: verify-full, server_name: first.test}\n")
	if err != nil {
		t.Fatal(err)
	}
	second, err := loadDatabase(t, "  tls: {mode: verify-full, server_name: second.test}\n")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		cfg  config.DatabaseConfig
		name string
	}{{first, "first.test"}, {second, "second.test"}} {
		got := mysqlConfig(t, tc.cfg)
		if got.TLS == nil || got.TLS.ServerName != tc.name {
			t.Fatalf("profile lost server name %q", tc.name)
		}
		got.TLS.ServerName = "changed.test"
		if check := mysqlConfig(t, tc.cfg); check.TLS.ServerName != tc.name {
			t.Fatalf("mutating a driver config changed the loaded profile %q", tc.name)
		}
	}
}

func TestMySQLConfigRejectsUnusableTLSModes(t *testing.T) {
	for _, mode := range []string{"verify_full", "verify-full"} {
		cfg := config.Default().Database
		cfg.TLS.Mode = mode
		if got, err := cfg.MySQLConfig(); got != nil || err == nil {
			t.Errorf("TLS mode %q without validated options must fail", mode)
		}
	}
}
