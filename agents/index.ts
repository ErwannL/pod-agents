// Catalogue des agents du Pod : chaque sous-dossier `agents/<id>/agent.ts` exporte par défaut
// `defineAgent({...})`. La passerelle les charge tous au démarrage.

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgentsFromDirectory, type LoadedAgent } from "@pod/core";

export const AGENTS_DIR = dirname(fileURLToPath(import.meta.url));

export function loadAllAgents(): Promise<LoadedAgent[]> {
  return loadAgentsFromDirectory(AGENTS_DIR);
}
