/**
 * Gujarati. No stroke-order animations or primer instructions were found for the letters; they
 * follow the script's descent from Devanagari forms without the headline (a weak default).
 * Vowel signs are sourced: KanoAI's hand-drawn barakhadi templates write the consonant first and
 * then the sign, even િ (33 of 34 rows), corroborated by t30apps records and LipiTk Devanagari
 * matra counts (as tallied by the coding-adventures script-ductus project).
 */
export const GUJARATI_GUIDE = `
Order (letters: weak default — no primer source found; the admin's corrections settle it)
- Gujarati has no headline. Write in Z-order (left → right, top → bottom):
  the rounded body first, then a vertical bar on the right (ખ ગ ણ શ …), top → bottom.
- A conjunct is written as its letters in reading order:
  horizontal half-letters left → right, stacked conjuncts top → bottom.
  Subscript rakāra (્ર) comes after the consonant, slanting top-right → bottom-left.

Vowel signs (mātrā) & marks
- The base comes first: the whole consonant or conjunct, then its vowel sign.
- This holds for every sign, even િ on the left: write the consonant, then go back for િ.
- ા: vertical bar on the right, top → bottom.
- િ: left vertical stem top → bottom, then the top arch left → right over to the consonant.
- ી: start at the left end of the arch, go over the top to the right, then down the right stem.
- ુ: one stroke turning clockwise below the letter.
- ૂ: one stroke starting at the small left loop (anticlockwise) and sweeping down-right.
- ૃ: C-curve below the letter, top → bottom.
- ે / ૈ: upper-left → lower-right above the letter (for ૈ, left flag then right flag).
- ો / ૌ: vertical bar (ા) first, then the top flag(s).
- ્ (halanta): slants top-left → bottom-right below the letter.
- Anusvāra (ં) and visarga (ઃ: top dot then bottom dot) last.
- So કેમકે is written ક, ે, મ, ક, ે.

Strokes & loops
- Keep the body — its curls, loops and bowls — in one continuous stroke;
  lift only before the vertical bar or inner diagonal slashes (બ, ષ: top-left → bottom-right).
- Loops and starting curls mostly flow clockwise (as in Devanagari) and anticlockwise where the
  stroke comes into them that way: the pen's flow at the glyph decides, never a default.
- Like Devanagari, a curl at the start of a letter that the font fills in is a knot at a stroke end:
  start the stroke there with a small loop.
`;
