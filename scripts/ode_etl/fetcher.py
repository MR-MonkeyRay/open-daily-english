# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Multi-source corpus fetcher and streaming parsers."""

from __future__ import annotations

from collections.abc import Iterator
from collections.abc import Mapping
import csv
import dataclasses
import gzip
import hashlib
import io
import json
import logging
import os
import pathlib
import tempfile
from typing import Any
import zipfile

from ode_etl import normalizer

# Identifies this ETL honestly to upstream hosts; never impersonate other crawlers.
DEFAULT_USER_AGENT = 'OpenDailyEnglish-ETL (+https://github.com/MR-MonkeyRay/open-daily-english)'


@dataclasses.dataclass(frozen=True)
class UpstreamSource:
    """Identifies one upstream file and, for immutable URLs, its SHA-256."""

    filename: str
    url: str
    sha256: str | None = None


@dataclasses.dataclass(frozen=True)
class FetchResult:
    """Local upstream file together with its verified content digest."""

    path: pathlib.Path
    sha256: str


_ECDICT_BASE = (
    'https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a'
)
_CEFR_BASE = (
    'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/'
    'd4e45b75b38f27b30dfc5c44d8c571aec7e7092f'
)
UPSTREAM_MANIFEST = {
    'ecdict': UpstreamSource(
        'ecdict.csv',
        f'{_ECDICT_BASE}/ecdict.csv',
        'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc',
    ),
    'ecdict_lemma': UpstreamSource(
        'lemma.en.txt',
        f'{_ECDICT_BASE}/lemma.en.txt',
        'e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc',
    ),
    'cefrj': UpstreamSource(
        'cefrj.csv',
        f'{_CEFR_BASE}/cefrj-vocabulary-profile-1.5.csv',
        'b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498',
    ),
    'octanove_c1c2': UpstreamSource(
        'octanove_c1c2.csv',
        f'{_CEFR_BASE}/octanove-vocabulary-profile-c1c2-1.0.csv',
        '18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380',
    ),
    'manythings_cmn': UpstreamSource(
        'cmn-eng.zip',
        'https://www.manythings.org/anki/cmn-eng.zip',
    ),
}


def _fingerprint(path: pathlib.Path) -> tuple[str, int]:
    with path.open('rb') as fh:
        return hashlib.file_digest(fh, 'sha256').hexdigest(), os.fstat(fh.fileno()).st_size


def _log_source(source: UpstreamSource, digest: str, size: int, action: str) -> None:
    logging.info('%s %s: sha256=%s size=%d bytes', action, source.url, digest, size)


def fetch_upstream(
    source: UpstreamSource,
    data_dir: pathlib.Path,
    *,
    timeout: float = 120.0,
    user_agent: str = DEFAULT_USER_AGENT,
    rolling_sha256: str | None = None,
) -> pathlib.Path:
    """Fetches a corpus file after checking the cache and verifying its digest.

    Args:
        source: Manifest entry for the corpus file.
        data_dir: Directory for downloaded corpus files and cache metadata.
        timeout: Request timeout in seconds.
        user_agent: HTTP User-Agent sent to the upstream host.
        rolling_sha256: Optional operator pin for a rolling source.

    Returns:
        Local path containing the downloaded or cached file.

    Raises:
        ValueError: The observed SHA-256 does not match the expected digest.
        httpx.HTTPError: The upstream HTTP request fails.
    """
    return fetch_upstream_result(
        source,
        data_dir,
        timeout=timeout,
        user_agent=user_agent,
        rolling_sha256=rolling_sha256,
    ).path


def fetch_upstream_result(
    source: UpstreamSource,
    data_dir: pathlib.Path,
    *,
    timeout: float = 120.0,
    user_agent: str = DEFAULT_USER_AGENT,
    rolling_sha256: str | None = None,
) -> FetchResult:
    """Fetches an upstream file and returns its path and SHA-256 digest."""
    dest = data_dir / source.filename
    expected = source.sha256 or rolling_sha256
    rolling = source.sha256 is None
    cached = _fingerprint(dest) if expected and dest.exists() else None
    if not rolling and cached is not None and cached[0] == expected:
        _log_source(source, *cached, 'Cached')
        return FetchResult(dest, cached[0])

    import httpx

    data_dir.mkdir(parents=True, exist_ok=True)
    meta_path = dest.with_suffix(f'{dest.suffix}.etag.json')
    headers = {'User-Agent': user_agent}
    if (
        rolling
        and dest.exists()
        and (not expected or (cached is not None and cached[0] == expected))
        and meta_path.exists()
    ):
        try:
            saved = json.loads(meta_path.read_text(encoding='utf-8'))
            if isinstance(saved, dict) and saved.get('url') == source.url:
                if saved.get('etag'):
                    headers['If-None-Match'] = saved['etag']
                if saved.get('last_modified'):
                    headers['If-Modified-Since'] = saved['last_modified']
        except (OSError, ValueError):
            pass

    with (
        httpx.Client(
            follow_redirects=True,
            timeout=timeout,
            headers=headers,
        ) as client,
        client.stream('GET', source.url) as resp,
    ):
        if resp.status_code == 304 and (
            'If-None-Match' in headers or 'If-Modified-Since' in headers
        ):
            observed, size = cached or _fingerprint(dest)
            _log_source(source, observed, size, 'Cached')
            return FetchResult(dest, observed)
        resp.raise_for_status()
        tmp_path = None
        digest = hashlib.sha256()
        size = 0
        try:
            with tempfile.NamedTemporaryFile(
                mode='wb',
                dir=data_dir,
                prefix=f'{dest.name}.',
                suffix='.part',
                delete=False,
            ) as out_fh:
                tmp_path = pathlib.Path(out_fh.name)
                for chunk in resp.iter_bytes(chunk_size=131072):
                    out_fh.write(chunk)
                    digest.update(chunk)
                    size += len(chunk)
            observed = digest.hexdigest()
            _log_source(source, observed, size, 'Downloaded')
            if expected is not None and observed != expected:
                raise ValueError(
                    f'SHA-256 mismatch for {source.url}: expected {expected}, got {observed}'
                )
            tmp_path.replace(dest)
        finally:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)

        if rolling:
            meta_info = {
                'url': source.url,
                'etag': resp.headers.get('ETag'),
                'last_modified': resp.headers.get('Last-Modified'),
            }
            meta_path.write_text(json.dumps(meta_info, indent=2), encoding='utf-8')
    return FetchResult(dest, observed)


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
            if stripped.startswith(';') or '->' not in stripped:
                continue
            left, right = stripped.split('->', 1)
            stem = left.split('/', 1)[0].strip().lower()
            if not stem:
                continue
            for form in right.split(','):
                clean_form = form.strip().lower()
                if clean_form:
                    lookup[clean_form] = stem
    return lookup


def load_cefr_map(
    cefrj_path: pathlib.Path,
    octanove_path: pathlib.Path | None = None,
) -> dict[str, tuple[str, str]]:
    """Loads CEFR-J and Octanove levels without losing their provenance.

    Args:
        cefrj_path: Path to the CEFR-J vocabulary profile.
        octanove_path: Optional path to the Octanove vocabulary profile.

    Returns:
        Lowercase headwords mapped to (lowest CEFR level, source). CEFR-J wins ties.
    """
    level_rank = {'A1': 1, 'A2': 2, 'B1': 3, 'B2': 4, 'C1': 5, 'C2': 6}
    mapping: dict[str, tuple[str, str]] = {}
    for path, source in ((cefrj_path, 'cefrj'), (octanove_path, 'octanove')):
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
                        key not in mapping or level_rank[cefr] < level_rank[mapping[key][0]]
                    ):
                        mapping[key] = (cefr, source)
    return mapping


def iter_ecdict_csv(
    csv_path: pathlib.Path,
    cefr_map: Mapping[str, tuple[str, str]],
    ngsl_map: Mapping[str, str] | None = None,
    max_rows: int | None = None,
) -> Iterator[dict[str, Any]]:
    """Streams normalized word records from an ECDICT CSV file.

    Args:
        csv_path: Path to the ECDICT CSV.
        cefr_map: Preloaded headword -> (CEFR level, source) lookup map.
        ngsl_map: Optional headword -> NGSL tier lookup map.
        max_rows: Optional maximum raw rows to inspect.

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
            ipa = f'/{phonetic.strip("/")}/' if phonetic else None
            raw_collins = row.get('collins') or ''
            collins = int(raw_collins) if raw_collins.isdigit() else 0
            oxford = 1 if (row.get('oxford') or '').strip() == '1' else 0
            raw_bnc = row.get('bnc') or ''
            bnc = int(raw_bnc) if raw_bnc.isdigit() else 0
            raw_frq = row.get('frq') or ''
            frq = int(raw_frq) if raw_frq.isdigit() else 0
            word_key = word.lower()
            ngsl_tier = resolved_ngsl.get(word_key)
            tags_csv = normalizer.normalize_tags(row.get('tag'), ngsl_tier)
            explicit = cefr_map.get(word_key)
            if explicit:
                cefr, cefr_source = explicit
            else:
                cefr = normalizer.infer_cefr_level(None, bnc, frq, collins, tags_csv)
                cefr_source = 'inferred' if cefr else None
            exchange = normalizer.parse_ecdict_exchange(row.get('exchange'))
            pos_mask = normalizer.compute_pos_mask(s[0] for s in senses)

            yield {
                'word': word,
                'sw': sw,
                'word_len': len(word),
                'ipa_uk': ipa,
                'ipa_us': None,
                'cefr': cefr,
                'cefr_source': cefr_source,
                'ngsl_tier': ngsl_tier,
                'collins': collins,
                'oxford_3000': oxford,
                'pos_mask': pos_mask,
                'tag_csv': tags_csv,
                'exchange': exchange,
                'senses': senses,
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
        Normalized lexical records with available pronunciations and glosses.
    """
    import orjson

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
            if not sw or len(word) > 96:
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
                'word_len': len(word),
                'ipa_uk': ipa_uk,
                'ipa_us': ipa_us,
                'cefr': None,
                'cefr_source': None,
                'ngsl_tier': None,
                'collins': 0,
                'oxford_3000': 0,
                'pos_mask': normalizer.compute_pos_mask([pos]),
                'tag_csv': None,
                'exchange': {},
                'senses': [
                    (
                        pos,
                        '；'.join(zh_glosses[:5]) if zh_glosses else None,
                        '; '.join(en_glosses) if en_glosses else None,
                        'kaikki',
                    )
                ],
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
            raw_attr = normalizer.normalize_text(parts[2]) if len(parts) >= 3 else ''
            _, score = normalizer.score_example_sentence(en_text, zh_text)
            if score == 0:
                continue
            digest = normalizer.sha1_hex(en_text)
            if digest in seen:
                continue
            seen.add(digest)
            attribution = raw_attr or 'Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR'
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
            txt_name = next(
                (
                    name
                    for name in zf.namelist()
                    if name.endswith('.txt') and 'about' not in name.lower()
                ),
                None,
            )
            if txt_name is None:
                return
            with zf.open(txt_name, 'r') as raw_fh:
                wrapper = io.TextIOWrapper(
                    raw_fh,
                    encoding='utf-8',
                    errors='replace',
                )
                yield from _parse_stream(wrapper)
    else:
        with path.open('r', encoding='utf-8', errors='replace') as fh:
            yield from _parse_stream(fh)
