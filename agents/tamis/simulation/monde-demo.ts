/**
 * Monde de démo : deux utilisateurs (A = Paul, B = Léa), six boards dont un
 * chiffré, un vocabulaire par board, et des cartes déjà rangées qui servent de
 * doublons. Aucune donnée réelle.
 */
import type { EventActor } from "../src/socle.js";
import type { DelegationSim } from "./orqea-simule.js";
import { OrqeaSimule } from "./orqea-simule.js";

export const A = { id: 1, nom: "Paul Martin" } as const;
export const B = { id: 2, nom: "Léa Bernard" } as const;

export const BOARDS = {
  produit: 10,
  compta: 11,
  coffre: 12, // chiffré
  juridique: 20, // à Léa, inaccessible à Paul
  supportLea: 21, // à Léa
  marketing: 30, // à Léa, Paul membre
} as const;

export const LISTES = {
  aTrier: 100,
  bugs: 101,
  demandes: 102,
  support: 103,
  incidents: 104,
  idees: 105,
  enCours: 106,
  termine: 107,
  comptaEntrees: 110,
  coffreEntrees: 120,
  juridiqueATrier: 140,
  supportLeaEntrees: 150,
  marketingIdees: 160,
} as const;

/** Tous les outils de Tamis, pour une délégation complète (V1 à V3). */
export const OUTILS_DELEGATION = [
  "get_task",
  "list_lists",
  "list_labels",
  "list_priorities",
  "search_tasks",
  "propose_triage",
  "apply_triage",
  "propose_merge",
  "propose_move_board",
];

interface CarteExistante {
  readonly cle: string;
  readonly id: number;
  readonly liste: number;
  readonly titre: string;
  readonly description: string;
  readonly etiquettes: readonly string[];
  readonly priorite: string;
}

/** Cartes déjà rangées dans le board Produit : les doublons du jeu de démo y renvoient. */
export const CARTES_EXISTANTES: readonly CarteExistante[] = [
  { cle: "E01", id: 1001, liste: 101, titre: "Le paiement échoue sur iPhone avec Safari", description: "Le bouton Payer tourne sans fin sur Safari iOS, aucun prélèvement n'est fait.", etiquettes: ["Bug", "Paiement", "Mobile"], priorite: "Haute" },
  { cle: "E02", id: 1002, liste: 101, titre: "Export CSV : accents illisibles dans Excel", description: "Les caractères accentués deviennent des symboles quand on ouvre l'export CSV dans Excel.", etiquettes: ["Bug", "Export"], priorite: "Normale" },
  { cle: "E03", id: 1003, liste: 101, titre: "Notifications push non reçues sur Android 14", description: "Aucune notification push depuis la mise à jour Android 14.", etiquettes: ["Bug", "Notifications", "Mobile"], priorite: "Haute" },
  { cle: "E04", id: 1004, liste: 102, titre: "Mode sombre pour l'application web", description: "Proposer un thème sombre dans les préférences d'affichage.", etiquettes: ["Demande", "UX", "Web"], priorite: "Normale" },
  { cle: "E05", id: 1005, liste: 102, titre: "Connexion avec un compte Google (SSO)", description: "Se connecter avec Google sans créer de mot de passe.", etiquettes: ["Demande", "Compte", "Intégration"], priorite: "Normale" },
  { cle: "E06", id: 1006, liste: 104, titre: "Lenteurs du tableau de bord le lundi matin", description: "Temps de chargement supérieur à 10 secondes chaque lundi entre 8 h et 10 h.", etiquettes: ["Incident", "Performance"], priorite: "Haute" },
  { cle: "E07", id: 1007, liste: 101, titre: "Lien de réinitialisation du mot de passe déjà expiré", description: "Le lien reçu par courriel indique « lien expiré » dès le premier clic.", etiquettes: ["Bug", "Compte"], priorite: "Haute" },
  { cle: "E08", id: 1008, liste: 102, titre: "Intégration Slack : publier les nouvelles cartes", description: "Poster automatiquement les nouvelles cartes d'un board dans un canal Slack.", etiquettes: ["Demande", "Intégration"], priorite: "Normale" },
  { cle: "E09", id: 1009, liste: 103, titre: "Comment inviter un membre sur un board ?", description: "Question d'un client sur l'invitation de collaborateurs.", etiquettes: ["Documentation"], priorite: "Basse" },
  { cle: "E10", id: 1010, liste: 101, titre: "La recherche ne trouve pas les cartes archivées", description: "Une carte archivée n'apparaît jamais dans les résultats de recherche.", etiquettes: ["Bug", "Recherche"], priorite: "Normale" },
  { cle: "E11", id: 1011, liste: 102, titre: "Exporter un board en PDF", description: "Pouvoir imprimer ou partager un board sous forme de PDF.", etiquettes: ["Demande", "Export"], priorite: "Normale" },
  { cle: "E12", id: 1012, liste: 101, titre: "Double prélèvement au renouvellement de l'abonnement", description: "Des clients sont débités deux fois lors du renouvellement annuel.", etiquettes: ["Bug", "Paiement", "Facturation"], priorite: "Urgente" },
  { cle: "E13", id: 1013, liste: 104, titre: "Erreur 502 à la connexion", description: "La page de connexion renvoie une erreur 502 par intermittence.", etiquettes: ["Incident", "Compte"], priorite: "Urgente" },
  { cle: "E14", id: 1014, liste: 101, titre: "Les pièces jointes de plus de 10 Mo ne s'envoient pas", description: "L'envoi d'une pièce jointe volumineuse échoue sans message.", etiquettes: ["Bug", "Web"], priorite: "Normale" },
  { cle: "E15", id: 1015, liste: 102, titre: "Dupliquer une carte avec sa checklist", description: "Copier une carte modèle en gardant sa checklist.", etiquettes: ["Demande", "UX"], priorite: "Basse" },
  { cle: "E16", id: 1016, liste: 101, titre: "Le glisser-déposer ne marche pas sur tablette", description: "Impossible de déplacer une carte au doigt sur iPad.", etiquettes: ["Bug", "Mobile", "UX"], priorite: "Normale" },
  { cle: "E17", id: 1017, liste: 103, titre: "Où télécharger mes factures ?", description: "Question récurrente sur l'accès aux factures du compte.", etiquettes: ["Facturation", "Documentation"], priorite: "Basse" },
  { cle: "E18", id: 1018, liste: 102, titre: "Rappel par courriel la veille d'une échéance", description: "Recevoir un rappel la veille de la date d'échéance d'une carte.", etiquettes: ["Demande", "Notifications"], priorite: "Normale" },
  { cle: "E19", id: 1019, liste: 101, titre: "Dates d'échéance décalées d'un jour", description: "Les échéances s'affichent la veille pour les utilisateurs hors de France (fuseau horaire).", etiquettes: ["Bug", "Données"], priorite: "Haute" },
  { cle: "E20", id: 1020, liste: 106, titre: "Refonte de l'écran d'accueil", description: "Nouvelle page d'accueil avec les cartes du jour.", etiquettes: ["UX"], priorite: "Normale" },
];

export interface MondeDemo {
  readonly orqea: OrqeaSimule;
  /** Id d'une carte existante à partir de sa clé (E01…). */
  readonly idsExistants: ReadonlyMap<string, number>;
  /** Carte de Léa, copie conforme de E01, dans un board que Paul ne voit pas. */
  readonly carteDeLea: number;
  /** Carte du board chiffré de Paul. */
  readonly carteChiffree: number;
}

export function creerMondeDemo(maintenant: () => Date = () => new Date("2026-12-10T09:00:00Z")): MondeDemo {
  const o = new OrqeaSimule();
  o.maintenant = maintenant;
  o.ajouterUtilisateur(A.id, A.nom);
  o.ajouterUtilisateur(B.id, B.nom);

  o.ajouterBoard({ id: BOARDS.produit, titre: "Produit", proprietaireId: A.id });
  o.ajouterBoard({ id: BOARDS.compta, titre: "Compta", proprietaireId: A.id });
  o.ajouterBoard({ id: BOARDS.coffre, titre: "Coffre RH", proprietaireId: A.id, chiffre: true });
  o.ajouterBoard({ id: BOARDS.juridique, titre: "Juridique", proprietaireId: B.id });
  o.ajouterBoard({ id: BOARDS.supportLea, titre: "Support Léa", proprietaireId: B.id });
  o.ajouterBoard({ id: BOARDS.marketing, titre: "Marketing", proprietaireId: B.id, membres: [A.id] });

  const listes: [number, number, string][] = [
    [100, 10, "À trier"], [101, 10, "Bugs"], [102, 10, "Demandes"], [103, 10, "Support"],
    [104, 10, "Incidents"], [105, 10, "Idées"], [106, 10, "En cours"], [107, 10, "Terminé"],
    [110, 11, "Entrées"], [111, 11, "Factures fournisseurs"], [112, 11, "Factures clients"],
    [113, 11, "Notes de frais"], [114, 11, "Réglé"],
    [120, 12, "Entrées"], [121, 12, "Dossiers"],
    [140, 20, "À trier"], [141, 20, "Contrats"], [142, 20, "Litiges"],
    [150, 21, "Entrées"], [151, 21, "Traité"],
    [160, 30, "Idées"], [161, 30, "Campagnes"], [162, 30, "Publié"],
  ];
  const positions = new Map<number, number>();
  for (const [id, board, titre] of listes) {
    const position = (positions.get(board) ?? 0) + 1;
    positions.set(board, position);
    o.ajouterListe(id, board, titre, position);
  }

  const etiquettes: [number, number, string][] = [
    [201, 10, "Bug"], [202, 10, "Paiement"], [203, 10, "Mobile"], [204, 10, "Web"], [205, 10, "Performance"],
    [206, 10, "Sécurité"], [207, 10, "Compte"], [208, 10, "Notifications"], [209, 10, "Export"],
    [210, 10, "Documentation"], [211, 10, "UX"], [212, 10, "Intégration"], [213, 10, "Facturation"],
    [214, 10, "Données"], [215, 10, "Demande"], [216, 10, "Incident"], [217, 10, "Accessibilité"],
    [218, 10, "Recherche"],
    [220, 11, "Facture"], [221, 11, "Fournisseur"], [222, 11, "Client"], [223, 11, "Note de frais"],
    [224, 11, "TVA"], [225, 11, "Relance"],
    [230, 12, "Confidentiel"],
    [240, 20, "Urgent"], [241, 20, "Contrat"], [242, 20, "RGPD"], [243, 20, "Admin"],
    [250, 21, "Bug"], [251, 21, "Question"],
    [260, 30, "Campagne"], [261, 30, "Réseaux sociaux"],
  ];
  for (const [id, board, titre] of etiquettes) o.ajouterEtiquette(id, board, titre);

  const priorites: [number, number, string, number][] = [
    [301, 10, "Urgente", 1], [302, 10, "Haute", 2], [303, 10, "Normale", 3], [304, 10, "Basse", 4],
    [310, 11, "Haute", 1], [311, 11, "Normale", 2], [312, 11, "Basse", 3],
    [315, 12, "Normale", 1],
    [320, 20, "Critique", 1], [321, 20, "Normale", 2],
    [330, 21, "Haute", 1], [331, 21, "Basse", 2],
    [340, 30, "Haute", 1], [341, 30, "Normale", 2],
  ];
  for (const [id, board, titre, rang] of priorites) o.ajouterPriorite(id, board, titre, rang);

  const humain = (userId: number): EventActor => ({ type: "user", userId });
  const ids = new Map<string, number>();
  for (const c of CARTES_EXISTANTES) {
    o.creerCarte({
      id: c.id,
      listId: c.liste,
      titre: c.titre,
      description: c.description,
      source: "manual",
      acteur: humain(A.id),
      etiquetteIds: c.etiquettes.map((t) => idEtiquette(o, BOARDS.produit, t)),
      prioriteId: idPriorite(o, BOARDS.produit, c.priorite),
    });
    ids.set(c.cle, c.id);
  }

  // Une copie conforme de E01 chez Léa : la recherche de doublons de Paul ne doit jamais la rendre.
  const deLea = o.creerCarte({
    id: 2001,
    listId: LISTES.juridiqueATrier,
    titre: "Le paiement échoue sur iPhone avec Safari",
    description: "Le bouton Payer tourne sans fin sur Safari iOS, aucun prélèvement n'est fait.",
    source: "form",
    acteur: humain(B.id),
  });
  o.creerCarte({ id: 2101, listId: LISTES.supportLeaEntrees, titre: "Bug paiement iPhone Safari", source: "bug_report", acteur: humain(B.id) });
  o.creerCarte({ id: 1101, listId: LISTES.comptaEntrees, titre: "Facture fournisseur OVH novembre", source: "form", acteur: humain(A.id) });
  const chiffree = o.creerCarte({ id: 3001, listId: LISTES.coffreEntrees, titre: "Dossier salarié confidentiel", source: "manual", acteur: humain(A.id) });
  // Les événements de la mise en place ne concernent pas les tests.
  o.evenements.length = 0;

  return { orqea: o, idsExistants: ids, carteDeLea: deLea.carte.id, carteChiffree: chiffree.carte.id };
}

export function idEtiquette(o: OrqeaSimule, boardId: number, titre: string): number {
  const e = [...o.etiquettes.values()].find((x) => x.boardId === boardId && x.titre === titre);
  if (!e) throw new Error(`Étiquette inconnue : ${titre}`);
  return e.id;
}

export function idPriorite(o: OrqeaSimule, boardId: number, titre: string): number {
  const p = [...o.priorites.values()].find((x) => x.boardId === boardId && x.titre === titre);
  if (!p) throw new Error(`Priorité inconnue : ${titre}`);
  return p.id;
}

export function idListe(o: OrqeaSimule, boardId: number, titre: string): number {
  const l = [...o.listes.values()].find((x) => x.boardId === boardId && x.titre === titre);
  if (!l) throw new Error(`Liste inconnue : ${titre}`);
  return l.id;
}

export function idBoard(o: OrqeaSimule, titre: string): number {
  const b = [...o.boards.values()].find((x) => x.titre === titre);
  if (!b) throw new Error(`Board inconnu : ${titre}`);
  return b.id;
}

/** Délégation Tamis de Paul sur la liste « À trier » du board Produit. */
export function delegationTamis(
  o: OrqeaSimule,
  d: {
    id?: string;
    userId?: number;
    allowedWrites?: string[];
    options?: Record<string, string | number | boolean>;
    boardIds?: number[];
    listId?: number;
    tools?: string[];
    createdAt?: string;
  } = {},
): DelegationSim {
  return o.creerDelegation({
    id: d.id ?? "del_paul_produit",
    userId: d.userId ?? A.id,
    agentId: "tamis",
    boardIds: d.boardIds ?? [BOARDS.produit, BOARDS.compta, BOARDS.marketing],
    listId: d.listId ?? LISTES.aTrier,
    tools: d.tools ?? OUTILS_DELEGATION,
    allowedWrites: d.allowedWrites ?? [],
    ...(d.options ? { options: d.options } : {}),
    ...(d.createdAt ? { createdAt: d.createdAt } : {}),
  });
}
