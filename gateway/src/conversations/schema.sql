-- Base propre au Pod (MySQL 8) : conversations des agents.
-- Cahier : stockage dans une base du Pod (remplaçable), conservation 90 jours, effacement avec le
-- compte Orqea (`DELETE /users/:id/data`, appelé par `privacy/accountErasure.js`).
--
-- SEC-06 : `user_id` est porté par CHAQUE ligne (dénormalisé dans pod_messages) et toute requête
-- du Pod filtre par `user_id`. Aucun jeton, aucune clé n'est stocké ici.

CREATE TABLE IF NOT EXISTS `pod_conversations` (
  `id` CHAR(36) NOT NULL,
  `user_id` VARCHAR(64) NOT NULL,
  `agent_id` VARCHAR(32) NOT NULL,
  `title` VARCHAR(200) NOT NULL DEFAULT '',
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_pod_conv_user_agent` (`user_id`, `agent_id`, `updated_at`),
  KEY `idx_pod_conv_updated` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `pod_messages` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id` CHAR(36) NOT NULL,
  `user_id` VARCHAR(64) NOT NULL,
  `role` ENUM('user', 'assistant') NOT NULL,
  `text` MEDIUMTEXT NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_pod_msg_conv` (`conversation_id`, `id`),
  KEY `idx_pod_msg_user` (`user_id`),
  KEY `idx_pod_msg_created` (`created_at`),
  CONSTRAINT `fk_pod_msg_conv` FOREIGN KEY (`conversation_id`) REFERENCES `pod_conversations` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
