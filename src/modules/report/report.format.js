import bidiFactory from "bidi-js";

const bidi = bidiFactory();
const ARABIC = /[\u0600-\u06FF]/;

/** 123456789 -> "1,234,567.89" (integer arithmetic only) */
export const money = (minor) => {
  const neg = minor < 0;
  const abs = Math.abs(minor ?? 0);
  const whole = String(Math.trunc(abs / 100)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ",",
  );
  return `${neg ? "-" : ""}${whole}.${String(abs % 100).padStart(2, "0")}`;
};

export const rate = (bps) =>
  `${Math.trunc((bps ?? 0) / 100)}.${String((bps ?? 0) % 100).padStart(2, "0")}`;

/**
 * Splits a string into directional runs and returns them in VISUAL left-to-right order for an RTL paragraph.
 * pdfkit/fontkit already shapes Arabic letters (joining forms) and orders glyphs inside a single run, so each
 * run is later drawn separately; this only fixes the order of Arabic words relative to numbers/Latin text.
 */
export const visualRuns = (text) => {
  const s = String(text ?? "");
  if (!ARABIC.test(s)) return [{ text: s, rtl: false }];
  const { levels } = bidi.getEmbeddingLevels(s, "rtl");
  const runs = [];
  for (let i = 0; i < s.length; i++) {
    const rtl = levels[i] % 2 === 1;
    const last = runs[runs.length - 1];
    if (last && last.rtl === rtl) last.text += s[i];
    else runs.push({ text: s[i], rtl });
  }
  return runs.reverse();
};

export const hasArabic = (s) => ARABIC.test(String(s ?? ""));
