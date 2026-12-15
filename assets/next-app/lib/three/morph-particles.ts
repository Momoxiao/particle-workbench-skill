import * as THREE from "three";
import { sampleObject3D } from "./particle-sampler";

export type MorphPhase = "idle" | "morphing";

// Mesh fragments and sampled particles evaluate the same local handoff time.
const SURFACE_CLOCK = /* glsl */ `
float cellHash(vec3 i) {
  vec3 a = fract(i * vec3(0.1031, 0.11369, 0.13787));
  a += dot(a, a.yzx + 19.19);
  return fract((a.x + a.y) * a.z);
}
float surfaceTime(vec3 p) {
  vec3 q = p * 19.0 + 1.35 * sin(p.yzx * 9.0);
  float surfaceNoise = 0.5 + 0.5 * sin(q.x + sin(q.y)) * cos(q.z - 0.7 * q.y);
  float h = clamp(0.5 + p.y / 2.4, 0.0, 1.0);
  return 0.78 * h + 0.16 * surfaceNoise + 0.06 * cellHash(floor(p * 80.0));
}
float leaves(vec3 p) { return 0.015 + 0.43 * surfaceTime(p); }
float lands(vec3 p) { return 0.57 + 0.405 * (1.0 - surfaceTime(p)); }
`;

const VERTEX = /* glsl */ `
attribute vec3 aTarget;
attribute vec3 aTargetColor;
attribute vec4 aStar;
uniform float uProgress;
uniform float uSwirl;
uniform float uRadius;
uniform float uSize;
uniform float uOpacity;
uniform float uLightBg;
uniform float uGlow;
uniform vec3 uPaletteColor;
uniform float uPaletteMix;
varying vec3 vColor;
varying float vAlpha;
varying float vFlare;
const float TAU = 6.2831853;

${SURFACE_CLOCK}
void main() {
  float birth = leaves(position);
  float arrival = lands(aTarget);
  float age = clamp((uProgress - birth) / (arrival - birth), 0.0, 1.0);
  float flight = smoothstep(0.0, 1.0, age);
  float away = 4.0 * flight * (1.0 - flight);
  float fromAngle = atan(position.z, position.x + 0.00001);
  float toAngle = atan(aTarget.z, aTarget.x + 0.00001);
  float shortest = atan(sin(toAngle - fromAngle), cos(toAngle - fromAngle));
  // Smoothly exchange an extra full revolution for an exact landing as swirl grows.
  float turnWeight = smoothstep(0.0, 3.0, uSwirl);
  float angle = fromAngle + shortest * flight;
  float spin = TAU * flight + uSwirl * away * (0.32 + 0.23 * position.y);
  float orbitAngle = angle + spin;
  // Gather nearby points into two rotating arcs only in mid-flight.
  float crest = position.y * 4.8 + flight * TAU;
  orbitAngle -= 0.48 * sin(2.0 * (orbitAngle - crest)) * away;
  vec2 heading = mix(vec2(cos(angle), sin(angle)), vec2(cos(orbitAngle), sin(orbitAngle)), turnWeight);
  float surfaceRadius = mix(length(position.xz), length(aTarget.xz), flight);
  float extent = min(uRadius, 0.70 * abs(modelViewMatrix[3].z) / projectionMatrix[0][0]);
  float radius = surfaceRadius + away * extent * (0.32 + 0.19 * surfaceRadius + 0.07 * aStar.z);
  vec3 p = vec3(radius * heading.x, mix(position.y, aTarget.y, flight)
               + away * (0.15 + 0.13 * sin(fromAngle * 2.0 + position.y * 3.0)), radius * heading.y);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float nearSide = smoothstep(-0.7, 0.7, mv.z - modelViewMatrix[3].z);
  float spark = smoothstep(0.972, 1.0, aStar.w) * away * nearSide;
  vFlare = spark;
  gl_PointSize = uSize * (18.0 + 9.0 * away) / -mv.z * (0.75 + aStar.z * 0.58 + spark * 4.0);
  vec3 cloth = mix(color, aTargetColor, smoothstep(0.45, 0.90, age));
  float depthLight = mix(1.0, mix(0.28, 1.15, nearSide), away);
  vec3 paletteCloth = mix(cloth, uPaletteColor, uPaletteMix);
  vColor = paletteCloth * depthLight * mix(1.34, 0.82, uLightBg) + spark * mix(vec3(1.35, 0.82, 0.29), uPaletteColor, uPaletteMix);
  vAlpha = (uProgress >= birth && uProgress < arrival ? 1.0 : 0.0) * uOpacity * (0.96 - 0.18 * away);

}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vFlare;
uniform float uGlow;
void main() {
  vec2 xy = abs(gl_PointCoord * 2.0 - 1.0);
  float r2 = dot(xy, xy);
  float glow = exp(-4.5 * r2) * (1.0 - smoothstep(0.72, 1.0, r2));
  float rays = exp(-26.0 * min(xy.x, xy.y)) * max(0.0, 1.0 - max(xy.x, xy.y));
  float alpha = vAlpha * max(glow * (0.55 + uGlow * 0.7), vFlare * rays * (0.7 + uGlow));
  if (alpha < 0.008) discard;
  gl_FragColor = vec4(vColor, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
export class MorphParticles {
  readonly points: THREE.Points;
  private geometry: THREE.BufferGeometry;
  private material: THREE.ShaderMaterial;
  private count = 0;
  private mode: MorphPhase = "idle";
  private startedAt = 0;
  private duration = 1800;
  private resolve: (() => void) | null = null;
  private ownedMaterials = new Set<THREE.Material>();
  readonly holderInverse = { value: new THREE.Matrix4() };
  private roles = new WeakMap<THREE.Material, { value: number }>();
  private endpoints: { from: THREE.Object3D; to: THREE.Object3D } | null = null;

  patchModel(root: THREE.Object3D) {
    const copies = new Map<THREE.Material, THREE.Material>();
    const own = (original: THREE.Material) => {
      let copy = copies.get(original);
      if (!copy) {
        copy = original.clone();
        const role = { value: 0 };
        this.roles.set(copy, role);
        copy.customProgramCacheKey = () => "fabric-particle-handoff";
        copy.onBeforeCompile = (shader) => {
          shader.uniforms.uSurfaceRole = role;
          shader.uniforms.uProgress = this.material.uniforms.uProgress;
          shader.uniforms.uHolderInverse = this.holderInverse;
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nuniform mat4 uHolderInverse; varying vec3 vSurface;")
            .replace("#include <project_vertex>", "#include <project_vertex>\nvSurface = (uHolderInverse * modelMatrix * vec4(transformed, 1.0)).xyz;");
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", `#include <common>\nvarying vec3 vSurface; uniform float uSurfaceRole; uniform float uProgress;\n${SURFACE_CLOCK}`)
            .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
              if (uSurfaceRole < -0.5 && uProgress >= leaves(vSurface)) discard;
              if (uSurfaceRole > 0.5 && uProgress < lands(vSurface)) discard;`);
        };
        copies.set(original, copy);
        this.ownedMaterials.add(copy);
      }
      return copy;
    };
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
    });
  }
  constructor(private maxCount = 12000) {
    this.count = maxCount;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(maxCount * 3), 3));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(maxCount * 3), 3));
    this.geometry.setAttribute("aTarget", new THREE.BufferAttribute(new Float32Array(maxCount * 3), 3));
    this.geometry.setAttribute("aTargetColor", new THREE.BufferAttribute(new Float32Array(maxCount * 3), 3));
    const stars = new Float32Array(maxCount * 4);
    let seed = 1979;
    for (let i = 0; i < stars.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      stars[i] = seed / 0x100000000;
    }
    this.geometry.setAttribute("aStar", new THREE.BufferAttribute(stars, 4));
    this.geometry.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      uniforms: {
        uProgress: { value: 0 },
        uSwirl: { value: 2 },
        uRadius: { value: 1.45 },
        uSize: { value: 1 },
        uLightBg: { value: 0 },
        uOpacity: { value: 1 },
        uGlow: { value: 0.35 },
        uPaletteColor: { value: new THREE.Color("#ffffff") },
        uPaletteMix: { value: 0 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  /**
   * 设置两端：采样 from/to 表面，转到 space（通常是 holder）的本地空间，按空间区域配对。
   */
  setEndpoints(from: THREE.Object3D, to: THREE.Object3D, space: THREE.Object3D) {
    const A = this.sampleIn(from, space, 1);
    const B = this.sampleIn(to, space, 2);
    this.setEndpointsFrom(A, B);
  }

  private setEndpointsFrom(A: ReturnType<typeof sampleObject3D>, B: ReturnType<typeof sampleObject3D>) {
    const n = this.maxCount;
    // Pair equal-size spatial regions. The left/right split keeps sleeves on their
    // own side, then height and depth splits keep neighbouring threads together.
    const sourceIds = Uint32Array.from({ length: n }, (_, i) => i);
    const targetIds = sourceIds.slice();
    const axisOrder = [0, 1, 1, 2, 0, 1];
    function pairRegions(lo: number, hi: number, level: number) {
      const axis = axisOrder[level % axisOrder.length];
      sourceIds.subarray(lo, hi).sort((a, b) => A.positions[a * 3 + axis] - A.positions[b * 3 + axis]);
      targetIds.subarray(lo, hi).sort((a, b) => B.positions[a * 3 + axis] - B.positions[b * 3 + axis]);
      if (hi - lo <= 12) return;
      const mid = (lo + hi) >>> 1;
      pairRegions(lo, mid, level + 1);
      pairRegions(mid, hi, level + 1);
    }
    pairRegions(0, n, 0);
    const target = new Float32Array(n * 3);
    const targetColor = new Float32Array(n * 3);
    for (let rank = 0; rank < n; rank++) {
      const src = sourceIds[rank] * 3;
      const dst = targetIds[rank] * 3;
      for (let c = 0; c < 3; c++) {
        target[src + c] = B.positions[dst + c];
        targetColor[src + c] = B.colors[dst + c];
      }
    }
    const g = this.geometry;
    (g.attributes.position.array as Float32Array).set(A.positions);
    (g.attributes.color.array as Float32Array).set(A.colors);
    (g.attributes.aTarget.array as Float32Array).set(target);
    (g.attributes.aTargetColor.array as Float32Array).set(targetColor);
    for (const name of ["position", "color", "aTarget", "aTargetColor"]) g.attributes[name].needsUpdate = true;
    g.setDrawRange(0, this.count);
  }

  /** 采样 root 表面并变换到 space 的本地空间。 */
  private sampleIn(root: THREE.Object3D, space: THREE.Object3D, seed: number) {
    const s = sampleObject3D(root, this.maxCount, { seed, normalize: false });
    root.updateWorldMatrix(true, true);
    space.updateWorldMatrix(true, false);
    const inv = space.matrixWorld.clone().invert();
    const rot = new THREE.Matrix3().getNormalMatrix(inv);
    const v = new THREE.Vector3();
    for (let i = 0; i < s.positions.length; i += 3) {
      v.set(s.positions[i], s.positions[i+1], s.positions[i+2]).applyMatrix4(inv);
      s.positions[i] = v.x; s.positions[i+1] = v.y; s.positions[i+2] = v.z;
      v.set(s.normals[i], s.normals[i+1], s.normals[i+2]).applyMatrix3(rot).normalize();
      s.normals[i] = v.x; s.normals[i+1] = v.y; s.normals[i+2] = v.z;
    }
    return s;
  }

  private prepared = false;
  private prepareToken = 0;

  /** 预先计算两端配对（耗时 ~100ms），之后 morph() 零阻塞。同步版。 */
  prepare(from: THREE.Object3D, to: THREE.Object3D, space: THREE.Object3D) {
    this.setEndpoints(from, to, space);
    this.prepared = true;
  }

  /**
   * 分帧版 prepare：把采样 A / 采样 B / 配对三段用 setTimeout 让出主线程，
   * 每段 ~60-140ms 但不会和其它工作叠在同一帧，避免任何单帧 >300ms 的长任务。
   * 返回 Promise，resolve 时已 prepare 完成；若期间 morph() 被调用则取消。
   */
  prepareAsync(from: THREE.Object3D, to: THREE.Object3D, space: THREE.Object3D): Promise<boolean> {
    const token = ++this.prepareToken;
    const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));
    return (async () => {
      const A = this.sampleIn(from, space, 1);
      await yieldFrame();
      if (token !== this.prepareToken) return false;
      const B = this.sampleIn(to, space, 2);
      await yieldFrame();
      if (token !== this.prepareToken) return false;
      this.setEndpointsFrom(A, B);
      this.prepared = true;
      return true;
    })();
  }

  /** 取消进行中的 prepareAsync。 */
  cancelPrepare() { this.prepareToken++; }

  get isPrepared() { return this.prepared; }

  bindForSeek(from: THREE.Object3D, to: THREE.Object3D) {
    this.endpoints = { from, to };
    this.setRole(from, -1);
    this.setRole(to, 1);
  }

  private setRole(root: THREE.Object3D, value: number) {
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        const role = this.roles.get(material);
        if (role) role.value = value;
        material.opacity = 1;
        material.depthWrite = true;
      }
    });
  }

  /** 把已准备好的 buffer 上传到 GPU（画 1 个粒子在视锥外），避免 morph 首帧卡顿。 */
  warmupUpload() {
    if (!this.prepared || !this.points.parent) return;
    const wasVisible = this.points.visible;
    const y = this.points.position.y;
    this.points.position.y = -999;
    this.points.visible = true;
    const g = this.geometry;
    const prev = g.drawRange.count;
    g.setDrawRange(0, 1);
    for (const name of ["position", "color", "aTarget", "aTargetColor", "aStar"]) g.attributes[name].needsUpdate = true;
    // 下一帧恢复（渲染器会在这一帧 upload）
    requestAnimationFrame(() => {
      // drawRange/position 无论如何都恢复；visible 只在仍 idle 时恢复
      // （若 morph() 已启动，它已把 visible 设为 true，不能改回去）
      g.setDrawRange(0, prev);
      this.points.position.y = y;
      if (this.mode === "idle") this.points.visible = wasVisible;
    });
  }

  /** 开始 morph。若未 prepare 会同步计算（有卡顿）。 */
  morph(from: THREE.Object3D, to: THREE.Object3D, space: THREE.Object3D): Promise<void> {
    this.cancelPrepare();
    if (!this.prepared) this.setEndpoints(from, to, space);
    this.prepared = false;
    this.geometry.setDrawRange(0, this.count);
    this.bindForSeek(from, to);
    this.writeProgress(0);
    this.points.visible = true;
    this.mode = "morphing";
    this.startedAt = performance.now();

    return new Promise((resolve) => { this.resolve = resolve; });
  }

  /** 每帧调用。返回 true 表示进行中。 */
  update(paused = false): boolean {
    if (this.mode === "idle") return false;
    if (paused) {
      this.startedAt = performance.now() - this.progress * this.duration;
      return true;
    }
    const t = Math.min(1, (performance.now() - this.startedAt) / this.duration);
    this.writeProgress(t);
    if (t >= 1) {
      this.mode = "idle";
      this.prepared = false;
      this.points.visible = false;
      this.geometry.setDrawRange(0, 0);
      this.resolve?.(); this.resolve = null;
      return false;
    }
    return true;
  }

  configure(o: { swirl: number; radius: number; opacity: number; light: boolean; duration: number; size: number; count: number; glow?: number; palette?: string }) {
    const u = this.material.uniforms;
    u.uSwirl.value = o.swirl;
    u.uRadius.value = o.radius;
    u.uOpacity.value = o.opacity;
    if (o.glow !== undefined) u.uGlow.value = o.glow;
    if (o.palette !== undefined) { u.uPaletteColor.value.set(o.palette); u.uPaletteMix.value = o.palette === "#ffffff" ? 0 : 0.82; }
    u.uLightBg.value = o.light ? 1 : 0;
    if (o.size !== undefined) u.uSize.value = o.size;
    if (o.duration !== undefined) this.duration = o.duration;
    if (o.count !== undefined) {
      this.count = Math.max(0, Math.min(this.maxCount, Math.floor(o.count)));
      if (this.mode !== "idle") this.geometry.setDrawRange(0, this.count);
    }
  }

  private writeProgress(t: number) {
    this.material.uniforms.uProgress.value = t;
    if (this.endpoints) {
      this.endpoints.from.visible = t < 0.445;
      this.endpoints.to.visible = t >= 0.57;
    }
  }

  // Direct chapter navigation has no source/target pair. Keep the selected mesh whole.
  showIdleModel(root: THREE.Object3D) {
    this.endpoints = null;
    root.visible = true;
    this.setRole(root, 0);
  }

  /** 手动设置进度并冻结（工作台拖时间轴）。需要先 prepare 过。 */
  setProgress(p: number) {
    const t = Math.max(0, Math.min(1, p));
    this.cancelPrepare();
    this.writeProgress(t);
    if (this.count > 0) {
      this.points.visible = true;
      this.geometry.setDrawRange(0, this.count);
    }
    this.mode = "idle";
  }

  /** 从当前进度继续播放（时间轴松手后）。 */
  resume() {
    if (this.count === 0) return;
    const t = this.material.uniforms.uProgress.value;
    if (t >= 1) return;
    this.points.visible = true;
    this.mode = "morphing";
    this.startedAt = performance.now() - t * this.duration;

    return new Promise<void>((resolve) => { this.resolve = resolve; });
  }

  /** Stop an in-flight handoff and leave its source model whole. */
  cancelMorph() {
    if (this.mode !== "morphing") return;
    const from = this.endpoints?.from;
    const to = this.endpoints?.to;
    if (from) { from.visible = true; this.setRole(from, 0); }
    if (to) { to.visible = false; this.setRole(to, 0); }
    this.endpoints = null;
    this.mode = "idle";
    this.prepared = false;
    this.points.visible = false;
    this.geometry.setDrawRange(0, 0);
    this.resolve?.();
    this.resolve = null;
  }

  get active() { return this.mode !== "idle"; }
  get progress() { return this.material.uniforms.uProgress.value; }

  dispose() {
    this.cancelPrepare();
    for (const material of this.ownedMaterials) material.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
