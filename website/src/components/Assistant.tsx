import {
  ArrowRight,
  Brain,
  CalendarDays,
  Check,
  FileText,
  Info,
  Sparkles,
  Users,
} from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

const cardIcons = [Brain, CalendarDays, Users];

function MemoryLoop() {
  const { t } = useI18n();
  const loop = t.assistant.loop;

  return (
    <div className="card relative overflow-hidden">
      <div className="border-b border-white/8 px-6 py-5 sm:px-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow">{loop.label}</p>
            <h3 className="mt-2 text-lg font-semibold text-ink">{loop.title}</h3>
          </div>
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-muted">{loop.caption}</p>
      </div>

      <div className="p-5 sm:p-7">
        <div className="rounded-xl border border-white/10 bg-base/40 p-4">
          <span className="chip">{loop.conversationTag}</span>
          <p className="mt-2 text-sm font-medium text-ink">{loop.conversationTitle}</p>
          <p className="mt-1 text-xs leading-relaxed text-faint">{loop.conversationDesc}</p>
        </div>

        <div aria-hidden="true" className="my-2 flex justify-center">
          <span className="h-4 w-px bg-gradient-to-b from-white/20 to-accent/40" />
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-accent/20 bg-accent/[0.06] px-4 py-3">
          <span className="chip border-accent/30 bg-accent/10 text-accent">{loop.dreamTag}</span>
          <span className="text-xs leading-relaxed text-muted">{loop.dreamDesc}</span>
        </div>

        <div aria-hidden="true" className="my-2 flex justify-center">
          <span className="h-4 w-px bg-gradient-to-b from-accent/40 to-white/15" />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-white/10 bg-base/40 p-4">
            <div className="flex items-center justify-between gap-2">
              <FileText className="h-4 w-4 text-accent" aria-hidden="true" />
              <span className="truncate font-mono text-[10px] text-faint">{loop.diaryPath}</span>
            </div>
            <p className="mt-3 text-sm font-medium text-ink">{loop.diaryTitle}</p>
            <p className="mt-1 text-xs leading-relaxed text-faint">{loop.diaryDesc}</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-base/40 p-4">
            <div className="flex items-center justify-between gap-2">
              <Brain className="h-4 w-4 text-accent" aria-hidden="true" />
              <span className="truncate font-mono text-[10px] text-faint">{loop.memoryPath}</span>
            </div>
            <p className="mt-3 text-sm font-medium text-ink">{loop.memoryTitle}</p>
            <p className="mt-1 text-xs leading-relaxed text-faint">{loop.memoryDesc}</p>
          </div>
        </div>

        <div className="mt-3 flex items-start gap-3 rounded-xl border border-dashed border-white/12 bg-white/[0.02] p-4">
          <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/5 text-accent">
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-medium text-ink">{loop.resumeTitle}</p>
            <p className="mt-1 text-xs leading-relaxed text-faint">{loop.resumeDesc}</p>
          </div>
        </div>
      </div>

      <p className="border-t border-white/8 bg-white/[0.015] px-6 py-4 text-xs leading-relaxed text-faint">
        {loop.note}
      </p>
    </div>
  );
}

export default function Assistant() {
  const { t } = useI18n();

  return (
    <section
      id="assistant"
      className="relative scroll-mt-24 overflow-hidden py-20 sm:py-28"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute left-[-10%] top-0 h-[32rem] w-[32rem] rounded-full bg-accent/8 blur-[140px]" />
        <div className="absolute right-[-8%] top-1/3 h-[28rem] w-[28rem] rounded-full bg-sky-500/8 blur-[140px]" />
      </div>

      <div className="mx-auto max-w-6xl px-6">
        <div className="grid items-start gap-12 lg:grid-cols-[0.92fr_1.08fr]">
          <div>
            <SectionHeading
              align="left"
              label={t.assistant.label}
              title={t.assistant.title}
              subtitle={t.assistant.subtitle}
            />
            <Reveal delay={80}>
              <ul className="mt-6 flex flex-wrap gap-2">
                {t.assistant.chips.map((chip) => (
                  <li key={chip} className="chip">
                    <span
                      aria-hidden="true"
                      className="h-1 w-1 rounded-full bg-accent/80"
                    />
                    {chip}
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>

          <Reveal delay={120}>
            <MemoryLoop />
          </Reveal>
        </div>

        <div className="mt-12 grid gap-4 lg:grid-cols-3">
          {t.assistant.cards.map((card, index) => {
            const Icon = cardIcons[index % cardIcons.length];
            return (
              <Reveal key={card.tag} className="h-full" delay={index * 60}>
                <article className="card card-lift flex h-full flex-col p-6">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-faint">
                      {card.tag}
                    </span>
                  </div>
                  <h3 className="mt-5 text-lg font-semibold leading-snug text-ink">{card.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{card.desc}</p>
                  <ul className="mt-5 space-y-2.5 border-t border-white/8 pt-4">
                    {card.points.map((point) => (
                      <li key={point} className="flex gap-2.5 text-sm leading-relaxed text-muted">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              </Reveal>
            );
          })}
        </div>

        <Reveal delay={80}>
          <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-5 sm:flex-row sm:items-start">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/5 text-accent">
              <Info className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <p className="text-sm font-medium text-ink">{t.assistant.noteTitle}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">{t.assistant.note}</p>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
