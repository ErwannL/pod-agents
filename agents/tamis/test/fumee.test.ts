import { creerEnvironnement } from "../simulation/environnement.js";
import { appel, modeleScripte, outilFinalOffert } from "../simulation/modeles-factices.js";
import { delegationTamis, LISTES } from "../simulation/monde-demo.js";

describe("fumée", () => {
  it("trie une carte en V1", async () => {
    const env = creerEnvironnement({
      modele: modeleScripte("s", (vu, req) => { console.log("VU", JSON.stringify(vu).slice(0,300)); return [
        appel(outilFinalOffert(req), {
          labelIds: [vu.etiquettes[0]!.id], priorityId: vu.priorites[1]!.id, listId: vu.listes_cibles[0]!.id,
          duplicateIds: [], missing: [], confidence: "haute", reason: "Bug de paiement.",
        }),
      ]; }),
    });
    delegationTamis(env.orqea);
    const { evenement } = env.orqea.creerCarte({ listId: LISTES.aTrier, titre: "Le paiement échoue", source: "form" });
    const issue = await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    console.log(JSON.stringify(issue), JSON.stringify(await env.stockage.suggestions.parCarte(evenement.cardId), null, 1).slice(0, 1500));
    console.log(env.journaux.map((j) => `${j.event} ${j.tool ?? ""} ${j.outcome ?? ""}`).join("\n"));
    expect(issue.statut).toBe("trie");
  });
});
