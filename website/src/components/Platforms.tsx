import { Check, Minus } from "lucide-react";
import SectionHeading from "./SectionHeading";
import Reveal from "./Reveal";
import { useI18n } from "../i18n";

export default function Platforms() {
  const { t } = useI18n();

  return (
    <section id="platforms" className="scroll-mt-24 py-20 sm:py-24">
      <div className="mx-auto max-w-4xl px-6">
        <SectionHeading
          label={t.platforms.label}
          title={t.platforms.title}
          subtitle={t.platforms.subtitle}
        />

        <Reveal delay={60}>
          <div className="card mt-10 overflow-hidden">
            <table className="w-full text-sm">
              <caption className="sr-only">{t.platforms.title}</caption>
              <thead>
                <tr className="border-b border-white/8 bg-white/[0.02] text-left">
                  <th scope="col" className="px-3 py-3 sm:px-6 sm:py-4 font-medium text-muted">
                    {t.platforms.headers.platform}
                  </th>
                  <th scope="col" className="px-3 py-3 sm:px-6 sm:py-4 font-medium text-muted">
                    {t.platforms.headers.desktop}
                  </th>
                  <th scope="col" className="px-3 py-3 sm:px-6 sm:py-4 font-medium text-muted">
                    {t.platforms.headers.webui}
                  </th>
                </tr>
              </thead>
              <tbody>
                {t.platforms.rows.map((row) => (
                  <tr
                    key={row.name}
                    className="border-b border-white/8 transition-colors last:border-0 hover:bg-white/[0.02]"
                  >
                    <th scope="row" className="px-3 py-3 sm:px-6 sm:py-4 text-left font-normal text-ink">
                      {row.name}
                    </th>
                    <td className="px-3 py-3 sm:px-6 sm:py-4">
                      {row.desktop ? (
                        <>
                          <Check className="h-4 w-4 text-accent" aria-hidden="true" />
                          <span className="sr-only">{t.platforms.available}</span>
                        </>
                      ) : (
                        <>
                          <Minus className="h-4 w-4 text-faint" aria-hidden="true" />
                          <span className="sr-only">{t.platforms.unavailable}</span>
                        </>
                      )}
                    </td>
                    <td className="px-3 py-3 sm:px-6 sm:py-4">
                      {row.webui ? (
                        <>
                          <Check className="h-4 w-4 text-accent" aria-hidden="true" />
                          <span className="sr-only">{t.platforms.available}</span>
                        </>
                      ) : (
                        <>
                          <Minus className="h-4 w-4 text-faint" aria-hidden="true" />
                          <span className="sr-only">{t.platforms.unavailable}</span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Reveal>

        <p className="mt-4 text-center text-xs text-faint">{t.platforms.note}</p>
      </div>
    </section>
  );
}
