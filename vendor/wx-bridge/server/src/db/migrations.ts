/** 按顺序执行的迁移脚本；下标 + 1 即 PRAGMA user_version。只能追加，不能修改已发布条目。 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    adapter TEXT NOT NULL CHECK (adapter IN ('mock', 'sidecar')),
    adapter_config TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'paused', 'risk_paused')),
    wxid TEXT,
    nickname TEXT,
    profile TEXT NOT NULL DEFAULT 'cautious' CHECK (profile IN ('cautious', 'balanced', 'custom')),
    limits_json TEXT,
    warmup_started_at INTEGER,
    risk_strikes INTEGER NOT NULL DEFAULT 0,
    risk_reason TEXT,
    risk_until INTEGER,
    last_risk_at INTEGER,
    pace_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE contacts (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    remark TEXT,
    kind TEXT NOT NULL DEFAULT 'private' CHECK (kind IN ('private', 'group')),
    member_count INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, id)
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    conversation_name TEXT,
    conversation_type TEXT NOT NULL DEFAULT 'private' CHECK (conversation_type IN ('private', 'group')),
    sender_id TEXT NOT NULL,
    sender_name TEXT,
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    kind TEXT NOT NULL DEFAULT 'text',
    content TEXT NOT NULL,
    external_id TEXT,
    is_self INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX idx_messages_external ON messages(account_id, external_id) WHERE external_id IS NOT NULL;
  CREATE INDEX idx_messages_conversation ON messages(account_id, conversation_id, created_at);
  CREATE INDEX idx_messages_created ON messages(created_at);

  CREATE TABLE rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    match_type TEXT NOT NULL CHECK (match_type IN ('exact', 'contains', 'prefix', 'regex', 'any')),
    pattern TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'private', 'group')),
    scope_ids TEXT NOT NULL DEFAULT '[]',
    reply_text TEXT NOT NULL,
    cooldown_sec INTEGER NOT NULL DEFAULT 300,
    max_per_day INTEGER NOT NULL DEFAULT 50,
    once_per_conversation INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE rule_hits (
    rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    hit_at INTEGER NOT NULL
  );
  CREATE INDEX idx_rule_hits_rule_conv ON rule_hits(rule_id, conversation_id, hit_at);
  CREATE INDEX idx_rule_hits_rule_time ON rule_hits(rule_id, hit_at);

  CREATE TABLE outbox (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text')),
    content TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('rule', 'api', 'dashboard', 'system')),
    priority INTEGER NOT NULL DEFAULT 5,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled', 'expired', 'blocked')),
    decision TEXT,
    reason TEXT,
    not_before INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    message_id TEXT,
    idempotency_key TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    sent_at INTEGER,
    sent_as_reply INTEGER
  );
  CREATE UNIQUE INDEX idx_outbox_idempotency ON outbox(account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX idx_outbox_due ON outbox(status, next_attempt_at);
  CREATE INDEX idx_outbox_sent ON outbox(account_id, status, sent_at);
  CREATE INDEX idx_outbox_conv ON outbox(account_id, conversation_id, created_at);
  CREATE INDEX idx_outbox_created ON outbox(account_id, created_at);

  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );

  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE webhook_deliveries (
    id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_status_code INTEGER,
    last_error TEXT,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    delivered_at INTEGER
  );
  CREATE INDEX idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id, created_at);

  CREATE TABLE risk_events (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'critical')),
    message TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_risk_events_account ON risk_events(account_id, created_at);

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  -- 一次性规则（oncePerConversation）的永久命中标记：与可滚动清理的 rule_hits 分离
  CREATE TABLE rule_once (
    rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (rule_id, conversation_id)
  );

  -- Webhook 重试调度持久化：进程重启后可恢复 pending 投递；next_attempt_at 为 NULL 表示已终态
  ALTER TABLE webhook_deliveries ADD COLUMN next_attempt_at INTEGER;
  CREATE INDEX idx_webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);
  `,
  `
  -- 自有用户目录：wxid 是稳定主键，昵称/备注只作显示缓存；由消息写入自动维护。
  CREATE TABLE users (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    wxid TEXT NOT NULL,
    nickname TEXT,
    is_self INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    last_message_at INTEGER,
    message_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, wxid)
  );
  CREATE INDEX idx_users_last_message ON users(account_id, last_message_at DESC);

  -- 从已有消息回填用户目录（迁移前已入库的数据不丢）。
  INSERT INTO users (account_id, wxid, nickname, is_self, first_seen_at, last_seen_at, last_message_at, message_count)
  SELECT m.account_id, m.sender_id,
    (SELECT m2.sender_name FROM messages m2
      WHERE m2.account_id = m.account_id AND m2.sender_id = m.sender_id
        AND m2.sender_name IS NOT NULL AND TRIM(m2.sender_name) <> ''
      ORDER BY m2.created_at DESC, m2.id DESC LIMIT 1),
    MAX(m.is_self), MIN(m.created_at), MAX(m.created_at), MAX(m.created_at), COUNT(*)
  FROM messages m
  GROUP BY m.account_id, m.sender_id;

  CREATE TRIGGER trg_messages_users_insert AFTER INSERT ON messages
  BEGIN
    INSERT INTO users (account_id, wxid, nickname, is_self, first_seen_at, last_seen_at, last_message_at, message_count)
    VALUES (
      NEW.account_id, NEW.sender_id, NULLIF(TRIM(NEW.sender_name), ''), NEW.is_self,
      NEW.created_at, NEW.created_at, NEW.created_at, 1
    )
    ON CONFLICT(account_id, wxid) DO UPDATE SET
      nickname = CASE
        WHEN excluded.last_message_at >= COALESCE(users.last_message_at, excluded.last_message_at)
          AND excluded.nickname IS NOT NULL THEN excluded.nickname
        ELSE users.nickname
      END,
      is_self = MAX(users.is_self, excluded.is_self),
      first_seen_at = MIN(users.first_seen_at, excluded.first_seen_at),
      last_seen_at = MAX(users.last_seen_at, excluded.last_seen_at),
      last_message_at = CASE
        WHEN users.last_message_at IS NULL OR excluded.last_message_at > users.last_message_at
          THEN excluded.last_message_at
        ELSE users.last_message_at
      END,
      message_count = users.message_count + 1;
  END;
  `,
  `
  -- v4：用户画像与用户级记忆。wxid 仍是唯一身份主键；画像字段只是附加缓存。
  ALTER TABLE users ADD COLUMN note TEXT;
  ALTER TABLE users ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE users ADD COLUMN profile_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE users ADD COLUMN updated_at INTEGER;

  CREATE TABLE user_memories (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    wxid TEXT NOT NULL,
    key TEXT,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'api' CHECK (source IN ('command', 'api', 'cli', 'system')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (account_id, wxid) REFERENCES users(account_id, wxid) ON DELETE CASCADE
  );
  CREATE INDEX idx_user_memories_user ON user_memories(account_id, wxid, updated_at DESC);
  CREATE UNIQUE INDEX idx_user_memories_key ON user_memories(account_id, wxid, key) WHERE key IS NOT NULL;
  `,
  `
  -- v5：OneBot v11 数字 ID（QQ 号/群号）映射；wxid / 群 ID 仍是业务主键。
  CREATE TABLE onebot_entities (
    onebot_id INTEGER PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('user', 'group')),
    entity_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (account_id, entity_type, entity_id)
  );
  CREATE INDEX idx_onebot_entities_lookup ON onebot_entities(account_id, entity_type, onebot_id);
  `,
  `
  -- v6：服务端 Agent 会话、工具调用轨迹与运行记录。
  CREATE TABLE agent_sessions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    conversation_type TEXT NOT NULL DEFAULT 'private' CHECK (conversation_type IN ('private', 'group')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (account_id, conversation_id)
  );

  CREATE TABLE agent_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content TEXT NOT NULL DEFAULT '',
    tool_calls_json TEXT,
    tool_call_id TEXT,
    name TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_agent_messages_session ON agent_messages(session_id, created_at);

  CREATE TABLE agent_runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    conversation_type TEXT NOT NULL DEFAULT 'private' CHECK (conversation_type IN ('private', 'group')),
    sender_id TEXT NOT NULL,
    sender_name TEXT,
    input TEXT NOT NULL,
    deliver INTEGER NOT NULL DEFAULT 0,
    message_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    reply TEXT,
    error TEXT,
    outbox_id TEXT,
    delivery_error TEXT,
    steps INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
  );
  CREATE INDEX idx_agent_runs_session ON agent_runs(session_id, created_at);
  CREATE INDEX idx_agent_runs_status ON agent_runs(status, created_at);
  `,
  `
  -- v7：outbox 支持 image/file 外发并保存本地媒体路径；重建表以扩展 kind CHECK 约束。
  CREATE TABLE outbox_v7 (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'image', 'file')),
    content TEXT NOT NULL,
    media_path TEXT,
    source TEXT NOT NULL CHECK (source IN ('rule', 'api', 'dashboard', 'system')),
    priority INTEGER NOT NULL DEFAULT 5,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled', 'expired', 'blocked')),
    decision TEXT,
    reason TEXT,
    not_before INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    message_id TEXT,
    idempotency_key TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    sent_at INTEGER,
    sent_as_reply INTEGER
  );
  INSERT INTO outbox_v7 (id, account_id, conversation_id, kind, content, media_path, source, priority, status, decision, reason,
                         not_before, next_attempt_at, attempts, last_error, message_id, idempotency_key, meta_json,
                         created_at, updated_at, sent_at, sent_as_reply)
  SELECT id, account_id, conversation_id, kind, content, NULL, source, priority, status, decision, reason,
         not_before, next_attempt_at, attempts, last_error, message_id, idempotency_key, meta_json,
         created_at, updated_at, sent_at, sent_as_reply
  FROM outbox;
  DROP TABLE outbox;
  ALTER TABLE outbox_v7 RENAME TO outbox;
  CREATE UNIQUE INDEX idx_outbox_idempotency ON outbox(account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX idx_outbox_due ON outbox(status, next_attempt_at);
  CREATE INDEX idx_outbox_sent ON outbox(account_id, status, sent_at);
  CREATE INDEX idx_outbox_conv ON outbox(account_id, conversation_id, created_at);
  CREATE INDEX idx_outbox_created ON outbox(account_id, created_at);
  `,
  `
  -- v8：消息表记录已发送媒体的本地路径，供管理端消息页预览出站图片。
  ALTER TABLE messages ADD COLUMN media_path TEXT;
  `,
  `
  -- v9：outbox 支持语音与视频外发（OneBot record/video 段）。
  CREATE TABLE outbox_v9 (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'image', 'file', 'voice', 'video')),
    content TEXT NOT NULL,
    media_path TEXT,
    source TEXT NOT NULL CHECK (source IN ('rule', 'api', 'dashboard', 'system')),
    priority INTEGER NOT NULL DEFAULT 5,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled', 'expired', 'blocked')),
    decision TEXT,
    reason TEXT,
    not_before INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    message_id TEXT,
    idempotency_key TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    sent_at INTEGER,
    sent_as_reply INTEGER
  );
  INSERT INTO outbox_v9 (id, account_id, conversation_id, kind, content, media_path, source, priority, status, decision, reason,
                         not_before, next_attempt_at, attempts, last_error, message_id, idempotency_key, meta_json,
                         created_at, updated_at, sent_at, sent_as_reply)
  SELECT id, account_id, conversation_id, kind, content, media_path, source, priority, status, decision, reason,
         not_before, next_attempt_at, attempts, last_error, message_id, idempotency_key, meta_json,
         created_at, updated_at, sent_at, sent_as_reply
  FROM outbox;
  DROP TABLE outbox;
  ALTER TABLE outbox_v9 RENAME TO outbox;
  CREATE UNIQUE INDEX idx_outbox_idempotency ON outbox(account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX idx_outbox_due ON outbox(status, next_attempt_at);
  CREATE INDEX idx_outbox_sent ON outbox(account_id, status, sent_at);
  CREATE INDEX idx_outbox_conv ON outbox(account_id, conversation_id, created_at);
  CREATE INDEX idx_outbox_created ON outbox(account_id, created_at);
  `,
  `
  -- v10：Agent 运行记录持久化本次附件消息 ID，供多轮图片上下文重放。
  ALTER TABLE agent_runs ADD COLUMN attachment_message_ids TEXT;
  `,
  `
  -- v11：合并历史重复的出站消息与自身回声（秒级时间戳误差窗口 30 秒；文本需内容一致，媒体按 kind 匹配）
  CREATE TEMP TABLE echo_links AS
  SELECT out_id, echo_id, external_id FROM (
    SELECT o.id AS out_id, e.id AS echo_id, e.external_id AS external_id,
           ROW_NUMBER() OVER (PARTITION BY o.id ORDER BY ABS(e.created_at - o.created_at), e.id) AS rn_o,
           ROW_NUMBER() OVER (PARTITION BY e.id ORDER BY ABS(e.created_at - o.created_at), o.id) AS rn_e
    FROM messages o
    JOIN messages e ON e.account_id = o.account_id
      AND e.conversation_id = o.conversation_id
      AND e.direction = 'in' AND e.is_self = 1 AND e.external_id IS NOT NULL
      AND e.kind = o.kind
      AND (o.kind <> 'text' OR e.content = o.content)
      AND ABS(e.created_at - o.created_at) <= 30000
    WHERE o.direction = 'out' AND o.external_id IS NULL
  ) WHERE rn_o = 1 AND rn_e = 1;
  DELETE FROM messages WHERE id IN (SELECT echo_id FROM echo_links);
  UPDATE messages SET external_id = (SELECT external_id FROM echo_links WHERE echo_links.out_id = messages.id)
  WHERE id IN (SELECT out_id FROM echo_links);
  UPDATE users SET message_count = (SELECT COUNT(*) FROM messages m WHERE m.account_id = users.account_id AND m.sender_id = users.wxid);
  DROP TABLE echo_links;
  `,
  `
  -- v12：表情包外发采用独立的 sticker kind（不落本地媒体 file，凭 sticker_id 经 sidecar 发送）。
  CREATE TABLE outbox_v12 (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'sticker', 'image', 'file', 'voice', 'video')),
    content TEXT NOT NULL DEFAULT '',
    media_path TEXT,
    source TEXT NOT NULL CHECK (source IN ('rule', 'api', 'dashboard', 'system')),
    priority INTEGER NOT NULL DEFAULT 5,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled', 'expired', 'blocked')),
    decision TEXT,
    reason TEXT,
    not_before INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    message_id TEXT,
    idempotency_key TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    sent_at INTEGER,
    sent_as_reply INTEGER
  );
  INSERT INTO outbox_v12 (id, account_id, conversation_id, kind, content, media_path, source, priority, status, decision, reason,
                         not_before, next_attempt_at, attempts, last_error, message_id, idempotency_key, meta_json,
                         created_at, updated_at, sent_at, sent_as_reply)
  SELECT id, account_id, conversation_id, kind, content, media_path, source, priority, status, decision, reason,
         not_before, next_attempt_at, attempts, last_error, message_id, idempotency_key, meta_json,
         created_at, updated_at, sent_at, sent_as_reply
  FROM outbox;
  DROP TABLE outbox;
  ALTER TABLE outbox_v12 RENAME TO outbox;
  CREATE UNIQUE INDEX idx_outbox_idempotency ON outbox(account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX idx_outbox_due ON outbox(status, next_attempt_at);
  CREATE INDEX idx_outbox_sent ON outbox(account_id, status, sent_at);
  CREATE INDEX idx_outbox_conv ON outbox(account_id, conversation_id, created_at);
  CREATE INDEX idx_outbox_created ON outbox(account_id, created_at);
  `,
  `
  -- v13：消息区分发送角色（Agent 外发单独标记 role=agent），并保存引用/文件/聊天记录等结构元数据。
  ALTER TABLE messages ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'agent', 'system'));
  ALTER TABLE messages ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
  UPDATE messages SET role = 'agent'
  WHERE id IN (
    SELECT message_id FROM outbox
    WHERE message_id IS NOT NULL AND json_extract(meta_json, '$.agent') IS NOT NULL
  );
  `,
  `
  -- v14：按会话/群聊单独覆盖自动回复策略（on/off；无记录继承全局默认），随账号级联删除。
  CREATE TABLE agent_reply_overrides (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('on', 'off')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, conversation_id)
  );
  CREATE INDEX idx_agent_reply_overrides_account ON agent_reply_overrides(account_id);
  `,
  `
  -- v15：新会话/新群聊首次出现时默认关闭自动回复（写入 off 覆盖）；已有会话与显式策略不受影响。
  CREATE TRIGGER trg_messages_new_conversation_reply_off
  AFTER INSERT ON messages
  WHEN NOT EXISTS (
    SELECT 1 FROM messages
    WHERE account_id = NEW.account_id AND conversation_id = NEW.conversation_id AND id <> NEW.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM agent_reply_overrides
    WHERE account_id = NEW.account_id AND conversation_id = NEW.conversation_id
  )
  BEGIN
    INSERT INTO agent_reply_overrides(account_id, conversation_id, mode, updated_at)
    VALUES (NEW.account_id, NEW.conversation_id, 'off', NEW.created_at);
  END;
  `,
  `
  -- v16：社交扩展动作审计/幂等（好友申请、联系人、群、朋友圈），以及好友申请本地拒绝/取消记录。
  CREATE TABLE social_actions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    domain TEXT NOT NULL,
    action TEXT NOT NULL,
    idempotency_key TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'unknown')),
    request_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    error_code TEXT,
    error_message TEXT,
    target_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX idx_social_actions_idem
    ON social_actions(account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX idx_social_actions_account ON social_actions(account_id, created_at);
  CREATE TABLE friend_request_rejections (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    peer_id TEXT,
    expected_version TEXT,
    rejected_at INTEGER NOT NULL,
    remote_applied INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, request_id)
  );
  `,
  `
  -- v17：发出方向以当前账号发送者身份为准；修复历史手机端发出但被存为 direction=in 的自消息。
  UPDATE messages SET direction = 'out' WHERE is_self = 1 AND direction = 'in';
  `,
  `
  -- v18：持久化适配器最近上报的在线状态；暂停/风控期间仍需记录离线与会话失效事实。
  ALTER TABLE accounts ADD COLUMN adapter_online INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- v19：OneBot message_id 统一映射。消息与 outbox 发送动作共用同一数字空间，AUTOINCREMENT 持久单调递增。
  CREATE TABLE onebot_messages (
    onebot_id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL CHECK (source_type IN ('message', 'outbox')),
    source_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (source_type, source_id)
  );
  CREATE INDEX idx_onebot_messages_account ON onebot_messages(account_id);

  -- 旧数据升级：历史消息沿用原 rowid 作为 message_id（保持原 get_msg/入站事件语义）；
  -- 历史 outbox 排在全部历史消息之后分配，避免与 messages.rowid 数值碰撞。
  INSERT INTO onebot_messages (onebot_id, account_id, source_type, source_id, created_at)
  SELECT rowid, account_id, 'message', id, created_at FROM messages ORDER BY rowid;
  INSERT INTO onebot_messages (onebot_id, account_id, source_type, source_id, created_at)
  SELECT (SELECT COALESCE(MAX(rowid), 0) FROM messages) + rowid, account_id, 'outbox', id, created_at
  FROM outbox ORDER BY rowid;
  `,
  `
  -- v20：规则命中/一次性标记按账号隔离。
  -- 注意 rules 是全局规则，本身没有 account_id；旧 rule_hits/rule_once 仅存 rule_id + conversation_id，
  -- 无法直接归属单一账号，故按 messages 中同一 conversation_id 涉及的账号去重回填（多账号共享会话时
  -- 复制到各相关账号，既保留迁移前的共享冷却/一次性状态，又在升级后完全隔离）；无可归属账号的孤儿行丢弃。
  CREATE TABLE rule_hits_v20 (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    hit_at INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO rule_hits_v20 (account_id, rule_id, conversation_id, hit_at)
  SELECT DISTINCT m.account_id, h.rule_id, h.conversation_id, h.hit_at
  FROM rule_hits h
  JOIN messages m ON m.conversation_id = h.conversation_id;
  DROP TABLE rule_hits;
  ALTER TABLE rule_hits_v20 RENAME TO rule_hits;
  CREATE INDEX idx_rule_hits_account_conv ON rule_hits(account_id, rule_id, conversation_id, hit_at);
  CREATE INDEX idx_rule_hits_account_rule_time ON rule_hits(account_id, rule_id, hit_at);
  CREATE INDEX idx_rule_hits_time ON rule_hits(hit_at);

  CREATE TABLE rule_once_v20 (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, rule_id, conversation_id)
  );
  INSERT OR IGNORE INTO rule_once_v20 (account_id, rule_id, conversation_id, created_at)
  SELECT DISTINCT m.account_id, o.rule_id, o.conversation_id, o.created_at
  FROM rule_once o
  JOIN messages m ON m.conversation_id = o.conversation_id;
  DROP TABLE rule_once;
  ALTER TABLE rule_once_v20 RENAME TO rule_once;
  `,
  `
  -- v21：Native API 统一命名；账号适配器类型从历史 sidecar 迁移为 native-api，并重建 CHECK 约束。
  -- 本迁移由 migrate() 临时关闭外键执行，子表外键引用仍指向 accounts，数据不会被级联删除。
  CREATE TABLE accounts_v21 (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    adapter TEXT NOT NULL CHECK (adapter IN ('mock', 'native-api')),
    adapter_config TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'paused', 'risk_paused')),
    wxid TEXT,
    nickname TEXT,
    profile TEXT NOT NULL DEFAULT 'cautious' CHECK (profile IN ('cautious', 'balanced', 'custom')),
    limits_json TEXT,
    warmup_started_at INTEGER,
    risk_strikes INTEGER NOT NULL DEFAULT 0,
    risk_reason TEXT,
    risk_until INTEGER,
    last_risk_at INTEGER,
    pace_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    adapter_online INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO accounts_v21 (id, name, adapter, adapter_config, enabled, status, wxid, nickname, profile,
                            limits_json, warmup_started_at, risk_strikes, risk_reason, risk_until,
                            last_risk_at, pace_until, created_at, updated_at, adapter_online)
  SELECT id, name, CASE WHEN adapter = 'sidecar' THEN 'native-api' ELSE adapter END, adapter_config,
         enabled, status, wxid, nickname, profile, limits_json, warmup_started_at, risk_strikes,
         risk_reason, risk_until, last_risk_at, pace_until, created_at, updated_at, adapter_online
  FROM accounts;
  DROP TABLE accounts;
  ALTER TABLE accounts_v21 RENAME TO accounts;
  `,
  `
  -- v22：Agent 历史消息记录发送者身份与来源消息，供上下文正确区分群成员/对方/账号本人；同时支持原始自身消息去重导入。
  ALTER TABLE agent_messages ADD COLUMN sender_id TEXT;
  ALTER TABLE agent_messages ADD COLUMN sender_name TEXT;
  ALTER TABLE agent_messages ADD COLUMN sender_kind TEXT;
  ALTER TABLE agent_messages ADD COLUMN source_message_id TEXT;
  CREATE INDEX idx_agent_messages_source ON agent_messages(session_id, source_message_id);
  `,
];
