// Package config loads and validates YAML runtime configuration for the API server.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"go.yaml.in/yaml/v4"
)

// DefaultAPIPort is the default HTTP port for the API server.
const DefaultAPIPort = 10621

// DefaultDailySecretSalt is the public salt used when no override is configured.
const DefaultDailySecretSalt = "open-daily-english-v1"

// DefaultSEOShellURL is the default gateway HTML shell URL fetched for word pages.
const DefaultSEOShellURL = "http://127.0.0.1:10620/index.html"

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
	return net.JoinHostPort(s.Host, strconv.Itoa(s.Port))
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

// StatsConfig configures in-process public usage statistics and optional JSON-file persistence.
type StatsConfig struct {
	Enabled              bool          `yaml:"enabled"`
	DataFile             string        `yaml:"data_file"`
	FlushInterval        time.Duration `yaml:"flush_interval"`
	RefreshInterval      time.Duration `yaml:"refresh_interval"`
	RetentionDays        int           `yaml:"retention_days"`
	HourlyRetentionHours int           `yaml:"hourly_retention_hours"`
}

// BootstrapConfig configures first-start dataset initialization with ode-etl.
type BootstrapConfig struct {
	Enabled     bool          `yaml:"enabled"`
	Mode        string        `yaml:"mode"`
	ETLCommand  string        `yaml:"etl_command"`
	ETLConfig   string        `yaml:"etl_config"`
	LockTimeout time.Duration `yaml:"lock_timeout"`
}

// SEOConfig configures canonical URLs, social preview images, sitemaps, and HTML shell fetching.
type SEOConfig struct {
	BaseURL    string `yaml:"base_url"`
	ShellURL   string `yaml:"shell_url"`
	OGImageURL string `yaml:"og_image_url"`
}

// Config aggregates all YAML configuration sections for the API server.
type Config struct {
	Server    ServerConfig    `yaml:"server"`
	Database  DatabaseConfig  `yaml:"database"`
	Lexicon   LexiconConfig   `yaml:"lexicon"`
	Security  SecurityConfig  `yaml:"security"`
	Stats     StatsConfig     `yaml:"stats"`
	Bootstrap BootstrapConfig `yaml:"bootstrap"`
	SEO       SEOConfig       `yaml:"seo"`
}

// Default returns a Config populated with production-ready baseline settings.
func Default() Config {
	return Config{
		Server: ServerConfig{
			Host:              "127.0.0.1",
			Port:              DefaultAPIPort,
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
			TLS:             DatabaseTLSConfig{Mode: tlsDisabled},
			MaxOpenConns:    30,
			MaxIdleConns:    10,
			ConnMaxLifetime: 15 * time.Minute,
			QueryTimeout:    5 * time.Second,
			ConnectTimeout:  5 * time.Second,
			ReadTimeout:     5 * time.Second,
			WriteTimeout:    5 * time.Second,
		},
		Lexicon: LexiconConfig{
			DailySecretSalt:    DefaultDailySecretSalt,
			ReloadPollInterval: 60 * time.Second,
		},
		Security: SecurityConfig{
			CORSAllowOrigin: "*",
			RateLimit: RateLimitConfig{
				RequestsPerSecond: 25,
				Burst:             50,
			},
		},
		Stats: StatsConfig{
			Enabled:              true,
			FlushInterval:        5 * time.Minute,
			RefreshInterval:      10 * time.Minute,
			RetentionDays:        400,
			HourlyRetentionHours: 168,
		},
		Bootstrap: BootstrapConfig{
			Enabled:     true,
			Mode:        "full",
			ETLCommand:  "/usr/local/bin/ode-etl",
			ETLConfig:   "/etc/open-daily-english/etl.yaml",
			LockTimeout: 10 * time.Minute,
		},
		SEO: SEOConfig{
			ShellURL: DefaultSEOShellURL,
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
	if cfg.Database.QueryTimeout >= cfg.Server.WriteTimeout {
		// Shorten only the inherited default, never an explicit timeout.
		var supplied struct {
			Database struct {
				QueryTimeout *time.Duration `yaml:"query_timeout"`
			} `yaml:"database"`
		}
		if err := doc.Decode(&supplied); err != nil {
			return Config{}, fmt.Errorf("decode yaml config %q: %w", path, err)
		}
		if supplied.Database.QueryTimeout == nil {
			cfg.Database.QueryTimeout = cfg.Server.WriteTimeout / 2
		}
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, fmt.Errorf("validate config %q: %w", path, err)
	}
	if err := cfg.Database.loadConnectionOptions(); err != nil {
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
	if c.Server.ShutdownTimeout <= 0 {
		return errors.New("server.shutdown_timeout must be a positive duration")
	}
	if c.Database.QueryTimeout <= 0 || c.Database.QueryTimeout >= c.Server.WriteTimeout {
		return errors.New("database.query_timeout must be positive and less than server.write_timeout")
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
	if rl := c.Security.RateLimit; rl.Enabled && (!(rl.RequestsPerSecond > 0) || math.IsInf(rl.RequestsPerSecond, 1) || rl.Burst < 1) {
		return errors.New("security.rate_limit requires positive requests_per_second and burst >= 1 when enabled")
	}
	if c.Stats.FlushInterval < 30*time.Second {
		return errors.New("stats.flush_interval must be at least 30s")
	}
	if c.Stats.RefreshInterval < time.Minute {
		return errors.New("stats.refresh_interval must be at least 1m")
	}
	if c.Stats.RetentionDays < 366 {
		return errors.New("stats.retention_days must be at least 366")
	}
	if c.Stats.RetentionDays > 3660 {
		return errors.New("stats.retention_days must be at most 3660")
	}
	if c.Stats.HourlyRetentionHours < 144 {
		return errors.New("stats.hourly_retention_hours must be at least 144")
	}
	if c.Stats.HourlyRetentionHours > 744 {
		return errors.New("stats.hourly_retention_hours must be at most 744")
	}
	if c.Bootstrap.Mode != "seed" && c.Bootstrap.Mode != "incremental" && c.Bootstrap.Mode != "full" {
		return fmt.Errorf("bootstrap.mode must be seed, incremental, or full, got %q", c.Bootstrap.Mode)
	}
	if strings.TrimSpace(c.Bootstrap.ETLCommand) == "" {
		return errors.New("bootstrap.etl_command must not be empty")
	}
	if strings.TrimSpace(c.Bootstrap.ETLConfig) == "" {
		return errors.New("bootstrap.etl_config must not be empty")
	}
	if c.Bootstrap.LockTimeout < 0 {
		return errors.New("bootstrap.lock_timeout must be non-negative")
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
	if err := c.validateSEO(); err != nil {
		return err
	}
	return nil
}

func (c *Config) validateSEO() error {
	base := strings.TrimSpace(c.SEO.BaseURL)
	if base != "" {
		u, err := url.Parse(base)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
			u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" ||
			strings.ContainsAny(base, "?#") || (u.Path != "" && u.Path != "/") {
			return fmt.Errorf("invalid seo.base_url %q: must be an http/https origin without path, query, or fragment (e.g. https://ode.example.com)", c.SEO.BaseURL)
		}
		c.SEO.BaseURL = strings.TrimRight(base, "/")
	} else {
		c.SEO.BaseURL = ""
	}

	shell := strings.TrimSpace(c.SEO.ShellURL)
	if shell != "" {
		u, err := url.Parse(shell)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
			u.User != nil || u.Fragment != "" || strings.Contains(shell, "#") {
			return fmt.Errorf("invalid seo.shell_url %q: must be an http/https absolute URL", c.SEO.ShellURL)
		}
		c.SEO.ShellURL = shell
	} else {
		c.SEO.ShellURL = ""
	}

	ogImg := strings.TrimSpace(c.SEO.OGImageURL)
	if ogImg != "" {
		u, err := url.Parse(ogImg)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
			u.User != nil || u.Fragment != "" || strings.ContainsAny(ogImg, "# \t\r\n") {
			return fmt.Errorf("invalid seo.og_image_url %q: must be an http/https absolute URL", c.SEO.OGImageURL)
		}
		c.SEO.OGImageURL = ogImg
	} else {
		c.SEO.OGImageURL = ""
	}
	return nil
}
