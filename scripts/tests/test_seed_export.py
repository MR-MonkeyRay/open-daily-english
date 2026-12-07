# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Catch seed drift while Python and Go coexist."""

import json

from ode_etl.seed_corpus import SEED_EXAMPLES
from ode_etl.seed_corpus import SEED_QUOTES
from ode_etl.seed_corpus import SEED_WORDS
from tools.export_seed_corpus import SEED_PATH


def test_seed_export_matches_python_lists() -> None:
    exported = json.loads(SEED_PATH.read_text(encoding='utf-8'))
    # Senses are the only tuples in the Python lists; restore them before comparison.
    for word in exported['words']:
        word['senses'] = [tuple(sense) for sense in word['senses']]
    assert exported == {'words': SEED_WORDS, 'examples': SEED_EXAMPLES, 'quotes': SEED_QUOTES}


def test_seed_export_preserves_exchange_order() -> None:
    exported = json.loads(SEED_PATH.read_text(encoding='utf-8'))
    exported_orders = [list(word.get('exchange') or {}) for word in exported['words']]
    python_orders = [list(word.get('exchange') or {}) for word in SEED_WORDS]
    assert exported_orders == python_orders
