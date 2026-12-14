import {translate, type MessageKey} from './i18n';

const TAG_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  zk: 'stats.tag.zk',
  gk: 'stats.tag.gk',
  cet4: 'stats.tag.cet4',
  cet6: 'stats.tag.cet6',
  ky: 'stats.tag.ky',
  ielts: 'stats.tag.ielts',
  toefl: 'stats.tag.toefl',
  gre: 'stats.tag.gre',
  oxford: 'stats.tag.oxford',
};

/** Canonical code for display and grouping only; API filters retain the source code. */
export function canonicalExamTag(raw: string): string {
  const tag = raw.trim().toLowerCase();
  return tag === 'kaoyan' ? 'ky' : tag;
}

export function examTagLabel(tag: string): string | undefined {
  const key = canonicalExamTag(tag);
  return Object.hasOwn(TAG_LABEL_KEYS, key) ? translate(TAG_LABEL_KEYS[key]) : undefined;
}

/** Keep per-code counts and filters distinguishable when both Kaoyan lists are shown. */
export function examTagCodeSuffix(tags: readonly string[]): (tag: string) => string {
  const aliases = new Set(tags.map((tag) => tag.trim().toLowerCase()));
  const showCode = aliases.has('ky') && aliases.has('kaoyan');
  return (tag) => showCode && canonicalExamTag(tag) === 'ky' ? ` (${tag})` : '';
}
