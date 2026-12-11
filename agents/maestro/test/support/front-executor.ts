/**
 * Faux exécuteur : ce que fait le **front** d'Orqea quand l'utilisateur clique sur « Appliquer »
 * ou « Annuler ce plan ». Il vit dans les tests, jamais dans le Pod (le Pod n'exécute rien).
 *
 * Étapes dans l'ordre, références résolues au fil de l'eau, en-têtes d'agent joints à chaque
 * requête, arrêt à la première étape en échec.
 */
import {
  createdIdFrom,
  resolveStep,
  type CompiledStep,
  type RefMap,
} from "../../../../packages/tools/src/maestro/index.ts";
import { BASE_URL } from "./harness.ts";

export interface ExecutionReport {
  readonly applied: number;
  readonly failedAt: number | null;
  readonly failureStatus: number | null;
  readonly refs: RefMap;
}

export async function executeSteps(
  steps: readonly CompiledStep[],
  opts: {
    fetch: typeof fetch;
    token: string;
    headers?: Readonly<Record<string, string>>;
    refs?: RefMap;
    /** Annulation après un aller partiel : cartes jamais créées ignorées. */
    skipUnresolved?: boolean;
  },
): Promise<ExecutionReport> {
  const refs: Record<string, number> = { ...(opts.refs ?? {}) };
  let applied = 0;
  for (const [i, step] of steps.entries()) {
    const req = resolveStep(step, refs, { skipUnresolved: opts.skipUnresolved ?? false });
    if (req === null) {
      applied += 1;
      continue;
    }
    const res = await opts.fetch(BASE_URL + req.path, {
      method: req.method,
      headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/json", ...(opts.headers ?? {}) },
      body: JSON.stringify(req.body),
    });
    const body = (await res.json()) as unknown;
    if (!res.ok) return { applied, failedAt: i, failureStatus: res.status, refs };
    if (step.kind === "create_card" || step.kind === "create_list") {
      const id = createdIdFrom(body);
      if (id === null) throw new Error("Création sans id dans la réponse");
      refs[step.ref] = id;
    }
    applied += 1;
  }
  return { applied, failedAt: null, failureStatus: null, refs };
}
