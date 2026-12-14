import type { ParticleLabChapter } from "./ParticleLab";

export const chapters: readonly ParticleLabChapter[] = [
  {
    model: { path: "/models/example-a.glb", label: "Example model A" },
    station: "Adapter example",
    dateLabel: "2026",
    view: { yaw: 0 },
  },
  {
    model: { path: "/models/example-b.glb", label: "Example model B" },
    station: "Adapter example",
    dateLabel: "2026",
    view: { yaw: Math.PI * 0.08 },
  },
];
