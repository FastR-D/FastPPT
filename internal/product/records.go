package product

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func (a *App) records(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	if len(parts) > 2 || parts[0] == "" {
		problem(w, 404, "记录类型不存在")
		return
	}
	kind := parts[0]
	if kind != "library" && kind != "history" && kind != "feedback" {
		problem(w, 400, "记录类型无效")
		return
	}
	if len(parts) == 1 && r.Method == "GET" {
		rows, err := a.DB.QueryContext(r.Context(), "SELECT id,revision,data,updated_at FROM product_records WHERE project_id=$1 AND kind=$2 ORDER BY updated_at DESC LIMIT 1000", p.ID, kind)
		if err != nil {
			problem(w, 503, "读取失败")
			return
		}
		defer rows.Close()
		items := []map[string]any{}
		for rows.Next() {
			var id string
			var revision int
			var data json.RawMessage
			var at time.Time
			if rows.Scan(&id, &revision, &data, &at) != nil {
				problem(w, 503, "读取失败")
				return
			}
			items = append(items, map[string]any{"id": id, "revision": revision, "data": data, "updatedAt": at})
		}
		respond(w, 200, items)
		return
	}
	if len(parts) != 2 || len(parts[1]) > 100 || strings.ContainsAny(parts[1], ".%\\") {
		problem(w, 400, "记录标识无效")
		return
	}
	id := parts[1]
	if r.Method == "PUT" {
		var in struct {
			Revision int             `json:"revision"`
			Data     json.RawMessage `json:"data"`
		}
		if !body(w, r, &in) {
			return
		}
		if len(in.Data) > 8<<20 || !json.Valid(in.Data) || in.Revision < 0 {
			problem(w, 400, "记录无效")
			return
		}
		var next int
		err := a.DB.QueryRowContext(r.Context(), `INSERT INTO product_records(project_id,kind,id,revision,data) SELECT $1,$2,$3,1,$4 WHERE $5=0 AND (SELECT count(*) FROM product_records WHERE project_id=$1 AND kind=$2)<1000 ON CONFLICT(project_id,kind,id) DO UPDATE SET data=excluded.data,revision=product_records.revision+1,updated_at=now() WHERE product_records.revision=$5 RETURNING revision`, p.ID, kind, id, in.Data, in.Revision).Scan(&next)
		// UPDATE must also work when the row exists and expected revision is nonzero.
		if in.Revision > 0 {
			err = a.DB.QueryRowContext(r.Context(), "UPDATE product_records SET data=$1,revision=revision+1,updated_at=now() WHERE project_id=$2 AND kind=$3 AND id=$4 AND revision=$5 RETURNING revision", in.Data, p.ID, kind, id, in.Revision).Scan(&next)
		}
		if err != nil {
			problem(w, 409, "记录已变化或达到容量限制，请刷新后重试")
			return
		}
		respond(w, 200, map[string]any{"id": id, "revision": next, "data": in.Data})
		return
	}
	problem(w, 405, "method not allowed")
}

func validPresentationPayload(raw json.RawMessage) bool {
	if len(raw) > 8<<20 {
		return false
	}
	var data map[string]any
	if json.Unmarshal(raw, &data) != nil || data == nil {
		return false
	}
	if markdown, ok := data["markdown"]; ok {
		if text, ok := markdown.(string); !ok || len(text) > 2<<20 {
			return false
		}
	}
	return true
}
