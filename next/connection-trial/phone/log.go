package phone

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Numbers sums up a list of times in milliseconds.
type Numbers struct{ N, P50, P95, Max int64 }

func numbers(ms []int64) Numbers {
	if len(ms) == 0 {
		return Numbers{}
	}
	s := slices.Sorted(slices.Values(ms))
	at := func(percent int) int64 { return s[(len(s)*percent+99)/100-1] }
	return Numbers{int64(len(s)), at(50), at(95), s[len(s)-1]}
}

// Note writes something only the app knows into the log, such as the battery's level.
func (p *Phone) Note(kind, text string) { p.log(map[string]any{"Kind": kind, "Text": text}) }

func (p *Phone) log(event map[string]any) {
	p.mu.Lock()
	defer p.mu.Unlock()
	event["At"] = time.Now().Format(time.RFC3339Nano)
	event["Network"] = p.network
	b, _ := json.Marshal(event)
	f, err := os.OpenFile(filepath.Join(p.dir, "log.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	f.Write(append(b, '\n'))
	f.Close()
}

// readLog brings the page's numbers back after a restart.
func (p *Phone) readLog() {
	f, err := os.Open(filepath.Join(p.dir, "log.jsonl"))
	if err != nil {
		return
	}
	defer f.Close()
	for s := bufio.NewScanner(f); s.Scan(); {
		var e struct {
			Kind, Reason string
			Ms           int64
		}
		if json.Unmarshal(s.Bytes(), &e) != nil {
			continue
		}
		switch {
		case e.Kind == "answered":
			p.answered = append(p.answered, e.Ms)
		case e.Kind == "connected" && (e.Reason == "resume" || e.Reason == "trial"):
			p.resumes = append(p.resumes, e.Ms)
		}
	}
}

// sendLog hands the PC what it has not seen of the log, so the numbers of two days on a phone end up where they are
// read, without anybody sending a file.
func (p *Phone) sendLog(ctx context.Context, web *http.Client) error {
	f, err := os.Open(filepath.Join(p.dir, "log.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	defer f.Close()
	p.mu.Lock()
	from := p.saved.LogSent
	p.mu.Unlock()
	f.Seek(from, io.SeekStart)
	news, err := io.ReadAll(io.LimitReader(f, 512<<10))
	if err != nil || len(news) == 0 {
		return err
	}
	news = news[:bytes.LastIndexByte(news, '\n')+1]
	reply, cancel := context.WithTimeout(ctx, replyWithin)
	defer cancel()
	if err := call(reply, web, "POST", "log", news, nil); err != nil {
		return err
	}
	p.mu.Lock()
	p.saved.LogSent = from + int64(len(news))
	p.save()
	p.mu.Unlock()
	return nil
}
