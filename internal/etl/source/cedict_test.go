// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package source

import (
	"errors"
	"fmt"
	"io"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/corpus"
)

func cedictQuotes(t *testing.T, stream corpus.Quotes) []corpus.Quote {
	t.Helper()
	var quotes []corpus.Quote
	for q, err := range stream {
		if err != nil {
			t.Fatal(err)
		}
		quotes = append(quotes, q)
	}
	return quotes
}

// Example entries: CC-CEDICT (MDBG) · CC BY-SA 4.0.
func TestCEDICTExamples(t *testing.T) {
	for _, tc := range []struct {
		line, zh, en, kind string
	}{
		{"空頭支票 空头支票 [kong1 tou2 zhi1 piao4] /bounced check; bad check/(idiom) empty promise/",
			"空头支票", "empty promise", corpus.CategoryIdiom},
		{"小菜一碟 小菜一碟 [xiao3 cai4 yi1 die2] /a small appetizer/a piece of cake; very easy (idiom)/",
			"小菜一碟", "a piece of cake; very easy", corpus.CategoryIdiom},
		{"新陳代謝 新陈代谢 [xin1 chen2 dai4 xie4] /metabolism (biology)/the new replaces the old (idiom)/",
			"新陈代谢", "the new replaces the old", corpus.CategoryIdiom},
		{"進退中繩 进退中绳 [jin4 tui4 zhong1 sheng2] /to advance or retreat, each has its rules (idiom from Zhuangzi); many translations are possible/",
			"进退中绳", "to advance or retreat, each has its rules", corpus.CategoryIdiom},
		{"進退有常 进退有常 [jin4 tui4 you3 chang2] /to advance or retreat, each has its rules (idiom from Zhuangzi); many translations are possible/",
			"进退有常", "to advance or retreat, each has its rules", corpus.CategoryIdiom},
		{"高聳入雲 高耸入云 [gao1 song3 ru4 yun2] /tall and erect, reaching through the clouds (idiom); used to describe tall mountain or skyscraper/",
			"高耸入云", "tall and erect, reaching through the clouds", corpus.CategoryIdiom},
		{"一瓶子不響，半瓶子晃蕩 一瓶子不响，半瓶子晃荡 [yi1 ping2 zi5 bu4 xiang3 , ban4 ping2 zi5 huang4 dang5] /lit. a full bottle makes no sound; a half-filled bottle sloshes (idiom)/fig. empty vessels make the most noise/",
			"一瓶子不响，半瓶子晃荡", "Empty vessels make the most noise.", corpus.CategoryProverb},
		{"見機行事 见机行事 [jian4 ji1 xing2 shi4] /see the opportunity and act (idiom); to act according to circumstances/to play it by ear/to use one's discretion/",
			"见机行事", "see the opportunity and act; to act according to circumstances", corpus.CategoryIdiom},
		{
			"一蹶不振 一蹶不振 [yi1 jue2 bu4 zhen4] /one stumble, unable to rise (idiom); a setback leading to total collapse/ruined at a stroke/unable to recover after a minor hitch/",
			"一蹶不振", "a setback leading to total collapse", corpus.CategoryIdiom,
		},
		{
			"擲地有聲 掷地有声 [zhi4 di4 you3 sheng1] /lit. if thrown on the floor, it will make a sound (idiom)/fig. (of one's words) powerful and resonating/to have substance/",
			"掷地有声", "(of one's words) powerful and resonating", corpus.CategoryIdiom,
		},
		{
			"海晏河清 海晏河清 [hai3 yan4 he2 qing1] /(lit.) the Yellow River is clear and the seas are calm (idiom)/(fig.) the world is at peace/",
			"海晏河清", "the world is at peace", corpus.CategoryIdiom,
		},
		{
			"龍生龍，鳳生鳳 龙生龙，凤生凤 [long2 sheng1 long2 , feng4 sheng1 feng4] /(proverb) (lit.) dragons beget dragons, phoenixes beget phoenixes/(fig.) the apple doesn't fall far from the tree/",
			"龙生龙，凤生凤", "The apple doesn't fall far from the tree.", corpus.CategoryProverb,
		},
		{
			"懶驢上磨屎尿多 懒驴上磨屎尿多 [lan3 lu:2 shang4 mo4 shi3 niao4 duo1] /(proverb) A lazy person will find many excuses to delay working/lit. When a lazy donkey is turning a grindstone, it takes a lot of time off for peeing and pooing/",
			"懒驴上磨屎尿多", "", "",
		},
		{
			"咬牙切齒 咬牙切齿 [yao3 ya2 qie4 chi3] /(idiom) to gnash one's teeth; to fume with rage/",
			"咬牙切齿", "to gnash one's teeth; to fume with rage", corpus.CategoryIdiom,
		},
		{
			"誨人不倦 诲人不倦 [hui4 ren2 bu4 juan4] /instructing with tireless zeal (idiom, from Analects)/",
			"诲人不倦", "instructing with tireless zeal", corpus.CategoryIdiom,
		},
		{
			"為富不仁，為仁不富 为富不仁，为仁不富 [wei2 fu4 bu4 ren2 , wei2 ren2 bu4 fu4] /(proverb, from Mencius) the rich are not benevolent, and the benevolent are not rich/",
			"为富不仁，为仁不富", "The rich are not benevolent, and the benevolent are not rich.", corpus.CategoryProverb,
		},
		{
			"完事大吉 完事大吉 [wan2 shi4 da4 ji2] /(idiom) (usu. after 就[jiu4]) (having done such-and-such) everything is now fine; that's the end of the matter; (one is) all set/",
			"完事大吉", "(having done such-and-such) everything is now fine; that's the end of the matter", corpus.CategoryIdiom,
		},
		{
			"後來居上 后来居上 [hou4 lai2 ju1 shang4] /(idiom) see 後來者居上|后来者居上[hou4 lai2 zhe3 ju1 shang4]/",
			"后来居上", "", "",
		},
		{
			"少壯不努力，老大徒傷悲 少壮不努力，老大徒伤悲 [shao4 zhuang4 bu4 nu3 li4 , lao3 da4 tu2 shang1 bei1] /if you are lazy in your prime, you'll be sorry in your old age/",
			"少壮不努力，老大徒伤悲", "If you are lazy in your prime, you'll be sorry in your old age.", corpus.CategoryProverb,
		},
		{
			"寧為雞頭，不為鳳尾 宁为鸡头，不为凤尾 [ning4 wei2 ji1 tou2 , bu4 wei2 feng4 wei3] /see 寧做雞頭，不做鳳尾|宁做鸡头，不做凤尾[ning4 zuo4 ji1 tou2 , bu4 zuo4 feng4 wei3]/",
			"宁为鸡头，不为凤尾", "", "",
		},
		{
			"不在其位，不謀其政 不在其位，不谋其政 [bu4 zai4 qi2 wei4 , bu4 mou2 qi2 zheng4] /don't meddle in affairs that are not part of your position (Confucius)/",
			"不在其位，不谋其政", "Don't meddle in affairs that are not part of your position (Confucius).", corpus.CategoryProverb,
		},
		// Long idioms use the same formatting and attribution as proverbs.
		{
			"養兵千日，用在一朝 养兵千日，用在一朝 [yang3 bing1 qian1 ri4 , yong4 zai4 yi1 zhao1] /lit. train an army for a thousand days to use it for one morning (idiom)/fig. extensive preparation eventually pays off/",
			"养兵千日，用在一朝", "Extensive preparation eventually pays off.", corpus.CategoryProverb,
		},
		// Removing a tag must not leave a space before the following stop.
		{
			"牡丹雖好，全仗綠葉扶持 牡丹虽好，全仗绿叶扶持 [mu3 dan5 sui1 hao3 , quan2 zhang4 lu:4 ye4 fu2 chi2] /Although the peony is beautiful, it depends entirely on help from the green leaves (idiom). However brilliant you may be, you can't do anything without support from others./",
			"牡丹虽好，全仗绿叶扶持", "Although the peony is beautiful, it depends entirely on help from the green leaves. However brilliant you may be, you can't do anything without support from others.", corpus.CategoryProverb,
		},
		// Glosses that call the text a slogan or motto describe it rather than translate it.
		{
			"取其精華，去其糟粕 取其精华，去其糟粕 [qu3 qi2 jing1 hua2 , qu4 qi2 zao1 po4] /take the cream, discard the dross (political and educational slogan)/keep what is good, discard the rest/You need to be selective when studying./In modernizing the country, don't accept uncritically all foreign ideas./",
			"取其精华，去其糟粕", "Keep what is good, discard the rest.", corpus.CategoryProverb,
		},
		{
			"富國強兵 富国强兵 [fu4 guo2 qiang2 bing1] /lit. rich country, strong army (idiom); slogan of legalist philosophers in pre-Han times/Make the country wealthy and the military powerful, slogan of modernizers in Qing China and Meiji Japan (Japanese pronunciation: Fukoku kyōhei)/",
			"富国强兵", "rich country, strong army", corpus.CategoryIdiom,
		},
	} {
		t.Run(tc.zh, func(t *testing.T) {
			path := writeInput(t, "cedict.txt", tc.line)
			got := cedictQuotes(t, ParseCEDICTQuotes(path, nil))
			if tc.kind == "" {
				if len(got) != 0 {
					t.Fatalf("filtered entry yielded %+v", got)
				}
				return
			}
			author := "Chinese Idiom"
			if tc.kind == corpus.CategoryProverb {
				author = "Chinese Proverb"
			}
			want := corpus.Quote{
				EN: tc.en, ZH: tc.zh, KeyZH: true, Author: author, Category: tc.kind,
				Source: "cc_cedict", License: corpus.LicenseCCBYSA40, Attribution: "CC-CEDICT (MDBG) · CC BY-SA 4.0",
			}
			if len(got) != 1 || got[0] != want {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		})
	}
}

func TestCEDICTKinds(t *testing.T) {
	for _, tc := range []struct{ simp, senses, want string }{
		{"甲乙丙，丁戊己", "seven runes", corpus.CategoryProverb},
		{"甲乙丙，丁戊", "six runes", ""},
		{"甲乙丙,丁戊己", "ASCII comma", ""},
		{"甲乙丙丁戊己庚", "no comma", ""},
		{"甲乙丙，丁戊己", "(idiom) tagged", corpus.CategoryProverb},
		{"甲乙，丙丁", "(idiom) four Han characters", corpus.CategoryIdiom},
		{"甲乙甲乙甲", "(idiom) five Han characters, two distinct", corpus.CategoryProverb},
		{"甲乙丙丁戊己庚", "(idiom) tagged, no comma", corpus.CategoryProverb},
		{"一山不容二虎", "(idiom) tagged", corpus.CategoryProverb},
		{"一年之计在于春", "(idiom) tagged", corpus.CategoryProverb},
		{"墙倒众人推", "(idiom) tagged", corpus.CategoryProverb},
		{"一刀切", "(idiom) tagged", corpus.CategoryIdiom},
		{"唱高调", "(idiom) tagged", corpus.CategoryIdiom},
		{"甲乙", "(idiom) tagged", corpus.CategoryIdiom},
		{"甲", "(idiom) tagged/also tagged (saying, local)", corpus.CategoryProverb},
		{"甲", "(proverb) tagged/(idiom) second", corpus.CategoryProverb},
		{"甲", "(idiom from Mencius) tagged", corpus.CategoryIdiom},
		{"甲", "(idiomatic usage) not a tag", ""},
	} {
		e := cedictEntry{simp: tc.simp, senses: tc.senses}
		if got := e.kind(); got != tc.want {
			t.Errorf("kind of %q /%s/ = %q, want %q", tc.simp, tc.senses, got, tc.want)
		}
	}
}

func TestCEDICTEnglish(t *testing.T) {
	for _, tc := range []struct{ senses, want string }{
		{"lit. first; second (idiom)/plain", "plain"},
		{"lit. one day, a thousand miles (idiom); rapid progress", "rapid progress"},
		{"lit. first; second (idiom); meaning/plain", "meaning"},
		{"(lit.) first; second; (fig.) third; explanation", "third; explanation"},
		{"(idiom) lit. and fig. both/another", "both"},
		{"plain; extra/fig. first; (fig.) next; last/fig. later", "first; next"},
		{"plain; fig. better; explanation", "better; explanation"},
		{"first; lit. literal; later", "first"},
		{"fig. first; literal (idiom); later", "first"},
		{"(fig.) first; see above; next/other", "first; next"},
		{"one (idiom)/second", "one"},
		{"literal (idiom, from a book); see above/lit. last", "literal"},
		{"(idiom) (lit.) only literal/lit. later", "only literal"},
		{"(idiom) (lit. and fig.) both/another", "both"},
		{"fig. first (idiom); explanation", "first; explanation"},
		{"(idiom) (of eyes)   bright (注)  and (note [old]) clear,; ", "(of eyes) bright and clear"},
		{"(idiom) sb's sth's sb sth; tabsb sth2 sb_ sthg", "somebody's something's somebody something; tabsb sth2 sb_ sthg"},
		{"(idiom) ésb sthé; sb, sth", "ésb sthé; somebody, something"},
		{"(idiom) , \t only; ,", "only"},
		{"(idiom) fig. Chinese 漢/plain", "plain"},
		{"(idiom) fig. use [this]/fig. use|that/plain", "plain"},
		{"(idiom) fig. 𠀀/あ/한/see above", ""},
		{"(idiom) Keep this!", "Keep this!"},
	} {
		if got := cedictEnglish(tc.senses, corpus.CategoryIdiom); got != tc.want {
			t.Errorf("idiom /%s/ = %q, want %q", tc.senses, got, tc.want)
		}
	}
	for _, prefix := range []string{"see also ", "see above ", "see below ", "variant of ", "old variant of ", "also written ", "abbr. for ", "CL:"} {
		if got := cedictEnglish("(idiom) "+prefix+"another entry", corpus.CategoryIdiom); got != "" {
			t.Errorf("cross-reference %q yielded %q", prefix, got)
		}
	}
	for _, tc := range []struct{ senses, want string }{
		{"(saying) déjà vu.", "Déjà vu."},
		{"(proverb) 'enough!", "'Enough!"},
		{"(saying) why?", "Why?"},
		{"(saying) “why?”", "“Why?”"},
		{"(saying) 'enough!'", "'Enough!'"},
		{"(saying) (enough.)", "(Enough.)"},
		{"(saying) wait…", "Wait…"},
		{"(saying) “wait”", "“Wait”."},
		{"(saying) see nothing", "See nothing."},
	} {
		if got := cedictEnglish(tc.senses, corpus.CategoryProverb); got != tc.want {
			t.Errorf("proverb /%s/ = %q, want %q", tc.senses, got, tc.want)
		}
	}
}

func TestCEDICTRuneLimits(t *testing.T) {
	// At the 40-rune limit, keep the idiom cases below five Han characters.
	zh := "甲乙丙丁" + strings.Repeat("！", 36)
	en := strings.Repeat("é", 200)
	for _, tc := range []struct{ simp, senses, want string }{
		{zh, "(idiom) " + en, en},
		{zh + "\x7f", "(idiom) " + en + "\u0080", en},
		{zh + "乙", "(idiom) short", ""},
		{zh, "(idiom) " + en + "é/short", ""},
		{zh, "(proverb) " + en, ""},
		{zh, "(idiom) " + strings.Repeat("é", 197) + "; x", strings.Repeat("é", 197) + "; x"},
		{zh, "(idiom) " + strings.Repeat("é", 198) + "; x", strings.Repeat("é", 198)},
		{zh, "(proverb) " + strings.Repeat("é", 197) + "; x", "É" + strings.Repeat("é", 196) + "."},
	} {
		line := fmt.Sprintf("甲 %s [jia3] /%s/", tc.simp, tc.senses)
		got := cedictQuotes(t, ParseCEDICTQuotes(writeInput(t, "cedict.txt", line), nil))
		if tc.want == "" && len(got) != 0 || tc.want != "" && (len(got) != 1 || got[0].EN != tc.want || got[0].ZH != zh) {
			t.Errorf("%s: got %+v, want EN %q", line, got, tc.want)
		}
	}
}

func TestCEDICTStream(t *testing.T) {
	path := writeInput(t, "cedict.txt", strings.Join([]string{
		"# header", "", "甲 甲 [jia3] /ordinary word/",
		"乙 乙 [yi3] /(idiom) see above/",
		"乙 乙 [yi3] /(idiom) shared/",
		"乙 乙！ [yi4] /(proverb) normalized duplicate/",
		"丙 丙 [bing3] /(idiom) shared/",
		"invalid",
		"丁 丁 [ding1] /(idiom) never reached/",
	}, "\r\n"))
	stream := ParseCEDICTQuotes(path, new(2))
	got := cedictQuotes(t, stream)
	if len(got) != 2 || got[0].ZH != "乙" || got[1].ZH != "丙" || got[0].EN != got[1].EN {
		t.Fatalf("first two distinct keys = %+v", got)
	}
	if again := cedictQuotes(t, stream); !slices.Equal(got, again) {
		t.Fatalf("second iteration returned %+v", again)
	}
	if n := len(cedictQuotes(t, ParseCEDICTQuotes(path, new(0)))); n != 0 {
		t.Fatalf("limit 0 yielded %d", n)
	}
	if first, err := firstResult(t, ParseCEDICTQuotes(path, nil)); err != nil || first != got[0] {
		t.Fatalf("early stop = %+v, %v", first, err)
	}
	i := 0
	for q, err := range ParseCEDICTQuotes(path, nil) {
		if i < 2 {
			if err != nil || q != got[i] {
				t.Fatalf("record %d = %+v, %v", i, q, err)
			}
		} else if q != (corpus.Quote{}) || err == nil || !strings.Contains(err.Error(), "line 8") {
			t.Fatalf("fatal error = %+v, %v", q, err)
		}
		i++
	}
	if i != 3 {
		t.Fatalf("got %d results, want two quotes and one error", i)
	}
}

func TestCEDICTMalformed(t *testing.T) {
	for _, bad := range []string{
		"# invalid comment \xff",
		"甲 [jia3] /missing field/", "甲 甲 jia3 /missing brackets/", "甲 甲 [] /no pinyin/",
		"甲 甲 [jia3] no slash/", "甲 甲 [jia3] /no slash", "甲 甲 [jia3] //",
		"甲 甲 [jia3] /first//last/", "甲 甲 [jia3] /invalid \xff/",
	} {
		path := writeInput(t, "cedict.txt", "# header\n漢 汉 [han4] /word/\n"+bad)
		q, err := firstResult(t, ParseCEDICTQuotes(path, nil))
		if q != (corpus.Quote{}) || err == nil || !strings.Contains(err.Error(), path+": line 3") {
			t.Errorf("%q: quote = %+v, %v", bad, q, err)
		}
		if s, err := LoadCEDICTSimplifier(path); s != nil || err == nil || !strings.Contains(err.Error(), path+": line 3") {
			t.Errorf("%q: simplifier = %+v, %v", bad, s, err)
		}
	}
	if _, err := firstResult(t, ParseCEDICTQuotes(writeInput(t, "bad.gz", "\x1f\x8b"), nil)); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated gzip: %v", err)
	}
	if _, err := LoadCEDICTSimplifier(t.TempDir() + "/missing"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing file: %v", err)
	}
	old := kaikkiLineLimit
	t.Cleanup(func() { kaikkiLineLimit = old })
	kaikkiLineLimit = 16
	path := writeInput(t, "long.txt", "# header\n#"+strings.Repeat("a", 16))
	if _, err := firstResult(t, ParseCEDICTQuotes(path, nil)); err == nil || !strings.Contains(err.Error(), "line 2 exceeds 16 bytes") {
		t.Fatalf("line limit: %v", err)
	}
}

func TestCEDICTSimplifier(t *testing.T) {
	s, err := LoadCEDICTSimplifier("../testdata/upstream/cedict.txt.gz")
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := s.Convert("漢字，龍！abc🙂"); !ok || got != "汉字，龙！abc🙂" {
		t.Fatalf("Convert = %q, %v", got, ok)
	}
	if got, ok := s.Convert("漢字髮"); ok || got != "" {
		t.Fatalf("ambiguous conversion = %q, %v", got, ok)
	}

	path := writeInput(t, "pairs.txt", `參 参 [can1] /first/
參 叁 [san1] /second/
參 参 [shen1] /first again/
乾 乾 [qian2] /identity/
乾坤 乾坤 [qian2 kun1] /identity inside a word/
乾 干 [gan1] /different/
乾淨 干净 [gan1 jing4] /different inside a word/
蘋 𬞟 [pin2] /non-BMP target/
漢字 汉 [han4] /multi-rune traditional/
龍 龙王 [long2] /multi-rune simplified/
甲 甲 [jia3] /identity only/
於於於於於於於於於於於於於於於於於於於 于于于于于于于于于于于于于于于于于于于 [yu2] /19 of 20 aligned occurrences/
於 於 [Yu1] /surname/
著著著著著著著著著著著著著著著著著著 着着着着着着着着着着着着着着着着着着 [zhe5] /18 of 20 aligned occurrences/
著名 著名 [zhu4 ming2] /famous/
著作 著作 [zhu4 zuo4] /work/
淨 淨 [jing4] /identity dominates despite one change/
淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨 淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨淨 [jing4] /forty identities/`)
	s, err = LoadCEDICTSimplifier(path)
	if err != nil {
		t.Fatal(err)
	}
	wantMapping := map[rune]rune{'蘋': '𬞟', '於': '于'}
	wantAmbiguous := map[rune]bool{'參': true, '乾': true, '著': true}
	if !reflect.DeepEqual(s.mapping, wantMapping) || !reflect.DeepEqual(s.ambiguous, wantAmbiguous) {
		t.Fatalf("simplifier = %+v; want mapping %v and ambiguous %v", s, wantMapping, wantAmbiguous)
	}
	if got, ok := s.Convert("蘋於漢龍甲淨"); !ok || got != "𬞟于漢龍甲淨" {
		t.Fatalf("Convert = %q, %v", got, ok)
	}
	for _, text := range []string{"乾坤", "著名", "參"} {
		if got, ok := s.Convert(text); ok || got != "" {
			t.Fatalf("Convert(%q) = %q, %v; want an ambiguous rejection", text, got, ok)
		}
	}
}

func TestCEDICTScriptDetection(t *testing.T) {
	path := writeInput(t, "script.txt", `么 幺 [yao1] /one/
什麼 什么 [shen2 me5] /what/
覆 覆 [fu4] /cover/
覆 复 [fu4] /repeat/
後 后 [hou4] /after/
頭髮 头发 [tou2 fa5] /hair/
乾 乾 [qian2] /heaven/
乾 干 [gan1] /dry/
著 著 [zhu4] /write/
著 着 [zhe5] /particle/`)
	s, err := LoadCEDICTSimplifier(path)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Convert("那么"); got != "那幺" || !s.ambiguous['覆'] {
		t.Fatalf("fixture does not reproduce both conversion hazards: %+v", s)
	}
	for in, want := range map[string]string{
		"那么": "那么", "覆水难收": "覆水难收", "什麼": "什么", "後": "后", "頭髮": "头发",
		"乾後": "", "著頭": "",
	} {
		if got, ok := s.Simplify(in); got != want || ok != (want != "") {
			t.Errorf("Simplify(%q) = %q, %v, want %q", in, got, ok, want)
		}
	}
}

func TestCEDICTDistinctHanPairs(t *testing.T) {
	// Repeating one pronunciation must not give it 95% of the vote.
	input := strings.Repeat("參 参 [can1] /first/\n", 19) + `參 叁 [san1] /second/
A B [a] /not Han/
龍 X [x] /non-Han target/
X 龙 [x] /non-Han source/
於於於於於於於於於於於於於於於於於於於 于于于于于于于于于于于于于于于于于于于 [yu2] /nineteen/
於 於 [Yu1] /identity/`
	s, err := LoadCEDICTSimplifier(writeInput(t, "pairs.txt", input))
	if err != nil {
		t.Fatal(err)
	}
	if !s.ambiguous['參'] || len(s.mapping) != 1 || s.mapping['於'] != '于' || !s.markers['於'] {
		t.Fatalf("distinct Han pairs and inclusive 95%%/5%% boundaries: %+v", s)
	}
}
