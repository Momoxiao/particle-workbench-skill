import type { Metadata } from "next";

import { ParticleLab } from "./ParticleLab";
import { chapters } from "./particle-lab-data.example";

export const metadata: Metadata = {
  title: "Particle Workbench",
  description: "Internal GLB particle calibration workbench.",
  robots: { index: false, follow: false },
};

export default function ParticleWorkbenchPage() {
  return <ParticleLab chapters={chapters} />;
}
