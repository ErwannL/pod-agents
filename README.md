# pod-agents

Monorepo des agents IA d'Orqea (le Pod) : Kéa, Écho, Maestro, Tamis et Castor, autour d'un socle commun
qui garantit qu'un agent ne voit jamais que les données de l'utilisateur pour qui il agit.

- Cahier des charges commun : [`docs/cahier-des-charges.md`](docs/cahier-des-charges.md)
- Cahiers spécifiques : [`docs/agents/`](docs/agents/)
- Mode d'emploi du socle (déclarer un agent, un outil, une route, une sonde ; valeurs par défaut) : [`docs/socle.md`](docs/socle.md)

| Agent | Dossier | Rôle |
| --- | --- | --- |
| Kéa | `agents/kea/` | Répond aux questions sur vos données |
| Écho | `agents/echo/` | Raconte ce qui s'est passé |
| Maestro | `agents/maestro/` | Organise le travail |
| Tamis | `agents/tamis/` | Trie ce qui arrive |
| Castor | `agents/castor/` | De la carte à la pull request |
