import { useEffect, useMemo, useState } from "react";
import { SCALES, parseRoot, spellScale, type SpelledNote, type SpelledScale } from "../lib/music";
import {
  buildDiatonicChords,
  isDiatonic7Unique,
  type ChordFocus,
} from "../lib/harmony";
import {
  NODE_SPACING,
  PATTERNS,
  ROW_HEIGHT,
  TRANSFORMS,
  TRANSFORM_INFO,
  applyTransform,
  chordFocusFor,
  describeMotion,
  keysContaining,
  makeSpeller,
  nearestNode,
  nodePosition,
  pcAt,
  sameTriad,
  spellFrom,
  spellTriad,
  spellTriadFrom,
  toAsciiNote,
  transformBetween,
  triadCentroid,
  triadKey,
  triadNodes,
  triadPcKey,
  voiceMotion,
  type LatticePoint,
  type SpelledTriad,
  type Transform,
  type Triad,
} from "../lib/tonnetz";

const STORAGE_KEY = "guitar-tonnetz";
const SHOW_KEY_STORAGE_KEY = "guitar-tonnetz-show-key";
const VIEW_W = 760;
const VIEW_H = 470;
// Re-centre once the selected chord drifts outside this inner box.
const FOLLOW_X = VIEW_W / 2 - 130;
const FOLLOW_Y = VIEW_H / 2 - 95;
// Render this far past the viewport so a re-centring slide never shows gaps.
const RENDER_PAD = 360;
const MAX_HISTORY = 40;
const PATTERN_STEP_MS = 700;

type Step = { triad: Triad; via: Transform | null; root: SpelledNote };
type Point = { x: number; y: number };
type NavState = { history: Step[]; camera: Point };
type Playing = { patternId: string; step: number };

const nodeId = (p: LatticePoint) => `${p.i}:${p.j}`;
const last = <T,>(xs: T[]) => xs[xs.length - 1];

function followCamera(camera: Point, triad: Triad): Point {
  const c = triadCentroid(triad);
  const outside =
    Math.abs(c.x - camera.x) > FOLLOW_X || Math.abs(c.y - camera.y) > FOLLOW_Y;
  return outside ? c : camera;
}

function withHistory(prev: NavState, history: Step[]): NavState {
  if (history === prev.history) return prev;
  return { history, camera: followCamera(prev.camera, last(history).triad) };
}

const spellStep = (step: Step) => spellTriadFrom(step.triad, step.root);

function pushTriad(history: Step[], triad: Triad, root: SpelledNote): Step[] {
  const from = last(history).triad;
  if (sameTriad(from, triad)) return history;
  return [...history, { triad, via: transformBetween(from, triad), root }].slice(
    -MAX_HISTORY,
  );
}

function pushOp(history: Step[], op: Transform): Step[] {
  const prev = last(history);
  const next = spellFrom(spellStep(prev), applyTransform(prev.triad, op));
  return pushTriad(history, next.triad, next.root);
}

function popStep(history: Step[]): Step[] {
  return history.length > 1 ? history.slice(0, -1) : history;
}

function safeSpell(root: string, scaleId: string): SpelledScale | null {
  const scale = SCALES.find((s) => s.id === scaleId);
  if (!scale) return null;
  try {
    return spellScale(root, scale);
  } catch {
    return null;
  }
}

/** A lattice position for `pc` close to the origin. */
function homeTriad(spelled: SpelledScale | null): Triad {
  const pc = spelled?.root.pc ?? 0;
  const third = spelled?.scale.degrees.find((d) => d.number === 3);
  const quality = third?.alt === -1 ? "minor" : "major";
  let best: Triad = { i: 0, j: 0, quality };
  let bestDist = Infinity;
  for (let j = -1; j <= 1; j++) {
    for (let i = -6; i <= 6; i++) {
      if (pcAt({ i, j }) !== pc) continue;
      const { x, y } = nodePosition({ i, j });
      const dist = Math.hypot(x, y);
      if (dist < bestDist) {
        bestDist = dist;
        best = { i, j, quality };
      }
    }
  }
  return best;
}

function homeStep(spelled: SpelledScale | null): Step {
  const triad = homeTriad(spelled);
  return { triad, via: null, root: spelled?.root ?? makeSpeller(null)(pcAt(triad)) };
}

function loadStep(): Step | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (
      Number.isInteger(v?.i) &&
      Number.isInteger(v?.j) &&
      (v.quality === "major" || v.quality === "minor") &&
      typeof v.root === "string"
    ) {
      const triad: Triad = { i: v.i, j: v.j, quality: v.quality };
      const root = parseRoot(v.root);
      if (root.pc !== pcAt(triad)) return null;
      return { triad, via: null, root };
    }
  } catch {
    // ignore malformed storage
  }
  return null;
}

function trianglePoints(t: Triad): string {
  return triadNodes(t)
    .map(nodePosition)
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
}

function sharedEdgeMidpoint(a: Triad, b: Triad): Point | null {
  const bIds = new Set(triadNodes(b).map(nodeId));
  const shared = triadNodes(a).filter((p) => bIds.has(nodeId(p)));
  if (shared.length !== 2) return null;
  const [p, q] = shared.map(nodePosition);
  return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
}

function arrowLabel(semitones: number) {
  return semitones < 0 ? "↓" : "↑";
}

export function TonnetzTool({
  isActive,
  root,
  scaleId,
  onChordFocus,
  onScaleSelect,
}: {
  isActive: boolean;
  root: string;
  scaleId: string;
  onChordFocus: (focus: ChordFocus | null) => void;
  onScaleSelect: (rootText: string, scaleId: string) => void;
}) {
  const keyScale = useMemo(() => safeSpell(root, scaleId), [root, scaleId]);
  const speller = useMemo(() => makeSpeller(keyScale), [keyScale]);

  const [nav, setNav] = useState<NavState>(() => {
    const start = loadStep() ?? homeStep(keyScale);
    return { history: [start], camera: triadCentroid(start.triad) };
  });
  const [showKey, setShowKey] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem(SHOW_KEY_STORAGE_KEY) !== "false";
  });
  const [preview, setPreview] = useState<Transform | null>(null);
  const [playing, setPlaying] = useState<Playing | null>(null);
  const [hoverPattern, setHoverPattern] = useState<string | null>(null);

  const { history, camera } = nav;
  const currentStep = history[history.length - 1];
  const current = currentStep.triad;
  const spelledCurrent = useMemo(() => spellStep(currentStep), [currentStep]);

  // ---- Navigation -----------------------------------------------------------

  const navigate = (next: (history: Step[]) => Step[]) =>
    setNav((prev) => withHistory(prev, next(prev.history)));

  const applyOp = (op: Transform) => {
    setPlaying(null);
    navigate((h) => pushOp(h, op));
  };

  const selectTriad = (triad: Triad) => {
    setPlaying(null);
    const root = transformBetween(current, triad)
      ? spellFrom(spelledCurrent, triad).root
      : speller(pcAt(triad));
    navigate((h) => pushTriad(h, triad, root));
  };

  const goBack = () => {
    setPlaying(null);
    navigate(popStep);
  };

  const jumpToStep = (index: number) => {
    setPlaying(null);
    navigate((h) => (index < h.length - 1 ? h.slice(0, index + 1) : h));
  };

  const clearTrail = () => {
    setPlaying(null);
    navigate((h) => (h.length > 1 ? [{ ...last(h), via: null }] : h));
  };

  const recenter = () =>
    setNav((prev) => ({ ...prev, camera: triadCentroid(last(prev.history).triad) }));

  const goHome = () => {
    setPlaying(null);
    const home = homeStep(keyScale);
    setNav((prev) => ({
      history: pushTriad(prev.history, home.triad, home.root),
      camera: triadCentroid(home.triad),
    }));
  };

  // Pattern playback: one transform per tick.
  useEffect(() => {
    if (!playing) return;
    const pattern = PATTERNS.find((p) => p.id === playing.patternId);
    if (!pattern || playing.step >= pattern.ops.length) return;
    const timer = window.setTimeout(() => {
      const op = pattern.ops[playing.step];
      setNav((prev) => withHistory(prev, pushOp(prev.history, op)));
      setPlaying(
        playing.step + 1 < pattern.ops.length
          ? { ...playing, step: playing.step + 1 }
          : null,
      );
    }, PATTERN_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [playing]);

  // Keyboard: P / L / R to move, Backspace to step back.
  useEffect(() => {
    if (!isActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
      const key = event.key.toUpperCase();
      if (key === "P" || key === "L" || key === "R") {
        event.preventDefault();
        setPlaying(null);
        setNav((prev) => withHistory(prev, pushOp(prev.history, key)));
      } else if (event.key === "Backspace") {
        event.preventDefault();
        setPlaying(null);
        setNav((prev) => withHistory(prev, popStep(prev.history)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...currentStep.triad, root: toAsciiNote(currentStep.root.text) }),
    );
  }, [currentStep]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(SHOW_KEY_STORAGE_KEY, String(showKey));
  }, [showKey]);

  // ---- Spelling + key context -----------------------------------------------

  const keyInfo = useMemo(() => {
    const romans = new Map<string, string>();
    const degreeByPc = new Map<number, number>();
    if (!keyScale) return { romans, degreeByPc, tonicPc: null as number | null };
    keyScale.degrees.forEach(({ note }, idx) => {
      if (!degreeByPc.has(note.pc)) {
        degreeByPc.set(note.pc, keyScale.scale.degrees[idx]?.number ?? idx + 1);
      }
    });
    if (isDiatonic7Unique(keyScale)) {
      buildDiatonicChords(keyScale, "triad").forEach((chord) => {
        if (chord.quality !== "maj" && chord.quality !== "min") return;
        const rootPc = keyScale.degrees[chord.degreeIndex]?.note.pc;
        if (rootPc === undefined) return;
        const quality = chord.quality === "maj" ? "major" : "minor";
        romans.set(`${quality}:${rootPc}`, chord.roman ?? chord.degreeText);
      });
    }
    return { romans, degreeByPc, tonicPc: keyScale.root.pc };
  }, [keyScale]);

  const keyLabel = keyScale ? `${keyScale.root.text} ${keyScale.scale.name}` : "—";
  const currentRoman = keyInfo.romans.get(triadPcKey(current));

  // Push the chord to the fretboard whenever this tab is showing it.
  const focus = useMemo(() => chordFocusFor(spelledCurrent), [spelledCurrent]);
  useEffect(() => {
    if (isActive) onChordFocus(focus);
  }, [focus, isActive, onChordFocus]);

  // ---- Neighbours -------------------------------------------------------------

  const neighbours = useMemo(
    () =>
      TRANSFORMS.map((op) => {
        const triad = applyTransform(current, op);
        const spelled = spellFrom(spelledCurrent, triad);
        return {
          op,
          triad,
          spelled,
          motion: voiceMotion(spelledCurrent, spelled),
          edge: sharedEdgeMidpoint(current, triad),
        };
      }),
    [current, spelledCurrent],
  );
  // Chords on the path and next to the current chord keep their voice-led
  // spelling; everything else on the map is spelled from the key.
  const contextSpelling = useMemo(() => {
    const map = new Map<string, SpelledTriad>();
    history.forEach((step) => map.set(triadKey(step.triad), spellStep(step)));
    neighbours.forEach((n) => map.set(triadKey(n.triad), n.spelled));
    return map;
  }, [history, neighbours]);
  const neighbourByKey = useMemo(
    () => new Map(neighbours.map((n) => [triadKey(n.triad), n.op])),
    [neighbours],
  );
  const previewNeighbour = preview ? neighbours.find((n) => n.op === preview) : undefined;

  // Lattice nodes for the moving voice during a hover preview.
  const motionNodes = useMemo(() => {
    if (!previewNeighbour) return { leaving: null, arriving: null };
    const fromIds = triadNodes(current).map(nodeId);
    const toIds = triadNodes(previewNeighbour.triad).map(nodeId);
    return {
      leaving: fromIds.find((id) => !toIds.includes(id)) ?? null,
      arriving: toIds.find((id) => !fromIds.includes(id)) ?? null,
    };
  }, [current, previewNeighbour]);

  // ---- Lattice window -----------------------------------------------------------

  const lattice = useMemo(() => {
    const halfW = VIEW_W / 2 + RENDER_PAD;
    const halfH = VIEW_H / 2 + RENDER_PAD / 2;
    const center = nearestNode(camera.x, camera.y);
    const rows = Math.ceil(halfH / ROW_HEIGHT) + 1;
    const cols = Math.ceil(halfW / NODE_SPACING) + rows;
    const nodes: LatticePoint[] = [];
    for (let j = center.j - rows; j <= center.j + rows; j++) {
      for (let i = center.i - cols; i <= center.i + cols; i++) {
        const { x, y } = nodePosition({ i, j });
        if (Math.abs(x - camera.x) <= halfW && Math.abs(y - camera.y) <= halfH) {
          nodes.push({ i, j });
        }
      }
    }
    return nodes;
  }, [camera]);

  const currentNodeIds = useMemo(
    () => new Set(triadNodes(current).map(nodeId)),
    [current],
  );
  const currentNoteByNode = useMemo(() => {
    const map = new Map<string, string>();
    const [r, t, f] = triadNodes(current).map(nodeId);
    map.set(r, spelledCurrent.root.text);
    map.set(t, spelledCurrent.third.text);
    map.set(f, spelledCurrent.fifth.text);
    return map;
  }, [current, spelledCurrent]);
  const currentPcKey = triadPcKey(current);

  const triangles = lattice.flatMap((p) =>
    (["major", "minor"] as const).map((quality) => {
      const triad: Triad = { i: p.i, j: p.j, quality };
      const spelled = contextSpelling.get(triadKey(triad)) ?? spellTriad(triad, speller);
      return { triad, spelled };
    }),
  );

  const memberships = useMemo(() => keysContaining(current), [current]);
  const describedPattern = PATTERNS.find(
    (p) => p.id === (playing?.patternId ?? hoverPattern),
  );

  const renderTriangle = ({ triad, spelled }: { triad: Triad; spelled: SpelledTriad }) => {
    const key = triadKey(triad);
    const isCurrent = sameTriad(triad, current);
    const neighbourOp = neighbourByKey.get(key);
    const roman = showKey ? keyInfo.romans.get(triadPcKey(triad)) : undefined;
    const c = triadCentroid(triad);
    const labelY = c.y + (roman ? -1 : 4);
    return (
      <g
        key={key}
        className={[
          "tnTri",
          triad.quality === "major" ? "isMajor" : "isMinor",
          isCurrent ? "isCurrent" : "",
          !isCurrent && triadPcKey(triad) === currentPcKey ? "isTwin" : "",
          neighbourOp ? "isNeighbour" : "",
          neighbourOp && neighbourOp === preview ? "isPreview" : "",
          showKey ? (roman ? "isInKey" : "isOutOfKey") : "",
        ].join(" ")}
        onClick={() => selectTriad(triad)}
        role="button"
        aria-label={`${spelled.name}${neighbourOp ? ` (${neighbourOp})` : ""}`}
      >
        <title>
          {spelled.name}: {spelled.root.text} {spelled.third.text} {spelled.fifth.text}
          {roman ? ` · ${roman} in ${keyLabel}` : ""}
        </title>
        <polygon points={trianglePoints(triad)} />
        <text className="tnTriLabel" x={c.x} y={labelY} textAnchor="middle">
          {spelled.symbol}
        </text>
        {roman && (
          <text className="tnTriRoman mono" x={c.x} y={c.y + 11} textAnchor="middle">
            {roman}
          </text>
        )}
      </g>
    );
  };

  const renderNode = (p: LatticePoint) => {
    const id = nodeId(p);
    const pc = pcAt(p);
    const inChord = currentNodeIds.has(id);
    const label = currentNoteByNode.get(id) ?? speller(pc).text;
    const degree = showKey ? keyInfo.degreeByPc.get(pc) : undefined;
    const { x, y } = nodePosition(p);
    return (
      <g
        key={id}
        className={[
          "tnNode",
          inChord ? "isChordTone" : "",
          degree ? `tnDeg-${degree}` : "",
          showKey && pc === keyInfo.tonicPc ? "isTonic" : "",
          showKey && !degree ? "isOutOfKey" : "",
          motionNodes.leaving === id ? "isLeaving" : "",
          motionNodes.arriving === id ? "isArriving" : "",
        ].join(" ")}
        transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}
      >
        <circle className="tnNodeBase" r={15} />
        <circle className="tnNodeTint" r={15} />
        <text className="tnNodeLabel" y={4} textAnchor="middle">
          {label}
        </text>
      </g>
    );
  };

  const pathSegments = history.slice(1).map((step, idx) => {
    const a = triadCentroid(history[idx].triad);
    const b = triadCentroid(step.triad);
    const age = (idx + 1) / Math.max(1, history.length - 1);
    return (
      <line
        key={`seg-${idx}`}
        className={["tnPathSeg", step.via ? "" : "isJump"].join(" ")}
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        style={{ opacity: 0.25 + 0.75 * age }}
      />
    );
  });

  return (
    <section className="panel tnPanel">
      <div className="panelHeader">
        <div className="panelTitle">Tonnetz</div>
        <div className="panelSubtitle">
          A map of chords where neighbours share two notes. Click any triangle,
          or use P · L · R to move one voice at a time and watch where it takes
          you. The selected chord shows on the fretboard below.
        </div>
      </div>

      <div className="tnLayout">
        <div className="tnStage">
          <div className="tnToolbar">
            <div className="tnCurrent">
              <div className="tnCurrentName">
                {spelledCurrent.name}
                {showKey && currentRoman && (
                  <span className="tnCurrentRoman mono">{currentRoman}</span>
                )}
              </div>
              <div className="tnCurrentTones mono">
                <span className="tnTone">
                  {spelledCurrent.root.text}
                  <small>1</small>
                </span>
                <span className="tnTone">
                  {spelledCurrent.third.text}
                  <small>{current.quality === "major" ? "3" : "♭3"}</small>
                </span>
                <span className="tnTone">
                  {spelledCurrent.fifth.text}
                  <small>5</small>
                </span>
              </div>
            </div>

            <div className="tnMoves" role="group" aria-label="Neo-Riemannian moves">
              {neighbours.map((n) => (
                <button
                  key={n.op}
                  type="button"
                  className={["tnMove", preview === n.op ? "isPreview" : ""].join(" ")}
                  onClick={() => applyOp(n.op)}
                  onMouseEnter={() => setPreview(n.op)}
                  onMouseLeave={() => setPreview(null)}
                  onFocus={() => setPreview(n.op)}
                  onBlur={() => setPreview(null)}
                  title={`${TRANSFORM_INFO[n.op].name} (press ${n.op})`}
                >
                  <span className="tnMoveOp mono">{n.op}</span>
                  <span className="tnMoveBody">
                    <span className="tnMoveTarget">{n.spelled.symbol}</span>
                    {n.motion && (
                      <span className="tnMoveMotion mono">
                        {n.motion.from.text} {arrowLabel(n.motion.semitones)}{" "}
                        {n.motion.to.text}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="tnCanvas">
            <svg
              className="tnSvg"
              viewBox={`${-VIEW_W / 2} ${-VIEW_H / 2} ${VIEW_W} ${VIEW_H}`}
              role="img"
              aria-label={`Tonnetz lattice, ${spelledCurrent.name} selected`}
            >
              <defs>
                <marker
                  id="tnArrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" className="tnArrowHead" />
                </marker>
              </defs>
              <g
                className="tnWorld"
                style={{ transform: `translate(${-camera.x}px, ${-camera.y}px)` }}
              >
                <g className="tnTriangles">
                  {triangles.filter((t) => !sameTriad(t.triad, current)).map(renderTriangle)}
                </g>
                <g className="tnPath">{pathSegments}</g>
                <g className="tnCurrentLayer">{renderTriangle({ triad: current, spelled: spelledCurrent })}</g>
                <g className="tnNodes">{lattice.map(renderNode)}</g>
                <g className="tnBadges">
                  {neighbours.map(
                    (n) =>
                      n.edge && (
                        <g
                          key={`badge-${n.op}`}
                          className={[
                            "tnBadge",
                            preview === n.op ? "isPreview" : "",
                          ].join(" ")}
                          transform={`translate(${n.edge.x.toFixed(1)} ${n.edge.y.toFixed(1)})`}
                          onClick={() => applyOp(n.op)}
                          onMouseEnter={() => setPreview(n.op)}
                          onMouseLeave={() => setPreview(null)}
                        >
                          <circle r={9} />
                          <text y={3.5} textAnchor="middle" className="mono">
                            {n.op}
                          </text>
                        </g>
                      ),
                  )}
                </g>
              </g>

              <g
                className="tnCompass"
                transform={`translate(${-VIEW_W / 2 + 18} ${VIEW_H / 2 - 18})`}
                aria-hidden="true"
              >
                <rect x={-8} y={-74} width={118} height={82} rx={10} />
                <line x1={0} y1={-26} x2={40} y2={-26} markerEnd="url(#tnArrow)" />
                <text x={46} y={-22}>5th</text>
                <line x1={0} y1={-26} x2={20} y2={-60} markerEnd="url(#tnArrow)" />
                <text x={24} y={-56}>M3</text>
                <line x1={0} y1={-26} x2={20} y2={8} markerEnd="url(#tnArrow)" />
                <text x={26} y={4}>m3</text>
              </g>
            </svg>
          </div>

          <div className="tnControls">
            <button type="button" className="tnButton" onClick={goBack} disabled={history.length < 2}>
              ← Back
            </button>
            <button type="button" className="tnButton" onClick={recenter}>
              Re-centre
            </button>
            <button type="button" className="tnButton" onClick={goHome} disabled={!keyScale}>
              Home ({keyScale ? keyScale.root.text : "—"})
            </button>
            <label className="tnToggle">
              <input
                type="checkbox"
                checked={showKey}
                onChange={(e) => setShowKey(e.target.checked)}
              />
              Show key: <strong>{keyLabel}</strong>
            </label>
            <span className="tnKbd">
              Keys: <kbd>P</kbd> <kbd>L</kbd> <kbd>R</kbd> move · <kbd>⌫</kbd> back
            </span>
          </div>

          <div className="tnTrail">
            <div className="tnTrailHeader">
              <span className="tnSectionTitle">Path</span>
              {history.length > 1 && (
                <button type="button" className="tnLinkButton" onClick={clearTrail}>
                  Clear
                </button>
              )}
            </div>
            <div className="tnTrailList">
              {history.map((step, idx) => {
                const s = spellStep(step);
                const isLast = idx === history.length - 1;
                return (
                  <span key={`trail-${idx}`} className="tnTrailItem">
                    {idx > 0 && (
                      <span className="tnTrailOp mono">{step.via ?? "↷"}</span>
                    )}
                    <button
                      type="button"
                      className={["tnTrailChord", isLast ? "isCurrent" : ""].join(" ")}
                      onClick={() => jumpToStep(idx)}
                      disabled={isLast}
                    >
                      {s.symbol}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="tnPatterns">
            <div className="tnSectionTitle">Try a pattern from {spelledCurrent.symbol}</div>
            <div className="tnPatternRow">
              {PATTERNS.map((p) => {
                const isPlaying = playing?.patternId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={["tnPattern", isPlaying ? "isPlaying" : ""].join(" ")}
                    onClick={() =>
                      setPlaying(isPlaying ? null : { patternId: p.id, step: 0 })
                    }
                    onMouseEnter={() => setHoverPattern(p.id)}
                    onMouseLeave={() => setHoverPattern(null)}
                  >
                    <span className="tnPatternLabel">{isPlaying ? "■ Stop" : p.label}</span>
                    <span className="tnPatternOps mono">{p.ops.join("")}</span>
                  </button>
                );
              })}
            </div>
            <div className="tnPatternNote">
              {describedPattern
                ? describedPattern.description
                : "Hover a pattern to see what it does. Click to play it step by step."}
            </div>
          </div>
        </div>

        <aside className="tnRail">
          <div className="tnCard">
            <div className="tnSectionTitle">Keys containing {spelledCurrent.symbol}</div>
            <div className="tnKeyGrid">
              {memberships.map((m) => {
                const rootId = toAsciiNote(m.root.text);
                const isActiveKey =
                  keyScale?.root.pc === m.root.pc && scaleId === m.scaleId;
                return (
                  <button
                    key={`${m.roman}-${rootId}-${m.scaleId}`}
                    type="button"
                    className={["tnKeyChip", isActiveKey ? "isSelected" : ""].join(" ")}
                    onClick={() => {
                      setShowKey(true);
                      onScaleSelect(rootId, m.scaleId);
                    }}
                    aria-pressed={isActiveKey}
                  >
                    <span className="tnKeyRoman mono">{m.roman}</span>
                    <span className="tnKeyName">
                      {m.root.text} {m.scaleId === "major" ? "major" : "minor"}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="tnHint">
              Pick a key to shade its chords on the map and load its scale on the
              fretboard.
            </div>
          </div>

          <div className="tnCard tnLegend">
            <div className="tnSectionTitle">How to read it</div>
            <ul className="tnLegendList">
              <li>
                <span className="tnSwatch tnSwatchAxis mono">→</span>
                <span>
                  <strong>Across = perfect fifths</strong> (C → G → D). Every row
                  is a slice of the circle of fifths.
                </span>
              </li>
              <li>
                <span className="tnSwatch tnSwatchAxis mono">↗</span>
                <span>
                  <strong>Up-right = major thirds</strong> (C → E → G♯).
                  <strong> Down-right = minor thirds</strong> (C → E♭ → G♭).
                </span>
              </li>
              <li>
                <span className="tnSwatch tnSwatchMajor">▲</span>
                <span>
                  <strong>Point-up triangles are major triads</strong>: root,
                  the major 3rd above it, and the 5th to its right.
                </span>
              </li>
              <li>
                <span className="tnSwatch tnSwatchMinor">▼</span>
                <span>
                  <strong>Point-down triangles are minor triads.</strong>
                </span>
              </li>
              <li>
                <span className="tnSwatch tnSwatchTwin" />
                <span>
                  The map repeats: every note and chord shows up many times.
                  Faint outlines mark the other copies of the current chord.
                </span>
              </li>
            </ul>
          </div>

          <div className="tnCard tnLegend">
            <div className="tnSectionTitle">The three moves</div>
            <div className="tnMoveExplain">
              Triangles that share an edge share two notes. Flipping across an
              edge moves only one voice, which is why these changes sound smooth.
            </div>
            <ul className="tnLegendList">
              {neighbours.map((n) => (
                <li key={`legend-${n.op}`}>
                  <span className="tnSwatch tnSwatchOp mono">{n.op}</span>
                  <span>
                    <strong>{TRANSFORM_INFO[n.op].name}</strong>: keeps{" "}
                    {TRANSFORM_INFO[n.op].keeps}. {TRANSFORM_INFO[n.op].summary}
                    {n.motion && (
                      <span className="tnExample">
                        Now: {spelledCurrent.symbol} → {n.spelled.symbol}, {n.motion.from.text}{" "}
                        moves {describeMotion(n.motion.semitones)} to {n.motion.to.text}.
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="tnCard tnLegend">
            <div className="tnSectionTitle">Key overlay</div>
            <ul className="tnLegendList">
              <li>
                <span className="tnSwatch tnSwatchInKey" />
                <span>
                  Shaded triangles are the key's major and minor chords, labelled
                  with their roman numeral. They form one unbroken strip of six:
                  ii–IV–vi–I–iii–V in a major key.
                </span>
              </li>
              <li>
                <span className="tnSwatch tnSwatchDegree" />
                <span>
                  Tinted notes are in the scale (same colours as the fretboard). The
                  ringed note is the tonic.
                </span>
              </li>
              <li>
                <span className="tnSwatch tnSwatchDim">°</span>
                <span>
                  Diminished chords (like vii°) aren't triangles on this map, since
                  they stack two minor thirds and no fifth.
                </span>
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </section>
  );
}
