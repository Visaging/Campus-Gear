"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CATEGORY_LABELS,
  MODULES,
  SHAPES,
  moduleHref,
  type ModuleCategory,
} from "@/lib/modules";

const FILTERS: { key: ModuleCategory | "all"; label: string; shape: string }[] = [
  { key: "all", label: "All", shape: "✦" },
  { key: "study", label: "Study", shape: "△" },
  { key: "life", label: "Life", shape: "○" },
  { key: "deals", label: "Deals", shape: "□" },
];

export default function ModuleGrid() {
  const [filter, setFilter] = useState<ModuleCategory | "all">("all");
  const visible = filter === "all" ? MODULES : MODULES.filter((m) => m.category === filter);

  return (
    <div>
      <div className="chip-row" role="group" aria-label="Filter modules by category">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className="chip"
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
          >
            <span aria-hidden="true">{f.shape}</span>
            {f.label}
          </button>
        ))}
      </div>
      <p className="sr-only" role="status">
        Showing {visible.length} modules
      </p>
      <ul className="grid-cols-2 module-grid">
        {visible.map((m, index) => (
          <li
            key={m.n}
            className="module-card card-enter"
            data-category={m.category}
            style={{ animationDelay: `${Math.min(index, 11) * 50}ms` }}
          >
            <Link href={moduleHref(m)} className="module-card-link">
              <div className="module-head">
                <span className="gear-num">GEAR {String(m.n).padStart(2, "0")}</span>
                <span
                  className="module-shape"
                  role="img"
                  aria-label={CATEGORY_LABELS[m.category]}
                  title={CATEGORY_LABELS[m.category]}
                >
                  {SHAPES[m.category]}
                </span>
              </div>
              <p className="module-title">{m.title}</p>
              <p className="module-sub">{m.subtitle}</p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
