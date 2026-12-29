import type { Metadata } from "next";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";
import { SessionProvider } from "@/lib/session";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  MODULES,
  SHAPES,
  type GearModule,
} from "@/lib/modules";
import { ModuleCardCta, ModulesSpotlightCta } from "./ConnectedCta";

export const metadata: Metadata = {
  title: "Modules — Campus Gear",
  description:
    "All 15 Campus Gear modules in one place: PYQ Oracle, VivaBot, Streak, GapMap, FirstResume, CampusMap, StudentPass and more.",
};

function ModuleDetailCard({ module }: { module: GearModule }) {
  return (
    <li className="module-card module-detail-card">
      <div className="module-head">
        <span className="gear-num">GEAR {String(module.n).padStart(2, "0")}</span>
        <span
          className="module-shape"
          role="img"
          aria-label={CATEGORY_LABELS[module.category]}
          title={CATEGORY_LABELS[module.category]}
        >
          {SHAPES[module.category]}
        </span>
      </div>
      <h3 className="module-detail-title">{module.title}</h3>
      <p className="module-sub">{module.subtitle}</p>
      <p className="module-detail-desc">{module.description}</p>
      <ul className="module-points">
        {module.points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <ModuleCardCta module={module} />
    </li>
  );
}

export default function ModulesPage() {
  return (
    <>
      <SiteHeader />
      <main>
        <SessionProvider>
        <section className="container section modules-hero" aria-labelledby="modules-title">
          <div className="section-head">
            <p className="label-caps">GEAR</p>
            <h1 id="modules-title">The full toolkit</h1>
            <p className="hero-sub">
              All 15 modules that live inside Campus Gear. Study picks are marked △, campus life
              picks ○, and deals and opportunities □.
            </p>
          </div>
          <ul className="category-legend" aria-label="Category legend">
            <li>
              <span aria-hidden="true">✦</span> All
            </li>
            <li>
              <span aria-hidden="true">△</span> Study
            </li>
            <li>
              <span aria-hidden="true">○</span> Life
            </li>
            <li>
              <span aria-hidden="true">□</span> Deals
            </li>
          </ul>
        </section>

        {CATEGORIES.map((category) => {
          const modules = MODULES.filter((m) => m.category === category.key);
          return (
            <section
              key={category.key}
              className="container modules-category"
              aria-labelledby={`category-${category.key}`}
            >
              <div className="modules-category-head">
                <h2 id={`category-${category.key}`}>
                  <span className="modules-category-shape" aria-hidden="true">
                    {category.shape}
                  </span>{" "}
                  {category.label}
                </h2>
                <p className="modules-category-blurb">{category.blurb}</p>
              </div>
              <ul className="module-detail-grid">
                {modules.map((module) => (
                  <ModuleDetailCard key={module.n} module={module} />
                ))}
              </ul>
            </section>
          );
        })}

        <hr className="section-rule" />

        <section className="container section" aria-labelledby="modules-cta-title">
          <div className="panel-print spotlight card-enter">
            <ModulesSpotlightCta />
          </div>
        </section>
        </SessionProvider>
      </main>
      <SiteFooter />
    </>
  );
}
