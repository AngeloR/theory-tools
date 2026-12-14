import { describe, expect, test } from "bun:test";
import { SCALES, spellScale } from "./music";
import {
  PATTERNS,
  applyTransform,
  keysContaining,
  makeSpeller,
  pcAt,
  sameTriad,
  spellFrom,
  spellNear,
  spellTriad,
  transformBetween,
  triadNodes,
  voiceMotion,
  type Transform,
  type Triad,
} from "./tonnetz";

const scale = (id: string) => SCALES.find((s) => s.id === id)!;
const cMajor = makeSpeller(spellScale("C", scale("major")));
const C: Triad = { i: 0, j: 0, quality: "major" };
const tones = (t: Triad, speller = cMajor) => {
  const s = spellTriad(t, speller);
  return [s.root.text, s.third.text, s.fifth.text].join(" ");
};
const walk = (start: Triad, ops: Transform[]) =>
  ops.reduce<Triad[]>((path, op) => [...path, applyTransform(path[path.length - 1], op)], [start]);

describe("lattice", () => {
  test("axes are fifths (→), major thirds (↗) and minor thirds (↘)", () => {
    expect(pcAt({ i: 1, j: 0 })).toBe(7);
    expect(pcAt({ i: 0, j: 1 })).toBe(4);
    expect(pcAt({ i: 1, j: -1 })).toBe(3);
  });

  test("up-triangles are major triads, down-triangles are minor", () => {
    expect(triadNodes(C).map(pcAt)).toEqual([0, 4, 7]);
    expect(triadNodes({ i: 0, j: 0, quality: "minor" }).map(pcAt)).toEqual([0, 3, 7]);
  });
});

describe("P / L / R", () => {
  test("from C major", () => {
    expect(tones(applyTransform(C, "P"))).toBe("C E♭ G");
    expect(tones(applyTransform(C, "L"))).toBe("E G B");
    expect(tones(applyTransform(C, "R"))).toBe("A C E");
  });

  test("each transform is its own inverse", () => {
    const triads: Triad[] = [C, { i: 3, j: -2, quality: "minor" }];
    for (const t of triads) {
      for (const op of ["P", "L", "R"] as Transform[]) {
        expect(sameTriad(applyTransform(applyTransform(t, op), op), t)).toBe(true);
      }
    }
  });

  test("transformBetween identifies neighbours only", () => {
    expect(transformBetween(C, { i: -1, j: 1, quality: "minor" })).toBe("R");
    expect(transformBetween(C, { i: 1, j: 0, quality: "major" })).toBeNull();
  });

  test("exactly one voice moves, by a half or whole step", () => {
    const from = spellTriad(C, cMajor);
    const p = voiceMotion(from, spellTriad(applyTransform(C, "P"), cMajor))!;
    expect([p.from.text, p.to.text, p.semitones]).toEqual(["E", "E♭", -1]);
    const l = voiceMotion(from, spellTriad(applyTransform(C, "L"), cMajor))!;
    expect([l.from.text, l.to.text, l.semitones]).toEqual(["C", "B", -1]);
    const r = voiceMotion(from, spellTriad(applyTransform(C, "R"), cMajor))!;
    expect([r.from.text, r.to.text, r.semitones]).toEqual(["G", "A", 2]);
  });
});

describe("spelling", () => {
  test("triads are spelled from their own root, not the key", () => {
    expect(tones({ i: 0, j: 1, quality: "major" })).toBe("E G♯ B");
    expect(tones({ i: 0, j: -1, quality: "minor" })).toBe("A♭ C♭ E♭");
  });

  test("scale tones keep the key's spelling", () => {
    const fSharp = makeSpeller(spellScale("F#", scale("major")));
    expect(fSharp(5).text).toBe("E♯");
    const eFlat = makeSpeller(spellScale("Eb", scale("major")));
    expect(eFlat(8).text).toBe("A♭");
  });

  test("non-scale tones use conventional chromatic spelling from the tonic", () => {
    expect([1, 3, 6, 8, 10].map((pc) => cMajor(pc).text)).toEqual(["D♭", "E♭", "F♯", "A♭", "B♭"]);
    const eMajor = makeSpeller(spellScale("E", scale("major")));
    expect([5, 7, 10, 0, 2].map((pc) => eMajor(pc).text)).toEqual(["F", "G", "A♯", "C", "D"]);
  });

  test("minor keys get their raised 6th, 7th and Picardy 3rd as naturals", () => {
    const aMinor = makeSpeller(spellScale("A", scale("natural_minor")));
    expect([1, 6, 8].map((pc) => aMinor(pc).text)).toEqual(["C♯", "F♯", "G♯"]);
  });

  test("ties in spellNear prefer the plainer spelling", () => {
    expect(spellNear(11, -1).text).toBe("B");
  });

  test("key-spelled triangles avoid awkward roots", () => {
    const eFlat = makeSpeller(spellScale("Eb", scale("major")));
    const fSharpMinor: Triad = { i: 6, j: 0, quality: "minor" };
    expect(spellTriad(fSharpMinor, eFlat).symbol).toBe("F♯m");
  });
});

describe("keysContaining", () => {
  const names = (t: Triad) =>
    keysContaining(t).map(
      (k) => `${k.roman}:${k.root.text}${k.scaleId === "natural_minor" ? "m" : ""}`,
    );

  test("major triad", () => {
    expect(names(C)).toEqual(["I:C", "IV:G", "V:F", "III:Am", "VI:Em", "VII:Dm"]);
  });

  test("minor triad", () => {
    expect(names({ i: -1, j: 1, quality: "minor" })).toEqual([
      "i:Am",
      "iv:Em",
      "v:Dm",
      "ii:G",
      "iii:F",
      "vi:C",
    ]);
  });

  test("uses conventional key signatures", () => {
    // F♯ is IV of C♯ major, which is written with the D♭ major key signature.
    const fSharp: Triad = { i: 6, j: 0, quality: "major" };
    expect(names(fSharp).slice(0, 3)).toEqual(["I:F♯", "IV:D♭", "V:B"]);
  });
});

describe("patterns", () => {
  test("hexatonic and octatonic cycles return to the starting chord", () => {
    const hex = walk(C, PATTERNS.find((p) => p.id === "pl")!.ops);
    const last = hex[hex.length - 1];
    expect(last.quality).toBe("major");
    expect(pcAt(last)).toBe(0);
    const oct = walk(C, PATTERNS.find((p) => p.id === "pr")!.ops);
    expect(pcAt(oct[oct.length - 1])).toBe(0);
  });

  const spelledWalk = (start: Triad, ops: Transform[]) =>
    ops
      .reduce(
        (path, op) => {
          const prev = path[path.length - 1];
          return [...path, spellFrom(prev, applyTransform(prev.triad, op))];
        },
        [spellTriad(start, cMajor)],
      )
      .map((s) => s.symbol);

  test("moves keep common-tone spelling but avoid awkward roots", () => {
    const F: Triad = { i: -1, j: 0, quality: "major" };
    expect(spelledWalk(F, ["P", "L", "P", "L", "P", "L"])).toEqual([
      "F", "Fm", "D♭", "C♯m", "A", "Am", "F",
    ]);
    expect(spelledWalk(C, ["P", "L", "P", "L", "P", "L"])).toEqual([
      "C", "Cm", "A♭", "A♭m", "E", "Em", "C",
    ]);
    expect(spelledWalk(C, ["P", "R", "P", "R", "P", "R", "P", "R"])).toEqual([
      "C", "Cm", "E♭", "E♭m", "G♭", "F♯m", "A", "Am", "C",
    ]);
    expect(spelledWalk(C, ["R", "L", "R", "L", "R", "L", "R", "L"])).toEqual([
      "C", "Am", "F", "Dm", "B♭", "Gm", "E♭", "Cm", "A♭",
    ]);
  });

  test("L·R walk climbs by fifths", () => {
    const path = walk(C, ["L", "R", "L", "R"]);
    expect(path.map((t) => spellTriad(t, cMajor).symbol)).toEqual(["C", "Em", "G", "Bm", "D"]);
  });
});
