package product

import (
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

var previewReferer = regexp.MustCompile(`^/api/projects/([A-Za-z0-9_-]+)/gateway/api/v1/preview/(p[0-9]+)/`)

// Slidev has two root-relative endpoints. Resolve them from a same-origin
// preview referer, then send them through normal project authentication/ACLs.
func (a *App) previewRoot(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/__slidev/") && !strings.HasPrefix(r.URL.Path, "/@server-reactive/") {
		return false
	}
	ref, err := url.Parse(r.Referer())
	if err != nil || ref.Scheme+"://"+ref.Host != a.Public {
		problem(w, 403, "预览来源无效")
		return true
	}
	match := previewReferer.FindStringSubmatch(ref.Path)
	if match == nil {
		problem(w, 404, "预览不存在")
		return true
	}
	next := r.Clone(r.Context())
	next.URL.Path = "/api/projects/" + match[1] + "/gateway/api/v1/preview-root/" + match[2] + r.URL.Path
	next.URL.RawPath = ""
	a.ServeHTTP(w, next)
	return true
}
