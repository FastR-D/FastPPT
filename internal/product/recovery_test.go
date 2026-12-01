package product

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRecoverCompletedCloudTurn(t *testing.T) {
	t.Setenv("FASTPPT_DATA_DIR", t.TempDir())
	harness := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer alice" {
			t.Error("recovery did not retain the user's identity")
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/runs/remote-run/events":
			respond(w, 200, object{"events": []object{{"sequence": 1, "type": "run.completed", "timestamp": time.Now().UTC().Format(time.RFC3339Nano), "data": object{"output": "done"}}}, "terminal": true})
		case "/sessions/remote-session/files":
			respond(w, 200, object{"revision": "result", "files": []syncFile{{"slides.md", base64.StdEncoding.EncodeToString([]byte("cloud result")), digest("cloud result")}}})
		default:
			t.Error("unexpected Harness path", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer harness.Close()
	t.Setenv("FASTPPT_HARNESS_URL", harness.URL)
	a, _ := fixture(t)
	a.harnessHTTP.Transport = harness.Client().Transport
	w := call(t, a, "alice", "POST", "/api/projects", `{"name":"Recovery"}`, a.Public)
	var p Project
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &p) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	dir, err := a.workspaceDir(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "slides.md"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	baseline, err := snapshotFiles(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err = a.saveRecord(context.Background(), p.ID, "sync", "remote-run", object{"sessionId": "remote-session", "harness": "codex", "state": "pending", "baseline": baseline}); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", a.Public+"/resume", nil)
	r.AddCookie(&http.Cookie{Name: "fastppt_session", Value: "alice"})
	pending, err := a.recoverTurns(r, p, "remote-session")
	if err != nil || !pending {
		t.Fatal(pending, err)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		state := a.record(context.Background(), p.ID, "sync", "remote-run")
		if state["state"] == "complete" {
			if _, following := a.following.Load("remote-run"); following {
				time.Sleep(10 * time.Millisecond)
				continue
			}
			data, err := os.ReadFile(filepath.Join(dir, "slides.md"))
			if err != nil || string(data) != "cloud result" {
				t.Fatal(string(data), err)
			}
			if pending, err = a.recoverTurns(r, p, "remote-session"); err != nil || pending {
				t.Fatal("completed work replayed", pending, err)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("pending cloud result was not recovered")
}
