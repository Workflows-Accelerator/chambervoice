/**
 * The call orb.
 *
 * A canvas-rendered liquid sphere that reacts to whoever is speaking. It is the
 * whole visual of the call: on a phone there is no room for a dashboard, and a
 * person holding a handset to their ear wants one honest indicator that the
 * thing is alive and listening, not a wall of telemetry.
 *
 * Ported from the case-management-platform live call, which was designed and
 * tuned for mobile. The layering, the damping constants and the colour blending
 * are kept intact because they are what makes it read as fluid rather than as an
 * animated graphic; only the palette is re-pointed at ChamberVoice's states.
 *
 * Previously emitted as a source string from service/live-orb.ts. It is now a
 * real module: the drawing code and the palettes are checked by tsc and bundled
 * by esbuild, with behaviour unchanged.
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
 * Speaker identity is carried by hue rather than by a label, so a glance at a
 * phone screen answers "is it hearing me or talking to me" without reading.
 * Blue is the assistant, green is the user; both are lifted from ChamberVoice's
 * existing panel palette so the two surfaces belong to one product.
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

export function createOrb(canvas: HTMLCanvasElement): OrbHandle {
  const maybeCtx = canvas.getContext('2d');
  if (!maybeCtx) {
    // No 2D context means no orb. Returning a no-op handle keeps the call alive
    // on a device that cannot draw it, rather than failing the whole page.
    return {
      setVolume: function () {},
      setSpeaker: function () {},
      setStatus: function () {},
      stop: function () {},
    };
  }
  // Bound to a const so the null check above survives into the nested closures.
  const ctx = maybeCtx;

  var volume = 1.0;
  var speaker = 'none';
  var status = 'connecting';
  var frame = 0;
  var running = true;

  var t = 0;
  var sparks: Spark[] = [];
  var renderedBaseRadius = 64;
  var renderedDistortion = 0.015;
  var renderedDt = 0.008;
  var lastWidth = 0;
  var lastHeight = 0;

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

  var current = clonePalette(PALETTES.idle);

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
    var points: Point[] = [];
    for (var i = 0; i < numPoints; i++) {
      var angle = (i / numPoints) * Math.PI * 2;
      var waveSum =
        Math.sin(timeVal * 1.3 + i * 0.8) * 0.45 +
        Math.cos(timeVal * 0.6 - i * 1.1) * 0.35 +
        Math.sin(timeVal * 2.0 + i * 0.5) * 0.2;
      var r = baseRadius * (1.0 + waveSum * distortion);
      points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    }
    return points;
  }

  function traceShape(points: Point[]): void {
    var num = points.length;
    if (num < 3) return;
    ctx.beginPath();
    ctx.moveTo((points[0].x + points[num - 1].x) / 2, (points[0].y + points[num - 1].y) / 2);
    for (var i = 0; i < num; i++) {
      var next = points[(i + 1) % num];
      ctx.quadraticCurveTo(points[i].x, points[i].y, (points[i].x + next.x) / 2, (points[i].y + next.y) / 2);
    }
    ctx.closePath();
  }

  function render() {
    if (!running) return;

    var rect = canvas.getBoundingClientRect();
    var w = rect.width || 240;
    var h = rect.height || 240;

    // The backing store follows the layout box, so rotating a phone or
    // opening the keyboard re-sharpens rather than stretching the orb.
    if (w !== lastWidth || h !== lastHeight) {
      var dpr = window.devicePixelRatio || 1;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
      lastWidth = w;
      lastHeight = h;
    }

    var cx = w / 2;
    var cy = h / 2;
    var baseScale = Math.min(w, h) / 240;
    ctx.clearRect(0, 0, w, h);

    var vol = volume;
    var targetDt = 0.008;
    if (status === 'paused') targetDt = 0.002;
    else if (status === 'connecting') targetDt = 0.012;
    else if (speaker !== 'none') targetDt = 0.012 + (vol - 1.0) * 0.03;

    var targetBaseRadius = 64 * baseScale;
    if (status === 'connecting') targetBaseRadius = (58 + Math.sin(t * 1.5) * 1.5) * baseScale;
    else if (speaker !== 'none') targetBaseRadius = (62 + (vol - 1.0) * 22) * baseScale;
    else targetBaseRadius = (64 + Math.sin(t * 0.8) * 1.0) * baseScale;

    var targetDistortion = 0.015;
    if (status === 'paused') targetDistortion = 0.005;
    else if (status === 'connecting') targetDistortion = 0.01;
    else if (speaker === 'model') targetDistortion = 0.03 + (vol - 1.0) * 0.06;
    else if (speaker === 'client') targetDistortion = 0.035 + (vol - 1.0) * 0.08;

    renderedBaseRadius = lerpVal(renderedBaseRadius, targetBaseRadius, 0.07);
    renderedDistortion = lerpVal(renderedDistortion, targetDistortion, 0.07);
    renderedDt = lerpVal(renderedDt, targetDt, 0.06);
    t += renderedDt;

    var target = PALETTES.idle;
    if (status === 'connecting') target = PALETTES.connecting;
    else if (status === 'paused') target = PALETTES.paused;
    else if (speaker === 'model') target = PALETTES.model;
    else if (speaker === 'client') target = PALETTES.client;

    current.c0 = lerpRGB(current.c0, target.c0);
    current.c1 = lerpRGB(current.c1, target.c1);
    current.c2 = lerpRGB(current.c2, target.c2);
    current.c3 = lerpRGB(current.c3, target.c3);
    current.glow = lerpRGB(current.glow, target.glow);
    current.glowAlpha = lerpVal(current.glowAlpha, target.glowAlpha, 0.05);
    current.node1 = lerpRGB(current.node1, target.node1);
    current.node1Alpha = lerpVal(current.node1Alpha, target.node1Alpha, 0.05);
    current.node2 = lerpRGB(current.node2, target.node2);
    current.node2Alpha = lerpVal(current.node2Alpha, target.node2Alpha, 0.05);
    current.wave = lerpRGB(current.wave, target.wave);
    current.waveAlpha = lerpVal(current.waveAlpha, target.waveAlpha, 0.05);
    current.spark = lerpRGB(current.spark, target.spark);

    // Ambient glow
    ctx.save();
    var outerGlow = ctx.createRadialGradient(cx, cy, renderedBaseRadius * 0.5, cx, cy, renderedBaseRadius * 1.5);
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
    var gradX = cx - renderedBaseRadius * 0.16 + Math.sin(t * 0.7) * 3 * baseScale;
    var gradY = cy - renderedBaseRadius * 0.16 + Math.cos(t * 0.7) * 3 * baseScale;
    var coreGrad = ctx.createRadialGradient(gradX, gradY, renderedBaseRadius * 0.05, cx, cy, renderedBaseRadius * 1.15);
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
      var s1x = cx + Math.sin(t * 1.1) * renderedBaseRadius * 0.28;
      var s1y = cy + Math.cos(t * 0.8) * renderedBaseRadius * 0.28;
      var n1 = ctx.createRadialGradient(s1x, s1y, 2 * baseScale, s1x, s1y, renderedBaseRadius * 0.52);
      n1.addColorStop(0, rgba(current.node1, current.node1Alpha));
      n1.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = n1;
      ctx.beginPath();
      ctx.arc(s1x, s1y, renderedBaseRadius * 0.52, 0, Math.PI * 2);
      ctx.fill();

      var s2x = cx + Math.cos(t * 1.3 + 1.5) * renderedBaseRadius * 0.22;
      var s2y = cy + Math.sin(t * 0.9 + 0.5) * renderedBaseRadius * 0.22;
      var n2 = ctx.createRadialGradient(s2x, s2y, 2 * baseScale, s2x, s2y, renderedBaseRadius * 0.42);
      n2.addColorStop(0, rgba(current.node2, current.node2Alpha));
      n2.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = n2;
      ctx.beginPath();
      ctx.arc(s2x, s2y, renderedBaseRadius * 0.42, 0, Math.PI * 2);
      ctx.fill();
    }

    // Voice oscilloscope, damped at the edges so it meets the rim cleanly
    ctx.beginPath();
    var amplitude = (vol - 1.0) * renderedBaseRadius * 0.38 + (speaker !== 'none' ? 5 : 2) * baseScale;
    var frequency = 0.08 + (vol - 1.0) * 0.04;
    for (var i = 0; i <= 80; i++) {
      var xOffset = -renderedBaseRadius + (i / 80) * (renderedBaseRadius * 2);
      var damp = Math.cos((xOffset / renderedBaseRadius) * (Math.PI / 2));
      var y = cy + Math.sin(xOffset * frequency + t * 4.0) * amplitude * damp;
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
    var specX = cx - renderedBaseRadius * 0.32;
    var specY = cy - renderedBaseRadius * 0.32;
    var specRad = renderedBaseRadius * 0.2;
    var spec = ctx.createRadialGradient(specX, specY, 0, specX, specY, specRad);
    spec.addColorStop(0, 'rgba(255,255,255,0.6)');
    spec.addColorStop(0.3, 'rgba(255,255,255,0.25)');
    spec.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(specX, specY, specRad, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Sparks on volume peaks
    if (speaker !== 'none' && vol > 1.03 && Math.random() < 0.22) {
      var angle = Math.random() * Math.PI * 2;
      var speed = (0.5 + Math.random() * 1.2) * baseScale;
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

    var alive: Spark[] = [];
    for (var s = 0; s < sparks.length; s++) {
      var p = sparks[s];
      p.x += p.vx;
      p.y += p.vy;
      p.vx += (Math.random() - 0.5) * 0.05 * baseScale;
      p.vy -= 0.01 * baseScale;
      p.life--;
      p.alpha = Math.max(0, p.life / p.maxLife) * 0.75;
      if (p.life > 0) alive.push(p);
    }
    sparks = alive;

    for (var d = 0; d < sparks.length; d++) {
      var sp = sparks[d];
      ctx.save();
      var sparkGrad = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, sp.radius);
      sparkGrad.addColorStop(0, sp.color);
      sparkGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sparkGrad;
      ctx.globalAlpha = sp.alpha;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    frame = window.requestAnimationFrame(render);
  }

  render();

  return {
    setVolume: function (v: number) { volume = 1.0 + Math.max(0, Math.min(1, v)) * 0.6; },
    setSpeaker: function (s: string) { speaker = s; },
    setStatus: function (s: string) { status = s; },
    stop: function () {
      running = false;
      if (frame) window.cancelAnimationFrame(frame);
    }
  };
}

/** The control surface the page uses; it never reaches into the orb's state. */
export interface OrbHandle {
  setVolume(volume: number): void;
  setSpeaker(speaker: string): void;
  setStatus(status: string): void;
  stop(): void;
}

