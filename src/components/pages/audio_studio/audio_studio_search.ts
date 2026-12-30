import { parseInteger } from '~/lib/parse_integer';

/**
 * The URL of `/lessons/audio`. Kept free of other imports: a route's search parsing is in the first
 * download of every page.
 */

export type StudioTab = 'studio' | 'review';

export type AudioStudioSearch = {
  tab?: StudioTab;
  lang?: number;
  /** `lesson:<id>` or `word:<id>` */
  item?: string;
};

const ITEM_KEY = /^(lesson|word):[1-9]\d{0,9}$/;

const parseTab = (value: string): StudioTab | undefined =>
  value === 'studio' || value === 'review' ? value : undefined;

export function parseAudioStudioSearch(search: {
  tab?: unknown;
  lang?: unknown;
  item?: unknown;
}): AudioStudioSearch {
  const item = String(search.item);
  return {
    tab: parseTab(String(search.tab)),
    lang: parseInteger(search.lang, 1),
    item: ITEM_KEY.test(item) ? item : undefined
  };
}

/** `?tab=review&lang=2`, leaving out what is the default; empty when all of it is. */
export function audioStudioQuery({ tab, lang, item }: AudioStudioSearch): string {
  const params = new URLSearchParams();
  if (tab === 'review') params.set('tab', tab);
  if (lang !== undefined) params.set('lang', String(lang));
  if (item !== undefined && tab !== 'review') params.set('item', item);
  const query = params.toString();
  return query ? `?${query}` : '';
}
