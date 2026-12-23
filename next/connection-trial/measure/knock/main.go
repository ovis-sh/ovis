// Knock is somebody with a photograph of a used code: many strangers at once keep asking the PC to let them in.
// Only against a PC and a relay of our own. Usage: knock CODE STRANGERS SECONDS
package main

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/tailscale/tailcat"
	"tailscale.com/types/logger"
)

func main() {
	address := tailcat.Addr(strings.Split(os.Args[1], ".")[1])
	strangers, _ := strconv.Atoi(os.Args[2])
	seconds, _ := strconv.Atoi(os.Args[3])
	var knocks, in atomic.Int64
	for range strangers {
		go func() {
			for {
				c := &tailcat.Client{Server: address, Logf: logger.Discard} // a new key every time
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				knocks.Add(1)
				if _, err := c.Ping(ctx); err == nil {
					in.Add(1)
				}
				cancel()
				c.Close()
			}
		}()
	}
	time.Sleep(time.Duration(seconds) * time.Second)
	fmt.Println(knocks.Load(), "knocks,", in.Load(), "let in")
}
