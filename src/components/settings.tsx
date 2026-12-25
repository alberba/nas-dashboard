"use client";
import { useEffect, useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import type { Settings as SettingsType } from "@/lib/types";
import { Panel } from "./ui";
import styles from "./settings.module.css";

const thresholds = [
  ["cpu", "CPU", "%", 50, 100],
  ["memory", "Memoria", "%", 50, 100],
  ["sustainedSeconds", "CPU o memoria altas durante", "s", 30, 1800],
  ["disk", "Disco ocupado", "%", 50, 99],
  ["temperature", "Temperatura", "°C", 40, 110],
] as const;

/** The push subscription of this browser, if it has one. */
async function pushSubscription() {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

type PasskeyItem = {
  id: string;
  name?: string | null;
  createdAt?: Date | null;
};
export function Settings({
  value,
  refresh,
}: {
  value: SettingsType;
  refresh: () => void;
}) {
  const [keys, setKeys] = useState<PasskeyItem[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  async function loadKeys() {
    const result = await authClient.passkey.listUserPasskeys();
    if (result.data) setKeys(result.data);
  }
  useEffect(() => {
    let disposed = false;
    void authClient.passkey.listUserPasskeys().then((result) => {
      if (!disposed && result.data) setKeys(result.data);
    });
    void pushSubscription()
      .then((subscription) => {
        if (!disposed) setSubscribed(subscription !== null);
      })
      .catch(() => {
        // Unreadable: the page keeps offering to turn them on.
      });
    return () => {
      disposed = true;
    };
  }, []);
  async function task(callback: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await callback();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar");
    } finally {
      setBusy(false);
    }
  }
  async function enablePush() {
    if (
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window)
    )
      throw new Error(
        "Este navegador no permite notificaciones push. En iPhone, añade hub. a la pantalla de inicio y ábrelo desde su icono.",
      );
    const permission = await Notification.requestPermission();
    if (permission !== "granted")
      throw new Error(
        "Permite las notificaciones en los ajustes del navegador para continuar.",
      );
    await navigator.serviceWorker.register("/sw.js");
    const registration = await navigator.serviceWorker.ready;
    const response = await fetch("/api/push");
    const { publicKey } = await response.json();
    if (!publicKey)
      throw new Error(
        "Las notificaciones aún no están configuradas en el servidor.",
      );
    const padded = publicKey.replace(/-/g, "+").replace(/_/g, "/");
    const applicationServerKey = Uint8Array.from(
      atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)),
      (c) => c.charCodeAt(0),
    );
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      }));
    const saved = await fetch("/api/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    });
    if (!saved.ok) throw new Error((await saved.json()).error);
    setSubscribed(true);
    setMessage("Notificaciones activadas en este dispositivo.");
  }
  async function disablePush() {
    const subscription = await pushSubscription();
    if (subscription) {
      const response = await fetch("/api/push", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      await subscription.unsubscribe();
    }
    setSubscribed(false);
    setMessage("Notificaciones desactivadas en este dispositivo.");
  }
  async function addKey() {
    const result = await authClient.passkey.addPasskey({
      name: "Passkey · " + new Date().toLocaleDateString("es"),
    });
    if (result.error)
      throw new Error(
        result.error.message ?? "No se pudo registrar la passkey",
      );
    await loadKeys();
    setMessage("Passkey añadida. Ya puedes usarla para entrar.");
  }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    await task(async () => {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          Object.fromEntries([...data].map(([k, v]) => [k, Number(v)])),
        ),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      setChanged(false);
      setMessage("Umbrales guardados.");
      refresh();
    });
  }
  async function sendTest() {
    const response = await fetch("/api/push/test", { method: "POST" });
    if (!response.ok) throw new Error((await response.json()).error);
    setMessage("Prueba enviada a tus dispositivos con avisos activados.");
  }
  async function removeKey(key: PasskeyItem) {
    if (
      !window.confirm(
        "¿Eliminar esta passkey? Podrás seguir entrando con tu contraseña.",
      )
    )
      return;
    await task(async () => {
      const result = await authClient.passkey.deletePasskey({ id: key.id });
      if (result.error) throw new Error(result.error.message);
      await loadKeys();
    });
  }
  return (
    <div className="page-stack">
      {message && (
        <p className={`notice success ${styles.notice}`} role="status">
          <Check />
          {message}
        </p>
      )}
      {error && (
        <p className={`notice error ${styles.notice}`} role="alert">
          {error}
        </p>
      )}
      <div className={styles.grid}>
        <form
          onSubmit={save}
          onChange={() => setChanged(true)}
          data-thresholds=""
        >
          <Panel
            id="thresholds-title"
            title="Cuándo avisarte"
            tools={
              <button
                className={changed ? "primary" : "secondary"}
                disabled={busy || !changed}
              >
                Guardar
              </button>
            }
          >
            {thresholds.map(([key, label, unit, min, max]) => (
              <label className={styles.row} key={key}>
                <span>{label}</span>
                <input
                  name={key}
                  type="number"
                  min={min}
                  max={max}
                  required
                  defaultValue={value[key]}
                />
                <span className={styles.unit}>{unit}</span>
              </label>
            ))}
          </Panel>
        </form>
        <div className={styles.column}>
          <Panel
            id="passkeys-title"
            title="Passkeys"
            tools={
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => task(addKey)}
              >
                Añadir
              </button>
            }
          >
            {!keys.length && <p className={styles.empty}>Ninguna todavía</p>}
            {keys.map((key) => (
              <div className={styles.row} key={key.id} data-passkey={key.id}>
                <span>{key.name || "Passkey"}</span>
                <button
                  type="button"
                  className="row-button"
                  disabled={busy}
                  aria-label={`Eliminar ${key.name || "passkey"}`}
                  onClick={() => void removeKey(key)}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
          </Panel>
          <Panel id="push-title" title="Avisos en este dispositivo">
            <div className={styles.actions} data-push={subscribed}>
              {subscribed ? (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => task(disablePush)}
                >
                  Desactivar
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => task(enablePush)}
                >
                  Activar
                </button>
              )}
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => task(sendTest)}
              >
                Enviar prueba
              </button>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
