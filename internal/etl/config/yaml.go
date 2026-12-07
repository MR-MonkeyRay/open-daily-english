// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package config

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math/big"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"
)

func decodeYAML(data []byte) (any, error) {
	if !utf8.Valid(data) {
		return nil, errors.New("invalid UTF-8")
	}
	// Python read_text uses universal newlines, including within YAML literals.
	data = bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))
	data = bytes.ReplaceAll(data, []byte("\r"), []byte("\n"))
	loader, err := yaml.NewLoader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	var doc yaml.Node
	if err := loader.Load(&doc); errors.Is(err, io.EOF) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	var extra yaml.Node
	if err := loader.Load(&extra); !errors.Is(err, io.EOF) {
		if err != nil {
			return nil, err
		}
		return nil, errors.New("expected a single YAML document")
	}
	return make(yamlValues).decode(&doc)
}

// mapping retains insertion order, including the original position of a
// repeated key. PyYAML uses this order for type errors after last-value wins.
type mapping struct {
	keys   []any
	values map[any]any
}

func (m *mapping) set(key, value any) {
	if _, present := m.values[key]; !present {
		m.keys = append(m.keys, key)
	}
	m.values[key] = value
}

type yamlValues map[*yaml.Node]any

func (values yamlValues) decode(n *yaml.Node) (any, error) {
	if v, ok := values[n]; ok {
		return v, nil
	}
	switch n.Kind {
	case yaml.DocumentNode:
		return values.decode(n.Content[0])
	case yaml.AliasNode:
		return values.decode(n.Alias)
	case yaml.ScalarNode:
		v, err := decodeScalar(n)
		if err != nil {
			return nil, err
		}
		values[n] = v
		return v, nil
	case yaml.MappingNode:
		if n.ShortTag() != "!!map" {
			return nil, fmt.Errorf("unsupported YAML mapping tag %s", n.ShortTag())
		}
		m := &mapping{}
		values[n] = m
		err := values.fillMapping(m, n)
		return m, err
	case yaml.SequenceNode:
		if n.ShortTag() != "!!seq" {
			return nil, fmt.Errorf("unsupported YAML sequence tag %s", n.ShortTag())
		}
		items := make([]any, len(n.Content))
		values[n] = items
		for i, child := range n.Content {
			v, err := values.decode(child)
			if err != nil {
				return nil, err
			}
			items[i] = v
		}
		return items, nil
	default:
		return nil, errors.New("unsupported YAML node")
	}
}

func (values yamlValues) fillMapping(m *mapping, n *yaml.Node) error {
	mergedValues := &mapping{values: make(map[any]any)}
	for i := 0; i < len(n.Content); i += 2 {
		if n.Content[i].ShortTag() != "!!merge" {
			continue
		}
		v, err := values.decode(n.Content[i+1])
		if err != nil {
			return err
		}
		items, ok := v.([]any)
		if !ok {
			items = []any{v}
		}
		// In a merge sequence the first mapping has the highest precedence.
		for _, item := range slices.Backward(items) {
			merged, ok := item.(*mapping)
			if !ok || merged.values == nil {
				return errors.New("expected a mapping or sequence of mappings for YAML merge")
			}
			for _, key := range merged.keys {
				mergedValues.set(key, merged.values[key])
			}
		}
	}

	for i := 0; i < len(n.Content); i += 2 {
		// The merge pass handles << before locally specified keys.
		k := n.Content[i]
		switch k.ShortTag() {
		case "!!merge":
			continue
		case "!!value":
			k = &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Style: yaml.TaggedStyle, Value: k.Value}
		}
		key, err := values.decode(k)
		if err != nil {
			return err
		}
		switch v := key.(type) {
		case []any, *mapping:
			return errors.New("unhashable YAML key")
		case *big.Int:
			key = integerKey(v.String())
		}
		value, err := values.decode(n.Content[i+1])
		if err != nil {
			return err
		}
		mergedValues.set(key, value)
	}
	*m = *mergedValues
	return nil
}

type integerKey string

// taggedScalar retains the Python type and text of scalar kinds that are never
// accepted by the config schema.
type taggedScalar struct{ kind, text string }

var (
	yaml11Int   = regexp.MustCompile(`^[+-]?(?:0b[01_]+|0[0-7_]+|0|[1-9][0-9_]*|0x[0-9a-fA-F_]+|[1-9][0-9_]*(?::[0-5]?[0-9])+)$`)
	yaml11Float = regexp.MustCompile(`^(?:[+-]?[0-9][0-9_]*\.[0-9_]*(?:[eE][+-][0-9]+)?|\.[0-9][0-9_]*(?:[eE][+-][0-9]+)?|[+-]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[+-]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$`)
	yaml11Date  = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
	yaml11Time  = regexp.MustCompile(`^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[+-][0-9]{1,2}(?::[0-9]{2})?))?$`)
)

// Resolve implicit scalars using PyYAML's YAML 1.1 spellings rather than
// letting yaml/v4 coerce them to whichever type the config field expects.
func scalarTag(n *yaml.Node) string {
	if n.Style&yaml.TaggedStyle != 0 {
		return n.ShortTag()
	}
	if n.Style&(yaml.SingleQuotedStyle|yaml.DoubleQuotedStyle|yaml.LiteralStyle|yaml.FoldedStyle) != 0 {
		return "!!str"
	}
	switch n.Value {
	case "", "~", "null", "Null", "NULL":
		return "!!null"
	case "=":
		return "!!value"
	case "yes", "Yes", "YES", "no", "No", "NO", "true", "True", "TRUE",
		"false", "False", "FALSE", "on", "On", "ON", "off", "Off", "OFF":
		return "!!bool"
	}
	switch {
	case yaml11Int.MatchString(n.Value):
		return "!!int"
	case yaml11Float.MatchString(n.Value):
		return "!!float"
	case yaml11Date.MatchString(n.Value), yaml11Time.MatchString(n.Value):
		return "!!timestamp"
	default:
		return "!!str"
	}
}

func decodeScalar(n *yaml.Node) (any, error) {
	switch scalarTag(n) {
	case "!!null":
		return nil, nil
	case "!!str":
		return n.Value, nil
	case "!!bool":
		switch strings.ToLower(n.Value) {
		case "yes", "on", "true":
			return true, nil
		case "no", "off", "false":
			return false, nil
		}
	case "!!int":
		if v, ok := parseInteger(n.Value); ok {
			return v, nil
		}
	case "!!float":
		return taggedScalar{"float", n.Value}, nil
	case "!!timestamp":
		if yaml11Date.MatchString(n.Value) {
			return taggedScalar{"date", n.Value}, nil
		}
		if yaml11Time.MatchString(n.Value) {
			return taggedScalar{"datetime", n.Value}, nil
		}
	case "!!binary":
		decoded, err := base64.StdEncoding.DecodeString(strings.Map(func(r rune) rune {
			if unicode.IsSpace(r) {
				return -1
			}
			return r
		}, n.Value))
		if err != nil {
			return nil, err
		}
		return taggedScalar{"bytes", string(decoded)}, nil
	}
	return nil, fmt.Errorf("invalid or unsupported YAML scalar tag %s", n.ShortTag())
}

func parseInteger(s string) (*big.Int, bool) {
	s = strings.ReplaceAll(s, "_", "")
	neg := strings.HasPrefix(s, "-")
	if neg || strings.HasPrefix(s, "+") {
		s = s[1:]
	}
	if s == "" {
		return nil, false
	}
	if strings.Contains(s, ":") {
		value := new(big.Int)
		base := big.NewInt(60)
		for part := range strings.SplitSeq(s, ":") {
			digit, ok := new(big.Int).SetString(part, 10)
			if !ok {
				return nil, false
			}
			value.Mul(value, base).Add(value, digit)
		}
		if neg {
			value.Neg(value)
		}
		return value, true
	}

	base := 10
	switch {
	case strings.HasPrefix(s, "0b"):
		base, s = 2, s[2:]
	case strings.HasPrefix(s, "0x"):
		base, s = 16, s[2:]
	case s[0] == '0':
		base = 8
	}
	if neg {
		s = "-" + s
	}
	return new(big.Int).SetString(s, base)
}

func pythonType(v any) string {
	switch v := v.(type) {
	case *mapping:
		return "dict"
	case []any:
		return "list"
	case string:
		return "str"
	case *big.Int:
		return "int"
	case bool:
		return "bool"
	case taggedScalar:
		return v.kind
	default:
		return "NoneType"
	}
}

func pythonKey(v any) string {
	switch v := v.(type) {
	case nil:
		return "None"
	case bool:
		if v {
			return "True"
		}
		return "False"
	case taggedScalar:
		if v.kind == "bytes" {
			return "b" + pythonRepr(v.text)
		}
		return v.text
	default:
		return fmt.Sprint(v)
	}
}

// pythonRepr quotes bad mode values and filenames like Python's !r.
func pythonRepr(s string) string {
	quote := '\''
	if strings.ContainsRune(s, '\'') && !strings.ContainsRune(s, '"') {
		quote = '"'
	}
	var b strings.Builder
	b.WriteRune(quote)
	for _, r := range s {
		switch {
		case r == quote || r == '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		case r == '\t':
			b.WriteString(`\t`)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\r':
			b.WriteString(`\r`)
		case unicode.IsPrint(r):
			b.WriteRune(r)
		case r < 0x100:
			fmt.Fprintf(&b, `\x%02x`, r)
		case r < 0x10000:
			fmt.Fprintf(&b, `\u%04x`, r)
		default:
			fmt.Fprintf(&b, `\U%08x`, r)
		}
	}
	b.WriteRune(quote)
	return b.String()
}
