---
name: particle-workbench
description: Build, restore, or reuse an interactive Three.js particle workbench for GLB assets, including deterministic surface sampling, PBR/particle/overlay modes, dissolve morph transitions, timeline scrubbing, URL presets, and mobile-safe controls. Use for particle calibration tools and model-to-particle transitions; do not use for decorative background particle effects or one-off shader demos.
metadata:
  short-description: Reuse and optimize a GLB particle workbench
---

# Particle Workbench

Use this skill when a project needs a real calibration surface for 3D garments or other GLB assets. The intended result is an inspectable workbench that can switch between the original PBR model and its particle representation, scrub or play a dissolve transition, and be reused by another model without rebuilding the rendering architecture from scratch.

## Start with the existing project

1. Inspect the current Three.js renderer, GLB loader, model normalizer, and asset manifest before adding parallel infrastructure.
2. Reuse the project's model and chapter data through an adapter. The reference implementation accepts `chapters`, `initialIndex`, and `initialSettings`; keep product-specific data outside the renderer.
3. Copy only the assets needed from `assets/next-app/` when the project does not already have equivalent modules:
   - `ParticleLab.tsx`: responsive workbench UI and scene lifecycle.
   - `page.tsx`: noindex route wrapper.
   - `lib/three/particle-sampler.ts`: deterministic area-weighted surface sampling.
   - `lib/three/morph-particles.ts`: GPU dissolve and seek controller.
4. Preserve the project's import alias and adapt these boundaries rather than hard-coding a new data source:
   - `preloadGLB(url)` returns a parsed GLTF and deduplicates requests.
   - `normalizeModel(root, height)` puts assets in a shared presentation space.
   - `sampleObject3D(root, count, { seed, normalize: false })` returns positions, normals, and colors.
   - `MorphParticles` owns transition buffers, shader uniforms, progress, and disposal.

## Required behavior

- Modes: PBR, particles, dissolve, and overlay.
- Add a small set of one-click demo presets that change the relevant controls together (for example particle specimen, vortex handoff, ghost overlay, and slow light-background dissolve). Each preset should explain its visual intent and remain usable on mobile.
- User control changes must take precedence over matching URL presets; clear the specific URL override when the user edits that setting so controls never appear locked.
- Deterministic sampling: keep a fixed seed so a model does not reshuffle between renders.
- Transition controls: particle count, point size, opacity, glow strength, fabric/amber/ice/rose palettes, swirl, radius, duration, auto-rotation, auto-loop, and dark/light background. Apply palette and glow uniforms to both idle particles and morph particles.
- Timeline scrubbing must bind the transition without starting an animation loop and must support resume.
- Preload and prepare the next model after the current one is ready. Warm the morph shader and particle buffers before the first visible transition.
- Shareable URL presets should support `mode`, `count`, `bg`, `glow`, and `palette`; invalid values must be ignored.
- The route is an internal calibration tool: set `robots` to `noindex, nofollow` and keep it out of public navigation.
- On mobile, use a bottom-sheet parameter panel that does not permanently reduce the 3D viewport.
- Expose a small debug snapshot only in development or test builds; remove it during teardown.

## Performance and lifecycle rules

- Allocate particle attributes once at the configured maximum and use `BufferGeometry.setDrawRange` for lower counts.
- Cap renderer pixel ratio at about `1.75` (or lower on constrained devices); do not render a 30k particle buffer at uncapped device resolution.
- Do not allocate vectors, arrays, or cloned materials inside the frame loop. Reuse scratch objects and update uniforms in place.
- Cache sampled buffers by model index when the same normalized geometry is revisited. Pass the model index explicitly when filling a cache so asynchronous transitions cannot associate samples with the wrong chapter.
- Keep all async loads guarded by a disposed flag. Clear prefetch timers, cancel animation frames, disconnect observers and timers, dispose morph geometry/materials, dispose the PMREM target, dispose the renderer, and remove debug globals on unmount.
- Keep the model materials transparent from first creation if fades are used; changing `transparent` during a transition can trigger shader recompilation.
- Never hide a loading failure behind a blank canvas. Keep the error state visible and make retry or navigation possible.

## Visual correctness

The particle shader must use the same tone mapping and color space as the PBR renderer. Match the key/fill/rim light directions and the hemisphere colors, and apply a restrained tint on light backgrounds so the particle silhouette remains legible. Particle and PBR geometry must share the same holder space; do not apply the holder transform twice when converting sampled world coordinates back to local coordinates.

## Validation

Run the host project's checks after integration:

```bash
pnpm typecheck
pnpm lint
pnpm build
```

For a browser check, verify the route at desktop and narrow mobile widths, exercise all four modes, scrub to roughly 25%, 50%, and 75%, switch chapters during loading, revisit a cached chapter, and unmount/remount the route. If the repository has an e2e harness, assert that the canvas reports the current mode/progress and that a failed GLB load produces an actionable error state.

Read [references/architecture.md](references/architecture.md) for the data flow and adapter contract. Read [references/integration-checklist.md](references/integration-checklist.md) when installing the workbench into another Next.js/Three.js app.
