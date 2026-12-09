export const schemaV1 = `
  CREATE TABLE topics (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE,
    domain_type TEXT NOT NULL CHECK(domain_type IN ('OPEN_TECH', 'HIGH_NOISE_OPS', 'CREATIVE_WORKFLOW')),
    user_background TEXT,
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE curriculum_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    topic_id TEXT NOT NULL REFERENCES topics(id),
    code TEXT NOT NULL,
    stage TEXT NOT NULL CHECK(stage IN ('L1', 'L2', 'L3', 'L4')),
    title TEXT NOT NULL,
    deliverable TEXT NOT NULL,
    prerequisite_ids TEXT NOT NULL DEFAULT '[]',
    search_hints TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('locked', 'active', 'mastered')),
    order_index INTEGER NOT NULL,
    UNIQUE(topic_id, code),
    UNIQUE(id, topic_id)
  );

  CREATE TABLE pipeline_runs (
    id TEXT PRIMARY KEY NOT NULL,
    topic_id TEXT NOT NULL REFERENCES topics(id),
    node_id TEXT,
    total_fetched INTEGER,
    total_passed INTEGER,
    search_api_calls INTEGER,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    estimated_cost_cny REAL,
    duration_ms INTEGER,
    api_calls_json TEXT NOT NULL DEFAULT '[]',
    stage_timings_json TEXT NOT NULL DEFAULT '{}',
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at DATETIME,
    UNIQUE(id, node_id),
    FOREIGN KEY(node_id, topic_id) REFERENCES curriculum_nodes(id, topic_id)
  );

  CREATE TABLE raw_documents (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    canonical_url TEXT UNIQUE NOT NULL,
    simhash TEXT,
    title TEXT,
    source_adapter TEXT,
    published_at TEXT,
    raw_markdown TEXT,
    funnel_status TEXT CHECK(funnel_status IN (
      'PASSED', 'FETCH_FAILED', 'REJECT_L0_SPAM', 'REJECT_L1_DUPLICATE',
      'REJECT_L2_SIMILAR', 'REJECT_L3_LOW_DELTA', 'PROCESSING_FAILED', 'EXTRACTION_FAILED'
    )),
    reject_reason TEXT,
    folded_into_item_id TEXT REFERENCES knowledge_items(id),
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY(run_id, node_id) REFERENCES pipeline_runs(id, node_id)
  );

  CREATE TABLE knowledge_items (
    id TEXT PRIMARY KEY NOT NULL,
    topic_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    raw_doc_id TEXT NOT NULL UNIQUE REFERENCES raw_documents(id),
    raw_attempt_id INTEGER NOT NULL,
    item_type TEXT NOT NULL CHECK(item_type IN ('TUTORIAL', 'BLOG', 'CASE_STUDY')),
    title TEXT NOT NULL,
    source_url TEXT NOT NULL,
    related_urls TEXT NOT NULL DEFAULT '[]',
    scores_json TEXT NOT NULL,
    knowledge_delta TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    one_line_summary TEXT NOT NULL,
    evidence_quotes_json TEXT NOT NULL DEFAULT '[]',
    embedding_json TEXT,
    embedding_identity TEXT,
    user_rating TEXT NOT NULL DEFAULT 'unrated' CHECK(user_rating IN ('unrated', 'useful', 'meh', 'trash')),
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK((embedding_json IS NULL) = (embedding_identity IS NULL)),
    FOREIGN KEY(node_id, topic_id) REFERENCES curriculum_nodes(id, topic_id),
    FOREIGN KEY(raw_attempt_id, raw_doc_id, node_id) REFERENCES raw_document_attempts(id, raw_doc_id, node_id)
  );

  CREATE TABLE known_claims (
    id TEXT PRIMARY KEY NOT NULL,
    node_id TEXT NOT NULL REFERENCES curriculum_nodes(id),
    claim_text TEXT NOT NULL,
    source_item_id TEXT REFERENCES knowledge_items(id),
    confirmed_by_user BOOLEAN NOT NULL DEFAULT 0 CHECK(confirmed_by_user IN (0, 1)),
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    confirmed_at DATETIME,
    UNIQUE(source_item_id, claim_text)
  );

  CREATE TABLE search_frontiers (
    id TEXT PRIMARY KEY NOT NULL,
    node_id TEXT NOT NULL REFERENCES curriculum_nodes(id),
    run_id TEXT,
    query_text TEXT NOT NULL,
    query_hash TEXT NOT NULL,
    intent_type TEXT NOT NULL CHECK(intent_type IN ('TUTORIAL', 'BLOG', 'CASE_STUDY')),
    adapter_name TEXT NOT NULL,
    results_fetched INTEGER NOT NULL DEFAULT 0,
    results_passed INTEGER NOT NULL DEFAULT 0,
    executed_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY(run_id, node_id) REFERENCES pipeline_runs(id, node_id)
  );

  CREATE TABLE raw_document_attempts (
    id INTEGER PRIMARY KEY,
    raw_doc_id TEXT NOT NULL REFERENCES raw_documents(id),
    run_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    is_original INTEGER NOT NULL CHECK(is_original IN (0, 1)),
    is_duplicate INTEGER NOT NULL CHECK(is_duplicate IN (0, 1)),
    simhash TEXT,
    title TEXT,
    source_adapter TEXT,
    published_at TEXT,
    raw_markdown TEXT,
    funnel_status TEXT CHECK(funnel_status IN (
      'PASSED', 'FETCH_FAILED', 'REJECT_L0_SPAM', 'REJECT_L1_DUPLICATE',
      'REJECT_L2_SIMILAR', 'REJECT_L3_LOW_DELTA', 'PROCESSING_FAILED', 'EXTRACTION_FAILED'
    )),
    reject_reason TEXT,
    folded_into_item_id TEXT REFERENCES knowledge_items(id),
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(id, run_id, raw_doc_id),
    UNIQUE(id, raw_doc_id, node_id),
    FOREIGN KEY(run_id, node_id) REFERENCES pipeline_runs(id, node_id)
  );

  CREATE TABLE dead_letter (
    id INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES pipeline_runs(id),
    raw_doc_id TEXT REFERENCES raw_documents(id),
    raw_attempt_id INTEGER,
    stage TEXT NOT NULL,
    error TEXT NOT NULL,
    response_text TEXT,
    attempts INTEGER NOT NULL DEFAULT 1 CHECK(attempts >= 1),
    created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK(raw_attempt_id IS NULL OR raw_doc_id IS NOT NULL),
    FOREIGN KEY(raw_attempt_id, run_id, raw_doc_id) REFERENCES raw_document_attempts(id, run_id, raw_doc_id)
  );

  CREATE INDEX nodes_topic_order_idx ON curriculum_nodes(topic_id, order_index);
  CREATE INDEX raw_documents_run_idx ON raw_documents(run_id);
  CREATE INDEX raw_document_attempts_run_idx ON raw_document_attempts(run_id, id);
  CREATE INDEX raw_document_attempts_document_idx ON raw_document_attempts(raw_doc_id, id) WHERE is_duplicate = 0;
  CREATE UNIQUE INDEX raw_document_attempts_original_idx ON raw_document_attempts(raw_doc_id) WHERE is_original = 1;
  CREATE INDEX knowledge_items_topic_idx ON knowledge_items(topic_id, embedding_identity);
  CREATE INDEX knowledge_items_node_idx ON knowledge_items(node_id);
  CREATE INDEX known_claims_node_idx ON known_claims(node_id, confirmed_by_user, confirmed_at);
  CREATE INDEX search_frontiers_node_idx ON search_frontiers(node_id, executed_at);
  CREATE INDEX dead_letter_run_idx ON dead_letter(run_id, id);
`;

export const schemaV2 = `
  ALTER TABLE topics ADD COLUMN anchors_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE curriculum_nodes ADD COLUMN archived_at DATETIME;
`;

export const schemaV3 = `
  ALTER TABLE search_frontiers ADD COLUMN failure_reason TEXT;
`;

export const schemaV4 = `
  ALTER TABLE pipeline_runs ADD COLUMN notices_json TEXT NOT NULL DEFAULT '[]';
`;
