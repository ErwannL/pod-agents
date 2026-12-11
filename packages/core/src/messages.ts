// Messages dits à l'utilisateur par le socle (arrêts, erreurs). Vouvoiement en français.
// Les libellés de l'interface du panneau restent dans les 23 catalogues d'Orqea ; ceux-ci sont
// insérés dans la réponse elle-même, en français ou en anglais selon la langue de l'utilisateur.

export type SystemMessageKey =
  | "max_iterations"
  | "token_budget"
  | "time_budget"
  | "refusal"
  | "output_truncated"
  | "model_unavailable"
  | "orqea_unavailable"
  | "unauthorized"
  | "quota_exceeded"
  | "agent_daily_limit"
  | "agent_disabled"
  | "internal";

const FR: Record<SystemMessageKey, string> = {
  max_iterations:
    "Je m'arrête ici : j'ai atteint le nombre maximal d'étapes pour une seule question. Précisez votre demande (un board, une période) et je reprendrai.",
  token_budget:
    "Je m'arrête ici : cette question dépasse le volume de calcul autorisé pour une réponse. Précisez votre demande pour que je puisse y répondre.",
  time_budget: "Je m'arrête ici : la réponse prend trop de temps. Réessayez, ou précisez votre demande.",
  refusal: "Je ne peux pas répondre à cette demande.",
  output_truncated: "Ma réponse a été coupée parce qu'elle était trop longue. Précisez votre demande pour une réponse plus courte.",
  model_unavailable: "Le service d'IA est momentanément indisponible. Réessayez dans un instant.",
  orqea_unavailable: "Orqea ne répond pas pour le moment. Réessayez dans un instant.",
  unauthorized: "Votre session a expiré. Rechargez la page pour vous reconnecter.",
  quota_exceeded: "Vous avez atteint le quota IA de votre offre. Consultez les offres pour l'augmenter.",
  agent_daily_limit: "Vous avez atteint le nombre de messages autorisés aujourd'hui pour cet agent. Réessayez demain.",
  agent_disabled: "Cet agent est momentanément désactivé.",
  internal: "Une erreur inattendue s'est produite. Réessayez.",
};

const EN: Record<SystemMessageKey, string> = {
  max_iterations:
    "I'm stopping here: I reached the maximum number of steps for a single question. Narrow your request (a board, a period) and I'll continue.",
  token_budget: "I'm stopping here: this question exceeds the computation allowed for one answer. Please narrow it down.",
  time_budget: "I'm stopping here: the answer is taking too long. Try again, or narrow your request.",
  refusal: "I can't help with this request.",
  output_truncated: "My answer was cut off because it was too long. Narrow your request for a shorter answer.",
  model_unavailable: "The AI service is temporarily unavailable. Please try again in a moment.",
  orqea_unavailable: "Orqea is not responding right now. Please try again in a moment.",
  unauthorized: "Your session has expired. Reload the page to sign in again.",
  quota_exceeded: "You have reached your plan's AI quota. See the plans to increase it.",
  agent_daily_limit: "You have reached today's message limit for this agent. Try again tomorrow.",
  agent_disabled: "This agent is temporarily disabled.",
  internal: "Something went wrong. Please try again.",
};

/** Français pour `fr`, anglais pour toute autre langue (les 23 catalogues restent côté front). */
export function systemMessage(key: SystemMessageKey, locale: string): string {
  return (locale === "fr" ? FR : EN)[key];
}
