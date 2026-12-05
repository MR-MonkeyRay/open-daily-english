// Package config loads and validates YAML runtime configuration for the API server.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"strings"
	"time"

	"go.yaml.in/yaml/v4"
)

// DefaultAPIPort is the sequential port assigned to the Go API server (web uses 10620).
const DefaultAPIPort = 10621

// ServerConfig configures the HTTP listener, timeouts, and optional IANA timezone override.
type ServerConfig struct {
	Host              string        `yaml:"host"`
	Port              int           `yaml:"port"`
	Timezone          string        `yaml:"timezone"`
	ReadHeaderTimeout time.Duration `yaml:"read_header_timeout"`
	ReadTimeout       time.Duration `yaml:"read_timeout"`
	WriteTimeout      time.Duration `yaml:"write_timeout"`
	IdleTimeout       time.Duration `yaml:"idle_timeout"`
	ShutdownTimeout   time.Duration `yaml:"shutdown_timeout"`
}

// ListenAddr returns the TCP listen address formatted as "host:port".
func (s ServerConfig) ListenAddr() string {
	return fmt.Sprintf("%s:%d", s.Host, s.Port)
}

// DatabaseConfig configures the external MySQL / MariaDB connection pool.
type DatabaseConfig struct {
	Host            string        `yaml:"host"`
	Port            int           `yaml:"port"`
	Name            string        `yaml:"name"`
	User            string        `yaml:"user"`
	Password        string        `yaml:"password"`
	MaxOpenConns    int           `yaml:"max_open_conns"`
	MaxIdleConns    int           `yaml:"max_idle_conns"`
	ConnMaxLifetime time.Duration `yaml:"conn_max_lifetime"`
	ConnectTimeout  time.Duration `yaml:"connect_timeout"`
	ReadTimeout     time.Duration `yaml:"read_timeout"`
	WriteTimeout    time.Duration `yaml:"write_timeout"`
}

// FormatDSN returns the go-sql-driver/mysql data source name for d.
func (d DatabaseConfig) FormatDSN() string {
	return fmt.Sprintf(
		"%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=true&loc=UTC&timeout=%s&readTimeout=%s&writeTimeout=%s",
		d.User,
		d.Password,
		d.Host,
		d.Port,
		d.Name,
		d.ConnectTimeout,
		d.ReadTimeout,
		d.WriteTimeout,
	)
}

// LexiconConfig configures deterministic daily edition selection and hot-reload polling.
type LexiconConfig struct {
	DailySecretSalt    string        `yaml:"daily_secret_salt"`
	ReloadPollInterval time.Duration `yaml:"reload_poll_interval"`
}

// RateLimitConfig configures optional in-process per-IP token-bucket throttling.
type RateLimitConfig struct {
	Enabled           bool    `yaml:"enabled"`
	RequestsPerSecond float64 `yaml:"requests_per_second"`
	Burst             int     `yaml:"burst"`
}

// SecurityConfig configures CORS, trusted proxies, and optional application-level rate limiting.
type SecurityConfig struct {
	CORSAllowOrigin      string          `yaml:"cors_allow_origin"`
	TrustedProxyCIDRs    []string        `yaml:"trusted_proxy_cidrs"`
	TrustedProxyPrefixes []netip.Prefix  `yaml:"-"`
	RateLimit            RateLimitConfig `yaml:"rate_limit"`
}

// Config aggregates all YAML configuration sections for the API server.
type Config struct {
	Server   ServerConfig   `yaml:"server"`
	Database DatabaseConfig `yaml:"database"`
	Lexicon  LexiconConfig  `yaml:"lexicon"`
	Security SecurityConfig `yaml:"security"`
}

// Default returns a Config populated with production-ready baseline settings.
func Default() Config {
	return Config{
		Server: ServerConfig{
			Host:              "0.0.0.0",
			Port:              DefaultAPIPort,
			Timezone:          "",
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       10 * time.Second,
			WriteTimeout:      15 * time.Second,
			IdleTimeout:       60 * time.Second,
			ShutdownTimeout:   8 * time.Second,
		},
		Database: DatabaseConfig{
			Host:            "127.0.0.1",
			Port:            3306,
			Name:            "open_daily_english",
			User:            "ode_api_ro",
			Password:        "",
			MaxOpenConns:    30,
			MaxIdleConns:    10,
			ConnMaxLifetime: 15 * time.Minute,
			ConnectTimeout:  5 * time.Second,
			ReadTimeout:     5 * time.Second,
			WriteTimeout:    5 * time.Second,
		},
		Lexicon: LexiconConfig{
			DailySecretSalt:    "open-daily-english-v1",
			ReloadPollInterval: 60 * time.Second,
		},
		Security: SecurityConfig{
			CORSAllowOrigin: "*",
			RateLimit: RateLimitConfig{
				Enabled:           false,
				RequestsPerSecond: 25,
				Burst:             50,
			},
		},
	}
}

func rejectNullNodes(node *yaml.Node, keyPath string) error {
	if node == nil {
		return nil
	}
	switch node.Kind {
	case yaml.DocumentNode:
		for _, child := range node.Content {
			if err := rejectNullNodes(child, keyPath); err != nil {
				return err
			}
		}
	case yaml.MappingNode:
		for i := 0; i+1 < len(node.Content); i += 2 {
			kNode := node.Content[i]
			vNode := node.Content[i+1]
			nextPath := kNode.Value
			if keyPath != "" {
				nextPath = keyPath + "." + kNode.Value
			}
			if vNode.Kind == yaml.ScalarNode && vNode.Tag == "!!null" {
				return fmt.Errorf("config field %q must not be null (line %d); comment out unused options instead", nextPath, vNode.Line)
			}
			if err := rejectNullNodes(vNode, nextPath); err != nil {
				return err
			}
		}
	case yaml.SequenceNode:
		for idx, item := range node.Content {
			itemPath := fmt.Sprintf("%s[%d]", keyPath, idx)
			if item.Kind == yaml.ScalarNode && item.Tag == "!!null" {
				return fmt.Errorf("config element %q must not be null (line %d)", itemPath, item.Line)
			}
			if err := rejectNullNodes(item, itemPath); err != nil {
				return err
			}
		}
	}
	return nil
}

// Load reads, strictly decodes, and validates a YAML configuration file from path.
func Load(path string) (Config, error) {
	if strings.TrimSpace(path) == "" {
		return Config{}, errors.New("configuration file path must not be empty")
	}
	rawBytes, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("open config %q: %w", path, err)
	}

	var doc yaml.Node
	if err := yaml.Unmarshal(rawBytes, &doc); err != nil {
		return Config{}, fmt.Errorf("decode yaml config %q: %w", path, err)
	}
	if err := rejectNullNodes(&doc, ""); err != nil {
		return Config{}, fmt.Errorf("validate config %q: %w", path, err)
	}

	cfg := Default()
	dec := yaml.NewDecoder(bytes.NewReader(rawBytes))
	dec.KnownFields(true)
	if err := dec.Decode(&cfg); err != nil && !errors.Is(err, io.EOF) {
		return Config{}, fmt.Errorf("decode yaml config %q: %w", path, err)
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, fmt.Errorf("validate config %q: %w", path, err)
	}
	return cfg, nil
}

// Validate checks structural and domain invariants on c and parses trusted proxy CIDRs.
func (c *Config) Validate() error {
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return fmt.Errorf("server.port must be between 1 and 65535, got %d", c.Server.Port)
	}
	if tz := strings.TrimSpace(c.Server.Timezone); tz != "" {
		if _, err := time.LoadLocation(tz); err != nil {
			return fmt.Errorf("invalid server.timezone %q: %w", tz, err)
		}
	}
	if c.Server.ReadHeaderTimeout <= 0 || c.Server.ReadTimeout <= 0 || c.Server.WriteTimeout <= 0 {
		return errors.New("server HTTP timeouts must be positive durations")
	}
	if strings.TrimSpace(c.Database.Host) == "" {
		return errors.New("database.host must not be empty")
	}
	if c.Database.Port < 1 || c.Database.Port > 65535 {
		return fmt.Errorf("database.port must be between 1 and 65535, got %d", c.Database.Port)
	}
	if strings.TrimSpace(c.Database.Name) == "" {
		return errors.New("database.name must not be empty")
	}
	if strings.TrimSpace(c.Database.User) == "" {
		return errors.New("database.user must not be empty")
	}
	if c.Database.MaxOpenConns < 1 || c.Database.MaxIdleConns < 0 {
		return errors.New("database pool limits must be non-negative and max_open_conns >= 1")
	}
	if c.Lexicon.ReloadPollInterval < 100*time.Millisecond {
		return errors.New("lexicon.reload_poll_interval must be at least 100ms")
	}
	if strings.TrimSpace(c.Lexicon.DailySecretSalt) == "" {
		return errors.New("lexicon.daily_secret_salt must not be empty")
	}
	if c.Security.RateLimit.Enabled {
		if c.Security.RateLimit.RequestsPerSecond <= 0 || c.Security.RateLimit.Burst < 1 {
			return errors.New("security.rate_limit requires positive requests_per_second and burst >= 1 when enabled")
		}
	}
	var prefixes []netip.Prefix
	for _, cidr := range c.Security.TrustedProxyCIDRs {
		p, err := netip.ParsePrefix(cidr)
		if err != nil || p.Bits() == 0 || p != p.Masked() || p.Addr().Is4In6() {
			return fmt.Errorf("invalid security.trusted_proxy_cidrs value %q: use an IPv4 or IPv6 CIDR without host bits set; /0 and IPv4-mapped IPv6 are not allowed (use /32 or /128 for a single host)", cidr)
		}
		prefixes = append(prefixes, p)
	}
	c.Security.TrustedProxyPrefixes = prefixes
	return nil
}
