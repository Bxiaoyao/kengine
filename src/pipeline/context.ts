import type { Config } from "../config.js";
import type { Repository } from "../db/index.js";
import { createModelGateway } from "../models/index.js";
import { Telemetry } from "../telemetry.js";
import type { EngineContext } from "./engine.js";
import { loadDomainBlacklist } from "./feedback.js";
import { mergeDomainBlacklist } from "./filter.js";

export function createEngineContext(repo: Repository, config: Config, options: {
  telemetry?: Telemetry;
  skipEmbedding?: boolean;
  log?: EngineContext["log"];
  fetch?: typeof fetch;
} = {}): EngineContext {
  const telemetry = options.telemetry ?? new Telemetry();
  return {
    repo, config, telemetry, skipEmbedding: options.skipEmbedding,
    log: options.log ?? (() => undefined),
    models: createModelGateway(config, telemetry, { fetch: options.fetch }),
    blacklist: mergeDomainBlacklist(loadDomainBlacklist(config.domainBlacklistPath)),
  };
}
