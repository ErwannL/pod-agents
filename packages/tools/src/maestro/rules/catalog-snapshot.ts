/**
 * Copie du catalogue des règles d'Orqea (`GET /api/rules/catalog`), lu le 2026-12-10 en lecture
 * seule. Sert à décrire l'outil au modèle (description stable) et de secours si le catalogue
 * vivant ne peut pas être lu. La validation utilise le catalogue vivant dès qu'il est lisible.
 */
import type { RulesCatalog } from "./catalog.js";

export const RULES_CATALOG_SNAPSHOT: RulesCatalog = {
  "triggers": [
    {
      "type": "any_change",
      "fields": []
    },
    {
      "type": "card_created",
      "fields": []
    },
    {
      "type": "card_updated",
      "fields": []
    },
    {
      "type": "card_moved",
      "fields": [
        {
          "name": "list_id",
          "kind": "list",
          "optional": true
        }
      ]
    },
    {
      "type": "label_added",
      "fields": [
        {
          "name": "label_id",
          "kind": "label",
          "optional": true
        }
      ]
    },
    {
      "type": "label_removed",
      "fields": [
        {
          "name": "label_id",
          "kind": "label",
          "optional": true
        }
      ]
    },
    {
      "type": "member_assigned",
      "fields": [
        {
          "name": "user_id",
          "kind": "member",
          "optional": true
        }
      ]
    },
    {
      "type": "member_unassigned",
      "fields": [
        {
          "name": "user_id",
          "kind": "member",
          "optional": true
        }
      ]
    },
    {
      "type": "priority_changed",
      "fields": [
        {
          "name": "priority_id",
          "kind": "priority",
          "optional": true
        }
      ]
    },
    {
      "type": "dates_changed",
      "fields": []
    },
    {
      "type": "checklist_item_checked",
      "fields": []
    },
    {
      "type": "checklist_completed",
      "fields": []
    },
    {
      "type": "comment_added",
      "fields": []
    },
    {
      "type": "daily_check",
      "fields": []
    },
    {
      "type": "external_post_published",
      "fields": [
        {
          "name": "platform",
          "kind": "platform"
        },
        {
          "name": "account",
          "kind": "text",
          "optional": true
        },
        {
          "name": "title",
          "kind": "text",
          "optional": true
        },
        {
          "name": "match_mode",
          "kind": "matchMode",
          "optional": true
        },
        {
          "name": "card_id",
          "kind": "card",
          "optional": true
        }
      ]
    },
    {
      "type": "github_tag_published",
      "fields": [
        {
          "name": "repo",
          "kind": "githubRepo"
        },
        {
          "name": "label_id",
          "kind": "label"
        },
        {
          "name": "tag_prefix",
          "kind": "text",
          "optional": true
        }
      ]
    }
  ],
  "conditions": [
    {
      "type": "has_label",
      "fields": [
        {
          "name": "label_id",
          "kind": "label"
        }
      ],
      "readsText": null
    },
    {
      "type": "lacks_label",
      "fields": [
        {
          "name": "label_id",
          "kind": "label"
        }
      ],
      "readsText": null
    },
    {
      "type": "has_any_label",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_all_labels",
      "fields": [
        {
          "name": "label_ids",
          "kind": "labels"
        }
      ],
      "readsText": null
    },
    {
      "type": "list_is",
      "fields": [
        {
          "name": "list_id",
          "kind": "list"
        }
      ],
      "readsText": null
    },
    {
      "type": "moved_from_list",
      "fields": [
        {
          "name": "list_id",
          "kind": "list"
        }
      ],
      "readsText": null
    },
    {
      "type": "priority_is",
      "fields": [
        {
          "name": "priority_id",
          "kind": "priority"
        }
      ],
      "readsText": null
    },
    {
      "type": "has_priority",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_no_priority",
      "fields": [],
      "readsText": null
    },
    {
      "type": "assigned_to",
      "fields": [
        {
          "name": "user_id",
          "kind": "member"
        }
      ],
      "readsText": null
    },
    {
      "type": "has_assignee",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_no_assignee",
      "fields": [],
      "readsText": null
    },
    {
      "type": "assignee_count_gte",
      "fields": [
        {
          "name": "count",
          "kind": "number",
          "min": 1,
          "max": 50
        }
      ],
      "readsText": null
    },
    {
      "type": "title_contains",
      "fields": [
        {
          "name": "text",
          "kind": "text"
        }
      ],
      "readsText": "title"
    },
    {
      "type": "title_starts_with",
      "fields": [
        {
          "name": "text",
          "kind": "text"
        }
      ],
      "readsText": "title"
    },
    {
      "type": "title_equals",
      "fields": [
        {
          "name": "text",
          "kind": "text"
        }
      ],
      "readsText": "title"
    },
    {
      "type": "description_contains",
      "fields": [
        {
          "name": "text",
          "kind": "text"
        }
      ],
      "readsText": "description"
    },
    {
      "type": "has_description",
      "fields": [],
      "readsText": "description"
    },
    {
      "type": "complexity_is",
      "fields": [
        {
          "name": "complexity",
          "kind": "complexity"
        }
      ],
      "readsText": null
    },
    {
      "type": "has_complexity",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_due_date",
      "fields": [],
      "readsText": null
    },
    {
      "type": "due_within_days",
      "fields": [
        {
          "name": "days",
          "kind": "number",
          "min": 0,
          "max": 3650
        }
      ],
      "readsText": null
    },
    {
      "type": "is_overdue",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_start_date",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_started",
      "fields": [],
      "readsText": null
    },
    {
      "type": "has_checklist",
      "fields": [],
      "readsText": null
    },
    {
      "type": "checklist_complete",
      "fields": [],
      "readsText": null
    },
    {
      "type": "checklist_progress_gte",
      "fields": [
        {
          "name": "percent",
          "kind": "number",
          "min": 0,
          "max": 100
        }
      ],
      "readsText": null
    },
    {
      "type": "has_comments",
      "fields": [],
      "readsText": null
    },
    {
      "type": "comment_count_gte",
      "fields": [
        {
          "name": "count",
          "kind": "number",
          "min": 1,
          "max": 1000
        }
      ],
      "readsText": null
    },
    {
      "type": "has_agent",
      "fields": [],
      "readsText": null
    },
    {
      "type": "agent_is",
      "fields": [
        {
          "name": "agent_id",
          "kind": "agent"
        }
      ],
      "readsText": null
    },
    {
      "type": "actor_is",
      "fields": [
        {
          "name": "user_id",
          "kind": "member"
        }
      ],
      "readsText": null
    }
  ],
  "forbiddenActions": [
    "delete"
  ],
  "outbound": {
    "actions": [
      {
        "type": "notify_email",
        "channel": "email"
      },
      {
        "type": "notify_discord",
        "channel": "discord_webhook"
      },
      {
        "type": "notify_slack",
        "channel": "slack_webhook"
      },
      {
        "type": "call_webhook",
        "channel": "webhook"
      }
    ],
    "variables": [
      "card.title",
      "card.url",
      "list.name",
      "board.name",
      "actor.name",
      "card.due"
    ]
  },
  "complexities": [
    "light",
    "medium",
    "high"
  ],
  "limits": {
    "maxRulesPerBoard": 40,
    "maxConditionGroups": 6,
    "maxConditions": 8,
    "maxActions": 10
  }
};
