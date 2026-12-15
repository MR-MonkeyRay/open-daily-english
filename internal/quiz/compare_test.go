package quiz

import (
	"slices"
	"strings"
	"testing"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/normalize"
)

func TestGlossConflict(t *testing.T) {
	for _, tc := range []struct {
		a, b string
		want bool
	}{
		{"在...之上", "在...周围", false},
		{"对……进行基准测试", "对……表示感谢", false},
		{"在…之上", "在之上", true},
		{"vt. & vi. 跑", "vt. & vi. 吃", false},
		{"vt. & vi. 跑", "跑", true},
		{"（英）尺（美）英尺", "尺", true},
		{"海\u200b马", "海马", true},
		{"狮．猫", "猫", false},
		{"野生植物", "野生动植物", true},
		{"野生植物", "野生动物", false},
		{"野生植物园", "家养动物园", false},
		{strings.Repeat("甲", 63) + "乙", strings.Repeat("甲", 64), true},
		{strings.Repeat("甲", 64) + "乙", strings.Repeat("甲", 65), false},
		{strings.Repeat("甲", 64), strings.Repeat("甲", 65), true}, // Containment remains unbounded.
	} {
		a, b := glossItems(tc.a, "n"), glossItems(tc.b, "n")
		if glossConflict(a, b) != tc.want || glossConflict(b, a) != tc.want {
			t.Errorf("conflict between %q and %q: want %v in both directions", tc.a, tc.b, tc.want)
		}
	}
}

func TestGlossParticlesBySensePOS(t *testing.T) {
	for _, tc := range []struct {
		a, posA, b, posB string
		want             bool
	}{
		{"a. 大的", "adj", "a. 红色的", "adj", false},
		{"大", "adj", "大的", "adj", true},
		{"快的", "adj", "愉快的", "adj", false},
		{"高兴地", "adv", "高兴的", "adj", true},
		{"快的", "adj", "快地", "adv", true},
		{"快的", "adv", "快", "adj", true},
		{"的", "adj", "的", "n", true},
		{"地", "adv", "地", "n", true},
		{"草地", "n", "草", "n", false},
		{"草地", "n", "大片草地", "n", true},
		{"目的", "n", "目", "n", false},
		{"落地", "v", "落", "v", false},
		{"快地", "adj", "快", "adj", false},
	} {
		a, b := glossItems(tc.a, tc.posA), glossItems(tc.b, tc.posB)
		if glossConflict(a, b) != tc.want || glossConflict(b, a) != tc.want {
			t.Errorf("conflict between %s %q and %s %q: want %v", tc.posA, tc.a, tc.posB, tc.b, tc.want)
		}
	}
}

func TestGlossItems(t *testing.T) {
	cases := []struct {
		zh   string
		want []string
	}{
		{"（英）尺（美）英尺", []string{"尺", "英尺"}},
		{"甲〔乙〈丙；丁〉〕戊{己}庚｛辛｝壬", []string{"甲", "戊", "庚", "壬"}},
		{"甲（乙【丙】；丁）戊（己；庚", []string{"甲", "戊己", "庚"}},
		{"sb. 的事；sth. 的作用；e.g. 例子；U.S. 美元", []string{"sb的事", "sth的作用", "eg例子", "us美元"}},
		{"在...之上；对……表示感谢；狮．猫", []string{"在之上", "对表示感谢", "狮猫"}},
		{"草地。土地！基地？目的、地", []string{"草地", "土地", "基地", "目的", "地"}},
		{"ＶＴ． ＆ ＶＩ． 跑；vt&vi. 吃；det: 那；n. 甲 n. 乙", []string{"跑", "吃", "那", "甲n乙"}},
	}
	for _, tc := range cases {
		items := glossItems(tc.zh, "n")
		got := make([]string, len(items))
		for i, item := range items {
			got[i] = item.key
		}
		if !slices.Equal(got, tc.want) {
			t.Errorf("glossItems(%q) = %q, want %q", tc.zh, got, tc.want)
		}
	}
	for alias := range normalize.POSAliasMap {
		if got := stripPOSPrefix(alias + ". 甲"); got != "甲" {
			t.Errorf("POS prefix %q left %q, want 甲", alias, got)
		}
	}
}

func TestHeadwordKey(t *testing.T) {
	for _, pair := range [][2]string{
		{"café", "cafe"}, {"naïve", "naive"}, {"cafe\u0301", "CAFE"},
		{"don't", "donʼt"}, {"don’t", "dont"}, {"co\u200d-op", "coop"},
	} {
		if headwordKey(pair[0]) != headwordKey(pair[1]) {
			t.Errorf("expected equivalent headwords %q and %q", pair[0], pair[1])
		}
	}
}

func TestPromptItemsDeduplicateNormalizedGlosses(t *testing.T) {
	got := uniqueItems([][]glossItem{glossItems("a. 大的；大；高兴", "adj"), glossItems("高兴地；小", "adv")})
	want := glossItems("大；高兴；小", "adj")
	if !slices.Equal(got, want) {
		t.Errorf("prompt items = %v, want %v", got, want)
	}
}

func TestEditDistanceLimit(t *testing.T) {
	a := strings.Repeat("甲", maxFuzzyRunes)
	b := strings.Repeat("乙", 12) + strings.Repeat("甲", maxFuzzyRunes-12)
	if got := editDistance(a, b, 12); got != 12 {
		t.Errorf("distance at limit = %d, want 12", got)
	}
	if got := editDistance(a, b, 11); got <= 11 {
		t.Errorf("distance above limit = %d, want > 11", got)
	}
	if got := editDistance("甲乙丙丁戊己庚辛壬癸", "丙丁戊己庚辛壬癸子丑", 4); got != 4 {
		t.Errorf("distance after two deletions and two insertions = %d, want 4", got)
	}
	if allocs := testing.AllocsPerRun(100, func() {
		editDistance(a, b, 12)
	}); allocs != 0 {
		t.Errorf("editDistance allocated %v times, want 0", allocs)
	}
}
