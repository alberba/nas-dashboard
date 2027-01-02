"use client";
import { useEffect, useState } from "react";
import { errorMessage, readJson } from "@/lib/api-response";
import type { HostInfo, Settings } from "@/lib/types";
import { Disclosure, Panel } from "./ui";
import styles from "./settings.module.css";

type Services = { names: string[]; important: string[] };

function servicesOf(settings: Settings): Services {
  const important = settings.importantContainers ?? [];
  return {
    names: [...new Set([...settings.expectedContainers, ...important])].sort(),
    important,
  };
}

const url = (host: string) => `/api/settings?host=${encodeURIComponent(host)}`;

async function readServices(response: Response) {
  return servicesOf((await readJson<{ settings: Settings }>(response)).settings);
}

/** Which services interrupt when they stop; the others wait for the digest. */
function HostServices({ host }: { host: HostInfo }) {
  const [services, setServices] = useState<Services | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    fetch(url(host.id), { signal: request.signal })
      .then(readServices)
      .then(setServices)
      .catch((reason) => {
        if (!request.signal.aborted)
          setError(errorMessage(reason, "No se pudieron leer los servicios"));
      });
    return () => request.abort();
  }, [host.id, attempt]);

  async function toggle(name: string, checked: boolean) {
    if (!services) return;
    setSaving(true);
    setError("");
    const important = services.important.filter((item) => item !== name);
    if (checked) important.push(name);
    try {
      setServices(
        await readServices(
          await fetch(url(host.id), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ importantContainers: important }),
          }),
        ),
      );
    } catch (reason) {
      setError(errorMessage(reason, "No se pudo guardar"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Disclosure
      title={host.name}
      value={
        services && `${services.important.length} de ${services.names.length}`
      }
      data-important-host={host.id}
    >
      {error && (
        <div className={styles.row}>
          <span className="error" role="alert">
            {error}
          </span>
          {!services && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setError("");
                setAttempt(attempt + 1);
              }}
            >
              Reintentar
            </button>
          )}
        </div>
      )}
      {services?.names.length === 0 && (
        <p className={styles.empty}>Ningún servicio todavía</p>
      )}
      {services?.names.map((name) => (
        <label className={styles.row} key={name}>
          <span>{name}</span>
          <input
            type="checkbox"
            checked={services.important.includes(name)}
            disabled={saving}
            onChange={(event) => void toggle(name, event.target.checked)}
          />
        </label>
      ))}
    </Disclosure>
  );
}

export function ImportantServices({ hosts }: { hosts: HostInfo[] }) {
  return (
    <Panel id="important-title" title="Avisar si se para">
      {hosts.map((host) => (
        <HostServices key={host.id} host={host} />
      ))}
    </Panel>
  );
}
