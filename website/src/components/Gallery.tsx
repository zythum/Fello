import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useI18n } from "../i18n";

const PANEL_ID = "hero-shot-panel";

const SHOTS = [
  `${import.meta.env.BASE_URL}shots/scene-1.webp`,
  `${import.meta.env.BASE_URL}shots/scene-2.webp`,
  `${import.meta.env.BASE_URL}shots/scene-3.webp`,
];

export default function Gallery() {
  const { t } = useI18n();
  const items = t.hero.gallery.items;
  const [active, setActive] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (index: number, moveFocus: boolean) => {
    setActive(index);
    if (moveFocus) tabs.current[index]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = items.length - 1;
    let next: number;

    if (event.key === "ArrowRight") {
      next = active === last ? 0 : active + 1;
    } else if (event.key === "ArrowLeft") {
      next = active === 0 ? last : active - 1;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = last;
    } else {
      return;
    }

    event.preventDefault();
    select(next, true);
  };

  return (
    <figure className="relative mx-auto mt-14 max-w-5xl">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-10 top-16 -z-10 h-3/4 rounded-full bg-accent/12 blur-[120px]"
      />

      <div onKeyDown={onKeyDown}>
        <div
          role="tabpanel"
          id={PANEL_ID}
          aria-labelledby={`hero-shot-tab-${active}`}
          tabIndex={0}
          className="relative aspect-[1600/1262] w-full overflow-hidden rounded-xl drop-shadow-[0_36px_70px_rgba(0,0,0,0.45)]"
        >
          {SHOTS.map((src, index) => (
            <img
              key={src}
              src={src}
              alt={index === active ? items[index].alt : ""}
              width={1600}
              height={1262}
              loading={index === 0 ? "eager" : "lazy"}
              fetchPriority={index === 0 ? "high" : "low"}
              decoding="async"
              className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ease-out motion-reduce:transition-none ${
                index === active ? "opacity-100" : "opacity-0"
              }`}
            />
          ))}
        </div>

        <div
          role="tablist"
          aria-label={t.hero.gallery.label}
          aria-orientation="horizontal"
          className="mt-5 grid grid-cols-3 gap-2.5 sm:gap-4"
        >
          {SHOTS.map((src, index) => {
            const selected = index === active;

            return (
              <button
                key={src}
                ref={(el) => {
                  tabs.current[index] = el;
                }}
                type="button"
                role="tab"
                id={`hero-shot-tab-${index}`}
                aria-selected={selected}
                aria-controls={PANEL_ID}
                tabIndex={selected ? 0 : -1}
                onClick={() => select(index, false)}
                className={`group rounded-lg border p-1.5 text-left transition-colors motion-reduce:transition-none ${
                  selected
                    ? "border-accent/60 bg-accent/[0.06]"
                    : "border-white/8 bg-white/[0.02] hover:border-white/20"
                }`}
              >
                <img
                  src={src}
                  alt=""
                  width={1600}
                  height={1262}
                  loading="lazy"
                  decoding="async"
                  className={`aspect-[1600/1262] w-full rounded object-cover transition-opacity motion-reduce:transition-none ${
                    selected ? "opacity-100" : "opacity-70 group-hover:opacity-95"
                  }`}
                />
                <span
                  className={`mt-2 block px-1 pb-0.5 text-[11px] leading-snug ${
                    selected ? "text-ink" : "text-faint"
                  }`}
                >
                  {items[index].caption}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </figure>
  );
}
