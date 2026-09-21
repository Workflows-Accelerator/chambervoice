// live/orb.ts
var ORB_PALETTES = {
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
    spark: [148, 163, 184]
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
    spark: [148, 163, 184]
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
    spark: [100, 116, 139]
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
    spark: [96, 165, 250]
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
    spark: [52, 211, 153]
  }
};
var PALETTES = ORB_PALETTES;
function createOrb(canvas) {
  const maybeCtx = canvas.getContext("2d");
  if (!maybeCtx) {
    return {
      setVolume: function() {
      },
      setSpeaker: function() {
      },
      setStatus: function() {
      },
      stop: function() {
      }
    };
  }
  const ctx = maybeCtx;
  var volume = 1;
  var speaker = "none";
  var status = "connecting";
  var frame = 0;
  var running = true;
  var t = 0;
  var sparks = [];
  var renderedBaseRadius = 64;
  var renderedDistortion = 0.015;
  var renderedDt = 8e-3;
  var lastWidth = 0;
  var lastHeight = 0;
  function clonePalette(p) {
    return {
      c0: p.c0.slice(),
      c1: p.c1.slice(),
      c2: p.c2.slice(),
      c3: p.c3.slice(),
      glow: p.glow.slice(),
      glowAlpha: p.glowAlpha,
      node1: p.node1.slice(),
      node1Alpha: p.node1Alpha,
      node2: p.node2.slice(),
      node2Alpha: p.node2Alpha,
      wave: p.wave.slice(),
      waveAlpha: p.waveAlpha,
      spark: p.spark.slice()
    };
  }
  var current = clonePalette(PALETTES.idle);
  function lerpVal(cur, target, speed) {
    return cur + (target - cur) * (speed === void 0 ? 0.06 : speed);
  }
  function lerpRGB(cur, target, speed) {
    return [
      lerpVal(cur[0], target[0], speed || 0.05),
      lerpVal(cur[1], target[1], speed || 0.05),
      lerpVal(cur[2], target[2], speed || 0.05)
    ];
  }
  function rgba(rgb, alpha) {
    return "rgba(" + Math.round(rgb[0]) + "," + Math.round(rgb[1]) + "," + Math.round(rgb[2]) + "," + (alpha === void 0 ? 1 : alpha) + ")";
  }
  function wobblyPoints(cx, cy, baseRadius, numPoints, timeVal, distortion) {
    var points = [];
    for (var i = 0; i < numPoints; i++) {
      var angle = i / numPoints * Math.PI * 2;
      var waveSum = Math.sin(timeVal * 1.3 + i * 0.8) * 0.45 + Math.cos(timeVal * 0.6 - i * 1.1) * 0.35 + Math.sin(timeVal * 2 + i * 0.5) * 0.2;
      var r = baseRadius * (1 + waveSum * distortion);
      points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    }
    return points;
  }
  function traceShape(points) {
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
    var targetDt = 8e-3;
    if (status === "paused") targetDt = 2e-3;
    else if (status === "connecting") targetDt = 0.012;
    else if (speaker !== "none") targetDt = 0.012 + (vol - 1) * 0.03;
    var targetBaseRadius = 64 * baseScale;
    if (status === "connecting") targetBaseRadius = (58 + Math.sin(t * 1.5) * 1.5) * baseScale;
    else if (speaker !== "none") targetBaseRadius = (62 + (vol - 1) * 22) * baseScale;
    else targetBaseRadius = (64 + Math.sin(t * 0.8) * 1) * baseScale;
    var targetDistortion = 0.015;
    if (status === "paused") targetDistortion = 5e-3;
    else if (status === "connecting") targetDistortion = 0.01;
    else if (speaker === "model") targetDistortion = 0.03 + (vol - 1) * 0.06;
    else if (speaker === "client") targetDistortion = 0.035 + (vol - 1) * 0.08;
    renderedBaseRadius = lerpVal(renderedBaseRadius, targetBaseRadius, 0.07);
    renderedDistortion = lerpVal(renderedDistortion, targetDistortion, 0.07);
    renderedDt = lerpVal(renderedDt, targetDt, 0.06);
    t += renderedDt;
    var target = PALETTES.idle;
    if (status === "connecting") target = PALETTES.connecting;
    else if (status === "paused") target = PALETTES.paused;
    else if (speaker === "model") target = PALETTES.model;
    else if (speaker === "client") target = PALETTES.client;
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
    ctx.save();
    var outerGlow = ctx.createRadialGradient(cx, cy, renderedBaseRadius * 0.5, cx, cy, renderedBaseRadius * 1.5);
    outerGlow.addColorStop(0, rgba(current.glow, current.glowAlpha));
    outerGlow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = outerGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, renderedBaseRadius * 1.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (status === "connecting") {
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
    if (status !== "paused") {
      ctx.save();
      traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 1.05, 8, t + 2.5, renderedDistortion * 0.65));
      ctx.fillStyle = rgba(current.glow, current.glowAlpha * 0.7);
      ctx.fill();
      ctx.restore();
    }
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
    ctx.globalCompositeOperation = "source-atop";
    if (status !== "paused") {
      var s1x = cx + Math.sin(t * 1.1) * renderedBaseRadius * 0.28;
      var s1y = cy + Math.cos(t * 0.8) * renderedBaseRadius * 0.28;
      var n1 = ctx.createRadialGradient(s1x, s1y, 2 * baseScale, s1x, s1y, renderedBaseRadius * 0.52);
      n1.addColorStop(0, rgba(current.node1, current.node1Alpha));
      n1.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = n1;
      ctx.beginPath();
      ctx.arc(s1x, s1y, renderedBaseRadius * 0.52, 0, Math.PI * 2);
      ctx.fill();
      var s2x = cx + Math.cos(t * 1.3 + 1.5) * renderedBaseRadius * 0.22;
      var s2y = cy + Math.sin(t * 0.9 + 0.5) * renderedBaseRadius * 0.22;
      var n2 = ctx.createRadialGradient(s2x, s2y, 2 * baseScale, s2x, s2y, renderedBaseRadius * 0.42);
      n2.addColorStop(0, rgba(current.node2, current.node2Alpha));
      n2.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = n2;
      ctx.beginPath();
      ctx.arc(s2x, s2y, renderedBaseRadius * 0.42, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    var amplitude = (vol - 1) * renderedBaseRadius * 0.38 + (speaker !== "none" ? 5 : 2) * baseScale;
    var frequency = 0.08 + (vol - 1) * 0.04;
    for (var i = 0; i <= 80; i++) {
      var xOffset = -renderedBaseRadius + i / 80 * (renderedBaseRadius * 2);
      var damp = Math.cos(xOffset / renderedBaseRadius * (Math.PI / 2));
      var y = cy + Math.sin(xOffset * frequency + t * 4) * amplitude * damp;
      if (i === 0) ctx.moveTo(cx + xOffset, y);
      else ctx.lineTo(cx + xOffset, y);
    }
    ctx.strokeStyle = rgba(current.wave, current.waveAlpha);
    ctx.lineWidth = (speaker !== "none" ? 2 : 1.2) * baseScale;
    ctx.stroke();
    ctx.globalCompositeOperation = "source-over";
    ctx.restore();
    ctx.save();
    var specX = cx - renderedBaseRadius * 0.32;
    var specY = cy - renderedBaseRadius * 0.32;
    var specRad = renderedBaseRadius * 0.2;
    var spec = ctx.createRadialGradient(specX, specY, 0, specX, specY, specRad);
    spec.addColorStop(0, "rgba(255,255,255,0.6)");
    spec.addColorStop(0.3, "rgba(255,255,255,0.25)");
    spec.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(specX, specY, specRad, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (speaker !== "none" && vol > 1.03 && Math.random() < 0.22) {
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
    var alive = [];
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
      sparkGrad.addColorStop(1, "rgba(255,255,255,0)");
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
    setVolume: function(v) {
      volume = 1 + Math.max(0, Math.min(1, v)) * 0.6;
    },
    setSpeaker: function(s) {
      speaker = s;
    },
    setStatus: function(s) {
      status = s;
    },
    stop: function() {
      running = false;
      if (frame) window.cancelAnimationFrame(frame);
    }
  };
}

// live/audio.ts
var TARGET_RATE = 16e3;
var OUTPUT_RATE = 24e3;
var WORKLET_URL = "/live/worklet.js";
var SILENT_WAV_URL = "/live/silence.wav";
function createAudioEngine(options) {
  const onChunk = options.onChunk || function() {
  };
  const onLevel = options.onLevel || function() {
  };
  const onPlaybackState = options.onPlaybackState || function() {
  };
  const onNotice = options.onNotice || function() {
  };
  let captureCtx = null;
  let playCtx = null;
  let stream = null;
  let sourceNode = null;
  let workletNode = null;
  let scriptNode = null;
  let silentGain = null;
  let silentAudio = null;
  let playHead = 0;
  let activeSources = [];
  let muted2 = false;
  let stopped2 = false;
  let wakeLock = null;
  let usingWorklet = false;
  function downsample(buffer, inputRate) {
    if (inputRate === TARGET_RATE) return buffer;
    var ratio = inputRate / TARGET_RATE;
    var length = Math.round(buffer.length / ratio);
    var result = new Float32Array(length);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < length) {
      var nextOffset = Math.round((offsetResult + 1) * ratio);
      var accum = 0;
      var count = 0;
      for (var i = offsetBuffer; i < nextOffset && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer] || 0;
      offsetResult++;
      offsetBuffer = nextOffset;
    }
    return result;
  }
  function toBase64Pcm16(floats) {
    var pcm = new Int16Array(floats.length);
    for (var i = 0; i < floats.length; i++) {
      var s = Math.max(-1, Math.min(1, floats[i]));
      pcm[i] = s < 0 ? s * 32768 : s * 32767;
    }
    var bytes = new Uint8Array(pcm.buffer);
    var binary = "";
    var len = bytes.length;
    for (var j = 0; j < len; j += 1024) {
      var sub = bytes.subarray(j, Math.min(j + 1024, len));
      binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
  }
  function requestWakeLock() {
    if (stopped2) return;
    if (!("wakeLock" in navigator)) return;
    try {
      navigator.wakeLock.request("screen").then(function(lock) {
        if (stopped2) {
          try {
            lock.release();
          } catch (e) {
          }
          return;
        }
        wakeLock = lock;
        lock.addEventListener("release", function() {
          wakeLock = null;
        });
      }).catch(function() {
      });
    } catch (e) {
    }
  }
  function releaseWakeLock() {
    if (!wakeLock) return;
    try {
      wakeLock.release();
    } catch (e) {
    }
    wakeLock = null;
  }
  function handleVisibility() {
    if (stopped2) return;
    requestWakeLock();
    if (silentAudio && silentAudio.paused && !stopped2) {
      try {
        silentAudio.play().catch(function() {
        });
      } catch (e) {
      }
    }
    var contexts = [captureCtx, playCtx];
    var resumed = false;
    for (var i = 0; i < contexts.length; i++) {
      var ctx = contexts[i];
      if (ctx && ctx.state === "suspended") {
        resumed = true;
        try {
          ctx.resume();
        } catch (e) {
        }
      }
    }
    if (resumed && document.visibilityState === "visible") {
      onNotice("Audio resumed after the screen was off.");
    }
  }
  function ensurePlayCtx() {
    if (!playCtx || playCtx.state === "closed") {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      playCtx = new Ctx({ sampleRate: OUTPUT_RATE });
    }
    if (playCtx.state === "suspended") playCtx.resume();
    return playCtx;
  }
  function playPcmChunk(base64) {
    if (stopped2) return;
    var ctx = ensurePlayCtx();
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var pcm = new Int16Array(bytes.buffer);
    if (!pcm.length) return;
    var buffer = ctx.createBuffer(1, pcm.length, OUTPUT_RATE);
    var channel = buffer.getChannelData(0);
    for (var j = 0; j < pcm.length; j++) channel[j] = pcm[j] / 32768;
    var src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    var now = ctx.currentTime;
    if (playHead < now) playHead = now + 0.03;
    src.start(playHead);
    playHead += buffer.duration;
    activeSources.push(src);
    src.onended = function() {
      var idx = activeSources.indexOf(src);
      if (idx !== -1) activeSources.splice(idx, 1);
      if (!activeSources.length) onPlaybackState(false);
    };
    onPlaybackState(true);
  }
  function stopPlayback() {
    for (var i = 0; i < activeSources.length; i++) {
      try {
        activeSources[i].stop();
      } catch (e) {
      }
    }
    activeSources = [];
    playHead = 0;
    onPlaybackState(false);
  }
  function playWakeChime(onDone) {
    function after(ms) {
      setTimeout(function() {
        if (onDone) onDone();
      }, ms);
    }
    if (stopped2) {
      after(0);
      return;
    }
    var ctx;
    try {
      ctx = ensurePlayCtx();
    } catch (e) {
      after(0);
      return;
    }
    var now = ctx.currentTime;
    var notes = [
      { freq: 659.25, at: 0, dur: 0.16 },
      { freq: 880, at: 0.18, dur: 0.3 }
    ];
    var total = 0.18 + 0.3;
    for (var i = 0; i < notes.length; i++) {
      var note = notes[i];
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.at);
      gain.gain.setValueAtTime(1e-4, now + note.at);
      gain.gain.exponentialRampToValueAtTime(0.22, now + note.at + 0.02);
      gain.gain.exponentialRampToValueAtTime(1e-4, now + note.at + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.at);
      osc.stop(now + note.at + note.dur + 0.03);
    }
    after(Math.round((total + 0.05) * 1e3));
  }
  function requireCapture() {
    if (!captureCtx || !sourceNode || !silentGain) {
      throw new Error("live audio: capture graph used before start()");
    }
    return { ctx: captureCtx, source: sourceNode, sink: silentGain };
  }
  function handleSamples(samples, rms) {
    onLevel(rms);
    if (stopped2 || muted2) return;
    onChunk(toBase64Pcm16(downsample(samples, requireCapture().ctx.sampleRate)));
  }
  function connectWorkletNode() {
    const { ctx, source, sink } = requireCapture();
    workletNode = new AudioWorkletNode(ctx, "chambervoice-capture");
    workletNode.port.onmessage = function(event) {
      var data = event.data;
      if (!data) return;
      if (data.samples) handleSamples(data.samples, data.rms);
      else onLevel(data.rms);
    };
    source.connect(workletNode);
    workletNode.connect(sink);
    usingWorklet = true;
  }
  function attachWorklet() {
    return requireCapture().ctx.audioWorklet.addModule(WORKLET_URL).then(connectWorkletNode).catch(function() {
      return fetch(WORKLET_URL).then(function(res) {
        return res.text();
      }).then(function(source) {
        var blob = new Blob([source], { type: "application/javascript" });
        var url = URL.createObjectURL(blob);
        return requireCapture().ctx.audioWorklet.addModule(url).then(function() {
          URL.revokeObjectURL(url);
          connectWorkletNode();
        }).catch(function(err) {
          URL.revokeObjectURL(url);
          throw err;
        });
      }).catch(function() {
        attachScriptProcessor();
      });
    });
  }
  function attachScriptProcessor() {
    const { ctx: capCtx, source: capSource, sink: capSink } = requireCapture();
    scriptNode = capCtx.createScriptProcessor(4096, 1, 1);
    var hangoverSamples = Math.round(capCtx.sampleRate * 0.6);
    var hangoverRemaining = 0;
    var isVoicing = false;
    scriptNode.onaudioprocess = function(event) {
      var out = event.outputBuffer.getChannelData(0);
      out.fill(0);
      if (stopped2) return;
      var input = event.inputBuffer.getChannelData(0);
      var sum = 0;
      for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
      var rms = Math.sqrt(sum / input.length);
      if (muted2) {
        onLevel(rms);
        return;
      }
      handleSamples(input, rms);
    };
    capSource.connect(scriptNode);
    scriptNode.connect(capSink);
    usingWorklet = false;
  }
  function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error("NO_MEDIA_DEVICES"));
    }
    stopped2 = false;
    muted2 = false;
    playHead = 0;
    activeSources = [];
    if (stream) {
      try {
        stream.getTracks().forEach(function(t) {
          t.stop();
        });
      } catch (e) {
      }
      stream = null;
    }
    if (captureCtx && captureCtx.state === "closed") {
      captureCtx = null;
    }
    if (playCtx && playCtx.state === "closed") {
      playCtx = null;
    }
    return navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    }).then(function(micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!captureCtx || captureCtx.state === "closed") {
        captureCtx = new Ctx();
      }
      if (captureCtx.state === "suspended") captureCtx.resume();
      ensurePlayCtx();
      sourceNode = captureCtx.createMediaStreamSource(stream);
      silentGain = captureCtx.createGain();
      silentGain.gain.value = 0;
      silentGain.connect(captureCtx.destination);
      document.addEventListener("visibilitychange", handleVisibility);
      window.addEventListener("pageshow", handleVisibility);
      window.addEventListener("focus", handleVisibility);
      if (captureCtx) {
        captureCtx.onstatechange = function() {
          if (!stopped2 && captureCtx && captureCtx.state === "suspended") {
            try {
              captureCtx.resume();
            } catch (e) {
            }
          }
        };
      }
      if (playCtx) {
        playCtx.onstatechange = function() {
          if (!stopped2 && playCtx && playCtx.state === "suspended") {
            try {
              playCtx.resume();
            } catch (e) {
            }
          }
        };
      }
      requestWakeLock();
      try {
        if (!silentAudio) {
          silentAudio = document.createElement("audio");
          silentAudio.setAttribute("playsinline", "");
          silentAudio.setAttribute("webkit-playsinline", "");
          silentAudio.loop = true;
          silentAudio.src = "/live/silence.wav";
          silentAudio.volume = 0.01;
          silentAudio.onpause = function() {
            if (!stopped2 && silentAudio) {
              setTimeout(function() {
                if (!stopped2 && silentAudio && silentAudio.paused) {
                  try {
                    silentAudio.play().catch(function() {
                    });
                  } catch (e) {
                  }
                }
              }, 100);
            }
          };
        }
        var playPromise = silentAudio.play();
        if (playPromise && playPromise.catch) {
          playPromise.catch(function() {
            if (silentAudio) {
              silentAudio.src = SILENT_WAV_URL;
              silentAudio.play().catch(function() {
              });
            }
          });
        }
      } catch (e) {
      }
      try {
        if ("mediaSession" in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: "ChamberVoice Call",
            artist: "OpenChamber"
          });
          navigator.mediaSession.playbackState = "playing";
        }
      } catch (e) {
      }
      if (captureCtx.audioWorklet && window.AudioWorkletNode) {
        return attachWorklet();
      }
      attachScriptProcessor();
      return void 0;
    });
  }
  function setMuted(next) {
    muted2 = next;
    if (workletNode) workletNode.port.postMessage({ muted: next });
  }
  function teardown2() {
    stopped2 = true;
    document.removeEventListener("visibilitychange", handleVisibility);
    window.removeEventListener("pageshow", handleVisibility);
    window.removeEventListener("focus", handleVisibility);
    if (captureCtx) {
      captureCtx.onstatechange = null;
    }
    if (playCtx) {
      playCtx.onstatechange = null;
    }
    if (silentAudio) {
      try {
        silentAudio.onpause = null;
        silentAudio.pause();
        silentAudio.removeAttribute("src");
        silentAudio.load();
      } catch (e) {
      }
      silentAudio = null;
    }
    try {
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "none";
      }
    } catch (e) {
    }
    releaseWakeLock();
    stopPlayback();
    if (workletNode) {
      try {
        workletNode.disconnect();
        workletNode.port.onmessage = null;
      } catch (e) {
      }
      workletNode = null;
    }
    if (scriptNode) {
      try {
        scriptNode.disconnect();
      } catch (e) {
      }
      scriptNode = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch (e) {
      }
      sourceNode = null;
    }
    if (silentGain) {
      try {
        silentGain.disconnect();
      } catch (e) {
      }
      silentGain = null;
    }
    if (stream) {
      stream.getTracks().forEach(function(track) {
        track.stop();
      });
      stream = null;
    }
    if (captureCtx) {
      try {
        captureCtx.close();
      } catch (e) {
      }
      captureCtx = null;
    }
    if (playCtx) {
      try {
        playCtx.close();
      } catch (e) {
      }
      playCtx = null;
    }
  }
  return {
    start,
    setMuted,
    playPcmChunk,
    stopPlayback,
    playWakeChime,
    teardown: teardown2,
    isUsingWorklet: function() {
      return usingWorklet;
    },
    hasWakeLock: function() {
      return Boolean(wakeLock);
    }
  };
}

// live/config.ts
var DEFAULTS = {
  token: "",
  wsPath: "/live/ws",
  needsAuth: false
};
function readLiveConfig() {
  const el = document.getElementById("live-config");
  if (!el || !el.textContent) return { ...DEFAULTS };
  try {
    const parsed = JSON.parse(el.textContent);
    return {
      token: typeof parsed.token === "string" ? parsed.token : DEFAULTS.token,
      wsPath: typeof parsed.wsPath === "string" ? parsed.wsPath : DEFAULTS.wsPath,
      needsAuth: parsed.needsAuth === true
    };
  } catch {
    return { ...DEFAULTS, needsAuth: true };
  }
}

// live/dom.ts
function mustFind(id) {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(
      `live: required element #${id} is missing from the page. The markup and the client bundle are out of sync.`
    );
  }
  return el;
}
function findOptional(id) {
  return document.getElementById(id);
}

// live/main.ts
var liveConfig = readLiveConfig();
var WS_PATH = liveConfig.wsPath;
var NEEDS_AUTH = liveConfig.needsAuth;
var TOKEN = liveConfig.token;
var statusPill = mustFind("statusPill");
var statusText = mustFind("statusText");
var voiceState = mustFind("voiceState");
var voiceHint = mustFind("voiceHint");
var captions = mustFind("captions");
var costEl = mustFind("cost");
var callDurationEl = findOptional("callDuration");
var callStartedAtClient = 0;
var standbySavedSecondsClient = 0;
function formatDurationClock(totalSecs) {
  if (!totalSecs || totalSecs <= 0 || isNaN(totalSecs)) return "00:00";
  var sec = Math.max(0, Math.floor(totalSecs));
  var m = Math.floor(sec / 60);
  var s = sec % 60;
  var mm = m < 10 ? "0" + m : "" + m;
  var ss = s < 10 ? "0" + s : "" + s;
  return mm + ":" + ss;
}
var sessionList = mustFind("sessionList");
var sessionCount = mustFind("sessionCount");
var btnMute = mustFind("btnMute");
var muteLabel = findOptional("muteLabel");
var muteCell = findOptional("muteCell");
var btnHangUp = mustFind("btnHangUp");
var hangCell = findOptional("hangCell");
var standbyCell = findOptional("standbyCell");
var btnStandby = findOptional("btnStandby");
var wakeCell = findOptional("wakeCell");
var btnWake = findOptional("btnWake");
var btnReset = findOptional("btnReset");
var btnResume = findOptional("btnResume");
var sheet = mustFind("sheet");
var scrim = mustFind("scrim");
var noticeEl = mustFind("notice");
var projectSelect = findOptional("projectSelect");
var btnCloseWindow = findOptional("btnCloseWindow");
var authModal = findOptional("authModal");
var authPassword = findOptional("authPassword");
var authError = findOptional("authError");
var btnAuthSubmit = findOptional("btnAuthSubmit");
var taskSheet = findOptional("taskSheet");
var taskList = mustFind("taskList");
var taskSheetClose = findOptional("taskSheetClose");
var linkTaskboard = findOptional("linkTaskboard");
var costSheet = findOptional("costSheet");
var costSheetClose = findOptional("costSheetClose");
var btnCostDetails = findOptional("btnCostDetails");
var errorCard = mustFind("errorCard");
var errorTitle = findOptional("errorTitle");
var errorText = findOptional("errorText");
var btnDismissError = findOptional("btnDismissError");
var btnCopyError = findOptional("btnCopyError");
var btnCopyErrorLabel = findOptional("btnCopyErrorLabel");
var lastErrorDetail = "";
var isDesktopWindow = Boolean(window.opener || window.innerWidth > 800 && !(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches));
if (isDesktopWindow && btnCloseWindow) {
  btnCloseWindow.style.display = "inline-flex";
}
if (btnCloseWindow) {
  btnCloseWindow.addEventListener("click", function() {
    try {
      window.close();
    } catch (e) {
    }
    setStage("Window closed", "You can safely close this browser tab");
  });
}
var ws = null;
var muted = false;
var stopped = false;
var standby = false;
var speaking = false;
var turns = {};
var noticeTimer = null;
var orb = createOrb(mustFind("orb"));
orb.setStatus("connecting");
function setStatus(cls, text) {
  statusPill.className = "pill" + (cls ? " " + cls : "");
  statusText.textContent = text;
}
function setStage(state, hint) {
  voiceState.textContent = state;
  if (hint !== void 0) voiceHint.textContent = hint;
}
function setCallControls(mode) {
  var active = mode === "active";
  var sleeping = mode === "standby";
  var stoppedMode = mode === "stopped";
  if (muteCell) muteCell.style.display = active ? "flex" : "none";
  if (hangCell) hangCell.style.display = active || sleeping ? "flex" : "none";
  if (standbyCell) standbyCell.style.display = active ? "flex" : "none";
  if (wakeCell) wakeCell.style.display = sleeping ? "flex" : "none";
  if (btnReset) btnReset.style.display = stoppedMode ? "inline-flex" : "none";
  if (btnResume) btnResume.style.display = stoppedMode ? "inline-flex" : "none";
}
function resetTranscript() {
  turns = {};
  captions.innerHTML = "";
  captions.scrollTop = 0;
  document.body.classList.remove("has-captions");
}
function setMuteVisual(isMuted) {
  if (btnMute) {
    btnMute.classList.toggle("muted-active", isMuted);
    btnMute.classList.toggle("on", isMuted);
  }
  if (muteCell) muteCell.classList.toggle("is-muted", isMuted);
  if (muteLabel) muteLabel.textContent = isMuted ? "Muted" : "Mute";
}
var standbyCountdownTimer = null;
function clearStandbyCountdown() {
  if (standbyCountdownTimer) {
    clearInterval(standbyCountdownTimer);
    standbyCountdownTimer = null;
  }
}
function enterStandby(reason, waitSeconds, deadline) {
  if (standby || stopped) return;
  standby = true;
  muted = true;
  audio.setMuted(true);
  setMuteVisual(true);
  orb.setStatus("paused");
  setStatus("standby", "Standby");
  clearStandbyCountdown();
  var effectiveDeadline = typeof deadline === "number" && deadline > Date.now() ? deadline : typeof waitSeconds === "number" && waitSeconds > 0 ? Date.now() + waitSeconds * 1e3 : null;
  if (effectiveDeadline && effectiveDeadline > Date.now()) {
    const targetDeadline = effectiveDeadline;
    var updateCountdown = function() {
      if (!standby) {
        clearStandbyCountdown();
        return;
      }
      var remainingSec = Math.max(0, Math.ceil((targetDeadline - Date.now()) / 1e3));
      var timerNote = "Waking in " + remainingSec + "s" + (reason ? " (" + reason + ")" : "");
      setStage("Standby", timerNote);
      if (remainingSec <= 0) {
        clearStandbyCountdown();
      }
    };
    updateCountdown();
    standbyCountdownTimer = setInterval(updateCountdown, 1e3);
  } else if (typeof waitSeconds === "number" && waitSeconds > 0) {
    setStage("Standby", "Waking in " + Math.round(waitSeconds) + "s" + (reason ? " (" + reason + ")" : ""));
  } else {
    setStage("Standby", reason || "Waiting for a session to finish or need attention");
  }
  setCallControls("standby");
  send({ type: "control", action: "standby", payload: { reason: reason || "", wait_seconds: waitSeconds } });
}
function wakeFromStandby(source) {
  clearStandbyCountdown();
  if (!standby) return;
  standby = false;
  setStage("Waking up...", "");
  var finish = function() {
    if (stopped) return;
    muted = false;
    audio.setMuted(false);
    setMuteVisual(false);
    orb.setStatus("connected");
    setStatus("live", "Listening");
    setStage("Listening", "Say what you need");
    setCallControls("active");
    send({ type: "control", action: "wake" });
    if (source === "alert") notify("A session needs attention");
  };
  if (typeof audio.playWakeChime === "function") audio.playWakeChime(finish);
  else finish();
}
function copyText(text, onCopied) {
  if (!text) return;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(text).then(onCopied).catch(fallback);
  } else {
    fallback();
  }
  function fallback() {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "absolute";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      onCopied();
    } catch (e) {
    }
  }
}
function showError(title, detail) {
  if (!errorCard || !detail) return;
  lastErrorDetail = String(detail);
  if (errorTitle) errorTitle.textContent = title || "Error";
  if (errorText) errorText.textContent = lastErrorDetail;
  if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = "Copy error";
  errorCard.classList.add("visible");
}
function hideError() {
  if (!errorCard) return;
  errorCard.classList.remove("visible");
  lastErrorDetail = "";
}
if (btnDismissError) {
  btnDismissError.addEventListener("click", hideError);
}
if (btnCopyError) {
  btnCopyError.addEventListener("click", function() {
    copyText(lastErrorDetail, function() {
      if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = "Copied";
      notify("Copied error to clipboard");
      setTimeout(function() {
        if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = "Copy error";
      }, 2e3);
    });
  });
}
function notify(text, kind) {
  noticeEl.textContent = text;
  noticeEl.className = "notice show" + (kind ? " " + kind : "");
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(function() {
    noticeEl.className = "notice" + (kind ? " " + kind : "");
  }, 5200);
}
function clearEmpty(node) {
  var empty = node.querySelector(".empty");
  if (empty) empty.remove();
}
function appendCaption(role, text, turnId, isFinal) {
  if (role === "user") noteUserActivity();
  var isNearBottom = captions.scrollHeight - captions.scrollTop - captions.clientHeight < 100;
  if (turnId && turns[turnId]) {
    var open = turns[turnId];
    if (text) appendWords(open, text, role === "model");
    if (isFinal) {
      open.classList.remove("streaming");
      delete turns[turnId];
    }
    if (isNearBottom) captions.scrollTop = captions.scrollHeight;
    return;
  }
  if (!text) return;
  clearEmpty(captions);
  document.body.classList.add("has-captions");
  var p = document.createElement("p");
  var cls = role === "tool" ? "log" : role;
  p.className = "caption " + cls;
  if (role === "tool") {
    if (text.indexOf("[Error]") === 0) {
      p.classList.add("err");
      p.title = "Tap to copy error";
      p.addEventListener("click", function() {
        copyText(text.slice(7).trim(), function() {
          notify("Copied error to clipboard");
        });
      });
      showError("Tool error", text.slice(7).trim());
    } else if (text.indexOf("[Success]") === 0 || text.indexOf("[Connected]") === 0) p.classList.add("ok");
    else if (text.indexOf("[Tool]") === 0) p.classList.add("tool");
    else if (text.indexOf("[Supervisor]") === 0) p.classList.add("supervisor");
  }
  appendWords(p, text, role === "model");
  captions.appendChild(p);
  if (turnId && !isFinal) {
    p.classList.add("streaming");
    turns[turnId] = p;
  }
  while (captions.children.length > 500 && captions.firstChild) captions.removeChild(captions.firstChild);
  if (isNearBottom) captions.scrollTop = captions.scrollHeight;
}
function appendWords(node, text, animate) {
  if (!animate) {
    node.appendChild(document.createTextNode(text));
    return;
  }
  var words = text.split(/(\\s+)/);
  for (var i = 0; i < words.length; i++) {
    if (!words[i]) continue;
    if (/^\\s+$/.test(words[i])) {
      node.appendChild(document.createTextNode(words[i]));
      continue;
    }
    var span = document.createElement("span");
    span.className = "w";
    span.textContent = words[i];
    span.style.animationDelay = Math.min(i * 28, 400) + "ms";
    node.appendChild(span);
  }
}
function formatDuration(ms) {
  if (ms === null || ms === void 0) return "";
  var s = Math.floor(ms / 1e3);
  if (s < 60) return s + "s";
  var m = Math.floor(s / 60);
  if (m < 60) return m + "m";
  var h = Math.floor(m / 60);
  if (h < 24) return h + "h";
  return Math.floor(h / 24) + "d";
}
var lastSessionListSignature = "";
function renderSessions(list) {
  sessionCount.textContent = String(list.length);
  const tabCount1 = findOptional("tabSessionCount");
  if (tabCount1) tabCount1.textContent = String(list.length);
  const tabCount2 = findOptional("tabSessionCountTasks");
  if (tabCount2) tabCount2.textContent = String(list.length);
  var needing = 0;
  for (var n = 0; n < list.length; n++) {
    var a = list[n].activity;
    if (a === "waiting-permission" || a === "waiting-question") needing++;
  }
  sessionCount.className = needing > 0 ? "count alert" : "count";
  if (!list.length) {
    if (lastSessionListSignature !== "__empty__") {
      sessionList.innerHTML = '<div class="empty">No sessions yet.</div>';
      lastSessionListSignature = "__empty__";
    }
    return;
  }
  const structureSig = list.map(function(s2) {
    return String(s2.id) + ":" + String(s2.activity || "") + ":" + String(s2.title || "") + ":" + String(s2.worktree || "");
  }).join("|");
  const existingItems = sessionList.querySelectorAll(".session");
  if (structureSig === lastSessionListSignature && existingItems.length === list.length) {
    for (var j = 0; j < list.length; j++) {
      var itemS = list[j];
      var itemEl = existingItems[j];
      var whenEl = itemEl.querySelector(".session-when");
      if (whenEl) {
        var isBusy = itemS.activity === "busy" || itemS.activity === "running";
        var isWait = itemS.activity === "waiting-permission" || itemS.activity === "waiting-question";
        whenEl.className = "session-when" + (isBusy ? " busy" : isWait ? " waiting" : "");
        whenEl.textContent = isBusy ? "working" : isWait ? "needs you" : formatDuration(itemS.idleMs);
      }
    }
    return;
  }
  lastSessionListSignature = structureSig;
  sessionList.innerHTML = "";
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    var activity = s.activity || "unknown";
    var item = document.createElement("div");
    item.className = "session s-" + String(activity).replace(/[^a-z-]/gi, "");
    var top = document.createElement("div");
    top.className = "session-top";
    var name = document.createElement("div");
    name.className = "session-name";
    name.textContent = s.title || s.id;
    var when = document.createElement("span");
    var busy = activity === "busy" || activity === "running";
    var waiting = activity === "waiting-permission" || activity === "waiting-question";
    when.className = "session-when" + (busy ? " busy" : waiting ? " waiting" : "");
    when.textContent = busy ? "working" : waiting ? "needs you" : formatDuration(s.idleMs);
    top.appendChild(name);
    top.appendChild(when);
    item.appendChild(top);
    var sub = document.createElement("div");
    sub.className = "session-sub";
    sub.textContent = s.worktree ? s.worktree : activity;
    item.appendChild(sub);
    sessionList.appendChild(item);
  }
}
function isDesktopLayout() {
  return typeof window !== "undefined" && Boolean(window.matchMedia && window.matchMedia("(min-width: 900px) and (min-height: 560px)").matches);
}
function showSessionsTab() {
  document.body.classList.remove("show-tasks-tab");
  if (linkTaskboard) linkTaskboard.classList.remove("active");
  const t1 = findOptional("tabSessions");
  const t2 = findOptional("tabTasks");
  const t3 = findOptional("tabSessionsFromTasks");
  const t4 = findOptional("tabTasksFromTasks");
  if (t1) {
    t1.classList.add("active");
    t1.setAttribute("aria-selected", "true");
  }
  if (t2) {
    t2.classList.remove("active");
    t2.setAttribute("aria-selected", "false");
  }
  if (t3) {
    t3.classList.add("active");
    t3.setAttribute("aria-selected", "true");
  }
  if (t4) {
    t4.classList.remove("active");
    t4.setAttribute("aria-selected", "false");
  }
  if (!isDesktopLayout()) {
    openSheet();
  }
}
function showTasksTab() {
  document.body.classList.add("show-tasks-tab");
  if (linkTaskboard) linkTaskboard.classList.add("active");
  const t1 = findOptional("tabSessions");
  const t2 = findOptional("tabTasks");
  const t3 = findOptional("tabSessionsFromTasks");
  const t4 = findOptional("tabTasksFromTasks");
  if (t1) {
    t1.classList.remove("active");
    t1.setAttribute("aria-selected", "false");
  }
  if (t2) {
    t2.classList.add("active");
    t2.setAttribute("aria-selected", "true");
  }
  if (t3) {
    t3.classList.remove("active");
    t3.setAttribute("aria-selected", "false");
  }
  if (t4) {
    t4.classList.add("active");
    t4.setAttribute("aria-selected", "true");
  }
  loadTasks();
  if (!isDesktopLayout()) {
    openTaskSheet();
  }
}
function openSheet() {
  closeCostSheet();
  if (isDesktopLayout()) {
    showSessionsTab();
    return;
  }
  closeTaskSheet();
  sheet.style.height = "";
  sheet.classList.add("open");
  scrim.classList.add("open");
}
function closeSheet() {
  sheet.classList.remove("open");
  if (isDesktopLayout()) return;
  if ((!taskSheet || !taskSheet.classList.contains("open")) && (!costSheet || !costSheet.classList.contains("open"))) {
    scrim.classList.remove("open");
  }
}
function openTaskSheet() {
  closeCostSheet();
  if (isDesktopLayout()) {
    showTasksTab();
    return;
  }
  closeSheet();
  if (taskSheet) {
    taskSheet.style.height = "";
    taskSheet.classList.add("open");
  }
  scrim.classList.add("open");
  loadTasks();
}
function closeTaskSheet() {
  if (taskSheet) taskSheet.classList.remove("open");
  if (isDesktopLayout()) {
    showSessionsTab();
    return;
  }
  if ((!sheet || !sheet.classList.contains("open")) && (!costSheet || !costSheet.classList.contains("open"))) {
    scrim.classList.remove("open");
  }
}
function openCostSheet() {
  closeSheet();
  closeTaskSheet();
  if (costSheet) {
    costSheet.style.height = "";
    costSheet.classList.add("open");
  }
  scrim.classList.add("open");
}
function closeCostSheet() {
  if (costSheet) costSheet.classList.remove("open");
  if (isDesktopLayout()) {
    scrim.classList.remove("open");
    return;
  }
  if ((!sheet || !sheet.classList.contains("open")) && (!taskSheet || !taskSheet.classList.contains("open"))) {
    scrim.classList.remove("open");
  }
}
mustFind("sheetOpen").addEventListener("click", openSheet);
mustFind("sheetClose").addEventListener("click", closeSheet);
if (taskSheetClose) taskSheetClose.addEventListener("click", closeTaskSheet);
if (costSheetClose) costSheetClose.addEventListener("click", closeCostSheet);
var tabSessions = findOptional("tabSessions");
var tabTasks = findOptional("tabTasks");
var tabSessionsFromTasks = findOptional("tabSessionsFromTasks");
var tabTasksFromTasks = findOptional("tabTasksFromTasks");
if (tabSessions) tabSessions.addEventListener("click", () => showSessionsTab());
if (tabTasks) tabTasks.addEventListener("click", () => showTasksTab());
if (tabSessionsFromTasks) tabSessionsFromTasks.addEventListener("click", () => showSessionsTab());
if (tabTasksFromTasks) tabTasksFromTasks.addEventListener("click", () => showTasksTab());
if (btnCostDetails) {
  btnCostDetails.addEventListener("click", function(e) {
    e.preventDefault();
    openCostSheet();
  });
}
if (linkTaskboard) {
  linkTaskboard.addEventListener("click", function(e) {
    e.preventDefault();
    if (isDesktopLayout() && document.body.classList.contains("show-tasks-tab")) {
      showSessionsTab();
    } else {
      openTaskSheet();
    }
  });
}
scrim.addEventListener("click", function() {
  if (isDesktopLayout()) {
    closeCostSheet();
    return;
  }
  closeSheet();
  closeTaskSheet();
  closeCostSheet();
});
window.addEventListener("keydown", function(e) {
  if (e.key === "Escape") {
    closeCostSheet();
    if (!isDesktopLayout()) {
      closeTaskSheet();
    }
  }
});
var SHEET_SNAPS = ["35dvh", "75dvh", "95dvh"];
function attachSheetDrag(el) {
  if (!el) return;
  var grip = el.querySelector(".sheet-grip");
  var head = el.querySelector(".sheet-head");
  var startY = 0;
  var startH = 0;
  var lastY = 0;
  var lastT = 0;
  var velocity = 0;
  var dragging = false;
  function onStart(e) {
    if (isDesktopLayout()) return;
    if (!el.classList.contains("open")) return;
    if (e.target instanceof Element && e.target.closest("button")) return;
    var t = "touches" in e ? e.touches[0] : null;
    if (!t) return;
    dragging = true;
    startY = t.clientY;
    lastY = t.clientY;
    lastT = Date.now();
    velocity = 0;
    startH = el.getBoundingClientRect().height;
    el.classList.add("dragging");
    el.style.height = startH + "px";
  }
  function onMove(e) {
    if (!dragging) return;
    var t = "touches" in e ? e.touches[0] : null;
    if (!t) return;
    var next = startH + (startY - t.clientY);
    var max = window.innerHeight;
    if (next < 90) next = 90;
    if (next > max) next = max;
    el.style.height = next + "px";
    var now = Date.now();
    var dt = now - lastT;
    if (dt > 0) velocity = (lastY - t.clientY) / dt;
    lastY = t.clientY;
    lastT = now;
    if (e.cancelable) e.preventDefault();
  }
  function onEnd() {
    if (!dragging) return;
    dragging = false;
    el.classList.remove("dragging");
    var vh = window.innerHeight / 100;
    var current = el.getBoundingClientRect().height / vh;
    if (current < 25 || current < 45 && velocity < -0.6) {
      el.style.height = "";
      if (el === taskSheet) closeTaskSheet();
      else if (el === costSheet) closeCostSheet();
      else closeSheet();
      return;
    }
    var projected = current + velocity * 90;
    var snap = SHEET_SNAPS[1];
    var best = Infinity;
    for (var i = 0; i < SHEET_SNAPS.length; i++) {
      var d = Math.abs(parseFloat(SHEET_SNAPS[i]) - projected);
      if (d < best) {
        best = d;
        snap = SHEET_SNAPS[i];
      }
    }
    el.style.height = snap;
  }
  function onDoubleTap(e) {
    if (isDesktopLayout()) return;
    if (e.target instanceof Element && e.target.closest("button")) return;
    var vh = window.innerHeight / 100;
    var current = el.getBoundingClientRect().height / vh;
    var idx = 0;
    for (var i = 0; i < SHEET_SNAPS.length; i++) {
      if (parseFloat(SHEET_SNAPS[i]) <= current + 2) idx = i;
    }
    el.style.height = SHEET_SNAPS[(idx + 1) % SHEET_SNAPS.length];
  }
  var handles = grip ? [grip, head] : [head];
  for (var h = 0; h < handles.length; h++) {
    var node = handles[h];
    if (!node) continue;
    node.addEventListener("touchstart", onStart, { passive: true });
    node.addEventListener("touchmove", onMove, { passive: false });
    node.addEventListener("touchend", onEnd);
    node.addEventListener("touchcancel", onEnd);
    node.addEventListener("dblclick", onDoubleTap);
  }
}
attachSheetDrag(sheet);
if (taskSheet) attachSheetDrag(taskSheet);
if (costSheet) attachSheetDrag(costSheet);
function loadTasks() {
  if (!taskList) return;
  taskList.innerHTML = '<div class="empty">Loading tasks...</div>';
  var url = "/live/tasks" + (TOKEN ? "?token=" + encodeURIComponent(TOKEN) : "");
  fetch(url).then(function(res) {
    return res.json();
  }).then(function(data) {
    renderTasks(data && data.tasks ? data.tasks : [], data && data.repo ? data.repo : "");
  }).catch(function(err) {
    taskList.innerHTML = '<div class="empty">Unable to load tasks: ' + (err.message || "Error") + "</div>";
  });
}
var TASK_LABEL_COLORS = {
  bug: "#f85149",
  critical: "#f85149",
  urgent: "#f85149",
  "priority:critical": "#f85149",
  feature: "#58a6ff",
  enhancement: "#58a6ff",
  "priority:high": "#f0883e",
  high: "#f0883e",
  "priority:medium": "#d29922",
  priority: "#d29922",
  good: "#3fb950",
  documentation: "#3fb950",
  docs: "#3fb950",
  question: "#a371f7",
  design: "#db61a2",
  frontend: "#39c5cf"
};
var TASK_FALLBACK_COLORS = ["#58a6ff", "#3fb950", "#d29922", "#f85149", "#a371f7", "#db61a2", "#39c5cf"];
function taskLabelColor(name) {
  var key = String(name || "").toLowerCase().trim();
  if (TASK_LABEL_COLORS[key]) return TASK_LABEL_COLORS[key];
  var hash = 0;
  for (var i = 0; i < key.length; i++) hash = hash * 31 + key.charCodeAt(i) >>> 0;
  return TASK_FALLBACK_COLORS[hash % TASK_FALLBACK_COLORS.length];
}
function taskLabelName(label) {
  if (!label) return "";
  if (typeof label === "string") return label;
  const named = label;
  return typeof named.name === "string" ? named.name : "";
}
function taskLabelHex(label) {
  const coloured = label;
  if (coloured && typeof label === "object" && coloured.color) {
    var raw = String(coloured.color).replace("#", "").trim();
    if (/^[0-9a-fA-F]{6}$/.test(raw)) return "#" + raw;
    if (/^[0-9a-fA-F]{3}$/.test(raw)) return "#" + raw;
  }
  return taskLabelColor(taskLabelName(label));
}
function renderTasks(tasks, repo) {
  if (!taskList) return;
  taskList.innerHTML = "";
  const titleEl = findOptional("taskSheetTitle");
  if (titleEl) {
    titleEl.textContent = repo ? "Tasks (" + repo + ")" : "Task Board";
  }
  const countStr = String(tasks ? tasks.length : 0);
  const tabTask1 = findOptional("tabTaskCount");
  if (tabTask1) tabTask1.textContent = countStr;
  const tabTask2 = findOptional("tabTaskCountTasks");
  if (tabTask2) tabTask2.textContent = countStr;
  if (!tasks || !tasks.length) {
    var empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No open tasks on the board.";
    taskList.appendChild(empty);
    return;
  }
  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i];
    var card = document.createElement("div");
    card.className = "task-card";
    var top = document.createElement("div");
    top.className = "task-card-top";
    var idWrap = document.createElement("div");
    idWrap.className = "task-id-wrap";
    var num = document.createElement("span");
    num.className = "task-num";
    num.textContent = "#" + t.number;
    idWrap.appendChild(num);
    if (repo) {
      var repoTag = document.createElement("span");
      repoTag.className = "task-repo";
      repoTag.textContent = repo;
      idWrap.appendChild(repoTag);
    }
    var state = document.createElement("span");
    var isClosed = String(t.state || "").toLowerCase() === "closed";
    state.className = "task-state" + (isClosed ? " closed" : "");
    state.textContent = isClosed ? "CLOSED" : "OPEN";
    top.appendChild(idWrap);
    top.appendChild(state);
    card.appendChild(top);
    var title = document.createElement("div");
    title.className = "task-title";
    title.textContent = t.title;
    card.appendChild(title);
    if (Array.isArray(t.labels) && t.labels.length) {
      var labelsWrap = document.createElement("div");
      labelsWrap.className = "task-labels";
      for (var j = 0; j < t.labels.length; j++) {
        var name = taskLabelName(t.labels[j]);
        if (!name) continue;
        var hex = taskLabelHex(t.labels[j]);
        var chip = document.createElement("span");
        chip.className = "task-label";
        chip.textContent = name;
        chip.style.background = hex + "22";
        chip.style.color = hex;
        chip.style.border = "1px solid " + hex + "55";
        labelsWrap.appendChild(chip);
      }
      if (labelsWrap.children.length) card.appendChild(labelsWrap);
    }
    taskList.appendChild(card);
  }
}
var audio = createAudioEngine({
  onChunk: function(pcmBase64) {
    send({ type: "audioInput", pcmBase64 });
  },
  onLevel: function(rms) {
    if (speaking) return;
    orb.setVolume(Math.min(1, rms * 5));
    orb.setSpeaker(muted ? "none" : rms > 0.04 ? "client" : "none");
  },
  onPlaybackState: function(isPlaying) {
    speaking = isPlaying;
    if (isPlaying) {
      orb.setSpeaker("model");
      orb.setVolume(0.55);
      setStatus("speaking", "Speaking");
      setStage("Speaking", "Interrupt any time by talking");
    } else {
      orb.setSpeaker("none");
      orb.setVolume(0);
      if (stopped) return;
      if (muted) {
        setStatus("muted", "Muted");
        setStage("Muted", "Tap the microphone to speak again");
      } else {
        setStatus("live", "Listening");
        setStage("Listening", "Say what you need");
      }
    }
  },
  onNotice: function(text) {
    notify(text);
  }
});
function send(message) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}
function formatCompact(num) {
  if (!num || num <= 0) return "0";
  if (num >= 1e6) return (num / 1e6).toFixed(1).replace(/\\.0$/, "") + "M";
  if (num >= 1e3) return (num / 1e3).toFixed(1).replace(/\\.0$/, "") + "k";
  return String(num);
}
function updateCost(costData, usageData, compactionData) {
  if (!costData && !usageData && !compactionData) return;
  if (costData) {
    var text = costData.formatted && costData.formatted.total || (typeof costData.totalCost === "number" ? "$" + costData.totalCost.toFixed(4) : "");
    if (text) costEl.textContent = text;
    const elCsTotal = findOptional("csTotalCost");
    if (elCsTotal && text) elCsTotal.textContent = text;
    const elCsModel = findOptional("csModelName");
    if (elCsModel && costData.model) elCsModel.textContent = costData.model;
    if (costData.formatted) {
      const elAudioIn = findOptional("csAudioInVal");
      if (elAudioIn && costData.formatted.inputAudio) elAudioIn.textContent = costData.formatted.inputAudio;
      const elAudioOut = findOptional("csAudioOutVal");
      if (elAudioOut && costData.formatted.outputAudio) elAudioOut.textContent = costData.formatted.outputAudio;
      const elTextIn = findOptional("csTextInVal");
      if (elTextIn && costData.formatted.inputText) elTextIn.textContent = costData.formatted.inputText;
      const elThink = findOptional("csThinkVal");
      if (elThink && costData.formatted.outputText) elThink.textContent = costData.formatted.outputText;
    }
    const elStandbySaved = findOptional("csStandbySaved");
    const elStandbyTime = findOptional("csStandbyTime");
    if (elStandbySaved && typeof costData.standbySavedUsd === "number") {
      elStandbySaved.textContent = "$" + costData.standbySavedUsd.toFixed(4);
    }
    if (elStandbyTime && typeof costData.standbySavedSeconds === "number") {
      var mins = Math.floor(costData.standbySavedSeconds / 60);
      var secs = Math.round(costData.standbySavedSeconds % 60);
      elStandbyTime.textContent = (mins > 0 ? mins + "m " : "") + secs + "s cold sleep ($0 token burn)";
    }
    if (typeof costData.callStartedAt === "number" && costData.callStartedAt > 0) {
      callStartedAtClient = costData.callStartedAt;
    }
    if (typeof costData.standbySavedSeconds === "number") {
      standbySavedSecondsClient = costData.standbySavedSeconds;
    }
    var durSecs = typeof costData.callDurationSeconds === "number" ? costData.callDurationSeconds : callStartedAtClient > 0 ? (Date.now() - callStartedAtClient) / 1e3 : 0;
    var clockText = formatDurationClock(durSecs);
    if (callDurationEl) callDurationEl.textContent = clockText;
    const elCsCallDurVal = findOptional("csCallDurationVal");
    if (elCsCallDurVal) elCsCallDurVal.textContent = clockText;
    const elCsCallDurSub = findOptional("csCallDurationSub");
    if (elCsCallDurSub) {
      var actSecs = typeof costData.activeCallSeconds === "number" ? costData.activeCallSeconds : Math.max(0, durSecs - standbySavedSecondsClient);
      elCsCallDurSub.textContent = formatDurationClock(actSecs) + " active";
    }
  }
  if (usageData) {
    const elAudioInTok = findOptional("csAudioInTok");
    if (elAudioInTok) elAudioInTok.textContent = formatCompact(usageData.inputAudioTokens || 0) + " tokens";
    const elAudioOutTok = findOptional("csAudioOutTok");
    if (elAudioOutTok) elAudioOutTok.textContent = formatCompact(usageData.outputAudioTokens || 0) + " tokens";
    const elTextInTok = findOptional("csTextInTok");
    if (elTextInTok) elTextInTok.textContent = formatCompact(usageData.inputTextTokens || usageData.promptTokens || 0) + " tokens";
    const elThinkTok = findOptional("csThinkTok");
    if (elThinkTok) elThinkTok.textContent = formatCompact(usageData.thoughtsTokens || 0) + " tokens";
  }
  if (compactionData) {
    const elCompStatus = findOptional("csCompactionStatus");
    const elCompSaved = findOptional("csCompactionSaved");
    if (elCompStatus) {
      elCompStatus.textContent = compactionData.compacted ? "Active (Compacted)" : "Monitoring";
      elCompStatus.style.color = compactionData.compacted ? "var(--succ)" : "var(--txt-muted)";
    }
    if (elCompSaved && compactionData.savedTokens) {
      elCompSaved.textContent = "Saved ~" + formatCompact(compactionData.savedTokens) + " context tokens";
    }
  }
}
setInterval(function() {
  if (callStartedAtClient > 0 && ws && ws.readyState === WebSocket.OPEN) {
    var elapsed = (Date.now() - callStartedAtClient) / 1e3;
    var clock = formatDurationClock(elapsed);
    if (callDurationEl) callDurationEl.textContent = clock;
    const elCsCallDurVal = findOptional("csCallDurationVal");
    if (elCsCallDurVal) elCsCallDurVal.textContent = clock;
    const elCsCallDurSub = findOptional("csCallDurationSub");
    if (elCsCallDurSub) {
      var act = Math.max(0, elapsed - standbySavedSecondsClient);
      elCsCallDurSub.textContent = formatDurationClock(act) + " active";
    }
  }
}, 1e3);
var heartbeatTimer = null;
function startHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(function() {
    if (ws && ws.readyState === WebSocket.OPEN) {
      send({ type: "heartbeat" });
    }
  }, 15e3);
}
function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}
function openSocket() {
  if (ws) {
    try {
      ws.close(1e3, "reopening");
    } catch (e) {
    }
    ws = null;
  }
  var scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(scheme + "//" + window.location.host + WS_PATH + "?token=" + encodeURIComponent(TOKEN));
  ws.onopen = function() {
    btnMute.disabled = false;
    btnHangUp.disabled = false;
    setCallControls("active");
    startHeartbeat();
    if (!audio.isUsingWorklet()) {
      notify("This browser uses the older audio path. Keep the page open during the call.", "warn");
    }
  };
  ws.onmessage = function(event) {
    var msg;
    try {
      msg = JSON.parse(event.data);
    } catch (e) {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ready") {
      if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
      if (msg.cost || msg.usage || msg.compaction) updateCost(msg.cost, msg.usage, msg.compaction);
      setCallControls("active");
      if (msg.standby === true) {
        enterStandby("Standby active", msg.wait_seconds, msg.standbyDeadline);
      } else {
        if (standby) {
          wakeFromStandby("ready");
        } else {
          standby = false;
          setMuteVisual(muted);
        }
      }
      if (msg.connected) {
        orb.setStatus(standby ? "paused" : "connected");
        setStatus(standby ? "standby" : "live", standby ? "Standby" : "Listening");
        if (!standby) {
          setStage("Listening", "Say what you need");
        }
      } else {
        orb.setStatus("connecting");
        setStatus("connecting", "Connecting...");
        setStage("Connecting to Gemini...", "Holding call while Gemini Live connects");
      }
      return;
    }
    if (msg.type === "heartbeat") return;
    if (msg.type === "compaction") {
      updateCost(null, null, msg);
      notify("Context compacted (saved ~" + formatCompact(msg.savedTokens) + " tokens)");
      return;
    }
    if (msg.type === "cost" || msg.type === "usage") {
      updateCost(msg.cost, msg.usage, null);
      return;
    }
    if (msg.type === "audioChunk" && msg.data) {
      audio.playPcmChunk(msg.data);
      return;
    }
    if (msg.type === "interrupted") {
      audio.stopPlayback();
      return;
    }
    if (msg.type === "transcript" && msg.data) {
      appendCaption(msg.data.role === "tool" ? "tool" : msg.data.role === "user" ? "user" : "model", msg.data.text || "", msg.data.turnId, msg.data.final === true);
      return;
    }
    if (msg.type === "toolCallStart") {
      setStatus("tool", "Using " + (msg.name || "tool") + "...");
      return;
    }
    if (msg.type === "toolCallEnd") {
      setStatus("live", "Listening");
      return;
    }
    if (msg.type === "sessions" && Array.isArray(msg.sessions)) {
      renderSessions(msg.sessions);
      return;
    }
    if (msg.type === "sessionAlert") {
      if (standby && !standbyCountdownTimer) wakeFromStandby("alert");
      return;
    }
    if (msg.type === "control") {
      if (msg.action === "standby") {
        var payload = msg.payload || {};
        enterStandby(payload.reason || "", payload.wait_seconds || payload.waitSeconds, payload.deadline || payload.standbyDeadline);
      } else if (msg.action === "wake") {
        wakeFromStandby("agent");
      } else if (msg.action === "mute") {
        applyMute(!!(msg.payload && msg.payload.muted));
      }
      return;
    }
    if (msg.type === "status") {
      if (msg.connected === true) {
        if (standby || msg.standby === false) {
          wakeFromStandby("server");
        }
        orb.setStatus("connected");
        setStatus("live", "Listening");
        setStage("Listening", "Say what you need");
        hideError();
      } else if (msg.connecting === true) {
        if (msg.standby === false && standby) {
          wakeFromStandby("server");
        }
        orb.setStatus("connecting");
        setStatus("connecting", "Connecting...");
        setStage("Connecting to Gemini...", "Holding call while Gemini connects");
      } else {
        if (msg.standby === false && standby) {
          wakeFromStandby("server");
        } else if (standby || msg.standby === true) {
          orb.setStatus("paused");
          setStatus("standby", "Standby");
          if (msg.standbyDeadline || msg.wait_seconds) {
            var dl = msg.standbyDeadline || (msg.wait_seconds ? Date.now() + msg.wait_seconds * 1e3 : null);
            if (dl && !standbyCountdownTimer) {
              enterStandby(msg.reason !== "standby" ? msg.reason || "" : "", msg.wait_seconds, dl);
            }
          } else if (!standbyCountdownTimer) {
            setStage("Standby", "Waiting for a session to finish or need attention");
          }
          hideError();
          return;
        }
        orb.setStatus("paused");
        setStatus("", "Disconnected");
        var detail = msg.error || msg.reason || "Gemini disconnected";
        setStage("Call ended", detail);
        if (msg.error || msg.reason && msg.reason !== "client ended" && msg.reason !== "normal closure" && msg.reason !== "Client requested disconnect" && msg.reason !== "standby") {
          showError("Gemini disconnected", detail);
        }
        showReconnect(detail);
      }
      return;
    }
    if (msg.type === "error") {
      orb.setStatus("paused");
      setStatus("error", "Error");
      var errDetail = msg.error || "Connection error";
      setStage("Gemini error", errDetail);
      showError("Gemini error", errDetail);
      showReconnect(errDetail);
      return;
    }
    if (msg.type === "callEnded") {
      endCall("The call ended.");
      return;
    }
  };
  ws.onclose = function(event) {
    stopHeartbeat();
    if (stopped) return;
    orb.setStatus("paused");
    setStatus("", "Disconnected");
    setStage("Call ended", event.reason || "Tap Resume Call to start again");
    teardown();
    showReconnect(event.reason);
  };
  ws.onerror = function() {
    stopHeartbeat();
    if (stopped) return;
    orb.setStatus("paused");
    setStatus("error", "Connection error");
    setStage("Connection lost", "Could not reach the ChamberVoice service");
    showReconnect("Connection lost");
  };
}
function teardown() {
  stopped = true;
  stopHeartbeat();
  clearStandbyCountdown();
  orb.setSpeaker("none");
  orb.setStatus("paused");
  audio.teardown();
  if (ws) {
    try {
      ws.close(1e3, "client ended");
    } catch (e) {
    }
    ws = null;
  }
  btnMute.disabled = true;
  btnHangUp.disabled = true;
  standby = false;
  muted = false;
  setMuteVisual(false);
  setCallControls("stopped");
}
function showReconnect(reason) {
  setCallControls("stopped");
  setStage("Call ended", reason || "Tap Resume Call to start again");
}
function endCall(reason) {
  teardown();
  setStatus("", "Call ended");
  showReconnect(reason);
  if (isDesktopWindow) {
    setTimeout(function() {
      try {
        window.close();
      } catch (e) {
      }
    }, 1200);
  }
}
function loadProjects(token) {
  fetch("/live/projects" + (token ? "?token=" + encodeURIComponent(token) : "")).then(function(res) {
    return res.json();
  }).then(function(data) {
    if (data && Array.isArray(data.projects) && projectSelect) {
      projectSelect.innerHTML = '<option value="">Current Project</option>';
      for (var i = 0; i < data.projects.length; i++) {
        var p = data.projects[i];
        var opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.label;
        projectSelect.appendChild(opt);
      }
    }
  }).catch(function() {
  });
}
if (projectSelect) {
  projectSelect.addEventListener("change", function() {
    var projectId = projectSelect.value;
    if (!projectId) return;
    notify("Switching project...");
    fetch("/live/session/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, token: TOKEN })
    }).then(function(res) {
      return res.json();
    }).then(function(data) {
      if (data && data.token) {
        TOKEN = data.token;
        reconnectCall();
      }
    }).catch(function(err) {
      notify("Project switch failed: " + err.message, "err");
    });
  });
}
if (btnResume) {
  btnResume.addEventListener("click", function() {
    hideError();
    reconnectCall();
  });
}
if (btnReset) {
  btnReset.addEventListener("click", function() {
    resetTranscript();
    hideError();
    teardown();
    notify("Conversation reset");
    reconnectCall();
  });
}
function reconnectCall() {
  setCallControls("active");
  var savedAuth = localStorage.getItem("chambervoice_password");
  var audioPromise = audio.start();
  fetch("/live/session/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: TOKEN || void 0,
      password: savedAuth || void 0,
      projectId: projectSelect ? projectSelect.value || void 0 : void 0
    })
  }).then(function(res) {
    if (res.status === 401) {
      showAuthModal();
      throw new Error("Authentication required");
    }
    return res.json();
  }).then(function(data) {
    if (data && data.token) {
      TOKEN = data.token;
      stopped = false;
      return audioPromise.then(function() {
        openSocket();
      }).catch(function(err) {
        setStatus("error", "Microphone error");
        setStage("Microphone error", err.message);
        showReconnect("Microphone access needed");
      });
    }
  }).catch(function(err) {
    if (err.message !== "Authentication required") {
      notify("Failed to reconnect: " + err.message, "err");
      showReconnect("Connection failed");
    }
  });
}
function showAuthModal() {
  if (authModal) {
    authModal.style.display = "flex";
    if (authPassword) {
      authPassword.value = "";
      authPassword.focus();
    }
    if (authError) authError.style.display = "none";
  }
}
if (btnAuthSubmit) {
  btnAuthSubmit.addEventListener("click", function(e) {
    e.preventDefault();
    var pwd = authPassword ? authPassword.value : "";
    if (!pwd) return;
    btnAuthSubmit.disabled = true;
    if (authError) authError.style.display = "none";
    fetch("/live/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pwd })
    }).then(function(res) {
      btnAuthSubmit.disabled = false;
      if (!res.ok) throw new Error("Incorrect password");
      return res.json();
    }).then(function(data) {
      localStorage.setItem("chambervoice_password", pwd);
      if (authModal) authModal.style.display = "none";
      TOKEN = data.token;
      if (data.projects) loadProjects(TOKEN);
      stopped = false;
      audio.start().then(function() {
        openSocket();
      });
    }).catch(function(err) {
      btnAuthSubmit.disabled = false;
      if (authError) {
        authError.textContent = err.message || "Incorrect password";
        authError.style.display = "block";
      }
    });
  });
}
function applyMute(next) {
  if (muted === next) return;
  muted = next;
  audio.setMuted(muted);
  setMuteVisual(muted);
  btnMute.setAttribute("aria-label", muted ? "Unmute microphone" : "Mute microphone");
  if (!speaking) {
    if (muted) {
      setStatus("muted", "Muted");
      setStage("Muted", "Tap the microphone to speak again");
    } else {
      setStatus("live", "Listening");
      setStage("Listening", "Say what you need");
    }
  }
}
btnMute.addEventListener("click", function() {
  applyMute(!muted);
  send({ type: "control", action: "mute", payload: { muted } });
});
btnHangUp.addEventListener("click", function() {
  send({ type: "control", action: "disconnect" });
  endCall("You ended the call");
});
if (btnStandby) {
  btnStandby.addEventListener("click", function() {
    enterStandby("Standing by. Waiting for a session to finish or need attention");
  });
}
if (btnWake) {
  btnWake.addEventListener("click", function() {
    wakeFromStandby("manual");
  });
}
var lastUserActivity = Date.now();
var INACTIVITY_STANDBY_MS = 9e4;
function noteUserActivity() {
  lastUserActivity = Date.now();
}
window.addEventListener("pointerdown", noteUserActivity, { passive: true });
window.addEventListener("keydown", noteUserActivity, { passive: true });
setInterval(function() {
  if (stopped || standby || !ws || ws.readyState !== WebSocket.OPEN) return;
  if (speaking) {
    noteUserActivity();
    return;
  }
  if (Date.now() - lastUserActivity >= INACTIVITY_STANDBY_MS) {
    enterStandby("Microphone idle after 90 seconds of inactivity");
    appendCaption("tool", "[Notice] Standby: microphone idle after 90 seconds of inactivity.");
  }
}, 3e3);
window.addEventListener("beforeunload", function() {
  send({ type: "control", action: "disconnect" });
  teardown();
});
setCallControls("active");
if (NEEDS_AUTH || !TOKEN) {
  stored = localStorage.getItem("chambervoice_password");
  if (stored) {
    fetch("/live/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: stored })
    }).then(function(r) {
      if (!r.ok) throw new Error("Auth failed");
      return r.json();
    }).then(function(d) {
      if (d && d.ok && d.token) {
        TOKEN = d.token;
        loadProjects(TOKEN);
        audio.start().then(function() {
          openSocket();
        }).catch(function() {
          setStatus("error", "Microphone standby");
          setStage("Ready to connect", "Tap Resume Call and allow microphone access");
          setCallControls("stopped");
        });
      } else {
        showAuthModal();
      }
    }).catch(function() {
      showAuthModal();
    });
  } else {
    showAuthModal();
  }
} else {
  loadProjects(TOKEN);
  audio.start().then(function() {
    openSocket();
  }).catch(function(err) {
    var name = err && err.name || err && err.message || "Error";
    orb.setStatus("paused");
    setStatus("error", "Blocked");
    setCallControls("stopped");
    if (name === "NotAllowedError") {
      setStage("Microphone blocked", "Tap Resume Call and allow microphone access");
    } else if (name === "NotFoundError") {
      setStage("No microphone", "This device has no microphone available");
    } else if (name === "NO_MEDIA_DEVICES") {
      setStage("Microphone unavailable", "This browser exposes no microphone on this page");
    } else {
      setStage("Microphone unavailable", err && err.message || name);
    }
  });
}
var stored;
