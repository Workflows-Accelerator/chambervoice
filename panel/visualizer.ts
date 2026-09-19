export type VisualizerMode = 'idle' | 'listening' | 'speaking' | 'muted' | 'disconnected';

export class AudioVisualizer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private animationFrameId: number | null = null;
  private volume = 0;
  private targetVolume = 0;
  private mode: VisualizerMode = 'idle';
  private phase = 0;
  private barHeights: number[] = new Array(32).fill(6);

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context not available');
    }
    this.ctx = context;
    this.resizeCanvas();
    window.addEventListener('resize', () => this.resizeCanvas());
    this.startAnimation();
  }

  private resizeCanvas(): void {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    const displayWidth = rect.width > 0 ? rect.width : 500;
    const displayHeight = rect.height > 0 ? rect.height : 48;

    this.canvas.width = Math.round(displayWidth * dpr);
    this.canvas.height = Math.round(displayHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  public setVolume(vol: number): void {
    this.targetVolume = Math.max(0, Math.min(1, vol));
  }

  public setMode(mode: VisualizerMode): void {
    this.mode = mode;
  }

  private startAnimation(): void {
    const render = () => {
      this.draw();
      this.animationFrameId = requestAnimationFrame(render);
    };
    this.animationFrameId = requestAnimationFrame(render);
  }

  public stop(): void {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width || 500;
    const height = rect.height || 48;
    const ctx = this.ctx;

    // Smooth volume transition
    this.volume += (this.targetVolume - this.volume) * 0.35;
    this.phase += 0.07;

    ctx.clearRect(0, 0, width, height);

    const barCount = 32;
    const gap = 3.5;
    const totalBarWidth = width - (barCount - 1) * gap;
    const barWidth = Math.max(2, totalBarWidth / barCount);
    const centerY = height / 2;

    let barColor = 'rgba(59, 130, 246, 0.7)'; // Steel blue
    let glowColor = 'rgba(59, 130, 246, 0.3)';

    if (this.mode === 'listening') {
      barColor = this.volume > 0.05 ? '#10b981' : 'rgba(16, 185, 129, 0.6)';
      glowColor = 'rgba(16, 185, 129, 0.4)';
    } else if (this.mode === 'speaking') {
      barColor = '#8b5cf6';
      glowColor = 'rgba(139, 92, 246, 0.5)';
    } else if (this.mode === 'muted') {
      barColor = 'rgba(239, 68, 68, 0.6)';
      glowColor = 'rgba(239, 68, 68, 0.2)';
    } else if (this.mode === 'disconnected') {
      barColor = 'rgba(100, 116, 139, 0.4)';
      glowColor = 'rgba(100, 116, 139, 0.1)';
    }

    ctx.save();
    ctx.shadowBlur = 4;
    ctx.shadowColor = glowColor;

    for (let i = 0; i < barCount; i++) {
      const normalizedIndex = (i - barCount / 2) / (barCount / 2);
      const envelope = Math.max(0.2, 1 - Math.pow(normalizedIndex, 2));

      let targetH = 6;
      if (this.mode === 'listening' || this.mode === 'speaking') {
        const freq = 1.4;
        const wave1 = Math.sin(this.phase + i * 0.35 * freq);
        const wave2 = Math.cos(this.phase * 0.8 + i * 0.25);
        const activity = Math.abs(wave1) * 0.5 + Math.abs(wave2) * 0.5;
        const dynamicVol = this.volume * 3.5;
        targetH = 6 + (height - 10) * envelope * (0.15 + dynamicVol * 0.85) * activity;
      } else if (this.mode === 'idle') {
        const ambientWave = Math.sin(this.phase * 0.6 + i * 0.25) * 0.5 + 0.5;
        targetH = 6 + 10 * envelope * ambientWave;
      } else if (this.mode === 'muted') {
        targetH = 4;
      } else {
        targetH = 4;
      }

      // Smooth decay
      this.barHeights[i] = (this.barHeights[i] || 6) * 0.65 + targetH * 0.35;
      const barHeight = Math.max(4, Math.min(height - 4, this.barHeights[i]));

      const x = i * (barWidth + gap);
      const y = centerY - barHeight / 2;

      ctx.fillStyle = barColor;
      ctx.beginPath();
      if (typeof (ctx as any).roundRect === 'function') {
        (ctx as any).roundRect(x, y, barWidth, barHeight, Math.min(barWidth / 2, 3));
      } else {
        ctx.rect(x, y, barWidth, barHeight);
      }
      ctx.fill();
    }

    ctx.restore();
  }
}
