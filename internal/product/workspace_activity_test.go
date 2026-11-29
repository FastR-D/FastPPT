package product

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	fastcas "github.com/FastR-D/FastCAS/sdk/go"
)

type workspaceCASStub struct {
	claims                 *fastcas.AccessClaims
	live                   *fastcas.Introspection
	verifyErr, liveErr     error
	verified, introspected bool
}

func (s *workspaceCASStub) VerifyAccessToken(_ context.Context, token, audience string, scopes ...string) (*fastcas.AccessClaims, error) {
	s.verified = token == "service-token" && audience == "fastppt" && len(scopes) == 1 && scopes[0] == "workspace:read"
	return s.claims, s.verifyErr
}
func (s *workspaceCASStub) IntrospectToken(_ context.Context, token string) (*fastcas.Introspection, error) {
	s.introspected = token == "service-token"
	return s.live, s.liveErr
}
func validWorkspaceCAS() *workspaceCASStub {
	return &workspaceCASStub{claims: &fastcas.AccessClaims{Service: true, Subject: "fastresearch", ClientID: "fastresearch"}, live: &fastcas.Introspection{Active: true, Subject: "fastresearch", ClientID: "fastresearch", Audience: []string{"fastppt"}, Scope: "openid workspace:read"}}
}
func workspaceCall(a *App, method, body, authorization string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://ppt.fastrd.io/api/integrations/fastresearch/workspace", strings.NewReader(body))
	r.Header.Set("Authorization", authorization)
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func TestWorkspaceActivityServiceAuthentication(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*workspaceCASStub)
	}{
		{"bad signature", func(s *workspaceCASStub) { s.verifyErr = errors.New("bad JWT") }},
		{"nil claims", func(s *workspaceCASStub) { s.claims = nil }},
		{"user token", func(s *workspaceCASStub) { s.claims.Service = false }},
		{"wrong client", func(s *workspaceCASStub) { s.claims.ClientID = "fastnews" }},
		{"wrong subject", func(s *workspaceCASStub) { s.claims.Subject = "user" }},
		{"revoked", func(s *workspaceCASStub) { s.live.Active = false }},
		{"nil introspection", func(s *workspaceCASStub) { s.live = nil }},
		{"introspection failed", func(s *workspaceCASStub) { s.liveErr = errors.New("offline") }},
		{"live client mismatch", func(s *workspaceCASStub) { s.live.ClientID = "fastnews" }},
		{"live subject mismatch", func(s *workspaceCASStub) { s.live.Subject = "other" }},
		{"live wrong audience", func(s *workspaceCASStub) { s.live.Audience = []string{"fastnews"} }},
		{"live wrong scope", func(s *workspaceCASStub) { s.live.Scope = "workspace:read:all" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := validWorkspaceCAS()
			tc.change(s)
			a := &App{workspaceCAS: s, ClientID: "fastppt"}
			w := workspaceCall(a, "POST", `{"subject":"alice"}`, "Bearer service-token")
			if w.Code != 401 || !s.verified {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
	}
	for _, auth := range []string{"", "Basic service-token", "Bearer", "Bearer service-token extra"} {
		s := validWorkspaceCAS()
		if w := workspaceCall(&App{workspaceCAS: s}, "POST", `{}`, auth); w.Code != 401 || s.verified {
			t.Fatal(auth, w.Code)
		}
	}
	if w := workspaceCall(&App{}, "GET", "", ""); w.Code != 405 || w.Header().Get("Allow") != "POST" {
		t.Fatal(w.Code)
	}
	if w := workspaceCall(&App{}, "POST", `{}`, "Bearer service-token"); w.Code != 503 {
		t.Fatal(w.Code)
	}
}
func TestWorkspaceActivityStrictRequest(t *testing.T) {
	for _, body := range []string{`{}`, `null`, `{"subject":""}`, `{"subject":"  "}`, `{"subject":12}`, `{"subject":"alice","extra":1}`, `{"subject":"alice"}{}`, `{"subject":"alice"} garbage`, `{"subject":"` + strings.Repeat("x", 257) + `"}`, strings.Repeat(" ", 4096) + `{}`} {
		s := validWorkspaceCAS()
		w := workspaceCall(&App{workspaceCAS: s, ClientID: "fastppt"}, "POST", body, "Bearer service-token")
		if w.Code != 400 || !s.verified || !s.introspected {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	}
}
func TestWorkspaceActivityAccountsAndSummary(t *testing.T) {
	for _, state := range []string{"missing", "inactive", "active", "empty", "database-error", "summary-error", "row-error"} {
		t.Run(state, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			s := validWorkspaceCAS()
			a := &App{DB: db, workspaceCAS: s, ClientID: "fastppt", Issuer: "https://cas.example"}
			lookup := mock.ExpectQuery("SELECT id,enabled FROM product_users").WithArgs(a.Issuer, "alice")
			switch state {
			case "missing":
				lookup.WillReturnError(sql.ErrNoRows)
			case "database-error":
				lookup.WillReturnError(errors.New("offline"))
			default:
				lookup.WillReturnRows(sqlmock.NewRows([]string{"id", "enabled"}).AddRow("local-alice", state != "inactive"))
			}
			if state != "missing" && state != "inactive" && state != "database-error" {
				query := mock.ExpectQuery("WITH accessible AS").WithArgs("local-alice")
				rows := sqlmock.NewRows([]string{"decks", "shared", "checkpoints", "id", "name", "updated_at", "team_name", "role"})
				switch state {
				case "summary-error":
					query.WillReturnError(errors.New("offline"))
				case "empty":
					query.WillReturnRows(rows.AddRow(0, 0, 0, nil, nil, nil, nil, nil))
				case "row-error":
					query.WillReturnRows(rows.AddRow(1, 0, 0, "id", "name", time.Now(), "", "owner").RowError(0, errors.New("read failed")))
				default:
					for i := 0; i < 6; i++ {
						rows.AddRow(8, 3, 12, "deck", "Research", time.Date(2026, 11, 29, 12-i, 0, 0, 0, time.UTC), "研究组", "editor")
					}
					query.WillReturnRows(rows)
				}
			}
			w := workspaceCall(a, "POST", `{"subject":"alice"}`, "Bearer service-token")
			if strings.HasSuffix(state, "error") {
				if w.Code != 503 {
					t.Fatal(w.Code)
				}
			} else {
				if w.Code != 200 || !s.verified || !s.introspected {
					t.Fatalf("%d %s", w.Code, w.Body.String())
				}
				var result workspaceActivity
				if err = json.Unmarshal(w.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				want := state
				if want == "empty" {
					want = "active"
				}
				if result.SchemaVersion != "fastresearch.workspace.v1" || result.AppID != "fast-ppt" || result.AccountState != want || result.Metrics == nil || result.Items == nil {
					t.Fatal(w.Body.String())
				}
				if state == "active" {
					if len(result.Items) != 6 || len(result.Metrics) != 3 || result.Metrics[0].Value != 8 || result.Metrics[1].Value != 3 || result.Metrics[2].Value != 12 {
						t.Fatal(w.Body.String())
					}
					if result.Items[0].Description != "研究组 · 编辑者" || result.Items[0].Path != "/workspace?project=deck" || result.Items[0].Kind != "deck" {
						t.Fatal(result.Items[0])
					}
				} else if len(result.Items) != 0 || state != "empty" && len(result.Metrics) != 0 {
					t.Fatal(w.Body.String())
				}
			}
			if err = mock.ExpectationsWereMet(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
func TestWorkspaceActivityConfiguredClient(t *testing.T) {
	t.Setenv("FASTPPT_FASTRESEARCH_CLIENT_ID", "research-custom")
	s := validWorkspaceCAS()
	s.claims.ClientID = "research-custom"
	s.claims.Subject = "research-custom"
	s.live.ClientID = "research-custom"
	s.live.Subject = "research-custom"
	// Invalid body stops after successful authentication, before database access.
	if w := workspaceCall(&App{workspaceCAS: s, ClientID: "fastppt"}, "POST", `{}`, "Bearer service-token"); w.Code != 400 || !s.introspected {
		t.Fatal(w.Code)
	}
}

// Exercise the real PostgreSQL permission predicate, deduplication, counts and
// ordering; unit tests above still run when TEST_DATABASE_URL is absent.
func TestWorkspaceActivityProjectAccess(t *testing.T) {
	a, _ := fixture(t)
	s := validWorkspaceCAS()
	s.live.Audience = []string{a.ClientID}
	a.workspaceCAS = s
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := a.DB.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO product_teams(id,name,slug,created_by) VALUES('team','研究组','team','bob'),('private-team','管理组','private-team','bob')`)
	exec(`INSERT INTO product_team_members(team_id,user_id,role) VALUES('team','alice','member'),('private-team','alice','admin')`)
	// Seven accessible projects: an owned collaborative deck, explicit member,
	// team-visible, private team managed by Alice, and three personal decks.
	for i, row := range []struct {
		id, owner, team, visibility string
		archived                    bool
	}{
		{"owned", "alice", "", "private", false},
		{"invited", "bob", "", "private", false},
		{"team-visible", "bob", "team", "team", false},
		{"managed-private", "bob", "private-team", "private", false},
		{"personal-a", "alice", "", "private", false},
		{"personal-b", "alice", "", "private", false},
		{"personal-c", "alice", "", "private", false},
		{"unrelated", "bob", "", "private", false},
		{"team-private", "bob", "team", "private", false},
		{"archived", "alice", "", "private", true},
	} {
		exec(`INSERT INTO product_projects(id,name,owner_id,team_id,visibility,archived,updated_at) VALUES($1,$1,$2,NULLIF($3,''),$4,$5,$6)`, row.id, row.owner, row.team, row.visibility, row.archived, time.Date(2026, 11, 29, 0, i, 0, 0, time.UTC))
		exec(`INSERT INTO product_checkpoints(id,project_id,label,created_by,source,snapshot) VALUES($1,$1,'snapshot','alice','manual','{}')`, row.id)
	}
	exec(`INSERT INTO product_project_members(project_id,user_id,role) VALUES('owned','bob','editor'),('invited','alice','editor'),('team-visible','alice','commenter')`)
	// Admin status must not leak unrelated site projects into personal activity.
	exec(`UPDATE product_users SET role='admin' WHERE id='alice'`)
	w := workspaceCall(a, "POST", `{"subject":"alice"}`, "Bearer service-token")
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	var result workspaceActivity
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Metrics) != 3 || result.Metrics[0].Value != 7 || result.Metrics[1].Value != 4 || result.Metrics[2].Value != 7 || len(result.Items) != 6 {
		t.Fatal(w.Body.String())
	}
	want := []string{"personal-c", "personal-b", "personal-a", "managed-private", "team-visible", "invited"}
	for i, item := range result.Items {
		if item.ID != want[i] {
			t.Fatalf("unexpected order/access: %v", result.Items)
		}
	}
	if result.Items[3].Description != "管理组 · 维护者" || result.Items[4].Description != "研究组 · 评论者" {
		t.Fatal(result.Items)
	}
}
