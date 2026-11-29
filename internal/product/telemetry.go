package product

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	telemetryBatchSize = 20
	telemetryQueueSize = 256
	telemetryInterval  = 10 * time.Second
)

type activityEvent struct {
	IdempotencyKey string    `json:"idempotency_key"`
	Subject        string    `json:"subject"`
	Module         string    `json:"module"`
	MetricType     string    `json:"metric_type"`
	Value          int       `json:"value"`
	ResourceID     string    `json:"resource_id,omitempty"`
	OccurredAt     time.Time `json:"occurred_at"`
}

// Telemetry is best effort: a full queue or a failed batch is dropped. A single
// worker bounds memory and network concurrency without delaying user requests.
type telemetryReporter struct {
	endpoint, clientID, secret string
	client                     *http.Client
	queue                      chan activityEvent
	cancel                     context.CancelFunc
	done                       chan struct{}
}

func newTelemetryReporter(issuer, clientID, secret string) *telemetryReporter {
	if strings.TrimSpace(issuer) == "" || strings.TrimSpace(clientID) == "" || strings.TrimSpace(secret) == "" {
		return nil
	}
	t := &telemetryReporter{
		endpoint: strings.TrimRight(issuer, "/") + "/api/v1/telemetry/events",
		clientID: clientID, secret: secret,
		client: &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
		queue: make(chan activityEvent, telemetryQueueSize),
		done:  make(chan struct{}),
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.cancel = cancel
	go func() {
		ticker := time.NewTicker(telemetryInterval)
		defer ticker.Stop()
		t.run(ctx, ticker.C)
	}()
	return t
}

func (t *telemetryReporter) close() {
	if t != nil {
		t.cancel()
		<-t.done
	}
}

func (a *App) recordActivity(u User, module, metric string, value int, resource string) {
	if a.telemetry == nil || u.Subject == "" {
		return
	}
	event := activityEvent{Subject: u.Subject, Module: module, MetricType: metric, Value: value, ResourceID: resource, OccurredAt: time.Now().UTC()}
	select {
	case <-a.telemetry.done:
		return
	default:
	}
	select {
	case a.telemetry.queue <- event:
	default:
	}
}

func (t *telemetryReporter) run(ctx context.Context, ticks <-chan time.Time) {
	defer close(t.done)
	batch := make([]activityEvent, 0, telemetryBatchSize)
	flush := func() {
		if len(batch) != 0 {
			t.flush(ctx, batch)
			batch = batch[:0]
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case event := <-t.queue:
			event.IdempotencyKey = randomID()
			batch = append(batch, event)
			if len(batch) >= telemetryBatchSize {
				flush()
			}
		case <-ticks:
			flush()
		}
	}
}

func (t *telemetryReporter) flush(ctx context.Context, events []activityEvent) {
	payload, err := json.Marshal(struct {
		Events []activityEvent `json:"events"`
	}{events})
	if err != nil {
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.endpoint, bytes.NewReader(payload))
	if err != nil {
		return
	}
	req.SetBasicAuth(url.QueryEscape(t.clientID), url.QueryEscape(t.secret))
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.client.Do(req)
	if err == nil {
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	}
}

// This metric counts separator lines, including Slidev frontmatter delimiters,
// rather than parsing slides. A markdown file without separators counts as one.
func countSlideSeparators(content string) int {
	count := 0
	for line := range strings.SplitSeq(content, "\n") {
		if strings.TrimSpace(line) == "---" {
			count++
		}
	}
	return max(1, count)
}

var telemetryModule = regexp.MustCompile(`^[a-z0-9._-]{1,64}$`)

func (a *App) telemetryActivity(w http.ResponseWriter, r *http.Request, u User) {
	if r.Method != http.MethodPost {
		problem(w, 405, "method not allowed")
		return
	}
	var in struct {
		Module     string `json:"module"`
		MetricType string `json:"metric_type"`
		Value      int    `json:"value"`
		ResourceID string `json:"resource_id"`
	}
	if !body(w, r, &in) {
		return
	}
	limit := 0
	switch in.MetricType {
	case "active_seconds":
		limit = 300
	case "exports_count":
		limit = 10
	}
	if in.Value < 1 || in.Value > limit || !telemetryModule.MatchString(in.Module) || !utf8.ValidString(in.ResourceID) || utf8.RuneCountInString(in.ResourceID) > 128 || strings.ContainsRune(in.ResourceID, 0) {
		problem(w, 400, "活动指标无效")
		return
	}
	a.recordActivity(u, in.Module, in.MetricType, in.Value, in.ResourceID)
	respond(w, 202, object{"ok": true})
}
