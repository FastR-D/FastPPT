package product

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func receiveActivityBatch(t *testing.T, batches <-chan []activityEvent) []activityEvent {
	t.Helper()
	select {
	case batch := <-batches:
		return batch
	case <-time.After(2 * time.Second):
		t.Fatal("telemetry did not flush")
		return nil
	}
}

func TestTelemetryBatchAndBasicAuth(t *testing.T) {
	batches := make(chan []activityEvent, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, secret, ok := r.BasicAuth()
		id, _ = url.QueryUnescape(id)
		secret, _ = url.QueryUnescape(secret)
		if !ok || id != "fastppt" || secret != "secret+%: space" {
			t.Error("missing client Basic Auth")
		}
		if r.Method != "POST" || r.URL.Path != "/issuer/api/v1/telemetry/events" || r.Header.Get("Content-Type") != "application/json" {
			t.Error("incorrect telemetry request", r.Method, r.URL.Path, r.Header)
		}
		var payload struct {
			Events []activityEvent `json:"events"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		batches <- payload.Events
		w.WriteHeader(200)
	}))
	defer server.Close()
	reporter := newTelemetryReporter(server.URL+"/issuer/", "fastppt", "secret+%: space")
	defer reporter.close()
	if reporter.client.Timeout != 4*time.Second || telemetryInterval != 10*time.Second {
		t.Fatal("incorrect timeout or flush interval")
	}
	a := &App{telemetry: reporter}
	for i := 0; i < telemetryBatchSize; i++ {
		a.recordActivity(User{ID: "local-id", Subject: "cas-subject"}, "slides", "edits_count", 1, "project")
	}
	batch := receiveActivityBatch(t, batches)
	if len(batch) != telemetryBatchSize {
		t.Fatalf("got %d events", len(batch))
	}
	keys := map[string]bool{}
	for _, e := range batch {
		if e.Subject != "cas-subject" || e.Module != "slides" || e.MetricType != "edits_count" || e.Value != 1 || e.ResourceID != "project" || e.OccurredAt.IsZero() {
			t.Fatal("incorrect event", e)
		}
		if e.IdempotencyKey == "" || keys[e.IdempotencyKey] {
			t.Fatal("missing or duplicate idempotency key")
		}
		keys[e.IdempotencyKey] = true
	}
}

func TestTelemetryPeriodicFlush(t *testing.T) {
	batches := make(chan []activityEvent, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Events []activityEvent `json:"events"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		batches <- payload.Events
		w.WriteHeader(503) // Failure must not prevent the next periodic batch.
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	reporter := &telemetryReporter{endpoint: server.URL, client: server.Client(), queue: make(chan activityEvent), cancel: cancel, done: make(chan struct{})}
	ticks := make(chan time.Time)
	go reporter.run(ctx, ticks)
	defer reporter.close()
	for i := 0; i < 2; i++ {
		reporter.queue <- activityEvent{Subject: "subject", MetricType: "active_seconds", Value: 60}
		ticks <- time.Now()
		if batch := receiveActivityBatch(t, batches); len(batch) != 1 || batch[0].Value != 60 {
			t.Fatal("incorrect periodic batch", batch)
		}
	}
	ticks <- time.Now()
	// The next send synchronizes with the worker after the empty tick.
	reporter.queue <- activityEvent{Subject: "subject"}
	select {
	case <-batches:
		t.Fatal("empty batch was sent")
	default:
	}
}

func TestTelemetryDoesNotBlock(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
	}))
	defer server.Close()
	defer close(release)
	reporter := newTelemetryReporter(server.URL, "client", "secret+%: space")
	defer reporter.close()
	a := &App{telemetry: reporter}
	for i := 0; i < telemetryBatchSize; i++ {
		a.recordActivity(User{Subject: "subject"}, "slides", "edits_count", 1, "project")
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("batch did not start")
	}
	finished := make(chan struct{})
	go func() {
		for i := 0; i < telemetryQueueSize*10; i++ {
			a.recordActivity(User{Subject: "subject"}, "slides", "edits_count", 1, "project")
		}
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(time.Second):
		t.Fatal("telemetry blocked the caller")
	}
	if len(reporter.queue) != telemetryQueueSize {
		t.Fatal("queue is not bounded")
	}
}

func TestTelemetryUnconfigured(t *testing.T) {
	for _, config := range [][3]string{{"", "id", "secret+%: space"}, {"https://issuer", "", "secret+%: space"}, {"https://issuer", "id", ""}} {
		reporter := newTelemetryReporter(config[0], config[1], config[2])
		if reporter != nil {
			reporter.close()
			t.Fatal("unconfigured reporter should be a no-op")
		}
		a := &App{telemetry: reporter}
		a.recordActivity(User{Subject: "subject"}, "portal", "documents_created", 1, "project")
		a.Close()
	}
}

func TestCountSlideSeparators(t *testing.T) {
	for _, tc := range []struct {
		content string
		want    int
	}{
		{"", 1}, {"# One slide", 1}, {"# A\n---\n# B", 1},
		{"---\ntheme: default\n---\n# A\n---\n# B", 3},
		{"---\r\n# A\r\n  --- \r\n# B\r\n---", 3},
		{"inline --- text\n----\n--\n# A", 1},
	} {
		if got := countSlideSeparators(tc.content); got != tc.want {
			t.Errorf("countSlideSeparators(%q) = %d, want %d", tc.content, got, tc.want)
		}
	}
}

func TestTelemetryActivityValidation(t *testing.T) {
	for _, tc := range []struct {
		name, method, contentType, payload string
		status                             int
	}{
		{"active minimum", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":1}`, 202},
		{"active maximum", "POST", "application/json", `{"module":"files","metric_type":"active_seconds","value":300,"resource_id":"project"}`, 202},
		{"export minimum", "POST", "application/json", `{"module":"export","metric_type":"exports_count","value":1}`, 202},
		{"export maximum", "POST", "application/json", `{"module":"export","metric_type":"exports_count","value":10}`, 202},
		{"active too high", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":301}`, 400},
		{"export too high", "POST", "application/json", `{"module":"export","metric_type":"exports_count","value":11}`, 400},
		{"zero", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":0}`, 400},
		{"negative", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":-1}`, 400},
		{"fraction", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":1.5}`, 400},
		{"missing value", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds"}`, 400},
		{"null value", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":null}`, 400},
		{"server metric", "POST", "application/json", `{"module":"slides","metric_type":"edits_count","value":1}`, 400},
		{"spoofed subject", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":60,"subject":"other"}`, 400},
		{"bad module", "POST", "application/json", `{"module":"bad module","metric_type":"active_seconds","value":60}`, 400},
		{"missing module", "POST", "application/json", `{"metric_type":"active_seconds","value":60}`, 400},
		{"long resource", "POST", "application/json", fmt.Sprintf(`{"module":"chat","metric_type":"active_seconds","value":60,"resource_id":%q}`, strings.Repeat("a", 129)), 400},
		{"null resource character", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":60,"resource_id":"\u0000"}`, 400},
		{"trailing JSON", "POST", "application/json", `{"module":"chat","metric_type":"active_seconds","value":60} {}`, 400},
		{"malformed", "POST", "application/json", `{`, 400},
		{"content type", "POST", "text/plain", `{}`, 415},
		{"wrong method", "GET", "", "", 405},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &App{telemetry: &telemetryReporter{queue: make(chan activityEvent, 1), done: make(chan struct{})}}
			r := httptest.NewRequest(tc.method, "/api/telemetry/activity", strings.NewReader(tc.payload))
			r.Header.Set("Content-Type", tc.contentType)
			w := httptest.NewRecorder()
			a.telemetryActivity(w, r, User{ID: "local", Subject: "central"})
			if w.Code != tc.status {
				t.Fatalf("got %d, want %d: %s", w.Code, tc.status, w.Body.String())
			}
			if tc.status == 202 {
				event := <-a.telemetry.queue
				if event.Subject != "central" || event.Value < 1 {
					t.Fatal("incorrect identity or value", event)
				}
			} else if len(a.telemetry.queue) != 0 {
				t.Fatal("invalid activity was queued")
			}
		})
	}
}

func TestTelemetryActivityAuthentication(t *testing.T) {
	a := &App{Public: "http://127.0.0.1:4318"}
	const payload = `{"module":"chat","metric_type":"active_seconds","value":60}`
	if w := call(t, a, "", "POST", "/api/telemetry/activity", payload, a.Public); w.Code != 401 {
		t.Fatal("anonymous telemetry accepted", w.Code)
	}
	if w := call(t, a, "", "POST", "/api/telemetry/activity", payload, "https://other.test"); w.Code != 403 {
		t.Fatal("cross-origin telemetry accepted", w.Code)
	}
}

func TestTelemetryActivityAuthenticatedRoute(t *testing.T) {
	a, _ := fixture(t)
	apiResult(t, a, "alice", "POST", "/api/telemetry/activity", object{"module": "chat", "metric_type": "active_seconds", "value": 60}, 202)
	apiResult(t, a, "alice", "POST", "/api/telemetry/activity", object{"module": "export", "metric_type": "exports_count", "value": 11}, 400)
}

func TestTelemetryMutationEvents(t *testing.T) {
	a, _ := fixture(t)
	t.Setenv("FASTPPT_DATA_DIR", t.TempDir())
	a.telemetry.close()
	// Inspect queued events before the asynchronous worker consumes them.
	reporter := &telemetryReporter{queue: make(chan activityEvent, telemetryQueueSize), done: make(chan struct{}), cancel: func() {}}
	a.telemetry = reporter
	t.Cleanup(func() { close(reporter.done) })
	p := apiResult(t, a, "alice", "POST", "/api/projects", object{"name": "Telemetry"}, 201)
	base := "/api/projects/" + str(p["id"])
	apiResult(t, a, "alice", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "slides.md", "content": "---\ntheme: default\n---\n# A\n---\n# B"}, 200)
	apiResult(t, a, "alice", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "slides.md", "content": "conflict", "expectedRevision": "stale"}, 409)
	apiResult(t, a, "alice", "PUT", base+"/gateway/api/v1/workspace/files/content", object{"path": "notes.txt", "content": "plain text"}, 200)
	apiResult(t, a, "alice", "POST", base+"/comments", object{"body": "Thread"}, 200)
	var thread string
	if err := a.DB.QueryRow("SELECT id FROM product_comment_threads WHERE project_id=$1", str(p["id"])).Scan(&thread); err != nil {
		t.Fatal(err)
	}
	apiResult(t, a, "alice", "POST", base+"/comments/"+thread+"/messages", object{"body": "Reply"}, 200)
	apiResult(t, a, "alice", "PATCH", base+"/comments/"+thread, object{"status": "resolved"}, 200)
	share := apiResult(t, a, "alice", "POST", base+"/shares", object{"permission": "comment"}, 201)
	apiResult(t, a, "", "POST", "/api/shared/"+str(share["token"])+"/comments", object{"guestName": "Guest", "body": "No CAS subject"}, 200)
	cp := apiResult(t, a, "alice", "POST", base+"/checkpoints", object{"label": "Snapshot"}, 200)
	apiResult(t, a, "alice", "POST", base+"/checkpoints/"+str(cp["id"])+"/restore", object{}, 200)
	want := []struct {
		module, metric string
		value          int
	}{
		{"portal", "documents_created", 1},
		{"slides", "edits_count", 1},
		{"slides", "slides_edited", 3},
		{"slides", "edits_count", 1},
		{"collaboration", "comments_count", 1},
		{"collaboration", "comments_count", 1},
		{"collaboration", "shares_created", 1},
		{"collaboration", "checkpoints_created", 1},
	}
	if len(reporter.queue) != len(want) {
		t.Fatalf("got %d events, want %d", len(reporter.queue), len(want))
	}
	for _, expected := range want {
		event := <-reporter.queue
		if event.Subject != "alice" || event.ResourceID != str(p["id"]) || event.Module != expected.module || event.MetricType != expected.metric || event.Value != expected.value {
			t.Fatalf("got %+v, want %+v", event, expected)
		}
	}
}
