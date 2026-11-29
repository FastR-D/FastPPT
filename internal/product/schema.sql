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
CREATE TABLE IF NOT EXISTS product_records (project_id text NOT NULL REFERENCES product_projects(id), kind text NOT NULL, id text NOT NULL, revision integer NOT NULL DEFAULT 1, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project_id,kind,id));
CREATE TABLE IF NOT EXISTS product_events(sequence bigserial PRIMARY KEY,project_id text NOT NULL REFERENCES product_projects(id),topic text NOT NULL,event jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS product_events_project ON product_events(project_id,sequence);
