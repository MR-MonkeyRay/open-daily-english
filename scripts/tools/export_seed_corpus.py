#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Export the Python seed corpus. Run with PYTHONPATH=scripts."""

import json
from pathlib import Path

from ode_etl.seed_corpus import SEED_EXAMPLES
from ode_etl.seed_corpus import SEED_QUOTES
from ode_etl.seed_corpus import SEED_WORDS

SEED_PATH = Path(__file__).resolve().parents[2] / 'internal/etl/seed/seed_corpus.json'


def export_seed_corpus(path: Path) -> None:
    # Keep insertion order: exchange_json is stored in dict order, so sorting
    # the keys would change the bytes the Go ETL publishes.
    document = {'words': SEED_WORDS, 'examples': SEED_EXAMPLES, 'quotes': SEED_QUOTES}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(document, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
        newline='\n',
    )


if __name__ == '__main__':
    export_seed_corpus(SEED_PATH)
