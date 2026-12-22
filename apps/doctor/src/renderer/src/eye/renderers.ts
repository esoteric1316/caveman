import type { EyeFrame } from './animator';
import { LOOK, lidShape, upperFlatness } from './look';
import { FRAGMENT_SHADER, VERTEX_SHADER } from './shader';

export interface EyeSurface {
  /** CSS size of the canvas and the device pixel ratio to render at. */
  resize(width: number, height: number, dpr: number): void;
  draw(frame: EyeFrame): void;
  dispose(): void;
}

const UNIFORMS = [
  'u_res',
  'u_center',
  'u_halfW',
  'u_dpr',
  'u_time',
  'u_gaze',
  'u_openU',
  'u_openL',
  'u_pupil',
  'u_tilt',
  'u_shift',
  'u_vhs',
  'u_noise',
  'u_flicker',
  'u_seed',
  'u_ripple',
  'u_crescent',
  'u_glitch',
  'u_opaque',
] as const;

type UniformName = (typeof UNIFORMS)[number];

/** WebGL renderer for the eye shader. Throws from the constructor if WebGL is unusable. */
export class WebGLEyeSurface implements EyeSurface {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private loc = {} as Record<UniformName, WebGLUniformLocation | null>;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private lost = false;
  private readonly onLost = (e: Event): void => {
    e.preventDefault();
    this.lost = true;
  };
  private readonly onRestored = (): void => {
    this.lost = false;
    this.init();
    this.resize(this.width, this.height, this.dpr);
  };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly transparent: boolean,
  ) {
    const gl = canvas.getContext('webgl', {
      alpha: transparent,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;
    this.init();
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  private init(): void {
    const gl = this.gl;
    const vs = this.compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create WebGL program');
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`Eye shader failed to link: ${info ?? ''}`);
    }
    this.program = program;
    gl.useProgram(program);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    for (const name of UNIFORMS) this.loc[name] = gl.getUniformLocation(program, name);
  }

  private compile(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Could not create shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Eye shader failed to compile: ${info ?? ''}`);
    }
    return shader;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    const w = Math.max(1, Math.round(this.width * dpr));
    const h = Math.max(1, Math.round(this.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (!this.lost) this.gl.viewport(0, 0, w, h);
  }

  draw(f: EyeFrame): void {
    if (this.lost || !this.program) return;
    const gl = this.gl;
    const d = this.dpr;
    const H = this.canvas.height;
    const u = this.loc;
    gl.uniform2f(u.u_res, this.canvas.width, H);
    gl.uniform2f(u.u_center, f.cx * d, H - f.cy * d);
    gl.uniform1f(u.u_halfW, Math.max(1, f.halfWidth * d));
    gl.uniform1f(u.u_dpr, d);
    gl.uniform1f(u.u_time, f.time);
    // Shader space is y-up; gaze is y-down.
    gl.uniform2f(u.u_gaze, f.gazeX, -f.gazeY);
    gl.uniform1f(u.u_openU, f.openU);
    gl.uniform1f(u.u_openL, f.openL);
    gl.uniform1f(u.u_pupil, f.pupil);
    gl.uniform1f(u.u_tilt, f.tilt);
    gl.uniform2f(u.u_shift, f.shiftX, f.shiftY);
    gl.uniform1f(u.u_vhs, f.vhs);
    gl.uniform1f(u.u_noise, f.noise);
    gl.uniform1f(u.u_flicker, f.flicker);
    gl.uniform1f(u.u_seed, f.seed);
    gl.uniform1f(u.u_ripple, f.ripple);
    gl.uniform2f(u.u_crescent, f.crescent, f.cut);
    gl.uniform4f(
      u.u_glitch,
      H - f.glitchY * d,
      Math.max(1, f.glitchH * d),
      f.glitchShift * d,
      f.glitchAmount,
    );
    gl.uniform1f(u.u_opaque, this.transparent ? 0 : 1);
    if (this.transparent) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    const gl = this.gl;
    if (!this.lost) {
      if (this.buffer) gl.deleteBuffer(this.buffer);
      if (this.program) gl.deleteProgram(this.program);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

const rgb = (c: readonly number[], a = 1): string =>
  `rgba(${c.map((v) => Math.round(v * 255)).join(',')},${a})`;

/** Plain Canvas 2D fallback for systems without WebGL: same eye, no VHS treatment. */
export class Canvas2DEyeSurface implements EyeSurface {
  private ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private dpr = 1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly transparent: boolean,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
  }

  draw(f: EyeFrame): void {
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    if (!this.transparent) {
      ctx.fillStyle = rgb(LOOK.background.edge);
      ctx.fillRect(0, 0, this.width, this.height);
    }
    const W = f.halfWidth;
    ctx.save();
    ctx.translate(f.cx + f.shiftX * W, f.cy - f.shiftY * W);
    ctx.rotate(-f.tilt);
    ctx.scale(W, W);
    const shape = (x: number): number => lidShape(x, f.ripple);
    const flat = upperFlatness(f.openU);
    const closed = (x: number): number => -0.07 * shape(x);
    const low = (x: number): number =>
      closed(x) + (-LOOK.lowerLidHeight * shape(x) - closed(x)) * f.openL;
    const up = (x: number): number => {
      const open =
        closed(x) +
        (LOOK.upperLidHeight * (1 + 0.15 * f.ripple) * lidShape(x, f.ripple, flat) - closed(x)) *
          f.openU;
      // Crescent: the upper edge sinks onto the lower lid's arc.
      return open + (low(x) * f.cut - open) * f.crescent;
    };
    const path = new Path2D();
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const x = -1 + (2 * i) / steps;
      if (i === 0) path.moveTo(x, -up(x));
      else path.lineTo(x, -up(x));
    }
    for (let i = steps; i >= 0; i--) {
      const x = -1 + (2 * i) / steps;
      path.lineTo(x, -low(x));
    }
    path.closePath();

    // Vibration arcs when wide open.
    if (f.ripple > 0.01) {
      ctx.strokeStyle = rgb(LOOK.ripple, 0.45 * f.ripple);
      ctx.lineWidth = 0.012;
      const ryUp = 0.16 + Math.max(up(0), 0.05);
      const ryLo = 0.14 + Math.max(-low(0), 0.05);
      for (let k = 0; k < 4; k++) {
        const e = 1.08 + 0.1 * k;
        ctx.beginPath();
        ctx.ellipse(0, 0, e / 0.93, e * ryUp, 0, Math.PI * 1.2, Math.PI * 1.8);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, 0, e / 0.93, e * ryLo, 0, Math.PI * 0.2, Math.PI * 0.8);
        ctx.stroke();
      }
    }

    ctx.save();
    ctx.clip(path);
    ctx.fillStyle = rgb(LOOK.sclera);
    ctx.fillRect(-1, -1, 2, 2);
    const ix = f.gazeX * LOOK.gazeRange[0];
    const lowMid = -(low(0) * (1 + f.cut)) / 2 + 0.02;
    const iy = f.gazeY * LOOK.gazeRange[1] + (lowMid - f.gazeY * LOOK.gazeRange[1]) * f.crescent;
    ctx.globalAlpha = 1 - 0.86 * f.crescent;
    ctx.fillStyle = rgb(LOOK.irisRim);
    ctx.beginPath();
    ctx.arc(ix, iy, LOOK.irisRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = rgb(LOOK.iris);
    ctx.beginPath();
    ctx.arc(ix, iy, LOOK.irisRadius - 0.02, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    const pr = LOOK.pupilRadius * f.pupil * (1 - 0.72 * f.crescent);
    ctx.fillStyle = rgb(LOOK.pupil);
    ctx.beginPath();
    ctx.arc(ix, iy, pr, 0, Math.PI * 2);
    ctx.fill();
    // Upper-lid shadow.
    const shadow = ctx.createLinearGradient(0, -up(0), 0, -up(0) + 0.25);
    shadow.addColorStop(0, rgb(LOOK.lidShadow, 0.7));
    shadow.addColorStop(1, rgb(LOOK.lidShadow, 0));
    ctx.fillStyle = shadow;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.globalAlpha = 1 - f.crescent;
    const hx = ix + pr * 0.5 + 0.04;
    const hy = iy - pr * 0.55 - 0.05;
    ctx.fillStyle = rgb(LOOK.highlight);
    ctx.beginPath();
    ctx.arc(hx, hy, LOOK.highlightRadius, 0, Math.PI * 2);
    ctx.arc(hx + 0.06, hy + 0.055, LOOK.highlight2Radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.restore();
    ctx.strokeStyle = rgb(LOOK.lidLine);
    ctx.lineWidth = 0.018;
    ctx.stroke(path);
    ctx.restore();
  }

  dispose(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}

function newCanvas(host: HTMLElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = 'eye-canvas';
  host.appendChild(canvas);
  return canvas;
}

/**
 * Creates a canvas inside host and the best available surface for it. A canvas
 * whose WebGL setup failed cannot switch to 2D, so the fallback gets a new one.
 */
export function createEyeSurface(
  host: HTMLElement,
  transparent: boolean,
): { surface: EyeSurface; canvas: HTMLCanvasElement } {
  const canvas = newCanvas(host);
  try {
    return { surface: new WebGLEyeSurface(canvas, transparent), canvas };
  } catch (error) {
    console.warn('[doctor] WebGL eye unavailable, using Canvas 2D', error);
    canvas.remove();
    const fallback = newCanvas(host);
    try {
      return { surface: new Canvas2DEyeSurface(fallback, transparent), canvas: fallback };
    } catch (inner) {
      fallback.remove();
      throw inner;
    }
  }
}
