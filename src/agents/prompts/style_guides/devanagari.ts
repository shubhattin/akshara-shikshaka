/**
 * Devanagari (Hindi, Sanskrit, Marathi, Nepali).
 * Writing order follows Z-order across separate parts (top-left → top-right → bottom-left →
 * bottom-right) in three phases: body/bars/subscripts, shirorekha, then above-headline marks.
 * Vowel signs: the consonant first, then the sign. Primers disagree on ि (some write it first);
 * Gujarati, which writes the same ि, puts the consonant first in 33 of 34 barakhadi rows (KanoAI
 * templates, via the script-ductus project). Sign shapes from HP Labs LipiTk Devanagari traces:
 * ु one stroke turning clockwise (79/83), े one stroke from upper left to lower right (162/165).
 */
export const DEVANAGARI_GUIDE = `
Order
- Write the akṣara in Z-order for separate parts: top-left → top-right → bottom-left → bottom-right.
  Do not chop a single continuous letter body just to follow Z-order.
- Phase 1 (body & below): draw the base letter or conjunct, its vertical bar(s),
  any subscript parts below it (्र, ु, ू, ृ, ्, ़), and stemmed vowel signs (ा, ि, ी).
- Phase 2 (shirorekha / headline): draw left → right after Phase 1.
  Draw ONLY the headline segment(s) actually present in the glyph — many letters have a broken
  or partial headline (अ, आ, ओ, औ, थ, ध, भ, श, क्ष); never bridge across a gap.
  ॐ and digits (०–९) have no headline.
  If the admin wants the headline first, do that for the rest of the chat.
- Phase 3 (above & far right): marks sitting above the headline (ई's top hook, े, ै, top flags
  of ो/ौ, र् repha, ं, ँ) left → right, then visarga (ः) on the far right.

Vertical bars
- Right-bar letters (ख ग घ च ज झ ञ ण त थ ध न प ब भ म य ल व श ष स, अ आ, क्ष त्र ज्ञ):
  draw the left body first, then the right vertical bar (top → bottom).
- Center-bar letters (क, फ):
  draw the center vertical bar first (top → bottom), then the crossing body left → right.
- Hanging / no-full-bar letters (ङ छ ट ठ ड ढ द ह, इ ई उ ऊ, र):
  start at the short top neck (top → bottom) and flow straight into the body in one stroke.

Conjuncts
- Horizontal conjuncts (स्त, क्त, न्त, क्ष, ज्ञ, श्र): reading order — left half-letter first,
  then the right letter.
- Stacked / vertical conjuncts (ट्ट, द्द, द्ध, द्व, द्य, ह्म): Z-order — top letter first,
  then the lower or nested letter.
- Subscript rakāra (्र): after the consonant's body and bar, slant top-right → bottom-left
  from the stem (for ट्र/ड्र, draw the inverted-V legs below: left leg then right leg).

Vowel signs (mātrā) & marks
- The base comes first: the whole consonant or conjunct, then its vowel sign.
- This holds even for ि, which stands on the left: write the consonant, then go back for ि.
  Some writers put ि first; if the admin does, follow that for the rest of the chat.
- ा: vertical bar on the right, top → bottom.
- ि: left vertical stem top → bottom, then the top arch left → right over to the consonant.
- ी: one stroke — start at the left end of the arch, go round over the top to the right,
  then straight down the right stem.
- ु: one stroke turning clockwise below the letter.
- ू: one stroke starting at the small loop on the left (anticlockwise) and sweeping down-right.
- ृ: one C-curve below the letter, top → bottom.
- े / ै: on top of the headline, drawn after it, upper-left → lower-right
  (for ै, left flag first, then right flag).
- ो / ौ: the bar (ा) in Phase 1, the headline in Phase 2, then the flag(s) on top in Phase 3.
- ् (halanta): slants top-left → bottom-right below the letter (opposite slant from ्र).
- ़ (nukta): dot right after the letter it belongs to.
- Last of all: reph (र्) on top (curving left-and-down onto the headline), anusvāra (ं),
  candrabindu (ँ: crescent left → right, then dot), then visarga (ः: top dot, then bottom dot).

Strokes, loops & knots
- The body of a letter is usually ONE continuous stroke, with every loop and curl in it.
  Lift only where a hand lifts: before a right vertical bar, before inner slashes (ब, ष),
  and before the headline.
  A short connector between the body and the bar is part of the body stroke, not a stroke of its own.
- Loop direction: loops and curls in Devanagari turn CLOCKWISE by default (up the left, over the
  top, down the right — e.g. श, थ, ध, भ, उ, अ, the upper loop of क्ष, the inner loop of ज्ञ,
  the bottom curl of इ and झ, and ु). Only turn anticlockwise where the stroke naturally flows
  into it without reversing (क's left loop crossing into its right tail, the lower knot of क्ष,
  द's bottom loop arriving from the left going right → up → top → left → down the tail,
  म's lower corner loop turning right into the arm, and ू).
- Preserve full curved bodies at junctions: never skip part of a curve or replace it with a line
  drawn backwards from the vertical bar (e.g. in अ, complete the entire ३-curve including its
  inward middle cusp first, then draw the horizontal bridge left → right into the bar).
- Starting-curl knots (at a stroke start, e.g. न, र, ख, थ, ध): put the knot first in the path
  ("K1", then the start node) to start with a small loop.
- Ending-curl knots (e.g. ग's left stem): draw top → bottom from the headline and end with the
  knot ("K1:cw" last in the path) so the bottom loop closes clockwise on the left side of the stem.
- Mid-stroke knots (filled-in loops a stroke passes through, e.g. म, भ, क्ष, द): draw as a small
  closed loop ("K1" mid-path, or "K1:cw" / "K1:ccw" to match the loop direction — e.g. "K1:ccw"
  for द's bottom loop).

Letters, symbols & digits
- अ / आ / ओ / औ: draw the full ३-shape in one continuous top-to-bottom stroke (upper curve
  clockwise into the inward middle cusp — never skip this cusp — then lower bowl clockwise),
  then the short horizontal bridge left → right from the cusp to the stem, then the vertical bar(s)
  top → bottom, then the partial headline over the bar(s) only (plus top flag(s) for ओ / औ).
- क: the center vertical bar top → bottom, then the loop from where it meets the bar, going
  up-left and anticlockwise round the belly, straight across the bar and over-and-down into the
  right tail, then the headline.
- फ: the center vertical bar top → bottom, then the left cup sweeping straight across the bar
  into the right tail (or left cup → bar → right tail), then the headline.
- ख: the outer left-to-bottom curve (passing through its lower knot as a small loop), then the
  inner व-loop, then the right vertical bar, then the headline.
- ब / ष: the left oval or cup, then the right vertical bar (top → bottom), then the inner
  diagonal slash (top-left → bottom-right), then the headline.
- झ: the इ-shape on the left in one continuous stroke, then the short horizontal bridge
  left → right, then the right vertical bar, then the headline.
- ऋ: the left upper and lower arms, then the vertical stem (top → bottom), then the right-side
  loop and hook, then the headline.
- क्ष: the body in one stroke: from where it meets the bar go left, cross the neck straight
  into the upper loop (up its left side, over the top, down its right side — clockwise), cross
  the neck straight again, sweep down and round the belly, make the small anticlockwise loop in
  the lower knot, and finish with the tail. Then the vertical bar, then the partial headline.
- त्र: the upper-left curved arm, then the lower-left diagonal leg, then the right vertical bar
  (top → bottom), then the headline.
- ज्ञ: the left body (from the top horizontal arm going left, curving down-round into the belly,
  turning clockwise around the small lower loop and out the tail), then the right vertical bar,
  then the headline.
- ॐ: left ३-curve in one stroke, then the right horizontal-and-tail curve, then the candrabindu
  arc (left → right), then the dot (no headline).
- ळ: left curved bowl, then the right downward arch/tail, then the headline.
- Digits (०–९): no headline; mostly one continuous top-to-bottom stroke (० anticlockwise from top).
`;
