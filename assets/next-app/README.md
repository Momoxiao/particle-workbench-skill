# Next.js App Router reference files

This folder contains the reusable workbench UI, a sample route wrapper, a sample chapter adapter, and the Three.js sampler and morph controller. It is reference code to copy into a Next.js app, not an npm package with fixed aliases.

## Host requirements

- Next.js App Router with React and Three.js.
- A GLB loader exposing `preloadGLB(url)` and a normalizer exposing `normalizeModel(root, targetHeight)`.
- A chapter adapter passed to `<ParticleLab chapters={chapters} />`. Each row needs `model.path`, `model.label`, `station`, `dateLabel`, and `view.yaw`.
- `MorphParticles` and `particle-sampler` available under the host project's alias or relative path.

Update the imports in `ParticleLab.tsx` and `lib/three/morph-particles.ts` to the host app's aliases. The sample route uses `particle-lab-data.example.ts`, so it has no dependency on any exhibition or product dataset.

## Copy into a host app

```text
src/components/particle-lab/ParticleLab.tsx
src/components/particle-lab/particle-lab-data.example.ts  # rename and replace with host data
src/components/particle-lab/page.example.tsx               # adapt to the host route
src/lib/three/particle-sampler.ts
src/lib/three/morph-particles.ts
```

Keep the route out of navigation and retain the `noindex, nofollow` metadata.
