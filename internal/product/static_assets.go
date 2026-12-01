package product

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var versionedAsset = regexp.MustCompile(`^/assets/[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$`)

func acceptsAssetGzip(header string) bool {
	for _, item := range strings.Split(header, ",") {
		coding, params, _ := strings.Cut(item, ";")
		if !strings.EqualFold(strings.TrimSpace(coding), "gzip") {
			continue
		}
		for _, param := range strings.Split(params, ";") {
			name, value, _ := strings.Cut(strings.TrimSpace(param), "=")
			if name == "q" {
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				return err == nil && q > 0 && q <= 1
			}
		}
		return true
	}
	return false
}

func serveVersionedAsset(w http.ResponseWriter, r *http.Request, path string) {
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	switch filepath.Ext(path) {
	case ".js", ".css":
		if compressed, err := os.Open(path + ".gz"); err == nil {
			defer compressed.Close()
			if info, err := compressed.Stat(); err == nil && info.Mode().IsRegular() {
				w.Header().Add("Vary", "Accept-Encoding")
				if acceptsAssetGzip(r.Header.Get("Accept-Encoding")) && r.Header.Get("Range") == "" {
					w.Header().Set("Content-Encoding", "gzip")
					http.ServeContent(w, r, filepath.Base(path), info.ModTime(), compressed)
					return
				}
			}
		}
	}
	http.ServeFile(w, r, path)
}
