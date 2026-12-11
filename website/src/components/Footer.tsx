import GitHubIcon from "./GitHubIcon";
import { useI18n } from "../i18n";
import { LINKS } from "../links";

const logoUrl = `${import.meta.env.BASE_URL}fello.svg`;

export default function Footer() {
  const { t, lang } = useI18n();
  const manualLink = lang === "zh" ? LINKS.manualZh : LINKS.manualEn;

  return (
    <footer className="border-t border-white/8 py-14">
      <div className="mx-auto max-w-6xl px-6">
        <div className="grid gap-10 md:grid-cols-[1.6fr_1fr_1fr_1fr]">
          <div>
            <a href="#top" className="inline-flex items-center gap-2.5 rounded-md">
              <img src={logoUrl} alt="" className="h-7 w-7" />
              <span className="text-lg font-semibold text-ink">Fello</span>
            </a>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted">
              {t.footer.tagline}
            </p>
            <p className="mt-4 font-mono text-xs text-faint">{t.footer.version}</p>
          </div>

          <div>
            <h4 className="mb-4 text-sm font-semibold text-ink">{t.footer.product}</h4>
            <ul className="space-y-2.5 text-sm text-muted">
              <li>
                <a href="#assistant" className="transition-colors hover:text-ink">
                  {t.footer.assistant}
                </a>
              </li>
              <li>
                <a href="#features" className="transition-colors hover:text-ink">
                  {t.footer.features}
                </a>
              </li>
              <li>
                <a href="#skills" className="transition-colors hover:text-ink">
                  {t.footer.skills}
                </a>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="mb-4 text-sm font-semibold text-ink">{t.footer.resources}</h4>
            <ul className="space-y-2.5 text-sm text-muted">
              <li>
                <a
                  href={manualLink}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  {t.footer.manual}
                </a>
              </li>
              <li>
                <a
                  href={LINKS.developer}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  {t.footer.developer}
                </a>
              </li>
              <li>
                <a
                  href={LINKS.license}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  {t.footer.license}
                </a>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="mb-4 text-sm font-semibold text-ink">{t.footer.community}</h4>
            <ul className="space-y-2.5 text-sm text-muted">
              <li>
                <a
                  href={LINKS.repo}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 transition-colors hover:text-ink"
                >
                  <GitHubIcon className="h-4 w-4" />
                  GitHub
                </a>
              </li>
              <li>
                <a
                  href={LINKS.issues}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  {t.footer.issues}
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-white/8 pt-6 text-xs text-faint sm:flex-row">
          <span>
            © {new Date().getFullYear()} Zythum · {t.footer.license} · {t.footer.version}
          </span>
          <span>{t.footer.built}</span>
        </div>
      </div>
    </footer>
  );
}
