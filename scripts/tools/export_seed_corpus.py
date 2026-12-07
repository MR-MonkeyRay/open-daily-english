#!/usr/bin/env python3
# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Export the Python seed corpus. Run with PYTHONPATH=scripts."""

from pathlib import Path

from ode_etl.seed_corpus import SEED_EXAMPLES
from ode_etl.seed_corpus import SEED_QUOTES
from ode_etl.seed_corpus import SEED_WORDS
from tools._etl_golden_json import write_json

SEED_PATH = Path(__file__).resolve().parents[2] / 'internal/etl/seed/seed_corpus.json'


def export_seed_corpus(path: Path) -> None:
    write_json(path, {'words': SEED_WORDS, 'examples': SEED_EXAMPLES, 'quotes': SEED_QUOTES})


if __name__ == '__main__':
    export_seed_corpus(SEED_PATH)
