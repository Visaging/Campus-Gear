import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MODULES, findModule } from "@/lib/modules";
import ModuleRunner from "./ModuleRunner";

export function generateStaticParams() {
  return MODULES.map((m) => ({ id: m.id }));
}

export function generateMetadata({ params }: { params: { id: string } }): Metadata {
  const gearModule = findModule(params.id);
  if (!gearModule) return { title: "Module not found — Campus Gear" };
  return {
    title: `${gearModule.title} — Campus Gear`,
    description: gearModule.description,
  };
}

export default function ModulePage({ params }: { params: { id: string } }) {
  const gearModule = findModule(params.id);
  if (!gearModule) notFound();
  return <ModuleRunner id={gearModule.id} />;
}
