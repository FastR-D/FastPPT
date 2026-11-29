package product

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	fastcas "github.com/FastR-D/FastCAS/sdk/go"
)

type workspaceTokenVerifier interface {
	VerifyAccessToken(context.Context, string, string, ...string) (*fastcas.AccessClaims, error)
	IntrospectToken(context.Context, string) (*fastcas.Introspection, error)
}

type workspaceMetric struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Value int    `json:"value"`
}

type workspaceItem struct {
	ID          string    `json:"id"`
	Kind        string    `json:"kind"`
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Path        string    `json:"path"`
	OccurredAt  time.Time `json:"occurredAt"`
}

type workspaceActivity struct {
	SchemaVersion string            `json:"schemaVersion"`
	AppID         string            `json:"appId"`
	AccountState  string            `json:"accountState"`
	Metrics       []workspaceMetric `json:"metrics"`
	Items         []workspaceItem   `json:"items"`
}

// This is personal activity, not the administration view. Match project RBAC
// for owners, explicit members and teams without granting site-wide admin access.
const workspaceProjects = `WITH accessible AS (
 SELECT p.id,p.name,p.updated_at,COALESCE(t.name,'') AS team_name,
 CASE WHEN p.owner_id=$1 THEN 'owner' WHEN pm.role IS NOT NULL THEN pm.role
      WHEN tm.role IN ('owner','admin') THEN 'maintainer' ELSE 'viewer' END AS role,
 (p.team_id IS NOT NULL OR EXISTS(SELECT 1 FROM product_project_members m WHERE m.project_id=p.id AND m.user_id<>p.owner_id)) AS shared
 FROM product_projects p
 LEFT JOIN product_teams t ON t.id=p.team_id
 LEFT JOIN product_project_members pm ON pm.project_id=p.id AND pm.user_id=$1
 LEFT JOIN product_team_members tm ON tm.team_id=p.team_id AND tm.user_id=$1
 WHERE NOT p.archived AND (p.owner_id=$1 OR pm.role IS NOT NULL
 OR tm.role IN ('owner','admin') OR (tm.role='member' AND p.visibility='team'))
) `

func (a *App) workspaceActivity(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		problem(w, 405, "只允许读取个人摘要")
		return
	}
	provider := a.workspaceCAS
	if provider == nil && a.CAS != nil {
		provider = a.CAS
	}
	if provider == nil {
		problem(w, 503, "FastCAS 未配置")
		return
	}
	parts := strings.Fields(r.Header.Get("Authorization"))
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		problem(w, 401, "需要 FastCAS 服务令牌")
		return
	}
	// SDK v0.1.3 has no ClientID accessor; this is the same client ID passed to
	// fastcas.New. Verify the resource audience before checking live revocation.
	claims, err := provider.VerifyAccessToken(r.Context(), parts[1], a.ClientID, "workspace:read")
	caller := env("FASTPPT_FASTRESEARCH_CLIENT_ID", "fastresearch")
	if err != nil || claims == nil || !claims.Service || claims.ClientID != caller || claims.Subject != caller {
		problem(w, 401, "个人摘要服务凭证无效")
		return
	}
	live, err := provider.IntrospectToken(r.Context(), parts[1])
	if err != nil || live == nil || !live.Active || live.Subject != claims.Subject || live.ClientID != caller || !slices.Contains(live.Audience, a.ClientID) || !slices.Contains(strings.Fields(live.Scope), "workspace:read") {
		problem(w, 401, "个人摘要服务凭证已失效")
		return
	}
	var body struct {
		Subject string `json:"subject"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&body); err != nil || decoder.Decode(&struct{}{}) != io.EOF || strings.TrimSpace(body.Subject) == "" || len(body.Subject) > 256 {
		problem(w, 400, "需要有效的 CAS 身份")
		return
	}
	result := workspaceActivity{SchemaVersion: "fastresearch.workspace.v1", AppID: "fast-ppt", AccountState: "missing", Metrics: []workspaceMetric{}, Items: []workspaceItem{}}
	var id string
	var enabled bool
	err = a.DB.QueryRowContext(r.Context(), `SELECT id,enabled FROM product_users WHERE issuer=$1 AND subject=$2`, a.Issuer, body.Subject).Scan(&id, &enabled)
	if errors.Is(err, sql.ErrNoRows) {
		respond(w, 200, result)
		return
	}
	if err != nil {
		problem(w, 503, "读取账号失败")
		return
	}
	if !enabled {
		result.AccountState = "inactive"
		respond(w, 200, result)
		return
	}
	result.AccountState = "active"
	result.Metrics = []workspaceMetric{{ID: "decks", Label: "演示文稿"}, {ID: "shared", Label: "团队与协作"}, {ID: "checkpoints", Label: "云端快照"}}
	// A single statement gives counts and recent items the same database snapshot.
	rows, err := a.DB.QueryContext(r.Context(), workspaceProjects+`
 SELECT totals.decks,totals.shared,totals.checkpoints,recent.id,recent.name,recent.updated_at,recent.team_name,recent.role
 FROM (SELECT count(*) AS decks,count(*) FILTER (WHERE shared) AS shared,
 (SELECT count(*) FROM product_checkpoints c JOIN accessible p ON p.id=c.project_id) AS checkpoints FROM accessible) totals
 LEFT JOIN (SELECT * FROM accessible ORDER BY updated_at DESC,id LIMIT 6) recent ON true
 ORDER BY recent.updated_at DESC,recent.id`, id)
	if err != nil {
		problem(w, 503, "读取工作区摘要失败")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var projectID, name, team, role sql.NullString
		var updated sql.NullTime
		if err = rows.Scan(&result.Metrics[0].Value, &result.Metrics[1].Value, &result.Metrics[2].Value, &projectID, &name, &updated, &team, &role); err != nil {
			problem(w, 503, "读取工作区摘要失败")
			return
		}
		if !projectID.Valid {
			continue
		}
		label := map[string]string{"owner": "所有者", "maintainer": "维护者", "editor": "编辑者", "commenter": "评论者", "viewer": "查看者"}[role.String]
		if team.String != "" {
			label = team.String + " · " + label
		}
		result.Items = append(result.Items, workspaceItem{ID: projectID.String, Kind: "deck", Title: name.String, Description: label, Path: "/workspace?project=" + url.QueryEscape(projectID.String), OccurredAt: updated.Time})
	}
	if rows.Err() != nil {
		problem(w, 503, "读取工作区摘要失败")
		return
	}
	respond(w, 200, result)
}
