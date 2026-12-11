import { AtSign, FolderTree, Plug, Terminal } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

export default function Skills() {
  const { t } = useI18n();
  const skills = t.skills;

  return (
    <section id="skills" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <div className="grid items-start gap-12 lg:grid-cols-[1fr_0.9fr]">
          <div>
            <SectionHeading
              align="left"
              label={skills.label}
              title={skills.title}
              subtitle={skills.subtitle}
            />

            <ol className="mt-8 space-y-5">
              {skills.steps.map((step, index) => (
                <li key={step.title} className="flex gap-4">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-accent/25 bg-accent/10 font-mono text-xs font-semibold text-accent">
                    {index + 1}
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{step.title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{step.desc}</p>
                  </div>
                </li>
              ))}
            </ol>

            <Reveal delay={200}>
              <div className="mt-7 inline-flex items-center gap-3 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-3">
                <AtSign className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <p className="text-sm text-muted">{skills.mention}</p>
              </div>
            </Reveal>
          </div>

          <div className="space-y-4">
            <Reveal delay={80}>
              <div className="card p-6">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                    <FolderTree className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="text-base font-semibold text-ink">{skills.paths.title}</h3>
                </div>

                <div className="mt-5 space-y-4">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-faint">
                      {skills.paths.projectLabel}
                    </p>
                    <code className="mt-1.5 block rounded-lg border border-white/8 bg-base/50 px-3 py-2 font-mono text-xs text-accent">
                      {skills.paths.projectPath}
                    </code>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-faint">
                      {skills.paths.userLabel}
                    </p>
                    <div className="mt-1.5 space-y-1.5">
                      {skills.paths.userPaths.map((path) => (
                        <code
                          key={path}
                          className="block rounded-lg border border-white/8 bg-base/50 px-3 py-2 font-mono text-xs text-accent"
                        >
                          {path}
                        </code>
                      ))}
                    </div>
                  </div>
                </div>

                <p className="mt-5 border-t border-white/8 pt-4 text-xs leading-relaxed text-faint">
                  {skills.paths.note}
                </p>
              </div>
            </Reveal>

            <Reveal delay={160}>
              <div className="card p-6">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
                    <Plug className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="text-base font-semibold text-ink">{skills.tools.title}</h3>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-muted">{skills.tools.desc}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <span className="chip font-mono text-accent">{skills.tools.list}</span>
                  <span className="chip font-mono text-accent">{skills.tools.activate}</span>
                </div>
                <div className="mt-4 flex items-center gap-2 border-t border-white/8 pt-4 font-mono text-[11px] text-faint">
                  <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                  npx skills add &lt;owner/repo&gt;
                </div>
              </div>
            </Reveal>
          </div>
        </div>
      </div>
    </section>
  );
}
