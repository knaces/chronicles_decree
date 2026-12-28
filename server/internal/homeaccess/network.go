package homeaccess

import (
	"context"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"
)

// tailscaleRange is where Tailscale takes its machines' addresses from.
var tailscaleRange = netip.MustParsePrefix("100.64.0.0/10")

// virtualAdapters are parts of names of adapters other devices cannot reach.
var virtualAdapters = []string{"vethernet", "docker", "wsl", "virtualbox", "vmware", "veth", "br-", "virbr", "zerotier", "wireguard", "nordlynx", "openvpn", "tun", "tap", "wg"}

// findAddress returns this machine's IPv4 address for a mode, or the zero
// address. On the home network the one used for the internet wins.
func findAddress(mode string) netip.Addr {
	ifaces, err := net.Interfaces()
	if err != nil {
		return netip.Addr{}
	}
	var home []netip.Addr
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, raw := range addrs {
			prefix, err := netip.ParsePrefix(raw.String())
			if err != nil {
				continue
			}
			a := prefix.Addr().Unmap()
			if tailscaleRange.Contains(a) {
				if mode == AddressTailscale && strings.Contains(strings.ToLower(iface.Name), "tailscale") {
					return a
				}
				continue
			}
			if a.Is4() && a.IsPrivate() && !isVirtual(iface.Name) {
				home = append(home, a)
			}
		}
	}
	if mode != AddressLAN || len(home) == 0 {
		return netip.Addr{}
	}
	// Connecting a UDP socket sends nothing; it only picks the route.
	if conn, err := net.Dial("udp4", "1.1.1.1:53"); err == nil {
		defer conn.Close()
		if ap, err := netip.ParseAddrPort(conn.LocalAddr().String()); err == nil && slices.Contains(home, ap.Addr()) {
			return ap.Addr()
		}
	}
	return home[0]
}

// NetworkAddress is this machine's address on the home network, or empty.
func NetworkAddress() string { return addrText(findAddress(AddressLAN)) }

func isVirtual(name string) bool {
	name = strings.ToLower(name)
	return slices.ContainsFunc(virtualAdapters, func(part string) bool {
		if len(part) <= 3 {
			return strings.HasPrefix(name, part)
		}
		return strings.Contains(name, part)
	})
}

func isLocalAddress(a netip.Addr) bool {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return false
	}
	return slices.ContainsFunc(addrs, func(raw net.Addr) bool {
		p, err := netip.ParsePrefix(raw.String())
		return err == nil && p.Addr().Unmap() == a
	})
}

// checkName compares what this network's DNS says with what public DNS says.
func checkName(ctx context.Context, name string, want netip.Addr) string {
	public := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, network, "1.1.1.1:53")
	}}
	look := func(r *net.Resolver) ([]netip.Addr, error) {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return r.LookupNetIP(ctx, "ip4", name)
	}
	here, hereErr := look(net.DefaultResolver)
	if has(here, want) {
		return NameOK
	}
	there, thereErr := look(public)
	return judgeName(here, hereErr, there, thereErr, want)
}

func has(list []netip.Addr, want netip.Addr) bool {
	return slices.ContainsFunc(list, func(a netip.Addr) bool { return a.Unmap() == want })
}

func judgeName(here []netip.Addr, hereErr error, there []netip.Addr, thereErr error, want netip.Addr) string {
	switch {
	case has(here, want):
		return NameOK
	case has(there, want) && len(here) == 0 && hereErr != nil:
		return NameBlocked
	case has(there, want), thereErr == nil:
		return NameWaiting
	}
	if dns, ok := thereErr.(*net.DNSError); ok && dns.IsNotFound {
		return NameWaiting
	}
	return NameUnknown
}
