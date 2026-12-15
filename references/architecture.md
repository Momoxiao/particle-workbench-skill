# Particle Workbench Architecture

## Runtime graph

```text
chapter adapter
  └─ model URL + label + presentation yaw
       └─ preloadGLB (shared request cache)
            └─ clone + normalizeModel
                 ├─ PBR group (fadeable)
                 ├─ sampleObject3D (deterministic surface buffers)
                 └─ MorphParticles (GPU transition buffers)

React controls ── settingsRef ── scene controller ── uniforms / drawRange / visibility
                    │
                    ├─ URL overrides (mode, count, bg, glow, palette)
                    └─ UI state (status, progress, chapter, panel)
```

## Adapter contract

A host app supplies a readonly chapter list. Each chapter must provide:

```ts
{
  model: { path: string; label: string; yaw: number },
  station: string,
  dateLabel: string,
  view: { yaw: number }
}
```

The current exhibition adapter uses the full `StoryChapter` type, but a portable integration can map a smaller record to the same fields. Keep evidence copy and product routing outside the renderer.

## Scene lifecycle

1. Create one scene, camera, renderer, PMREM environment, holder group, particle geometry, and morph controller.
2. Load the active chapter. Clone the GLTF scene, normalize it to the shared height, patch its materials for fade support, and attach it to the holder.
3. Sample the normalized model once. Convert sampled world positions and normals into holder-local space, then cache the typed arrays by chapter index.
4. Render the PBR model and hide the particle points in PBR mode. In particle/overlay mode, use `setDrawRange(0, count)` instead of reallocating the geometry.
5. Prefetch and prepare the next chapter. `MorphParticles.prepare` builds the source/target correspondence and `warmupUpload` uploads buffers before playback.
6. A scrub binds the pair, sets progress, and pins the timeline. Resume continues from the pinned position; completion hides the source model and promotes the target chapter.
7. Teardown clears asynchronous work and disposes every GPU resource.

## Invariants

- The holder transform is applied exactly once. Sampling must be compared in the same local space as the PBR model.
- `count` is always within the preallocated `[minCount, maxCount]` range.
- `transparent` is set before a fade begins.
- `status` must move to `error` when a GLB request rejects.
- A stale async result must never overwrite the currently selected chapter.
- A debug handle is optional and must be deleted on unmount.
