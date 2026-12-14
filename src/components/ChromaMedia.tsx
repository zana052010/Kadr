import React, { useEffect, useRef, useState } from 'react';
import { detectSpillMode, parseHexRgb } from '../lib/chroma';

interface ChromaMediaProps {
  src: string;
  mediaType: 'image' | 'gif' | 'video';
  alt?: string;
  chromaEnabled?: boolean;
  chromaColor?: string;
  chromaSimilarity?: number;
  chromaBlend?: number;
  chromaDespill?: number;
  playing?: boolean;
  active?: boolean;
  className?: string;
  canvasStyle?: React.CSSProperties;
  onSourceReady?: (el: HTMLImageElement | HTMLVideoElement) => void;
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 1.0 - (a_pos.y * 0.5 + 0.5));
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec3 u_key;
uniform float u_sim;
uniform float u_blend;
uniform float u_despill;
uniform int u_spill_mode;
varying vec2 v_uv;

void main() {
  vec4 c = texture2D(u_tex, v_uv);
  float dist = length(c.rgb - u_key) / 1.7320508;
  float alphaScale = 1.0;
  if (u_blend > 0.0005) {
    alphaScale = clamp((dist - u_sim) / u_blend, 0.0, 1.0);
  } else {
    alphaScale = step(u_sim, dist);
  }
  float outA = c.a * alphaScale;
  vec3 rgb = c.rgb;

  if (u_despill > 0.005 && outA > 0.001) {
    if (u_spill_mode == 1) {
      float limit = 0.5 * (rgb.r + rgb.b);
      if (rgb.g > limit) {
        rgb.g = rgb.g - u_despill * (rgb.g - limit);
      }
    } else if (u_spill_mode == 2) {
      float limit = 0.5 * (rgb.r + rgb.g);
      if (rgb.b > limit) {
        rgb.b = rgb.b - u_despill * (rgb.b - limit);
      }
    }
  }

  gl_FragColor = vec4(rgb * outA, outA);
}
`;

interface GlPipeline {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  tex: WebGLTexture;
  buf: WebGLBuffer | null;
  uKey: WebGLUniformLocation | null;
  uSim: WebGLUniformLocation | null;
  uBlend: WebGLUniformLocation | null;
  uDespill: WebGLUniformLocation | null;
  uSpillMode: WebGLUniformLocation | null;
}

function disposeWebGL(pipe: GlPipeline | null) {
  if (!pipe) return;
  try {
    const { gl, tex, program, buf } = pipe;
    if (tex) gl.deleteTexture(tex);
    if (buf) gl.deleteBuffer(buf);
    if (program) gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    // ignore cleanup errors
  }
}

function initWebGL(canvas: HTMLCanvasElement): GlPipeline | null {
  try {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) return null;

    const compile = (type: number, source: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, source);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;

    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    gl.useProgram(program);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const loc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    return {
      gl,
      program,
      tex,
      buf,
      uKey: gl.getUniformLocation(program, 'u_key'),
      uSim: gl.getUniformLocation(program, 'u_sim'),
      uBlend: gl.getUniformLocation(program, 'u_blend'),
      uDespill: gl.getUniformLocation(program, 'u_despill'),
      uSpillMode: gl.getUniformLocation(program, 'u_spill_mode'),
    };
  } catch {
    return null;
  }
}

function drawCpuFallback(
  canvas: HTMLCanvasElement,
  source: HTMLImageElement | HTMLVideoElement,
  w: number,
  h: number,
  kr: number,
  kg: number,
  kb: number,
  sim: number,
  blend: number,
  despill: number,
  spillMode: 0 | 1 | 2,
) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  try {
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    const frame = ctx.getImageData(0, 0, w, h);
    const data = frame.data;
    const invSqrt3 = 1 / 1.7320508;
    for (let i = 0; i < data.length; i += 4) {
      let r = data[i] / 255;
      let g = data[i + 1] / 255;
      let b = data[i + 2] / 255;
      const dr = r - kr;
      const dg = g - kg;
      const db = b - kb;
      const dist = Math.sqrt(dr * dr + dg * dg + db * db) * invSqrt3;
      const alphaScale =
        blend > 0.0005 ? Math.max(0, Math.min(1, (dist - sim) / blend)) : dist >= sim ? 1 : 0;
      data[i + 3] = Math.round(data[i + 3] * alphaScale);
      if (despill > 0.005 && data[i + 3] > 0) {
        if (spillMode === 1) {
          const lim = 0.5 * (r + b);
          if (g > lim) g -= despill * (g - lim);
          data[i + 1] = Math.round(g * 255);
        } else if (spillMode === 2) {
          const lim = 0.5 * (r + g);
          if (b > lim) b -= despill * (b - lim);
          data[i + 2] = Math.round(b * 255);
        }
      }
    }
    ctx.putImageData(frame, 0, 0);
  } catch {
    // Ignore transient security/decoding errors while frame settles
  }
}

export const ChromaMedia: React.FC<ChromaMediaProps> = ({
  src,
  mediaType,
  alt = '',
  chromaEnabled = false,
  chromaColor = '#00FF00',
  chromaSimilarity = 0.24,
  chromaBlend = 0.08,
  chromaDespill = 0.65,
  playing = false,
  active = true,
  className = 'w-full h-auto block pointer-events-none',
  canvasStyle,
  onSourceReady,
}) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<GlPipeline | null>(null);
  const glFailedRef = useRef(false);
  const [useCpuCanvas, setUseCpuCanvas] = useState(false);
  const onSourceReadyRef = useRef(onSourceReady);
  onSourceReadyRef.current = onSourceReady;

  const paramsRef = useRef({
    chromaEnabled,
    chromaColor,
    chromaSimilarity,
    chromaBlend,
    chromaDespill,
  });
  paramsRef.current = {
    chromaEnabled,
    chromaColor,
    chromaSimilarity,
    chromaBlend,
    chromaDespill,
  };

  // Keep video playback synced cleanly
  useEffect(() => {
    if (mediaType !== 'video') return;
    const v = videoRef.current;
    if (!v) return;
    if (playing && active) {
      if (v.paused) v.play().catch(() => {});
    } else if (!v.paused) {
      v.pause();
    }
  }, [mediaType, playing, active, src]);

  // Dispose WebGL pipeline when switching chroma off or unmounting
  useEffect(() => {
    if (!chromaEnabled) {
      disposeWebGL(glRef.current);
      glRef.current = null;
      glFailedRef.current = false;
      setUseCpuCanvas(false);
    }
  }, [chromaEnabled]);

  useEffect(() => {
    return () => {
      disposeWebGL(glRef.current);
      glRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chromaEnabled) return;
    let rafId = 0;
    let stopped = false;

    const renderFrame = () => {
      if (stopped) return false;
      const canvas = canvasRef.current;
      const srcEl = mediaType === 'video' ? videoRef.current : imgRef.current;
      if (!canvas || !srcEl) return false;

      let natW = 0;
      let natH = 0;
      if (srcEl instanceof HTMLVideoElement) {
        if (srcEl.readyState < 2 || srcEl.videoWidth <= 0) return false;
        natW = srcEl.videoWidth;
        natH = srcEl.videoHeight;
      } else {
        if (!srcEl.complete || srcEl.naturalWidth <= 0) return false;
        natW = srcEl.naturalWidth;
        natH = srcEl.naturalHeight;
      }

      const maxDim = 1080;
      let targetW = natW;
      let targetH = natH;
      if (targetW > maxDim) {
        targetH = Math.max(2, Math.round((natH * maxDim) / natW));
        targetW = maxDim;
      }
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const { chromaColor: cc, chromaSimilarity: cs, chromaBlend: cb, chromaDespill: cd } =
        paramsRef.current;
      const [kr, kg, kb] = parseHexRgb(cc);
      const spillMode = detectSpillMode(kr, kg, kb);

      if (!useCpuCanvas && !glFailedRef.current && !glRef.current) {
        const pipe = initWebGL(canvas);
        if (pipe) {
          glRef.current = pipe;
        } else {
          glFailedRef.current = true;
          setUseCpuCanvas(true);
          return false;
        }
      }

      const pipe = glRef.current;
      if (!useCpuCanvas && pipe) {
        try {
          const { gl } = pipe;
          gl.viewport(0, 0, targetW, targetH);
          gl.useProgram(pipe.program);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, pipe.tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, srcEl);
          gl.uniform3f(pipe.uKey, kr, kg, kb);
          gl.uniform1f(pipe.uSim, Math.max(0.005, Math.min(0.85, cs)));
          gl.uniform1f(pipe.uBlend, Math.max(0, Math.min(0.6, cb)));
          gl.uniform1f(pipe.uDespill, Math.max(0, Math.min(1, cd)));
          gl.uniform1i(pipe.uSpillMode, spillMode);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          return true;
        } catch {
          disposeWebGL(glRef.current);
          glFailedRef.current = true;
          glRef.current = null;
          setUseCpuCanvas(true);
          return false;
        }
      }

      if (!useCpuCanvas) return false;

      drawCpuFallback(
        canvas,
        srcEl,
        targetW,
        targetH,
        kr,
        kg,
        kb,
        Math.max(0.005, Math.min(0.85, cs)),
        Math.max(0, Math.min(0.6, cb)),
        Math.max(0, Math.min(1, cd)),
        spillMode,
      );
      return true;
    };

    const srcEl = mediaType === 'video' ? videoRef.current : imgRef.current;
    const onReady = () => {
      if (srcEl) onSourceReadyRef.current?.(srcEl);
      renderFrame();
    };

    if (srcEl) {
      if (srcEl instanceof HTMLVideoElement) {
        if (srcEl.readyState >= 2) onSourceReadyRef.current?.(srcEl);
        srcEl.addEventListener('loadeddata', onReady);
        srcEl.addEventListener('seeked', onReady);
      } else {
        if (srcEl.complete && srcEl.naturalWidth > 0) onSourceReadyRef.current?.(srcEl);
        srcEl.addEventListener('load', onReady);
      }
    }

    renderFrame();

    const shouldAnimate = active && (mediaType === 'gif' || (mediaType === 'video' && playing));
    if (shouldAnimate) {
      const tick = () => {
        if (stopped) return;
        renderFrame();
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (srcEl) {
        if (srcEl instanceof HTMLVideoElement) {
          srcEl.removeEventListener('loadeddata', onReady);
          srcEl.removeEventListener('seeked', onReady);
        } else {
          srcEl.removeEventListener('load', onReady);
        }
      }
    };
  }, [
    chromaEnabled,
    chromaColor,
    chromaSimilarity,
    chromaBlend,
    chromaDespill,
    mediaType,
    playing,
    active,
    src,
    useCpuCanvas,
  ]);

  if (!chromaEnabled) {
    if (mediaType === 'video') {
      return (
        <video
          ref={videoRef}
          src={src}
          crossOrigin="anonymous"
          preload="auto"
          muted
          loop
          playsInline
          onLoadedData={(e) => onSourceReady?.(e.currentTarget)}
          className={className}
        />
      );
    }
    return (
      <img
        ref={imgRef}
        src={src}
        crossOrigin="anonymous"
        alt={alt}
        draggable={false}
        onLoad={(e) => onSourceReady?.(e.currentTarget)}
        className={className}
      />
    );
  }

  return (
    <div className="relative w-full h-full flex items-center justify-center">
      {mediaType === 'video' ? (
        <video
          ref={videoRef}
          src={src}
          crossOrigin="anonymous"
          preload="auto"
          muted
          loop
          playsInline
          className="absolute inset-0 w-full h-full object-contain opacity-[0.001] pointer-events-none"
        />
      ) : (
        <img
          ref={imgRef}
          src={src}
          crossOrigin="anonymous"
          alt=""
          draggable={false}
          className="absolute inset-0 w-full h-full object-contain opacity-[0.001] pointer-events-none"
        />
      )}
      <canvas key={useCpuCanvas ? 'cpu-2d' : 'webgl'} ref={canvasRef} style={canvasStyle} className={className} />
    </div>
  );
};
