"use client";
import { useState } from "react";
import { ChevronDown, TriangleAlert } from "lucide-react";
import type {
  DeploymentsResponse,
  DeploymentsRetained,
  DeploymentsSnapshot,
} from "@/lib/deployments";
import { clockSeconds, dayClock } from "@/lib/format";
import { stepLabels } from "@/lib/maintenance-ui";
import { statusCells, type FollowerCell } from "@/lib/maintenance-status";
import type {
  DeployProgressOverview,
  DeployProgressUpdate,
  RenovatePullRequest,
} from "@/lib/types";
import { updatesView } from "@/lib/updates-view";
import { elapsed } from "../home/attention-items";
import { useHostScope } from "../host-context";
import {
  useSensitiveAction,
  type SensitiveActionRequest,
} from "../sensitive-action/sensitive-action";
import { Panel, StatusDot, type Tone } from "../ui";
import { useNow } from "../use-now";
import { commandConsequence } from "./maintenance-extras";
import { SnapshotNote } from "./maintenance-status";
import { ReleaseSettings, releaseReasons } from "./release-settings";
import {
  SecurityDecision,
  SecurityNotes,
  SecurityPins,
} from "./security-review";
import { PullRequestLink, UpdateRow } from "./update-row";
import { useHostRead } from "./use-host-read";
import { useMaintenanceSnapshot } from "./use-maintenance-snapshot";
import { useRenovate } from "./use-renovate";
import styles from "./updates.module.css";

const refresh = () => window.dispatchEvent(new Event("maintenance-refresh"));
const moment = (iso: string | null) => (iso ? dayClock(iso) : "—");
type Request = (action: SensitiveActionRequest) => void;
type MergeOutcome = "merged" | "pending";
const mergeStates: Record<MergeOutcome, { state: string; tone: Tone }> = {
  merged: { state: "Fusionada", tone: "accent" },
  pending: { state: "Pendiente de verificar", tone: "peach" },
};
type DeployMark = { release: string | null; nextRun: string | null };
/** What was sent from here to one host. It outlives the page, so leaving does not offer it again. */
export type SentUpdates = {
  /**
   * By number and head SHA: the list is only read once a minute, and a new head
   * means the earlier merge did not go through.
   */
  merges: Record<string, MergeOutcome>;
  /**
   * What the host reported when a deployment was left uncertain. It is offered
   * again once the host shows a newer release or a later check.
   */
  deployPending: DeployMark | null;
};
export const nothingSent: SentUpdates = { merges: {}, deployPending: null };
type OnSent = (change: (old: SentUpdates) => SentUpdates) => void;
const mergeId = (pr: RenovatePullRequest) => `${pr.number}:${pr.headSha}`;

/** What is installed, what waits for a decision, what moves alone and what happened. */
export function Updates({
  sent,
  onSent,
}: {
  sent: SentUpdates;
  onSent: OnSent;
}) {
  const maintenance = useMaintenanceSnapshot();
  const { data, error } = useHostRead<DeploymentsResponse>(
    "/api/deployments?lines=200",
  );
  const { data: progress, error: progressError } =
    useHostRead<DeployProgressOverview>("/api/renovate/progress");
  const renovate = useRenovate();
  // One dialog for every row: a refresh can move or drop the row that opened it.
  const sensitive = useSensitiveAction();
  const pullRequest = (pr: RenovatePullRequest, automatic = false) => (
    <PullRequest
      key={pr.number}
      pr={pr}
      automatic={automatic}
      outcome={sent.merges[mergeId(pr)]}
      onOutcome={(outcome) =>
        onSent((old) => ({
          ...old,
          merges: { ...old.merges, [mergeId(pr)]: outcome },
        }))
      }
      request={sensitive.request}
    />
  );
  const deployments = data?.deployments ?? null;
  const view = updatesView({
    deployments: { snapshot: deployments, failed: !!error },
    renovate,
    maintenance,
    progress,
  });
  return (
    <div className="page-stack" data-updates={view.decisions}>
      <Installed
        deployments={deployments}
        pending={sent.deployPending}
        onPending={(deployPending) =>
          onSent((old) => ({ ...old, deployPending }))
        }
      />
      <SnapshotNote />
      {view.decisions === "none" ? (
        <p className={`panel ${styles.calm}`}>
          <StatusDot tone="gain" />
          Nada por decidir
        </p>
      ) : (
        <Panel
          id="decisions-title"
          title="Por decidir"
          count={view.pending || undefined}
        >
          {view.decisions === "loading" && (
            <p className={styles.note} role="status">
              Cargando…
            </p>
          )}
          {error && (
            <p className={styles.note} role="status">
              {error}: puede faltar alguna versión retenida.
            </p>
          )}
          {deployments &&
            (!deployments.available || deployments.degraded.length > 0) && (
              <p
                className={styles.note}
                role="status"
                data-deployments-degraded={deployments.degraded.join(" ")}
              >
                El host no ha podido leer todos los datos del despliegue.
              </p>
            )}
          {(renovate.phase === "error" || renovate.stale) && (
            <p className={styles.note} role="status" data-renovate-error="">
              No se han podido actualizar las propuestas de GitHub.
            </p>
          )}
          <SecurityNotes state={maintenance} />
          {view.retained.map((release) => (
            <RetainedRelease
              key={release.release}
              release={release}
              request={sensitive.request}
            />
          ))}
          {view.waiting.map((pr) => pullRequest(pr))}
          {view.reviews.map(({ name, review }) => (
            <SecurityDecision key={name} name={name} review={review} />
          ))}
        </Panel>
      )}
      {(view.running.length > 0 ||
        view.automatic.length > 0 ||
        progressError) && (
        <Panel id="running-title" title="En camino">
          {progressError && (
            <p className={styles.note} role="status">
              {progressError}.
            </p>
          )}
          {view.running.map((update) => (
            <RunningUpdate key={update.number} update={update} />
          ))}
          {view.automatic.map((pr) => pullRequest(pr, true))}
        </Panel>
      )}
      <History deployments={deployments} failed={!!error} />
      <SecurityPins />
      {sensitive.dialog}
    </div>
  );
}

/** What the automatic deployment is doing; a normal one only says when it looks next. */
function followerLine(
  follower: FollowerCell,
  now: number,
): { text: string; tone?: Tone } | null {
  switch (follower.state) {
    case "failed":
      return {
        text: follower.failed
          ? `${follower.failed} falló`
          : "El despliegue automático falla",
        tone: "loss",
      };
    case "deploying":
      return {
        text: follower.pending ? `instalando ${follower.pending}` : "instalando",
        tone: "accent",
      };
    case "paused":
      return { text: "despliegue automático en pausa", tone: "peach" };
    case "inactive":
      return { text: "despliegue automático detenido", tone: "peach" };
    case "active": {
      if (!follower.nextRun) return null;
      const minutes = Math.max(
        1,
        Math.round((Date.parse(follower.nextRun) - now) / 60_000),
      );
      return {
        text:
          minutes < 90
            ? `próxima comprobación en ${minutes} min`
            : `próxima comprobación: ${moment(follower.nextRun)}`,
      };
    }
    case "absent":
      return null;
  }
}

function Installed({
  deployments,
  pending: sent,
  onPending,
}: {
  deployments: DeploymentsSnapshot | null;
  pending: DeployMark | null;
  onPending: (pending: DeployMark | null) => void;
}) {
  const { phase, snapshot } = useMaintenanceSnapshot();
  const scope = useHostScope();
  const sensitive = useSensitiveAction();
  const now = useNow();
  const [launched, setLaunched] = useState(false);
  const cells = snapshot ? statusCells(snapshot) : null;
  const installed = cells?.release;
  const follower = cells && followerLine(cells.follower, now);
  const mark: DeployMark = {
    release: installed?.release ?? null,
    nextRun: cells?.follower.nextRun ?? null,
  };
  // A missing value proves nothing: the timer has no next run while it works.
  const moved = (key: keyof DeployMark) =>
    !!sent?.[key] && !!mark[key] && sent[key] !== mark[key];
  const pending = !!sent && !moved("release") && !moved("nextRun");
  const blocker = deployments?.blocker;
  // A release that lacks settings already has its own row with the form.
  const blocked = blocker && blocker.code !== "missing-configuration";
  return (
    <section
      className={`data-panel ${styles.now}`}
      aria-label="Versión instalada"
      data-installed={installed?.state ?? phase}
      data-follower={cells?.follower.state}
    >
      <div>
        <p className={styles.figure}>
          {installed?.release ?? (phase === "loading" ? "…" : "Sin datos")}
        </p>
        <p className={styles.facts}>
          {installed?.bootstrap ? (
            <span>instalación inicial</span>
          ) : (
            installed?.installedAt && (
              <span>hace {elapsed(installed.installedAt, now)}</span>
            )
          )}
          {follower && (
            <span className={follower.tone}>
              {follower.tone && <StatusDot tone={follower.tone} />}
              {follower.text}
            </span>
          )}
          {(launched || pending) && (
            <span role="status">
              {pending
                ? "despliegue pendiente de verificar"
                : "despliegue lanzado"}
            </span>
          )}
        </p>
      </div>
      <button
        type="button"
        className="secondary"
        data-host-command="deploy-now"
        disabled={!scope.canMutate || pending}
        onClick={() =>
          sensitive.request({
            title: "Desplegar ahora",
            consequences: [commandConsequence("deploy-now")],
            confirmLabel: "Desplegar",
            endpoint: scope.withHost("/api/host-command"),
            body: { command: "deploy-now" },
            onSettled: (outcome) => {
              setLaunched(outcome.status === "succeeded");
              onPending(outcome.status === "pending" ? mark : null);
              refresh();
            },
          })
        }
      >
        Desplegar ahora
      </button>
      {blocked && (
        <div className={styles.blocker} data-blocker={blocker.code}>
          <TriangleAlert aria-hidden="true" />
          <div>
            <strong>{releaseReasons[blocker.code] ?? blocker.code}</strong>
            {blocker.release && ` · ${blocker.release}`}
            {blocker.files.length > 0 && (
              <ul>
                {blocker.files.map((file) => (
                  <li key={file.path}>
                    {file.from ? `${file.from} → ` : ""}
                    {file.path}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {sensitive.dialog}
    </section>
  );
}

function RetainedRelease({
  release,
  request,
}: {
  release: DeploymentsRetained;
  request: Request;
}) {
  return (
    <UpdateRow
      name={release.release}
      change={[
        release.breaking && "versión mayor",
        release.services.join(", "),
      ]
        .filter(Boolean)
        .join(" · ")}
      state={releaseReasons[release.reason] ?? release.reason}
      tone={release.blockedBy ? "muted" : "peach"}
      data-release={release.release}
    >
      {release.blockedBy && <p>Espera a {release.blockedBy}</p>}
      {release.at && <p>Publicada el {moment(release.at)}</p>}
      {release.breaking && (
        <p className="peach">
          Revisa los pasos y la compatibilidad antes de continuar.
        </p>
      )}
      {release.manualSteps.length > 0 && (
        <ol>
          {release.manualSteps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ol>
      )}
      <ReleaseSettings release={release} request={request} />
    </UpdateRow>
  );
}

type Named = Pick<RenovatePullRequest, "updates" | "title" | "type">;
const services = (pr: Named) =>
  pr.updates.map((update) => update.service).join(", ") || pr.title;
const change = (pr: Named) =>
  [
    ...pr.updates.map((update) => `${update.from} → ${update.to}`),
    ...(pr.type === "major" ? ["versión mayor"] : []),
  ].join(" · ");

function pullRequestState(
  pr: RenovatePullRequest,
  automatic: boolean,
): { state: string; tone?: Tone } {
  if (pr.draft) return { state: "Borrador" };
  if (pr.ci === "failure") return { state: "No pasa las pruebas", tone: "loss" };
  if (pr.ci === "pending") return { state: "Probándose", tone: "accent" };
  if (pr.requiresWorker)
    return { state: "Pide revisar el Worker", tone: "peach" };
  if (automatic) return { state: "Se fusiona sola" };
  return { state: pr.ci === "none" ? "Sin pruebas" : "Lista" };
}

/** A proposed update. One that merges alone keeps its button inside the detail. */
function PullRequest({
  pr,
  automatic,
  outcome,
  onOutcome,
  request,
}: {
  pr: RenovatePullRequest;
  automatic: boolean;
  outcome?: MergeOutcome;
  onOutcome: (outcome: MergeOutcome) => void;
  request: Request;
}) {
  const scope = useHostScope();
  const [deployNow, setDeployNow] = useState(false);
  const ready = pr.ci === "success" && !pr.draft && !outcome;
  const merge = ready && (
    <button
      type="button"
      className="secondary"
      data-merge-pr={pr.number}
      disabled={!scope.canMutate}
      onClick={() =>
        request({
          title: `Fusionar PR #${pr.number}`,
          description: pr.title,
          consequences: [
            {
              tone: "warn",
              text: "Se fusionará por squash el SHA revisado. Esta acción no se reintenta.",
            },
            ...(deployNow
              ? [
                  {
                    tone: "warn" as const,
                    text: "Después se buscarán releases nuevas; el ciclo puede terminar antes de que CI publique la suya.",
                  },
                ]
              : []),
            ...(pr.requiresWorker
              ? [
                  {
                    tone: "warn" as const,
                    text: "Esta actualización requiere revisar el Worker de Tdarr.",
                  },
                ]
              : []),
          ],
          acknowledgement:
            pr.type === "major"
              ? "He leído los pasos manuales y revisado las notas de la release major"
              : undefined,
          confirmLabel: "Fusionar",
          endpoint: scope.withHost("/api/renovate/merge"),
          body: { number: pr.number, headSha: pr.headSha, deployNow },
          onSettled: ({ status }) => {
            if (status !== "failed")
              onOutcome(status === "pending" ? "pending" : "merged");
            refresh();
          },
        })
      }
    >
      Fusionar
    </button>
  );
  return (
    <UpdateRow
      name={services(pr)}
      change={change(pr)}
      {...(outcome ? mergeStates[outcome] : pullRequestState(pr, automatic))}
      action={!automatic && merge}
      data-renovate-pr={pr.number}
      data-type={pr.type}
      data-ci={pr.ci}
      data-merge={outcome}
      data-automatic={automatic || undefined}
      data-requires-worker={pr.requiresWorker || undefined}
    >
      {pr.requiresWorker && (
        <p>El Worker de Tdarr tiene que quedar en la misma versión.</p>
      )}
      {ready && (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={deployNow}
            onChange={(event) => setDeployNow(event.target.checked)}
            disabled={!scope.canMutate}
          />
          Desplegar al fusionar
        </label>
      )}
      {automatic && merge}
      <PullRequestLink {...pr} />
    </UpdateRow>
  );
}

function RunningUpdate({ update }: { update: DeployProgressUpdate }) {
  return (
    <UpdateRow
      name={services(update)}
      change={change(update)}
      state={
        update.failed
          ? update.restored
            ? "Falló, sigue la anterior"
            : "Falló"
          : stepLabels[update.currentStep]
      }
      tone={update.failed ? "loss" : "muted"}
      track={
        <span className={styles.track} aria-hidden="true">
          {update.steps.map((step) => (
            <i key={step.id} data-state={step.state} />
          ))}
        </span>
      }
      data-progress-pr={update.number}
      data-current-step={update.currentStep}
      data-failed={update.failed || undefined}
    >
      <ol>
        {update.steps.map((step) => (
          <li key={step.id} data-state={step.state}>
            {stepLabels[step.id]}: {step.detail}
          </li>
        ))}
      </ol>
      <PullRequestLink {...update} />
    </UpdateRow>
  );
}

const RECENT = 6;

function History({
  deployments,
  failed,
}: {
  deployments: DeploymentsSnapshot | null;
  failed: boolean;
}) {
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState("");
  const history = deployments?.history ?? [];
  const journal = deployments?.journal.entries ?? [];
  const lines = journal.filter((entry) =>
    `${entry.unit} ${entry.message}`
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  return (
    <Panel id="history-title" title="Historial">
      {!deployments ? (
        <p className={styles.note} role="status">
          {failed ? "No se ha podido leer el historial." : "Cargando…"}
        </p>
      ) : (
        !history.length && (
          <p className={styles.note}>Aún no se ha desplegado ninguna versión.</p>
        )
      )}
      {(all ? history : history.slice(0, RECENT)).map((entry, index) => (
        <div
          key={`${entry.release}:${index}`}
          className={styles.line}
          data-release-outcome={entry.outcome}
        >
          <strong>{entry.release}</strong>
          <span className="muted">
            {entry.services.join(", ") || "sin reinicios"}
          </span>
          {entry.outcome !== "success" && (
            <span className={`${styles.failed} loss`}>
              <StatusDot tone="loss" />
              Falló, se volvió a {entry.previousRelease ?? "la anterior"}
            </span>
          )}
          <time dateTime={entry.at ?? undefined}>{moment(entry.at)}</time>
        </div>
      ))}
      {!all && history.length > RECENT && (
        <button
          type="button"
          className={`text-button ${styles.more}`}
          onClick={() => setAll(true)}
        >
          Ver {history.length - RECENT} más
        </button>
      )}
      {deployments && (
        <details className={styles.journal} data-journal={journal.length}>
          <summary>
            Registro
            <ChevronDown aria-hidden="true" />
          </summary>
          {journal.length > RECENT && (
            <input
              type="search"
              aria-label="Filtrar registro"
              placeholder="Filtrar"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          )}
          <div role="log" aria-label="Registro del despliegue" tabIndex={0}>
            {lines.map((entry, index) => (
              <p
                key={index}
                className={
                  entry.level === "error"
                    ? "loss"
                    : entry.level === "warning"
                      ? "peach"
                      : undefined
                }
              >
                <time>{clockSeconds(entry.at)}</time>{" "}
                {entry.unit} · {entry.message}
              </p>
            ))}
            {!lines.length && <p>Sin registros</p>}
          </div>
        </details>
      )}
    </Panel>
  );
}
