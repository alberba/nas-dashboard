import { ChevronDown, Ellipsis } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

export type Tone = "gain" | "loss" | "peach" | "lilac" | "accent" | "muted";

export function StatusDot({ tone }: { tone: Tone }) {
  return <i className={`dot ${tone}`} aria-hidden="true" />;
}

/** In a strip only what is not fine carries a dot. */
export function hasDot(tone: Tone | undefined): tone is Tone {
  return tone !== undefined && tone !== "gain" && tone !== "muted";
}

export type StripSegment = {
  id: string;
  label: string;
  value: ReactNode;
  tone?: Tone;
  detail?: ReactNode;
};

export function StatusStrip({
  label,
  segments,
}: {
  label: string;
  segments: StripSegment[];
}) {
  return (
    <div className="status-strip" role="group" aria-label={label}>
      {segments.map((segment) => (
        <div
          className="strip-segment"
          key={segment.id}
          data-segment={segment.id}
        >
          <span className="strip-label">{segment.label}</span>
          <span className="strip-value">
            {hasDot(segment.tone) && <StatusDot tone={segment.tone} />}
            {segment.value}
          </span>
          {segment.detail && (
            <span className="strip-detail">{segment.detail}</span>
          )}
        </div>
      ))}
    </div>
  );
}

export function Panel({
  id,
  title,
  count,
  tools,
  children,
  className = "",
}: {
  id: string;
  title: string;
  count?: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`data-panel ${className}`} aria-labelledby={id}>
      <header className="panel-head">
        <h2 id={id}>
          {title}
          {count !== undefined && <span className="panel-count">{count}</span>}
        </h2>
        {tools}
      </header>
      {children}
    </section>
  );
}

/** One line with its value that opens into the detail. */
export function Disclosure({
  title,
  value,
  tone,
  children,
  ...details
}: {
  title: ReactNode;
  value?: ReactNode;
  /** Only for a state that needs attention. */
  tone?: Tone;
  children: ReactNode;
} & Omit<ComponentProps<"details">, "title" | "children">) {
  return (
    <details {...details} className="disclosure">
      <summary>
        <span className="disclosure-title">{title}</span>
        <span className={`disclosure-value ${tone ?? "muted"}`}>
          {tone && <StatusDot tone={tone} />}
          {value}
        </span>
        <ChevronDown aria-hidden="true" />
      </summary>
      {children}
    </details>
  );
}

/** Mark of a row whose actions appear when it is hovered or focused. */
export function RowHint() {
  return <Ellipsis className="row-hint" aria-hidden="true" />;
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onSelect,
  className = "segmented",
}: {
  label: string;
  options: { id: T; label: ReactNode }[];
  value: T;
  onSelect: (id: T) => void;
  className?: string;
}) {
  return (
    <div className={className} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.id === value}
          onClick={() => onSelect(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function FilterChips<T extends string>({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: { id: T; label: string; count: number }[];
  value: T;
  onSelect: (id: T) => void;
}) {
  return (
    <div className="filter-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className="filter-chip"
          aria-pressed={option.id === value}
          data-filter={option.id}
          data-count={option.count}
          onClick={() => onSelect(option.id)}
        >
          {option.label}
          <span className="filter-count">{option.count}</span>
        </button>
      ))}
    </div>
  );
}
