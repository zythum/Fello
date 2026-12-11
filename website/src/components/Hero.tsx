import { Download } from "lucide-react";
import GitHubIcon from "./GitHubIcon";
import { useI18n } from "../i18n";
import { LINKS } from "../links";
import Gallery from "./Gallery";

export default function Hero() {
  const { t } = useI18n();

  return (
    <section id="top" className="relative overflow-hidden">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="grid-lines absolute inset-0" />
        <div className="absolute left-1/2 top-[-22rem] h-[38rem] w-[56rem] -translate-x-1/2 rounded-full bg-accent/12 blur-[150px]" />
        <div className="absolute left-[-14%] top-[35%] h-[26rem] w-[30rem] rounded-full bg-sky-500/8 blur-[140px]" />
        <div className="absolute right-[-12%] top-[18%] h-[24rem] w-[28rem] rounded-full bg-teal-400/8 blur-[140px]" />
      </div>

      <div className="mx-auto max-w-6xl px-6 pb-20 pt-16 sm:pt-24">
        <div className="mx-auto max-w-4xl text-center">
          <span className="chip border-accent/25 bg-accent/10 text-accent">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_10px_var(--color-accent)]"
            />
            {t.hero.badge}
          </span>

          <h1 className="mt-7 text-balance text-4xl font-semibold leading-[1.06] tracking-tight text-ink sm:text-6xl lg:text-7xl">
            {t.hero.title1}
            <br />
            <span className="bg-linear-to-r from-accent via-teal-200 to-sky-300 bg-clip-text text-transparent">
              {t.hero.title2}
            </span>
          </h1>

          <p className="mx-auto mt-6 max-w-2xl text-pretty text-base leading-relaxed text-muted sm:text-lg">
            {t.hero.subtitle}
          </p>

          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <a href={LINKS.releases} className="btn btn-primary w-full sm:w-auto">
              <Download className="h-4 w-4" />
              {t.hero.ctaDownload}
            </a>
            <a
              href={LINKS.repo}
              target="_blank"
              rel="noreferrer"
              className="btn btn-ghost w-full sm:w-auto"
            >
              <GitHubIcon className="h-4 w-4" />
              {t.hero.ctaGithub}
            </a>
          </div>
        </div>

        <dl className="mx-auto mt-12 grid max-w-3xl grid-cols-1 divide-y divide-white/8 overflow-hidden rounded-2xl border border-white/8 bg-white/[0.02] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {t.hero.stats.map((stat) => (
            <div key={stat.value} className="px-6 py-4 text-center">
              <dt className="text-sm font-semibold text-ink">{stat.value}</dt>
              <dd className="mt-1 text-xs text-faint">{stat.label}</dd>
            </div>
          ))}
        </dl>

        <Gallery />
      </div>
    </section>
  );
}
