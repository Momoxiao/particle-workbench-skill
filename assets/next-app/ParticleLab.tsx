"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

import { normalizeModel, preloadGLB } from "@/lib/3d";
import { MorphParticles } from "@/lib/three/morph-particles";
import { sampleObject3D, type SampledParticles } from "@/lib/three/particle-sampler";

export type ParticleLabMode = "pbr" | "particles" | "dissolve" | "overlay";
export type ParticlePalette = "fabric" | "amber" | "ice" | "rose";

export type ParticleLabSettings = {
  mode: ParticleLabMode;
  count: number;
  size: number;
  opacity: number;
  glow: number;
  palette: ParticlePalette;
  swirl: number;
  radius: number;
  duration: number;
  autoRotate: boolean;
  autoLoop: boolean;
  background: "dark" | "light";
};

export type ParticleLabChapter = {
  model: { path: string; label: string };
  station: string;
  dateLabel: string;
  view: { yaw: number };
};

const DEFAULTS: ParticleLabSettings = {
  mode: "dissolve",
  count: 30000,
  size: 1,
  opacity: 1,
  glow: 0.35,
  palette: "fabric",
  swirl: 3.2,
  radius: 1.45,
  duration: 3000,
  autoRotate: true,
  autoLoop: false,
  background: "dark",
};

const PALETTE_COLOR: Record<ParticlePalette, string> = { fabric: "#ffffff", amber: "#ffb347", ice: "#72d9ff", rose: "#ff7396" };
const MODEL_HEIGHT = 2.3;
const MAX_COUNT = 30000;
const MIN_COUNT = 2000;
const MAX_PIXEL_RATIO = 1.75;
/** 视口宽度低于此值时切换为上下布局（移动端）。 */
const MOBILE_BREAKPOINT = 900;

const MODE_LABEL: Record<ParticleLabMode, string> = { pbr: "PBR", particles: "粒子", dissolve: "形变", overlay: "叠加" };

const DEMO_PRESETS: Array<{
  id: string;
  title: string;
  detail: string;
  settings: ParticleLabSettings;
}> = [
  {
    id: "silhouette",
    title: "粒子标本",
    detail: "看表面采样与纹理色",
    settings: { ...DEFAULTS, mode: "particles", count: 30000, size: 0.9, opacity: 1, glow: 1.35, palette: "amber", autoRotate: true, autoLoop: false, background: "dark" },
  },
  {
    id: "vortex",
    title: "旋涡交接",
    detail: "加大旋转幅度，连续换章",
    settings: { ...DEFAULTS, mode: "dissolve", count: 30000, size: 1, opacity: 1, glow: 1.8, palette: "ice", swirl: 5.6, radius: 1.8, duration: 3200, autoRotate: false, autoLoop: true, background: "dark" },
  },
  {
    id: "ghost",
    title: "重影叠层",
    detail: "同时查看网格与粒子轮廓",
    settings: { ...DEFAULTS, mode: "overlay", count: 24000, size: 0.8, opacity: 0.68, glow: 0.9, palette: "rose", autoRotate: true, autoLoop: false, background: "dark" },
  },
  {
    id: "slow",
    title: "浅底慢溶",
    detail: "浅色背景，放慢观察轨迹",
    settings: { ...DEFAULTS, mode: "dissolve", count: 30000, size: 1.15, opacity: 0.9, glow: 0.55, palette: "amber", swirl: 1.1, radius: 1, duration: 4000, autoRotate: false, autoLoop: true, background: "light" },
  },
];

const EMPTY_OVERRIDES: Partial<ParticleLabSettings> = {};
let urlOverridesCache: { search: string; value: Partial<ParticleLabSettings> } | null = null;
/** 读 ?mode=&count=&bg=；非法值忽略。按 search 串缓存，保证同 URL 下引用稳定。 */
function readUrlOverrides(): Partial<ParticleLabSettings> {
  if (typeof window === "undefined") return EMPTY_OVERRIDES;
  const search = window.location.search;
  if (urlOverridesCache?.search === search) return urlOverridesCache.value;
  const q = new URLSearchParams(search);
  const out: Partial<ParticleLabSettings> = {};
  const mode = q.get("mode");
  if (mode && mode in MODE_LABEL) out.mode = mode as ParticleLabMode;
  const count = Number(q.get("count"));
  if (Number.isFinite(count) && count >= MIN_COUNT) out.count = Math.min(MAX_COUNT, Math.round(count / 1000) * 1000);
  const bg = q.get("bg");
  if (bg === "dark" || bg === "light") out.background = bg;
  const glow = Number(q.get("glow"));
  if (Number.isFinite(glow) && glow >= 0 && glow <= 2) out.glow = glow;
  const palette = q.get("palette");
  if (palette === "fabric" || palette === "amber" || palette === "ice" || palette === "rose") out.palette = palette;
  urlOverridesCache = { search, value: out };
  return out;
}
function subscribeUrl(onStoreChange: () => void) {
  const onPop = () => {
    urlOverridesCache = null;
    onStoreChange();
  };
  window.addEventListener("popstate", onPop);
  window.addEventListener("particle-lab-url-change", onPop);
  return () => {
    window.removeEventListener("popstate", onPop);
    window.removeEventListener("particle-lab-url-change", onPop);
  };
}

function clearUrlOverrides(keys: string[]) {
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of keys) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (!changed) return;
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, "", nextUrl);
  urlOverridesCache = null;
  window.dispatchEvent(new Event("particle-lab-url-change"));
}

/**
 * 全程粒子着色器：光照与 PBR 走同一套（key/fill/rim 三盏方向光 + 半球光），
 * 片元末尾接 renderer 注入的 ACES toneMapping 与 sRGB 输出，保证两种模式色感一致。
 * uTint 在浅色背景下把粒子往深色压，避免整片发白看不见。
 */
const PARTICLE_VERT = /* glsl */ `
attribute vec3 aNormal;
attribute vec3 aColor;
attribute float aSize;
uniform float uSize;
uniform vec3 uLightDir;
uniform float uOverlay;
uniform vec3 uPaletteColor;
uniform float uPaletteMix;
uniform float uGlow;
varying vec3 vColor;
varying float vAlpha;

// 与场景中三盏方向光 + 半球光一致（方向为世界空间，归一化后使用）
const vec3 KEY_DIR = vec3(3.1, 4.2, 4.6);
const vec3 FILL_DIR = vec3(-3.4, 1.2, 2.6);
const vec3 RIM_DIR = vec3(-2.2, 2.4, -4.2);
const vec3 KEY_COL = vec3(1.0, 0.945, 0.867);   // #fff1dd
const vec3 FILL_COL = vec3(1.0, 0.851, 0.69);   // #ffd9b0
const vec3 RIM_COL = vec3(0.812, 0.878, 0.937); // #cfe0ef
const vec3 SKY_COL = vec3(1.0, 0.949, 0.878);   // #fff2e0
const vec3 GROUND_COL = vec3(0.125, 0.102, 0.082); // #201a15

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uSize * (26.0 / -mv.z) * (1.0 + uGlow * 0.22);
  // 法线转到世界空间（模型会绕 y 自转，法线必须跟着转，否则光照不随旋转变化）
  vec3 n = normalize(mat3(modelMatrix) * aNormal);
  float diffK = max(dot(n, normalize(KEY_DIR)), 0.0);
  float diffF = max(dot(n, normalize(FILL_DIR)), 0.0);
  float diffR = max(dot(n, normalize(RIM_DIR)), 0.0);
  // 半球光：法线朝上取天光色、朝下取地色
  vec3 hemi = mix(GROUND_COL, SKY_COL, n.y * 0.5 + 0.5);
  // 环境项用 RoomEnvironment 的平均亮度近似（和 PBR 的 environmentIntensity 0.82 对齐）
  vec3 ambient = hemi * 0.62 + vec3(0.82) * 0.35;
  vec3 light = ambient
    + KEY_COL * diffK * 1.95
    + FILL_COL * diffF * 0.42
    + RIM_COL * diffR * 1.15;
  // 边缘轮廓光：法线垂直视线时更亮，让粒子云有"边"
  vec3 viewDir = normalize(-mv.xyz);
  float rim = pow(1.0 - max(dot(normalize(normalMatrix * aNormal), vec3(0.0, 0.0, 1.0)), 0.0), 2.0);
  vec3 paletteBase = mix(aColor, uPaletteColor, uPaletteMix);
  vec3 lit = paletteBase * light + rim * 0.25;
  vColor = uOverlay > 0.5 ? mix(vec3(1.0, 0.25, 0.2), uPaletteColor, uPaletteMix) * (0.6 + rim) : lit;
  vAlpha = 0.92;
}
`;
const PARTICLE_FRAG = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vAlpha;
uniform float uOpacity;
uniform vec3 uTint;
uniform float uGlow;
void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float r = length(uv) * 2.0;
  // 亮核（固定 ~3px）+ 柔边 halo，比单一 smoothstep 更有"点"的质感
  float core = 1.0 - smoothstep(0.25, 0.55, r);
  float halo = (1.0 - smoothstep(0.5, 1.0, r)) * 0.35;
  float glowEnergy = halo * uGlow * 1.8;
  float a = (core + halo + glowEnergy) * vAlpha * uOpacity;
  if (a < 0.01) discard;
  vec3 color = vColor * uTint + vColor * glowEnergy * 1.35;
  gl_FragColor = vec4(color, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export type ParticleLabProps = {
  chapters: readonly ParticleLabChapter[];
  initialIndex?: number;
  initialSettings?: Partial<ParticleLabSettings>;
};

export function ParticleLab({ chapters, initialIndex = 0, initialSettings }: ParticleLabProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // URL 参数用 useSyncExternalStore 读：SSR 返回空覆盖（与 hydration 一致），客户端读到真实值并触发一次渲染，
  // 避免 useState 初始化函数在 hydrate 时"跑了但 DOM 不更新"的分裂状态。
  const urlOverrides = useSyncExternalStore(subscribeUrl, readUrlOverrides, () => EMPTY_OVERRIDES);
  const [settings, setSettings] = useState<ParticleLabSettings>(() => ({ ...DEFAULTS, ...initialSettings }));
  // URL 覆盖优先于本地 state；用户点面板改的是本地 state。useMemo 保证引用稳定，避免 effect 反复触发
  const effectiveSettings = useMemo<ParticleLabSettings>(() => ({ ...settings, ...urlOverrides }), [settings, urlOverrides]);
  const safeInitialIndex = Math.max(0, Math.min(initialIndex, chapters.length - 1));
  const [index, setIndex] = useState(safeInitialIndex);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState("");
  const [playing, setPlaying] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubP, setScrubP] = useState(0);
  const [paused, setPaused] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const settingsRef = useRef(effectiveSettings);
  const statusRef = useRef<"loading" | "ready" | "error">("loading");
  useEffect(() => { statusRef.current = status; }, [status]);
  const scrubbingRef = useRef(false);
  useEffect(() => { scrubbingRef.current = scrubbing; }, [scrubbing]);
  useEffect(() => { settingsRef.current = effectiveSettings; }, [effectiveSettings]);

  const chapter = chapters[index] ?? chapters[0];
  const nextChapter = chapters[(index + 1) % chapters.length];

  // three 场景句柄，跨 effect 共享
  const apiRef = useRef<{
    loadModel: (i: number) => Promise<void>;
    playMorph: () => Promise<void>;
    applySettings: (s: ParticleLabSettings) => void;
    seek: (p: number) => Promise<void>;
    resume: () => Promise<void> | void;
    getProgress: () => number;
    setIndex: (i: number) => void;
  } | null>(null);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    const hostEl: HTMLDivElement = host;
    let disposed = false;
    let frame = 0;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 60);
    // 工作台视口比首页画布窄（右侧有面板），相机略远让模型完整落在可视区
    camera.position.set(0, 0.04, 7.2);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.setAttribute("aria-hidden", "true");
    // 必须用 CSS 把画布钉在容器上；否则 setSize 后 drawing buffer 与布局尺寸脱节（高 DPR 下尤其明显）
    Object.assign(renderer.domElement.style, { position: "absolute", inset: "0", width: "100%", height: "100%", display: "block" });
    host.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.82;
    pmrem.dispose();
    scene.add(new THREE.HemisphereLight(0xfff2e0, 0x201a15, 0.62));
    const key = new THREE.DirectionalLight(0xfff1dd, 1.95); key.position.set(3.1, 4.2, 4.6); scene.add(key);
    const fill = new THREE.DirectionalLight(0xffd9b0, 0.42); fill.position.set(-3.4, 1.2, 2.6); scene.add(fill);
    const rim = new THREE.DirectionalLight(0xcfe0ef, 1.15); rim.position.set(-2.2, 2.4, -4.2); scene.add(rim);

    const holder = new THREE.Group();
    scene.add(holder);
    const models = new Map<number, THREE.Group>();
    const currentRef = { index: safeInitialIndex };
    let selectionVersion = 0;
    let prefetchTimer = 0;
    let loopBusy = false;
    let timePinned = false;

    const morph = new MorphParticles(MAX_COUNT);
    const particleCache = new Map<number, SampledParticles>();
    holder.add(morph.points);

    // 模型材质淡入淡出：换章时旧模型渐隐、新模型渐显，和粒子重叠，消除闪现。
    const fadeState = new Map<THREE.Group, { target: number; current: number }>();
    function setModelFade(group: THREE.Group, target: number) {
      const st = fadeState.get(group) ?? { target: 1, current: group.visible ? 1 : 0 };
      st.target = target;
      if (target > 0 && st.current === 0) { group.visible = true; st.current = 0.001; }
      fadeState.set(group, st);
    }
    function applyFades(delta: number) {
      for (const [group, st] of fadeState) {
        if (Math.abs(st.current - st.target) < 0.01) {
          if (st.target === 0 && group.visible) { group.visible = false; }
          continue;
        }
        st.current += (st.target - st.current) * Math.min(1, delta * 6);
        group.visible = true;
        group.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            const mat = m as THREE.MeshStandardMaterial;
            mat.opacity = st.current;
            mat.depthWrite = st.current > 0.5;
          }
        });
      }
    }

    // 全程粒子
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_COUNT * 3), 3));
    pGeo.setAttribute("aNormal", new THREE.BufferAttribute(new Float32Array(MAX_COUNT * 3), 3));
    pGeo.setAttribute("aColor", new THREE.BufferAttribute(new Float32Array(MAX_COUNT * 3), 3));
    pGeo.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(MAX_COUNT), 1));
    const pSize = pGeo.attributes.aSize.array as Float32Array;
    for (let i = 0; i < MAX_COUNT; i++) pSize[i] = 0.9 + Math.random() * 0.7;
    pGeo.setDrawRange(0, 0);
    const pMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        uSize: { value: 1 }, uOpacity: { value: 1 }, uOverlay: { value: 0 },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uGlow: { value: 0.35 },
        uPaletteColor: { value: new THREE.Color(PALETTE_COLOR.fabric) },
        uPaletteMix: { value: 0 },
      },
      vertexShader: PARTICLE_VERT, fragmentShader: PARTICLE_FRAG,
    });
    const pPoints = new THREE.Points(pGeo, pMat);
    pPoints.frustumCulled = false; pPoints.visible = false;
    holder.add(pPoints);

    function resize() {
      const w = hostEl.clientWidth, h = hostEl.clientHeight;
      if (!w || !h) {
        // 首帧容器可能还没布局完，下一帧再试
        requestAnimationFrame(resize);
        return;
      }
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    const ro = new ResizeObserver(resize); ro.observe(host); resize();

    // 用 Timer 替代已废弃的 Clock；只在每帧 update 一次
    const timer = new THREE.Timer();
    timer.connect(document);
    function render() {
      if (disposed) return;
      frame = requestAnimationFrame(render);
      timer.update();
      const delta = Math.min(timer.getDelta(), 0.05);
      const s = settingsRef.current;
      if (morph.active) setScrubPIfNeeded(morph.progress);
      if (s.autoRotate && !morph.active && !timePinned) holder.rotation.y += delta * 0.15;
      holder.updateWorldMatrix(true, false);
      morph.holderInverse.value.copy(holder.matrixWorld).invert();
      applyFades(delta);
      morph.update();
      if (s.autoLoop && !scrubbingRef.current && !timePinned && !morph.active && !loopBusy && statusRef.current === "ready" && preparedRef.current?.from === currentRef.index) {
        loopBusy = true;
        void playMorph().finally(() => { loopBusy = false; });
      }
      renderer.render(scene, camera);
    }
    render();

    async function loadModel(i: number, opts: { silent?: boolean } = {}) {
      const version = opts.silent ? null : ++selectionVersion;
      if (!opts.silent) {
        setStatus("loading");
        setErrorMessage("");
      }
      try {
        const ch = chapters[i];
        let group = models.get(i);
        if (!group) {
          const gltf = await preloadGLB(ch.model.path);
          if (disposed || (version !== null && version !== selectionVersion)) return;
          const root = gltf.scene.clone(true);
          normalizeModel(root, MODEL_HEIGHT);
          root.traverse((o) => {
            if (o instanceof THREE.Mesh) {
              o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false;
              // Keep materials fade-ready to avoid shader recompiles during a handoff.
              const mats = Array.isArray(o.material) ? o.material : [o.material];
              for (const m of mats) { const mat = m as THREE.MeshStandardMaterial; mat.transparent = true; mat.opacity = 1; mat.depthWrite = true; }
            }
          });
          morph.patchModel(root);
          group = new THREE.Group(); group.add(root);
          models.set(i, group);
        }
        if (group.parent !== holder) holder.add(group);
        if (opts.silent) return;
        timePinned = false;
        morph.showIdleModel(group);
        morph.points.visible = false;
        await fillParticleBuffer(group, i);
        if (disposed || version !== selectionVersion) return;
        for (const [k, g] of models) {
          if (k === i) {
            g.visible = true;
            g.traverse((o) => { if (o instanceof THREE.Mesh) { const mats = Array.isArray(o.material) ? o.material : [o.material]; for (const m of mats) { const mat = m as THREE.MeshStandardMaterial; mat.opacity = 1; mat.depthWrite = true; } } });
            fadeState.delete(g);
          } else {
            setModelFade(g, 0);
          }
        }
        holder.rotation.y = ch.view.yaw;
        currentRef.index = i;
        resize();
        applySettings(settingsRef.current);
        setStatus("ready");
        const nj = (i + 1) % chapters.length;
        requestAnimationFrame(() => { void prefetchAndPrepare(i, nj); });
      } catch (error) {
        if (disposed || (version !== null && version !== selectionVersion)) return;
        if (version !== null) {
          setStatus("error");
          setErrorMessage(error instanceof Error ? error.message : "模型加载失败，请检查 GLB 地址和网络后重试。");
          setPlaying(false);
        }
      }
    }

    async function prefetchAndPrepare(i: number, j: number) {
      if (disposed) return;
      const ch = chapters[j];
      try { await preloadGLB(ch.model.path); } catch { return; }
      if (disposed) return;
      let to = models.get(j);
      if (!to) {
        const gltf = await preloadGLB(ch.model.path);
        if (disposed) return;
        const root = gltf.scene.clone(true);
        normalizeModel(root, MODEL_HEIGHT);
        root.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.frustumCulled = false;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) { const mat = m as THREE.MeshStandardMaterial; mat.transparent = true; mat.opacity = 1; mat.depthWrite = true; }
          }
        });
        morph.patchModel(root);
        to = new THREE.Group(); to.add(root);
        to.visible = false;
        models.set(j, to);
        holder.add(to);
      }
      const from = models.get(i);
      if (!from || !to || currentRef.index !== i || timePinned || morph.active) return;
      const ok = await morph.prepareAsync(from, to, holder);
      if (!ok) return;
      preparedRef.current = { from: i, to: j };
      // 预热 GPU 上传：morph 首帧不再卡在 buffer 传输
      morph.warmupUpload();
    }
    const preparedRef = { current: null as { from: number; to: number } | null };

    async function playMorph() {
      const i = currentRef.index;
      const j = (i + 1) % chapters.length;
      const from = models.get(i);
      if (!from) return;
      let to = models.get(j);
      if (!to || !morph.isPrepared || preparedRef.current?.from !== i) {
        setPlaying(true);
        await loadModel(j, { silent: true });
        to = models.get(j);
        if (!to || disposed) return;
        morph.prepare(from, to, holder);
      }
      if (!to || disposed) return;
      setPlaying(true);
      setPaused(false);
      timePinned = false;
      fadeState.delete(from);
      fadeState.delete(to);
      from.visible = true;
      to.visible = true;
      to.traverse((o) => { if (o instanceof THREE.Mesh) { const ms = Array.isArray(o.material) ? o.material : [o.material]; for (const m of ms) { const mm = m as THREE.MeshStandardMaterial; mm.opacity = 1; mm.depthWrite = true; } } });
      await morph.morph(from, to, holder);
      if (disposed) return;
      finishMorph(j);
    }

    /** 形变结束的收尾：隐藏旧模型、切换章索引、预算下一章。playMorph 与 resume 共用。 */
    function finishMorph(j: number) {
      const from = models.get(currentRef.index);
      const to = models.get(j);
      if (from) from.visible = false;
      if (to) {
        morph.showIdleModel(to);
        to.visible = true;
        void fillParticleBuffer(to, j);
      }
      setStatus("ready");
      setScrubP(1);
      currentRef.index = j;
      timePinned = false;
      setIndex(j); setPlaying(false); setPaused(false);
      // 继续预算下下一章：延迟 1.2s
      prefetchTimer = window.setTimeout(() => { void prefetchAndPrepare(j, (j + 1) % chapters.length); }, 1200);
    }

    async function fillParticleBuffer(group: THREE.Group, modelIndex = currentRef.index) {
      let sampled = particleCache.get(modelIndex);
      if (!sampled) {
        sampled = sampleObject3D(group, MAX_COUNT, { seed: 1, normalize: false });
        // Convert sampled world coordinates once before caching holder-local buffers.
        holder.updateWorldMatrix(true, false);
        const inv = holder.matrixWorld.clone().invert();
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(inv);
        const point = new THREE.Vector3();
        for (let i = 0; i < sampled.positions.length; i += 3) {
          point.set(sampled.positions[i], sampled.positions[i + 1], sampled.positions[i + 2]).applyMatrix4(inv);
          sampled.positions[i] = point.x; sampled.positions[i + 1] = point.y; sampled.positions[i + 2] = point.z;
          point.set(sampled.normals[i], sampled.normals[i + 1], sampled.normals[i + 2]).applyMatrix3(normalMatrix).normalize();
          sampled.normals[i] = point.x; sampled.normals[i + 1] = point.y; sampled.normals[i + 2] = point.z;
        }
        particleCache.set(modelIndex, sampled);
      }
      (pGeo.attributes.position.array as Float32Array).set(sampled.positions);
      (pGeo.attributes.aNormal.array as Float32Array).set(sampled.normals);
      (pGeo.attributes.aColor.array as Float32Array).set(sampled.colors);
      for (const n of ["position", "aNormal", "aColor", "aSize"]) pGeo.attributes[n].needsUpdate = true;
    }

    let lastScrub = -1;
    function setScrubPIfNeeded(p: number) { if (Math.abs(p - lastScrub) > 0.005) { lastScrub = p; setScrubP(p); } }

    function applySettings(s: ParticleLabSettings) {
      morph.configure({ swirl: s.swirl, radius: s.radius, duration: s.duration, size: s.size, count: s.count, opacity: s.opacity, glow: s.glow, palette: PALETTE_COLOR[s.palette], light: s.background === "light" });
      pMat.uniforms.uSize.value = s.size;
      pMat.uniforms.uOpacity.value = s.opacity;
      pMat.uniforms.uGlow.value = s.glow;
      pMat.uniforms.uPaletteColor.value.set(PALETTE_COLOR[s.palette]);
      pMat.uniforms.uPaletteMix.value = s.palette === "fabric" ? 0 : 0.82;
      const cur = models.get(currentRef.index);
      const showPbr = s.mode !== "particles";
      if (cur && !morph.active && !timePinned) cur.visible = showPbr;
      pPoints.visible = s.mode === "particles" || s.mode === "overlay";
      pMat.uniforms.uOpacity.value = s.mode === "overlay" ? 0.6 : s.opacity;
      pMat.uniforms.uOverlay.value = s.mode === "overlay" ? 1 : 0;
      // 浅色背景下把粒子压暗，否则整片发白看不见
      pMat.uniforms.uTint.value.setScalar(s.background === "light" ? 0.55 : 1);
      if ((s.mode === "particles" || s.mode === "overlay") && cur) {
        pGeo.setDrawRange(0, s.count);
      } else {
        pGeo.setDrawRange(0, 0);
      }
    }

    // 预热：以 1 个粒子画一帧触发 morph shader 编译，避免首次形变卡 100ms
    function warmupShaders() {
      morph.points.visible = true;
      morph.points.geometry.setDrawRange(0, 1);
      morph.points.position.y = -999; // 画在视锥外
      renderer.compile(scene, camera);
      morph.points.position.y = 0;
      morph.points.visible = false;
      morph.points.geometry.setDrawRange(0, 0);
    }
    async function seek(p: number) {
      timePinned = true;
      const i = currentRef.index;
      const j = (i + 1) % chapters.length;
      const from = models.get(i);
      if (!from) return;
      let to = models.get(j);
      if (!to || !morph.isPrepared || preparedRef.current?.from !== i) {
        await loadModel(j, { silent: true });
        to = models.get(j);
        if (!to || disposed) return;
        morph.prepare(from, to, holder);
        preparedRef.current = { from: i, to: j };
      }
      fadeState.delete(from);
      fadeState.delete(to!);
      from.visible = true; to!.visible = true;
      morph.bindForSeek(from, to!);
      morph.setProgress(p);
      // 定格态：playing=false（没在播放），paused=true（停在中间，可"继续"）
      setPlaying(false);
      setPaused(p > 0 && p < 1);
      // 自动旋转暂停，便于定格观察
    }
    apiRef.current = {
      loadModel, playMorph, applySettings, setIndex: (i) => { currentRef.index = i; }, seek,
      resume: () => {
        const j = (currentRef.index + 1) % chapters.length;
        setPaused(false);
        return Promise.resolve(morph.resume()).then(() => {
          if (disposed) return;
          // morph.resume() 在 t>=1 时不会动 mode，直接走收尾；播完也走收尾
          finishMorph(j);
        });
      },
      getProgress: () => morph.progress,
    };
    if (process.env.NODE_ENV !== "production") (window as unknown as { __lab?: unknown }).__lab = {
      debug: () => {
        const pos = pGeo.attributes.position.array as Float32Array;
        const bb = new THREE.Box3();
        let nonZero = 0;
        for (let i = 0; i < pos.length; i += 3) { if (pos[i] || pos[i+1] || pos[i+2]) { nonZero++; bb.expandByPoint(new THREE.Vector3(pos[i], pos[i+1], pos[i+2])); } }
        const cur = models.get(currentRef.index);
        // 把 PBR 模型的每个顶点转到 holder 本地空间再算包围盒，与粒子同空间可比
        let pbb: THREE.Box3 | null = null;
        if (cur) {
          holder.updateWorldMatrix(true, false);
          const inv = holder.matrixWorld.clone().invert();
          pbb = new THREE.Box3();
          const v = new THREE.Vector3();
          cur.updateWorldMatrix(true, true);
          cur.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            const p = o.geometry.getAttribute("position");
            for (let i = 0; i < p.count; i += 7) {
              v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
              pbb!.expandByPoint(v);
            }
          });
        }
        return {
          particleNonZero: nonZero, drawRange: pGeo.drawRange.count, pVisible: pPoints.visible,
          particleBBox: { min: bb.min.toArray().map(v => +v.toFixed(2)), max: bb.max.toArray().map(v => +v.toFixed(2)) },
          pbrBBox: pbb ? { min: pbb.min.toArray().map(v => +v.toFixed(2)), max: pbb.max.toArray().map(v => +v.toFixed(2)) } : null,
          holderRotY: +holder.rotation.y.toFixed(3),
          morphActive: morph.active, morphProgress: +morph.progress.toFixed(3), morphVisible: morph.points.visible, morphCount: morph.points.geometry.drawRange.count,
          pPointsParent: pPoints.parent?.type, pPointsWorldScale: pPoints.getWorldScale(new THREE.Vector3()).x.toFixed(3),
          tint: (pMat.uniforms.uTint.value as THREE.Color).r,
        };
      },
    };
    loadModel(safeInitialIndex).then(() => {
      if (!disposed) warmupShaders();
    });

    return () => {
      disposed = true;
      if (prefetchTimer) window.clearTimeout(prefetchTimer);
      cancelAnimationFrame(frame);
      ro.disconnect();
      timer.disconnect();
      morph.dispose(); pGeo.dispose(); pMat.dispose(); envTarget.dispose();
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
      if (typeof window !== "undefined") delete (window as unknown as { __lab?: unknown }).__lab;
      apiRef.current = null;
    };
  }, [chapters, safeInitialIndex]);

  useEffect(() => { apiRef.current?.applySettings(effectiveSettings); }, [effectiveSettings]);
  useEffect(() => { apiRef.current?.setIndex(index); }, [index]);

  // 响应式：窄屏切上下布局
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const update = useCallback(<K extends keyof ParticleLabSettings>(k: K, v: ParticleLabSettings[K]) => {
    const queryKey = k === "mode" ? "mode" : k === "count" ? "count" : k === "background" ? "bg" : k === "glow" ? "glow" : k === "palette" ? "palette" : null;
    if (queryKey) clearUrlOverrides([queryKey]);
    setActivePreset(null);
    setSettings((p) => ({ ...p, [k]: v }));
  }, []);
  const applyPreset = useCallback((preset: (typeof DEMO_PRESETS)[number]) => {
    clearUrlOverrides(["mode", "count", "bg", "glow", "palette"]);
    setSettings((current) => ({ ...current, ...preset.settings }));
    setActivePreset(preset.id);
    setScrubP(0);
    setPaused(false);
  }, []);
  const bg = effectiveSettings.background === "dark" ? "#151312" : "#efe9df";
  const fg = effectiveSettings.background === "dark" ? "#f1e9dc" : "#2a241f";
  const muted = effectiveSettings.background === "dark" ? "#9a8f80" : "#7a6f63";
  const line = effectiveSettings.background === "dark" ? "rgba(241,233,220,0.12)" : "rgba(42,36,31,0.14)";
  const accent = "#cf9e62";

  const s = (extra: CSSProperties = {}): CSSProperties => ({ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, ...extra });

  const canMorph = status === "ready" && !playing && effectiveSettings.mode !== "particles" && effectiveSettings.mode !== "overlay";
  const morphHint = effectiveSettings.mode === "particles" || effectiveSettings.mode === "overlay" ? "（切到 PBR/形变模式可用）" : "";

  const panel = (
    <aside
      style={
        isMobile
          ? {
              // 移动端：底部抽屉，覆盖在视口上，不挤占 3D 区域
              position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 2,
              borderTop: `1px solid ${line}`, background: bg,
              padding: "10px 16px calc(10px + env(safe-area-inset-bottom))",
              height: panelOpen ? "60dvh" : 52,
              overflowY: panelOpen ? "auto" : "hidden",
              display: "flex", flexDirection: "column", gap: 14,
              transition: "height 220ms ease",
              boxShadow: panelOpen ? "0 -12px 32px rgba(0,0,0,0.25)" : "none",
            }
          : { borderLeft: `1px solid ${line}`, padding: 20, overflowY: "auto", display: "flex", flexDirection: "column", gap: 18 }
      }
    >
      {isMobile && (
        <button onClick={() => setPanelOpen((v) => !v)} style={{ ...btn(line, fg), width: "100%", justifyContent: "space-between", display: "flex" }}>
          <span>参数面板</span><span>{panelOpen ? "▲" : "▼"}</span>
        </button>
      )}
      {!isMobile || panelOpen ? (
        <>
          <Section title="演示效果" muted={muted}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, marginTop: 8 }}>
              {DEMO_PRESETS.map((preset) => {
                const selected = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => applyPreset(preset)}
                    style={{
                      display: "grid", gridTemplateColumns: "42px minmax(0, 1fr)", alignItems: "center", gap: 9,
                      minHeight: 62, padding: "8px 9px", textAlign: "left", color: fg,
                      background: selected ? (effectiveSettings.background === "dark" ? "rgba(207,158,98,0.14)" : "rgba(139,93,44,0.10)") : "transparent",
                      border: `1px solid ${selected ? accent : line}`, borderRadius: 8, cursor: "pointer", font: "inherit",
                    }}
                  >
                    <PresetGlyph id={preset.id} />
                    <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: 650 }}>{preset.title}</span>
                      <span style={{ fontSize: 9, lineHeight: 1.35, color: muted }}>{preset.detail}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {DEMO_PRESETS.find((preset) => preset.id === activePreset)?.settings.autoLoop && (
              <div style={{ marginTop: 8, color: muted, fontSize: 10, lineHeight: 1.5 }}>
                演示会在下一章预热完成后自动开始。关闭「自动循环换章」即可手动播放或拖动时间轴。
              </div>
            )}
          </Section>
          <Section title="模式" muted={muted}>
            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              {(["pbr", "particles", "dissolve", "overlay"] as ParticleLabMode[]).map((m) => (
                <button key={m} onClick={() => update("mode", m)} style={{ ...btn(line, fg), flex: 1, background: effectiveSettings.mode === m ? accent : "transparent", color: effectiveSettings.mode === m ? "#1a1511" : fg }}>
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>
          </Section>
          <Group title="粒子" muted={muted} line={line}>
            <Slider label="粒子数" value={effectiveSettings.count} min={MIN_COUNT} max={MAX_COUNT} step={1000} onChange={(v) => update("count", v)} />
            <Slider label="点尺寸" value={effectiveSettings.size} min={0.3} max={3} step={0.1} onChange={(v) => update("size", v)} />
            <Slider label="透明度" value={effectiveSettings.opacity} min={0.2} max={1} step={0.05} onChange={(v) => update("opacity", v)} />
            <Slider label="发光强度" value={effectiveSettings.glow} min={0} max={2} step={0.1} onChange={(v) => update("glow", v)} />
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, color: muted, marginRight: 2 }}>色彩</span>
              {([ ["fabric", "原色", "#d7c6a2"], ["amber", "琥珀", "#ffb347"], ["ice", "冰蓝", "#72d9ff"], ["rose", "玫瑰", "#ff7396"] ] as const).map(([palette, title, swatch]) => (
                <button key={palette} aria-label={`色彩：${title}`} title={title} onClick={() => update("palette", palette)} style={{ width: 24, height: 24, borderRadius: "50%", border: `2px solid ${effectiveSettings.palette === palette ? accent : line}`, background: swatch, cursor: "pointer" }} />
              ))}
            </div>
          </Group>
          <Group title="换装轨迹" muted={muted} line={line}>
            <Slider label="时长 (ms)" value={effectiveSettings.duration} min={600} max={4000} step={100} onChange={(v) => update("duration", v)} />
            <Slider label="旋转幅度" value={effectiveSettings.swirl} min={0} max={6} step={0.1} onChange={(v) => update("swirl", v)} />
            <Slider label="展开半径" value={effectiveSettings.radius} min={0.65} max={1.9} step={0.05} onChange={(v) => update("radius", v)} />
          </Group>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={effectiveSettings.autoRotate} onChange={(e) => update("autoRotate", e.target.checked)} />
            自动旋转
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={effectiveSettings.autoLoop} onChange={(e) => update("autoLoop", e.target.checked)} />
            自动循环换章
          </label>
          <Section title="背景" muted={muted}>
            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              {(["dark", "light"] as const).map((b) => (
                <button key={b} onClick={() => update("background", b)} style={{ ...btn(line, fg), flex: 1, background: effectiveSettings.background === b ? accent : "transparent", color: effectiveSettings.background === b ? "#1a1511" : fg }}>{b === "dark" ? "深色" : "浅色"}</button>
              ))}
            </div>
          </Section>
          <div style={{ borderTop: `1px solid ${line}`, paddingTop: 14, color: muted, lineHeight: 1.6, fontSize: 11 }}>
            <div>· 「形变换章」点 ▶ 触发，或勾选自动循环</div>
            <div>· URL 参数：<code>?mode=particles&amp;count=20000&amp;glow=1.2&amp;palette=ice</code></div>
          </div>
        </>
      ) : null}
    </aside>
  );

  return (
    <div
      style={{
        display: "grid",
        ...(isMobile ? { position: "relative", gridTemplateRows: "1fr", height: "100dvh" } : { gridTemplateColumns: "1fr 320px", height: "100vh" }),
        background: bg, color: fg, ...s(),
      }}
    >
      <div style={{ position: "relative", minWidth: 0 }}>
        <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
        {/* 左上：标题与状态 */}
        <div style={{ position: "absolute", top: 20, left: 24, right: isMobile ? 24 : undefined, display: "flex", flexDirection: "column", gap: 6, pointerEvents: "none" }}>
          <div style={{ letterSpacing: 3, fontSize: 11, color: muted }}>PARTICLE LAB</div>
          <div style={{ fontSize: isMobile ? 15 : 18, fontWeight: 600 }}>{chapter.model.label}</div>
          <div style={{ fontSize: 11, color: muted }}>{chapter.station} · {chapter.dateLabel} · {status}</div>
        </div>
        {status === "error" && (
          <div role="alert" style={{ position: "absolute", top: 98, left: 24, right: 24, zIndex: 1, maxWidth: 520, padding: 14, border: `1px solid ${line}`, background: bg, color: fg }}>
            <div>{errorMessage || "模型加载失败。"}</div>
            <button onClick={() => { void apiRef.current?.loadModel(index); }} style={{ ...btn(line, fg), marginTop: 10 }}>重试</button>
          </div>
        )}
        {/* 时间轴：拖动定格任意进度 */}
        <div
          style={{ position: "absolute", bottom: isMobile ? 124 : 84, left: 24, right: 24, display: "flex", alignItems: "center", gap: 12 }}
          onPointerDown={() => { setScrubbing(true); void apiRef.current?.seek(scrubP); }}
        >
          <span style={{ color: muted, fontSize: 11, whiteSpace: "nowrap" }}>进度</span>
          <input
            type="range" min={0} max={1} step={0.002} value={scrubP}
            onChange={(e) => { const p = Number(e.target.value); setScrubP(p); void apiRef.current?.seek(p); }}
            onPointerUp={() => { setScrubbing(false); }}
            style={{ flex: 1, accentColor: "#cf9e62" }}
          />
          <span style={{ color: muted, fontSize: 11, width: 44, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{(scrubP * 100).toFixed(0)}%</span>
        </div>
        {/* 底部：上一件 / 播放 / 下一件 */}
        <div style={{ position: "absolute", bottom: isMobile ? 64 : 24, left: 24, right: 24, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button onClick={() => { const i = (index - 1 + chapters.length) % chapters.length; setIndex(i); setScrubP(0); void apiRef.current?.loadModel(i); }} disabled={playing} style={{ ...btn(line, fg), opacity: playing ? 0.4 : 1 }}>← 上一件</button>
          {paused && !playing && (
            <button onClick={() => { void apiRef.current?.resume(); }} style={{ ...btn(accent, "#1a1511"), background: accent, fontWeight: 600 }}>▶ 继续</button>
          )}
          <button
            onClick={() => { if (canMorph) void apiRef.current?.playMorph(); }}
            disabled={!canMorph}
            title={morphHint || undefined}
            style={{ ...btn(accent, "#1a1511"), background: accent, fontWeight: 600, opacity: canMorph ? 1 : 0.5 }}
          >
            {playing ? "形变中…" : `▶ 形变 → ${nextChapter.model.label.slice(0, 10)}`}
          </button>
          <span style={{ color: muted }}>{index + 1} / {chapters.length}</span>
          {morphHint && !isMobile && <span style={{ color: muted, fontSize: 11 }}>{morphHint}</span>}
        </div>
      </div>
      {panel}
    </div>
  );
}

function btn(line: string, fg: string): CSSProperties {
  return { border: `1px solid ${line}`, color: fg, background: "transparent", padding: "8px 14px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit", fontSize: 12 };
}
function PresetGlyph({ id }: { id: string }) {
  const dots: Record<string, Array<[number, number, number]>> = {
    silhouette: [[7,8,1.3],[12,6,1.2],[18,8,1.4],[10,13,1.4],[16,14,1.2],[22,13,1.5],[8,19,1.2],[14,21,1.5],[21,20,1.2],[11,26,1.3],[17,28,1.4],[24,26,1.2],[14,33,1.1],[20,34,1.3]],
    vortex: [[5,20,1.2],[10,12,1.4],[17,8,1.3],[25,10,1.5],[31,16,1.2],[29,24,1.4],[22,29,1.2],[14,27,1.5],[9,21,1.2],[16,17,1.1],[22,18,1.5],[19,23,1.2],[36,8,1.1],[36,31,1.1]],
    ghost: [[8,9,1.2],[14,8,1.2],[20,10,1.2],[25,15,1.2],[27,22,1.2],[23,28,1.2],[17,31,1.2],[11,28,1.2],[7,22,1.2],[13,15,1.2],[19,17,1.2],[22,22,1.2],[17,25,1.2],[33,12,1.1],[35,28,1.1]],
    slow: [[7,9,1.2],[13,6,1.3],[19,9,1.2],[24,14,1.3],[27,20,1.2],[23,27,1.3],[17,31,1.2],[11,28,1.3],[7,21,1.2],[13,15,1.2],[19,16,1.3],[21,22,1.2],[16,25,1.3],[32,9,1.1],[36,31,1.1]],
  };
  const color = id === "slow" ? "#9e7449" : "#d5a86e";
  return (
    <svg aria-hidden="true" viewBox="0 0 42 40" width="42" height="40" style={{ display: "block", borderRadius: 5, background: "rgba(127,105,80,0.10)" }}>
      {dots[id].map(([cx, cy, r], index) => <circle key={index} cx={cx} cy={cy} r={r} fill={color} opacity={id === "ghost" && index % 2 === 0 ? 0.44 : 0.88} />)}
      {id === "vortex" && <path d="M6 21c3-13 23-19 29-7 6 12-12 22-22 13" fill="none" stroke={color} strokeWidth=".7" opacity=".46" />}
      {id === "slow" && <path d="M4 36h34" stroke={color} strokeWidth=".7" opacity=".36" />}
    </svg>
  );
}
function label(muted: string): CSSProperties {
  return { fontSize: 11, color: muted, letterSpacing: 1 };
}
function Section({ title, muted, children }: { title: string; muted: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={label(muted)}>{title}</div>
      {children}
    </div>
  );
}
function Group({ title, muted, line, children }: { title: string; muted: string; line: string; children: React.ReactNode }) {
  return (
    <div style={{ borderTop: `1px solid ${line}`, paddingTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ ...label(muted), letterSpacing: 1 }}>{title}</div>
      {children}
    </div>
  );
}

function Slider({ label: text, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <span style={{ ...label("inherit"), lineHeight: "16px" }}>{text}</span>
        <span style={{ opacity: 0.8, fontVariantNumeric: "tabular-nums", lineHeight: "16px" }}>{value}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ width: "100%", accentColor: "#cf9e62" }} />
    </label>
  );
}
