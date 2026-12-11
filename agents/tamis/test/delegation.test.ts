/**
 * La délégation de Tamis telle que la passerelle la laisse passer (`parseDelegationGrant`
 * de `@pod/gateway`) : gestes cochés et date de création voyagent dans les réglages
 * (`Delegation.options`), seul champ libre que la passerelle garde.
 */
import { parseDelegationGrant } from "@pod/gateway";
import { tamis } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { CONFIG_TAMIS } from "../src/config.ts";
import { lirePolitique } from "../src/delegation.ts";
import { extrasDelegation } from "../src/socle.ts";
import { A, creerMondeDemo, delegationTamis } from "./simulation/monde-demo.ts";

const JETON = "pod_jeton_de_test_0123456789";

describe("délégation de Tamis à travers la passerelle", () => {
  it("la délégation d'Orqea passe parseDelegationGrant sans rien perdre : gestes, date de création, réglages", () => {
    const { orqea } = creerMondeDemo();
    const d = delegationTamis(orqea, {
      allowedWrites: ["label", "move_same_board"],
      createdAt: "2026-12-01T08:00:00.000Z",
      options: { "tamis.trier_manuelles": true, "tamis.fuseau": "America/Montreal" },
    });
    const grant = parseDelegationGrant({ token: JETON, delegation: { ...orqea.delegationDuSocle(d), userId: A.id } });
    expect(grant).not.toBeNull();
    const delegation = grant!.delegation;
    expect(delegation.writesWithoutConfirmation).toEqual(["apply_triage"]);
    expect(tamis.gestesDeLaDelegation(delegation)).toEqual(["label", "move_same_board"]);
    expect(extrasDelegation(delegation)).toMatchObject({
      createdAt: "2026-12-01T08:00:00.000Z",
      options: { "tamis.gestes": "label,move_same_board", "tamis.trier_manuelles": true, "tamis.fuseau": "America/Montreal" },
    });
  });

  it("la passerelle refuse toute la délégation si writesWithoutConfirmation porte autre chose qu'un nom d'outil", () => {
    const { orqea } = creerMondeDemo();
    const d = orqea.delegationDuSocle(delegationTamis(orqea, { allowedWrites: ["label"] }));
    expect(parseDelegationGrant({ token: JETON, delegation: { ...d, writesWithoutConfirmation: ["apply_triage", "apply_triage:label"] } })).toBeNull();
  });

  it("gestes : seulement ceux de tamis.gestes, connus, et jamais sans apply_triage", () => {
    const base = { writesWithoutConfirmation: ["apply_triage"] };
    expect(tamis.gestesDeLaDelegation({ ...base, options: { "tamis.gestes": "priority, label,delete,label" } })).toEqual(["label", "priority"]);
    expect(tamis.gestesDeLaDelegation({ ...base, options: { "tamis.gestes": true } })).toEqual([]);
    expect(tamis.gestesDeLaDelegation(base)).toEqual([]);
    expect(tamis.gestesDeLaDelegation({ writesWithoutConfirmation: [], options: { "tamis.gestes": "label" } })).toEqual([]);
    expect(tamis.gestesDeLaDelegation(null)).toEqual([]);
    expect(tamis.optionGestes(["move_same_board", "label"])).toBe("label,move_same_board");
  });

  it("politique : V2 demandée seulement avec apply_triage ET un geste ; date de création lue dans tamis.cree_le", () => {
    const { orqea } = creerMondeDemo();
    delegationTamis(orqea, { allowedWrites: ["priority"], createdAt: "2026-11-30T23:00:00Z" });
    const politique = lirePolitique(orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit")), CONFIG_TAMIS);
    expect(politique.ok && politique.data).toMatchObject({ v2Demandee: true, gestes: ["priority"], creeeLe: "2026-11-30T23:00:00.000Z" });

    delegationTamis(orqea, { id: "del_v1", allowedWrites: [] });
    const v1 = lirePolitique(orqea.contexte(orqea.emettreJetonDelegue("del_v1")), CONFIG_TAMIS);
    expect(v1.ok && v1.data).toMatchObject({ v2Demandee: false, gestes: [] });
  });

  it("une date de création illisible est ignorée", () => {
    const delegation = {
      id: "d",
      agentId: "tamis",
      boardIds: ["10"],
      listId: "100",
      tools: ["propose_triage"],
      writesWithoutConfirmation: [],
      options: { "tamis.cree_le": "hier", "autre.cle": "x" },
    };
    expect(extrasDelegation(delegation)).toEqual({ options: { "tamis.cree_le": "hier" } });
  });
});
