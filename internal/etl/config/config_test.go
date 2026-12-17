// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
)

func TestGoldenConfig(t *testing.T) {
	// The frozen fixture can still describe runtime-only fields.
	type goldenDatabase struct {
		DatabaseSettings
		Password string      `json:"password"`
		TLS      *tls.Config `json:"tls"`
	}
	type goldenConfig struct {
		Database goldenDatabase `json:"database"`
		ETL      JobSettings    `json:"etl"`
	}
	var cases []struct {
		Input  string
		Output *goldenConfig
		Error  string
	}
	data, err := os.ReadFile("../testdata/golden/config.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no golden cases")
	}

	for i, tc := range cases {
		t.Run(strconv.Itoa(i+1), func(t *testing.T) {
			path := writeConfig(t, tc.Input)
			got, err := Load(path)
			if tc.Error != "" {
				want := tc.Error
				if want == "Invalid ETL configuration file: etl.yaml" {
					want = "Invalid ETL configuration file: " + path
				}
				checkError(t, err, want)
				return
			}
			if err != nil {
				t.Fatalf("Load(%q): %v", tc.Input, err)
			}
			if tc.Output == nil {
				t.Fatal("golden case has neither output nor error")
			}
			db := tc.Output.Database
			want := Config{Database: db.DatabaseSettings, ETL: tc.Output.ETL}
			want.Database.Password, want.Database.TLS = db.Password, db.TLS
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("Load(%q) mismatch (-want +got):\n%s", tc.Input, diff)
			}
		})
	}
}

func TestConfigJSONOmitsPasswordAndTLS(t *testing.T) {
	const secret = "test-password-only"
	cfg, err := Load(writeConfig(t, "database: {password: "+secret+", tls: {mode: verify-full}}"))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Database.Password != secret || cfg.Database.TLS == nil {
		t.Fatal("expected both password and TLS in the runtime config")
	}
	data, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Database map[string]json.RawMessage `json:"database"`
	}
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if _, ok := decoded.Database["password"]; ok || strings.Contains(string(data), secret) {
		t.Fatal("JSON contains the database password")
	}
	if _, ok := decoded.Database["tls"]; ok {
		t.Fatal("JSON contains the runtime TLS configuration")
	}
	if _, ok := decoded.Database["host"]; !ok {
		t.Fatal("JSON lost the other database fields")
	}
}

func TestValidation(t *testing.T) {
	for _, tc := range []struct{ name, input, want string }{
		{"root-order", "etl: []\ndatabase: false", "etl must be a mapping, got list"},
		{"sort-unknown", "database: {tls: {z: null, a: null}}", "Unknown configuration keys: database.tls.a, database.tls.z"},
		{"null-before-type", "database: {tls: {mode: 1, server_name: null, ca_file: null}}", "Configuration fields must not be null (database.tls.ca_file, database.tls.server_name); comment out unused optional keys instead"},
		{"duplicate-order", "database: {host: ok, port: true, host: 1}", "database.host must be a string, got int"},
		{"type-before-range", "database: {port: 0, host: false}", "database.host must be a string, got bool"},
		{"port-before-host", "database: {host: '', port: 0}", "database.port out of range: 0"},
		{"python-strip", `database: {host: "\x1c\x1f\u0085"}`, "database.host must be non-empty"},
		{"name-before-user", "database: {name: '', user: ''}", "database.name must be non-empty"},
		{"empty-user", "database: {user: ' '}", "database.user must be non-empty"},
		{"password-before-tls", "database: {password: a, password_file: b, tls: {mode: nope}}", "database.password and database.password_file cannot both be set"},
		{"tls-before-etl", "database: {tls: {mode: nope}}\netl: {z: 1}", "Invalid database.tls.mode 'nope': use disabled, skip-verify, or verify-full"},
		{"tls-mode-repr", `database: {tls: {mode: "it's invalid"}}`, `Invalid database.tls.mode "it's invalid": use disabled, skip-verify, or verify-full`},
		{"tls-empty-ca-disabled", "database: {tls: {ca_file: ''}}", "database.tls.ca_file requires database.tls.mode verify-full"},
		{"tls-empty-name-disabled", "database: {tls: {server_name: ''}}", "database.tls.server_name requires database.tls.mode verify-full"},
		{"tls-ca-type", "database: {tls: {mode: verify-full, ca_file: 123}}", "database.tls.ca_file must be a string, got int"},
		{"tls-name-type", "database: {tls: {mode: verify-full, server_name: 123}}", "database.tls.server_name must be a string, got int"},
		{"job-type-before-mode", "etl: {mode: bogus, max_upstream_words: true}", "etl.max_upstream_words must be an integer, got bool"},
		{"mode-before-limits", "etl: {mode: bogus, max_upstream_words: 0}", "Unsupported etl.mode 'bogus'; expected ['full', 'incremental', 'seed']"},
		{"quoted-bool", "etl: {init_schema: 'false'}", "etl.init_schema must be a boolean, got str"},
		{"quoted-port", "database: {port: '3306'}", "database.port must be an integer, got str"},
		{"float-port", "database: {port: 3306.0}", "database.port must be an integer, got float"},
		{"negative-zero", "database: {port: -0}", "database.port out of range: 0"},
		{"large-port", "database: {port: 99999999999999999999999999999}", "database.port out of range: 99999999999999999999999999999"},
		{"large-word-limit", "etl: {max_upstream_words: 99999999999999999999999999999}", "etl.max_upstream_words exceeds the Go integer range"},
		{"maximum-examples-bool", "etl: {max_upstream_examples: yes}", "etl.max_upstream_examples must be an integer, got bool"},
		{"data-directory-type", "etl: {data_dir: {}}", "etl.data_dir must be a string, got dict"},
		{"kaikki-path-type", "etl: {kaikki_jsonl_path: []}", "etl.kaikki_jsonl_path must be a string, got list"},
		{"user-agent-type", "etl: {http_user_agent: off}", "etl.http_user_agent must be a string, got bool"},
		{"digest-type", "etl: {manythings_sha256: 123}", "etl.manythings_sha256 must be a string, got int"},
		{"digest-whitespace", "etl: {manythings_sha256: '" + strings.Repeat("a", 64) + " '}", "etl.manythings_sha256 must be 64 lowercase hexadecimal characters"},
		{"digest-final-newline", `etl: {manythings_sha256: "` + strings.Repeat("a", 64) + `\n"}`, "etl.manythings_sha256 must be 64 lowercase hexadecimal characters"},
		{"upstream-map-type", "etl: {upstream_sha256: []}", "etl.upstream_sha256 must be a mapping, got list"},
		{"upstream-null", "etl: {upstream_sha256: {cc_cedict: null}}", "Configuration fields must not be null (etl.upstream_sha256.cc_cedict); comment out unused optional keys instead"},
		{"upstream-digest-type", "etl: {upstream_sha256: {cc_cedict: 123}}", "etl.upstream_sha256.cc_cedict must be a string, got int"},
		{"upstream-digest-uppercase", "etl: {upstream_sha256: {cc_cedict: '" + strings.Repeat("A", 64) + "'}}", "etl.upstream_sha256.cc_cedict must be 64 lowercase hexadecimal characters"},
		{"upstream-unknown", "etl: {upstream_sha256: {not_a_source: '" + strings.Repeat("a", 64) + "'}}", "Unknown configuration keys: etl.upstream_sha256.not_a_source"},
		{"upstream-pinned", "etl: {upstream_sha256: {ecdict: '" + strings.Repeat("a", 64) + "'}}", "etl.upstream_sha256 source 'ecdict' is pinned in the manifest"},
		{"legacy-conflict", "etl: {manythings_sha256: '" + strings.Repeat("a", 64) + "', upstream_sha256: {manythings_cmn: '" + strings.Repeat("b", 64) + "'}}", "etl.manythings_sha256 and etl.upstream_sha256.manythings_cmn must match when both are set"},
		{"timestamp-type", "database: {host: 2025-01-01}", "database.host must be a string, got date"},
		{"binary-type", "database: {host: !!binary YWJj}", "database.host must be a string, got bytes"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Load(writeConfig(t, tc.input))
			checkError(t, err, tc.want)
		})
	}
}

func TestUpstreamSHA256Resolution(t *testing.T) {
	a := strings.Repeat("a", 64)
	b := strings.Repeat("b", 64)
	for _, tc := range []struct {
		name, input string
		want        map[string]string
	}{
		{"legacy-alias", "etl: {manythings_sha256: '" + a + "'}", map[string]string{"manythings_cmn": a}},
		{"alias-with-other-pin", "etl: {manythings_sha256: '" + a + "', upstream_sha256: {cc_cedict: '" + b + "'}}", map[string]string{"manythings_cmn": a, "cc_cedict": b}},
		{"matching-alias", "etl: {manythings_sha256: '" + a + "', upstream_sha256: {manythings_cmn: '" + a + "'}}", map[string]string{"manythings_cmn": a}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Load(writeConfig(t, tc.input))
			if err != nil {
				t.Fatal(err)
			}
			if diff := cmp.Diff(tc.want, got.ETL.UpstreamSHA256); diff != "" {
				t.Errorf("UpstreamSHA256 mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

func TestYAMLCompatibility(t *testing.T) {
	for _, tc := range []struct {
		name, input string
		port        int
	}{
		{"sexagesimal", "database: {port: 55:06}", 3306},
		{"octal", "database: {port: 06352}", 3306},
		{"decimal-max", "database: {port: 65535}", 65535},
		{"alias", "database: {port: &port 55:06}\netl: {max_upstream_words: *port}", 3306},
		{"merge", "database: {<<: [{port: 1}, {port: 2}], host: db}", 1},
		{"merge-explicit-wins", "database: {port: 3, <<: {port: 2}}", 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Load(writeConfig(t, tc.input))
			if err != nil {
				t.Fatal(err)
			}
			if got.Database.Port != tc.port {
				t.Errorf("port = %d, want %d", got.Database.Port, tc.port)
			}
			if tc.name == "alias" && (got.ETL.MaxUpstreamWords == nil || *got.ETL.MaxUpstreamWords != tc.port) {
				t.Error("aliased limit did not resolve to the port")
			}
		})
	}
	for _, literal := range []string{"YeS", "y", "09", "0o77", "1e3", "1.e3", "!!str off", "'on'"} {
		t.Run(literal, func(t *testing.T) {
			got, err := Load(writeConfig(t, "database: {host: "+literal+"}"))
			if err != nil {
				t.Fatal(err)
			}
			if got.Database.Host != strings.Trim(strings.TrimPrefix(literal, "!!str "), "'") {
				t.Errorf("host = %q for %s", got.Database.Host, literal)
			}
		})
	}
}

func TestPathsAndOptionalValues(t *testing.T) {
	got, err := Load(writeConfig(t, "etl: {data_dir: './dir//../data/.', kaikki_jsonl_path: '//share//file', http_user_agent: ' ETL ', init_schema: NO, verify_after_import: !!bool on}"))
	if err != nil {
		t.Fatal(err)
	}
	if job := got.ETL; job.DataDir != "dir/../data" || job.KaikkiJSONLPath == nil || *job.KaikkiJSONLPath != "//share/file" ||
		job.HTTPUserAgent == nil || *job.HTTPUserAgent != "ETL" || job.InitSchema || !job.VerifyAfterImport {
		t.Errorf("unexpected job settings: %+v", job)
	}
}

func TestFileErrors(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing.yaml")
	_, err := Load(missing)
	checkError(t, err, "ETL configuration file not found: "+missing)

	dir := t.TempDir()
	_, err = Load(dir)
	checkError(t, err, "Invalid ETL configuration file: "+dir)

	for _, tc := range []struct{ name, input string }{
		{"invalid-utf8", "database: \xff"},
		{"second-document", "{}\n---\n{}"},
		{"unknown-tag", "database: {password: !something str}"},
		{"bad-merge", "database: {<<: 1}"},
		{"recursive-merge", "database: &db {<<: *db}"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := writeConfig(t, tc.input)
			_, err := Load(path)
			checkError(t, err, "Invalid ETL configuration file: "+path)
		})
	}
}

func TestPasswordFile(t *testing.T) {
	for _, tc := range []struct {
		name, content, want string
		missing             bool
		errorFormat         string
	}{
		{name: "unicode", content: "密码", want: "密码"},
		{name: "lf", content: " secret \n", want: " secret "},
		{name: "crlf", content: "secret\r\n", want: "secret"},
		{name: "two-crlf", content: "secret\r\n\r\n", want: "secret\r\n"},
		{name: "crlf-then-lf", content: "secret\r\n\n", want: "secret\r\n"},
		{name: "bare-cr", content: "sec\r\nret\r", want: "sec\r\nret\r"},
		{name: "bom", content: "\ufeffsecret\n", want: "\ufeffsecret"},
		{name: "whitespace", content: " \n", want: " "},
		{name: "empty", errorFormat: "database.password_file '%s' is empty"},
		{name: "lf-only", content: "\n", errorFormat: "database.password_file '%s' is empty"},
		{name: "crlf-only", content: "\r\n", errorFormat: "database.password_file '%s' is empty"},
		{name: "invalid-utf8", content: "\xff", errorFormat: "Cannot read database.password_file '%s'"},
		{name: "missing", missing: true, errorFormat: "Cannot read database.password_file '%s'"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			secret := filepath.Join(t.TempDir(), "password")
			if !tc.missing {
				writeFile(t, secret, tc.content)
			}
			// The password path is relative to the working directory, not the YAML.
			t.Chdir(filepath.Dir(secret))
			got, err := Load(writeConfig(t, "database: {password: '', password_file: password}"))
			if tc.errorFormat != "" {
				checkError(t, err, fmt.Sprintf(tc.errorFormat, "password"))
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got.Database.Password != tc.want || got.Database.PasswordFile != "password" {
				t.Error("password contents or password_file path did not match")
			}
		})
	}
}

func TestTLSContexts(t *testing.T) {
	for _, tc := range []struct {
		settings string
		name     string
		skip     bool
	}{
		{"{}", "", false},
		{"{mode: disabled}", "", false},
		{"{mode: skip-verify}", "db.internal", true},
		{"{mode: verify-full}", "db.internal", false},
		{"{mode: verify-full, server_name: mysql.example.com}", "mysql.example.com", false},
		{"{mode: verify-full, server_name: '', ca_file: ''}", "db.internal", false},
	} {
		t.Run(tc.settings, func(t *testing.T) {
			got, err := Load(writeConfig(t, "database: {host: ' db.internal ', tls: "+tc.settings+"}"))
			if err != nil {
				t.Fatal(err)
			}
			cfg := got.Database.TLS
			if tc.name == "" {
				if cfg != nil {
					t.Fatal("disabled TLS must be nil")
				}
				return
			}
			if cfg == nil || cfg.MinVersion != tls.VersionTLS12 || cfg.ServerName != tc.name ||
				cfg.InsecureSkipVerify != tc.skip || cfg.RootCAs != nil {
				t.Errorf("unexpected TLS config: %+v", cfg)
			}
			if got.Database.Host != "db.internal" {
				t.Error("server_name should not replace database.host")
			}
		})
	}
}

func TestTLSConfiguredCA(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "ETL Test CA"},
		NotBefore:    now.Add(-time.Hour), NotAfter: now.Add(time.Hour),
		BasicConstraintsValid: true, IsCA: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	ca := filepath.Join(t.TempDir(), "ca.pem")
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	writeFile(t, ca, string(certPEM))

	input := "database: {tls: {mode: verify-full, ca_file: " + strconv.Quote(ca) + "}}"
	got, err := Load(writeConfig(t, input))
	if err != nil {
		t.Fatal(err)
	}
	wantRoots := x509.NewCertPool()
	if !wantRoots.AppendCertsFromPEM(certPEM) {
		t.Fatal("test certificate could not be parsed")
	}
	cfg := got.Database.TLS
	if cfg == nil || cfg.RootCAs == nil || !cfg.RootCAs.Equal(wantRoots) {
		t.Fatal("TLS roots must contain only the configured CA")
	}

	t.Run("malformed-cert-among-valid", func(t *testing.T) {
		writeFile(t, ca, string(certPEM)+"-----BEGIN CERTIFICATE-----\n%%\n-----END CERTIFICATE-----\n")
		_, err := Load(writeConfig(t, input))
		checkError(t, err, "Cannot load PEM certificates from database.tls.ca_file '"+ca+"'")
	})

	t.Run("openssl-trusted-block", func(t *testing.T) {
		writeFile(t, ca, string(pem.EncodeToMemory(&pem.Block{Type: "TRUSTED CERTIFICATE", Bytes: der})))
		_, err := Load(writeConfig(t, input))
		checkError(t, err, "Cannot load PEM certificates from database.tls.ca_file '"+ca+"'")
	})

	t.Run("crl-only", func(t *testing.T) {
		cert, err := x509.ParseCertificate(der)
		if err != nil {
			t.Fatal(err)
		}
		crl, err := x509.CreateRevocationList(rand.Reader, &x509.RevocationList{
			Number: big.NewInt(1), ThisUpdate: now, NextUpdate: now.Add(time.Hour),
		}, cert, key)
		if err != nil {
			t.Fatal(err)
		}
		writeFile(t, ca, string(pem.EncodeToMemory(&pem.Block{Type: "X509 CRL", Bytes: crl})))
		_, err = Load(writeConfig(t, input))
		checkError(t, err, "database.tls.ca_file '"+ca+"' contains no PEM certificates")
	})
}

func TestTLSCAErrors(t *testing.T) {
	for _, tc := range []struct{ name, content string }{
		{"missing", ""},
		{"empty", ""},
		{"not-pem", "not a PEM certificate"},
		{"invalid-certificate", "-----BEGIN CERTIFICATE-----\nYQ==\n-----END CERTIFICATE-----\n"},
		{"wrong-type", "-----BEGIN PRIVATE KEY-----\nYQ==\n-----END PRIVATE KEY-----\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ca := filepath.Join(t.TempDir(), "ca.pem")
			want := "Cannot load PEM certificates from database.tls.ca_file '" + ca + "'"
			if tc.name != "missing" {
				writeFile(t, ca, tc.content)
			}
			_, err := Load(writeConfig(t, "database: {tls: {mode: verify-full, ca_file: "+strconv.Quote(ca)+"}}"))
			checkError(t, err, want)
		})
	}
}

func TestDefaultConfigPath(t *testing.T) {
	t.Chdir(t.TempDir())
	container := "image-config"
	if got := defaultConfigPath(container); got != "deployments/configs/etl.example.yaml" {
		t.Errorf("fallback path = %q", got)
	}
	if err := os.MkdirAll("deployments/configs/etl.yaml", 0o700); err != nil {
		t.Fatal(err)
	}
	if got := defaultConfigPath(container); got != "deployments/configs/etl.yaml" {
		t.Errorf("active deployment path = %q", got)
	}
	writeFile(t, container, "")
	if got := defaultConfigPath(container); got != "deployments/configs/etl.yaml" {
		t.Errorf("container path is not a directory: got %q", got)
	}
	container = "other-image-config"
	if err := os.Mkdir(container, 0o700); err != nil {
		t.Fatal(err)
	}
	if got := defaultConfigPath(container); got != "other-image-config/etl.yaml" {
		t.Errorf("container directory must take precedence even without etl.yaml: got %q", got)
	}
	if got, want := DefaultPath(), defaultConfigPath("/etc/open-daily-english"); got != want {
		t.Errorf("DefaultPath() = %q, want %q", got, want)
	}
}

func writeConfig(t *testing.T, input string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "etl.yaml")
	writeFile(t, path, input)
	return path
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func checkError(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil || err.Error() != want {
		t.Fatalf("error = %v, want %q", err, want)
	}
}
