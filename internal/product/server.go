package product

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	fastcas "github.com/FastR-D/FastCAS/sdk/go"
	_ "github.com/jackc/pgx/v5/stdlib"
	"golang.org/x/oauth2"
)

//go:embed schema.sql
var schema string

type App struct {
	workspaceCAS                                        workspaceTokenVerifier
	presence                                            presenceTracker
	following                                           sync.Map
	files                                               sync.Map
	render                                              *renderPool
	telemetry                                           *telemetryReporter
	DB                                                  *sql.DB
	CAS                                                 *fastcas.Client
	Public, Listen, Static, Issuer, ClientID, Bootstrap string
	seal                                                cipher.AEAD
	harness                                             *url.URL
	harnessHTTP                                         *http.Client
	bridge                                              *harnessBridge
}

func (a *App) lockFiles(project string) func() {
	value, _ := a.files.LoadOrStore(project, &sync.Mutex{})
	lock := value.(*sync.Mutex)
	lock.Lock()
	return lock.Unlock
}

type User struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Email   string `json:"email"`
	Role    string `json:"role"`
	Enabled bool   `json:"enabled"`
	Subject string `json:"subject"`
}
type Project struct {
	ProjectAccess
	OwnerID     string          `json:"ownerId"`
	OwnerName   string          `json:"ownerName"`
	TeamID      string          `json:"teamId"`
	TeamName    string          `json:"teamName"`
	Visibility  string          `json:"visibility"`
	MemberCount int             `json:"memberCount"`
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Revision    int             `json:"revision"`
	Payload     json.RawMessage `json:"payload,omitempty"`
	UpdatedAt   time.Time       `json:"updatedAt"`
	Archived    bool            `json:"archived"`
}

func env(k, fallback string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return fallback
}
func required(k string) (string, error) {
	v := os.Getenv(k)
	if v == "" {
		return "", fmt.Errorf("%s is required", k)
	}
	return v, nil
}
func New(ctx context.Context) (*App, error) {
	a := &App{Public: strings.TrimRight(env("FASTPPT_PUBLIC_URL", "http://127.0.0.1:4318"), "/"), Listen: env("FASTPPT_LISTEN", "127.0.0.1:4318"), Static: env("FASTPPT_STATIC_DIR", "dist"), Issuer: os.Getenv("FASTPPT_FASTCAS_ISSUER"), ClientID: os.Getenv("FASTPPT_FASTCAS_CLIENT_ID"), Bootstrap: os.Getenv("FASTPPT_ADMIN_SUBJECT")}
	public, err := url.Parse(a.Public)
	if err != nil || public.Host == "" || public.RawQuery != "" || public.Fragment != "" || public.Path != "" || !secureURL(public) {
		return nil, errors.New("invalid public origin")
	}
	dsn, err := required("FASTPPT_DATABASE_URL")
	if err != nil {
		return nil, err
	}
	a.DB, err = sql.Open("pgx", dsn)
	if err != nil {
		return nil, err
	}
	a.DB.SetMaxOpenConns(12)
	if err = a.DB.PingContext(ctx); err != nil {
		a.Close()
		return nil, err
	}
	if _, err = a.DB.ExecContext(ctx, schema); err != nil {
		a.Close()
		return nil, err
	}
	key, err := base64.StdEncoding.DecodeString(os.Getenv("FASTPPT_SESSION_KEY"))
	if err != nil || len(key) != 32 {
		a.Close()
		return nil, errors.New("FASTPPT_SESSION_KEY must be base64 encoded 32 random bytes")
	}
	block, _ := aes.NewCipher(key)
	a.seal, _ = cipher.NewGCM(block)
	secret, err := required("FASTPPT_FASTCAS_CLIENT_SECRET")
	if err != nil {
		a.Close()
		return nil, err
	}
	a.CAS, err = fastcas.New(fastcas.Config{Issuer: a.Issuer, ClientID: a.ClientID, ClientSecret: secret, RedirectURI: a.Public + "/api/auth/fastcas/callback", AllowLoopbackHTTP: public.Scheme == "http", HTTPClient: &http.Client{Timeout: 15 * time.Second}}, a)
	if err != nil {
		a.Close()
		return nil, err
	}
	a.harness, err = harnessEndpoint(public, a.Listen)
	a.bridge = newHarnessBridge(a.DB)
	a.harnessHTTP = &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if err != nil {
		a.Close()
		return nil, err
	}
	a.render = newRenderPool()
	a.render.hydrate = a.hydrateProjectDir
	a.telemetry = newTelemetryReporter(a.Issuer, a.ClientID, secret)
	return a, nil
}
func secureURL(u *url.URL) bool {
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost" || u.Hostname() == "::1")
}
func (a *App) Close() {
	if a.harnessHTTP != nil {
		a.harnessHTTP.CloseIdleConnections()
	}
	a.telemetry.close()
	if a.render != nil {
		a.render.close()
	}
	if a.DB != nil {
		a.DB.Close()
	}
}
func (a *App) Put(ctx context.Context, t fastcas.Transaction) error {
	b, _ := json.Marshal(t)
	_, err := a.DB.ExecContext(ctx, "INSERT INTO product_oauth(state,payload,expires_at) VALUES($1,$2,$3)", t.State, b, t.ExpiresAt)
	return err
}
func (a *App) Take(ctx context.Context, state string) (*fastcas.Transaction, error) {
	var b []byte
	err := a.DB.QueryRowContext(ctx, "DELETE FROM product_oauth WHERE state=$1 RETURNING payload", state).Scan(&b)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var t fastcas.Transaction
	err = json.Unmarshal(b, &t)
	return &t, err
}
func randomID() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}
func digest(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }
func (a *App) encrypt(v any) string {
	b, _ := json.Marshal(v)
	nonce := make([]byte, a.seal.NonceSize())
	_, _ = rand.Read(nonce)
	return base64.StdEncoding.EncodeToString(a.seal.Seal(nonce, nonce, b, []byte(a.ClientID)))
}
func (a *App) decrypt(raw string, v any) error {
	b, err := base64.StdEncoding.DecodeString(raw)
	if err != nil || len(b) < a.seal.NonceSize() {
		return errors.New("invalid encrypted session")
	}
	n := a.seal.NonceSize()
	plain, err := a.seal.Open(nil, b[:n], b[n:], []byte(a.ClientID))
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, v)
}
func (a *App) cookie(w http.ResponseWriter, name, value string, seconds int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", HttpOnly: true, Secure: strings.HasPrefix(a.Public, "https:"), SameSite: http.SameSiteLaxMode, MaxAge: seconds})
}
func cookie(r *http.Request, name string) string {
	c, e := r.Cookie(name)
	if e != nil {
		return ""
	}
	return c.Value
}
func respond(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func problem(w http.ResponseWriter, status int, message string) {
	respond(w, status, map[string]string{"error": message})
}
func body(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		problem(w, 415, "请使用 JSON 请求")
		return false
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 12<<20))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil {
		problem(w, 400, "请求数据无效")
		return false
	}
	if d.Decode(&struct{}{}) != io.EOF {
		problem(w, 400, "请求数据无效")
		return false
	}
	return true
}
func (a *App) authenticate(r *http.Request) (User, *oauth2.Token, error) {
	var u User
	raw := cookie(r, "fastppt_session")
	if raw == "" {
		return u, nil, errors.New("login required")
	}
	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		return u, nil, err
	}
	defer tx.Rollback()
	var sealed string
	err = tx.QueryRowContext(r.Context(), `SELECT u.id,u.name,u.email,u.role,u.enabled,u.subject,s.token FROM product_sessions s JOIN product_users u ON u.id=s.user_id WHERE s.hash=$1 AND s.expires_at>now() FOR UPDATE OF s`, digest(raw)).Scan(&u.ID, &u.Name, &u.Email, &u.Role, &u.Enabled, &u.Subject, &sealed)
	if err != nil || !u.Enabled {
		return u, nil, errors.New("session unavailable")
	}
	var token oauth2.Token
	if a.decrypt(sealed, &token) != nil {
		return u, nil, errors.New("invalid session")
	}
	if !token.Expiry.After(time.Now().Add(30 * time.Second)) {
		next, e := a.CAS.Refresh(r.Context(), &token)
		if e != nil {
			return u, nil, e
		}
		token = *next
		if _, err = tx.ExecContext(r.Context(), "UPDATE product_sessions SET token=$1 WHERE hash=$2", a.encrypt(token), digest(raw)); err != nil {
			return u, nil, err
		}
	}
	check, err := a.CAS.IntrospectToken(r.Context(), token.AccessToken)
	if err != nil || !check.Active || check.Subject != u.Subject || check.ClientID != a.ClientID {
		return u, nil, errors.New("central session revoked")
	}
	if err = tx.Commit(); err != nil {
		return u, nil, err
	}
	return u, &token, nil
}
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if a.previewRoot(w, r) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	path := r.URL.Path
	if path == "/api/health" && r.Method == "GET" {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if a.DB.PingContext(ctx) != nil {
			problem(w, 503, "database unavailable")
			return
		}
		respond(w, 200, map[string]any{"ok": true, "runtime": "go", "storage": "postgresql"})
		return
	}
	if path == "/api/product" && r.Method == "GET" {
		respond(w, 200, map[string]any{"name": "FastPPT", "hosted": true})
		return
	}
	if path == "/api/auth/fastcas/login" && r.Method == "GET" {
		a.login(w, r)
		return
	}
	if path == "/api/auth/fastcas/callback" && r.Method == "GET" {
		a.callback(w, r)
		return
	}
	if a.bridge != nil && strings.HasPrefix(path, "/api/harness-bridge/") {
		a.bridge.serve(w, r)
		return
	}
	if !strings.HasPrefix(path, "/api/") {
		if r.Method != "GET" && r.Method != "HEAD" {
			problem(w, 405, "method not allowed")
			return
		}
		a.static(w, r)
		return
	}
	// Server-to-server JWT authentication is independent of browser sessions/CSRF.
	if path == "/api/integrations/fastresearch/workspace" {
		a.workspaceActivity(w, r)
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" && r.Header.Get("Origin") != a.Public {
		problem(w, 403, "跨站请求被拒绝")
		return
	}
	if strings.HasPrefix(path, "/api/shared/") {
		a.shared(w, r)
		return
	}
	u, token, err := a.authenticate(r)
	if err != nil {
		problem(w, 401, "请重新登录 FastCAS")
		return
	}
	r = r.WithContext(context.WithValue(r.Context(), bridgeUserKey{}, u.ID))
	if path == "/api/harness-connection" && a.bridge != nil {
		a.bridge.pairing(w, r, u.ID)
		return
	}
	if path == "/api/harness-options" && r.Method == "GET" {
		a.harnessOptions(w, r, token)
		return
	}
	if path == "/api/session" && r.Method == "GET" {
		respond(w, 200, u)
		return
	}
	if path == "/api/telemetry/activity" {
		a.telemetryActivity(w, r, u)
		return
	}
	if path == "/api/auth/logout" && r.Method == "POST" {
		_, err = a.DB.ExecContext(r.Context(), "DELETE FROM product_sessions WHERE hash=$1", digest(cookie(r, "fastppt_session")))
		if err != nil {
			problem(w, 503, "退出失败，请重试")
			return
		}
		a.cookie(w, "fastppt_session", "", -1)
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	if strings.HasPrefix(path, "/api/admin/") {
		if u.Role != "admin" {
			problem(w, 403, "需要管理员权限")
			return
		}
		a.admin(w, r, u)
		return
	}
	if path == "/api/teams" || strings.HasPrefix(path, "/api/teams/") {
		a.teams(w, r, u)
		return
	}
	if strings.HasPrefix(path, "/api/invitations/") {
		a.invitationRoute(w, r, u)
		return
	}
	if path == "/api/projects" {
		a.projects(w, r, u)
		return
	}
	if strings.HasPrefix(path, "/api/projects/") {
		rest := strings.TrimPrefix(path, "/api/projects/")
		parts := strings.SplitN(rest, "/", 2)
		id := parts[0]
		if len(id) > 64 || id == "" {
			problem(w, 404, "项目不存在")
			return
		}
		p, err := a.loadProject(r.Context(), id)
		if err != nil {
			problem(w, 404, "项目不存在")
			return
		}
		access, err := a.resolveAccess(r.Context(), u, p)
		if err != nil {
			problem(w, 503, "权限读取失败")
			return
		}
		p.ProjectAccess = access
		if p.Archived && !access.HasAccess {
			problem(w, 404, "项目不存在")
			return
		}
		if len(parts) == 2 && parts[1] == "access" && r.Method == "GET" {
			respond(w, 200, access)
			return
		}
		if len(parts) == 2 && parts[1] == "access-requests" && r.Method == "POST" && !p.Archived {
			a.accessRequests(w, r, u, p, parts[1])
			return
		}
		if !access.HasAccess {
			problem(w, 404, "项目不存在")
			return
		}
		if len(parts) == 2 && a.collaborationRoute(w, r, u, p, parts[1]) {
			return
		}
		if len(parts) == 1 {
			a.projectRoute(w, r, u, p)
			return
		}
		if strings.HasPrefix(parts[1], "gateway/") {
			if require(w, gatewayAllowed(access, r.Method, strings.TrimPrefix(parts[1], "gateway/"))) {
				a.gateway(w, r, u, p, strings.TrimPrefix(parts[1], "gateway/"))
			}
			return
		}
		if strings.HasPrefix(parts[1], "harness/") {
			if require(w, r.Method == "GET" || access.CanUseHarness) {
				a.harnessRoute(w, r, u, p, token, strings.TrimPrefix(parts[1], "harness/"))
			}
			return
		}
		if parts[1] == "records" || strings.HasPrefix(parts[1], "records/") {
			if require(w, r.Method == "GET" || access.CanWrite && !p.Archived) {
				a.records(w, r, u, p, strings.TrimPrefix(parts[1], "records"))
			}
			return
		}
	}
	problem(w, 404, "接口不存在")
}
func (a *App) login(w http.ResponseWriter, r *http.Request) {
	binding := randomID()
	ret := r.URL.Query().Get("returnTo")
	if ret == "" || !strings.HasPrefix(ret, "/") || strings.HasPrefix(ret, "//") || strings.ContainsAny(ret, "\\\r\n") {
		ret = "/panel"
	}
	link, err := a.CAS.BeginLogin(r.Context(), fastcas.BeginOptions{BrowserBinding: binding, ReturnTo: ret, Scopes: []string{"openid", "profile", "email", "offline_access", "harness:use"}})
	if err != nil {
		problem(w, 503, "FastCAS 暂不可用")
		return
	}
	a.cookie(w, "fastppt_login", binding, 600)
	http.Redirect(w, r, link, http.StatusFound)
}
func (a *App) callback(w http.ResponseWriter, r *http.Request) {
	result, err := a.CAS.FinishLogin(r.Context(), a.Public+r.URL.RequestURI(), fastcas.FinishOptions{BrowserBinding: cookie(r, "fastppt_login")})
	if err != nil {
		problem(w, 401, "登录校验失败，请重新发起登录")
		return
	}
	a.cookie(w, "fastppt_login", "", -1)
	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		problem(w, 503, "数据库不可用")
		return
	}
	defer tx.Rollback()
	var u User
	err = tx.QueryRowContext(r.Context(), "SELECT id,enabled FROM product_users WHERE issuer=$1 AND subject=$2", result.Identity.Issuer, result.Identity.Subject).Scan(&u.ID, &u.Enabled)
	if errors.Is(err, sql.ErrNoRows) {
		var registration bool
		if tx.QueryRowContext(r.Context(), "SELECT registration FROM product_settings WHERE id=1 FOR UPDATE").Scan(&registration) != nil {
			problem(w, 503, "配置不可用")
			return
		}
		role := "user"
		if result.Identity.Subject == a.Bootstrap {
			role = "admin"
		} else if !registration {
			problem(w, 403, "当前站点未开放注册")
			return
		}
		u.ID = randomID()
		u.Enabled = true
		_, err = tx.ExecContext(r.Context(), "INSERT INTO product_users(id,issuer,subject,name,email,role) VALUES($1,$2,$3,$4,$5,$6)", u.ID, result.Identity.Issuer, result.Identity.Subject, result.Identity.Name, result.Identity.Email, role)
	}
	if err != nil {
		problem(w, 503, "账户写入失败，请重试")
		return
	}
	if !u.Enabled {
		problem(w, 403, "账户已被管理员停用")
		return
	}
	raw := randomID()
	_, err = tx.ExecContext(r.Context(), "INSERT INTO product_sessions(hash,user_id,token,expires_at) VALUES($1,$2,$3,$4)", digest(raw), u.ID, a.encrypt(result.Token), time.Now().Add(8*time.Hour))
	if err != nil || tx.Commit() != nil {
		problem(w, 503, "会话保存失败")
		return
	}
	a.cookie(w, "fastppt_session", raw, 8*3600)
	http.Redirect(w, r, result.Transaction.ReturnTo, http.StatusFound)
}
func (a *App) static(w http.ResponseWriter, r *http.Request) {
	clean := filepath.Clean(r.URL.Path)
	if strings.Contains(clean, "\\") || strings.Contains(clean, "/.") {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(a.Static, clean)
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		if filepath.Ext(clean) != "" {
			http.NotFound(w, r)
			return
		}
		path = filepath.Join(a.Static, "index.html")
	}
	if filepath.Base(path) == "index.html" {
		w.Header().Set("Cache-Control", "no-cache")
	} else if versionedAsset.MatchString(clean) {
		serveVersionedAsset(w, r, path)
		return
	}
	http.ServeFile(w, r, path)
}
func (a *App) admin(w http.ResponseWriter, r *http.Request, u User) {
	path := r.URL.Path
	if path == "/api/admin/users" && r.Method == "GET" {
		rows, err := a.DB.QueryContext(r.Context(), "SELECT id,name,email,role,enabled,subject FROM product_users ORDER BY created_at DESC LIMIT 500")
		if err != nil {
			problem(w, 503, "读取失败")
			return
		}
		defer rows.Close()
		items := []User{}
		for rows.Next() {
			var v User
			_ = rows.Scan(&v.ID, &v.Name, &v.Email, &v.Role, &v.Enabled, &v.Subject)
			items = append(items, v)
		}
		respond(w, 200, items)
		return
	}
	if strings.HasPrefix(path, "/api/admin/users/") && r.Method == "PATCH" {
		id := strings.TrimPrefix(path, "/api/admin/users/")
		var in struct {
			Role    string `json:"role"`
			Enabled bool   `json:"enabled"`
		}
		if !body(w, r, &in) {
			return
		}
		if id == u.ID || in.Role != "admin" && in.Role != "user" {
			problem(w, 400, "不能修改自己的权限，角色须为 user 或 admin")
			return
		}
		tx, err := a.DB.BeginTx(r.Context(), nil)
		if err != nil {
			problem(w, 503, "更新失败")
			return
		}
		defer tx.Rollback()
		locked, lockErr := tx.QueryContext(r.Context(), "SELECT id FROM product_users WHERE role='admin' ORDER BY id FOR UPDATE")
		if lockErr != nil {
			problem(w, 503, "更新失败")
			return
		}
		locked.Close()
		var actorRole string
		var actorEnabled bool
		if tx.QueryRowContext(r.Context(), "SELECT role,enabled FROM product_users WHERE id=$1", u.ID).Scan(&actorRole, &actorEnabled) != nil || actorRole != "admin" || !actorEnabled {
			problem(w, 403, "管理员权限已变化")
			return
		}
		res, err := tx.ExecContext(r.Context(), "UPDATE product_users SET role=$1,enabled=$2 WHERE id=$3", in.Role, in.Enabled, id)
		if err != nil {
			problem(w, 503, "更新失败")
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			problem(w, 404, "用户不存在")
			return
		}
		if !in.Enabled {
			_, err = tx.ExecContext(r.Context(), "DELETE FROM product_sessions WHERE user_id=$1", id)
			if err != nil {
				problem(w, 503, "更新失败")
				return
			}
		}
		details, _ := json.Marshal(in)
		_, err = tx.ExecContext(r.Context(), "INSERT INTO product_audit(actor_id,action,target,details) VALUES($1,'user.update',$2,$3)", u.ID, id, details)
		if err != nil || tx.Commit() != nil {
			problem(w, 503, "更新失败")
			return
		}
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	if path == "/api/admin/settings" {
		if r.Method == "GET" {
			var registration bool
			if a.DB.QueryRowContext(r.Context(), "SELECT registration FROM product_settings WHERE id=1").Scan(&registration) != nil {
				problem(w, 503, "读取失败")
				return
			}
			respond(w, 200, map[string]bool{"registration": registration})
			return
		}
		if r.Method == "PUT" {
			var in struct {
				Registration bool `json:"registration"`
			}
			if !body(w, r, &in) {
				return
			}
			tx, err := a.DB.BeginTx(r.Context(), nil)
			if err != nil {
				problem(w, 503, "保存失败")
				return
			}
			defer tx.Rollback()
			_, err = tx.ExecContext(r.Context(), "UPDATE product_settings SET registration=$1 WHERE id=1", in.Registration)
			if err != nil {
				problem(w, 503, "保存失败")
				return
			}
			details, _ := json.Marshal(in)
			_, err = tx.ExecContext(r.Context(), "INSERT INTO product_audit(actor_id,action,target,details) VALUES($1,'settings.update','site',$2)", u.ID, details)
			if err != nil || tx.Commit() != nil {
				problem(w, 503, "保存失败")
				return
			}
			respond(w, 200, in)
			return
		}
	}
	if path == "/api/admin/audit" && r.Method == "GET" {
		rows, err := a.DB.QueryContext(r.Context(), "SELECT id,actor_id,action,target,details,created_at FROM product_audit ORDER BY id DESC LIMIT 200")
		if err != nil {
			problem(w, 503, "读取失败")
			return
		}
		defer rows.Close()
		items := []map[string]any{}
		for rows.Next() {
			var id int64
			var actor, action, target string
			var details json.RawMessage
			var at time.Time
			if rows.Scan(&id, &actor, &action, &target, &details, &at) != nil {
				problem(w, 503, "读取失败")
				return
			}
			items = append(items, map[string]any{"id": id, "actor": actor, "action": action, "target": target, "details": details, "createdAt": at})
		}
		respond(w, 200, items)
		return
	}
	problem(w, 404, "接口不存在")
}

// The product never trusts a browser supplied app/project binding or lets one project read another's Harness resources.
func (a *App) harnessRoute(w http.ResponseWriter, r *http.Request, u User, p Project, token *oauth2.Token, path string) {
	a.proxyHarness(w, r, u, p, token, path)
}
