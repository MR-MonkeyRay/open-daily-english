package config

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/config/dbcommon"
)

const (
	tlsDisabled   = "disabled"
	tlsSkipVerify = "skip-verify"
	tlsVerifyFull = "verify-full"
)

// DatabaseTLSConfig configures TLS for the external database connection.
type DatabaseTLSConfig struct {
	Mode       string  `yaml:"mode"`
	CAFile     *string `yaml:"ca_file"`
	ServerName *string `yaml:"server_name"`
}

// DatabaseConfig configures the external MySQL / MariaDB connection pool.
type DatabaseConfig struct {
	Host            string            `yaml:"host"`
	Port            int               `yaml:"port"`
	Name            string            `yaml:"name"`
	User            string            `yaml:"user"`
	Password        string            `yaml:"password"`
	PasswordFile    string            `yaml:"password_file"`
	TLS             DatabaseTLSConfig `yaml:"tls"`
	MaxOpenConns    int               `yaml:"max_open_conns"`
	MaxIdleConns    int               `yaml:"max_idle_conns"`
	ConnMaxLifetime time.Duration     `yaml:"conn_max_lifetime"`
	QueryTimeout    time.Duration     `yaml:"query_timeout"`
	ConnectTimeout  time.Duration     `yaml:"connect_timeout"`
	ReadTimeout     time.Duration     `yaml:"read_timeout"`
	WriteTimeout    time.Duration     `yaml:"write_timeout"`
	tlsConfig       *tls.Config
}

// MySQLConfig constructs a typed driver configuration for the loaded settings.
func (d DatabaseConfig) MySQLConfig() (*mysql.Config, error) {
	cfg := mysql.NewConfig()
	cfg.Net = "tcp"
	cfg.Addr = net.JoinHostPort(d.Host, strconv.Itoa(d.Port))
	cfg.User = d.User
	cfg.Passwd = d.Password
	cfg.DBName = d.Name
	cfg.ParseTime = true
	cfg.Loc = time.UTC
	cfg.Timeout = d.ConnectTimeout
	cfg.ReadTimeout = d.ReadTimeout
	cfg.WriteTimeout = d.WriteTimeout
	if err := cfg.Apply(mysql.Charset("utf8mb4", "")); err != nil {
		return nil, fmt.Errorf("set database charset: %w", err)
	}
	switch d.TLS.Mode {
	case "", tlsDisabled:
		// Plaintext is the default or explicitly selected.
	case tlsSkipVerify:
		// Preserve the driver's skip-verify mode without plaintext fallback.
		cfg.TLS = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // Explicit operator opt-in.
	case tlsVerifyFull:
		if d.tlsConfig == nil {
			return nil, errors.New("database TLS options have not been loaded")
		}
		cfg.TLS = d.tlsConfig.Clone()
	default:
		return nil, fmt.Errorf("invalid database.tls.mode %q: use disabled, skip-verify, or verify-full", d.TLS.Mode)
	}
	return cfg, nil
}

func (d *DatabaseConfig) loadConnectionOptions() error {
	if d.PasswordFile != "" {
		if d.Password != "" {
			return errors.New("database.password and database.password_file cannot both be set")
		}
		raw, err := os.ReadFile(d.PasswordFile)
		if err != nil {
			return fmt.Errorf("read database.password_file: %w", err)
		}
		password := dbcommon.TrimPasswordNewline(string(raw))
		if password == "" {
			return fmt.Errorf("database.password_file %q is empty", d.PasswordFile)
		}
		d.Password = password
	}

	switch d.TLS.Mode {
	case tlsDisabled, tlsSkipVerify:
		if d.TLS.CAFile != nil || d.TLS.ServerName != nil {
			return errors.New("database.tls.ca_file and database.tls.server_name require database.tls.mode verify-full")
		}
		return nil
	case tlsVerifyFull:
		return d.loadTLS()
	default:
		return fmt.Errorf("invalid database.tls.mode %q: use disabled, skip-verify, or verify-full", d.TLS.Mode)
	}
}

func (d *DatabaseConfig) loadTLS() error {
	var serverName string
	if d.TLS.ServerName != nil {
		serverName = *d.TLS.ServerName
	}
	var roots *x509.CertPool
	if d.TLS.CAFile != nil && *d.TLS.CAFile != "" {
		path := *d.TLS.CAFile
		pem, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("read database.tls.ca_file: %w", err)
		}
		roots = x509.NewCertPool()
		if !roots.AppendCertsFromPEM(pem) {
			return fmt.Errorf("database.tls.ca_file %q contains no valid PEM certificates", path)
		}
	}
	d.tlsConfig = dbcommon.VerifyFullTLS(d.Host, serverName, roots)
	return nil
}
