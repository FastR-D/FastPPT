CREATE TABLE IF NOT EXISTS product_users (
 id text PRIMARY KEY, issuer text NOT NULL, subject text NOT NULL,
 name text NOT NULL, email text NOT NULL DEFAULT '', role text NOT NULL CHECK(role IN ('user','admin')),
 enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(issuer,subject)
);
CREATE TABLE IF NOT EXISTS product_sessions (
 hash text PRIMARY KEY, user_id text NOT NULL REFERENCES product_users(id),
 token text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS product_oauth (state text PRIMARY KEY, payload jsonb NOT NULL, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS product_projects (
 id text PRIMARY KEY, owner_id text NOT NULL REFERENCES product_users(id), name text NOT NULL,
 payload jsonb NOT NULL DEFAULT '{}', revision integer NOT NULL DEFAULT 0,
 archived boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_projects_owner ON product_projects(owner_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS product_audit (
 id bigserial PRIMARY KEY, actor_id text NOT NULL, action text NOT NULL, target text NOT NULL,
 details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_settings (id integer PRIMARY KEY CHECK(id=1), registration boolean NOT NULL DEFAULT true);
INSERT INTO product_settings(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS product_harness_resources (id text PRIMARY KEY, project_id text NOT NULL REFERENCES product_projects(id), kind text NOT NULL CHECK(kind IN ('sessions','runs')));
ALTER TABLE product_harness_resources ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS product_harness_pairings (user_id text PRIMARY KEY REFERENCES product_users(id) ON DELETE CASCADE, token_hash text NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS product_records (project_id text NOT NULL REFERENCES product_projects(id), kind text NOT NULL, id text NOT NULL, revision integer NOT NULL DEFAULT 1, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project_id,kind,id));
CREATE TABLE IF NOT EXISTS product_events(sequence bigserial PRIMARY KEY,project_id text NOT NULL REFERENCES product_projects(id),topic text NOT NULL,event jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS product_events_project ON product_events(project_id,sequence);

CREATE TABLE IF NOT EXISTS product_teams (
 id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL UNIQUE,
 created_by text NOT NULL REFERENCES product_users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_team_members (
 team_id text NOT NULL REFERENCES product_teams(id) ON DELETE CASCADE, user_id text NOT NULL REFERENCES product_users(id),
 role text NOT NULL CHECK(role IN ('owner','admin','member')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(team_id,user_id)
);
ALTER TABLE product_projects ADD COLUMN IF NOT EXISTS team_id text REFERENCES product_teams(id) ON DELETE SET NULL;
ALTER TABLE product_projects ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','team'));
CREATE TABLE IF NOT EXISTS product_project_members (
 project_id text NOT NULL REFERENCES product_projects(id) ON DELETE CASCADE, user_id text NOT NULL REFERENCES product_users(id),
 role text NOT NULL CHECK(role IN ('owner','maintainer','editor','commenter','viewer')), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project_id,user_id)
);
CREATE TABLE IF NOT EXISTS product_invitations (
 id text PRIMARY KEY, token_hash text NOT NULL UNIQUE, resource_type text NOT NULL CHECK(resource_type IN ('team','project')), resource_id text NOT NULL,
 email_normalized text NOT NULL DEFAULT '', role text NOT NULL, invited_by text NOT NULL REFERENCES product_users(id), message text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','revoked','expired')), expires_at timestamptz NOT NULL,
 accepted_by text REFERENCES product_users(id), accepted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_access_requests (
 id text PRIMARY KEY, project_id text NOT NULL REFERENCES product_projects(id) ON DELETE CASCADE, user_id text NOT NULL REFERENCES product_users(id),
 requested_role text NOT NULL CHECK(requested_role IN ('maintainer','editor','commenter','viewer')), message text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')), decided_by text REFERENCES product_users(id), decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS product_access_pending ON product_access_requests(project_id,user_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS product_shares (
 id text PRIMARY KEY, project_id text NOT NULL REFERENCES product_projects(id) ON DELETE CASCADE, token_hash text NOT NULL UNIQUE,
 permission text NOT NULL CHECK(permission IN ('read','comment')), label text NOT NULL DEFAULT '', created_by text NOT NULL REFERENCES product_users(id),
 expires_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_comment_threads (
 id text PRIMARY KEY, project_id text NOT NULL REFERENCES product_projects(id) ON DELETE CASCADE, share_id text REFERENCES product_shares(id) ON DELETE SET NULL,
 author_id text REFERENCES product_users(id), guest_name text, target_type text NOT NULL CHECK(target_type IN ('project','file','slide')), target_ref jsonb NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')), resolved_by text REFERENCES product_users(id), resolved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_comment_messages (
 id text PRIMARY KEY, thread_id text NOT NULL REFERENCES product_comment_threads(id) ON DELETE CASCADE, author_id text REFERENCES product_users(id),
 guest_name text, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_checkpoints (
 id text PRIMARY KEY, project_id text NOT NULL REFERENCES product_projects(id) ON DELETE CASCADE, label text NOT NULL, note text NOT NULL DEFAULT '',
 created_by text NOT NULL REFERENCES product_users(id), source text NOT NULL CHECK(source IN ('manual','auto','pre_restore')), snapshot jsonb NOT NULL,
 summary jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_project_files (
 project_id text NOT NULL REFERENCES product_projects(id) ON DELETE CASCADE, path text NOT NULL, content bytea NOT NULL, sha256 text NOT NULL, size_bytes bigint NOT NULL,
 updated_by text REFERENCES product_users(id), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project_id,path)
);
CREATE INDEX IF NOT EXISTS product_projects_team ON product_projects(team_id);
CREATE INDEX IF NOT EXISTS product_invitations_resource ON product_invitations(resource_type,resource_id);
CREATE INDEX IF NOT EXISTS product_comments_project ON product_comment_threads(project_id,created_at);
CREATE INDEX IF NOT EXISTS product_checkpoints_project ON product_checkpoints(project_id,created_at DESC);

ALTER TABLE product_projects ADD COLUMN IF NOT EXISTS cloud_initialized boolean NOT NULL DEFAULT false;
