import { I18nProvider, useI18n } from "./i18n";
import Navbar from "./components/Navbar";
import Hero from "./components/Hero";
import CoreCapabilities from "./components/CoreCapabilities";
import Assistant from "./components/Assistant";
import Features from "./components/Features";
import Integrations from "./components/Integrations";
import Skills from "./components/Skills";
import Connect from "./components/Connect";
import Server from "./components/Server";
import Platforms from "./components/Platforms";
import Download from "./components/Download";
import Footer from "./components/Footer";

function Site() {
  const { t } = useI18n();

  return (
    <div className="min-h-screen bg-base text-ink antialiased">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-accent-ink"
      >
        {t.nav.skip}
      </a>
      <Navbar />
      <main id="main">
        <Hero />
        <div className="section-rule" aria-hidden="true" />
        <CoreCapabilities />
        <div className="section-rule" aria-hidden="true" />
        <Assistant />
        <div className="section-rule" aria-hidden="true" />
        <Features />
        <div className="section-rule" aria-hidden="true" />
        <Integrations />
        <div className="section-rule" aria-hidden="true" />
        <Skills />
        <div className="section-rule" aria-hidden="true" />
        <Connect />
        <div className="section-rule" aria-hidden="true" />
        <Server />
        <div className="section-rule" aria-hidden="true" />
        <Platforms />
        <Download />
      </main>
      <Footer />
    </div>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <Site />
    </I18nProvider>
  );
}
