import { bytes } from "./format";
export const stepLabels = {
  pr: "PR",
  merge: "Merge",
  ci: "CI en main",
  release: "Release",
  deploy: "Despliegue",
  health: "Salud",
};
export function commandResult(data: {
  status?: string;
  result?: { cleanup?: { reclaimedBytes: number } };
}) {
  if (data.status === "pending")
    return { state: "pending", detail: "Pendiente de verificar" };
  if (data.status === "success")
    return {
      state: "success",
      detail: data.result?.cleanup
        ? `${bytes(data.result.cleanup.reclaimedBytes)} recuperados`
        : "Completada",
    };
  return { state: "failed", detail: "La operación no se ha completado" };
}
