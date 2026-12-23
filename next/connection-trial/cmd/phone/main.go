// Command phone is the phone's half without a phone, for measuring between machines. It takes one command a line on
// stdin, the way an app gets them from the system, and prints every change of state.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"ovis.sh/connection-trial/phone"
)

type screen struct {
	mu   sync.Mutex
	last string
}

func (s *screen) Show(state string) {
	var v struct{ Phase, Path, Problem string }
	json.Unmarshal([]byte(state), &v)
	s.mu.Lock()
	defer s.mu.Unlock()
	if now := v.Phase + " " + v.Path + " " + v.Problem; now != s.last {
		s.last = now
		fmt.Println(time.Now().Format("15:04:05.000"), now)
	}
}

func main() {
	dir := flag.String("dir", ".", "where the phone keeps its key and its log")
	flag.Parse()
	p := phone.New(*dir, &screen{})
	for in := bufio.NewScanner(os.Stdin); in.Scan(); {
		word, rest, _ := strings.Cut(strings.TrimSpace(in.Text()), " ")
		n, _ := strconv.Atoi(rest)
		switch word {
		case "scan":
			fmt.Println(p.Scan(rest, "trial phone"))
		case "resume":
			p.Resume()
		case "pause":
			p.Pause()
		case "network":
			p.NetworkChanged(rest)
		case "send": // one answer a second, without waiting
			go func() {
				for i := range n {
					p.Send(strconv.Itoa(i))
					time.Sleep(time.Second)
				}
			}()
		case "push": // an answer from the lock screen
			start := time.Now()
			fmt.Printf("push %q %d ms\n", p.Answer("yes", 30), time.Since(start).Milliseconds())
		case "trial":
			p.Trial(n)
		case "sleep":
			time.Sleep(time.Duration(n) * time.Second)
		case "state":
			var m runtime.MemStats
			runtime.GC()
			runtime.ReadMemStats(&m)
			fmt.Println(p.State(), "goroutines", runtime.NumGoroutine(), "heap", m.HeapAlloc>>20, "MB")
		}
	}
}
