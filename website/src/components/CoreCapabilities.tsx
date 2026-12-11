import { LayoutGrid, Lock, Network, Plug } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

const icons = [Network, Plug, LayoutGrid, Lock];

export default function CoreCapabilities() {
  const { t } = useI18n();

  return (
    <section id="capabilities" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <SectionHeading
          label={t.core.label}
          title={t.core.title}
          subtitle={t.core.subtitle}
        />

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {t.core.items.map((item, index) => {
            const Icon = icons[index % icons.length];
            return (
              <Reveal key={item.index} className="h-full" delay={index * 60}>
                <article className="card card-lift flex h-full flex-col p-6">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="font-mono text-xs text-faint">{item.index}</span>
                  </div>
                  <h3 className="mt-6 text-base font-semibold text-ink">{item.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{item.desc}</p>
                </article>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
