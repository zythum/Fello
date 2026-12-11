import { Terminal } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

function CodeBlock({ commands }: { commands: readonly string[] }) {
  return (
    <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-white/8 bg-black/40 p-4 font-mono text-xs leading-relaxed text-slate-200 sm:whitespace-pre">
      {commands.map((command) => (
        <div key={command}>
          <span className="select-none text-accent/60">$ </span>
          {command}
        </div>
      ))}
    </pre>
  );
}

function CommandCard({
  title,
  desc,
  commands,
}: {
  title: string;
  desc: string;
  commands: readonly string[];
}) {
  return (
    <div className="card min-w-0 p-6">
      <div className="mb-3 flex items-center gap-3">
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/20">
          <Terminal className="h-4 w-4" aria-hidden="true" />
        </span>
        <div>
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          <p className="text-xs text-faint">{desc}</p>
        </div>
      </div>
      <CodeBlock commands={commands} />
    </div>
  );
}

export default function Server() {
  const { t } = useI18n();
  const s = t.server;

  return (
    <section id="server" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-6">
        <SectionHeading label={s.label} title={s.title} subtitle={s.subtitle} />

        <div className="mt-12 grid gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <Reveal>
              <CommandCard
                title={s.runNpx.title}
                desc={s.runNpx.desc}
                commands={s.runNpx.commands}
              />
            </Reveal>
            <Reveal delay={60}>
              <CommandCard
                title={s.runGlobal.title}
                desc={s.runGlobal.desc}
                commands={s.runGlobal.commands}
              />
            </Reveal>
          </div>

          <Reveal className="min-w-0" delay={80}>
            <div className="card flex h-full flex-col overflow-hidden">
              <div className="border-b border-white/8 px-6 py-4 text-xs font-semibold uppercase tracking-[0.16em] text-faint">
                {s.paramsTitle}
              </div>
              <dl>
                {s.params.map((param) => (
                  <div
                    key={param.flag}
                    className="flex flex-col gap-1 border-b border-white/8 px-6 py-4 last:border-0 sm:flex-row sm:items-center sm:gap-6"
                  >
                    <dt className="w-40 shrink-0 font-mono text-xs text-accent">{param.flag}</dt>
                    <dd className="text-sm text-muted">{param.desc}</dd>
                  </div>
                ))}
              </dl>

              <div className="mt-auto border-t border-white/8 bg-white/[0.015] px-6 py-5">
                <h3 className="text-sm font-semibold text-ink">{s.accessTitle}</h3>
                <p className="mt-1 text-xs text-faint">{s.accessDesc}</p>
                <code className="mt-3 block overflow-x-auto rounded-lg border border-white/8 bg-black/40 px-3 py-2 font-mono text-[11px] text-slate-200">
                  {s.accessUrl}
                </code>
                <p className="mt-3 text-[11px] text-faint">{s.requirement}</p>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
