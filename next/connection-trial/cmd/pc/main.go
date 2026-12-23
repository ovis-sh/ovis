// Command pc runs the PC's half of the connection trial and shows the code to scan.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"ovis.sh/connection-trial/pc"
	"rsc.io/qr"
)

func main() {
	home, _ := os.UserHomeDir()
	dir := flag.String("dir", filepath.Join(home, ".ovis-connection-trial"), "where the key, the phones and the answers are kept")
	to := flag.String("to", "", "the one local address to offer, like 127.0.0.1:7317; without it only the trial's own page answers")
	relay := flag.String("relay", "", "file with a relay of our own (a DERPRegion as JSON); without it the nearest of Tailscale's")
	useIroh := flag.Bool("iroh", false, "use iroh instead of Tailcat (chosen when DIR is new)")
	irohRelay := flag.String("iroh-relay", "", "URL of an iroh relay; without it the nearest of n0's")
	text := flag.Bool("text", false, "print codes as text instead of a picture, for the measuring scripts")
	verbose := flag.Bool("v", false, "print the tunnel's own log")
	flag.Parse()

	opt := pc.Options{Dir: *dir, Target: *to, Verbose: *verbose}
	if *useIroh {
		opt.Iroh = &pc.Iroh{Relay: *irohRelay}
	}
	if *relay != "" {
		b, err := os.ReadFile(*relay)
		if err == nil {
			err = json.Unmarshal(b, &opt.Region)
		}
		if err != nil {
			fatal(err)
		}
	}
	p, err := pc.Start(context.Background(), opt)
	if err != nil {
		fatal(err)
	}
	show := draw
	if *text {
		show = func(code string) { fmt.Println(code) }
	}
	fmt.Println("Enter shows a code for one phone (good for 10 minutes). \"list\", \"remove NAME\", Ctrl-C.")
	if len(p.Devices()) == 0 {
		show(p.Code())
	}
	for in := bufio.NewScanner(os.Stdin); in.Scan(); {
		word, rest, _ := strings.Cut(strings.TrimSpace(in.Text()), " ")
		switch word {
		case "":
			show(p.Code())
		case "list":
			fmt.Println(strings.Join(p.Devices(), "\n"))
		case "remove":
			fmt.Println(p.Remove(rest))
		}
	}
	select {} // no terminal: keep serving
}

// draw shows the code with half blocks, dark on light whatever the terminal's colours are.
func draw(text string) {
	c, err := qr.Encode(text, qr.L)
	if err != nil {
		fatal(err)
	}
	var b strings.Builder
	for y := -2; y < c.Size+2; y += 2 {
		b.WriteString("\x1b[30;107m")
		for x := -2; x < c.Size+2; x++ {
			b.WriteString([]string{" ", "▀", "▄", "█"}[bit(c.Black(x, y))+2*bit(c.Black(x, y+1))])
		}
		b.WriteString("\x1b[0m\n")
	}
	fmt.Print(b.String())
}

func bit(b bool) int {
	if b {
		return 1
	}
	return 0
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}
