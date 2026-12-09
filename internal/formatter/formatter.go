// Package formatter implements dual-track HTTP content negotiation and 8-format response encoding.
package formatter

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v4"

	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
)

// Canonical output format identifiers.
const (
	FormatJSON     = "json"
	FormatText     = "text"
	FormatCSV      = "csv"
	FormatXML      = "xml"
	FormatYAML     = "yaml"
	FormatMarkdown = "markdown"
	FormatSVG      = "svg"
	FormatJS       = "js"
)

var (
	// ErrUnsupportedFormat indicates an unknown or disallowed ?format= / file extension value.
	ErrUnsupportedFormat = errors.New("unsupported format parameter")
	// ErrNotAcceptable indicates an HTTP Accept media type that matches no supported format.
	ErrNotAcceptable = errors.New("requested accept media type is not supported")

	// AllFormats lists every supported public output format in canonical order.
	AllFormats = []string{
		FormatJSON,
		FormatText,
		FormatCSV,
		FormatXML,
		FormatYAML,
		FormatMarkdown,
		FormatSVG,
		FormatJS,
	}
)

// Options holds format-specific rendering hints such as DOM selector for JS or theme for SVG.
type Options struct {
	Selector string
	Theme    string
}

// Normalize maps format aliases ("txt", "md", "yml") to canonical format names.
func Normalize(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(strings.TrimPrefix(raw, "."))) {
	case "json":
		return FormatJSON, true
	case "text", "txt", "plain":
		return FormatText, true
	case "csv":
		return FormatCSV, true
	case "xml":
		return FormatXML, true
	case "yaml", "yml":
		return FormatYAML, true
	case "markdown", "md":
		return FormatMarkdown, true
	case "svg":
		return FormatSVG, true
	case "js", "javascript":
		return FormatJS, true
	default:
		return "", false
	}
}

// Resolve selects the output format in this order: path extension, ?format=
// query parameter, weighted Accept header, then JSON if Accept is absent.
//
// Resolve returns ErrUnsupportedFormat on invalid explicit format parameters and
// ErrNotAcceptable when an explicit Accept header matches none of allowed.
func Resolve(r *http.Request, queryFormat, pathExt string, allowed map[string]bool) (string, error) {
	explicit := pathExt
	if explicit == "" {
		explicit = queryFormat
	}
	if explicit != "" {
		f, ok := Normalize(explicit)
		if !ok || (len(allowed) > 0 && !allowed[f]) {
			return "", fmt.Errorf("%w: %q", ErrUnsupportedFormat, explicit)
		}
		return f, nil
	}

	var accepts []string
	for _, field := range r.Header.Values("Accept") {
		if strings.TrimSpace(field) != "" {
			accepts = append(accepts, field)
		}
	}
	accept := strings.Join(accepts, ",")
	if accept == "" {
		return FormatJSON, nil
	}

	bestFormat := ""
	bestQ := -1.0

	for part := range strings.SplitSeq(accept, ",") {
		segments := strings.Split(part, ";")
		media := strings.ToLower(strings.TrimSpace(segments[0]))
		q := 1.0
		for _, param := range segments[1:] {
			kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
			if len(kv) == 2 && strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
				parsed, err := strconv.ParseFloat(strings.TrimSpace(kv[1]), 64)
				if err != nil || parsed < 0 || parsed > 1 {
					q = -1
				} else {
					q = parsed
				}
			}
		}
		if q <= 0 {
			continue
		}

		var candidate string
		switch media {
		case "application/json", "text/html", "application/xhtml+xml", "*/*":
			candidate = FormatJSON
		case "text/plain":
			candidate = FormatText
		case "text/csv":
			candidate = FormatCSV
		case "application/xml", "text/xml":
			candidate = FormatXML
		case "application/yaml", "text/yaml", "application/x-yaml":
			candidate = FormatYAML
		case "text/markdown":
			candidate = FormatMarkdown
		case "image/svg+xml":
			candidate = FormatSVG
		case "application/javascript", "text/javascript":
			candidate = FormatJS
		}
		if candidate != "" && (len(allowed) == 0 || allowed[candidate]) && q > bestQ {
			bestFormat = candidate
			bestQ = q
		}
	}
	if bestFormat != "" {
		return bestFormat, nil
	}
	return "", ErrNotAcceptable
}

// WriteProblem writes an RFC 9457 application/problem+json error response to w.
func WriteProblem(w http.ResponseWriter, status int, title, detail string) {
	w.Header().Set("Content-Type", "application/problem+json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	prob := lexicon.ProblemDetails{
		Type:   "about:blank",
		Title:  title,
		Status: status,
		Detail: detail,
	}
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(prob)
}

// Render encodes env into format on w and sets Vary: Accept.
func Render(w http.ResponseWriter, format string, env lexicon.Envelope, opts Options) error {
	w.Header().Add("Vary", "Accept")

	switch format {
	case FormatJSON:
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		return enc.Encode(env)

	case FormatYAML:
		w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
		out, err := yaml.Marshal(env)
		if err != nil {
			return fmt.Errorf("marshal yaml: %w", err)
		}
		_, err = w.Write(out)
		return err

	case FormatXML:
		w.Header().Set("Content-Type", "application/xml; charset=utf-8")
		return renderXML(w, env)

	case FormatText:
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, err := w.Write([]byte(renderPlainText(env.Data)))
		return err

	case FormatCSV:
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		return renderCSV(w, env.Data)

	case FormatMarkdown:
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		_, err := w.Write([]byte(renderMarkdown(env.Data)))
		return err

	case FormatSVG:
		w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
		_, err := w.Write([]byte(renderSVGCard(env.Data, opts.Theme)))
		return err

	case FormatJS:
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		_, err := w.Write([]byte(renderJSEmbed(env.Data, opts.Selector)))
		return err

	default:
		return fmt.Errorf("%w: %q", ErrUnsupportedFormat, format)
	}
}

type xmlEnvelope struct {
	XMLName xml.Name             `xml:"response"`
	Data    any                  `xml:"data"`
	Meta    lexicon.ResponseMeta `xml:"meta"`
}

func renderXML(w http.ResponseWriter, env lexicon.Envelope) error {
	var buf bytes.Buffer
	buf.WriteString(xml.Header)
	enc := xml.NewEncoder(&buf)
	enc.Indent("", "  ")
	if err := enc.Encode(xmlEnvelope{Data: env.Data, Meta: env.Meta}); err != nil {
		return fmt.Errorf("encode xml: %w", err)
	}
	buf.WriteByte('\n')
	_, err := w.Write(buf.Bytes())
	return err
}

func renderPlainText(data any) string {
	var b strings.Builder
	switch v := data.(type) {
	case *lexicon.DailyEdition:
		if v != nil {
			writeDailyText(&b, *v)
		}
	case lexicon.DailyEdition:
		writeDailyText(&b, v)
	case []lexicon.Word:
		for i, w := range v {
			if i > 0 {
				b.WriteString("\n")
			}
			writeWordText(&b, w)
		}
	case *lexicon.Word:
		if v != nil {
			writeWordText(&b, *v)
		}
	case lexicon.Word:
		writeWordText(&b, v)
	case []lexicon.Quote:
		for i, q := range v {
			if i > 0 {
				b.WriteString("\n")
			}
			fmt.Fprintf(&b, "%s\n%s — %s\n", q.EN, q.ZH, q.Author)
		}
	}
	return stripTextControls(b.String())
}

func writeDailyText(b *strings.Builder, d lexicon.DailyEdition) {
	fmt.Fprintf(b, "[%s · %s]\n", d.Date, d.ServerTZ)
	writeWordText(b, d.Word)
	fmt.Fprintf(b, "Quote: \"%s\" — %s\n       %s\n", d.Quote.EN, d.Quote.Author, d.Quote.ZH)
}

func writeWordText(b *strings.Builder, w lexicon.Word) {
	ipaStr := formatIPACompact(w.IPA)
	lvl := ""
	if w.CEFR != "" {
		lvl = " (" + formatCEFR(w) + ")"
	}
	fmt.Fprintf(b, "%s%s%s\n", w.Word, ipaStr, lvl)
	for _, s := range w.Senses {
		fmt.Fprintf(b, "  %s. %s", s.POS, s.ZH)
		if s.EN != "" {
			fmt.Fprintf(b, " | %s", s.EN)
		}
		b.WriteByte('\n')
	}
	if len(w.Examples) > 0 {
		fmt.Fprintf(b, "  e.g. %s\n       %s\n", w.Examples[0].EN, w.Examples[0].ZH)
	}
}

func stripTextControls(s string) string {
	return strings.Map(func(r rune) rune {
		if (r < 0x20 && r != '\n' && r != '\t') || 0x7f <= r && r <= 0x9f {
			return -1
		}
		return r
	}, s)
}

// sanitizeCSVCell guards against spreadsheet formula injection (CWE-1236).
func sanitizeCSVCell(s string) string {
	if s == "" {
		return ""
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + s
	default:
		return s
	}
}

func renderCSV(w http.ResponseWriter, data any) (err error) {
	cw := csv.NewWriter(w)
	// Short output stays buffered until Flush, so its write error surfaces only here.
	defer func() {
		cw.Flush()
		if err == nil {
			err = cw.Error()
		}
	}()

	writeRow := func(cols ...string) error {
		for i, c := range cols {
			cols[i] = sanitizeCSVCell(c)
		}
		return cw.Write(cols)
	}

	writeWordsCSV := func(words []lexicon.Word) error {
		_ = writeRow("word", "ipa_uk", "ipa_us", "cefr", "pos", "zh_def", "en_def", "tags", "example_en", "example_zh", "cefr_source")
		for _, item := range words {
			uk, us := splitIPA(item.IPA)
			pos, zh, en := primarySense(item.Senses)
			exEN, exZH := "", ""
			if len(item.Examples) > 0 {
				exEN, exZH = item.Examples[0].EN, item.Examples[0].ZH
			}
			if err := writeRow(item.Word, uk, us, item.CEFR, pos, zh, en, strings.Join(item.Tags, "|"), exEN, exZH, item.CEFRSource); err != nil {
				return err
			}
		}
		return nil
	}

	switch v := data.(type) {
	case *lexicon.DailyEdition:
		if v == nil {
			return nil
		}
		_ = writeRow("date", "word", "ipa_uk", "ipa_us", "cefr", "pos", "zh_def", "en_def", "quote_en", "quote_zh", "quote_author", "cefr_source")
		uk, us := splitIPA(v.Word.IPA)
		pos, zh, en := primarySense(v.Word.Senses)
		return writeRow(v.Date, v.Word.Word, uk, us, v.Word.CEFR, pos, zh, en, v.Quote.EN, v.Quote.ZH, v.Quote.Author, v.Word.CEFRSource)

	case []lexicon.DailyEdition:
		_ = writeRow("date", "word", "cefr", "pos", "zh_def", "quote_en", "quote_zh", "quote_author", "cefr_source")
		for _, d := range v {
			pos, zh, _ := primarySense(d.Word.Senses)
			if err := writeRow(d.Date, d.Word.Word, d.Word.CEFR, pos, zh, d.Quote.EN, d.Quote.ZH, d.Quote.Author, d.Word.CEFRSource); err != nil {
				return err
			}
		}
		return nil

	case *lexicon.DailyCalendar:
		if v == nil {
			return nil
		}
		_ = writeRow("date", "word", "cefr", "zh_def")
		for _, d := range v.Days {
			if err := writeRow(d.Date, d.Word, d.CEFR, d.ZH); err != nil {
				return err
			}
		}
		return nil

	case *lexicon.Word:
		if v == nil {
			return nil
		}
		return writeWordsCSV([]lexicon.Word{*v})

	case lexicon.Word:
		return writeWordsCSV([]lexicon.Word{v})

	case []lexicon.Word:
		return writeWordsCSV(v)

	case []lexicon.Quote:
		_ = writeRow("id", "en", "zh", "author", "category", "attribution")
		for _, q := range v {
			if err := writeRow(strconv.FormatUint(uint64(q.ID), 10), q.EN, q.ZH, q.Author, q.Category, q.Attribution); err != nil {
				return err
			}
		}
		return nil
	}
	return nil
}

func renderMarkdown(data any) string {
	var b strings.Builder
	switch v := data.(type) {
	case *lexicon.DailyEdition:
		if v != nil {
			writeDailyMarkdown(&b, *v)
		}
	case []lexicon.DailyEdition:
		for i, d := range v {
			if i > 0 {
				b.WriteString("\n\n")
			}
			writeDailyMarkdown(&b, d)
		}
	case []lexicon.Word:
		for i, w := range v {
			if i > 0 {
				b.WriteString("\n")
			}
			writeWordMarkdown(&b, w)
		}
	case *lexicon.Word:
		if v != nil {
			writeWordMarkdown(&b, *v)
		}
	case []lexicon.Quote:
		for _, q := range v {
			fmt.Fprintf(&b, "> %s  \n> %s — %s (%s)\n\n", markdownEmphasis(q.EN, "**"), markdownLiteral(q.ZH), markdownEmphasis(q.Author, "*"), markdownLiteral(q.Attribution))
		}
	}
	return b.String()
}

func writeDailyMarkdown(b *strings.Builder, d lexicon.DailyEdition) {
	fmt.Fprintf(b, "### Daily English · %s (%s)\n\n", markdownLiteral(d.Date), markdownLiteral(d.ServerTZ))
	writeWordMarkdown(b, d.Word)
	fmt.Fprintf(b, "\n> \"%s\" — %s  \n> %s  \n> %s\n", markdownLiteral(d.Quote.EN), markdownEmphasis(d.Quote.Author, "**"), markdownLiteral(d.Quote.ZH), markdownEmphasis(d.Quote.Attribution, "*"))
}

func writeWordMarkdown(b *strings.Builder, w lexicon.Word) {
	ipaStr := markdownLiteral(formatIPACompact(w.IPA))
	badge := ""
	if w.CEFR != "" {
		if code := markdownCode(formatCEFR(w)); code != "" {
			badge = " " + code
		}
	}
	fmt.Fprintf(b, "%s%s%s\n", markdownEmphasis(w.Word, "**"), ipaStr, badge)
	for _, s := range w.Senses {
		fmt.Fprintf(b, "- %s %s", "*"+markdownLiteral(strings.TrimSpace(s.POS))+".*", markdownLiteral(s.ZH))
		if s.EN != "" {
			fmt.Fprintf(b, " — %s", markdownLiteral(s.EN))
		}
		b.WriteByte('\n')
	}
	for _, ex := range w.Examples {
		fmt.Fprintf(b, "  - %s / %s *(%s)*\n", markdownLiteral(ex.EN), markdownLiteral(ex.ZH), markdownLiteral(ex.Attribution))
	}
}

// markdownCode chooses a fence longer than any backtick run in the field.
func markdownCode(s string) string {
	s = strings.NewReplacer("\n", " ", "\t", " ").Replace(stripTextControls(s))
	if strings.TrimSpace(s) == "" {
		return ""
	}
	longest, run := 0, 0
	for _, r := range s {
		if r == '`' {
			run++
			longest = max(longest, run)
		} else {
			run = 0
		}
	}
	fence := strings.Repeat("`", longest+1)
	if longest == 0 && (!strings.HasPrefix(s, " ") || !strings.HasSuffix(s, " ")) {
		return fence + s + fence
	}
	return fence + " " + s + " " + fence
}

func markdownEmphasis(s, marker string) string {
	literal := strings.TrimSpace(markdownLiteral(s))
	if literal == "" {
		return ""
	}
	return marker + literal + marker
}

// markdownLiteral keeps corpus text inline so it cannot create a new block.
// Backslash escapes cover CommonMark punctuation and common GFM extensions.
func markdownLiteral(s string) string {
	var b strings.Builder
	for _, r := range stripTextControls(s) {
		if r == '\n' || r == '\t' {
			b.WriteByte(' ')
			continue
		}
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		default:
			if strings.ContainsRune(`!"#$%'()*+,-./:;=?@[\]^_`+"`"+`{|}~`, r) {
				b.WriteByte('\\')
			}
			b.WriteRune(r)
		}
	}
	return b.String()
}

func formatCEFR(w lexicon.Word) string {
	if w.CEFRSource != "" {
		return w.CEFR + " · " + w.CEFRSource
	}
	return w.CEFR
}

func escapeXML(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s)) // strings.Builder cannot fail.
	return b.String()
}

func renderSVGCard(data any, theme string) string {
	bg, border, ink, sub, accent, badgeBg := "#ffffff", "#cbd5e1", "#0f172a", "#475569", "#0d9488", "#f1f5f9"
	if strings.EqualFold(theme, "dark") {
		bg, border, ink, sub, accent, badgeBg = "#0f172a", "#334155", "#f8fafc", "#94a3b8", "#2dd4bf", "#1e293b"
	}

	title, phonetic, badge, line1, line2, footer := "Open Daily English", "", "", "", "", "open-daily-english"
	var cefrSource string

	switch v := data.(type) {
	case *lexicon.DailyEdition:
		if v != nil {
			title = v.Word.Word
			phonetic = strings.TrimSpace(formatIPACompact(v.Word.IPA))
			badge = v.Date + " · " + v.Word.CEFR
			cefrSource = v.Word.CEFRSource
			pos, zh, en := primarySense(v.Word.Senses)
			if pos != "" {
				line1 = pos + ". " + truncateRunes(zh, 34)
			} else {
				line1 = truncateRunes(en, 56)
			}
			line2 = "“" + truncateRunes(v.Quote.EN, 62) + "” — " + v.Quote.Author
			footer = truncateRunes(v.Quote.ZH, 42) + " · " + v.Quote.License
		}
	case []lexicon.Word:
		if len(v) > 0 {
			w := v[0]
			title = w.Word
			phonetic = strings.TrimSpace(formatIPACompact(w.IPA))
			badge = w.CEFR
			cefrSource = w.CEFRSource
			pos, zh, en := primarySense(w.Senses)
			line1 = strings.TrimSpace(pos + ". " + truncateRunes(zh, 36))
			line2 = truncateRunes(en, 68)
			if len(w.Examples) > 0 {
				footer = truncateRunes(w.Examples[0].EN, 68)
			}
		}
	case *lexicon.Word:
		if v != nil {
			title = v.Word
			phonetic = strings.TrimSpace(formatIPACompact(v.IPA))
			badge = v.CEFR
			cefrSource = v.CEFRSource
			pos, zh, en := primarySense(v.Senses)
			line1 = strings.TrimSpace(pos + ". " + truncateRunes(zh, 36))
			line2 = truncateRunes(en, 68)
		}
	case []lexicon.Quote:
		if len(v) > 0 {
			q := v[0]
			title = "Daily Quote"
			badge = q.Category
			line1 = "“" + truncateRunes(q.EN, 64) + "”"
			line2 = truncateRunes(q.ZH, 40) + " — " + q.Author
			footer = q.Attribution
		}
	}

	sourceLabel := ""
	if cefrSource != "" {
		sourceLabel = fmt.Sprintf(`
  <text x="480" y="84" text-anchor="middle" font-family="ui-monospace, monospace" font-size="11.5" fill="%s">%s</text>`,
			sub, escapeXML(cefrSource))
	}
	escapedTitle := escapeXML(title)
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="560" height="210" viewBox="0 0 560 210" role="img" aria-label="%s">
  <rect x="1" y="1" width="558" height="208" rx="14" fill="%s" stroke="%s" stroke-width="1.5"/>
  <rect x="24" y="24" width="4" height="34" rx="2" fill="%s"/>
  <text x="38" y="48" font-family="system-ui, -apple-system, sans-serif" font-size="26" font-weight="700" fill="%s">%s</text>
  <text x="38" y="72" font-family="ui-monospace, monospace" font-size="13" fill="%s">%s</text>
  <rect x="424" y="24" width="112" height="26" rx="13" fill="%s"/>
  <text x="480" y="41" text-anchor="middle" font-family="ui-monospace, monospace" font-size="11.5" fill="%s">%s</text>%s
  <text x="24" y="112" font-family="system-ui, -apple-system, sans-serif" font-size="15.5" font-weight="500" fill="%s">%s</text>
  <text x="24" y="144" font-family="system-ui, -apple-system, sans-serif" font-size="13.5" fill="%s">%s</text>
  <line x1="24" y1="168" x2="536" y2="168" stroke="%s" stroke-width="1"/>
  <text x="24" y="190" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" fill="%s">%s</text>
</svg>`,
		escapedTitle,
		bg, border, accent,
		ink, escapedTitle,
		sub, escapeXML(phonetic),
		badgeBg, accent, escapeXML(strings.Trim(badge, " ·")), sourceLabel,
		ink, escapeXML(line1),
		sub, escapeXML(line2),
		border,
		sub, escapeXML(footer),
	)
}

func renderJSEmbed(data any, selector string) string {
	if strings.TrimSpace(selector) == "" {
		selector = ".open-daily-english"
	}
	text := strings.TrimSpace(renderPlainText(data))
	selJSON, _ := json.Marshal(selector)
	txtJSON, _ := json.Marshal(text)
	return fmt.Sprintf(
		"(function(){var el=document.querySelector(%s);if(el){el.textContent=%s;}})();\n",
		selJSON,
		txtJSON,
	)
}

func formatIPACompact(ipa *lexicon.IPA) string {
	if ipa == nil {
		return ""
	}
	if ipa.UK != "" && ipa.US != "" && ipa.UK != ipa.US {
		return fmt.Sprintf(" [UK %s · US %s]", ipa.UK, ipa.US)
	}
	if ipa.US != "" {
		return " " + ipa.US
	}
	if ipa.UK != "" {
		return " " + ipa.UK
	}
	return ""
}

func splitIPA(ipa *lexicon.IPA) (string, string) {
	if ipa == nil {
		return "", ""
	}
	return ipa.UK, ipa.US
}

func primarySense(senses []lexicon.Sense) (string, string, string) {
	if len(senses) == 0 {
		return "", "", ""
	}
	return senses[0].POS, senses[0].ZH, senses[0].EN
}

func truncateRunes(s string, maxRunes int) string {
	r := []rune(strings.ReplaceAll(s, "\n", " "))
	if len(r) <= maxRunes {
		return string(r)
	}
	return string(r[:maxRunes-1]) + "…"
}
