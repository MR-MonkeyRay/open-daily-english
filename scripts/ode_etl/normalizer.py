# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Lexical normalization, POS splitting, lemmatization, and sentence scoring."""

from __future__ import annotations

from collections.abc import Container
from collections.abc import Iterable
from collections.abc import Mapping
import hashlib
import re
import unicodedata

POS_BIT_MAP: dict[str, int] = {
    'n': 1,
    'v': 2,
    'adj': 4,
    'adv': 8,
    'prep': 16,
    'pron': 32,
    'conj': 64,
    'interj': 128,
    'phrase': 256,
}

POS_ALIAS_MAP: dict[str, str] = {
    'n': 'n',
    'noun': 'n',
    'v': 'v',
    'vt': 'v',
    'vi': 'v',
    'verb': 'v',
    'a': 'adj',
    'adj': 'adj',
    'adjective': 'adj',
    's': 'adj',
    'r': 'adv',
    'adv': 'adv',
    'adverb': 'adv',
    'prep': 'prep',
    'preposition': 'prep',
    'pron': 'pron',
    'pronoun': 'pron',
    'conj': 'conj',
    'conjunction': 'conj',
    'int': 'interj',
    'interj': 'interj',
    'interjection': 'interj',
    'phrase': 'phrase',
    'idiom': 'phrase',
    'proverb': 'phrase',
    # Labels found in the pinned ECDICT release and Kaikki data.
    'ad': 'adv',
    'aux': 'v',
    'vbl': 'v',
    'pp': 'v',
    'imp': 'v',
    'p': 'v',
    'pret': 'v',
    'superl': 'adj',
    'exclam': 'interj',
    'intj': 'interj',
    'phr': 'phrase',
    'st': 'phrase',
    'pr': 'phrase',
    # ECDICT labels without a canonical tag keep the noun default.
    'abbr': 'n',
    'pl': 'n',
    'num': 'n',
    'art': 'n',
    'pref': 'n',
    'suf': 'n',
    'suff': 'n',
    'comb': 'n',
    'un': 'n',
    'na': 'n',
}

_HTML_TAG_RE = re.compile(r'<[^>]+>')
_STRIP_WORD_RE = re.compile(r'[^a-zA-Z0-9]+')
_POS_LINE_RE = re.compile(r'^([a-zA-Z]{1,10}(?:\.?\s*[&/]\s*[a-zA-Z]{1,10})*)\.\s*(.+)$')
_WORD_TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z'-]*[A-Za-z]|[A-Za-z]")


def strip_word(word: str) -> str:
    """Computes the ECDICT-compatible alphanumeric lowercase stripword (`sw`).

    Args:
        word: Raw English headword string.

    Returns:
        Lowercase alphanumeric string truncated to 128 characters.
    """
    return _STRIP_WORD_RE.sub('', word).lower()[:128]


def normalize_text(text: str | None) -> str:
    """Applies NFKC, strips HTML tags, and keeps nonempty lines with collapsed spaces."""
    if not text:
        return ''
    cleaned = unicodedata.normalize('NFKC', text)
    cleaned = cleaned.replace('\\n', '\n').replace('\\r', '')
    cleaned = _HTML_TAG_RE.sub('', cleaned)
    lines = (' '.join(line.split()) for line in cleaned.splitlines())
    return '\n'.join(line for line in lines if line)


def _first_pos_label(raw_pos: str) -> str:
    """Returns the first label of a compound POS such as 'vt. & vi.', without its dot."""
    return re.split(r'[\s&/]+', raw_pos.strip().lower())[0].rstrip('.')


def canonicalize_pos(raw_pos: str) -> str:
    """Maps heterogeneous dictionary POS labels to canonical short codes.

    Args:
        raw_pos: Raw part-of-speech token such as 'vt. & vi.' or 'adjective'.

    Returns:
        Canonical short POS code (e.g. 'n', 'v', 'adj', 'phrase').
    """
    token = raw_pos.strip().lower().rstrip('.')
    if '&' in token or '/' in token:
        return POS_ALIAS_MAP.get(_first_pos_label(token), 'n')
    return POS_ALIAS_MAP.get(token, 'phrase' if ' ' in token else 'n')


def compute_pos_mask(pos_iterable: Iterable[str]) -> int:
    """Packs canonical POS tags into a compact 16-bit integer bitmask.

    Args:
        pos_iterable: Iterable of POS strings.

    Returns:
        Bitwise OR of matched POS flags from POS_BIT_MAP.
    """
    mask = 0
    for pos in pos_iterable:
        canon = canonicalize_pos(pos)
        mask |= POS_BIT_MAP.get(canon, 0)
    return mask


def parse_ecdict_exchange(exchange_raw: str | None) -> dict[str, str]:
    """Parses an ECDICT exchange string such as 'p:went/d:gone' into inflections."""
    if not exchange_raw:
        return {}
    result: dict[str, str] = {}
    for part in exchange_raw.split('/'):
        if ':' not in part:
            continue
        key, val = part.split(':', 1)
        key, val = key.strip(), val.strip()
        if key and val:
            result[key] = val
    return result


def split_bilingual_senses(
    definition_raw: str | None,
    translation_raw: str | None,
    source: str = 'ecdict',
) -> list[tuple[str, str | None, str | None, str]]:
    """Splits multiline definitions into POS-aligned bilingual sense tuples.

    Args:
        definition_raw: Raw multiline English glosses.
        translation_raw: Raw multiline Chinese glosses.
        source: Provenance identifier for the sense rows.

    Returns:
        List of `(pos, zh_def, en_def, source)` tuples in first-seen POS order.
    """
    en_norm = normalize_text(definition_raw)
    zh_norm = normalize_text(translation_raw)

    zh_by_pos: dict[str, list[str]] = {}
    en_by_pos: dict[str, list[str]] = {}
    pos_order: list[str] = []

    def _register(target: dict[str, list[str]], raw_block: str) -> None:
        for line in raw_block.splitlines():
            if line.startswith('[') and ']' in line:
                continue
            match = _POS_LINE_RE.match(line)
            if match and _first_pos_label(match.group(1)) in POS_ALIAS_MAP:
                pos = canonicalize_pos(match.group(1))
                gloss = match.group(2).strip()
            elif match:
                # An unknown leading word such as "etc." or "e.g." stays in the gloss.
                pos = 'n'
                gloss = line.strip()
            else:
                pos = 'phrase' if ' ' in line and len(line) < 25 else 'n'
                gloss = line.strip()
            if not gloss:
                continue
            if pos not in pos_order:
                pos_order.append(pos)
            bucket = target.setdefault(pos, [])
            if gloss not in bucket:
                bucket.append(gloss)

    _register(zh_by_pos, zh_norm)
    _register(en_by_pos, en_norm)

    if not pos_order and (zh_norm or en_norm):
        return [('n', zh_norm or None, en_norm or None, source)]

    senses: list[tuple[str, str | None, str | None, str]] = []
    for pos in pos_order:
        zh_joined = '；'.join(zh_by_pos.get(pos, [])) or None
        en_joined = '; '.join(en_by_pos.get(pos, [])) or None
        senses.append((pos, zh_joined, en_joined, source))
    return senses


def normalize_tags(
    tag_raw: str | None,
    ngsl_tier: str | None = None,
) -> str | None:
    """Normalizes space- or comma-delimited tags into a sorted CSV string.

    Args:
        tag_raw: Raw tag field (e.g. 'gk cet4 ielts').
        ngsl_tier: Optional NGSL tier name to merge into tags.

    Returns:
        Comma-joined lowercase tags truncated to 128 chars, or None if empty.
    """
    tags: set[str] = set()
    if tag_raw:
        for tok in re.split(r'[\s,|]+', tag_raw.strip().lower()):
            if tok:
                tags.add(tok)
    if ngsl_tier:
        tags.add(ngsl_tier.lower())
    if not tags:
        return None
    return ','.join(sorted(tags))[:128]


def infer_cefr_level(
    explicit_cefr: str | None,
    bnc_rank: int,
    frq_rank: int,
    collins: int,
    tags_csv: str | None,
) -> str | None:
    """Assigns CEFR A1-C2 from CEFR-J/Octanove mapping or calibrated rank tiers.

    Args:
        explicit_cefr: Direct level from CEFR-J / Octanove CSV if available.
        bnc_rank: BNC corpus rank (0 if unranked).
        frq_rank: Contemporary frequency rank (0 if unranked).
        collins: Collins star rating (0..5).
        tags_csv: Normalized comma-separated exam tags.

    Returns:
        CEFR level ('A1'..'C2') or None if unclassifiable.
    """
    if explicit_cefr:
        level = explicit_cefr.upper()
        if level in {'A1', 'A2', 'B1', 'B2', 'C1', 'C2'}:
            return level

    best_rank = min((rank for rank in (bnc_rank, frq_rank) if rank > 0), default=0)
    tag_set = set(tags_csv.split(',')) if tags_csv else set()

    if 'zk' in tag_set or (0 < best_rank <= 1000) or collins == 5:
        return 'A1' if 0 < best_rank <= 500 else 'A2'
    if 'gk' in tag_set or 'cet4' in tag_set or (1000 < best_rank <= 3500) or collins == 4:
        return 'B1'
    if (
        'cet6' in tag_set
        or 'ky' in tag_set
        or 'kaoyan' in tag_set
        or (3500 < best_rank <= 8000)
        or collins == 3
    ):
        return 'B2'
    if 'ielts' in tag_set or 'toefl' in tag_set or (8000 < best_rank <= 16000) or collins == 2:
        return 'C1'
    if 'gre' in tag_set or (16000 < best_rank <= 35000) or collins == 1:
        return 'C2'
    return None


def tokenize_and_lemmatize(
    sentence: str,
    lemma_lookup: Mapping[str, str],
    known_headwords: Container[str] = frozenset(),
) -> set[str]:
    """Extracts English tokens and maps inflected forms to canonical headwords.

    Args:
        sentence: English example sentence text.
        lemma_lookup: Mapping of inflected surface form -> base lemma.
        known_headwords: Lowercase spellings that should not be guessed at.

    Returns:
        Set of matched lowercase surface forms and resolved base lemmas.
    """
    matched: set[str] = set()
    for match in _WORD_TOKEN_RE.finditer(sentence):
        low_tok = match.group(0).lower()
        if len(low_tok) < 2:
            continue
        matched.add(low_tok)
        if low_tok in lemma_lookup:
            matched.add(lemma_lookup[low_tok])
            continue
        if low_tok in known_headwords:
            continue
        if low_tok.endswith('ies') and len(low_tok) > 4:
            matched.add(f'{low_tok[:-3]}y')
        elif low_tok.endswith('es') and len(low_tok) > 4:
            matched.add(low_tok[:-2])
            matched.add(low_tok[:-1])
        elif low_tok.endswith('s') and not low_tok.endswith('ss') and len(low_tok) > 3:
            matched.add(low_tok[:-1])
        elif low_tok.endswith('ing') and len(low_tok) > 5:
            matched.add(low_tok[:-3])
            matched.add(f'{low_tok[:-3]}e')
        elif low_tok.endswith('ed') and len(low_tok) > 4:
            matched.add(low_tok[:-2])
            matched.add(low_tok[:-1])
    return matched


def score_example_sentence(en_text: str, zh_text: str) -> tuple[int, int]:
    """Computes word count and pedagogical suitability score for a sentence pair.

    Args:
        en_text: Normalized English sentence.
        zh_text: Normalized Chinese sentence.

    Returns:
        Tuple `(word_count, score)` where `score == 0` rejects noisy pairs.
    """
    words = _WORD_TOKEN_RE.findall(en_text)
    word_count = len(words)
    if word_count < 4 or word_count > 32 or not zh_text.strip():
        return word_count, 0
    if 7 <= word_count <= 18:
        score = 90
    elif 5 <= word_count <= 24:
        score = 75
    else:
        score = 55
    if en_text[0].isupper() and en_text[-1] in '.!?':
        score += 8
    return word_count, score


def sha1_hex(text: str) -> str:
    """Returns the SHA-1 hex digest after trimming and lowercasing the text."""
    return hashlib.sha1(text.strip().lower().encode('utf-8')).hexdigest()
