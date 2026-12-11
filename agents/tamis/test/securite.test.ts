/**
 * Exigences du socle vérifiées sur Tamis, sans modèle :
 * - aucun schéma d'outil n'expose d'identifiant d'utilisateur, de propriétaire ni de jeton ;
 * - `orqea_api` n'est jamais enregistré (SEC-04) ;
 * - le jeton n'apparaît ni dans les journaux, ni chez le modèle, ni dans le stockage (SEC-11) ;
 * - le contenu des cartes n'apparaît jamais dans les journaux ;
 * - le contexte utilisateur est immuable (SEC-01).
 */
import { inspect } from "node:util";
import agentTamis, { OUTILS_TAMIS } from "../agent.js";
import { creerEnvironnement, type Environnement } from "../simulation/environnement.js";
import { modeleEnPanne } from "../simulation/modeles-factices.js";
import { A, BOARDS, delegationTamis, LISTES, OUTILS_DELEGATION } from "../simulation/monde-demo.js";
import { defineAgent, FORBIDDEN_TOOL_NAMES, PodToken, type JsonSchema } from "../src/socle.js";
import { outilsLectureTamis, preparerPorteeLecture } from "../../../packages/tools/src/tamis/index.js";
import { nouvelleCarte, trieur } from "./aides.js";

const INTERDITS = /user|owner|propri[ée]taire|token|jeton|secret|password|mot.?de.?passe|session|cl[ée]_?api|api_?key/i;

/** Toutes les clés de propriétés d'un schéma JSON, à toute profondeur. */
function clesDeProprietes(schema: unknown, chemin = "$"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => clesDeProprietes(s, `${chemin}[${i}]`));
  if (typeof schema !== "object" || schema === null) return [];
  const objet = schema as Record<string, unknown>;
  const cles: string[] = [];
  const proprietes = objet["properties"];
  if (typeof proprietes === "object" && proprietes !== null) {
    for (const [cle, sous] of Object.entries(proprietes)) {
      cles.push(cle, ...clesDeProprietes(sous, `${chemin}.${cle}`));
    }
  }
  for (const [cle, valeur] of Object.entries(objet)) {
    if (cle !== "properties") cles.push(...clesDeProprietes(valeur, `${chemin}.${cle}`));
  }
  return cles;
}

/** Tous les outils que le modèle a vus pendant une exécution V1 (avec V3) puis V2. */
async function schemasVusParLeModele(): Promise<{ name: string; inputSchema: JsonSchema }[]> {
  const vus: { name: string; inputSchema: JsonSchema }[] = [];
  for (const allowedWrites of [[], ["label", "priority", "move_same_board"]]) {
    const modele = trieur({ doublons: [1001] });
    const env = creerEnvironnement({ modele });
    delegationTamis(env.orqea, { allowedWrites, options: { "tamis.passer_essai": true } });
    const { evenement } = nouvelleCarte(env, { titre: "Le paiement échoue sur iPhone Safari" });
    await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    for (const requete of modele.requetes) vus.push(...requete.tools);
  }
  return vus;
}

describe("schémas des outils", () => {
  it("aucun schéma n'expose d'identifiant d'utilisateur, de propriétaire ou de jeton", async () => {
    const vus = await schemasVusParLeModele();
    expect(new Set(vus.map((t) => t.name))).toEqual(
      new Set(["propose_triage", "apply_triage", "propose_merge", "propose_move_board"]),
    );
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    const portee = await preparerPorteeLecture(env.orqea, env.ctxDelegue("del_paul_produit"), BOARDS.produit);
    if (!portee.ok) throw new Error(portee.error);
    const lectures = outilsLectureTamis(portee.data).map((o) => ({ name: o.name, inputSchema: o.schema }));
    const tous = [...vus, ...lectures];
    expect(new Set(tous.map((t) => t.name)).size).toBe(OUTILS_TAMIS.length);
    for (const outil of tous) {
      const cles = clesDeProprietes(outil.inputSchema);
      expect(cles.length, outil.name).toBeGreaterThan(0);
      expect(cles.filter((c) => INTERDITS.test(c)), outil.name).toEqual([]);
      expect(JSON.stringify(outil.inputSchema)).not.toMatch(/pod_[ud]/);
    }
  });

  it("le détecteur reconnaît bien un schéma fautif", () => {
    const fautif = { type: "object", properties: { filtre: { type: "object", properties: { boardOwnerId: {} } } } };
    expect(clesDeProprietes(fautif).filter((c) => INTERDITS.test(c))).toEqual(["boardOwnerId"]);
    expect(INTERDITS.test("userId")).toBe(true);
    expect(INTERDITS.test("podToken")).toBe(true);
  });
});

describe("orqea_api n'est jamais enregistré (SEC-04)", () => {
  it("ni dans la déclaration de Tamis, ni proposé au modèle, même si la délégation le liste", async () => {
    expect(FORBIDDEN_TOOL_NAMES).toContain("orqea_api");
    expect(OUTILS_TAMIS).not.toContain("orqea_api");
    expect(agentTamis.tools).not.toContain("orqea_api");
    const modele = trieur();
    const env = creerEnvironnement({ modele });
    delegationTamis(env.orqea, { tools: [...OUTILS_DELEGATION, "orqea_api"] });
    const { evenement } = nouvelleCarte(env);
    await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    expect(modele.requetes.flatMap((r) => r.tools.map((t) => t.name))).not.toContain("orqea_api");
  });

  it("un agent qui déclarerait orqea_api est refusé à la déclaration", () => {
    expect(() =>
      defineAgent({
        id: "tamis",
        name: "Tamis",
        model: "auto",
        systemPrompt: "./prompt.md",
        tools: [...OUTILS_TAMIS, "orqea_api"],
        maxIterations: 3,
        triggers: ["event"],
      }),
    ).toThrow(/orqea_api/);
  });

  it("la déclaration de Tamis suit le cahier : modèle auto, léger recommandé, 3 itérations", () => {
    expect(agentTamis).toMatchObject({
      id: "tamis",
      model: "auto",
      recommendedModel: "light",
      maxIterations: 3,
      triggers: ["event", "schedule"],
    });
  });
});

/** Scénario complet : V2, règle de board, routes, quota, panne d'Orqea et du modèle. */
async function scenarioComplet(): Promise<{ env: Environnement; jetons: string[]; marqueurs: string[]; modeles: unknown[] }> {
  const modele = trieur({ doublons: [] });
  const env = creerEnvironnement({ modele });
  const jetons: string[] = [];
  const delegue = env.orqea.emettreJetonDelegue.bind(env.orqea);
  env.orqea.emettreJetonDelegue = (id) => {
    const jeton = delegue(id);
    jetons.push(jeton);
    return jeton;
  };
  const utilisateur = env.orqea.emettreJeton.bind(env.orqea);
  env.orqea.emettreJeton = (id) => {
    const jeton = utilisateur(id);
    jetons.push(jeton);
    return jeton;
  };
  delegationTamis(env.orqea, { allowedWrites: ["label", "priority", "move_same_board"], options: { "tamis.passer_essai": true } });
  env.orqea.ajouterRegle({ quandListe: LISTES.bugs, creerDansListe: LISTES.aTrier });
  const marqueurs: string[] = [];
  const carteMarquee = (i: number) => {
    const titre = `ZORGLUB-TITRE-${i} paiement Android`;
    const description = `ZORGLUB-DESCRIPTION-${i} : appelez le 06 12 34 56 78, mot de passe hunter2`;
    marqueurs.push(titre, description, "hunter2");
    return nouvelleCarte(env, { titre, description });
  };
  const ctx = () => env.ctxDelegue("del_paul_produit");
  await env.tamis.traiterEvenement(ctx(), carteMarquee(1).evenement);
  // Panne d'Orqea, puis du modèle : les journaux d'erreur non plus ne contiennent rien.
  env.orqea.options.indisponible = true;
  await env.tamis.traiterEvenement(ctx(), carteMarquee(2).evenement);
  env.orqea.options.indisponible = false;
  env.modele = modeleEnPanne();
  await env.tamis.traiterEvenement(ctx(), carteMarquee(3).evenement);
  env.modele = modele;
  env.quota.epuises.add(A.id);
  await env.tamis.traiterEvenement(ctx(), carteMarquee(4).evenement);
  env.quota.epuises.delete(A.id);
  env.horloge.avancerJours(1);
  await env.tamis.lotHoraire(ctx());
  // Routes du front, avec le jeton de l'utilisateur connecté.
  for (const route of env.tamis.routes ?? []) {
    await route.handler({
      ctx: env.ctxUtilisateur(A.id),
      params: { cardId: "5000", boardId: String(BOARDS.produit), listId: String(LISTES.aTrier), triId: "tri_00001", suggestionId: "sug_00002" },
      query: {},
      body: { decision: "ignoree" },
    });
  }
  return { env, jetons, marqueurs, modeles: [modele.requetes] };
}

describe("jetons et contenu (SEC-11, journaux)", () => {
  it("le jeton n'apparaît ni dans les journaux, ni chez le modèle, ni dans le stockage, ni dans les notifications", async () => {
    const { env, jetons, modeles } = await scenarioComplet();
    expect(jetons.length).toBeGreaterThan(5);
    const stockage = {
      suggestions: await env.stockage.suggestions.parListe(LISTES.aTrier),
      journal: await env.stockage.journal.parListe(LISTES.aTrier),
      file: await env.stockage.file.lister("del_paul_produit", 1000),
      etats: await env.stockage.delegations.parListe(LISTES.aTrier),
    };
    const traces = {
      journaux: JSON.stringify(env.journaux),
      modele: JSON.stringify(modeles),
      stockage: JSON.stringify(stockage),
      notifications: JSON.stringify(env.notifications),
    };
    expect(env.journaux.length).toBeGreaterThan(20);
    for (const [ou, texte] of Object.entries(traces)) {
      for (const jeton of jetons) expect(texte.includes(jeton), `${ou} contient un jeton`).toBe(false);
      expect(texte, ou).not.toMatch(/pod_[ud]/);
    }
  });

  it("le contenu des cartes n'apparaît jamais dans les journaux, erreurs comprises", async () => {
    const { env, marqueurs } = await scenarioComplet();
    const journaux = JSON.stringify(env.journaux);
    expect(env.journaux.some((j) => j.level === "error" || j.level === "warn")).toBe(true);
    for (const marqueur of marqueurs) expect(journaux).not.toContain(marqueur);
    expect(journaux).not.toContain("ZORGLUB");
    // Les journaux ne portent que des valeurs simples : identifiants, comptes, issues.
    for (const entree of env.journaux) {
      for (const valeur of Object.values(entree.data ?? {})) {
        expect(["string", "number", "boolean"].includes(typeof valeur) || valeur === null).toBe(true);
      }
    }
  });

  it("le jeton pod est opaque : sérialisé, affiché ou inspecté, il ne donne que le masque", () => {
    const env = creerEnvironnement({ modele: trieur() });
    const brut = env.orqea.emettreJeton(A.id);
    const ctx = env.orqea.contexte(brut);
    for (const forme of [JSON.stringify(ctx), String(ctx.pod), `${ctx.pod}`, inspect(ctx, { depth: 10 })]) {
      expect(forme).not.toContain(brut);
      expect(forme).toContain("[jeton pod masqué]");
    }
    expect(() => PodToken.fromRaw("")).toThrow();
  });

  it("le contexte utilisateur est immuable : l'identité et la délégation ne se modifient pas (SEC-01)", () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    const ctx = env.ctxDelegue("del_paul_produit");
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(ctx.user)).toBe(true);
    expect(Object.isFrozen(ctx.delegation)).toBe(true);
    expect(Object.isFrozen(ctx.delegation?.allowedWrites)).toBe(true);
    expect(() => {
      (ctx.user as { id: number }).id = 2;
    }).toThrow(TypeError);
    expect(() => {
      (ctx.delegation?.allowedWrites as string[]).push("delete");
    }).toThrow(TypeError);
  });
});
