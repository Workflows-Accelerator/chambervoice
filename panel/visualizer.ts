export type VisualizerMode = 'idle' | 'listening' | 'speaking' | 'muted' | 'disconnected';

export class AudioVisualizer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private animationFrameId: number | null = null;
  private volume = 0;
  private targetVolume = 0;
  private mode: VisualizerMode = 'idle';
  private phase = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context not available');
    }
    this.ctx = context;
    this.startAnimation();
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
    const width = this.canvas.width;
    const height = this.canvas.height;
    const ctx = this.ctx;

    // Smooth volume transition
    this.volume += (this.targetVolume - this.volume) * 0.25;
    this.phase += 0.08;

    ctx.clearRect(0, 0, width, height);

    const barCount = 28;
    const gap = 4;
    const totalBarWidth = (width - (barCount - 1) * gap);
    const barWidth = Math.max(2, totalBarWidth / barCount);
    const centerY = height / 2;

    // Pick colors based on mode
    let barColor = '#3b82f6'; // Blue
    let glowColor = 'rgba(59, 130, 246, 0.4)';

    if (this.mode === 'listening') {
      barColor = '#10b981'; // Green
      glowColor = 'rgba(16, 185, 129, 0.5)';
    } else if (this.mode === 'speaking') {
      barColor = '#8b5cf6'; // Purple / Violet
      glowColor = 'rgba(139, 92, 246, 0.6)';
    } else if (this.mode === 'muted') {
      barColor = '#ef4444'; // Red
      glowColor = 'rgba(239, 68, 68, 0.3)';
    } else if (this.mode === 'disconnected') {
      barColor = '#6b7280'; // Gray
      glowColor = 'rgba(107, 114, 128, 0.2)';
    }

    ctx.save();
    ctx.shadowBlur = 3;
    ctx.shadowColor = glowColor;

    for (let i = 0; i < barCount; i++) {
      const normalizedIndex = (i - barCount / 2) / (barCount / 2);
      const envelope = 1 - Math.pow(normalizedIndex, 2); // Parabolic center peak

      let wave = 0.15;
      if (this.mode === 'listening' || this.mode === 'speaking') {
        const freq = 1.8;
        const wave1 = Math.sin(this.phase + i * 0.4 * freq);
        const wave2 = Math.cos(this.phase * 0.7 + i * 0.2);
        wave = (Math.abs(wave1) * 0.6 + Math.abs(wave2) * 0.4) * (0.2 + this.volume * 0.8);
      } else if (this.mode === 'idle') {
        wave = 0.08 + Math.sin(this.phase * 0.5 + i * 0.3) * 0.04;
      } else if (this.mode === 'muted') {
        wave = 0.05;
      }

      const barHeight = Math.max(4, height * envelope * wave * 0.85);
      const x = i * (barWidth + gap);
      const y = centerY - barHeight / 2;

      ctx.fillStyle = barColor;
      ctx.beginPath();
      if (typeof (ctx as any).roundRect === 'function') {
        (ctx as any).roundRect(x, y, barWidth, barHeight, barWidth / 2);
      } else {
        ctx.rect(x, y, barWidth, barHeight);
      }
      ctx.fill();
    }

    ctx.restore();
  }
}
