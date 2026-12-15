# Integration Checklist

## Install

1. Copy `assets/next-app/ParticleLab.tsx` and `assets/next-app/page.tsx` into the host app, or reuse the existing files if the route already exists.
2. Copy the two Three.js helpers only when the host app has no equivalent sampler or morph controller.
3. Map the imports to the host app's aliases and loader utilities.
4. Pass the host chapter adapter through `chapters`; avoid importing product-specific data from inside a shared component.
5. Keep the route out of navigation and set `noindex, nofollow` metadata.

## Verify

- `pnpm typecheck` passes without suppressions.
- `pnpm lint` passes.
- `pnpm build` passes.
- Desktop: the PBR model fits in frame, the particle silhouette aligns with it, and the next chapter is ready before playback.
- Mobile: the bottom panel opens without covering the timeline permanently; the canvas remains usable at narrow widths.
- Demo presets: particle specimen, vortex handoff, ghost overlay, and slow light-background dissolve apply their settings and show the intended mode.
- Scrub: 0%, 25%, 50%, 75%, and 100% produce stable poses; resume completes the handoff.
- Reload: URL presets apply after hydration without a server/client mismatch.
- Failure: a missing GLB reports an error instead of leaving a silent black canvas.
- Teardown: navigating away and back does not add duplicate canvases, timers, or debug handles.

## Host-specific decisions

- Keep `MAX_COUNT` near 30,000 for garment silhouettes; reduce it for low-end devices.
- Keep the renderer DPR cap at `1.75` or lower when the workbench shares a page with other WebGL scenes.
- Use the host's existing `preloadGLB` cache so repeated chapter switches do not duplicate network and parse work.
- Preserve the host's tone mapping, color space, and light rig when matching PBR and particles.
