import { BookOpen, Download as DownloadIcon } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";
import { LINKS } from "../links";

export default function Download() {
  const { t, lang } = useI18n();
  const manualLink = lang === "zh" ? LINKS.manualZh : LINKS.manualEn;

  return (
    <section id="download" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <div className="relative overflow-hidden rounded-3xl border border-accent/15 bg-linear-to-br from-accent/[0.12] via-surface/60 to-sky-500/[0.1] px-6 py-12 sm:px-12 sm:py-16">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-[-40%] h-[320px] w-[640px] -translate-x-1/2 rounded-full bg-accent/15 blur-[100px]"
          />

          <SectionHeading
            label={t.download.label}
            title={t.download.title}
            subtitle={t.download.subtitle}
          />

          <div className="mx-auto mb-10 mt-10 grid max-w-3xl gap-4 sm:grid-cols-3">
            {t.download.steps.map((step, index) => (
              <Reveal key={step.title} delay={index * 60}>
                <div className="card h-full bg-base/50 p-5 text-left">
                  <span className="mb-3 inline-flex h-7 w-7 items-center justify-center rounded-full bg-accent/15 font-mono text-xs font-semibold text-accent ring-1 ring-accent/30">
                    {index + 1}
                  </span>
                  <h3 className="mb-1.5 text-sm font-semibold text-ink">{step.title}</h3>
                  <p className="text-xs leading-relaxed text-muted">{step.desc}</p>
                </div>
              </Reveal>
            ))}
          </div>

          <div className="flex flex-col items-center justify-center gap-3 sm:flex-row">
            <a href={LINKS.releases} className="btn btn-primary w-full sm:w-auto">
              <DownloadIcon className="h-4 w-4" />
              {t.download.cta}
            </a>
            <a
              href={manualLink}
              target="_blank"
              rel="noreferrer"
              className="btn btn-ghost w-full sm:w-auto"
            >
              <BookOpen className="h-4 w-4" />
              {t.download.manual}
            </a>
          </div>

          <a
            href={LINKS.releases}
            target="_blank"
            rel="noreferrer"
            className="mx-auto mt-4 block w-fit text-xs text-faint transition-colors hover:text-accent"
          >
            {t.download.ctaHint}
          </a>
        </div>
      </div>
    </section>
  );
}
