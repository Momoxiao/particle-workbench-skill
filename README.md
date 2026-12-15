# Particle Workbench Skill

A reusable Codex skill and reference implementation for building interactive Three.js particle workbenches from GLB assets.

It covers deterministic surface sampling, PBR/particle/overlay modes, GPU dissolve transitions, timeline scrubbing, one-click visual demos, URL presets, responsive controls, and lifecycle-safe cleanup.

## Install as a Codex skill

Clone the repository into the skills directory used by the model harness:

```bash
git clone https://github.com/Momoxiao/particle-workbench-skill.git "$HOME/.codex/skills/particle-workbench"
```

Then invoke it explicitly with `$particle-workbench`, or let the harness discover it when a request clearly concerns a GLB particle calibration workbench.

## Repository layout

- `SKILL.md` — model-facing workflow and quality rules.
- `agents/openai.yaml` — display metadata and invocation policy.
- `references/` — architecture and integration contracts.
- `assets/next-app/` — copyable Next.js / Three.js reference files.

## Quick reuse

1. Copy `assets/next-app/ParticleLab.tsx` into a Next.js App Router project.
2. Copy the sampler and morph controller if the project has no equivalent modules.
3. Replace `particle-lab-data.example.ts` with the host app's chapter adapter.
4. Update the `@/lib/3d` and `@/lib/three/particle-sampler` imports to the host's paths.
5. Use `page.example.tsx` as a noindex internal route and keep it out of public navigation.
6. Run the host project's typecheck, lint, build, and browser checks.

## Current release

`v0.2.0` adds four one-click demos: particle specimen, vortex handoff, ghost overlay, and slow dissolve on a light background. The reference keeps product data outside the renderer.

## License

MIT. See [LICENSE](LICENSE).
