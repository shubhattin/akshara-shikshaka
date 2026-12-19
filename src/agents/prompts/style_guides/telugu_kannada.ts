/**
 * Telugu and Kannada: round letters built from loops and bowls, with a top mark
 * (talakaṭṭu in Telugu, talekaṭṭu in Kannada).
 * Vowel signs: the consonant or conjunct first, then the sign. Telugu sign shapes from HP Labs
 * LipiTk Telugu native-writer traces (as tallied by the coding-adventures script-ductus project):
 * ి one stroke from the lower left, anticlockwise (201/205); ు one stroke from the left (403/405);
 * ే two strokes, the ె part first (159/163); ొ / ో one stroke with a clockwise loop.
 */
export const TELUGU_KANNADA_GUIDE = `
Order
- Round letters start at their small inner loop:
  go round it and carry on into the big bowl in one stroke;
  lift the pen at the top of a lobe and start the next stroke there.
- Loop direction:
  round spiral/closed-bowl letters (అ / ಅ, ఆ / ಆ, ఒ / ಒ, బ / ಬ, ర / ರ) turn clockwise from their inner loop;
  U-bowl letters (ప / ಪ, వ / ವ, మ / ಮ, య / ಯ, స / ಸ) start at their small top-left circle/curl
  and sweep down-left, across the bottom and up the right (anticlockwise).
- ಅ / అ: stroke 1 the small loop clockwise into the bowl, up to the top of the right lobe;
  stroke 2 from that top down the hook into the bar.
- Aspirated (mahāprāṇa) letters with a small vertical dash under the bottom center
  (ఖ ఘ ఛ ఝ ఠ ఢ థ ధ ఫ భ / ಖ ಘ ಛ ಝ ಠ ಢ ಥ ಧ ಫ ಭ):
  draw the dash as its own short top → bottom stroke after the body bowl — never backtrack into it.
- The top mark (Telugu talakaṭṭu tick; Kannada talekaṭṭu flatter horizontal cap) comes after the body.
  Halanta / virāma (్ / ್) replaces it on top, drawn after the body.

Vowel signs (guṇintam / kāgunita)
- The base comes first: the whole consonant or conjunct, with any subscript consonants below it
  (vattu / ottu, drawn top → bottom), then its vowel sign.
- Many signs take the place of the talakaṭṭu / talekaṭṭu (కి కె కొ, ಕಿ ಕೆ ಕೊ …):
  draw no top tick/cap then; draw the sign in its place, after the body.
- Then the parts on the right (ా ు ూ, ಾ ು ೂ, Kannada dīrgha ೕ of ಕೇ / ಕೋ, Kannada arkāvattu ರ್),
  then the parts below (ృ / ೃ, the ౖ of ై / ೈ).
- Anusvāra (ం / ಂ) and visarga (ః / ಃ: top dot, then bottom dot) last, on the right.
- Telugu signs, as native writers make them:
  ి one stroke, starting at its lower left and turning anticlockwise;
  ు one stroke, starting at the left;
  ే two strokes: the ె part first, then the hook;
  ొ / ో one stroke with a clockwise loop.
- Kannada signs:
  ಿ / ೀ arc over the top-right (left → right); ೆ / ೇ sweep up-left and over the top (add ೕ on the right for ೇ);
  ು / ೂ start on the left below/beside the body and sweep right; ೊ / ೋ combine the top-left curve with the right curl.

Strokes
- Keep each loop and the bowl it runs into in one stroke; never lift inside a loop.
- Fonts end many strokes in a round ball.
  Those knots (K…) at a stroke's end are ball ends, not loops:
  start or end the stroke there and add no loop, unless the admin asks for one.
`;
