export interface CompanyCircleBadgeLayout {
  /** Normalized full company name for accessible labels and hover tooltips. */
  fullName: string;
  /** 1 or 2 compact, understandable lines sized to fit inside a 36x36 circle. */
  lines: string[];
  /** Computed SVG font size in 36x36 viewBox units preserving aspect ratio. */
  fontSize: number;
  /** Vertical spacing between centers of lines when 2 lines are rendered. */
  lineGap: number;
  /** True when the rendered text kept every word character intact. */
  isComplete: boolean;
}

const LEGAL_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "llc",
  "llp",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "co",
  "company",
  "pvt",
  "private",
  "gmbh",
  "plc",
  "sa",
  "ag",
]);

const NARROW_CHARS = new Set(["i", "l", "I", "j", "t", "f", "1", ".", ",", "'", "!"]);
const SLIM_CHARS = new Set(["r", "s", "c", "e", "z", "-", "/", ":"]);
const WIDE_UPPER = new Set(["A", "D", "G", "H", "N", "O", "Q", "U", "V", "X", "Y", "&"]);

const SINGLE_LINE_SAFE_WIDTH = 31.4;
const DOUBLE_LINE_SAFE_WIDTH = 29.8;
const MAX_FONT_SIZE = 10.0;
const MIN_READABLE_FONT_SIZE = 5.4;
const MAX_SINGLE_WORD_UNITS = 5.35;
const MAX_LINE_UNITS = DOUBLE_LINE_SAFE_WIDTH / MIN_READABLE_FONT_SIZE;

/**
 * Estimates relative horizontal advance width in Inter bold em units so glyphs
 * scale cleanly inside a fixed 36x36 circle without clipping or distortion.
 */
export function estimateTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    if (ch === " ") {
      units += 0.28;
    } else if (ch === "W" || ch === "M") {
      units += 0.88;
    } else if (ch === "m" || ch === "w") {
      units += 0.78;
    } else if (NARROW_CHARS.has(ch)) {
      units += 0.34;
    } else if (SLIM_CHARS.has(ch)) {
      units += 0.49;
    } else if (WIDE_UPPER.has(ch)) {
      units += 0.76;
    } else if (ch >= "A" && ch <= "Z") {
      units += 0.66;
    } else {
      units += 0.56;
    }
  }
  return units;
}

function stripTrailingLegalWords(words: string[]): string[] {
  const out = [...words];
  while (out.length > 1) {
    const cleaned = out[out.length - 1].toLowerCase().replace(/[.,]/g, "");
    if (!LEGAL_SUFFIXES.has(cleaned)) break;
    out.pop();
  }
  return out;
}

function truncateToMaxUnits(text: string, maxUnits: number): { text: string; truncated: boolean } {
  if (estimateTextUnits(text) <= maxUnits) {
    return { text, truncated: false };
  }
  const ellipsisUnits = 0.65;
  let acc = "";
  let currentUnits = 0;
  for (const ch of text) {
    const nextUnits = estimateTextUnits(ch);
    if (currentUnits + nextUnits + ellipsisUnits > maxUnits) {
      break;
    }
    acc += ch;
    currentUnits += nextUnits;
  }
  const trimmed = acc.trimEnd();
  return {
    text: `${trimmed || text.slice(0, 3)}…`,
    truncated: true,
  };
}

function splitLongSingleWord(word: string): { lines: string[]; truncated: boolean } {
  const units = estimateTextUnits(word);
  if (units <= MAX_SINGLE_WORD_UNITS) {
    return { lines: [word], truncated: false };
  }

  // Prefer natural internal punctuation (- or /) first.
  const delimMatch = word.match(/^([^-/]+[-/])(.+)$/);
  if (delimMatch && delimMatch[1].length >= 2 && delimMatch[2].length >= 2) {
    const l1 = truncateToMaxUnits(delimMatch[1], MAX_LINE_UNITS);
    const l2 = truncateToMaxUnits(delimMatch[2], MAX_LINE_UNITS);
    return { lines: [l1.text, l2.text], truncated: l1.truncated || l2.truncated };
  }

  // Prefer CamelCase boundary (e.g. CrowdStrike -> Crowd / Strike).
  const camelMatches = [...word.slice(1).matchAll(/[A-Z]/g)];
  if (camelMatches.length > 0) {
    const splitIdx = (camelMatches[0].index ?? 0) + 1;
    if (splitIdx >= 2 && word.length - splitIdx >= 2) {
      const l1 = truncateToMaxUnits(word.slice(0, splitIdx), MAX_LINE_UNITS);
      const l2 = truncateToMaxUnits(word.slice(splitIdx), MAX_LINE_UNITS);
      return { lines: [l1.text, l2.text], truncated: l1.truncated || l2.truncated };
    }
  }

  // Otherwise split balanced near width midpoint with a soft hyphen hint.
  const halfTarget = units / 2;
  let running = 0;
  let bestIdx = Math.floor(word.length / 2);
  let bestDiff = Infinity;
  for (let i = 3; i <= word.length - 3; i++) {
    running = estimateTextUnits(word.slice(0, i));
    const diff = Math.abs(running - halfTarget);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  const first = `${word.slice(0, bestIdx)}-`;
  const second = word.slice(bestIdx);
  const l1 = truncateToMaxUnits(first, MAX_LINE_UNITS);
  const l2 = truncateToMaxUnits(second, MAX_LINE_UNITS);
  return { lines: [l1.text, l2.text], truncated: l1.truncated || l2.truncated };
}

function packWordsIntoTwoLines(words: string[]): { lines: string[]; truncated: boolean } {
  if (words.length === 2) {
    const l1 = truncateToMaxUnits(words[0], MAX_LINE_UNITS);
    const l2 = truncateToMaxUnits(words[1], MAX_LINE_UNITS);
    return { lines: [l1.text, l2.text], truncated: l1.truncated || l2.truncated };
  }

  let bestLines = [words[0], words.slice(1).join(" ")];
  let bestMaxUnits = Infinity;
  for (let split = 1; split < words.length; split++) {
    const candidate1 = words.slice(0, split).join(" ");
    const candidate2 = words.slice(split).join(" ");
    const score = Math.max(estimateTextUnits(candidate1), estimateTextUnits(candidate2));
    if (score < bestMaxUnits) {
      bestMaxUnits = score;
      bestLines = [candidate1, candidate2];
    }
  }

  const l1 = truncateToMaxUnits(bestLines[0], MAX_LINE_UNITS);
  const l2 = truncateToMaxUnits(bestLines[1], MAX_LINE_UNITS);
  return { lines: [l1.text, l2.text], truncated: l1.truncated || l2.truncated };
}

/**
 * Formats any competitor/company name into 1 or 2 centered SVG lines sized to fit
 * cleanly inside a fixed 36x36 (`w-9 h-9`) circular icon container without clipping.
 */
export function formatCompanyBadgeLines(rawName: string | null | undefined): CompanyCircleBadgeLayout {
  const fullName = String(rawName || "").replace(/\s+/g, " ").trim();
  if (!fullName) {
    return {
      fullName: "Competitor",
      lines: ["PR"],
      fontSize: MAX_FONT_SIZE,
      lineGap: 0,
      isComplete: false,
    };
  }

  const rawWords = fullName.split(" ");
  const words = fullName.length > 13 ? stripTrailingLegalWords(rawWords) : rawWords;
  const strippedLegal = words.length < rawWords.length;

  let lines: string[];
  let truncated = false;

  if (words.length === 1) {
    const split = splitLongSingleWord(words[0]);
    lines = split.lines;
    truncated = split.truncated;
  } else {
    const packed = packWordsIntoTwoLines(words);
    lines = packed.lines;
    truncated = packed.truncated;
  }

  const lineUnits = lines.map((line) => Math.max(1.2, estimateTextUnits(line)));
  const maxUnits = Math.max(...lineUnits);
  const safeWidth = lines.length === 1 ? SINGLE_LINE_SAFE_WIDTH : DOUBLE_LINE_SAFE_WIDTH;
  const computedFontSize = Math.max(
    MIN_READABLE_FONT_SIZE,
    Math.min(MAX_FONT_SIZE, safeWidth / maxUnits)
  );
  const fontSize = Number(computedFontSize.toFixed(2));
  const lineGap = lines.length === 1 ? 0 : Number(Math.max(8.0, fontSize * 1.24).toFixed(2));

  return {
    fullName,
    lines,
    fontSize,
    lineGap,
    isComplete: !truncated && !strippedLegal,
  };
}
