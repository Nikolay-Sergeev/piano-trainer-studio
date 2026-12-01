CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    library_revision INTEGER NOT NULL DEFAULT 0,
    preferences TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE login_limits (
    key TEXT PRIMARY KEY,
    failed INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE folders (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    metadata TEXT NOT NULL,
    PRIMARY KEY (user_id,id)
) STRICT;
CREATE TABLE scores (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    folder_id TEXT,
    score_hash TEXT NOT NULL,
    pdf_hash TEXT,
    pdf_alias TEXT,
    metadata TEXT NOT NULL,
    preferences TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (user_id,id),
    FOREIGN KEY (user_id,folder_id) REFERENCES folders(user_id,id)
) STRICT;
CREATE INDEX scores_folder ON scores(user_id,folder_id);
CREATE INDEX scores_content ON scores(user_id,score_hash);
CREATE INDEX score_files ON scores(score_hash);
CREATE INDEX pdf_files ON scores(pdf_hash);
CREATE INDEX pdf_aliases ON scores(user_id,pdf_alias);
CREATE TABLE attempts (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    score_id TEXT NOT NULL,
    ended_at INTEGER NOT NULL,
    details TEXT NOT NULL,
    PRIMARY KEY(user_id,id)
) STRICT;
CREATE INDEX attempts_recency ON attempts(user_id,ended_at DESC);
CREATE INDEX attempts_score ON attempts(user_id,score_id,ended_at DESC);
