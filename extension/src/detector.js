/*
 * Address detector.
 *
 * Pure text -> matches. No DOM access, so it can run in the content script and
 * in Node (see /test). Heuristic by design: it favours precision (a street
 * name plus a house number) over recall, because a false-positive button on a
 * random sentence is more annoying than a missed address.
 *
 * Supported shapes:
 *   1. "<number> <Name> <StreetType>[, City[, ST] [ZIP]]"   US/UK/AU/CA style
 *   2. "<StreetType> <Name>[,] <number>[, postal City]"     PT/ES/IT style
 *   3. "<number> <Rue|Avenue|...> <Name>[, postal City]"    FR/BE style
 *   4. "<Name><straße|weg|straat...> <number>[, postal City]" DE/AT/CH/NL style
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MapPreviewDetector = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MAX_TEXT_LENGTH = 5000;
  const MIN_MATCH_LENGTH = 6;

  // ---- building blocks ----------------------------------------------------

  // Accept "Street" and "STREET" (but not "street": real addresses are
  // capitalised, and requiring it removes a lot of prose false positives).
  const caseVariants = (words) =>
    [...new Set(words.flatMap((w) => [w, w.toUpperCase()]))]
      .sort((a, b) => b.length - a.length)
      .join("|");

  const WORD_CHARS = "[\\p{L}'’.-]";
  const CAP_WORD = `\\p{Lu}${WORD_CHARS}*`;
  const ORDINAL = "\\d{1,3}(?:st|nd|rd|th)";
  const NOT_PRECEDED = "(?<![\\p{L}\\d])";

  const EN_TYPES = caseVariants([
    "Street", "St", "Avenue", "Ave", "Road", "Rd", "Boulevard", "Blvd",
    "Lane", "Ln", "Drive", "Dr", "Court", "Ct", "Way", "Place", "Pl",
    "Square", "Sq", "Terrace", "Ter", "Parkway", "Pkwy", "Highway", "Hwy",
    "Circle", "Cir", "Trail", "Close", "Crescent", "Cres", "Alley", "Plaza",
    "Row", "Gardens", "Grove", "Mews",
  ]);
  const EN_NAME_WORD = `(?:${CAP_WORD}|${ORDINAL})`;
  const EN_UNIT =
    "(?:(?:Apt|Apartment|Suite|Ste|Unit|Floor|Fl|Room|Rm|Bldg|Building)\\.?\\s*#?[\\w-]+|#\\s*[\\w-]+)";
  const UK_POSTCODE = "[A-Z]{1,2}\\d[A-Z\\d]?\\s?\\d[A-Z]{2}";
  const US_ZIP = "\\d{5}(?:-\\d{4})?";
  // City words must end on a word boundary (so "NW1" is not eaten as "NW")
  // and cannot contain "." (so we never run into the next sentence). The
  // "St."/"Mt."/"Ft." prefix is the one exception.
  const CITY_WORD = "\\p{Lu}[\\p{L}'’-]*(?![\\p{L}\\d])";
  const EN_CITY = `(?:(?:St|Mt|Ft)\\.\\s+)?${CITY_WORD}(?:\\s+${CITY_WORD}){0,3}`;

  const CONNECTORS =
    "(?:d[aeo]s?|del|della|di|du|des|la|le|el|los|las|y|e|van|von|der|den)";
  // Name word for the European patterns: capitalised word, a small number
  // that is part of the name ("Rua 25 de Abril" -- only when a connector
  // follows, otherwise it is the house number), or a lowercase connector
  // followed by a capital.
  const EU_NAME_WORD =
    `(?:${CAP_WORD}|\\d{1,2}(?:º|ª|\\.º)?(?=\\s+${CONNECTORS}\\s+\\p{Lu})|${CONNECTORS}(?=\\s+\\p{Lu}))`;
  const EU_CITY =
    "\\p{Lu}[\\p{L}'’-]+(?:[ -](?:(?:de|do|da|dos|das|del|la|le|sur|am|an|im|upon|on)\\s+)?\\p{Lu}[\\p{L}'’-]+){0,2}";
  const EU_POSTAL = "(?:\\d{4}-\\d{3}|\\d{4,5})";
  const EU_TAIL = `(?:,?\\s*${EU_POSTAL}\\s+${EU_CITY}|,\\s*${EU_CITY})?`;
  const HOUSE_NUMBER_LABEL = "(?:(?:n\\.?[ºo°]|N\\.?º|No\\.?|Nr\\.?|#)\\s*)?";

  const PREFIX_TYPES = caseVariants([
    "Rua", "Avenida", "Travessa", "Praça", "Largo", "Alameda", "Estrada",
    "Calçada", "Beco", "Calle", "Plaza", "Paseo", "Carrer", "Camino",
    "Via", "Viale", "Piazza", "Corso", "Vicolo",
  ]) + "|Av\\.?|Avda\\.?|Tv\\.?";

  const FR_TYPES = caseVariants([
    "Rue", "Avenue", "Boulevard", "Place", "Chemin", "Allée", "Impasse",
    "Quai", "Passage", "Cours", "Route",
  ]) + "|Bd\\.?";

  const DE_STREET =
    `\\p{Lu}[\\p{L}'’-]*(?:[\\s-]?(?:Straße|Strasse|Weg|Allee|Platz|Gasse)|` +
    "str(?:aße|asse)|weg|gasse|allee|platz|ufer|damm|chaussee|laan|straat|plein|gracht|steeg|singel|str\\.)";
  const DE_TAIL = `(?:,?\\s*(?:\\d{5}|\\d{4}\\s?[A-Z]{2})\\s+${EU_CITY}|,\\s*${EU_CITY})?`;

  // ---- patterns -----------------------------------------------------------

  const PATTERNS = [
    {
      id: "en",
      re: new RegExp(
        `${NOT_PRECEDED}\\d{1,5}[A-Za-z]?(?:-\\d{1,5})?\\s+${EN_NAME_WORD}(?:\\s+${EN_NAME_WORD}){0,4}\\s+(?:${EN_TYPES})\\b\\.?` +
          "(?:\\s+(?:NE|NW|SE|SW|N|S|E|W)\\b\\.?)?" +
          `(?:,?\\s+${EN_UNIT})?` +
          `(?:,\\s*${EN_CITY}(?:,?\\s+(?:[A-Z]{2}\\b|${UK_POSTCODE}))?(?:,?\\s+${US_ZIP})?` +
          `|,?\\s+[A-Z]{2}\\s+${US_ZIP})?`,
        "gu"
      ),
    },
    {
      id: "prefix-type",
      re: new RegExp(
        `${NOT_PRECEDED}(?:${PREFIX_TYPES})\\s+${EU_NAME_WORD}(?:\\s+${EU_NAME_WORD}){0,5},?\\s*${HOUSE_NUMBER_LABEL}\\d{1,5}[A-Za-z]?(?!\\d)${EU_TAIL}`,
        "gu"
      ),
    },
    {
      id: "fr",
      re: new RegExp(
        `${NOT_PRECEDED}\\d{1,4}(?:\\s?(?:bis|ter))?,?\\s+(?:${FR_TYPES})\\s+${EU_NAME_WORD}(?:\\s+${EU_NAME_WORD}){0,5}${EU_TAIL}`,
        "gu"
      ),
    },
    {
      id: "de",
      re: new RegExp(
        `${NOT_PRECEDED}${DE_STREET}\\s*,?\\s*\\d{1,4}[A-Za-z]?(?![\\p{L}\\d])${DE_TAIL}`,
        "gu"
      ),
    },
  ];

  // ---- helpers ------------------------------------------------------------

  const TRAILING_JUNK = /[\s.,;:'’-]+$/;
  const YEAR = /^(?:19|20)\d{2}$/;

  function normalize(text) {
    return text.replace(/\s+/g, " ").trim();
  }

  /**
   * Find addresses in a string.
   * @param {string} text
   * @returns {{start:number,end:number,text:string}[]} non-overlapping, sorted
   */
  function findAddresses(text) {
    if (!text || text.length < MIN_MATCH_LENGTH || text.length > MAX_TEXT_LENGTH) {
      return [];
    }
    // Every supported shape contains a digit; cheap early exit for most text.
    if (!/\d/.test(text)) return [];

    const candidates = [];
    for (const { id, re } of PATTERNS) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        let raw = m[0];
        const trimmed = raw.replace(TRAILING_JUNK, "");
        if (trimmed.length < MIN_MATCH_LENGTH) continue;
        raw = trimmed;

        // "2024 Annual Road" is far more likely prose than an address.
        if (id === "en") {
          const house = raw.match(/^\d+/)[0];
          if (YEAR.test(house) && !/[,]/.test(raw)) continue;
        }

        candidates.push({ start: m.index, end: m.index + raw.length, text: normalize(raw) });
      }
    }

    // Prefer earlier, then longer; drop anything overlapping a chosen match.
    candidates.sort((a, b) => a.start - b.start || b.end - a.end);
    const result = [];
    let lastEnd = -1;
    for (const c of candidates) {
      if (c.start >= lastEnd) {
        result.push(c);
        lastEnd = c.end;
      }
    }
    return result;
  }

  return { findAddresses, normalize };
});
