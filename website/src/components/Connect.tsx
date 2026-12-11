import { Check, Globe, MessageCircle, QrCode } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

export default function Connect() {
  const { t } = useI18n();
  const { ilink, webui } = t.connect;

  return (
    <section id="connect" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <SectionHeading
          label={t.connect.label}
          title={t.connect.title}
          subtitle={t.connect.subtitle}
        />

        <div className="mt-12 grid gap-4 lg:grid-cols-2">
          <Reveal className="h-full">
            <article className="card card-lift flex h-full flex-col p-6 sm:p-8">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                  <MessageCircle className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="text-lg font-semibold text-ink">{ilink.title}</h3>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-muted">{ilink.desc}</p>

              <ul className="mt-5 space-y-3 border-t border-white/8 pt-5">
                {ilink.points.map((point) => (
                  <li key={point} className="flex gap-3 text-sm leading-relaxed text-muted">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>

              <p className="mt-auto border-t border-white/8 pt-5 text-xs leading-relaxed text-faint">
                {ilink.note}
              </p>
            </article>
          </Reveal>

          <Reveal className="h-full" delay={80}>
            <article className="card card-lift flex h-full flex-col p-6 sm:p-8">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                  <Globe className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="text-lg font-semibold text-ink">{webui.title}</h3>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-muted">{webui.desc}</p>

              <ul className="mt-5 space-y-3 border-t border-white/8 pt-5">
                {webui.points.map((point) => (
                  <li key={point} className="flex gap-3 text-sm leading-relaxed text-muted">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-white/8 bg-base/40 p-4">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-faint">
                    {webui.tunnelsLabel}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {webui.tunnels.map((tunnel) => (
                      <span key={tunnel} className="chip font-mono text-[11px]">
                        {tunnel}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-3 rounded-xl border border-dashed border-accent/25 bg-accent/[0.04] p-4">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                    <QrCode className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="text-xs font-medium text-ink">{webui.qrLabel}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{webui.qrHint}</p>
                  </div>
                </div>
              </div>

              <p className="mt-auto border-t border-white/8 pt-5 text-xs leading-relaxed text-faint">
                {webui.note}
              </p>
            </article>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
