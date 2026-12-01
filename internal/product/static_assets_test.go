package product

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceStaticAssetCache(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "assets"), 0755); err != nil {
		t.Fatal(err)
	}
	body := "export const workbench = true;"
	path := filepath.Join(root, "assets", "workspace-abcd1234.js")
	if err := os.WriteFile(path, []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<html>workbench</html>"), 0644); err != nil {
		t.Fatal(err)
	}
	var zip bytes.Buffer
	writer := gzip.NewWriter(&zip)
	if _, err := writer.Write([]byte(body)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path+".gz", zip.Bytes(), 0644); err != nil {
		t.Fatal(err)
	}
	app := &App{Static: root}
	request := func(path, accept string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Accept-Encoding", accept)
		res := httptest.NewRecorder()
		app.ServeHTTP(res, req)
		return res
	}
	compressed := request("/assets/workspace-abcd1234.js", "br, gzip")
	if compressed.Code != 200 || compressed.Header().Get("Content-Encoding") != "gzip" ||
		!strings.Contains(compressed.Header().Get("Content-Type"), "javascript") ||
		!strings.Contains(compressed.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("unexpected gzip response: %d %v", compressed.Code, compressed.Header())
	}
	reader, err := gzip.NewReader(compressed.Body)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	plain, err := io.ReadAll(reader)
	if err != nil || string(plain) != body {
		t.Fatalf("gzip did not preserve asset: %q %v", plain, err)
	}
	identity := request("/assets/workspace-abcd1234.js", "gzip;q=0")
	if identity.Header().Get("Content-Encoding") != "" || identity.Header().Get("Vary") != "Accept-Encoding" || identity.Body.String() != body {
		t.Fatalf("incorrect identity response: %v", identity.Header())
	}
	if got := request("/workspace", "").Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("workspace HTML must revalidate: %q", got)
	}
	if got := request("/api/product", "").Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("product API must keep no-store: %q", got)
	}
}
