package product

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func apiResult(t *testing.T, a *App, user, method, path string, input any, status int) object {
	t.Helper()
	payload := ""
	if input != nil {
		b, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		payload = string(b)
	}
	w := call(t, a, user, method, path, payload, a.Public)
	if w.Code != status {
		t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body.String())
	}
	var value object
	if strings.HasPrefix(w.Body.String(), "{") {
		if json.Unmarshal(w.Body.Bytes(), &value) != nil {
			t.Fatal("invalid JSON")
		}
	}
	return value
}
func TestCollaborationCloudLifecycle(t *testing.T) {
	a, _ := fixture(t)
	t.Setenv("FASTPPT_DATA_DIR", t.TempDir())
	ctx := context.Background()
	if _, err := a.DB.Exec(schema); err != nil {
		t.Fatal("schema is not idempotent", err)
	}
	team := apiResult(t, a, "alice", "POST", "/api/teams", object{"name": "Research"}, 201)
	teamID := str(team["id"])
	invitation := apiResult(t, a, "alice", "POST", "/api/teams/"+teamID+"/invitations", object{"role": "member"}, 201)
	apiResult(t, a, "bob", "POST", "/api/invitations/"+str(invitation["token"])+"/accept", object{}, 200)
	apiResult(t, a, "bob", "POST", "/api/invitations/"+str(invitation["token"])+"/accept", object{}, 404)
	apiResult(t, a, "bob", "PATCH", "/api/teams/"+teamID+"/members/alice", object{"role": "member"}, 403)
	p := apiResult(t, a, "alice", "POST", "/api/projects", object{"name": "Deck", "teamId": teamID, "visibility": "team"}, 201)
	id := str(p["id"])
	base := "/api/projects/" + id
	access := apiResult(t, a, "bob", "GET", base+"/access", nil, 200)
	if access["myRole"] != "viewer" || access["canWrite"] != false {
		t.Fatal(access)
	}
	apiResult(t, a, "bob", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "slides.md", "content": "bad"}, 403)
	apiResult(t, a, "bob", "POST", base+"/harness/sessions", object{}, 403)
	apiResult(t, a, "bob", "PUT", base+"/records/history/a", object{"revision": 0, "data": object{}}, 403)
	apiResult(t, a, "bob", "POST", base+"/comments", object{"body": "read-only"}, 403)
	apiResult(t, a, "alice", "PATCH", base+"/members/bob", object{"role": "commenter"}, 200)
	apiResult(t, a, "bob", "POST", base+"/comments", object{"body": "Please clarify", "targetType": "slide", "targetRef": object{"path": "slides.md", "slideIndex": 1}}, 200)
	apiResult(t, a, "bob", "GET", base+"/members", nil, 200)
	apiResult(t, a, "alice", "PATCH", base+"/members/bob", object{"role": "editor"}, 200)
	content := "# Cloud deck\n"
	written := apiResult(t, a, "bob", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "slides.md", "content": content}, 200)
	apiResult(t, a, "bob", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "slides.md", "content": "conflict", "expectedRevision": "stale"}, 409)
	if str(written["revision"]) != fileRevision([]byte(content)) {
		t.Fatal("wrong file revision")
	}
	image := apiResult(t, a, "bob", "POST", base+"/gateway/api/v1/workspace/assets/images", object{"name": "a.png", "mediaType": "image/png", "base64": base64.StdEncoding.EncodeToString([]byte{137, 80, 78, 71, 0, 255})}, 201)
	checkpoint := apiResult(t, a, "bob", "POST", base+"/checkpoints", object{"label": "Before review"}, 200)
	apiResult(t, a, "bob", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "slides.md", "content": "# Changed", "expectedRevision": written["revision"]}, 200)
	apiResult(t, a, "bob", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "extra.md", "content": "temporary"}, 200)
	apiResult(t, a, "bob", "POST", base+"/checkpoints/"+str(checkpoint["id"])+"/restore", object{}, 200)
	var backups int
	if err := a.DB.QueryRow(`SELECT count(*) FROM product_checkpoints WHERE project_id=$1 AND source='pre_restore'`, id).Scan(&backups); err != nil || backups != 1 {
		t.Fatal("missing backup", err, backups)
	}
	dir, err := a.workspaceDir(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	read := apiResult(t, a, "bob", "GET", base+"/gateway/api/v1/workspace/files/content?path=slides.md", nil, 200)
	if read["content"] != content {
		t.Fatal("cloud hydration lost content", read)
	}
	if _, err = os.Stat(filepath.Join(dir, str(image["path"]))); err != nil {
		t.Fatal("binary not hydrated", err)
	}
	if _, err = os.Stat(filepath.Join(dir, "extra.md")); !os.IsNotExist(err) {
		t.Fatal("restore did not delete extra file")
	}
	share := apiResult(t, a, "alice", "POST", base+"/shares", object{"permission": "comment", "label": "Review"}, 201)
	public := "/api/shared/" + str(share["token"])
	apiResult(t, a, "", "GET", public, nil, 200)
	apiResult(t, a, "", "POST", public+"/comments", object{"guestName": "Reviewer", "body": "Looks good"}, 200)
	apiResult(t, a, "bob", "GET", base+"/comments", nil, 200)
	apiResult(t, a, "alice", "DELETE", base+"/shares/"+str(share["id"]), nil, 200)
	apiResult(t, a, "", "GET", public, nil, 404)
	apiResult(t, a, "bob", "DELETE", base, nil, 403)
	apiResult(t, a, "alice", "DELETE", base, nil, 200)
	if _, err = os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("workspace retained after delete")
	}
	files, err := cloudFiles(ctx, a.DB, id)
	if err != nil || len(files) != 0 {
		t.Fatal("cloud files retained", err)
	}
	apiResult(t, a, "alice", "DELETE", "/api/teams/"+teamID, nil, 200)
}
func TestAccessRequestsInvitationsAndLegacyCloud(t *testing.T) {
	a, _ := fixture(t)
	t.Setenv("FASTPPT_DATA_DIR", t.TempDir())
	ctx := context.Background()
	p := apiResult(t, a, "alice", "POST", "/api/projects", object{"name": "Private"}, 201)
	id := str(p["id"])
	base := "/api/projects/" + id
	access := apiResult(t, a, "bob", "GET", base+"/access", nil, 200)
	if access["hasAccess"] != false || access["canRequestAccess"] != true {
		t.Fatal(access)
	}
	apiResult(t, a, "bob", "POST", base+"/access-requests", object{"requestedRole": "editor", "message": "Help edit"}, 201)
	apiResult(t, a, "bob", "POST", base+"/access-requests", object{"requestedRole": "editor", "message": "Updated"}, 201)
	var req string
	if err := a.DB.QueryRow(`SELECT id FROM product_access_requests WHERE project_id=$1`, id).Scan(&req); err != nil {
		t.Fatal(err)
	}
	apiResult(t, a, "alice", "POST", base+"/access-requests/"+req+"/decision", object{"decision": "approved"}, 200)
	apiResult(t, a, "alice", "POST", base+"/access-requests/"+req+"/decision", object{"decision": "approved"}, 404)
	access = apiResult(t, a, "bob", "GET", base+"/access", nil, 200)
	if access["myRole"] != "editor" {
		t.Fatal(access)
	}
	dir, err := a.workspaceDir(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "slides.md"), []byte("legacy"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = a.hydrateProjectDir(ctx, id, dir); err != nil {
		t.Fatal(err)
	}
	files, err := cloudFiles(ctx, a.DB, id)
	if err != nil || len(files) != 1 {
		t.Fatal("legacy backfill failed", err)
	}
	baseline, err := snapshotFiles(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err = a.persistFile(ctx, id, "bob", "slides.md", []byte("collaborator"), ""); err != nil {
		t.Fatal(err)
	}
	remote := syncFile{Path: "slides.md", Base64: base64.StdEncoding.EncodeToString([]byte("harness")), SHA256: digest("harness")}
	if err = a.persistAppliedFiles(ctx, id, dir, baseline, object{"files": []syncFile{remote}}); err == nil {
		t.Fatal("Harness silently overwrote collaborator")
	}
	invite := apiResult(t, a, "alice", "POST", base+"/invitations", object{"role": "viewer", "email": "someone@example.test"}, 201)
	apiResult(t, a, "bob", "POST", "/api/invitations/"+str(invite["token"])+"/accept", object{}, 403)
	renewed := apiResult(t, a, "alice", "POST", "/api/invitations/"+str(invite["id"])+"/resend", object{}, 200)
	apiResult(t, a, "bob", "POST", "/api/invitations/"+str(invite["token"])+"/accept", object{}, 404)
	apiResult(t, a, "alice", "DELETE", "/api/invitations/"+str(invite["id"]), nil, 200)
	apiResult(t, a, "bob", "POST", "/api/invitations/"+str(renewed["token"])+"/accept", object{}, 404)
}

func TestCloudOptimisticWritesAcrossInstances(t *testing.T) {
	a, _ := fixture(t)
	ctx := context.Background()
	created := apiResult(t, a, "alice", "POST", "/api/projects", object{"name": "Concurrent"}, 201)
	id := str(created["id"])
	if err := a.persistFile(ctx, id, "alice", "slides.md", []byte("baseline"), ""); err != nil {
		t.Fatal(err)
	}
	other := &App{DB: a.DB}
	results := make(chan error, 2)
	for i, app := range []*App{a, other} {
		go func(index int, app *App) {
			results <- app.persistFile(ctx, id, "alice", "slides.md", []byte{byte('a' + index)}, fileRevision([]byte("baseline")))
		}(i, app)
	}
	success, conflicts := 0, 0
	for range 2 {
		err := <-results
		if err == nil {
			success++
		} else if err == errFileConflict {
			conflicts++
		} else {
			t.Fatal(err)
		}
	}
	if success != 1 || conflicts != 1 {
		t.Fatalf("expected one accepted write and one conflict, got %d and %d", success, conflicts)
	}
}
