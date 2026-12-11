import { useEffect, useState } from "react";
import { Download, Menu, X } from "lucide-react";
import GitHubIcon from "./GitHubIcon";
import { useI18n } from "../i18n";
import { LINKS } from "../links";

const logoUrl = `${import.meta.env.BASE_URL}fello.svg`;

export default function Navbar() {
  const { t, lang, setLang } = useI18n();
  const [open, setOpen] = useState(false);

  const navLinks = [
    { href: "#assistant", label: t.nav.assistant },
    { href: "#features", label: t.nav.features },
    { href: "#integrations", label: t.nav.integrations },
    { href: "#skills", label: t.nav.skills },
    { href: "#connect", label: t.nav.connect },
    { href: "#download", label: t.nav.download },
  ];

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <header className="sticky top-0 z-50 border-b border-white/8 bg-base/75 backdrop-blur-xl">
      <nav
        aria-label={t.nav.primary}
        className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-6"
      >
        <a
          href="#top"
          aria-label={t.nav.home}
          className="flex shrink-0 items-center gap-2.5 rounded-full"
        >
          <img src={logoUrl} alt="" className="h-7 w-7" />
          <span className="text-lg font-semibold tracking-tight text-ink">Fello</span>
        </a>

        <div className="hidden items-center gap-6 md:flex">
          {navLinks.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className="rounded-md text-[13px] font-medium text-muted transition-colors hover:text-ink"
            >
              {l.label}
            </a>
          ))}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setLang(lang === "zh" ? "en" : "zh")}
            aria-label={t.nav.language}
            className="hidden rounded-full border border-white/10 px-3 py-1.5 text-xs font-medium text-muted transition hover:border-accent/40 hover:text-ink sm:block"
          >
            {t.langSwitch}
          </button>
          <a
            href={LINKS.repo}
            target="_blank"
            rel="noreferrer"
            aria-label={t.nav.github}
            className="hidden rounded-md text-muted transition-colors hover:text-ink sm:block"
          >
            <GitHubIcon className="h-5 w-5" />
          </a>
          <a href={LINKS.releases} className="btn btn-primary btn-sm">
            <Download className="h-4 w-4" />
            {t.nav.download}
          </a>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-label={open ? t.nav.closeMenu : t.nav.menu}
            aria-expanded={open}
            aria-controls="mobile-nav"
            className="rounded-md p-1 text-muted transition-colors hover:text-ink md:hidden"
          >
            {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
          </button>
        </div>
      </nav>

      {open && (
        <div id="mobile-nav" className="border-t border-white/8 bg-base/95 px-6 py-4 md:hidden">
          <div className="flex flex-col gap-1">
            {navLinks.map((l) => (
              <a
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className="rounded-lg px-2 py-2.5 text-sm text-muted transition-colors hover:bg-white/5 hover:text-ink"
              >
                {l.label}
              </a>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-4 border-t border-white/8 pt-4">
            <button
              type="button"
              onClick={() => setLang(lang === "zh" ? "en" : "zh")}
              aria-label={t.nav.language}
              className="rounded-full border border-white/10 px-3 py-1.5 text-xs font-medium text-muted transition hover:border-accent/40 hover:text-ink"
            >
              {t.langSwitch}
            </button>
            <a
              href={LINKS.repo}
              target="_blank"
              rel="noreferrer"
              aria-label={t.nav.github}
              className="inline-flex items-center gap-2 text-xs text-muted transition-colors hover:text-ink"
            >
              <GitHubIcon className="h-4 w-4" />
              GitHub
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
