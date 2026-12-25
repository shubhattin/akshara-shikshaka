import notoSansDevanagari from '@fontsource-variable/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-wght-normal.woff2?url';
import notoSerifDevanagari from '@fontsource-variable/noto-serif-devanagari/files/noto-serif-devanagari-devanagari-wght-normal.woff2?url';
import notoSansTelugu from '@fontsource-variable/noto-sans-telugu/files/noto-sans-telugu-telugu-wght-normal.woff2?url';
import notoSerifTelugu from '@fontsource-variable/noto-serif-telugu/files/noto-serif-telugu-telugu-wght-normal.woff2?url';
import notoSansKannada from '@fontsource-variable/noto-sans-kannada/files/noto-sans-kannada-kannada-wght-normal.woff2?url';
import notoSerifKannada from '@fontsource-variable/noto-serif-kannada/files/noto-serif-kannada-kannada-wght-normal.woff2?url';
import notoSansOdia from '@fontsource-variable/noto-sans-oriya/files/noto-sans-oriya-oriya-wght-normal.woff2?url';
import notoSerifOdia from '@fontsource-variable/noto-serif-oriya/files/noto-serif-oriya-oriya-wght-normal.woff2?url';
import notoSansMalayalam from '@fontsource-variable/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-wght-normal.woff2?url';
import notoSerifMalayalam from '@fontsource-variable/noto-serif-malayalam/files/noto-serif-malayalam-malayalam-wght-normal.woff2?url';
import notoSansTamil from '@fontsource-variable/noto-sans-tamil/files/noto-sans-tamil-tamil-wght-normal.woff2?url';
import notoSerifTamil from '@fontsource-variable/noto-serif-tamil/files/noto-serif-tamil-tamil-wght-normal.woff2?url';
import notoSansBengali from '@fontsource-variable/noto-sans-bengali/files/noto-sans-bengali-bengali-wght-normal.woff2?url';
import notoSerifBengali from '@fontsource-variable/noto-serif-bengali/files/noto-serif-bengali-bengali-wght-normal.woff2?url';
import notoSansGujarati from '@fontsource-variable/noto-sans-gujarati/files/noto-sans-gujarati-gujarati-wght-normal.woff2?url';
import notoSerifGujarati from '@fontsource-variable/noto-serif-gujarati/files/noto-serif-gujarati-gujarati-wght-normal.woff2?url';
// local fonts
import nirmalaUI from '~/fonts/regular/woff2/Nirmala_UI.woff2?url';
import adobeDevanagari from '~/fonts/regular/woff2/Adobe_Devanagari.woff2?url';
import adobeTelugu from '~/fonts/regular/woff2/Adobe_Telugu.woff2?url';

import { type FontFamily } from './font_families';

export * from './font_families';

/** Bundled woff2 URL of each gesture font (@fontsource-variable packages and `src/fonts`). */
export const FONT_URLS = {
  Noto_Sans_Devanagari: notoSansDevanagari,
  Noto_Serif_Devanagari: notoSerifDevanagari,
  Noto_Sans_Telugu: notoSansTelugu,
  Noto_Serif_Telugu: notoSerifTelugu,
  Noto_Sans_Kannada: notoSansKannada,
  Noto_Serif_Kannada: notoSerifKannada,
  Noto_Sans_Odia: notoSansOdia,
  Noto_Serif_Odia: notoSerifOdia,
  Noto_Sans_Malayalam: notoSansMalayalam,
  Noto_Serif_Malayalam: notoSerifMalayalam,
  Noto_Sans_Tamil: notoSansTamil,
  Noto_Serif_Tamil: notoSerifTamil,
  Noto_Sans_Bengali: notoSansBengali,
  Noto_Serif_Bengali: notoSerifBengali,
  Noto_Sans_Gujarati: notoSansGujarati,
  Noto_Serif_Gujarati: notoSerifGujarati,
  Nirmala_UI: nirmalaUI,
  Adobe_Devanagari: adobeDevanagari,
  Adobe_Telugu: adobeTelugu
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
