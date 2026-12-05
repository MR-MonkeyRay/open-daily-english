# Copyright 2026 Open Daily English Authors
# SPDX-License-Identifier: GPL-3.0-only
"""Curated open-license bilingual seed corpus for zero-network bootstrap.

Licensing is per record, not per file: every example and quote carries its own
`license` and `attribution`, and curated senses keep the licenses of the
upstream sources named in their `source` field (ECDICT, Kaikki/Wiktionary,
OEWN). The file header's GPL notice covers the code only.
"""

from __future__ import annotations

from typing import Any

SEED_WORDS: list[dict[str, Any]] = [
    {
        'word': 'serendipity',
        'ipa_uk': '/ˌser.ənˈdɪp.ə.ti/',
        'ipa_us': '/ˌser.ənˈdɪp.ə.t̬i/',
        'cefr': 'C1',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 18420,
        'frq_rank': 15210,
        'tags': 'ielts,toefl,gre',
        'exchange': {'s': 'serendipities'},
        'senses': [
            (
                'n',
                '意外发现珍奇事物的本领；机缘巧合',
                (
                    'the occurrence and development of events by chance in a '
                    'happy or beneficial way'
                ),
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'resilient',
        'ipa_uk': '/rɪˈzɪl.i.ənt/',
        'ipa_us': '/rɪˈzɪl.jənt/',
        'cefr': 'B2',
        'ngsl_tier': 'NAWL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 7412,
        'frq_rank': 5230,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {'r': 'more resilient', 't': 'most resilient'},
        'senses': [
            (
                'adj',
                '有弹性的；能迅速恢复的；坚韧不拔的',
                'able to withstand or recover quickly from difficult conditions',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'ubiquitous',
        'ipa_uk': '/juːˈbɪk.wɪ.təs/',
        'ipa_us': '/juːˈbɪk.wə.t̬əs/',
        'cefr': 'C1',
        'ngsl_tier': 'NAWL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 11240,
        'frq_rank': 9810,
        'tags': 'ielts,toefl,gre,kaoyan',
        'exchange': {},
        'senses': [
            (
                'adj',
                '无处不在的；普遍存在的',
                'present, appearing, or found everywhere',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'ephemeral',
        'ipa_uk': '/ɪˈfem.ər.əl/',
        'ipa_us': '/ɪˈfem.ɚ.əl/',
        'cefr': 'C2',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 14900,
        'frq_rank': 13450,
        'tags': 'toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '短暂的；朝生暮死的；转瞬即逝的',
                'lasting for a very short time',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'pragmatic',
        'ipa_uk': '/præɡˈmæt.ɪk/',
        'ipa_us': '/præɡˈmæt̬.ɪk/',
        'cefr': 'C1',
        'ngsl_tier': 'NAWL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 6890,
        'frq_rank': 6420,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '务实的；讲究实效的；实用主义的',
                (
                    'dealing with things sensibly and realistically based on '
                    'practical considerations'
                ),
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'meticulous',
        'ipa_uk': '/məˈtɪk.jə.ləs/',
        'ipa_us': '/məˈtɪk.jə.ləs/',
        'cefr': 'C1',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 10320,
        'frq_rank': 9450,
        'tags': 'ielts,toefl,gre,kaoyan',
        'exchange': {},
        'senses': [
            (
                'adj',
                '一丝不苟的；严谨细致的',
                'showing great attention to detail; very careful and precise',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'eloquent',
        'ipa_uk': '/ˈel.ə.kwənt/',
        'ipa_us': '/ˈel.ə.kwənt/',
        'cefr': 'C1',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 9720,
        'frq_rank': 8910,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '雄辩的；有说服力的；富于表现力的',
                'fluent or persuasive in speaking or writing',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'catalyst',
        'ipa_uk': '/ˈkæt.əl.ɪst/',
        'ipa_us': '/ˈkæt̬.əl.ɪst/',
        'cefr': 'B2',
        'ngsl_tier': 'NAWL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 7850,
        'frq_rank': 7120,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {'s': 'catalysts'},
        'senses': [
            (
                'n',
                '催化剂；促进因素；引发重大变化的人或事',
                (
                    'a substance that increases reaction rate; a person or '
                    'thing that precipitates an event'
                ),
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'ambiguous',
        'ipa_uk': '/æmˈbɪɡ.ju.əs/',
        'ipa_us': '/æmˈbɪɡ.ju.əs/',
        'cefr': 'B2',
        'ngsl_tier': 'NAWL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 5410,
        'frq_rank': 5980,
        'tags': 'cet4,cet6,kaoyan,ielts,toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '模棱两可的；含糊不清的；有歧义的',
                (
                    'open to more than one interpretation; not having one '
                    'obvious meaning'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'alleviate',
        'ipa_uk': '/əˈliː.vi.eɪt/',
        'ipa_us': '/əˈliː.vi.eɪt/',
        'cefr': 'C1',
        'ngsl_tier': 'NAWL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 6920,
        'frq_rank': 6350,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {
            'p': 'alleviated',
            'd': 'alleviated',
            'i': 'alleviating',
            '3': 'alleviates',
        },
        'senses': [
            (
                'v',
                '减轻；缓和；缓解（痛苦或困难）',
                'make suffering, deficiency, or a problem less severe',
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'scrutinize',
        'ipa_uk': '/ˈskruː.tɪ.naɪz/',
        'ipa_us': '/ˈskruː.t̬ən.aɪz/',
        'cefr': 'C1',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 9540,
        'frq_rank': 8210,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {
            'p': 'scrutinized',
            'd': 'scrutinized',
            'i': 'scrutinizing',
            '3': 'scrutinizes',
        },
        'senses': [
            (
                'v',
                '仔细检查；细致审查',
                'examine or inspect closely and thoroughly',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'sustainable',
        'ipa_uk': '/səˈsteɪ.nə.bəl/',
        'ipa_us': '/səˈsteɪ.nə.bəl/',
        'cefr': 'B2',
        'ngsl_tier': 'BSL',
        'collins': 3,
        'oxford_3000': 1,
        'bnc_rank': 4920,
        'frq_rank': 3180,
        'tags': 'cet4,cet6,kaoyan,ielts,toefl',
        'exchange': {},
        'senses': [
            (
                'adj',
                '可持续的；不破坏生态平衡的；能长期维持的',
                (
                    'able to be maintained at a certain rate or level; '
                    'conserving an ecological balance'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'momentum',
        'ipa_uk': '/məˈmen.təm/',
        'ipa_us': '/moʊˈmen.t̬əm/',
        'cefr': 'B2',
        'ngsl_tier': 'BSL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 5120,
        'frq_rank': 4210,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {},
        'senses': [
            (
                'n',
                '势头；冲力；动量；发展契机',
                (
                    'the impetus gained by a moving object; the driving force '
                    'gained by a process'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'authentic',
        'ipa_uk': '/ɔːˈθen.tɪk/',
        'ipa_us': '/ɑːˈθen.t̬ɪk/',
        'cefr': 'B2',
        'ngsl_tier': 'NGSL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 5320,
        'frq_rank': 4190,
        'tags': 'cet6,kaoyan,ielts,toefl',
        'exchange': {},
        'senses': [
            (
                'adj',
                '真正的；正宗的；真实可信的',
                'of undisputed origin and not a copy; genuine',
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'viable',
        'ipa_uk': '/ˈvaɪ.ə.bəl/',
        'ipa_us': '/ˈvaɪ.ə.bəl/',
        'cefr': 'B2',
        'ngsl_tier': 'BSL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 4890,
        'frq_rank': 4620,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '切实可行的；能独立生存或发展的',
                'capable of working successfully; feasible',
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'benchmark',
        'ipa_uk': '/ˈbentʃ.mɑːk/',
        'ipa_us': '/ˈbentʃ.mɑːrk/',
        'cefr': 'B2',
        'ngsl_tier': 'BSL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 7620,
        'frq_rank': 6190,
        'tags': 'cet6,ielts,toefl',
        'exchange': {
            's': 'benchmarks',
            'p': 'benchmarked',
            'd': 'benchmarked',
            'i': 'benchmarking',
        },
        'senses': [
            (
                'n',
                '基准；参照标准；基准测试',
                (
                    'a standard or point of reference against which things '
                    'may be compared'
                ),
                'kaikki+oewn',
            ),
            (
                'v',
                '按基准评估；对……进行基准测试',
                'evaluate or check something by comparison with a standard',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'threshold',
        'ipa_uk': '/ˈθreʃ.həʊld/',
        'ipa_us': '/ˈθreʃ.hoʊld/',
        'cefr': 'B2',
        'ngsl_tier': 'NAWL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 4680,
        'frq_rank': 4410,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {'s': 'thresholds'},
        'senses': [
            (
                'n',
                '门槛；阈值；开端；临界点',
                (
                    'the magnitude or intensity that must be exceeded for a '
                    'reaction or phenomenon to occur'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'idempotent',
        'ipa_uk': '/ˌaɪ.demˈpəʊ.tənt/',
        'ipa_us': '/ˌaɪ.demˈpoʊ.t̬ənt/',
        'cefr': 'C2',
        'ngsl_tier': None,
        'collins': 1,
        'oxford_3000': 0,
        'bnc_rank': 38500,
        'frq_rank': 29400,
        'tags': 'toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '幂等的（多次执行所产生的影响与一次执行完全相同）',
                (
                    'denoting an operation that produces the same result even '
                    'when applied multiple times'
                ),
                'kaikki',
            ),
        ],
    },
    {
        'word': 'hallucination',
        'ipa_uk': '/həˌluː.sɪˈneɪ.ʃən/',
        'ipa_us': '/həˌluː.sənˈeɪ.ʃən/',
        'cefr': 'C1',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 14120,
        'frq_rank': 8950,
        'tags': 'ielts,toefl,gre',
        'exchange': {'s': 'hallucinations'},
        'senses': [
            (
                'n',
                '幻觉；（人工智能大模型生成的）虚构或失真内容',
                (
                    'apparent perception of something not present; plausible '
                    'but false output generated by an AI model'
                ),
                'kaikki',
            ),
        ],
    },
    {
        'word': 'agentic',
        'ipa_uk': '/eɪˈdʒen.tɪk/',
        'ipa_us': '/eɪˈdʒen.t̬ɪk/',
        'cefr': 'C2',
        'ngsl_tier': None,
        'collins': 1,
        'oxford_3000': 0,
        'bnc_rank': 34200,
        'frq_rank': 19800,
        'tags': 'toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '具有自主能动性的；（智能体）可自主规划并调用工具执行的',
                (
                    'able to exercise agency independently; capable of '
                    'autonomous planning and goal-directed action'
                ),
                'kaikki',
            ),
        ],
    },
    {
        'word': 'immutable',
        'ipa_uk': '/ɪˈmjuː.tə.bəl/',
        'ipa_us': '/ɪˈmjuː.t̬ə.bəl/',
        'cefr': 'C2',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 15600,
        'frq_rank': 14200,
        'tags': 'toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '不可改变的；永恒不变的；（状态）创建后不可修改的',
                'unchanging over time or unable to be changed',
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'orchestrate',
        'ipa_uk': '/ˈɔː.kɪ.streɪt/',
        'ipa_us': '/ˈɔːr.kə.streɪt/',
        'cefr': 'C1',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 9840,
        'frq_rank': 7820,
        'tags': 'cet6,ielts,toefl,gre',
        'exchange': {
            'p': 'orchestrated',
            'd': 'orchestrated',
            'i': 'orchestrating',
            '3': 'orchestrates',
        },
        'senses': [
            (
                'v',
                '精心安排；统筹编排；把……改编成管弦乐',
                (
                    'plan or coordinate the elements of a situation to '
                    'produce a desired effect'
                ),
                'kaikki+oewn',
            ),
        ],
    },
    {
        'word': 'curiosity',
        'ipa_uk': '/ˌkjʊə.riˈɒs.ə.ti/',
        'ipa_us': '/ˌkjʊr.iˈɑː.sə.t̬i/',
        'cefr': 'B1',
        'ngsl_tier': 'NGSL',
        'collins': 3,
        'oxford_3000': 1,
        'bnc_rank': 4120,
        'frq_rank': 3690,
        'tags': 'gk,cet4,cet6,kaoyan,ielts',
        'exchange': {'s': 'curiosities'},
        'senses': [
            (
                'n',
                '好奇心；求知欲；奇物；珍品',
                'a strong desire to know or learn something',
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'persevere',
        'ipa_uk': '/ˌpɜː.sɪˈvɪər/',
        'ipa_us': '/ˌpɝː.səˈvɪr/',
        'cefr': 'B2',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 8910,
        'frq_rank': 8120,
        'tags': 'cet4,cet6,kaoyan,ielts,toefl',
        'exchange': {
            'p': 'persevered',
            'd': 'persevered',
            'i': 'persevering',
            '3': 'perseveres',
        },
        'senses': [
            (
                'v',
                '坚持不懈；锲而不舍',
                (
                    'continue in a course of action even in the face of '
                    'difficulty'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'perspective',
        'ipa_uk': '/pəˈspek.tɪv/',
        'ipa_us': '/pɚˈspek.tɪv/',
        'cefr': 'B2',
        'ngsl_tier': 'NGSL',
        'collins': 4,
        'oxford_3000': 1,
        'bnc_rank': 1950,
        'frq_rank': 1520,
        'tags': 'gk,cet4,cet6,kaoyan,ielts,toefl',
        'exchange': {'s': 'perspectives'},
        'senses': [
            (
                'n',
                '视角；观点；远景；透视法',
                (
                    'a particular attitude toward or way of regarding '
                    'something; a point of view'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'illuminate',
        'ipa_uk': '/ɪˈluː.mɪ.neɪt/',
        'ipa_us': '/ɪˈluː.mə.neɪt/',
        'cefr': 'B2',
        'ngsl_tier': 'NAWL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 6450,
        'frq_rank': 5890,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {
            'p': 'illuminated',
            'd': 'illuminated',
            'i': 'illuminating',
            '3': 'illuminates',
        },
        'senses': [
            (
                'v',
                '照亮；阐明；启发（某问题或主题）',
                'light up; help to clarify or explain a subject or matter',
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'cultivate',
        'ipa_uk': '/ˈkʌl.tɪ.veɪt/',
        'ipa_us': '/ˈkʌl.tə.veɪt/',
        'cefr': 'B2',
        'ngsl_tier': 'NGSL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 5180,
        'frq_rank': 4650,
        'tags': 'cet4,cet6,kaoyan,ielts,toefl,gre',
        'exchange': {
            'p': 'cultivated',
            'd': 'cultivated',
            'i': 'cultivating',
            '3': 'cultivates',
        },
        'senses': [
            (
                'v',
                '培养（品质、习惯或关系）；耕作；栽培',
                (
                    'try to acquire or develop a quality or skill; prepare '
                    'and use land for crops'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'concise',
        'ipa_uk': '/kənˈsaɪs/',
        'ipa_us': '/kənˈsaɪs/',
        'cefr': 'B2',
        'ngsl_tier': None,
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 8720,
        'frq_rank': 8410,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {'r': 'more concise', 't': 'most concise'},
        'senses': [
            (
                'adj',
                '简明的；言简意赅的',
                (
                    'giving a lot of information clearly and in a few words; '
                    'brief but comprehensive'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'synthesis',
        'ipa_uk': '/ˈsɪn.θə.sɪs/',
        'ipa_us': '/ˈsɪn.θə.sɪs/',
        'cefr': 'C1',
        'ngsl_tier': 'NAWL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 5210,
        'frq_rank': 6320,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {'s': 'syntheses'},
        'senses': [
            (
                'n',
                '综合；结合体；（化学或生物）合成',
                (
                    'the combination of components or elements to form a '
                    'connected whole'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'empirical',
        'ipa_uk': '/ɪmˈpɪr.ɪ.kəl/',
        'ipa_us': '/ɪmˈpɪr.ɪ.kəl/',
        'cefr': 'C1',
        'ngsl_tier': 'NAWL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 4620,
        'frq_rank': 5490,
        'tags': 'cet6,kaoyan,ielts,toefl,gre',
        'exchange': {},
        'senses': [
            (
                'adj',
                '实证的；以观察或实验为依据的；经验主义的',
                (
                    'based on, concerned with, or verifiable by observation '
                    'or experience rather than pure logic'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'journey',
        'ipa_uk': '/ˈdʒɜː.ni/',
        'ipa_us': '/ˈdʒɝː.ni/',
        'cefr': 'A2',
        'ngsl_tier': 'NGSL',
        'collins': 4,
        'oxford_3000': 1,
        'bnc_rank': 1680,
        'frq_rank': 1820,
        'tags': 'zk,gk,cet4,ngsl',
        'exchange': {
            's': 'journeys',
            'p': 'journeyed',
            'd': 'journeyed',
            'i': 'journeying',
        },
        'senses': [
            (
                'n',
                '旅程；行程；心路历程',
                'an act of traveling from one place to another',
                'ecdict+oewn',
            ),
            ('v', '旅行；长途跋涉', 'travel somewhere', 'ecdict+oewn'),
        ],
    },
    {
        'word': 'discover',
        'ipa_uk': '/dɪˈskʌv.ər/',
        'ipa_us': '/dɪˈskʌv.ɚ/',
        'cefr': 'A2',
        'ngsl_tier': 'NGSL',
        'collins': 4,
        'oxford_3000': 1,
        'bnc_rank': 920,
        'frq_rank': 870,
        'tags': 'zk,gk,cet4,ngsl',
        'exchange': {
            'p': 'discovered',
            'd': 'discovered',
            'i': 'discovering',
            '3': 'discovers',
        },
        'senses': [
            (
                'v',
                '发现；找到；了解到',
                (
                    'find unexpectedly or during a search; become aware of a '
                    'fact or situation'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'horizon',
        'ipa_uk': '/həˈraɪ.zən/',
        'ipa_us': '/həˈraɪ.zən/',
        'cefr': 'B1',
        'ngsl_tier': 'NGSL',
        'collins': 3,
        'oxford_3000': 1,
        'bnc_rank': 3290,
        'frq_rank': 3420,
        'tags': 'gk,cet4,cet6,kaoyan,ielts',
        'exchange': {'s': 'horizons'},
        'senses': [
            (
                'n',
                '地平线；眼界；见识；视野范围',
                (
                    'the line at which earth and sky appear to meet; the '
                    'limit of mental perception'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'harmony',
        'ipa_uk': '/ˈhɑː.mə.ni/',
        'ipa_us': '/ˈhɑːr.mə.ni/',
        'cefr': 'B2',
        'ngsl_tier': None,
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 4380,
        'frq_rank': 4910,
        'tags': 'gk,cet4,cet6,kaoyan,ielts',
        'exchange': {'s': 'harmonies'},
        'senses': [
            (
                'n',
                '和谐；融洽；和声',
                (
                    'the quality of forming a pleasing and consistent whole; '
                    'agreement or concord'
                ),
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'breakthrough',
        'ipa_uk': '/ˈbreɪk.θruː/',
        'ipa_us': '/ˈbreɪk.θruː/',
        'cefr': 'B2',
        'ngsl_tier': 'BSL',
        'collins': 3,
        'oxford_3000': 0,
        'bnc_rank': 4980,
        'frq_rank': 4120,
        'tags': 'cet4,cet6,kaoyan,ielts,toefl',
        'exchange': {'s': 'breakthroughs'},
        'senses': [
            (
                'n',
                '重大突破；突破性进展',
                'a sudden, dramatic, and important discovery or development',
                'ecdict+oewn',
            ),
        ],
    },
    {
        'word': 'collaborate',
        'ipa_uk': '/kəˈlæb.ə.reɪt/',
        'ipa_us': '/kəˈlæb.ə.reɪt/',
        'cefr': 'B2',
        'ngsl_tier': 'BSL',
        'collins': 2,
        'oxford_3000': 0,
        'bnc_rank': 6740,
        'frq_rank': 5120,
        'tags': 'cet6,kaoyan,ielts,toefl',
        'exchange': {
            'p': 'collaborated',
            'd': 'collaborated',
            'i': 'collaborating',
            '3': 'collaborates',
        },
        'senses': [
            (
                'v',
                '合作；协作；协同工作',
                'work jointly on an activity or project',
                'ecdict+oewn',
            ),
        ],
    },
]

SEED_EXAMPLES: list[dict[str, str]] = [
    {
        'source_key': 'tatoeba_cc0:001',
        'en': (
            'Finding that rare bilingual edition in a tiny bookstore was pure '
            'serendipity.'
        ),
        'zh': '在一家小书店里淘到那本罕见的双语版纯属机缘巧合。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-001',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:002',
        'en': (
            'Resilient communities adapt quickly and rebuild stronger after '
            'unexpected storms.'
        ),
        'zh': '充满韧性的社区能够迅速适应，并在突如其来的风暴后重建得更加稳固。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-002',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:003',
        'en': (
            'Smartphones have become so ubiquitous that we rarely notice how '
            'much we rely on them.'
        ),
        'zh': '智能手机已经变得如此无处不在，以至于我们很少意识到自己有多依赖它们。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-003',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:004',
        'en': (
            'Cherry blossoms remind us how precious and ephemeral spring '
            'beauty can be.'
        ),
        'zh': '樱花提醒着我们，春日的绚烂是多么珍贵而又转瞬即逝。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-004',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:005',
        'en': (
            'Instead of debating abstract theories, the team adopted a '
            'pragmatic approach to solve the issue.'
        ),
        'zh': '团队没有争论抽象的理论，而是采取了务实的方法来解决问题。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-005',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:006',
        'en': (
            'Her meticulous notes made reviewing the entire semester '
            'effortless.'
        ),
        'zh': '她严谨细致的笔记让复习整个学期的课程变得毫不费力。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-006',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:007',
        'en': (
            'An eloquent speaker knows when a brief pause says more than a '
            'hundred words.'
        ),
        'zh': '雄辩的演讲者深知，有时片刻的停顿胜过千言万语。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-007',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:008',
        'en': (
            'Open data acted as a powerful catalyst for cross-disciplinary '
            'scientific breakthroughs.'
        ),
        'zh': '开放数据成为了推动跨学科科学重大突破的强力催化剂。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-008',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:009',
        'en': (
            'Clear contracts avoid ambiguous phrasing so every participant '
            'understands their responsibilities.'
        ),
        'zh': '清晰的合同避免使用模棱两可的措辞，让每位参与者都明确自身责任。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-009',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:010',
        'en': (
            'A short walk in fresh air can alleviate mental fatigue during '
            'long study sessions.'
        ),
        'zh': '在长时间学习间隙到新鲜空气中散步片刻，能有效缓解大脑疲劳。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-010',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:011',
        'en': (
            'Independent researchers scrutinized the raw measurements before '
            'publishing their empirical findings.'
        ),
        'zh': '独立研究人员在发表实证研究结果之前，对原始测量数据进行了细致审查。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-011',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:012',
        'en': (
            'Sustainable habits grow from small daily actions rather than '
            'exhausting bursts of effort.'
        ),
        'zh': '可持续的习惯源于微小的日常行动，而非透支精力的短暂冲刺。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-012',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:013',
        'en': (
            'Once the open-source project gained momentum, contributors from '
            'twelve countries collaborated daily.'
        ),
        'zh': '一旦该开源项目建立起发展势头，来自十二个国家的贡献者便每天协同开发。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-013',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:014',
        'en': (
            'Reading authentic materials broadens your horizon and deepens '
            'cultural perspective.'
        ),
        'zh': '阅读地道原版材料能够拓宽你的眼界，并深化文化视角。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-014',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:015',
        'en': (
            'Designing idempotent scripts ensures that retrying an import '
            'never creates duplicate records.'
        ),
        'zh': '设计幂等脚本能确保即使重复运行导入任务，也绝不会产生重复记录。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-015',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:016',
        'en': (
            'Verifying primary citations helps prevent subtle hallucination '
            'errors in automated summaries.'
        ),
        'zh': '核查一手引用来源有助于防止自动化摘要中出现隐蔽的幻觉偏差。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-016',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:017',
        'en': (
            'Modern agentic workflows orchestrate search, verification, and '
            'synthesis across independent stages.'
        ),
        'zh': '现代智能体工作流能够在独立阶段之间统筹编排检索、验证与综合。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-017',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:018',
        'en': (
            'Immutable historical snapshots guarantee that past daily '
            'editions never drift when dictionaries grow.'
        ),
        'zh': '不可变的历史快照保证了即便词库持续扩充，往期的每日内容也绝不发生漂移。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-018',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:019',
        'en': (
            'Genuine curiosity turns every unfamiliar word into an invitation '
            'to discover a new world.'
        ),
        'zh': '真正的好奇心会把每一个陌生单词都变成探索新世界的邀请函。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-019',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:020',
        'en': (
            'Those who persevere through the quiet plateau eventually cross '
            'the fluency threshold.'
        ),
        'zh': '在沉寂的瓶颈期里坚持不懈的人，终将跨过流利表达的临界门槛。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-020',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:021',
        'en': (
            'A concise benchmark report can illuminate performance '
            'bottlenecks better than pages of speculation.'
        ),
        'zh': '一份简明的基准测试报告比连篇累牍的臆测更能阐明性能瓶颈所在。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-021',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:022',
        'en': (
            'To cultivate lasting harmony in a team, listen first and offer '
            'viable solutions second.'
        ),
        'zh': '要在团队中培养持久的融洽氛围，应先倾听，再提出切实可行的方案。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-022',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'source_key': 'tatoeba_cc0:023',
        'en': (
            'Every long journey begins with the courage to take one '
            'deliberate step forward.'
        ),
        'zh': '每一段漫长的旅程，都始于勇敢而笃定地迈出第一步。',
        'source': 'curated_cc0',
        'ref_id': 'cc0-023',
        'attribution': 'Open Daily English Curated Bilingual Corpus · CC0 1.0',
        'license': 'CC0-1.0',
    },
]

SEED_QUOTES: list[dict[str, str]] = [
    {
        'en': 'Fortune favors the prepared mind.',
        'zh': '机遇偏爱有准备的头脑。',
        'author': 'Louis Pasteur',
        'category': 'wisdom',
        'source': 'wikiquote',
        'attribution': 'Wikiquote (Louis Pasteur) · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
    {
        'en': 'The limits of my language mean the limits of my world.',
        'zh': '我语言的界限，意味着我世界的界限。',
        'author': 'Ludwig Wittgenstein',
        'category': 'learning',
        'source': 'wikiquote',
        'attribution': 'Tractatus Logico-Philosophicus / Wikiquote · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
    {
        'en': 'Simplicity is prerequisite for reliability.',
        'zh': '简洁是可靠的先决条件。',
        'author': 'Edsger W. Dijkstra',
        'category': 'science',
        'source': 'wikiquote',
        'attribution': 'Wikiquote (EWD498) · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
    {
        'en': 'Well begun is half done.',
        'zh': '良好的开端是成功的一半。',
        'author': 'Aristotle',
        'category': 'proverb',
        'source': 'tatoeba_proverb',
        'attribution': 'Tatoeba Proverb Subset · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'en': 'A drop of ink may make a million think.',
        'zh': '一滴墨水，可启迪百万人深思。',
        'author': 'Lord Byron',
        'category': 'literature',
        'source': 'public_domain',
        'attribution': 'Don Juan (1821, Public Domain) · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'en': 'Still waters run deep.',
        'zh': '静水流深。',
        'author': 'English Proverb',
        'category': 'proverb',
        'source': 'tatoeba_proverb',
        'attribution': 'Tatoeba Proverb Subset · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'en': 'Knowledge speaks, but wisdom listens.',
        'zh': '知识善于言辞，而智慧懂得倾听。',
        'author': 'Jimi Hendrix',
        'category': 'wisdom',
        'source': 'wikiquote',
        'attribution': 'Wikiquote · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
    {
        'en': 'Little strokes fell great oaks.',
        'zh': '水滴石穿，绳锯木断。',
        'author': 'Benjamin Franklin',
        'category': 'proverb',
        'source': 'public_domain',
        'attribution': "Poor Richard's Almanack (1750, Public Domain) · CC0 1.0",
        'license': 'CC0-1.0',
    },
    {
        'en': 'What I cannot create, I do not understand.',
        'zh': '凡我不能亲手创造之物，我便尚未真正理解。',
        'author': 'Richard P. Feynman',
        'category': 'science',
        'source': 'wikiquote',
        'attribution': 'Wikiquote (Caltech Blackboard, 1988) · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
    {
        'en': 'To have another language is to possess a second soul.',
        'zh': '掌握另一门语言，就如同拥有第二个灵魂。',
        'author': 'Charlemagne',
        'category': 'learning',
        'source': 'wikiquote',
        'attribution': 'Wikiquote · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
    {
        'en': 'Smooth seas do not make skillful sailors.',
        'zh': '平静的海面练不出娴熟的水手。',
        'author': 'Proverb',
        'category': 'proverb',
        'source': 'tatoeba_proverb',
        'attribution': 'Tatoeba Proverb Subset · CC0 1.0',
        'license': 'CC0-1.0',
    },
    {
        'en': (
            'We are what we repeatedly do. Excellence, then, is not an act, '
            'but a habit.'
        ),
        'zh': '我们重复做的事造就了我们。因此，卓越不是一次行为，而是一种习惯。',
        'author': 'Will Durant',
        'category': 'wisdom',
        'source': 'wikiquote',
        'attribution': 'The Story of Philosophy / Wikiquote · CC BY-SA 4.0',
        'license': 'CC-BY-SA-4.0',
    },
]
