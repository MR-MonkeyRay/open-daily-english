# Open Corpus Attribution & License Compliance

**Open Daily English (`open-daily-english`)** source code is licensed under the **GNU General Public License v3.0 (`GPL-3.0-only`)**. All lexical entries, phonetic transcriptions, frequency/CEFR tags, bilingual example sentences, and daily quotes ingested by `scripts/` (`etl-worker`) originate strictly from audited open-license linguistic corpora:

1. **skywind3000/ECDICT** — English-to-Chinese base definitions, Collins star ratings, Oxford 3000 flags, exam tags (`cet4`, `cet6`, `ielts`, `toefl`, `gre`), and lemma morphology (`exchange`).
   - Source: [skywind3000/ECDICT](https://github.com/skywind3000/ECDICT)
   - License: **MIT License**
2. **Kaikki.org / English Wiktionary (via Wiktextract)** — Validated UK/US IPA phonetic transcriptions and structured English sense glosses.
   - Source: [Kaikki.org Raw Dictionary Data](https://kaikki.org/dictionary/rawdata.html) · [tatuylonen/wiktextract](https://github.com/tatuylonen/wiktextract)
   - License: **CC BY-SA 4.0** / **GFDL**
3. **Open English WordNet (OEWN 2025+) & Chinese Open Wordnet (COW v1.1)** — Synset-aligned English and Mandarin lexical glosses.
   - Source: [Open English WordNet Downloads](https://en-word.net/downloads) · [Chinese Open Wordnet (COW)](https://bond-lab.github.io/cow/)
   - License: **CC BY 4.0** (OEWN) / **WordNet-style Open License** (COW v1.1)
4. **CEFR-J Wordlist v1.6 & New General Service List (NGSL 1.2)** — Pedagogical CEFR proficiency levels (`A1`–`C2`) and core English frequency tiers.
   - Source: [openlanguageprofiles/olp-en-cefrj](https://github.com/openlanguageprofiles/olp-en-cefrj) · [New General Service List 1.2](https://www.newgeneralservicelist.com/new-general-service-list)
   - License: **CC BY-SA 4.0**
5. **Tatoeba Project & ManyThings.org (`cmn-eng`)** — Sentence-aligned English–Chinese example pairs with per-sentence contributor attribution.
   - Source: [Tatoeba Downloads](https://tatoeba.org/en/downloads) · [ManyThings.org Anki Sentence Pairs](https://www.manythings.org/anki/)
   - License: **CC BY 2.0 FR** / **CC0 1.0 Public Domain**
6. **Wikiquote Bilingual Proverbs & Literary Quotes** — Curated English–Chinese daily quotes and proverbs.
   - Source: [English Wikiquote](https://en.wikiquote.org/)
   - License: **CC BY-SA 4.0**

## Deliberately Excluded Sources (Compliance Guardrail)

To guarantee clean open-source distribution and commercial/public API safety, `etl-worker` explicitly excludes unverified or non-commercial scraped wordlists such as [kajweb/dict](https://github.com/kajweb/dict) (`NC` restriction), [mahavivo/english-wordlists](https://github.com/mahavivo/english-wordlists), [KyleBing/english-vocabulary](https://github.com/KyleBing/english-vocabulary), [IWSLT TED2020](https://huggingface.co/datasets/IWSLT/ted_talks_iwslt) (`CC BY-NC-ND 4.0`), and archived [rspeer/wordfreq](https://github.com/rspeer/wordfreq).

Every `/api/v1` response embeds `meta.license_notice` and per-item `source` / `attribution` / `license` fields so downstream consumers preserve attribution effortlessly.
