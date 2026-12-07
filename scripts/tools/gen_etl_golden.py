#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Regenerate Python-oracle outputs for the Go ETL. Run with PYTHONPATH=scripts."""

import argparse
from collections.abc import Callable
from collections.abc import Iterable
import csv
from dataclasses import asdict
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from ode_etl import config
from ode_etl import fetcher
from ode_etl import normalizer as norm
from tools._etl_golden_json import write_json

TESTDATA = Path(__file__).resolve().parents[2] / 'internal/etl/testdata'
# Python's full whitespace class, plus nearby characters that are not whitespace.
WHITESPACE = (
    '\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0'
    '\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007'
    '\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000'
)
NON_WHITESPACE = '\x00\x1b\u180e\u200b\ufeff'
CASE_TEXT = ['İ', 'İSTANBUL', 'ΟΣ', 'ΟΣΑ', 'ΣΟΣ', 'Σ', 'AΣ\u0301', 'AΣ\u0301B', 'AΣ B']


def _cases(
    fn: Callable[..., object], inputs: Iterable[tuple[object, ...]]
) -> list[dict[str, object]]:
    # Serialize as positional input arrays. Preserve first occurrence without
    # requiring hashable arguments or allowing a set's iteration order to leak.
    seen = set()
    rows = []
    for args in inputs:
        key = json.dumps(args, sort_keys=True)
        if key not in seen:
            seen.add(key)
            rows.append({'input': args, 'output': fn(*args)})
    return rows


def normalization_cases(upstream: Path) -> dict[str, list[dict[str, object]]]:
    with (upstream / 'ecdict.csv').open(encoding='utf-8', errors='replace') as stream:
        raw_words = list(csv.DictReader(stream))
    examples = list(fetcher.iter_manythings_bilingual(upstream / 'cmn-eng.zip'))
    lemmas = fetcher.load_lemma_lookup(upstream / 'lemma.en.txt')
    cefr = fetcher.load_cefr_map(upstream / 'cefrj.csv', upstream / 'octanove_c1c2.csv')
    headwords = [row['word'].strip().lower() for row in raw_words if row.get('word')]
    pos_labels = [
        *sorted(norm.POS_ALIAS_MAP),
        '',
        ' \u3000NOUN...\x1f',
        'unknown',
        'two words',
        'two\twords',
        'vt.\x85&\u2003vi.',
        'adj. / adv.',
        'vt&vi/n.',
        'vt. vi. & n.',
        'unknown / n.',
        'unknown word / n.',
        '/vt',
    ]
    whitespace_inputs = [
        '',
        WHITESPACE,
        '\r\n',
        '\r\r\n',
        '\n\n',
        '\nx\n',
        'a\n\nb',
        'a \t b',
        *(f'{ch}a{ch * 2}b{ch}' for ch in WHITESPACE + NON_WHITESPACE),
    ]
    truncation_text = '鱼' * 127 + '🦉e\u0301' + '猫' * 126 + '𠀀尾'
    return {
        'strip_word': _cases(
            norm.strip_word,
            (
                (text,)
                for text in [
                    '',
                    'Co-operate!',
                    'AI-2026',
                    'é ﬁ \uff21 \uff13 ß',
                    'e\u0301',
                    'A' * 129 + 'Z',
                    *CASE_TEXT,
                    *(row['word'] or '' for row in raw_words),
                ]
            ),
        ),
        'normalize_text': _cases(
            norm.normalize_text,
            (
                (text,)
                for text in [
                    None,
                    '',
                    'Å ﬃ ① \uff21 Ⅳ ㍑ ½',
                    'e\u0301 \uff28\uff34\uff2d\uff2c',
                    'one<em\nx>two</em> <> three <broken',
                    r'first\nsecond\rthird',
                    '\uff1cb\uff1e\uff3a\uff1c/b\uff1e\uff3cn next \uff3cr last',
                    *whitespace_inputs,
                    *(
                        row.get(field)
                        for row in raw_words
                        for field in ('definition', 'translation', 'phonetic')
                    ),
                ]
            ),
        ),
        'canonicalize_pos': _cases(norm.canonicalize_pos, ((pos,) for pos in pos_labels)),
        'compute_pos_mask': _cases(
            norm.compute_pos_mask,
            ((positions,) for positions in [[], *([pos] for pos in pos_labels), pos_labels]),
        ),
        'parse_ecdict_exchange': _cases(
            norm.parse_ecdict_exchange,
            [
                (None,),
                ('',),
                ('/:x/key:/p:\u3000/bad//',),
                ('i: early /p:甲:乙/r: two words /i: last',),
                *((row.get('exchange'),) for row in raw_words),
            ],
        ),
        'split_bilingual_senses': _cases(
            norm.split_bilingual_senses,
            [
                *((row.get('definition'), row.get('translation')) for row in raw_words),
                (None, None),
                ('<b></b>', '\u3000'),
                ('[one]\n[two] more', '[三] 文本', 'custom'),
                ('n. real\n[ignored] extra\n[open bracket', None),
                ('x y' + 'z' * 21, 'x y' + 'z' * 22),
                ('n.\nv.\u2003\nvt & vi. travel', None),
                ('été. input\nabcdefghij. input\nabcdefghijk. input', 'adj. 好'),
                ('n. & v. gloss\nvt.&vi. gloss\nimp. & p. p. of Abase', 'adj./adv. 好'),
                ('n. one\nv. two\nn. one\nn. three', 'v. 二\nn. 一\nv. 二\na. 好'),
            ],
        ),
        'normalize_tags': _cases(
            norm.normalize_tags,
            [
                *((row.get('tag'),) for row in raw_words),
                (None, None),
                (' \t|,\x1f ',),
                ('GK|IELTS\x1fzk, gk', 'NGSL2'),
                ('gk', ' Ngsl, B '),
                (None, '\u3000'),
                ('i I İ ΟΣ ΟΣΑ',),
                ('a' * 127 + '|猫',),
                ('鱼' * 128 + '尾',),
            ],
        ),
        'infer_cefr_level': _cases(
            norm.infer_cefr_level,
            [
                *((level, 400, 350, 5, 'zk') for level in ['a1', 'a2', 'b1', 'b2', 'c1', 'c2']),
                (' A1 ', 1500, 1600, 0, None),
                ('a3', 0, 0, 0, None),
                *(
                    (None, rank, 0, 0, None)
                    for rank in [
                        -1,
                        0,
                        1,
                        500,
                        501,
                        1000,
                        1001,
                        3500,
                        3501,
                        8000,
                        8001,
                        16000,
                        16001,
                        35000,
                        35001,
                    ]
                ),
                *((None, 0, 0, stars, None) for stars in range(1, 7)),
                *(
                    (None, 0, 0, 0, tag)
                    for tag in [
                        'zk',
                        'gk',
                        'cet4',
                        'cet6',
                        'ky',
                        'kaoyan',
                        'ielts',
                        'toefl',
                        'gre',
                        'GK, zk',
                    ]
                ),
                (None, 35000, 500, 0, None),
                (None, -1, 500, 0, None),
                (None, 4000, 0, 0, 'zk,gre'),
                (None, 400, 0, 0, 'gre'),
                (None, 0, 0, 2, 'cet6'),
            ],
        ),
        'tokenize_and_lemmatize': _cases(
            lambda *args: sorted(norm.tokenize_and_lemmatize(*args)),
            [
                *((example['en'], lemmas, headwords) for example in examples),
                ('', {}),
                ("A I Été Straße ﬁre O'NEILL re-run -edge- a--b 'hi' 2026test", {}),
                ('flies ties wishes toes cats bus glass running going joined fed', {}),
                ('flies wishes cats running joined', {}, ['flies', 'cats', 'joined']),
                (
                    'went running news',
                    {'went': 'GO', 'running': 'run', 'news': 'news wire'},
                    ['went'],
                ),
                ('running running runs run', {}),
            ],
        ),
        'score_example_sentence': _cases(
            norm.score_example_sentence,
            [
                *((example['en'], example['zh']) for example in examples),
                ('', ''),
                ('One two three four.', '\x1f\u3000'),
                ('One two three four.', '\u200b'),
                *(
                    (f'Word{" word" * (count - 1)}.', '例')
                    for count in (1, 3, 4, 5, 6, 7, 18, 19, 24, 25, 32, 33)
                ),
                *(
                    (f'{first} one two three four{last}', '例')
                    for first, last in [
                        ('İ', '!'),
                        ('Σ', '?'),
                        ('É', '.'),
                        ('lowercase', '.'),
                        (' Uppercase', '.'),
                        ('Uppercase', '。'),
                        ('Uppercase', '. '),
                        ('Uppercase', ''),
                    ]
                ),
            ],
        ),
        'sha1_hex': _cases(
            norm.sha1_hex,
            (
                (text,)
                for text in [
                    '',
                    '\u3000\x1f',
                    '  HELLO\x85',
                    'two  spaces',
                    'two spaces',
                    '\uff21',
                    'A',
                    'ﬃ',
                    'ffi',
                    'é',
                    'e\u0301',
                    *CASE_TEXT,
                    *(example['en'] for example in examples),
                ]
            ),
        ),
        'split': _cases(str.split, ((text,) for text in whitespace_inputs)),
        'splitlines': _cases(str.splitlines, ((text,) for text in whitespace_inputs)),
        'strip': _cases(str.strip, ((text,) for text in whitespace_inputs)),
        'lower': _cases(
            str.lower, ((text,) for text in [*CASE_TEXT, *cefr, 'Aǅ\u212aẞß', '\uff21'])
        ),
        'upper': _cases(
            str.upper, ((text,) for text in ['', 'a2', 'ﬃ \u0131 i İ ß ς \u03c3', 'ǅ'])
        ),
        'truncate': _cases(
            lambda text, limit: text[:limit],
            [(text, limit) for text in ['', truncation_text] for limit in (0, 1, 128, 255, 256)],
        ),
    }


def parser_outputs(upstream: Path) -> dict[str, object]:
    ecdict = upstream / 'ecdict.csv'
    cefrj = upstream / 'cefrj.csv'
    octanove = upstream / 'octanove_c1c2.csv'
    cefr = fetcher.load_cefr_map(cefrj, octanove)
    ngsl = {'orbit': 'NGSL'}
    kaikki_gz = upstream / 'kaikki.jsonl.gz'
    manythings_zip = upstream / 'cmn-eng.zip'
    try:
        list(fetcher.iter_kaikki_jsonl(upstream / 'kaikki-invalid.jsonl'))
    except ValueError as err:
        invalid_kaikki = {'error': type(err).__name__}
    else:
        raise ValueError('kaikki-invalid.jsonl must fail UTF-8 decoding')

    return {
        'ecdict_header_edges': list(
            fetcher.iter_ecdict_csv(upstream / 'ecdict-header-edges.csv', {})
        ),
        'ecdict_bom': list(fetcher.iter_ecdict_csv(upstream / 'ecdict-bom.csv', {})),
        'ecdict': list(fetcher.iter_ecdict_csv(ecdict, cefr)),
        'ecdict_limited': {
            'max_rows': 6,
            'ngsl_map': ngsl,
            'records': list(fetcher.iter_ecdict_csv(ecdict, cefr, ngsl, max_rows=6)),
        },
        'cefr_map': cefr,
        'cefrj_only': fetcher.load_cefr_map(cefrj),
        'octanove_only': fetcher.load_cefr_map(upstream / 'missing.csv', octanove),
        'lemma_lookup': fetcher.load_lemma_lookup(upstream / 'lemma.en.txt'),
        'missing_lemma': fetcher.load_lemma_lookup(upstream / 'missing.txt'),
        'kaikki_invalid': invalid_kaikki,
        'kaikki_jsonl': list(fetcher.iter_kaikki_jsonl(upstream / 'kaikki.jsonl')),
        'kaikki_jsonl_gz': list(fetcher.iter_kaikki_jsonl(kaikki_gz)),
        'kaikki_limited': {
            'max_rows': 2,
            'records': list(fetcher.iter_kaikki_jsonl(kaikki_gz, max_rows=2)),
        },
        'manythings_no_corpus': list(
            fetcher.iter_manythings_bilingual(upstream / 'cmn-eng-no-corpus.zip')
        ),
        'manythings_zip': list(fetcher.iter_manythings_bilingual(manythings_zip)),
        'manythings_tsv': list(fetcher.iter_manythings_bilingual(upstream / 'cmn-eng.txt')),
        'manythings_limited': {
            'max_rows': 5,
            'records': list(fetcher.iter_manythings_bilingual(manythings_zip, max_rows=5)),
        },
    }


def config_cases() -> list[dict[str, object]]:
    documents = (
        '',
        '# defaults\n',
        'null',
        '[]',
        'database: []',
        'etl: null',
        'weird: [',
        'z: 1\na: 2',
        'database: {password: null, name: null, z: 1}',
        'database: {password: null, name: null}',
        'database: {host: 127, port: true}',
        'database: {port: true, host: 127}',
        'database: {port: 0}',
        'database: {port: 65536}',
        'database: {name: " "}',
        'database: {password: " secret ", user: " writer ", host: " localhost ", port: 1}',
        'database: {password: x, password_file: y}',
        'database: {tls: {mode: off}}',
        'database: {tls: {mode: "off"}}',
        'database: {tls: {ca_file: x, server_name: z}}',
        'database: {tls: {mode: skip-verify, server_name: z}}',
        'etl: {max_upstream_words: null}',
        'etl: {mode: FULL}',
        'etl: {mode: " full ", max_upstream_words: 7, max_upstream_examples: 3}',
        'etl: {mode: seed, mode: incremental, init_schema: off, verify_after_import: on}',
        'etl: {max_upstream_words: 0, max_upstream_examples: -1}',
        'etl: {max_upstream_examples: -1}',
        'etl: {data_dir: ""}',
        'etl: {data_dir: relative/data, kaikki_jsonl_path: " ", http_user_agent: "  "}',
        'etl: {kaikki_jsonl_path: "", http_user_agent: ""}',
        f'etl: {{manythings_sha256: "{"A" * 64}"}}',
        f'etl: {{manythings_sha256: "{"a" * 64}"}}',
    )
    cases = []
    with TemporaryDirectory(prefix='ode-etl-config-') as temp:
        path = Path(temp) / 'etl.yaml'
        for document in documents:
            path.write_text(document, encoding='utf-8')
            try:
                result = asdict(config.load_config(path))
            except config.ConfigError as err:
                # Keep path-dependent wording stable, using the fixture's logical name.
                cases.append({'input': document, 'error': str(err).replace(str(path), path.name)})
            else:
                cases.append(
                    {'input': document, 'output': json.loads(json.dumps(result, default=str))}
                )
    return cases


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--with-db',
        action='store_true',
        help='also generate S1-S5; resets tables in the disposable TEST_MYSQL_DB database',
    )
    args = parser.parse_args(argv)
    if args.with_db:
        from tools import _etl_golden_db

        try:
            settings = _etl_golden_db.database_settings()
        except ValueError as err:
            parser.error(str(err))

    upstream = TESTDATA / 'upstream'
    destination = TESTDATA / 'golden'
    write_json(destination / 'normalize.json', normalization_cases(upstream))
    write_json(destination / 'parsers.json', parser_outputs(upstream))
    write_json(destination / 'config.json', config_cases())
    if args.with_db:
        _etl_golden_db.generate_db_goldens(settings, upstream, destination)


if __name__ == '__main__':
    main()
