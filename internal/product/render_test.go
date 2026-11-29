package product

import (
	"bytes"
	"compress/gzip"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderProxyPreviewsAndAssets(t *testing.T) {
	for _, tc := range []struct {
		path, contentType, body string
		embedded                bool
	}{
		{"api/v1/preview/p123/", "text/html; charset=utf-8", "<html>deck</html>", true},
		{"api/v1/resources/preview/layout", "text/html; charset=utf-8", "<html>版式</html>", true},
		{"api/v1/animations/preview/abcd-0001", "text/html", "<html>动画</html>", true},
		{"api/v1/palettes/example", "application/json", `{"colors":["#ffffff"]}`, true},
		{"api/v1/icons/example", "image/svg+xml", "<svg/>", true},
		{"api/v1/resources/assets/abc.woff2", "font/woff2", "wOF2\x00\xff\x01", true},
		{"api/v1/resources/assets/abc.png", "image/png", "\x89PNG\x00\xff", true},
		{"api/v1/preview/p123/style.css", "text/css", "body{color:red}", true},
		{"api/v1/animations/runtime.js", "text/javascript", "export function animate(){}", false},
		{"api/v1/resources-evil/preview", "text/html", "private", false},
	} {
		t.Run(tc.path, func(t *testing.T) {
			// Short directory: Unix sockets have a platform-specific path limit.
			dir, err := os.MkdirTemp("", "ppt-proxy-")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			socket := filepath.Join(dir, "worker.sock")
			listener, err := net.Listen("unix", socket)
			if err != nil {
				t.Fatal(err)
			}
			const query = "v=a%2Bb&autoplay=1&loop=1"
			var compressed bytes.Buffer
			gz := gzip.NewWriter(&compressed)
			_, _ = gz.Write([]byte(tc.body))
			_ = gz.Close()
			upstream := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/"+tc.path || r.URL.RawQuery != query {
					t.Errorf("incorrect upstream URL: %s", r.URL)
				}
				for _, name := range []string{"Cookie", "Authorization", "Origin"} {
					if r.Header.Get(name) != "" {
						t.Errorf("forwarded credential: %s", name)
					}
				}
				w.Header().Set("Content-Type", tc.contentType)
				w.Header().Set("Content-Encoding", "gzip")
				w.Header().Set("X-Frame-Options", "DENY")
				w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox allow-scripts; frame-ancestors 'none'")
				w.Header().Set("Set-Cookie", "worker=secret")
				w.Header().Set("Access-Control-Allow-Origin", "*")
				_, _ = w.Write(compressed.Bytes())
			})}
			go func() { _ = upstream.Serve(listener) }()
			defer upstream.Close()
			w := httptest.NewRecorder()
			proxy := newRenderProxy(socket, tc.path, w)
			defer proxy.Transport.(*http.Transport).CloseIdleConnections()
			r := httptest.NewRequest("GET", "https://ppt.fastrd.io/api/projects/project/gateway/"+tc.path+"?"+query, nil)
			r.Header.Set("Accept-Encoding", "gzip")
			r.Header.Set("Cookie", "fastppt_session=secret")
			r.Header.Set("Authorization", "Bearer secret")
			r.Header.Set("Origin", "https://ppt.fastrd.io")
			w.Header().Set("X-Frame-Options", "DENY")
			proxy.ServeHTTP(w, r)
			if w.Code != 200 || w.Header().Get("Content-Type") != tc.contentType || !bytes.Equal(w.Body.Bytes(), compressed.Bytes()) {
				t.Fatalf("response changed: %d %v", w.Code, w.Header())
			}
			wantFrame, wantAncestor := "DENY", "frame-ancestors 'none'"
			if tc.embedded {
				wantFrame, wantAncestor = "SAMEORIGIN", "frame-ancestors 'self'"
			}
			if w.Header().Get("X-Frame-Options") != wantFrame || !strings.Contains(w.Header().Get("Content-Security-Policy"), wantAncestor) {
				t.Fatal(w.Header())
			}
			if !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox allow-scripts") || w.Header().Get("Set-Cookie") != "" || w.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatal(w.Header())
			}
		})
	}
}

func TestRenderProxyAddsFrameAncestors(t *testing.T) {
	proxy := newRenderProxy("unused", "api/v1/animations/preview/demo", httptest.NewRecorder())
	response := &http.Response{Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}
	if err := proxy.ModifyResponse(response); err != nil {
		t.Fatal(err)
	}
	if response.Header.Get("Content-Security-Policy") != "frame-ancestors 'self'" || response.Header.Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatal(response.Header)
	}
}

func TestRenderSandboxMountsLibraryTreeReadOnly(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	if err := os.Mkdir(bin, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"bwrap", "bun"} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin)
	t.Setenv("FASTPPT_RENDER_ROOT", root)
	for _, name := range []string{"resources", "animations", "palettes", "icons", "fonts"} {
		if err := os.MkdirAll(filepath.Join(root, "packages", name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	cmd, err := renderCommand("bun", filepath.Join(root, "apps/render-engine/src/main.ts"), root+"/themes", root+"/project", root+"/runtime")
	if err != nil {
		t.Fatal(err)
	}
	packages := filepath.Join(root, "packages")
	found := false
	for i := 0; i+2 < len(cmd.Args); i++ {
		if cmd.Args[i] == "--ro-bind" && cmd.Args[i+1] == packages && cmd.Args[i+2] == packages {
			found = true
		}
	}
	if !found {
		t.Fatalf("libraries not mounted read-only: %v", cmd.Args)
	}
}

func TestHostedLibraryGateway(t *testing.T) {
	a, _ := fixture(t)
	t.Setenv("FASTPPT_DATA_DIR", t.TempDir())
	if _, err := a.DB.Exec(`INSERT INTO product_projects(id,owner_id,name) VALUES('preview-test','alice','Preview')`); err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp("", "ppt-hosted-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	socket := filepath.Join(dir, "engine.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery != "v=123&autoplay=1&loop=1" {
			t.Errorf("query lost: %s", r.URL)
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		_, _ = io.WriteString(w, "<html>preview</html>")
	})}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close(); delete(a.render.workers, "preview-test") })
	a.render.workers["preview-test"] = &renderProcess{socket: socket, done: make(chan struct{})}
	for _, path := range []string{"preview/p123/", "resources/preview/layout", "animations/preview/demo", "palettes/demo", "icons/demo"} {
		w := call(t, a, "alice", "GET", "/api/projects/preview-test/gateway/api/v1/"+path+"?v=123&autoplay=1&loop=1", "", "")
		if w.Code != 200 || w.Header().Get("X-Frame-Options") != "SAMEORIGIN" || len(w.Header().Values("X-Frame-Options")) != 1 || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") || w.Body.String() != "<html>preview</html>" {
			t.Fatalf("%s: %d %v %s", path, w.Code, w.Header(), w.Body.String())
		}
	}
	if w := call(t, a, "bob", "GET", "/api/projects/preview-test/gateway/api/v1/resources/preview/layout", "", ""); w.Code != 404 {
		t.Fatal(w.Code)
	}
	if w := call(t, a, "alice", "GET", "/api/session", "", ""); w.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatal(w.Header())
	}
}
