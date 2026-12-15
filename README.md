# Particle Workbench Skill

A reusable **Codex skill for AI coding agents** and reference implementation for interactive **Three.js / WebGL particle workbenches** built from **GLB / glTF 3D models**.

It covers deterministic 3D surface sampling, PBR/particle/overlay rendering, GPU model-to-particle dissolve transitions, timeline scrubbing, one-click demos, adjustable glow and color palettes, URL presets, responsive Next.js controls, and lifecycle-safe Three.js cleanup.

Use it to build or reuse an interactive GLB particle system, 3D model transition, or particle visualization tool in a Next.js and TypeScript project.

## 演示预览

下面的循环动图展示了粒子标本、旋涡交接、重影叠层和浅底慢溶四种预设：

![粒子工作台四种演示效果](assets/demo.gif)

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

`v0.3.0` adds adjustable glow, four color palettes, shareable glow/color presets, and a README demo GIF. Earlier releases added four one-click visual demos. Product data stays outside the renderer.

## License

MIT. See [LICENSE](LICENSE).
