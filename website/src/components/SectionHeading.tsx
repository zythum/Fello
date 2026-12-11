import Reveal from "./Reveal";

export default function SectionHeading({
  label,
  title,
  subtitle,
  align = "center",
}: {
  label: string;
  title: string;
  subtitle?: string;
  align?: "left" | "center";
}) {
  return (
    <Reveal>
      <div className={align === "center" ? "mx-auto max-w-2xl text-center" : "max-w-2xl"}>
        <p className="eyebrow">{label}</p>
        <h2 className="mt-4 text-balance text-3xl font-semibold leading-[1.12] tracking-tight text-ink sm:text-4xl lg:text-[2.75rem]">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-4 text-pretty text-base leading-relaxed text-muted">{subtitle}</p>
        )}
      </div>
    </Reveal>
  );
}
