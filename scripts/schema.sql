-- Copyright 2026 Open Daily English Authors
-- SPDX-License-Identifier: GPL-3.0-only
--
-- Database Schema (MySQL 8.0+ / MariaDB 10.6+ Compatible)
-- Charset: utf8mb4 / utf8mb4_unicode_ci

SET NAMES utf8mb4;

CREATE DATABASE IF NOT EXISTS open_daily_english
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci;

USE open_daily_english;

-- 1. Core Lexicon Table
CREATE TABLE IF NOT EXISTS words (
    id                INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    word              VARCHAR(128) NOT NULL COMMENT 'Canonical headword (case-preserved)',
    sw                VARCHAR(128) NOT NULL COMMENT 'ECDICT-compatible alphanumeric lowercase stripword',
    word_len          TINYINT UNSIGNED NOT NULL COMMENT 'Headword length for min_len/max_len filtering',
    ipa_uk            VARCHAR(128) DEFAULT NULL COMMENT 'British IPA transcription',
    ipa_us            VARCHAR(128) DEFAULT NULL COMMENT 'American IPA transcription',
    cefr              ENUM('A1','A2','B1','B2','C1','C2') DEFAULT NULL COMMENT 'CEFR-J / Octanove level',
    ngsl_tier         ENUM('NGSL','NGSL_SPOKEN','NAWL','TSL','BSL') DEFAULT NULL COMMENT 'NGSL 1.2 tier',
    collins           TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Collins star rating (0-5)',
    oxford_3000       TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Oxford 3000 indicator',
    bnc_rank          INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'BNC frequency rank',
    frq_rank          INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Contemporary frequency rank',
    pos_mask          SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Bitmask: 1=n,2=v,4=adj,8=adv,16=prep,32=pron,64=conj,128=interj,256=phrase',
    tag_csv           VARCHAR(128) DEFAULT NULL COMMENT 'Comma-separated exam/domain tags',
    exchange_json     JSON DEFAULT NULL COMMENT 'Inflected forms map',
    is_daily_eligible TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 when eligible for Daily English',
    rand_key          DOUBLE NOT NULL DEFAULT 0 COMMENT 'Uniform [0,1) float for SQL fallback sampling',
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_word (word),
    KEY idx_sw (sw),
    KEY idx_cefr_rand (cefr, rand_key),
    KEY idx_len (word_len),
    KEY idx_daily_pool (is_daily_eligible, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Normalized Word Senses Table (split by Part of Speech)
CREATE TABLE IF NOT EXISTS word_senses (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    word_id     INT UNSIGNED NOT NULL,
    pos         VARCHAR(16) NOT NULL COMMENT 'Canonical POS tag: n, v, adj, adv, prep, pron, conj, interj, phrase',
    zh_def      TEXT DEFAULT NULL,
    en_def      TEXT DEFAULT NULL,
    synset_id   VARCHAR(32) DEFAULT NULL,
    source      VARCHAR(32) NOT NULL COMMENT 'ecdict | kaikki | oewn | cow | curated',
    sort_order  TINYINT UNSIGNED NOT NULL DEFAULT 0,
    UNIQUE KEY uk_word_pos_order (word_id, pos, sort_order),
    KEY idx_word_sort (word_id, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Bilingual Example Sentences Table
CREATE TABLE IF NOT EXISTS examples (
    id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    source_key    VARCHAR(64) NOT NULL COMMENT 'Deterministic unique key for idempotent upserts',
    en_text       TEXT NOT NULL,
    zh_text       TEXT NOT NULL,
    word_count    TINYINT UNSIGNED NOT NULL,
    source        VARCHAR(32) NOT NULL COMMENT 'tatoeba | manythings | opus_news | kaikki | curated_cc0',
    source_ref_id VARCHAR(64) DEFAULT NULL,
    attribution   VARCHAR(255) NOT NULL COMMENT 'Mandatory license and author attribution notice',
    license       VARCHAR(32) NOT NULL COMMENT 'CC-BY-2.0-FR | CC0-1.0 | CC-BY-SA-4.0',
    audio_url     VARCHAR(255) DEFAULT NULL,
    UNIQUE KEY uk_source_key (source_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Many-to-Many Word <-> Example Mapping Table
CREATE TABLE IF NOT EXISTS word_example_map (
    word_id    INT UNSIGNED NOT NULL,
    example_id INT UNSIGNED NOT NULL,
    rank_score TINYINT UNSIGNED NOT NULL DEFAULT 50,
    PRIMARY KEY (word_id, example_id),
    KEY idx_word_rank (word_id, rank_score DESC),
    KEY idx_example (example_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Bilingual Daily Quotes & Proverbs Pool
CREATE TABLE IF NOT EXISTS daily_quotes (
    id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    quote_hash  CHAR(40) NOT NULL COMMENT 'SHA-1 of normalized en_quote',
    en_quote    TEXT NOT NULL,
    zh_quote    TEXT NOT NULL,
    author      VARCHAR(128) NOT NULL DEFAULT 'Anonymous',
    category    VARCHAR(32) NOT NULL DEFAULT 'wisdom',
    char_len    SMALLINT UNSIGNED NOT NULL,
    source      VARCHAR(32) NOT NULL,
    attribution VARCHAR(255) NOT NULL,
    license     VARCHAR(32) NOT NULL,
    UNIQUE KEY uk_quote_hash (quote_hash),
    KEY idx_category (category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Server-Local-Timezone Materialized Daily Editions (Immutable History)
CREATE TABLE IF NOT EXISTS daily_editions (
    edition_date DATE NOT NULL PRIMARY KEY COMMENT 'Server host local date YYYY-MM-DD',
    word_id      INT UNSIGNED NOT NULL,
    quote_id     INT UNSIGNED NOT NULL,
    server_tz    VARCHAR(64) NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_word (word_id),
    KEY idx_quote (quote_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Dense Gap-Free Random Sampling Buckets (Swapped via RENAME TABLE)
CREATE TABLE IF NOT EXISTS word_random_buckets (
    bucket_key VARCHAR(32) NOT NULL,
    seq_no     INT UNSIGNED NOT NULL,
    word_id    INT UNSIGNED NOT NULL,
    PRIMARY KEY (bucket_key, seq_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Single-Row Dataset Version Beacon
CREATE TABLE IF NOT EXISTS dataset_meta (
    id            TINYINT UNSIGNED NOT NULL DEFAULT 1 PRIMARY KEY,
    version       BIGINT UNSIGNED NOT NULL DEFAULT 0,
    word_count    INT UNSIGNED NOT NULL DEFAULT 0,
    example_count INT UNSIGNED NOT NULL DEFAULT 0,
    quote_count   INT UNSIGNED NOT NULL DEFAULT 0,
    etl_source_ts VARCHAR(64) DEFAULT NULL,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT chk_single_meta_row CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
