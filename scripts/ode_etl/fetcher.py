# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Multi-source corpus fetcher and streaming parsers."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
import csv
import gzip
import io
import json
import pathlib
from typing import Any
import zipfile

import httpx
import orjson

from ode_etl import normalizer

# Identifies this ETL honestly to upstream hosts; never impersonate other crawlers.
DEFAULT_USER_AGENT = (
    'OpenDailyEnglish-ETL '
    '(+https://github.com/MR-MonkeyRay/open-daily-english)'
)

UPSTREAM_URLS: dict[str, str] = {
    'ecdict_mini': 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.mini.csv',
    'ecdict_lemma': 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/lemma.en.txt',
    'cefrj': 'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/cefrj-vocabulary-profile-1.5.csv',
    'octanove_c1c2': 'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/octanove-vocabulary-profile-c1c2-1.0.csv',
    # Official NGSL 1.2 is strictly hosted on newgeneralservicelist.com.
    'manythings_cmn': 'https://www.manythings.org/anki/cmn-eng.zip',
}


def fetch_with_etag(
    url: str,
    dest: pathlib.Path,
    timeout: float = 120.0,
    user_agent: str = DEFAULT_USER_AGENT,
) -> pathlib.Path:
    """Downloads an upstream corpus file with HTTP ETag/Last-Modified caching.

    Args:
        url: Remote HTTP/HTTPS URL to fetch.
        dest: Local target path for the downloaded archive.
        timeout: Request timeout in seconds.

    Returns:
        Resolved local path containing the downloaded or cached file.

    Raises:
        httpx.HTTPError: If the upstream HTTP download fails.
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    meta_path = dest.with_suffix(f'{dest.suffix}.etag.json')
    headers = {'User-Agent': user_agent}

    if dest.exists() and meta_path.exists():
        try:
            saved = json.loads(meta_path.read_text(encoding='utf-8'))
            if saved.get('etag'):
                headers['If-None-Match'] = saved['etag']
            if saved.get('last_modified'):
                headers['If-Modified-Since'] = saved['last_modified']
        except (OSError, ValueError):
            pass

    with httpx.Client(
        follow_redirects=True,
        timeout=timeout,
        headers=headers,
    ) as client:
        with client.stream('GET', url) as resp:
            if resp.status_code == 304 and dest.exists():
                return dest
            resp.raise_for_status()
            tmp_path = dest.with_suffix(f'{dest.suffix}.part')
            with tmp_path.open('wb') as out_fh:
                for chunk in resp.iter_bytes(chunk_size=131072):
                    out_fh.write(chunk)
            tmp_path.replace(dest)
            meta_info = {
                'url': url,
                'etag': resp.headers.get('ETag'),
                'last_modified': resp.headers.get('Last-Modified'),
            }
            meta_path.write_text(
                json.dumps(meta_info, indent=2),
                encoding='utf-8',
            )
    return dest


def load_lemma_lookup(lemma_file: pathlib.Path | None) -> dict[str, str]:
    """Parses ECDICT `lemma.en.txt` into a `surface_variant -> stem` lookup map.

    Args:
        lemma_file: Path to `lemma.en.txt` or None.

    Returns:
        Dictionary mapping lowercase inflected forms to lowercase base stems.
    """
    lookup: dict[str, str] = {}
    if not lemma_file or not lemma_file.exists():
        return lookup
    with lemma_file.open('r', encoding='utf-8', errors='replace') as fh:
        for line in fh:
            stripped = line.strip()
            if not stripped or stripped.startswith(';') or '->' not in stripped:
                continue
            left, right = stripped.split('->', 1)
            stem = left.split('/')[0].strip().lower()
            if not stem:
                continue
            for form in right.split(','):
                clean_form = form.strip().lower()
                if clean_form:
                    lookup[clean_form] = stem
    return lookup


def load_cefr_map(*csv_files: pathlib.Path) -> dict[str, str]:
    """Loads CEFR-J (A1-B2) and Octanove (C1-C2) headword -> CEFR level mapping.

    Args:
        *csv_files: Paths to CEFR CSV wordlists.

    Returns:
        Dictionary mapping lowercase headwords to their lowest CEFR level.
    """
    level_rank = {'A1': 1, 'A2': 2, 'B1': 3, 'B2': 4, 'C1': 5, 'C2': 6}
    mapping: dict[str, str] = {}
    for path in csv_files:
        if not path or not path.exists():
            continue
        with path.open('r', encoding='utf-8', errors='replace') as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                hw = (row.get('headword') or row.get('word') or '').strip()
                cefr = (row.get('CEFR') or row.get('cefr') or '').strip().upper()
                if not hw or cefr not in level_rank:
                    continue
                for variant in hw.split('/'):
                    key = variant.strip().lower()
                    if key and (
                        key not in mapping
                        or level_rank[cefr] < level_rank[mapping[key]]
                    ):
                        mapping[key] = cefr
    return mapping


def iter_ecdict_csv(
    csv_path: pathlib.Path,
    cefr_map: Mapping[str, str],
    ngsl_map: Mapping[str, str] | None = None,
    max_rows: int | None = None,
) -> Iterator[dict[str, Any]]:
    """Streams normalized word records from an ECDICT CSV file.

    Args:
        csv_path: Path to `ecdict.csv` or `ecdict.mini.csv`.
        cefr_map: Preloaded headword -> CEFR level lookup map.
        ngsl_map: Optional headword -> NGSL tier lookup map.
        max_rows: Optional row cap for bounded ingestion.

    Yields:
        Normalized lexical dictionary entries ready for batch upsert.
    """
    resolved_ngsl = ngsl_map or {}
    with csv_path.open('r', encoding='utf-8', errors='replace') as fh:
        reader = csv.DictReader(fh)
        for idx, row in enumerate(reader):
            if max_rows is not None and idx >= max_rows:
                break
            word = (row.get('word') or '').strip()
            if not word or len(word) > 96:
                continue
            sw = normalizer.strip_word(word)
            if not sw:
                continue

            senses = normalizer.split_bilingual_senses(
                row.get('definition'),
                row.get('translation'),
                source='ecdict',
            )
            if not senses:
                continue

            phonetic = normalizer.normalize_text(row.get('phonetic'))
            ipa = f"/{phonetic.strip('/')}/" if phonetic else None
            raw_collins = row.get('collins') or ''
            collins = int(raw_collins) if raw_collins.isdigit() else 0
            oxford = 1 if (row.get('oxford') or '').strip() == '1' else 0
            raw_bnc = row.get('bnc') or ''
            bnc = int(raw_bnc) if raw_bnc.isdigit() else 0
            raw_frq = row.get('frq') or ''
            frq = int(raw_frq) if raw_frq.isdigit() else 0
            ngsl_tier = resolved_ngsl.get(word.lower())
            tags_csv = normalizer.normalize_tags(row.get('tag'), ngsl_tier)
            cefr = normalizer.infer_cefr_level(
                cefr_map.get(word.lower()),
                bnc,
                frq,
                collins,
                tags_csv,
            )
            exchange = normalizer.parse_ecdict_exchange(row.get('exchange'))
            pos_mask = normalizer.compute_pos_mask(s[0] for s in senses)

            yield {
                'word': word,
                'sw': sw,
                'word_len': min(len(word), 255),
                'ipa_uk': ipa,
                'ipa_us': ipa,
                'cefr': cefr,
                'ngsl_tier': ngsl_tier,
                'collins': collins,
                'oxford_3000': oxford,
                'bnc_rank': bnc,
                'frq_rank': frq,
                'pos_mask': pos_mask,
                'tag_csv': tags_csv,
                'exchange': exchange,
                'senses': senses,
                'rand_key': normalizer.deterministic_rand_key(word),
            }


def iter_kaikki_jsonl(
    jsonl_path: pathlib.Path,
    max_rows: int | None = None,
) -> Iterator[dict[str, Any]]:
    """Streams English Wiktionary entries extracted by Kaikki.org / Wiktextract.

    Args:
        jsonl_path: Path to `.jsonl` or `.jsonl.gz` dump.
        max_rows: Optional maximum yielded entry count.

    Yields:
        Normalized lexical records containing UK/US IPA and bilingual glosses.
    """
    opener = gzip.open if jsonl_path.suffix == '.gz' else open
    count = 0
    with opener(jsonl_path, 'rb') as fh:
        for raw_line in fh:
            if max_rows is not None and count >= max_rows:
                break
            if not raw_line.strip():
                continue
            obj = orjson.loads(raw_line)
            if obj.get('lang_code') != 'en':
                continue
            word = (obj.get('word') or '').strip()
            sw = normalizer.strip_word(word)
            if not word or not sw or len(word) > 96:
                continue

            pos = normalizer.canonicalize_pos(obj.get('pos') or 'n')
            ipa_uk: str | None = None
            ipa_us: str | None = None
            for snd in obj.get('sounds') or []:
                ipa = snd.get('ipa')
                if not ipa:
                    continue
                tags = {t.lower() for t in (snd.get('tags') or [])}
                if 'received-pronunciation' in tags or 'uk' in tags:
                    ipa_uk = ipa_uk or ipa
                elif 'general-american' in tags or 'us' in tags:
                    ipa_us = ipa_us or ipa
                else:
                    ipa_uk = ipa_uk or ipa
                    ipa_us = ipa_us or ipa

            zh_glosses: list[str] = []
            for tr in obj.get('translations') or []:
                if tr.get('code') in {'zh', 'cmn'} and tr.get('word'):
                    zh_word = normalizer.normalize_text(tr['word'])
                    if zh_word and zh_word not in zh_glosses:
                        zh_glosses.append(zh_word)

            en_glosses: list[str] = []
            for sense in obj.get('senses') or []:
                for gloss in sense.get('glosses') or []:
                    clean_gloss = normalizer.normalize_text(gloss)
                    if clean_gloss and clean_gloss not in en_glosses:
                        en_glosses.append(clean_gloss)
                        break
                if len(en_glosses) >= 3:
                    break

            if not en_glosses and not zh_glosses:
                continue

            count += 1
            yield {
                'word': word,
                'sw': sw,
                'word_len': min(len(word), 255),
                'ipa_uk': ipa_uk,
                'ipa_us': ipa_us,
                'cefr': None,
                'ngsl_tier': None,
                'collins': 0,
                'oxford_3000': 0,
                'bnc_rank': 0,
                'frq_rank': 0,
                'pos_mask': normalizer.compute_pos_mask([pos]),
                'tag_csv': None,
                'exchange': {},
                'senses': [
                    (
                        pos,
                        '；'.join(zh_glosses[:5]) if zh_glosses else None,
                        '; '.join(en_glosses[:3]) if en_glosses else None,
                        'kaikki',
                    )
                ],
                'rand_key': normalizer.deterministic_rand_key(word),
            }


def iter_manythings_bilingual(
    path: pathlib.Path,
    max_rows: int | None = None,
) -> Iterator[dict[str, str]]:
    """Parses ManyThings.org `cmn-eng.zip` or `.txt` TSV preserving attribution.

    Args:
        path: Path to `cmn-eng.zip` or tab-separated `.txt`.
        max_rows: Optional maximum raw lines to inspect.

    Yields:
        Normalized bilingual sentence dictionaries with CC BY 2.0 FR notice.
    """

    def _parse_stream(text_stream: io.TextIOBase) -> Iterator[dict[str, str]]:
        seen: set[str] = set()
        for idx, line in enumerate(text_stream):
            if max_rows is not None and idx >= max_rows:
                break
            parts = line.rstrip('\r\n').split('\t')
            if len(parts) < 2:
                continue
            en_text = normalizer.normalize_text(parts[0])
            zh_text = normalizer.normalize_text(parts[1])
            raw_attr = (
                normalizer.normalize_text(parts[2]) if len(parts) >= 3 else ''
            )
            _, score = normalizer.score_example_sentence(en_text, zh_text)
            if score == 0:
                continue
            digest = normalizer.sha1_hex(en_text)
            if digest in seen:
                continue
            seen.add(digest)
            attribution = (
                raw_attr
                if raw_attr
                else 'Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR'
            )
            yield {
                'source_key': f'manythings:{digest[:24]}',
                'en': en_text,
                'zh': zh_text,
                'source': 'manythings',
                'ref_id': digest[:12],
                'attribution': attribution[:255],
                'license': 'CC-BY-2.0-FR',
            }

    if path.suffix == '.zip':
        with zipfile.ZipFile(path, 'r') as zf:
            txt_names = [
                n
                for n in zf.namelist()
                if n.endswith('.txt') and 'about' not in n.lower()
            ]
            if not txt_names:
                return
            with zf.open(txt_names[0], 'r') as raw_fh:
                wrapper = io.TextIOWrapper(
                    raw_fh,
                    encoding='utf-8',
                    errors='replace',
                )
                yield from _parse_stream(wrapper)
    else:
        with path.open('r', encoding='utf-8', errors='replace') as fh:
            yield from _parse_stream(fh)
