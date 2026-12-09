package config

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
)

const (
	tlsDisabled     = "disabled"
	tlsSkipVerify   = "skip-verify"
	tlsVerifyFull   = "verify-full"
	databaseTLSName = "ode-api-verify-full"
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
}

// FormatDSN returns the go-sql-driver/mysql data source name for d.
// Load resolves the password file and registers the verify-full TLS profile.
func (d DatabaseConfig) FormatDSN() string {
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
	cfg.Params = map[string]string{"charset": "utf8mb4"}
	// The driver omits nonpositive timeout fields. Preserve explicitly
	// configured negative values that the previous DSN passed through.
	for key, timeout := range map[string]time.Duration{
		"timeout":      cfg.Timeout,
		"readTimeout":  cfg.ReadTimeout,
		"writeTimeout": cfg.WriteTimeout,
	} {
		if timeout < 0 {
			cfg.Params[key] = timeout.String()
		}
	}
	switch d.TLS.Mode {
	case tlsSkipVerify:
		cfg.TLSConfig = tlsSkipVerify
	case tlsVerifyFull:
		cfg.TLSConfig = databaseTLSName
	}
	return cfg.FormatDSN()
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
		password, ok := strings.CutSuffix(string(raw), "\r\n")
		if !ok {
			password = strings.TrimSuffix(password, "\n")
		}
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
		return d.registerTLS()
	default:
		return fmt.Errorf("invalid database.tls.mode %q: use disabled, skip-verify, or verify-full", d.TLS.Mode)
	}
}

func (d DatabaseConfig) registerTLS() error {
	serverName := d.Host
	if d.TLS.ServerName != nil && *d.TLS.ServerName != "" {
		serverName = *d.TLS.ServerName
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: serverName}
	if d.TLS.CAFile != nil && *d.TLS.CAFile != "" {
		path := *d.TLS.CAFile
		pem, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("read database.tls.ca_file: %w", err)
		}
		tlsConfig.RootCAs = x509.NewCertPool()
		if !tlsConfig.RootCAs.AppendCertsFromPEM(pem) {
			return fmt.Errorf("database.tls.ca_file %q contains no valid PEM certificates", path)
		}
	}
	// The API process loads one database profile at startup.
	if err := mysql.RegisterTLSConfig(databaseTLSName, tlsConfig); err != nil {
		return fmt.Errorf("register database TLS configuration: %w", err)
	}
	return nil
}
