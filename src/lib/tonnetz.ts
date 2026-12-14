// src/lib/tonnetz.ts
//
// Neo-Riemannian Tonnetz on a skewed triangular lattice.
//
//   i axis (→)  : perfect fifths   (+7 semitones)
//   j axis (↗)  : major thirds     (+4 semitones)
//   (i+1, j-1)  : minor thirds (↘) (+3 semitones)
//
// Lattice coordinates drive geometry and pitch class. Spelling is contextual:
// nodes are spelled from the active key, and triads are spelled from their
// own root (so E major is always E–G♯–B, even in a flat key).

import {
  LETTERS,
  LETTER_TO_PC,
  formatNoteText,
  type Acc,
  type Letter,
  type SpelledNote,
  type SpelledScale,
} from "./music";
import type { ChordFocus, ChordTone } from "./harmony";

export type LatticePoint = { i: number; j: number };
export type TriadQuality = "major" | "minor";
/** A triad is identified by the lattice coordinates of its root node. */
export type Triad = { i: number; j: number; quality: TriadQuality };
export type Transform = "P" | "L" | "R";
export type NoteSpeller = (pc: number) => SpelledNote;

export const TRANSFORMS: Transform[] = ["P", "L", "R"];

export const TRANSFORM_INFO: Record<
  Transform,
  { name: string; keeps: string; summary: string }
> = {
  P: {
    name: "Parallel",
    keeps: "root + fifth",
    summary: "Same root, flip the quality. The third moves a half step.",
  },
  L: {
    name: "Leading-tone exchange",
    keeps: "the minor third",
    summary:
      "Major: the root drops a half step. Minor: the fifth rises a half step.",
  },
  R: {
    name: "Relative",
    keeps: "the major third",
    summary:
      "Major: the fifth rises a whole step. Minor: the root drops a whole step.",
  },
};

export const TONNETZ_FOCUS_PREFIX = "tonnetz-";

const mod = (n: number, m: number) => ((n % m) + m) % m;

export function pcAt(p: LatticePoint): number {
  return mod(7 * p.i + 4 * p.j, 12);
}

// ---- Spelling ---------------------------------------------------------------
// Line of fifths: … F♭ C♭ G♭ D♭ A♭ E♭ B♭ F C G D A E B F♯ C♯ … with C = 0.

const LOF_LETTERS: Letter[] = ["F", "C", "G", "D", "A", "E", "B"];

export function lineOfFifths(note: SpelledNote): number {
  return LOF_LETTERS.indexOf(note.letter) - 1 + 7 * note.acc;
}

/** Spell a line-of-fifths position, folding by 12 if it would need a double accidental. */
export function noteFromLof(lof: number): SpelledNote {
  let pos = lof;
  while (pos > 12) pos -= 12;
  while (pos < -8) pos += 12;
  const letter = LOF_LETTERS[mod(pos + 1, 7)];
  const acc = Math.floor((pos + 1) / 7) as Acc;
  return { letter, acc, pc: mod(LETTER_TO_PC[letter] + acc, 12), text: formatNoteText(letter, acc) };
}

const accCount = (lof: number) => Math.abs(Math.floor((lof + 1) / 7));

/**
 * The spelling of `pc` whose line-of-fifths position is closest to `center`.
 * Ties go to the plainer spelling (B over C♭), then to the flat side (A♭ over G♯).
 */
export function spellNear(pc: number, center: number): SpelledNote {
  const base = mod(7 * pc, 12); // lof ≡ 7·pc (mod 12)
  let best = base;
  for (const cand of [base - 24, base - 12, base, base + 12, base + 24]) {
    const d = Math.abs(cand - center);
    const bd = Math.abs(best - center);
    if (d < bd) best = cand;
    else if (d === bd) {
      const plainer = accCount(cand) - accCount(best);
      if (plainer < 0 || (plainer === 0 && cand < best)) best = cand;
    }
  }
  return noteFromLof(best);
}

// Letter steps above the tonic for each chromatic interval:
// 1 ♭2 2 ♭3 3 4 ♯4 5 ♭6 6 ♭7 7 — the conventional chromatic spelling in a key.
const CHROMATIC_LETTER_STEPS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];

/**
 * Node speller for a key context: scale tones use the scale's own spelling;
 * other notes are spelled as ♭2 ♭3 ♯4 ♭6 ♭7 or natural degrees from the tonic
 * (so A minor gets G♯ and C♯, E major gets F and D).
 */
export function makeSpeller(scale: SpelledScale | null): NoteSpeller {
  const tonic = scale?.root ?? { letter: "C", acc: 0, pc: 0, text: "C" };
  const byPc = new Map<number, SpelledNote>();
  scale?.degrees.forEach(({ note }) => {
    if (!byPc.has(note.pc)) byPc.set(note.pc, note);
  });
  return (pc) => {
    const known = byPc.get(pc);
    if (known) return known;
    const semis = mod(pc - tonic.pc, 12);
    return spellAbove(tonic, CHROMATIC_LETTER_STEPS[semis], semis);
  };
}

/** Spell the note `letterSteps` letters and `semitones` above `root`. */
export function spellAbove(root: SpelledNote, letterSteps: number, semitones: number): SpelledNote {
  const letter = LETTERS[mod(LETTERS.indexOf(root.letter) + letterSteps, 7)];
  const pc = mod(root.pc + semitones, 12);
  const acc = mod(pc - LETTER_TO_PC[letter] + 6, 12) - 6;
  if (acc >= -1 && acc <= 1) {
    return { letter, acc: acc as Acc, pc, text: formatNoteText(letter, acc as Acc) };
  }
  return spellNear(pc, lineOfFifths(root));
}

/** Conventional key-signature spelling (max 6 sharps / 6 flats, F♯ over G♭). */
export function keyRootSpelling(pc: number, scaleId: "major" | "natural_minor"): SpelledNote {
  // Major keys D♭ … F♯ (−5 … +6); minor keys B♭m … D♯m (−2 … +9).
  return spellNear(pc, scaleId === "major" ? 0.5 : 3.5);
}

/** Lattice nodes of a triad, in root / third / fifth order. */
export function triadNodes(t: Triad): [LatticePoint, LatticePoint, LatticePoint] {
  const root = { i: t.i, j: t.j };
  const fifth = { i: t.i + 1, j: t.j };
  const third = t.quality === "major" ? { i: t.i, j: t.j + 1 } : { i: t.i + 1, j: t.j - 1 };
  return [root, third, fifth];
}

export function applyTransform(t: Triad, op: Transform): Triad {
  if (t.quality === "major") {
    if (op === "P") return { i: t.i, j: t.j, quality: "minor" };
    if (op === "L") return { i: t.i, j: t.j + 1, quality: "minor" };
    return { i: t.i - 1, j: t.j + 1, quality: "minor" };
  }
  if (op === "P") return { i: t.i, j: t.j, quality: "major" };
  if (op === "L") return { i: t.i, j: t.j - 1, quality: "major" };
  return { i: t.i + 1, j: t.j - 1, quality: "major" };
}

export function sameTriad(a: Triad, b: Triad): boolean {
  return a.i === b.i && a.j === b.j && a.quality === b.quality;
}

/** Which single transform (if any) takes `from` to `to` on the lattice. */
export function transformBetween(from: Triad, to: Triad): Transform | null {
  return TRANSFORMS.find((op) => sameTriad(applyTransform(from, op), to)) ?? null;
}

export function triadKey(t: Triad): string {
  return `${t.quality}:${t.i}:${t.j}`;
}

/** Same chord (by pitch-class content), regardless of where on the lattice it sits. */
export function triadPcKey(t: Triad): string {
  return `${t.quality}:${pcAt(t)}`;
}

export type SpelledTriad = {
  triad: Triad;
  root: SpelledNote;
  third: SpelledNote;
  fifth: SpelledNote;
  symbol: string; // "C", "Am"
  name: string; // "C major", "A minor"
};

export function spellTriadFrom(t: Triad, root: SpelledNote): SpelledTriad {
  const third = spellAbove(root, 2, t.quality === "major" ? 4 : 3);
  const fifth = spellAbove(root, 4, 7);
  const symbol = `${root.text}${t.quality === "minor" ? "m" : ""}`;
  return { triad: t, root, third, fifth, symbol, name: `${root.text} ${t.quality}` };
}

// Comfortable chord-root spellings on the line of fifths:
// major G♭ … C♯, minor A♭m … A♯m (no F♭ major or G♭ minor).
const ROOT_RANGE: Record<TriadQuality, [number, number]> = {
  major: [-6, 7],
  minor: [-4, 10],
};

function comfortableRoot(quality: TriadQuality, root: SpelledNote): SpelledNote {
  const [lo, hi] = ROOT_RANGE[quality];
  let lof = lineOfFifths(root);
  if (lof >= lo && lof <= hi) return root;
  while (lof < lo) lof += 12;
  while (lof > hi) lof -= 12;
  return noteFromLof(lof);
}

/** Spell a triad with its root taken from a key-context speller. */
export function spellTriad(t: Triad, speller: NoteSpeller): SpelledTriad {
  return spellTriadFrom(t, comfortableRoot(t.quality, speller(pcAt(t))));
}

/**
 * Spell a chord reached by a move from `from`, keeping common tones' spelling
 * where possible (Fm → D♭, not C♯), but folding enharmonically once that
 * would land on an awkward root (A♭m → E, not F♭).
 */
export function spellFrom(from: SpelledTriad, to: Triad): SpelledTriad {
  const near = spellNear(pcAt(to), lineOfFifths(from.root));
  return spellTriadFrom(to, comfortableRoot(to.quality, near));
}

export function chordTonesFor(spelled: SpelledTriad): ChordTone[] {
  return [
    { pc: spelled.root.pc, text: spelled.root.text, degree: "1" },
    { pc: spelled.third.pc, text: spelled.third.text, degree: "3" },
    { pc: spelled.fifth.pc, text: spelled.fifth.text, degree: "5" },
  ];
}

export function toAsciiNote(text: string): string {
  return text.replace("♭", "b").replace("♯", "#");
}

export function chordFocusFor(spelled: SpelledTriad): ChordFocus {
  const rootId = toAsciiNote(spelled.root.text);
  return {
    id: `${TONNETZ_FOCUS_PREFIX}${spelled.triad.quality}-${rootId}`,
    keyId: rootId,
    mode: spelled.triad.quality,
    kind: "triad",
    label: spelled.symbol,
    tones: chordTonesFor(spelled),
  };
}

export function isTonnetzFocus(focus: ChordFocus | null): boolean {
  return Boolean(focus?.id.startsWith(TONNETZ_FOCUS_PREFIX));
}

export type VoiceMotion = {
  from: SpelledNote;
  to: SpelledNote;
  semitones: number; // signed, smallest motion (-6..6)
  kept: SpelledNote[];
};

/** The one voice that moves between two triads that share an edge. */
export function voiceMotion(from: SpelledTriad, to: SpelledTriad): VoiceMotion | null {
  const fromNotes = [from.root, from.third, from.fifth];
  const toNotes = [to.root, to.third, to.fifth];
  const toPcs = new Set(toNotes.map((n) => n.pc));
  const fromPcs = new Set(fromNotes.map((n) => n.pc));
  const leaving = fromNotes.filter((n) => !toPcs.has(n.pc));
  const arriving = toNotes.filter((n) => !fromPcs.has(n.pc));
  if (leaving.length !== 1 || arriving.length !== 1) return null;
  const semitones = mod(arriving[0].pc - leaving[0].pc + 6, 12) - 6;
  return {
    from: leaving[0],
    to: arriving[0],
    semitones,
    kept: fromNotes.filter((n) => toPcs.has(n.pc)),
  };
}

export function describeMotion(semitones: number): string {
  const size = Math.abs(semitones);
  const step = size === 1 ? "half step" : size === 2 ? "whole step" : `${size} semitones`;
  return `${semitones < 0 ? "down" : "up"} a ${step}`;
}

export type KeyMembership = {
  root: SpelledNote;
  scaleId: "major" | "natural_minor";
  roman: string;
};

/** Major and natural-minor keys whose diatonic triads include this chord. */
export function keysContaining(t: Triad): KeyMembership[] {
  const r = pcAt(t);
  const key = (offset: number, scaleId: KeyMembership["scaleId"], roman: string) => ({
    root: keyRootSpelling(mod(r + offset, 12), scaleId),
    scaleId,
    roman,
  });
  if (t.quality === "major") {
    return [
      key(0, "major", "I"),
      key(7, "major", "IV"),
      key(-7, "major", "V"),
      key(-3, "natural_minor", "III"),
      key(4, "natural_minor", "VI"),
      key(2, "natural_minor", "VII"),
    ];
  }
  return [
    key(0, "natural_minor", "i"),
    key(7, "natural_minor", "iv"),
    key(-7, "natural_minor", "v"),
    key(-2, "major", "ii"),
    key(-4, "major", "iii"),
    key(3, "major", "vi"),
  ];
}

// ---- Geometry -------------------------------------------------------------

export const NODE_SPACING = 78;
export const ROW_HEIGHT = (NODE_SPACING * Math.sqrt(3)) / 2;

export function nodePosition(p: LatticePoint): { x: number; y: number } {
  return { x: p.i * NODE_SPACING + (p.j * NODE_SPACING) / 2, y: -p.j * ROW_HEIGHT };
}

export function triadCentroid(t: Triad): { x: number; y: number } {
  const pts = triadNodes(t).map(nodePosition);
  return {
    x: (pts[0].x + pts[1].x + pts[2].x) / 3,
    y: (pts[0].y + pts[1].y + pts[2].y) / 3,
  };
}

/** Nearest lattice node to a world-space point. */
export function nearestNode(x: number, y: number): LatticePoint {
  const j = Math.round(-y / ROW_HEIGHT);
  const i = Math.round((x - (j * NODE_SPACING) / 2) / NODE_SPACING);
  return { i, j };
}

/** Recurring progressions that trace recognisable paths on the lattice. */
export const PATTERNS: Array<{
  id: string;
  label: string;
  ops: Transform[];
  description: string;
}> = [
  {
    id: "lr",
    label: "L·R walk",
    ops: ["L", "R", "L", "R", "L", "R", "L", "R"],
    description:
      "Alternating L and R climbs by fifths (C → Em → G → Bm → D …): the circle of fifths, laid out as a straight strip.",
  },
  {
    id: "rl",
    label: "R·L walk",
    ops: ["R", "L", "R", "L", "R", "L", "R", "L"],
    description:
      "The reverse direction: falls by fifths (C → Am → F → Dm → B♭ …), the classic ii–V–I gravity.",
  },
  {
    id: "pl",
    label: "Hexatonic (P·L)",
    ops: ["P", "L", "P", "L", "P", "L"],
    description:
      "Alternating P and L spins around a single column and returns home after six chords (C → Cm → A♭ → A♭m → E → Em → C). Chromatic-mediant, film-score territory.",
  },
  {
    id: "pr",
    label: "Octatonic (P·R)",
    ops: ["P", "R", "P", "R", "P", "R", "P", "R"],
    description:
      "Alternating P and R moves by minor thirds (C → Cm → E♭ → E♭m → G♭ …) and closes after eight chords. Every note belongs to one diminished scale.",
  },
];
