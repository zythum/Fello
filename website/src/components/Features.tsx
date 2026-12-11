import {
  Brain,
  Clock,
  HardDrive,
  LayoutGrid,
  Mic,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

const icons = [
  Brain,
  ShieldCheck,
  Plug,
  Clock,
  Mic,
  SlidersHorizontal,
  HardDrive,
  LayoutGrid,
];

export default function Features() {
  const { t } = useI18n();

  return (
    <section id="features" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <SectionHeading
          label={t.features.label}
          title={t.features.title}
          subtitle={t.features.subtitle}
        />

        <div className="mt-12 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {t.features.items.map((feature, index) => {
            const Icon = icons[index % icons.length];
            return (
              <Reveal key={feature.title} className="h-full" delay={(index % 3) * 60}>
                <article className="card card-lift flex h-full flex-col p-6">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <h3 className="text-base font-semibold leading-snug text-ink">{feature.title}</h3>
                  </div>
                  <p className="mt-4 text-sm leading-relaxed text-muted">{feature.desc}</p>
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
