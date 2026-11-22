/**
 * The call orb.
 *
 * A canvas-rendered liquid sphere that reacts to whoever is speaking. It is the
 * whole first view of the panel: one honest indicator that the thing is alive
 * and listening, instead of a dashboard.
 *
 * Ported from `live/orb.ts` at d2a23bd, which was designed and tuned for a
 * handset. The layering, the damping constants and the colour blending are kept
 * intact because they are what makes it read as fluid rather than as an animated
 * graphic; only the palette names are re-pointed at this panel's states.
 *
 * `prefers-reduced-motion` is respected: the orb draws one static frame per
 * state change instead of an endless animation, ignores audio-level updates
 * (they are continuous, and redrawing on them was the endless animation by
 * another route), and follows a runtime preference change in both directions.
 */

export interface OrbPalette {
  /** Inner highlight through to outer shadow. */
  c0: [number, number, number];
  c1: [number, number, number];
  c2: [number, number, number];
  c3: [number, number, number];
  glow: [number, number, number];
  glowAlpha: number;
  node1: [number, number, number];
  node1Alpha: number;
  node2: [number, number, number];
  node2Alpha: number;
  wave: [number, number, number];
  waveAlpha: number;
  spark: [number, number, number];
}

/**
 * Colour per call state.
 *
 * Speaker identity is carried by hue rather than by a label, so a glance
 * answers "is it hearing me or talking to me" without reading. Blue is the
 * assistant, green is the user; both are lifted from the panel's own palette so
 * the two surfaces belong to one product.
 */
export const ORB_PALETTES: Record<string, OrbPalette> = {
  idle: {
    c0: [226, 232, 240],
    c1: [100, 116, 139],
    c2: [51, 65, 85],
    c3: [15, 23, 42],
    glow: [100, 116, 139],
    glowAlpha: 0.12,
    node1: [100, 116, 139],
    node1Alpha: 0.35,
    node2: [148, 163, 184],
    node2Alpha: 0.2,
    wave: [148, 163, 184],
    waveAlpha: 0.18,
    spark: [148, 163, 184],
  },
  connecting: {
    c0: [241, 245, 249],
    c1: [203, 213, 225],
    c2: [100, 116, 139],
    c3: [30, 41, 59],
    glow: [148, 163, 184],
    glowAlpha: 0.08,
    node1: [203, 213, 225],
    node1Alpha: 0.25,
    node2: [148, 163, 184],
    node2Alpha: 0.12,
    wave: [148, 163, 184],
    waveAlpha: 0.08,
    spark: [148, 163, 184],
  },
  paused: {
    c0: [226, 232, 240],
    c1: [148, 163, 184],
    c2: [71, 85, 105],
    c3: [15, 23, 42],
    glow: [100, 116, 139],
    glowAlpha: 0.05,
    node1: [100, 116, 139],
    node1Alpha: 0.15,
    node2: [100, 116, 139],
    node2Alpha: 0.08,
    wave: [100, 116, 139],
    waveAlpha: 0.05,
    spark: [100, 116, 139],
  },
  // The assistant speaking: ChamberVoice blue.
  model: {
    c0: [219, 234, 254],
    c1: [96, 165, 250],
    c2: [37, 99, 235],
    c3: [23, 37, 84],
    glow: [59, 130, 246],
    glowAlpha: 0.2,
    node1: [96, 165, 250],
    node1Alpha: 0.45,
    node2: [147, 197, 253],
    node2Alpha: 0.3,
    wave: [147, 197, 253],
    waveAlpha: 0.34,
    spark: [96, 165, 250],
  },
  // The user speaking: emerald, matching the panel's success state.
  client: {
    c0: [209, 250, 229],
    c1: [52, 211, 153],
    c2: [5, 150, 105],
    c3: [6, 59, 46],
    glow: [16, 185, 129],
    glowAlpha: 0.2,
    node1: [52, 211, 153],
    node1Alpha: 0.5,
    node2: [167, 243, 208],
    node2Alpha: 0.3,
    wave: [167, 243, 208],
    waveAlpha: 0.35,
    spark: [52, 211, 153],
  },
};

const PALETTES = ORB_PALETTES;

/** A parsed sRGB triple. */
export type RGB = [number, number, number];

function parseRgb(value: string): RGB | null {
  const match = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * The host accent, resolved by the browser rather than parsed by hand.
 *
 * A custom property's computed value is its authored token text, not a colour
 * (`oklch(...)` on this host), so a probe element asks the browser to resolve
 * `var(--primary)` to rgb. The probe is hidden and removed in the same task;
 * nothing is painted.
 */
export function hostAccent(): RGB | null {
  try {
    if (typeof getComputedStyle !== 'function') return null;
    if (typeof document === 'undefined' || !document.body) return null;
    const probe = document.createElement('span');
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.color = 'var(--primary)';
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).color;
    document.body.removeChild(probe);
    return parseRgb(resolved);
  } catch {
    return null;
  }
}

function mixRgb(from: RGB, to: RGB, t: number): RGB {
  return [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
  ];
}

const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];
const NEUTRAL: RGB = [120, 126, 138];

/**
 * The panel's own palettes, derived from the host accent.
 *
 * The assistant orb takes the host accent so the sphere belongs to the same
 * product as the buttons around it; idle, connecting and paused are that hue
 * at lower energy. The user's voice keeps its fixed emerald: hue is how a
 * glance tells "it hears me" from "it talks to me", and that second hue must
 * not collapse into the accent. A null accent (a preview outside the host, or
 * the fake-DOM test harness) keeps the fixed table above.
 */
export function accentPalettes(accent: RGB | null): Record<string, OrbPalette> {
  if (!accent) return ORB_PALETTES;
  const lit = mixRgb(accent, WHITE, 0.72);
  const soft = mixRgb(accent, WHITE, 0.42);
  const bright = mixRgb(accent, WHITE, 0.16);
  const deep = mixRgb(accent, BLACK, 0.62);
  const dim = mixRgb(accent, NEUTRAL, 0.55);
  return {
    idle: {
      c0: mixRgb(accent, WHITE, 0.55),
      c1: dim,
      c2: mixRgb(accent, BLACK, 0.4),
      c3: mixRgb(accent, BLACK, 0.78),
      glow: dim,
      glowAlpha: 0.12,
      node1: dim,
      node1Alpha: 0.35,
      node2: mixRgb(dim, WHITE, 0.3),
      node2Alpha: 0.2,
      wave: mixRgb(dim, WHITE, 0.3),
      waveAlpha: 0.18,
      spark: mixRgb(dim, WHITE, 0.3),
    },
    connecting: {
      c0: mixRgb(accent, WHITE, 0.74),
      c1: mixRgb(accent, WHITE, 0.45),
      c2: mixRgb(accent, NEUTRAL, 0.4),
      c3: mixRgb(accent, BLACK, 0.6),
      glow: mixRgb(accent, NEUTRAL, 0.35),
      glowAlpha: 0.08,
      node1: mixRgb(accent, WHITE, 0.45),
      node1Alpha: 0.25,
      node2: mixRgb(accent, NEUTRAL, 0.4),
      node2Alpha: 0.12,
      wave: mixRgb(accent, NEUTRAL, 0.4),
      waveAlpha: 0.08,
      spark: mixRgb(accent, NEUTRAL, 0.4),
    },
    paused: {
      c0: mixRgb(accent, WHITE, 0.5),
      c1: mixRgb(accent, NEUTRAL, 0.6),
      c2: mixRgb(accent, BLACK, 0.45),
      c3: mixRgb(accent, BLACK, 0.8),
      glow: dim,
      glowAlpha: 0.05,
      node1: dim,
      node1Alpha: 0.15,
      node2: dim,
      node2Alpha: 0.08,
      wave: dim,
      waveAlpha: 0.05,
      spark: dim,
    },
    model: {
      c0: lit,
      c1: soft,
      c2: accent,
      c3: deep,
      glow: bright,
      glowAlpha: 0.2,
      node1: soft,
      node1Alpha: 0.45,
      node2: mixRgb(accent, WHITE, 0.6),
      node2Alpha: 0.3,
      wave: mixRgb(accent, WHITE, 0.6),
      waveAlpha: 0.34,
      spark: soft,
    },
    client: ORB_PALETTES.client,
  };
}


/** A point on the orb's wobbling outline. */
interface Point {
  x: number;
  y: number;
}

/** A transient highlight thrown off the surface on a volume peak. */
interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  color: string;
  /** Frames remaining; the spark fades as this falls to zero. */
  life: number;
  maxLife: number;
}

/** The palette being animated towards a target; colours are mutated in place. */
type MutablePalette = {
  -readonly [K in keyof OrbPalette]: OrbPalette[K] extends readonly number[]
    ? number[]
    : OrbPalette[K];
};

export type OrbStatus = 'idle' | 'connecting' | 'paused';
export type OrbSpeaker = 'none' | 'model' | 'client';

export interface OrbHandle {
  setVolume(volume: number): void;
  setSpeaker(speaker: OrbSpeaker): void;
  setStatus(status: OrbStatus): void;
  /** Re-derive every palette from the host accent a repaint just painted. */
  setAccent(accent: RGB | null): void;
  stop(): void;
}

export function createOrb(canvas: HTMLCanvasElement): OrbHandle {
  const maybeCtx = canvas.getContext('2d');
  if (!maybeCtx) {
    // No 2D context means no orb. Returning a no-op handle keeps the call alive
    // on a device that cannot draw it, rather than failing the whole page.
    return {
      setVolume: function () {},
      setSpeaker: function () {},
      setStatus: function () {},
      setAccent: function () {},
      stop: function () {},
    };
  }
  // Bound to a const so the null check above survives into the nested closures.
  const ctx = maybeCtx;

  // The host accent is resolved at mount and re-resolved on every host ready:
  // a theme repaint changes `--primary` without remounting this guest, so a
  // palette captured once would keep painting the previous theme's hue.
  let accent = hostAccent();
  let palettes = accentPalettes(accent);

  const motionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  let volume = 1.0;
  let speaker: OrbSpeaker = 'none';
  let status: OrbStatus = 'connecting';
  let frame = 0;
  let running = true;
  let reduceMotion = motionQuery?.matches === true;

  let t = 0;
  let sparks: Spark[] = [];
  let renderedBaseRadius = 64;
  let renderedDistortion = 0.015;
  let renderedDt = 0.008;
  let lastWidth = 0;
  let lastHeight = 0;

  function clonePalette(p: OrbPalette): MutablePalette {
    return {
      c0: p.c0.slice(), c1: p.c1.slice(), c2: p.c2.slice(), c3: p.c3.slice(),
      glow: p.glow.slice(), glowAlpha: p.glowAlpha,
      node1: p.node1.slice(), node1Alpha: p.node1Alpha,
      node2: p.node2.slice(), node2Alpha: p.node2Alpha,
      wave: p.wave.slice(), waveAlpha: p.waveAlpha,
      spark: p.spark.slice()
    };
  }

  /** The palette for the state the orb is in; colour and motion share it. */
  function activePalette(): OrbPalette {
    if (status === 'connecting') return palettes.connecting;
    if (status === 'paused') return palettes.paused;
    if (speaker === 'model') return palettes.model;
    if (speaker === 'client') return palettes.client;
    return palettes.idle;
  }

  let current = clonePalette(activePalette());

  function lerpVal(cur: number, target: number, speed?: number): number {
    return cur + (target - cur) * (speed === undefined ? 0.06 : speed);
  }

  function lerpRGB(cur: number[], target: number[], speed?: number): [number, number, number] {
    return [
      lerpVal(cur[0], target[0], speed || 0.05),
      lerpVal(cur[1], target[1], speed || 0.05),
      lerpVal(cur[2], target[2], speed || 0.05)
    ];
  }

  function rgba(rgb: number[], alpha?: number): string {
    return 'rgba(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ',' + (alpha === undefined ? 1 : alpha) + ')';
  }

  // Several sine waves summed give organic motion; a single one reads as a
  // mechanical pulse.
  function wobblyPoints(
    cx: number,
    cy: number,
    baseRadius: number,
    numPoints: number,
    timeVal: number,
    distortion: number,
  ): Point[] {
    const points: Point[] = [];
    for (let i = 0; i < numPoints; i++) {
      const angle = (i / numPoints) * Math.PI * 2;
      const waveSum =
        Math.sin(timeVal * 1.3 + i * 0.8) * 0.45 +
        Math.cos(timeVal * 0.6 - i * 1.1) * 0.35 +
        Math.sin(timeVal * 2.0 + i * 0.5) * 0.2;
      const r = baseRadius * (1.0 + waveSum * distortion);
      points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    }
    return points;
  }

  function traceShape(points: Point[]): void {
    const num = points.length;
    if (num < 3) return;
    ctx.beginPath();
    ctx.moveTo((points[0].x + points[num - 1].x) / 2, (points[0].y + points[num - 1].y) / 2);
    for (let i = 0; i < num; i++) {
      const next = points[(i + 1) % num];
      ctx.quadraticCurveTo(points[i].x, points[i].y, (points[i].x + next.x) / 2, (points[i].y + next.y) / 2);
    }
    ctx.closePath();
  }

  /**
   * `snap` draws the target state directly instead of easing towards it. One
   * static frame under reduced motion must show the *new* state: easing at 5 %
   * per frame would paint a nearly unchanged orb and call that a state change.
   */
  function drawFrame(snap = false): void {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 240;
    const h = rect.height || 240;

    // The backing store follows the layout box, so rotating a phone or
    // opening the keyboard re-sharpens rather than stretching the orb.
    if (w !== lastWidth || h !== lastHeight) {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
      lastWidth = w;
      lastHeight = h;
    }

    const cx = w / 2;
    const cy = h / 2;
    const baseScale = Math.min(w, h) / 240;
    ctx.clearRect(0, 0, w, h);

    const vol = volume;
    let targetDt = 0.008;
    if (status === 'paused') targetDt = 0.002;
    else if (status === 'connecting') targetDt = 0.012;
    else if (speaker !== 'none') targetDt = 0.012 + (vol - 1.0) * 0.03;

    let targetBaseRadius = 64 * baseScale;
    if (status === 'connecting') targetBaseRadius = (58 + Math.sin(t * 1.5) * 1.5) * baseScale;
    else if (speaker !== 'none') targetBaseRadius = (62 + (vol - 1.0) * 22) * baseScale;
    else targetBaseRadius = (64 + Math.sin(t * 0.8) * 1.0) * baseScale;

    let targetDistortion = 0.015;
    if (status === 'paused') targetDistortion = 0.005;
    else if (status === 'connecting') targetDistortion = 0.01;
    else if (speaker === 'model') targetDistortion = 0.03 + (vol - 1.0) * 0.06;
    else if (speaker === 'client') targetDistortion = 0.035 + (vol - 1.0) * 0.08;

    renderedBaseRadius = snap ? targetBaseRadius : lerpVal(renderedBaseRadius, targetBaseRadius, 0.07);
    renderedDistortion = snap ? targetDistortion : lerpVal(renderedDistortion, targetDistortion, 0.07);
    renderedDt = snap ? targetDt : lerpVal(renderedDt, targetDt, 0.06);
    t += renderedDt;

    let target = activePalette();

    const colorSpeed = snap ? 1 : undefined;
    const alphaSpeed = snap ? 1 : 0.05;
    current.c0 = lerpRGB(current.c0, target.c0, colorSpeed);
    current.c1 = lerpRGB(current.c1, target.c1, colorSpeed);
    current.c2 = lerpRGB(current.c2, target.c2, colorSpeed);
    current.c3 = lerpRGB(current.c3, target.c3, colorSpeed);
    current.glow = lerpRGB(current.glow, target.glow, colorSpeed);
    current.glowAlpha = lerpVal(current.glowAlpha, target.glowAlpha, alphaSpeed);
    current.node1 = lerpRGB(current.node1, target.node1, colorSpeed);
    current.node1Alpha = lerpVal(current.node1Alpha, target.node1Alpha, alphaSpeed);
    current.node2 = lerpRGB(current.node2, target.node2, colorSpeed);
    current.node2Alpha = lerpVal(current.node2Alpha, target.node2Alpha, alphaSpeed);
    current.wave = lerpRGB(current.wave, target.wave, colorSpeed);
    current.waveAlpha = lerpVal(current.waveAlpha, target.waveAlpha, alphaSpeed);
    current.spark = lerpRGB(current.spark, target.spark, colorSpeed);

    // Ambient glow
    ctx.save();
    const outerGlow = ctx.createRadialGradient(cx, cy, renderedBaseRadius * 0.5, cx, cy, renderedBaseRadius * 1.5);
    outerGlow.addColorStop(0, rgba(current.glow, current.glowAlpha));
    outerGlow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = outerGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, renderedBaseRadius * 1.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Orbiting dashed ring while connecting
    if (status === 'connecting') {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * 0.6);
      ctx.beginPath();
      ctx.arc(0, 0, renderedBaseRadius * 1.35, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(current.glow, current.glowAlpha * 2.5);
      ctx.lineWidth = 1.5 * baseScale;
      ctx.setLineDash([4 * baseScale, 10 * baseScale]);
      ctx.stroke();
      ctx.restore();
    }

    // Outer membrane
    if (status !== 'paused') {
      ctx.save();
      traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 1.05, 8, t + 2.5, renderedDistortion * 0.65));
      ctx.fillStyle = rgba(current.glow, current.glowAlpha * 0.7);
      ctx.fill();
      ctx.restore();
    }

    // Liquid core
    ctx.save();
    traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 0.96, 8, t, renderedDistortion));
    const gradX = cx - renderedBaseRadius * 0.16 + Math.sin(t * 0.7) * 3 * baseScale;
    const gradY = cy - renderedBaseRadius * 0.16 + Math.cos(t * 0.7) * 3 * baseScale;
    const coreGrad = ctx.createRadialGradient(gradX, gradY, renderedBaseRadius * 0.05, cx, cy, renderedBaseRadius * 1.15);
    coreGrad.addColorStop(0, rgba(current.c0));
    coreGrad.addColorStop(0.3, rgba(current.c1));
    coreGrad.addColorStop(0.8, rgba(current.c2));
    coreGrad.addColorStop(1, rgba(current.c3));
    ctx.fillStyle = coreGrad;
    ctx.shadowColor = rgba(current.c2, 0.25);
    ctx.shadowBlur = 12 * baseScale;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Contents clipped to the core
    ctx.globalCompositeOperation = 'source-atop';

    if (status !== 'paused') {
      const s1x = cx + Math.sin(t * 1.1) * renderedBaseRadius * 0.28;
      const s1y = cy + Math.cos(t * 0.8) * renderedBaseRadius * 0.28;
      const n1 = ctx.createRadialGradient(s1x, s1y, 2 * baseScale, s1x, s1y, renderedBaseRadius * 0.52);
      n1.addColorStop(0, rgba(current.node1, current.node1Alpha));
      n1.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = n1;
      ctx.beginPath();
      ctx.arc(s1x, s1y, renderedBaseRadius * 0.52, 0, Math.PI * 2);
      ctx.fill();

      const s2x = cx + Math.cos(t * 1.3 + 1.5) * renderedBaseRadius * 0.22;
      const s2y = cy + Math.sin(t * 0.9 + 0.5) * renderedBaseRadius * 0.22;
      const n2 = ctx.createRadialGradient(s2x, s2y, 2 * baseScale, s2x, s2y, renderedBaseRadius * 0.42);
      n2.addColorStop(0, rgba(current.node2, current.node2Alpha));
      n2.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = n2;
      ctx.beginPath();
      ctx.arc(s2x, s2y, renderedBaseRadius * 0.42, 0, Math.PI * 2);
      ctx.fill();
    }

    // Voice oscilloscope, damped at the edges so it meets the rim cleanly
    ctx.beginPath();
    const amplitude = (vol - 1.0) * renderedBaseRadius * 0.38 + (speaker !== 'none' ? 5 : 2) * baseScale;
    const frequency = 0.08 + (vol - 1.0) * 0.04;
    for (let i = 0; i <= 80; i++) {
      const xOffset = -renderedBaseRadius + (i / 80) * (renderedBaseRadius * 2);
      const damp = Math.cos((xOffset / renderedBaseRadius) * (Math.PI / 2));
      const y = cy + Math.sin(xOffset * frequency + t * 4.0) * amplitude * damp;
      if (i === 0) ctx.moveTo(cx + xOffset, y);
      else ctx.lineTo(cx + xOffset, y);
    }
    ctx.strokeStyle = rgba(current.wave, current.waveAlpha);
    ctx.lineWidth = (speaker !== 'none' ? 2.0 : 1.2) * baseScale;
    ctx.stroke();

    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();

    // Specular highlight
    ctx.save();
    const specX = cx - renderedBaseRadius * 0.32;
    const specY = cy - renderedBaseRadius * 0.32;
    const specRad = renderedBaseRadius * 0.2;
    const spec = ctx.createRadialGradient(specX, specY, 0, specX, specY, specRad);
    spec.addColorStop(0, 'rgba(255,255,255,0.6)');
    spec.addColorStop(0.3, 'rgba(255,255,255,0.25)');
    spec.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(specX, specY, specRad, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Sparks on volume peaks. Reduced motion gets none, and a snapped static
    // frame never spawns motion it will not animate.
    if (!snap && !reduceMotion && speaker !== 'none' && vol > 1.03 && Math.random() < 0.22) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (0.5 + Math.random() * 1.2) * baseScale;
      sparks.push({
        x: cx + Math.cos(angle) * renderedBaseRadius * 0.8,
        y: cy + Math.sin(angle) * renderedBaseRadius * 0.8,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.2 * baseScale,
        radius: (1.2 + Math.random() * 2.5) * baseScale,
        alpha: 0.8,
        color: rgba(current.spark, 0.8),
        life: 45 + Math.floor(Math.random() * 25),
        maxLife: 70
      });
    }

    const alive: Spark[] = [];
    for (const p of sparks) {
      p.x += p.vx;
      p.y += p.vy;
      p.vx += (Math.random() - 0.5) * 0.05 * baseScale;
      p.vy -= 0.01 * baseScale;
      p.life--;
      p.alpha = Math.max(0, p.life / p.maxLife) * 0.75;
      if (p.life > 0) alive.push(p);
    }
    sparks = alive;

    for (const sp of sparks) {
      ctx.save();
      const sparkGrad = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, sp.radius);
      sparkGrad.addColorStop(0, sp.color);
      sparkGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sparkGrad;
      ctx.globalAlpha = sp.alpha;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function render(): void {
    frame = 0;
    if (!running) return;
    drawFrame(reduceMotion);
    if (!reduceMotion) frame = window.requestAnimationFrame(render);
  }

  function cancelFrame(): void {
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  /**
   * A discrete state change. Under reduced motion it is one snapped frame;
   * with motion it is already covered by the running loop, so a redraw here
   * would double-paint.
   */
  const redraw = (): void => {
    if (!running || !reduceMotion) return;
    cancelFrame();
    drawFrame(true);
  };

  const onMotionPreferenceChange = (): void => {
    const next = motionQuery?.matches === true;
    if (next === reduceMotion) return;
    reduceMotion = next;
    if (reduceMotion) {
      // Stop the loop first so the one static frame is the last paint.
      cancelFrame();
      if (running) drawFrame(true);
    } else if (running && !frame) {
      frame = window.requestAnimationFrame(render);
    }
  };

  if (motionQuery) {
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', onMotionPreferenceChange);
    } else if (typeof motionQuery.addListener === 'function') {
      motionQuery.addListener(onMotionPreferenceChange);
    }
  }

  render();

  return {
    setVolume: function (v: number) {
      volume = 1.0 + Math.max(0, Math.min(1, v)) * 0.6;
      // Audio levels are continuous. Redrawing on each one is exactly the
      // endless animation reduced motion asked to stop, so nothing is drawn
      // here; the loop reads `volume` on its next frame.
    },
    setSpeaker: function (s: OrbSpeaker) {
      if (s === speaker) return;
      speaker = s;
      redraw();
    },
    setStatus: function (s: OrbStatus) {
      if (s === status) return;
      status = s;
      redraw();
    },
    setAccent: function (next: RGB | null) {
      accent = next;
      palettes = accentPalettes(accent);
      // Adopt the new theme's palette now, not 5 % per frame from the hue the
      // previous theme painted. The state is unchanged, so start from its
      // palette rather than from idle.
      current = clonePalette(activePalette());
      redraw();
    },
    stop: function () {
      running = false;
      cancelFrame();
      if (motionQuery) {
        if (typeof motionQuery.removeEventListener === 'function') {
          motionQuery.removeEventListener('change', onMotionPreferenceChange);
        } else if (typeof motionQuery.removeListener === 'function') {
          motionQuery.removeListener(onMotionPreferenceChange);
        }
      }
    }
  };
}
