// agents/castor/agent.ts
import { loadCastorConfig } from "./config.js";
import { castorAgentConfig } from "./definition.js";
import { defineAgent } from "./socle.js";

export default defineAgent(castorAgentConfig(loadCastorConfig()));
