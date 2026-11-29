package product

import (
	"context"
	"encoding/json"
	"github.com/gorilla/websocket"
	"net"
	"net/http"
	"sync"
	"time"
)

func (a *App) events(w http.ResponseWriter, r *http.Request, p Project) {
	worker, err := a.render.worker(r.Context(), p.ID)
	if err != nil {
		problem(w, 503, "渲染工作进程暂不可用")
		return
	}
	dialer := websocket.Dialer{NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "unix", worker.socket)
	}, HandshakeTimeout: 10 * time.Second}
	upstream, _, err := dialer.DialContext(r.Context(), "ws://127.0.0.1/api/v1/events", nil)
	if err != nil {
		problem(w, 502, "无法连接渲染事件")
		return
	}
	defer upstream.Close()
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == a.Public }}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(16384)
	var mu sync.Mutex
	topics := map[string]bool{}
	closed := make(chan struct{})
	renderEvents := make(chan object, 64)
	workerClosed := make(chan struct{})
	go func() {
		defer close(workerClosed)
		for {
			var event object
			if upstream.ReadJSON(&event) != nil {
				return
			}
			select {
			case renderEvents <- event:
			case <-closed:
				return
			case <-r.Context().Done():
				return
			}
		}
	}()
	go func() {
		defer close(closed)
		for {
			var input struct {
				Type   string   `json:"type"`
				Topics []string `json:"topics"`
			}
			if conn.ReadJSON(&input) != nil {
				return
			}
			if input.Type != "subscribe" || len(input.Topics) > 100 {
				return
			}
			mu.Lock()
			topics = map[string]bool{}
			for _, topic := range input.Topics {
				topics[topic] = true
			}
			mu.Unlock()
			if upstream.WriteJSON(input) != nil {
				return
			}
		}
	}()
	var after int64
	_ = a.DB.QueryRowContext(r.Context(), "SELECT COALESCE(max(sequence),0) FROM product_events WHERE project_id=$1", p.ID).Scan(&after)
	ticker := time.NewTicker(300 * time.Millisecond)
	defer ticker.Stop()
	authTicker := time.NewTicker(30 * time.Second)
	defer authTicker.Stop()
	var sequence int64
	for {
		select {
		case <-closed:
			return
		case <-workerClosed:
			return
		case event := <-renderEvents:
			if event["type"] == "subscribed" {
				event["sequence"] = sequence
			} else {
				sequence++
				event["sequence"] = sequence
			}
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if conn.WriteJSON(event) != nil {
				return
			}
		case <-r.Context().Done():
			return
		case <-authTicker.C:
			user, _, err := a.authenticate(r)
			if err != nil {
				return
			}
			current, err := a.loadProject(r.Context(), p.ID)
			if err != nil || current.Archived {
				return
			}
			access, err := a.resolveAccess(r.Context(), user, current)
			if err != nil || !access.CanRead {
				return
			}
		case <-ticker.C:
			rows, err := a.DB.QueryContext(r.Context(), "SELECT sequence,topic,event FROM product_events WHERE project_id=$1 AND sequence>$2 ORDER BY sequence LIMIT 500", p.ID, after)
			if err != nil {
				return
			}
			for rows.Next() {
				var seq int64
				var topic string
				var raw []byte
				if rows.Scan(&seq, &topic, &raw) != nil {
					rows.Close()
					return
				}
				after = seq
				mu.Lock()
				send := topics[topic]
				mu.Unlock()
				if !send {
					continue
				}
				var event object
				if json.Unmarshal(raw, &event) != nil {
					continue
				}
				sequence++
				event["sequence"] = sequence
				event["topic"] = topic
				_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if conn.WriteJSON(event) != nil {
					rows.Close()
					return
				}
			}
			rows.Close()
		}
	}
}
