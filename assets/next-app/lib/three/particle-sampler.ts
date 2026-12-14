import * as THREE from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";

/**
 * GLB → 粒子缓冲（cinematic-glb2particle-skill 的网格采样法：面积加权三角形采样）。
 *
 * - 遍历所有 mesh，按三角面面积加权分配粒子；
 * - 颜色优先按 UV 读材质贴图像素；无贴图时退回 diffuseFactor / material.color / emissive；
 * - 归一化到目标高度并居中，返回 Float32Array 三元组缓冲。
 */

export type SampledParticles = {
  positions: Float32Array;
  colors: Float32Array;
  normals: Float32Array;
  center: [number, number, number];
  maxDim: number;
};

/** 确定性随机：同一个 (i, seed) 永远得到同一个 0..1 值。 */
export function rnd(i: number, seed = 0) {
  const x = Math.sin((i + 1) * 127.1 + (seed + 1) * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function meshArea(geometry: THREE.BufferGeometry) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = g.attributes.position;
  let area = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  for (let i = 0; i + 2 < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1);
    c.fromBufferAttribute(p, i + 2);
    area += ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() * 0.5;
  }
  if (g !== geometry) g.dispose();
  return Math.max(area, 0.0001);
}

type MeshEntry = {
  area: number;
  color: THREE.Color;
  /** 非索引化后的 UV，与采样三角形索引对齐；无 UV 时为 null。 */
  uv: Float32Array | null;
  /** 非索引化后的法线；无则由几何计算。 */
  normals: Float32Array;
  textureCanvas: HTMLCanvasElement | null;
  flat: THREE.BufferGeometry;
};

/** 把材质贴图画到离屏 canvas，便于按 UV 读取像素。 */
function textureToCanvas(texture: THREE.Texture | null | undefined): HTMLCanvasElement | null {
  if (!texture) return null;
  const image = texture.image as
    | HTMLImageElement
    | HTMLCanvasElement
    | ImageBitmap
    | undefined;
  if (!image) return null;
  try {
    const width = (image as HTMLImageElement).naturalWidth || (image as HTMLCanvasElement).width || 0;
    const height = (image as HTMLImageElement).naturalHeight || (image as HTMLCanvasElement).height || 0;
    if (!width || !height) return null;
    // 衣物贴图 256px 已足够分辨颜色，同时控制显存与采样开销。
    const cap = 256;
    const ratio = Math.min(1, cap / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(image as CanvasImageSource, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch {
    return null;
  }
}

function materialColor(material: THREE.Material) {
  const m = material as THREE.MeshStandardMaterial & {
    userData?: { gltfExtensions?: Record<string, { diffuseFactor?: number[] }> };
  };
  const factor = m.userData?.gltfExtensions?.KHR_materials_pbrSpecularGlossiness?.diffuseFactor;
  if (factor && factor.length >= 3 && factor.slice(0, 3).some((v) => v > 0.01)) {
    return new THREE.Color(factor[0], factor[1], factor[2]);
  }
  if (m.color && m.color.r + m.color.g + m.color.b > 0.01) {
    return m.color.clone();
  }
  if (m.emissive && m.emissive.r + m.emissive.g + m.emissive.b > 0.01) {
    return m.emissive.clone();
  }
  return new THREE.Color(0.72, 0.62, 0.5);
}

/**
 * 从已加载的 GLTF 采样 count 个表面点。
 * 位置按面积加权；颜色按 UV 取贴图像素，无贴图时退回材质色。
 * 结果已按 height 归一化并居中（与 normalizeModel 的 targetHeight 语义一致）。
 */
export function sampleGLTF(
  gltf: GLTF,
  count: number,
  options: { height?: number; seed?: number } = {},
): SampledParticles {
  return sampleObject3D(gltf.scene, count, options);
}

/**
 * 对任意已归一化（已在场景坐标系中）的 Object3D 采样。
 * 不再二次归一化：位置按对象世界矩阵变换后直接使用，供溶解粒子与 PBR 模型对齐。
 */
export function sampleObject3D(
  root: THREE.Object3D,
  count: number,
  options: { height?: number; seed?: number; normalize?: boolean } = {},
): SampledParticles {
  const { height = 2.3, seed = 0, normalize = true } = options;
  root.updateWorldMatrix(true, true);

  const entries: MeshEntry[] = [];
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.geometry?.attributes?.position) return;
    const world = child.geometry.clone();
    // 量化网格（KHR_mesh_quantization）的 POSITION/NORMAL 是 normalized 整数属性；
    // applyMatrix4 会把浮点结果截断写回 Int16Array，导致位置错乱。先转成 Float32。
    // 量化网格（KHR_mesh_quantization）的 POSITION/NORMAL 是 normalized 整数属性；
    // applyMatrix4 会把浮点结果截断写回 Int16Array。用 three 自己的 getX/getY/getZ 解码到 Float32，
    // 不能手动除 32767——three 对量化网格有节点级补偿，手动除会重复解码导致放大 2 倍。
    for (const name of ["position", "normal", "TEXCOORD_0", "uv"]) {
      const attr = world.getAttribute(name);
      if (attr && !(attr.array instanceof Float32Array)) {
        const n = attr.count;
        const itemSize = attr.itemSize;
        const dst = new Float32Array(n * itemSize);
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < itemSize; k++) dst[i * itemSize + k] = attr.getComponent ? attr.getComponent(i, k) : (attr as unknown as { getComponent: (i: number, k: number) => number }).getComponent(i, k);
        }
        world.setAttribute(name, new THREE.BufferAttribute(dst, itemSize, false));
      }
    }
    world.applyMatrix4(child.matrixWorld);
    const flat = world.index ? world.toNonIndexed() : world;
    if (!flat.getAttribute("normal")) flat.computeVertexNormals();
    const area = meshArea(flat);
    if (!Number.isFinite(area)) return;
    const material = Array.isArray(child.material) ? child.material[0] : child.material;
    const uvAttr = flat.getAttribute("uv");
    entries.push({
      area,
      color: materialColor(material),
      uv: uvAttr ? new Float32Array(uvAttr.array as ArrayLike<number>) : null,
      normals: new Float32Array(flat.getAttribute("normal")!.array as ArrayLike<number>),
      textureCanvas: textureToCanvas((material as THREE.MeshStandardMaterial).map),
      flat,
    });
  });

  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  if (entries.length === 0) {
    return { positions, colors, normals, center: [0, 0, 0], maxDim: 1 };
  }

  const box = new THREE.Box3();
  for (const entry of entries) {
    entry.flat.computeBoundingBox();
    box.union(entry.flat.boundingBox!);
  }
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const scale = normalize ? height / maxDim : 1;
  const pos = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const rgb = new THREE.Color();
  const nrm = new THREE.Vector3();

  // 自实现面积加权三角形采样：直接得到三角形索引与重心，便于 UV 取色与法线插值。
  type Tri = { entry: MeshEntry; i: number; area: number; cum: number };
  const tris: Tri[] = [];
  let cumArea = 0;
  for (const entry of entries) {
    const p = entry.flat.getAttribute("position");
    const triCount = Math.floor(p.count / 3);
    for (let i = 0; i < triCount; i += 1) {
      a.fromBufferAttribute(p, i * 3);
      b.fromBufferAttribute(p, i * 3 + 1);
      c.fromBufferAttribute(p, i * 3 + 2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      const area = ab.cross(ac).length() * 0.5;
      if (!Number.isFinite(area) || area <= 1e-12) continue;
      cumArea += area;
      tris.push({ entry, i, area, cum: cumArea });
    }
  }

  if (tris.length === 0) {
    for (const entry of entries) entry.flat.dispose();
    return { positions, colors, normals, center: [0, 0, 0], maxDim: 1 };
  }


  for (let i = 0; i < count; i += 1) {
    // 面积加权选三角形（前缀和 + 二分）
    const r = rnd(i, seed) * cumArea;
    let lo = 0;
    let hi = tris.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tris[mid].cum < r) lo = mid + 1; else hi = mid;
    }
    const tri = tris[lo];
    const entry = tri.entry;
    const vi = tri.i * 3;
    const pAttr = entry.flat.getAttribute("position");
    a.fromBufferAttribute(pAttr, vi);
    b.fromBufferAttribute(pAttr, vi + 1);
    c.fromBufferAttribute(pAttr, vi + 2);

    // 均匀三角形采样：sqrt 抖动，r1/r2 用确定性随机
    const r1 = rnd(i, seed + 101);
    const r2 = rnd(i, seed + 202);
    const sq = Math.sqrt(r1);
    const bw = 1 - sq;
    const bv = sq * (1 - r2);
    const bu = sq * r2;
    pos.set(
      a.x * bw + b.x * bv + c.x * bu,
      a.y * bw + b.y * bv + c.y * bu,
      a.z * bw + b.z * bv + c.z * bu,
    );

    if (entry.uv && entry.textureCanvas) {
      const uv = entry.uv;
      const u = uv[vi * 2] * bw + uv[(vi + 1) * 2] * bv + uv[(vi + 2) * 2] * bu;
      const v = uv[vi * 2 + 1] * bw + uv[(vi + 1) * 2 + 1] * bv + uv[(vi + 2) * 2 + 1] * bu;
      const px = Math.min(entry.textureCanvas.width - 1, Math.max(0, Math.floor(u * entry.textureCanvas.width)));
      const py = Math.min(entry.textureCanvas.height - 1, Math.max(0, Math.floor((1 - v) * entry.textureCanvas.height)));
      if (Number.isFinite(px) && Number.isFinite(py)) {
        const data = entry.textureCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(px, py, 1, 1).data;
        rgb.setRGB(data[0] / 255, data[1] / 255, data[2] / 255, THREE.SRGBColorSpace);
      } else {
        rgb.copy(entry.color);
      }
    } else {
      rgb.copy(entry.color);
    }

    if (entry.normals.length >= (vi + 3) * 3) {
      const n = entry.normals;
      nrm.set(
        n[vi * 3] * bw + n[(vi + 1) * 3] * bv + n[(vi + 2) * 3] * bu,
        n[vi * 3 + 1] * bw + n[(vi + 1) * 3 + 1] * bv + n[(vi + 2) * 3 + 1] * bu,
        n[vi * 3 + 2] * bw + n[(vi + 1) * 3 + 2] * bv + n[(vi + 2) * 3 + 2] * bu,
      );
      if (nrm.lengthSq() > 1e-12) nrm.normalize(); else nrm.set(0, 1, 0);
    } else {
      nrm.set(0, 1, 0);
    }

    positions[i * 3] = (pos.x - (normalize ? center.x : 0)) * scale;
    positions[i * 3 + 1] = (pos.y - (normalize ? center.y : 0)) * scale;
    positions[i * 3 + 2] = (pos.z - (normalize ? center.z : 0)) * scale;
    colors[i * 3] = rgb.r;
    colors[i * 3 + 1] = rgb.g;
    colors[i * 3 + 2] = rgb.b;
    normals[i * 3] = nrm.x;
    normals[i * 3 + 1] = nrm.y;
    normals[i * 3 + 2] = nrm.z;
  }

  for (const entry of entries) {
    entry.flat.dispose();
  }

  return {
    positions,
    colors,
    normals,
    center: [center.x, center.y, center.z],
    maxDim,
  };
}
