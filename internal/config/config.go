// Package config loads runtime configuration for the Open Daily English API server.
package config

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

// DefaultPort is the default 5-digit TCP port (starts with 1, ends with 0).
const DefaultPort = "10620"

// Config holds stateless runtime settings populated from environment variables.
type Config struct {
	Port               string
	DBHost             string
	DBPort             int
	DBUser             string
	DBPass             string
	DBName             string
	DBMaxOpenConns     int
	DBMaxIdleConns     int
	ReloadPollInterval time.Duration
	DailySecretSalt    string
	RateLimitRPS       float64
	RateLimitBurst     int
}

// LoadFromEnv constructs a Config from process environment variables with safe defaults.
func LoadFromEnv() Config {
	dbUser := envOr("DB_USER", "")
	if dbUser == "" {
		dbUser = envOr("DB_READONLY_USER", "ode_api_ro")
	}
	dbPass := envOr("DB_PASS", "")
	if dbPass == "" {
		dbPass = envOr("DB_READONLY_PASS", "")
	}

	pollInterval, err := time.ParseDuration(envOr("RELOAD_POLL_INTERVAL", "60s"))
	if err != nil || pollInterval < 100*time.Millisecond {
		pollInterval = 60 * time.Second
	}

	return Config{
		Port:               envOr("PORT", DefaultPort),
		DBHost:             envOr("DB_HOST", "127.0.0.1"),
		DBPort:             envInt("DB_PORT", 3306),
		DBUser:             dbUser,
		DBPass:             dbPass,
		DBName:             envOr("DB_NAME", "open_daily_english"),
		DBMaxOpenConns:     envInt("DB_MAX_OPEN_CONNS", 30),
		DBMaxIdleConns:     envInt("DB_MAX_IDLE_CONNS", 10),
		ReloadPollInterval: pollInterval,
		DailySecretSalt:    envOr("DAILY_SECRET_SALT", "open-daily-english-v1"),
		RateLimitRPS:       float64(envInt("RATE_LIMIT_RPS", 25)),
		RateLimitBurst:     envInt("RATE_LIMIT_BURST", 50),
	}
}

// FormatDSN returns the MySQL driver data source name for c.
func (c Config) FormatDSN() string {
	return fmt.Sprintf(
		"%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=true&loc=UTC&timeout=5s&readTimeout=5s&writeTimeout=5s",
		c.DBUser,
		c.DBPass,
		c.DBHost,
		c.DBPort,
		c.DBName,
	)
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}
