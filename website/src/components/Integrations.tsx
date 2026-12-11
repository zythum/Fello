import { Check } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

function IntegrationCard({
  dotClass,
  kind,
  name,
  tagline,
  items,
}: {
  dotClass: string;
  kind: string;
  name: string;
  tagline: string;
  items: readonly string[];
}) {
  return (
    <article className="card card-lift flex h-full flex-col p-6 sm:p-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <span className={`h-2.5 w-2.5 rounded-full ${dotClass}`} aria-hidden="true" />
            <h3 className="text-lg font-semibold text-ink">{name}</h3>
          </div>
          <p className="mt-2 text-sm text-muted">{tagline}</p>
        </div>
        <span className="chip shrink-0 whitespace-nowrap font-mono text-[10px]">{kind}</span>
      </div>

      <ul className="mt-6 space-y-3 border-t border-white/8 pt-5">
        {items.map((item) => (
          <li key={item} className="flex gap-3 text-sm leading-relaxed text-muted">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

export default function Integrations() {
  const { t } = useI18n();

  return (
    <section id="integrations" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <SectionHeading
          label={t.integrations.label}
          title={t.integrations.title}
          subtitle={t.integrations.subtitle}
        />

        <div className="mt-12 grid gap-4 lg:grid-cols-2">
          <Reveal className="h-full">
            <IntegrationCard
              dotClass="bg-sky-400"
              kind={t.integrations.kiro.kind}
              name={t.integrations.kiro.name}
              tagline={t.integrations.kiro.tagline}
              items={t.integrations.kiro.items}
            />
          </Reveal>
          <Reveal className="h-full" delay={80}>
            <IntegrationCard
              dotClass="bg-amber-400"
              kind={t.integrations.codebuddy.kind}
              name={t.integrations.codebuddy.name}
              tagline={t.integrations.codebuddy.tagline}
              items={t.integrations.codebuddy.items}
            />
          </Reveal>
        </div>

        <Reveal delay={120}>
          <div className="card mt-4 p-6 sm:p-8">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
              <h3 className="text-base font-semibold text-ink">{t.integrations.more.title}</h3>
              <p className="text-sm text-faint">{t.integrations.more.desc}</p>
            </div>
            <div className="mt-5 grid gap-x-8 gap-y-4 border-t border-white/8 pt-5 sm:grid-cols-2">
              {t.integrations.more.items.map((item) => (
                <div key={item.name} className="flex flex-col gap-1 sm:flex-row sm:gap-4">
                  <span className="w-52 shrink-0 text-sm font-medium text-ink">{item.name}</span>
                  <span className="text-sm leading-relaxed text-muted">{item.desc}</span>
                </div>
              ))}
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
