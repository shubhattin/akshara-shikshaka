import notoSansDevanagari from '@fontsource-variable/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-wght-normal.woff2?url';
import notoSansTelugu from '@fontsource-variable/noto-sans-telugu/files/noto-sans-telugu-telugu-wght-normal.woff2?url';
import notoSansKannada from '@fontsource-variable/noto-sans-kannada/files/noto-sans-kannada-kannada-wght-normal.woff2?url';
import notoSansOdia from '@fontsource-variable/noto-sans-oriya/files/noto-sans-oriya-oriya-wght-normal.woff2?url';
import notoSansMalayalam from '@fontsource-variable/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-wght-normal.woff2?url';
import notoSansTamil from '@fontsource-variable/noto-sans-tamil/files/noto-sans-tamil-tamil-wght-normal.woff2?url';
import notoSansBengali from '@fontsource-variable/noto-sans-bengali/files/noto-sans-bengali-bengali-wght-normal.woff2?url';
import notoSansGujarati from '@fontsource-variable/noto-sans-gujarati/files/noto-sans-gujarati-gujarati-wght-normal.woff2?url';

import { type FontFamily } from './font_families';

export * from './font_families';

/** Bundled woff2 URL of each gesture font (@fontsource-variable packages). */
export const FONT_URLS = {
  Noto_Sans_Devanagari: notoSansDevanagari,
  Noto_Sans_Telugu: notoSansTelugu,
  Noto_Sans_Kannada: notoSansKannada,
  Noto_Sans_Odia: notoSansOdia,
  Noto_Sans_Malayalam: notoSansMalayalam,
  Noto_Sans_Tamil: notoSansTamil,
  Noto_Sans_Bengali: notoSansBengali,
  Noto_Sans_Gujarati: notoSansGujarati
} satisfies Record<FontFamily, string>;

const fontLoads = new Map<FontFamily, Promise<void>>();

/** Load a gesture font into `document.fonts` under its family key (once per page). */
export function loadGestureFont(family: FontFamily): Promise<void> {
  let load = fontLoads.get(family);
  if (!load) {
    load = new FontFace(family, `url(${FONT_URLS[family]})`).load().then((face) => {
      document.fonts.add(face);
    });
    load.catch(() => fontLoads.delete(family));
    fontLoads.set(family, load);
  }
  return load;
}
