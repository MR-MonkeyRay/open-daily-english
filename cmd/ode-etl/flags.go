// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package main

import (
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pipeline"
	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

const usageLine = "usage: ode-etl [-h] [--config CONFIG] [--mode {seed,incremental,full}]\n" +
	"               [--verify-only | --migrate-only | --bootstrap] [--force]\n" +
	"               [--allow-shrink] [--lock-timeout SECONDS] [--pending-only] [--version]\n"

type options struct {
	configPath  string
	mode        string
	command     pipeline.Command
	force       bool
	allowShrink bool
	lockTimeout int
	help        bool
	showVersion bool
	pendingOnly bool
}

var longOptions = []string{
	"--help", "--config", "--mode", "--verify-only", "--migrate-only",
	"--bootstrap", "--force", "--allow-shrink", "--lock-timeout", "--version", "--pending-only",
}

func parseArgs(args []string) (options, error) {
	opts := options{configPath: config.DefaultPath()}
	var commandFlag string
	var unknown []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			unknown = append(unknown, args[i+1:]...)
			break
		}
		name, value, hasValue := strings.Cut(arg, "=")
		var err error
		if name == "-h" {
			name = "--help"
		} else if strings.HasPrefix(name, "--") {
			name, err = resolveOption(name)
			if err != nil {
				return options{}, err
			}
		}

		switch name {
		case "--config", "--mode", "--lock-timeout":
			if !hasValue {
				if i+1 >= len(args) || looksLikeOption(args[i+1]) {
					return options{}, fmt.Errorf("argument %s: expected one argument", name)
				}
				i++
				value = args[i]
			}
			switch name {
			case "--config":
				if value == "" {
					value = "."
				}
				opts.configPath = value
			case "--mode":
				if !config.ValidMode(value) {
					return options{}, fmt.Errorf("argument --mode: invalid choice: %s (choose from 'seed', 'incremental', 'full')", argRepr(value))
				}
				opts.mode = value
			case "--lock-timeout":
				timeout, ok := parseSeconds(value)
				if !ok {
					return options{}, fmt.Errorf("argument --lock-timeout: invalid int value: %s", argRepr(value))
				}
				opts.lockTimeout = timeout
			}
		case "--help", "--version", "--force", "--allow-shrink", "--pending-only", "--verify-only", "--migrate-only", "--bootstrap":
			if hasValue {
				return options{}, fmt.Errorf("argument %s: ignored explicit argument %s", name, argRepr(value))
			}
			switch name {
			case "--help":
				opts.help = true
				return opts, nil
			case "--version":
				opts.showVersion = true
				return opts, nil
			case "--force":
				opts.force = true
			case "--allow-shrink":
				opts.allowShrink = true
			case "--pending-only":
				opts.pendingOnly = true
			default:
				if commandFlag != "" && commandFlag != name {
					return options{}, fmt.Errorf("argument %s: not allowed with argument %s", name, commandFlag)
				}
				commandFlag = name
				switch name {
				case "--verify-only":
					opts.command = pipeline.VerifyOnly
				case "--migrate-only":
					opts.command = pipeline.MigrateOnly
				case "--bootstrap":
					opts.command = pipeline.Bootstrap
				}
			}
		default:
			unknown = append(unknown, arg)
		}
	}
	if len(unknown) > 0 {
		return options{}, fmt.Errorf("unrecognized arguments: %s", strings.Join(unknown, " "))
	}
	if opts.pendingOnly && opts.command != pipeline.Import {
		return options{}, errors.New("--pending-only is only allowed for imports")
	}
	if opts.lockTimeout < 0 {
		return options{}, errors.New("--lock-timeout must be at least 0")
	}
	return opts, nil
}

func resolveOption(name string) (string, error) {
	var matches []string
	for _, candidate := range longOptions {
		if candidate == name {
			return name, nil
		}
		if strings.HasPrefix(candidate, name) {
			matches = append(matches, candidate)
		}
	}
	switch len(matches) {
	case 0:
		return name, nil
	case 1:
		return matches[0], nil
	default:
		return "", fmt.Errorf("ambiguous option: %s could match %s", name, strings.Join(matches, ", "))
	}
}

// Argparse takes negative numeric tokens as values, not option names.
var negativeNumber = regexp.MustCompile(`^-(?:\p{Nd}+|\p{Nd}*\.\p{Nd}+)$`)

func looksLikeOption(s string) bool {
	return len(s) > 1 && s[0] == '-' && !negativeNumber.MatchString(s) && !strings.Contains(s, " ")
}

func parseSeconds(raw string) (int, bool) {
	s := pystr.Strip(raw)
	negative := strings.HasPrefix(s, "-")
	if negative || strings.HasPrefix(s, "+") {
		s = s[1:]
	}
	// Python int allows a single underscore between Unicode decimal digits.
	for part := range strings.SplitSeq(s, "_") {
		if part == "" || strings.ContainsFunc(part, func(r rune) bool { return !unicode.IsDigit(r) }) {
			return 0, false
		}
	}
	n, ok := pystr.ParseDigits(strings.ReplaceAll(s, "_", ""))
	if negative {
		n = -n
	}
	return n, ok
}

func argRepr(s string) string {
	if strings.Contains(s, "'") {
		return strconv.Quote(s)
	}
	quoted := strconv.Quote(s)
	return "'" + strings.ReplaceAll(quoted[1:len(quoted)-1], `\"`, `"`) + "'"
}

func writeHelp(w io.Writer) {
	_, _ = fmt.Fprint(w, usageLine+"\nOpen Daily English batch ETL command (YAML-configured)\n\noptions:\n  -h, --help            show this help message and exit\n  --config CONFIG       Path to etl.yaml configuration file.\n  --mode {seed,incremental,full}\n                        Optional CLI override for etl.mode in YAML.\n  --verify-only         Only verify existing database integrity without importing.\n  --migrate-only        Apply schema migrations and recover interrupted swaps.\n  --bootstrap           Recover interrupted swaps and initialize an empty database from seeds.\n  --force               Publish even if inputs are unchanged.\n  --allow-shrink        Allow full mode to prune more than half of live words, examples or quotes.\n  --lock-timeout SECONDS\n                        Seconds to wait for the ETL database lock (default: 0).\n  --pending-only        Import only if the bootstrap seed is still pending.\n  --version             show program's version number and exit\n")
}
