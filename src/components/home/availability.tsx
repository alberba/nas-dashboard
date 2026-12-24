"use client";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type { HomeAvailability } from "@/lib/home-types";
import { SERVICE_GROUP_LABELS } from "@/lib/service-groups";
import {
  civilDayLabel,
  type DayStatus,
  dayState,
  daySummary,
  serviceDays,
  uptimeNumber,
} from "./home-format";
import { useDaySeries } from "./weekly-changes";
import styles from "./availability.module.css";

type Group = HomeAvailability["groups"][number];

const hasOutage = (days: DayStatus[]) =>
  days.some((day) => day.outages.length > 0);

/** One bar per day; the selected day is read next to the bars. */
function Bars({ label, days }: { label: string; days: DayStatus[] }) {
  const { active, current, props } = useDaySeries(days.length);
  if (days.length === 0) return null;
  const reading = (index: number) => ({
    day: civilDayLabel(days[index].date, index === days.length - 1),
    text: daySummary(days[index]),
  });
  const shown = active === null ? null : reading(active);
  const spoken = reading(current);
  return (
    <div className={styles.series}>
      <div
        {...props}
        className={styles.bars}
        aria-label={`${label}, día a día`}
        aria-valuetext={`${spoken.day}: ${spoken.text}`}
      >
        {days.map((day, index) => (
          <i
            key={day.date}
            data-day={day.date}
            data-state={dayState(day)}
            data-selected={active === index || undefined}
          />
        ))}
      </div>
      {shown && (
        <div className={styles.reading} data-reading aria-hidden="true">
          <b>{shown.day}</b> {shown.text}
        </div>
      )}
    </div>
  );
}

function Percent({ value, outage }: { value: number | null; outage: boolean }) {
  return (
    <>
      {uptimeNumber(value, outage)}
      {value !== null && <small> %</small>}
    </>
  );
}

function GroupRow({ group, dates }: { group: Group; dates: string[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const label = SERVICE_GROUP_LABELS[group.id];
  const days = serviceDays(dates, group.services);
  const failed = days.filter((day) => day.outages.length > 0).length;
  return (
    <li className={styles.group} data-group={group.id}>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight className={styles.chevron} aria-hidden="true" />
          <span className={styles.name}>
            <b>{label}</b>
            <span>
              {failed > 0
                ? `${failed} ${failed === 1 ? "día" : "días"} con fallos`
                : days.some((day) => day.known)
                  ? "Sin fallos"
                  : "Sin datos"}
            </span>
          </span>
        </button>
        <Bars label={label} days={days} />
        <span className={styles.percent}>
          <Percent value={group.uptime} outage={failed > 0} />
        </span>
      </div>
      {open && (
        <ul id={id} className={styles.services}>
          {group.services.map((service) => {
            const own = serviceDays(dates, [service]);
            return (
              <li
                key={service.container}
                className={styles.row}
                data-service={service.container}
              >
                <span className={styles.service} title={service.container}>
                  {service.container}
                </span>
                <Bars label={service.container} days={own} />
                <span className={styles.percent}>
                  <Percent value={service.uptime} outage={hasOutage(own)} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** Thirty days of the watched services, as a status page. */
export function Availability({
  availability,
}: {
  availability: HomeAvailability;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { groups, uptime } = availability;
  const dates = availability.days.map((day) => day.date);
  const days = availability.days.map((day) => ({
    date: day.date,
    known: day.uptime !== null,
    outages: day.outages,
  }));
  const half = Math.ceil(groups.length / 2);
  const columns = [groups.slice(0, half), groups.slice(half)].filter(
    (column) => column.length > 0,
  );
  return (
    <section className={styles.card} data-block="availability">
      <div className={styles.head}>
        <h2 className={styles.title}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setOpen(!open)}
          >
            Disponibilidad
            <ChevronDown className={styles.chevron} aria-hidden="true" />
          </button>
        </h2>
        <p className={styles.total}>
          <Percent value={uptime} outage={hasOutage(days)} />
        </p>
      </div>
      <div className={styles.main}>
        <Bars label="Disponibilidad" days={days} />
      </div>
      {open && (
        <div id={id} className={styles.groups}>
          {columns.map((column) => (
            <div key={column[0].id} className={styles.column}>
              <ul>
                {column.map((group) => (
                  <GroupRow key={group.id} group={group} dates={dates} />
                ))}
              </ul>
              {dates.length > 0 && (
                <div className={styles.axis} aria-hidden="true">
                  <span>{civilDayLabel(dates[0])}</span>
                  <span>hoy</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
