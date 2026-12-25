package tunnel

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
)

// relayAt finds the relay that a setting names: "https://relay.example.com" (also with a port, "?stun=3478" and, for a
// certificate it signed itself, "&cert=sha256-raw:…"), or "free" for the nearest that Tailcat offers. Of "free" it also
// says which one it took ("free:5"), so that the PC stays where its phones look for it.
func relayAt(ctx context.Context, name string) (*tailcfg.DERPRegion, string, error) {
	if free, ok := strings.CutPrefix(name, "free"); ok {
		info := tailcat.ConnInfo{RegionID: -1}
		if at, ok := strings.CutPrefix(free, ":"); ok {
			n, err := strconv.Atoi(at)
			if err != nil || n < 1 {
				return nil, "", fmt.Errorf("no such relay: %q", name)
			}
			info.RegionID = tailcfg.DERPRegionID(n)
		}
		if err := info.Expand(ctx, tailcat.ExpandForServer); err != nil {
			return nil, "", err
		}
		region := info.Region[0]
		return region, fmt.Sprintf("free:%d", region.RegionID), nil
	}
	u, err := url.Parse(name)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return nil, "", fmt.Errorf("not a relay: %q", name)
	}
	node := &tailcfg.DERPNode{Name: "1a", RegionID: 1, HostName: u.Hostname(), CertName: u.Query().Get("cert")}
	for text, port := range map[string]*int{u.Port(): &node.DERPPort, u.Query().Get("stun"): &node.STUNPort} {
		if text == "" {
			continue
		}
		if *port, err = strconv.Atoi(text); err != nil {
			return nil, "", fmt.Errorf("not a relay: %q", name)
		}
	}
	return &tailcfg.DERPRegion{RegionID: 1, RegionCode: "ovis", Nodes: []*tailcfg.DERPNode{node}}, name, nil
}
