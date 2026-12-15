// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package quotemerge

import (
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// apostrophes join the parts of a contraction, so ENKey deletes them instead
// of breaking the word. ʼ is the modifier letter apostrophe.
const apostrophes = "'‘’ʼ`"

// ENKey returns a comparison key, not display text. It applies NFKC and
// lowercases; deletes apostrophes and invisible format characters such as
// U+2060; turns dashes and all other punctuation and symbols into word breaks;
// and maps the British spellings below to American ones. Contractions are not
// expanded.
func ENKey(en string) string {
	text := strings.Map(func(r rune) rune {
		switch {
		case strings.ContainsRune(apostrophes, r) || unicode.Is(unicode.Cf, r):
			return -1
		case unicode.IsPunct(r) || unicode.IsSymbol(r):
			return ' '
		}
		return unicode.ToLower(r)
	}, norm.NFKC.String(en))
	words := strings.Fields(text)
	for i, word := range words {
		if us, ok := americanSpelling[word]; ok {
			words[i] = us
		}
	}
	return strings.Join(words, " ")
}

// Only these whole words and common inflections are equivalent. Avoid suffix
// rules that would rewrite unrelated words (for example, "devour").
var americanSpelling = map[string]string{
	"favour": "favor", "favours": "favors", "favoured": "favored",
	"colour": "color", "colours": "colors", "coloured": "colored",
	"honour": "honor", "honours": "honors", "honoured": "honored",
	"labour": "labor", "labours": "labors", "laboured": "labored",
	"neighbour": "neighbor", "neighbours": "neighbors", "neighboured": "neighbored",
	"behaviour": "behavior", "behaviours": "behaviors",
	"humour": "humor", "humours": "humors", "humoured": "humored",
	"rumour": "rumor", "rumours": "rumors", "rumoured": "rumored",
	"harbour": "harbor", "harbours": "harbors", "harboured": "harbored",
	"valour": "valor", "valours": "valors",
	"vigour": "vigor", "vigours": "vigors",
	"armour": "armor", "armours": "armors", "armoured": "armored",
	"endeavour": "endeavor", "endeavours": "endeavors", "endeavoured": "endeavored",
	"savour": "savor", "savours": "savors", "savoured": "savored",
	"centre": "center", "centres": "centers", "centred": "centered",
	"theatre": "theater", "theatres": "theaters",
	"metre": "meter", "metres": "meters",
	"grey": "gray", "greys": "grays", "greyed": "grayed",
	"travelled": "traveled", "travelling": "traveling",
	"realise": "realize", "realises": "realizes", "realised": "realized",
	"recognise": "recognize", "recognises": "recognizes", "recognised": "recognized",
	"organise": "organize", "organises": "organizes", "organised": "organized",
	"apologise": "apologize", "apologises": "apologizes", "apologised": "apologized",
	"criticise": "criticize", "criticises": "criticizes", "criticised": "criticized",
}

// negation reports whether an ENKey word negates its clause. Near matches
// compare polarity: an odd number of negations makes a quote negative.
func negation(word string) bool {
	switch word {
	case "not", "no", "never", "nor", "neither", "nothing", "nobody", "none", "nowhere", "cannot",
		"dont", "doesnt", "didnt", "isnt", "arent", "wasnt", "werent", "cant", "couldnt",
		"wont", "wouldnt", "shouldnt", "mustnt", "havent", "hasnt", "hadnt", "aint":
		return true
	}
	return false
}

// Ignore common function words only for near matches. Negations stay content
// words, and near matches also compare their polarity (see negation).
func stopword(word string) bool {
	switch word {
	case "a", "an", "the",
		"about", "at", "by", "for", "from", "in", "into", "of", "on", "to", "with",
		"i", "me", "my", "we", "us", "our", "you", "your", "he", "him", "his",
		"she", "her", "it", "its", "they", "them", "their", "this", "that", "these", "those",
		"am", "is", "are", "was", "were", "be", "been", "being", "do", "does", "did",
		"have", "has", "had", "can", "could", "may", "might", "must", "shall", "should", "will", "would":
		return true
	}
	return false
}
