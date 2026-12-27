package provider

import (
	"net"
	"net/netip"
	"net/url"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
)

// ClientHost in an API's base URL means "the computer the user is using". The
// server puts in the address that user connects from each time it calls, so a
// changed LAN address needs no edit.
const ClientHost = "my-computer"

// sharedSpace is the carrier-grade NAT range, which mesh VPNs also use.
var sharedSpace = netip.MustParsePrefix("100.64.0.0/10")

// NoteClientAddress records where the space's user connects from. A request
// that changes something comes from the device in use and always wins; a read
// only fills an empty value, so a second open device does not take over. Only
// loopback and private addresses are kept: the server never calls an internet
// address this way.
func (m *Manager) NoteClientAddress(ip string, active bool) {
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return
	}
	addr = addr.Unmap()
	if !addr.IsLoopback() && !addr.IsPrivate() && !sharedSpace.Contains(addr) {
		return
	}
	value := addr.String()
	if active {
		m.clientAddress.Store(&value)
	} else {
		m.clientAddress.CompareAndSwap(nil, &value)
	}
}

// usesClientHost reports whether the API points at the user's computer.
func usesClientHost(apiRow API) bool {
	if !strings.EqualFold(strings.TrimSpace(apiRow.EndpointMode), "api") {
		return false
	}
	u, err := url.Parse(strings.TrimSpace(apiRow.BaseURL))
	return err == nil && strings.EqualFold(u.Hostname(), ClientHost)
}

// endpointFor is the address a call to the API goes to now.
func (m *Manager) endpointFor(apiRow API) api.Endpoint {
	ep := api.Endpoint{
		Mode:    apiRow.EndpointMode,
		BaseURL: apiRow.BaseURL,
		Host:    apiRow.FixedHost,
		Port:    apiRow.FixedPort,
	}
	if apiRow.Protocol == api.ProtocolChatGPT {
		ep.BaseURL = m.ChatGPT.Endpoints.API // its tokens go nowhere else
		return ep
	}
	address := m.clientAddress.Load()
	if address == nil || !usesClientHost(apiRow) {
		return ep
	}
	u, err := url.Parse(strings.TrimSpace(apiRow.BaseURL))
	if err != nil {
		return ep
	}
	if port := u.Port(); port != "" {
		u.Host = net.JoinHostPort(*address, port)
	} else if strings.Contains(*address, ":") {
		u.Host = "[" + *address + "]"
	} else {
		u.Host = *address
	}
	ep.BaseURL = u.String()
	return ep
}

// checkClientHost fails a call whose user address is not known.
func (m *Manager) checkClientHost(apiRow API) error {
	if usesClientHost(apiRow) && m.clientAddress.Load() == nil {
		return apperr.NotConfigured("this API runs on your computer, but the server has not seen a local network address for it; open the app from that computer")
	}
	return nil
}
