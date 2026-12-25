// Ovis starts this program so that phones reach the PC from anywhere (see package pc). Nobody needs to start it.
package main

import (
	"fmt"
	"log"
	"os"

	"ovis.sh/connection/pc"
)

func main() {
	if len(os.Args) != 2 || os.Args[1] != "serve" {
		fmt.Fprintln(os.Stderr, "usage: ovis-tunnel serve")
		os.Exit(2)
	}
	log.SetFlags(0)
	if err := pc.Run(os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}
