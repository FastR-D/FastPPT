package product

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLiveLocalFastHarness(t *testing.T) {
	tokenFile := os.Getenv("LIVE_FASTHARNESS_TOKEN_FILE")
	if tokenFile == "" {
		t.Skip("LIVE_FASTHARNESS_TOKEN_FILE is required for a real model turn")
	}
	t.Setenv("FASTPPT_HARNESS_URL", localHarnessEndpoint)
	t.Setenv("FASTPPT_HARNESS_TOKEN_FILE", tokenFile)
	t.Setenv("FASTPPT_HARNESS_TOKEN", "")
	t.Setenv("FASTHARNESS_TOKEN", "")
	t.Setenv("FASTPPT_DATA_DIR", t.TempDir())
	themes, err := filepath.Abs("../../themes")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("FASTPPT_THEMES_DIR", themes)
	a, _ := fixture(t)
	result := func(method, path string, payload any, status int) object {
		t.Helper()
		var raw string
		if payload != nil {
			encoded, _ := json.Marshal(payload)
			raw = string(encoded)
		}
		response := call(t, a, "alice", method, path, raw, a.Public)
		var value object
		if response.Code != status || json.Unmarshal(response.Body.Bytes(), &value) != nil {
			t.Fatalf("%s %s: %d %s", method, path, response.Code, response.Body.String())
		}
		return value
	}
	project := result("POST", "/api/projects", object{"name": "FastHarness live PPT"}, 201)
	id := str(project["id"])
	base := "/api/projects/" + id + "/gateway/api/v1"
	result("PUT", base+"/workspace/files/content", object{"path": "slides.md", "content": "---\ntheme: default\n---\n# Initial smoke-test deck\n"}, 200)
	status := result("GET", base+"/harnesses/codex/status", nil, 200)
	if status["status"] != "available" || obj(status["capabilities"])["mcp"] != true {
		t.Fatalf("local workspace and MCP unavailable: %v", status)
	}
	profile := object{
		"version": 1, "artifactRoute": "edit-slidev", "conversationMode": "edit-deck",
		"communicationIntent": "briefing", "narrativeMode": "briefing", "language": "en-US",
		"reviewPolicy": "fast", "audience": "Bridge verification", "theme": object{"mode": "preserve-source"},
		"preservation": object{},
	}
	session := result("POST", base+"/sessions", object{"harness": "codex", "title": "Local bridge", "profile": profile}, 201)
	content := "Call the fastppt_workspace read_slides tool for slides.md. Then use the write_slides MCP tool to replace slides.md with this small synthetic deck, preserving the newlines: '\n# Bridge verified\n\nLOCAL_PPT_WRITE_17\n'. Add a normal Slidev frontmatter if appropriate. Do not use shell commands. After the tool confirms the write, reply with LOCAL_PPT_DONE."
	run := result("POST", base+"/sessions/codex/"+str(session["sessionId"])+"/messages", object{"content": content, "requestId": "bridge-ppt-live"}, 202)
	runID := str(run["runId"])
	checked := map[string]bool{}
	usedWrite := false
	for deadline := time.Now().Add(3 * time.Minute); time.Now().Before(deadline); time.Sleep(450 * time.Millisecond) {
		read := result("GET", "/api/projects/"+id+"/harness/runs/"+runID+"/events", nil, 200)
		for _, raw := range array(read["events"]) {
			event := obj(raw)
			data := obj(event["data"])
			if data["title"] == "fastppt_workspace/write_slides" {
				usedWrite = true
			}
			if event["type"] != "approval.requested" {
				continue
			}
			approval := str(data["approvalId"])
			if !checked[approval] {
				if !strings.Contains(str(data["reason"]), "fastppt_workspace") {
					t.Fatalf("unexpected confirmation: %v", data)
				}
				result("POST", base+"/approvals/"+runID+":"+approval+"/decision", object{"decision": "approve"}, 200)
				checked[approval] = true
			}
		}
		state := a.record(t.Context(), id, "sync", runID)
		if state["state"] == "pending" {
			continue
		}
		file := result("GET", base+"/workspace/files/content?path=slides.md", nil, 200)
		if state["state"] != "complete" || !strings.Contains(str(file["content"]), "LOCAL_PPT_WRITE_17") {
			t.Fatalf("model update did not reach the project, sync=%v", state["state"])
		}
		if !usedWrite || len(checked) == 0 {
			t.Fatal("FastPPT sync completed without using an approved MCP write tool")
		}
		return
	}
	t.Fatal("FastPPT run did not finish")
}
