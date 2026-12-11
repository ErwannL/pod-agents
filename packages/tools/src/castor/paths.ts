/**
 * Chemins et branches : normalisation, chemins protégés évidents, branches `agent/*`.
 *
 * C'est une défense en profondeur : Orqea revérifie tout (chemins listés dans
 * `.orqea/protected-paths`, 422 `PROTECTED_PATH`). Le Pod refuse localement ce qui est
 * évidemment interdit, avant même d'appeler Orqea.
 */

export type NormalizedPath = { ok: true; path: string } | { ok: false; reason: string };

const MAX_PATH_LENGTH = 512;

/**
 * Normalise un chemin relatif au dépôt. Refuse les chemins absolus, les remontées (`..`),
 * les antislashs, les caractères de contrôle et les chemins vides.
 */
export function normalizeRepoPath(input: string, options: { allowRoot?: boolean } = {}): NormalizedPath {
  if (typeof input !== "string") return { ok: false, reason: "chemin absent" };
  const raw = input.normalize("NFC").trim();
  if (raw.length > MAX_PATH_LENGTH) return { ok: false, reason: "chemin trop long" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: "caractère de contrôle dans le chemin" };
  if (raw.includes("\\")) return { ok: false, reason: "antislash interdit dans un chemin" };
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw) || raw.startsWith("~")) {
    return { ok: false, reason: "chemin absolu interdit : donnez un chemin relatif à la racine du dépôt" };
  }
  const segments: string[] = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return { ok: false, reason: "remontée « .. » interdite" };
    segments.push(segment);
  }
  if (segments.length === 0) {
    return options.allowRoot ? { ok: true, path: "" } : { ok: false, reason: "chemin vide" };
  }
  return { ok: true, path: segments.join("/") };
}

/**
 * Motifs protégés évidents, vérifiés par le Pod sans attendre Orqea.
 * Comparaison insensible à la casse (systèmes de fichiers insensibles à la casse).
 */
export const LOCAL_PROTECTED_PATTERNS: readonly string[] = [
  // Secrets
  "**/.env",
  "**/.env.*",
  "**/.envrc",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/*.jks",
  "**/*.keystore",
  "**/id_rsa*",
  "**/id_dsa*",
  "**/id_ecdsa*",
  "**/id_ed25519*",
  "**/.npmrc",
  "**/.pypirc",
  "**/.netrc",
  "**/.git-credentials",
  "**/secrets/**",
  // Le fichier de règles lui-même
  ".orqea/protected-paths",
  // Interne à git
  ".git/**",
  "**/.git/**",
  // Infrastructure d'exécution (un workflow modifié s'exécute avec les secrets du dépôt)
  ".github/workflows/**",
];

/** Motifs dont la simple lecture est refusée (secrets : ils ne doivent pas partir vers le modèle). */
export const LOCAL_UNREADABLE_PATTERNS: readonly string[] = LOCAL_PROTECTED_PATTERNS.filter(
  (pattern) =>
    pattern !== ".orqea/protected-paths" && pattern !== ".github/workflows/**" && !pattern.includes(".git/"),
);

const globCache = new Map<string, RegExp>();

/**
 * Convertit un motif glob simple en expression régulière.
 * `**` traverse les dossiers, `*` et `?` restent dans un segment. Un motif sans `/`
 * s'applique à n'importe quelle profondeur (comme `.gitignore`).
 */
export function globToRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  let glob = pattern.trim();
  if (glob.startsWith("/")) glob = glob.slice(1);
  else if (!glob.includes("/")) glob = `**/${glob}`;
  if (glob.endsWith("/")) glob = `${glob}**`;
  let source = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i] as string;
    if (char === "*") {
      if (glob[i + 1] === "*") {
        const followedBySlash = glob[i + 2] === "/";
        source += followedBySlash ? "(?:.*/)?" : ".*";
        i += followedBySlash ? 2 : 1;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const regexp = new RegExp(`^${source}$`, "i");
  globCache.set(pattern, regexp);
  return regexp;
}

export function matchesAny(path: string, patterns: readonly string[]): string | null {
  for (const pattern of patterns) {
    if (globToRegExp(pattern).test(path)) return pattern;
  }
  return null;
}

/** Vrai si le chemin (déjà normalisé) est protégé localement. */
export function isLocallyProtected(path: string): boolean {
  return matchesAny(path, LOCAL_PROTECTED_PATTERNS) !== null;
}

/**
 * Convertit le contenu de `.orqea/protected-paths` (syntaxe façon `.gitignore`) en motifs glob.
 * Ces règles ne peuvent que restreindre : elles s'ajoutent aux motifs locaux.
 */
export function protectedRulesToGlobs(rules: string): string[] {
  const globs: string[] = [];
  for (const rawLine of rules.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    const directory = line.endsWith("/");
    let glob = directory ? line.slice(0, -1) : line;
    const anchored = glob.startsWith("/") || glob.includes("/");
    if (glob.startsWith("/")) glob = glob.slice(1);
    if (glob === "") continue;
    const base = anchored ? `/${glob}` : `**/${glob}`;
    globs.push(base, `${base}/**`);
  }
  return globs;
}

/** Vrai si le chemin est protégé localement ou par les règles du dépôt déjà lues. */
export function isProtectedPath(path: string, repoRules: readonly string[] = []): boolean {
  return isLocallyProtected(path) || matchesAny(path, repoRules) !== null;
}

/** Vrai si le chemin (déjà normalisé) ne doit même pas être lu (secret évident). */
export function isLocallyUnreadable(path: string): boolean {
  return matchesAny(path, LOCAL_UNREADABLE_PATTERNS) !== null;
}

const AGENT_BRANCH = /^agent\/[A-Za-z0-9][A-Za-z0-9._\-/]{0,199}$/;

/**
 * Vrai si la branche est une branche d'agent : `agent/…`, sans `..`, sans segment vide,
 * et différente de la branche par défaut.
 */
export function isAgentBranch(branch: unknown, defaultBranch?: string): branch is string {
  if (typeof branch !== "string") return false;
  if (!AGENT_BRANCH.test(branch)) return false;
  if (branch.includes("..") || branch.includes("//") || branch.endsWith("/") || branch.endsWith(".lock")) return false;
  if (defaultBranch !== undefined && branch === defaultBranch) return false;
  return true;
}
