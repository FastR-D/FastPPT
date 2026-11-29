package product

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"golang.org/x/oauth2"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func fixture(t *testing.T) (*App, *bool) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is required for PostgreSQL integration tests")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	schemaName := "product_test_" + digest(randomID())[:16]
	if _, err = db.Exec("CREATE SCHEMA " + schemaName); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = db.Exec("DROP SCHEMA " + schemaName + " CASCADE"); db.Close() })
	parsed, _ := url.Parse(dsn)
	q := parsed.Query()
	q.Set("search_path", schemaName)
	parsed.RawQuery = q.Encode()
	active := true
	var issuer string
	cas := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/.well-known/openid-configuration" {
			respond(w, 200, objectForTest{"issuer": issuer, "authorization_endpoint": issuer + "/authorize", "token_endpoint": issuer + "/token", "userinfo_endpoint": issuer + "/userinfo", "jwks_uri": issuer + "/keys", "introspection_endpoint": issuer + "/introspect", "response_types_supported": []string{"code"}, "subject_types_supported": []string{"public"}, "id_token_signing_alg_values_supported": []string{"RS256"}})
			return
		}
		if r.URL.Path == "/introspect" {
			_ = r.ParseForm()
			sub := r.Form.Get("token")
			respond(w, 200, objectForTest{"active": active, "sub": sub, "client_id": "test-product"})
			return
		}
		http.NotFound(w, r)
	}))
	issuer = cas.URL
	t.Cleanup(cas.Close)
	t.Setenv("FASTPPT_DATABASE_URL", parsed.String())
	t.Setenv("FASTPPT_PUBLIC_URL", "http://127.0.0.1:4318")
	t.Setenv("FASTPPT_FASTCAS_ISSUER", issuer)
	t.Setenv("FASTPPT_FASTCAS_CLIENT_ID", "test-product")
	t.Setenv("FASTPPT_FASTCAS_CLIENT_SECRET", "fixture-secret")
	t.Setenv("FASTPPT_SESSION_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	app, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	for _, id := range []string{"alice", "bob", "admin", "admin2"} {
		role := "user"
		if strings.HasPrefix(id, "admin") {
			role = "admin"
		}
		_, err = app.DB.Exec("INSERT INTO product_users(id,issuer,subject,name,email,role) VALUES($1,$2,$1,$1,'',$3)", id, issuer, role)
		if err != nil {
			t.Fatal(err)
		}
		_, err = app.DB.Exec("INSERT INTO product_sessions(hash,user_id,token,expires_at) VALUES($1,$2,$3,$4)", digest(id), id, app.encrypt(&oauth2.Token{AccessToken: id, Expiry: time.Now().Add(time.Hour)}), time.Now().Add(time.Hour))
		if err != nil {
			t.Fatal(err)
		}
	}
	return app, &active
}

type objectForTest = map[string]any

func call(t *testing.T, a *App, user, method, path, payload, origin string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, a.Public+path, strings.NewReader(payload))
	if user != "" {
		r.AddCookie(&http.Cookie{Name: "fastppt_session", Value: user})
	}
	if payload != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func TestProjectOwnershipCASAndConflict(t *testing.T) {
	a, active := fixture(t)
	if w := call(t, a, "", "GET", "/api/projects", "", ""); w.Code != 401 {
		t.Fatal(w.Code)
	}
	if w := call(t, a, "alice", "POST", "/api/projects", `{"name":"Research"}`, "https://attacker.test"); w.Code != 403 {
		t.Fatal(w.Code)
	}
	created := call(t, a, "alice", "POST", "/api/projects", `{"name":"Research"}`, a.Public)
	if created.Code != 201 {
		t.Fatal(created.Code, created.Body.String())
	}
	var p Project
	if json.Unmarshal(created.Body.Bytes(), &p) != nil {
		t.Fatal("invalid project")
	}
	path := "/api/projects/" + p.ID
	if w := call(t, a, "bob", "GET", path, "", ""); w.Code != 404 {
		t.Fatal(w.Code)
	}
	if w := call(t, a, "alice", "PUT", path, `{"name":"Renamed","revision":0,"payload":{},"archived":false}`, a.Public); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := call(t, a, "alice", "PUT", path, `{"name":"Conflict","revision":0,"payload":{},"archived":false}`, a.Public); w.Code != 409 {
		t.Fatal(w.Code)
	}
	*active = false
	if w := call(t, a, "alice", "GET", path, "", ""); w.Code != 401 {
		t.Fatal(w.Code)
	}
}
func TestAdminAuthorizationAndRevocation(t *testing.T) {
	a, _ := fixture(t)
	if w := call(t, a, "alice", "GET", "/api/admin/users", "", ""); w.Code != 403 {
		t.Fatal(w.Code)
	}
	if w := call(t, a, "admin", "PATCH", "/api/admin/users/admin", `{"role":"user","enabled":false}`, a.Public); w.Code != 400 {
		t.Fatal(w.Code)
	}
	if w := call(t, a, "admin", "PATCH", "/api/admin/users/bob", `{"role":"user","enabled":false}`, a.Public); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := call(t, a, "bob", "GET", "/api/session", "", ""); w.Code != 401 {
		t.Fatal(w.Code)
	}
	var count int
	if a.DB.QueryRow("SELECT count(*) FROM product_audit WHERE target='bob'").Scan(&count) != nil || count != 1 {
		t.Fatal(count)
	}
	if w := call(t, a, "admin", "PUT", "/api/admin/settings", `{"registration":false}`, a.Public); w.Code != 200 {
		t.Fatal(w.Code)
	}
}
func TestRecordsScopeAndRevision(t *testing.T) {
	a, _ := fixture(t)
	w := call(t, a, "alice", "POST", "/api/projects", `{"name":"Records"}`, a.Public)
	var p Project
	_ = json.Unmarshal(w.Body.Bytes(), &p)
	path := fmt.Sprintf("/api/projects/%s/records/history/turn", p.ID)
	if w = call(t, a, "alice", "PUT", path, `{"revision":0,"data":{"title":"one"}}`, a.Public); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w = call(t, a, "alice", "PUT", path, `{"revision":1,"data":{"title":"two"}}`, a.Public); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w = call(t, a, "alice", "PUT", path, `{"revision":1,"data":{"title":"conflict"}}`, a.Public); w.Code != 409 {
		t.Fatal(w.Code)
	}
	if w = call(t, a, "bob", "PUT", path, `{"revision":2,"data":{}}`, a.Public); w.Code != 404 {
		t.Fatal(w.Code)
	}
}
