"use client";
import { useEffect, useRef, useState } from "react";
import { Fingerprint, HardDrive, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  authErrorMessage,
  errorMessage,
  readJson,
} from "@/lib/api-response";
import { authClient } from "@/lib/auth-client";
import { captureHandoff, handoffStorage } from "@/lib/telegram-handoff-client";

export function Login({
  setup,
  next = "/",
}: {
  setup: boolean;
  next?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const tokenRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get(
      "setup",
    );
    if (tokenRef.current && token) tokenRef.current.value = token;
    if (token) window.history.replaceState(null, "", window.location.pathname);
  }, []);
  // A Telegram link arrives as #intent=<token>. The server never sees the
  // fragment and router.replace(next) rebuilds the URL without it, so the token
  // is captured now and waits in the tab's storage until Avisos picks it up.
  useEffect(() => {
    captureHandoff(window.location, window.history, handoffStorage());
  }, []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      if (setup) {
        const response = await fetch("/api/setup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.fromEntries(data)),
        });
        await readJson(response);
      }
      const result = await authClient.signIn.email({
        email: String(data.get("email")),
        password: String(data.get("password")),
      });
      if (result.error)
        throw new Error(
          authErrorMessage(result.error, "No se pudo iniciar sesión"),
        );
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "No se pudo conectar"));
      setBusy(false);
    }
  }
  async function signInPasskey() {
    setBusy(true);
    setError("");
    try {
      const result = await authClient.signIn.passkey();
      if (result.error)
        throw new Error(
          authErrorMessage(result.error, "No se pudo usar la passkey"),
        );
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "No se pudo usar la passkey"));
      setBusy(false);
    }
  }
  return (
    <main className="login-layout">
      <section className="login-story">
        <Link className="brand" href="/">
          hub<span>.</span>
        </Link>
        <div>
          <div className="server-art" aria-hidden="true">
            <HardDrive />
            <i />
            <i />
            <i />
          </div>
          <h1>
            Todo en casa.
            <br />
            Todo a la vista.
          </h1>
        </div>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <h2>{setup ? "Hazlo tuyo." : "Bienvenido a casa."}</h2>
          <form onSubmit={submit} className="stack">
            {setup && (
              <>
                <label>
                  Nombre
                  <input
                    name="name"
                    autoComplete="name"
                    required
                    defaultValue="Albert"
                    maxLength={80}
                  />
                </label>
                <label>
                  Código de configuración
                  <input
                    ref={tokenRef}
                    name="token"
                    autoComplete="off"
                    required
                    minLength={32}
                    type="password"
                  />
                </label>
              </>
            )}
            <label>
              Correo
              <input
                name="email"
                type="email"
                autoComplete="email"
                placeholder="tu@correo.com"
                required
              />
            </label>
            <label>
              Contraseña
              <input
                name="password"
                type="password"
                autoComplete={setup ? "new-password" : "current-password"}
                minLength={setup ? 12 : undefined}
                maxLength={128}
                required
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {busy ? "Conectando…" : setup ? "Crear mi cuenta" : "Entrar"}
              <ArrowRight />
            </button>
          </form>
          {!setup && (
            <button
              className="secondary passkey-button"
              disabled={busy}
              onClick={signInPasskey}
            >
              <Fingerprint /> Entrar con passkey
            </button>
          )}
        </div>
      </section>
    </main>
  );
}
