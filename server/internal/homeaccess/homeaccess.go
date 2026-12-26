// Package homeaccess owns the optional HTTPS address other devices use: its
// settings, the DNS record, the certificate, the listener, and the Tailscale
// Serve switch. The plain HTTP listener is not its concern and keeps working
// whatever happens here.
package homeaccess

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/caddyserver/certmagic"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/storage"
)

const (
	// DefaultPort is the HTTPS port a browser uses when an address names none.
	DefaultPort = 443

	addressCheckInterval = time.Minute
	nameCheckInterval    = 10 * time.Minute
	dnsCallTimeout       = 40 * time.Second
	// closeDelay lets the answer to the request that turned HTTPS off, which
	// may itself have come over HTTPS, reach the browser.
	closeDelay = time.Second
	// firstNameCheck leaves DNS time to learn a new address: asking too early
	// makes resolvers remember that there is none.
	firstNameCheck = 15 * time.Second
)

// Which address the name points to.
const (
	AddressLAN       = "lan"
	AddressTailscale = "tailscale"
	AddressFixed     = "fixed"
)

// Settings is what the user chose.
type Settings struct {
	Enabled      bool   `json:"enabled"`
	Provider     string `json:"provider"`
	Name         string `json:"name"`
	AddressMode  string `json:"address_mode"`
	FixedAddress string `json:"fixed_address"`
	Port         int    `json:"port"`
}

// States of the HTTPS address.
const (
	StateOff         = "off"
	StateCertificate = "certificate" // waiting for the first certificate
	StateOn          = "on"
	StateProblem     = "problem" // not reachable; Error says why
)

// Results of looking the name up the way devices on this network do.
const (
	NameUnknown = "unknown"
	NameOK      = "ok"
	NameWaiting = "waiting" // DNS still gives nothing or an older address
	NameBlocked = "blocked" // public DNS has it, this network hides it
)

// Status is the settings with what is happening now. It never holds a token.
type Status struct {
	Settings             Settings        `json:"settings"`
	TokenSaved           bool            `json:"token_saved"`
	State                string          `json:"state"`
	URL                  string          `json:"url"`
	Address              string          `json:"address"`
	LANAddress           string          `json:"lan_address"`
	TailscaleAddress     string          `json:"tailscale_address"`
	Error                string          `json:"error"`
	CertificateExpiresAt int64           `json:"certificate_expires_at"`
	CertificateError     string          `json:"certificate_error"`
	NameCheck            string          `json:"name_check"`
	Tailscale            TailscaleStatus `json:"tailscale"`
}

// Change is a request to save settings and make them true.
type Change struct {
	Settings
	// Token is empty to keep the saved one.
	Token string
	// Replace allows overwriting a name that already points somewhere else.
	Replace bool
}

// Options wires a Manager.
type Options struct {
	DataDir string
	Clock   func() time.Time
	Logger  *slog.Logger
	// NewServer builds the HTTP server that answers on the HTTPS listener.
	NewServer func() *http.Server
	// LocalPort is the port of the plain listener, for Tailscale Serve; 0 when
	// that listener does not answer on 127.0.0.1.
	LocalPort func() int
	// ACMEDirectory replaces Let's Encrypt, for its staging or a test server.
	ACMEDirectory string

	// Test seams; nil and empty use the real thing.
	acme        acmeOptions
	newProvider func(settings Settings, token string) (dnsProvider, error)
	findAddress func(mode string) netip.Addr
	checkName   func(ctx context.Context, name string, want netip.Addr) string
	tailscale   commandRunner
}

// Manager is the only writer of home_access and of the system secret table.
type Manager struct {
	opts    Options
	db      *storage.DB
	secrets *secrets.Manager
	ts      *tailscale

	// op serializes changes and the periodic check; mu guards what Status reads.
	op sync.Mutex

	mu        sync.Mutex
	settings  Settings
	published netip.Addr
	saved     bool
	listener  *listener
	certs     *certificates
	problem   string
	nameCheck string
	checkedAt time.Time

	stop    context.CancelFunc
	done    chan struct{}
	changed chan struct{}
}

type listener struct {
	bind string
	ln   net.Listener
	srv  *http.Server
}

// New loads the stored settings; Start makes them true.
func New(ctx context.Context, db *storage.DB, opts Options) (*Manager, error) {
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	if opts.newProvider == nil {
		opts.newProvider = newDNSProvider
	}
	if opts.findAddress == nil {
		opts.findAddress = findAddress
	}
	if opts.checkName == nil {
		opts.checkName = checkName
	}
	if opts.LocalPort == nil {
		opts.LocalPort = func() int { return 0 }
	}
	sec, err := secrets.New(db, filepath.Join(opts.DataDir, "App_Core.secret.key"), opts.Clock)
	if err != nil {
		return nil, err
	}
	m := &Manager{opts: opts, db: db, secrets: sec, nameCheck: NameUnknown, changed: make(chan struct{}, 1)}
	m.ts = newTailscale(opts.tailscale, opts.LocalPort, opts.Logger)
	row, err := m.load(ctx)
	if err != nil {
		return nil, err
	}
	m.settings, m.published = row.settings, row.published
	m.ts.setOn(row.tailscaleOn)
	m.saved, err = m.hasToken(ctx, row.settings.Provider)
	return m, err
}

// Start begins serving stored settings and keeps the address current. Nothing
// here can stop the server from starting: a failure is a status.
func (m *Manager) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	m.stop, m.done = cancel, make(chan struct{})
	go func() {
		defer close(m.done)
		m.ts.resume(ctx)
		timer := time.NewTimer(0)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-m.changed:
				timer.Reset(firstNameCheck)
			case <-timer.C:
				m.refresh(ctx)
				timer.Reset(addressCheckInterval)
			}
		}
	}()
}

// Close stops the HTTPS listener and the certificate upkeep.
func (m *Manager) Close(ctx context.Context) {
	if m == nil {
		return
	}
	if m.stop != nil {
		m.stop()
		<-m.done
	}
	m.op.Lock()
	defer m.op.Unlock()
	m.ts.close()
	m.mu.Lock()
	ln, certs := m.listener, m.certs
	m.listener, m.certs = nil, nil
	m.mu.Unlock()
	if ln != nil {
		ln.close(ctx)
	}
	certs.close()
}

// TrustsProxy reports whether a peer is the Tailscale Serve proxy the user
// turned on, which forwards from this machine.
func (m *Manager) TrustsProxy(remoteIP string) bool {
	if m == nil || !m.ts.isOn() {
		return false
	}
	ip := net.ParseIP(remoteIP)
	return ip != nil && ip.IsLoopback()
}

// Status reports the settings and what is happening.
func (m *Manager) Status(ctx context.Context) Status {
	ts := m.ts.status(ctx)
	lan, tail := m.opts.findAddress(AddressLAN), m.opts.findAddress(AddressTailscale)
	m.mu.Lock()
	defer m.mu.Unlock()
	st := Status{
		Settings: m.settings, TokenSaved: m.saved, State: StateOff,
		LANAddress: addrText(lan), TailscaleAddress: addrText(tail),
		NameCheck: NameUnknown, Tailscale: ts,
	}
	if !m.settings.Enabled {
		return st
	}
	st.URL = siteURL(m.settings)
	st.Address = addrText(m.published)
	st.Error = m.problem
	st.NameCheck = m.nameCheck
	expires, certErr := m.certs.state()
	st.CertificateError = certErr
	if !expires.IsZero() {
		st.CertificateExpiresAt = expires.UnixMilli()
	}
	switch {
	case m.listener == nil:
		st.State = StateProblem
	case expires.IsZero():
		st.State = StateCertificate
	case !expires.After(m.opts.Clock()):
		st.State = StateProblem
		if st.Error == "" {
			st.Error = "The certificate has run out."
		}
	default:
		st.State = StateOn
	}
	return st
}

// Apply validates a change, makes it true, and saves it. A refused change
// leaves what was running as it was.
func (m *Manager) Apply(ctx context.Context, change Change) error {
	m.op.Lock()
	defer m.op.Unlock()
	next, err := normalize(change.Settings)
	if err != nil {
		return err
	}
	if !next.Enabled {
		if err := m.save(ctx, next, m.published); err != nil {
			return err
		}
		m.mu.Lock()
		m.settings, m.problem = next, ""
		ln, certs := m.listener, m.certs
		m.listener, m.certs = nil, nil
		m.mu.Unlock()
		ln.closeSoon()
		certs.close()
		m.opts.Logger.Info("https for other devices is off")
		return nil
	}
	if next.AddressMode == AddressTailscale && next.Port == DefaultPort && m.ts.isOn() {
		return apperr.Conflict("the Tailscale button already uses this port on the Tailscale address; turn it off first, or use another port", nil)
	}
	token := strings.TrimSpace(change.Token)
	if token == "" {
		if token, err = m.token(ctx, next.Provider); err != nil {
			return err
		}
	}
	address, err := m.address(next)
	if err != nil {
		return err
	}
	provider, err := m.opts.newProvider(next, token)
	if err != nil {
		return err
	}
	provider = redacting(provider, token)

	// The port comes first: it is the cheapest thing to fail and changes nothing.
	ln, reused, err := m.listen(next, address)
	if err != nil {
		return err
	}
	undo := func() {
		if !reused {
			ln.closeSoon()
		}
	}
	dnsCtx, cancel := context.WithTimeout(ctx, dnsCallTimeout)
	defer cancel()
	if !change.Replace && !m.isCurrentName(next) {
		current, err := provider.currentAddresses(dnsCtx)
		if err != nil {
			undo()
			return providerError(next.Provider, err)
		}
		for _, a := range current {
			if a != address {
				undo()
				return apperr.Conflict(next.Name+" already points to "+a.String()+"; turning this on points it at this computer instead",
					map[string]any{"address": a.String()})
			}
		}
	}
	if err := provider.setAddress(dnsCtx, address); err != nil {
		undo()
		return providerError(next.Provider, err)
	}
	if err := m.saveToken(ctx, next.Provider, strings.TrimSpace(change.Token)); err != nil {
		undo()
		return err
	}
	if err := m.save(ctx, next, address); err != nil {
		undo()
		return err
	}
	certs, err := m.startCertificates(next.Name, provider)
	if err != nil {
		undo()
		return err
	}
	m.mu.Lock()
	oldListener, oldCerts := m.listener, m.certs
	m.settings, m.published, m.saved = next, address, true
	m.listener, m.certs, m.problem = ln, certs, ""
	m.nameCheck, m.checkedAt = NameUnknown, time.Time{}
	m.mu.Unlock()
	if !reused {
		oldListener.closeSoon()
	}
	oldCerts.close()
	select {
	case m.changed <- struct{}{}:
	default:
	}
	m.opts.Logger.Info("https for other devices is on", "provider", next.Provider, "address", ln.bind)
	return nil
}

// Forget turns HTTPS off and removes the settings and every saved DNS token.
func (m *Manager) Forget(ctx context.Context) error {
	if err := m.Apply(ctx, Change{Settings: Settings{}}); err != nil {
		return err
	}
	m.op.Lock()
	defer m.op.Unlock()
	if err := m.db.Write(ctx, func(tx storage.Tx) error { return m.secrets.ResetTx(ctx, tx) }); err != nil {
		return err
	}
	m.mu.Lock()
	m.saved = false
	m.mu.Unlock()
	return nil
}

// CheckName looks the name up again now.
func (m *Manager) CheckName(ctx context.Context) {
	m.op.Lock()
	defer m.op.Unlock()
	m.lookUpName(ctx)
}

// SetTailscale turns Tailscale Serve for this server on or off.
func (m *Manager) SetTailscale(ctx context.Context, on bool) error {
	m.op.Lock()
	defer m.op.Unlock()
	m.mu.Lock()
	s := m.settings
	m.mu.Unlock()
	if on && s.Enabled && s.AddressMode == AddressTailscale && s.Port == DefaultPort {
		return apperr.Conflict("your own name already uses this port on the Tailscale address; point it at the home network or turn it off first", nil)
	}
	// Trust is stored before Serve starts and dropped after it stops, so a
	// running proxy is never an untrusted one.
	if on {
		if err := m.saveTailscale(ctx, true); err != nil {
			return err
		}
		if err := m.ts.turnOn(ctx, func() { _ = m.saveTailscale(context.Background(), false) }); err != nil {
			return errors.Join(err, m.saveTailscale(ctx, false))
		}
		return nil
	}
	if err := m.ts.turnOff(ctx); err != nil {
		return err
	}
	return m.saveTailscale(ctx, false)
}

// refresh follows a changed address and starts whatever is not running yet.
func (m *Manager) refresh(ctx context.Context) {
	m.op.Lock()
	defer m.op.Unlock()
	m.mu.Lock()
	settings, published, ln, certs := m.settings, m.published, m.listener, m.certs
	m.mu.Unlock()
	if !settings.Enabled {
		return
	}
	if err := m.bringUp(ctx, settings, published, ln, certs); err != nil {
		if ctx.Err() != nil {
			return
		}
		m.mu.Lock()
		changed := m.problem != err.Error()
		m.problem = err.Error()
		m.mu.Unlock()
		if changed {
			m.opts.Logger.Warn("https for other devices", "error", err.Error())
		}
		return
	}
	m.mu.Lock()
	m.problem = ""
	due := m.nameCheck != NameOK || m.opts.Clock().Sub(m.checkedAt) >= nameCheckInterval
	m.mu.Unlock()
	if due {
		m.lookUpName(ctx)
	}
}

func (m *Manager) bringUp(ctx context.Context, s Settings, published netip.Addr, ln *listener, certs *certificates) error {
	address, err := m.address(s)
	if err != nil {
		return err
	}
	if ln != nil && certs != nil && address == published {
		return nil
	}
	next, reused, err := m.listen(s, address)
	if err != nil {
		return err
	}
	if !reused {
		m.mu.Lock()
		m.listener = next
		m.mu.Unlock()
		ln.closeSoon()
	}
	token, err := m.token(ctx, s.Provider)
	if err != nil {
		return err
	}
	provider, err := m.opts.newProvider(s, token)
	if err != nil {
		return err
	}
	provider = redacting(provider, token)
	if certs == nil {
		// A certificate from the last run works before DNS answers.
		if certs, err = m.startCertificates(s.Name, provider); err != nil {
			return err
		}
		m.mu.Lock()
		m.certs = certs
		m.mu.Unlock()
	}
	if address == published {
		return nil
	}
	dnsCtx, cancel := context.WithTimeout(ctx, dnsCallTimeout)
	defer cancel()
	if err := provider.setAddress(dnsCtx, address); err != nil {
		return providerError(s.Provider, err)
	}
	if err := m.save(ctx, s, address); err != nil {
		return err
	}
	m.mu.Lock()
	m.published, m.nameCheck = address, NameUnknown
	m.mu.Unlock()
	m.opts.Logger.Info("https name follows the new address", "address", address.String())
	return nil
}

func (m *Manager) lookUpName(ctx context.Context) {
	m.mu.Lock()
	s, want := m.settings, m.published
	m.mu.Unlock()
	if !s.Enabled || !want.IsValid() {
		return
	}
	result := m.opts.checkName(ctx, s.Name, want)
	m.mu.Lock()
	m.nameCheck, m.checkedAt = result, m.opts.Clock()
	m.mu.Unlock()
}

// address is where the name should point now.
func (m *Manager) address(s Settings) (netip.Addr, error) {
	if s.AddressMode == AddressFixed {
		return netip.ParseAddr(s.FixedAddress)
	}
	if a := m.opts.findAddress(s.AddressMode); a.IsValid() {
		return a, nil
	}
	if s.AddressMode == AddressTailscale {
		return netip.Addr{}, apperr.NotConfigured("this computer has no Tailscale address; start Tailscale and sign in to it")
	}
	return netip.Addr{}, apperr.NotConfigured("this computer has no home network address; connect it to your network, or enter the address by hand")
}

// listen opens the HTTPS port on the chosen address only, or returns the
// running listener when it is already there. An entered address may belong to a
// router or a container's host, and then every address of this machine is used.
func (m *Manager) listen(s Settings, address netip.Addr) (*listener, bool, error) {
	host := address.String()
	if s.AddressMode == AddressFixed && !isLocalAddress(address) {
		host = ""
	}
	bind := net.JoinHostPort(host, strconv.Itoa(s.Port))
	m.mu.Lock()
	current := m.listener
	m.mu.Unlock()
	if current != nil && current.bind == bind {
		return current, true, nil
	}
	ln, err := net.Listen("tcp", bind)
	if err != nil {
		return nil, false, apperr.New(apperr.CodeConflict, "port "+strconv.Itoa(s.Port)+
			" cannot be used, most likely because another program has it; choose another port, for example 8443", map[string]any{"detail": err.Error()})
	}
	srv := m.opts.NewServer()
	srv.TLSConfig = m.tlsConfig()
	srv.ErrorLog = slog.NewLogLogger(m.opts.Logger.Handler(), slog.LevelDebug)
	go func() {
		if err := srv.ServeTLS(ln, "", ""); err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
			m.opts.Logger.Warn("https listener stopped", "error", err.Error())
		}
	}()
	return &listener{bind: bind, ln: ln, srv: srv}, false, nil
}

func (l *listener) close(ctx context.Context) {
	if l == nil {
		return
	}
	if err := l.srv.Shutdown(ctx); err != nil {
		_ = l.srv.Close()
	}
}

// closeSoon frees the port now and ends open connections a moment later.
func (l *listener) closeSoon() {
	if l == nil {
		return
	}
	_ = l.ln.Close()
	time.AfterFunc(closeDelay, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		l.close(ctx)
	})
}

// isCurrentName reports a name this app already points at this computer.
func (m *Manager) isCurrentName(next Settings) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.published.IsValid() && m.settings.Name == next.Name && m.settings.Provider == next.Provider
}

func (m *Manager) startCertificates(name string, provider certmagic.DNSProvider) (*certificates, error) {
	opts := m.opts.acme
	if opts.directory == "" {
		opts.directory = m.opts.ACMEDirectory
	}
	opts.storage = filepath.Join(m.opts.DataDir, "https")
	opts.logger = m.opts.Logger
	return newCertificates(name, provider, opts)
}

func siteURL(s Settings) string {
	if s.Port == DefaultPort {
		return "https://" + s.Name
	}
	return "https://" + net.JoinHostPort(s.Name, strconv.Itoa(s.Port))
}

func addrText(a netip.Addr) string {
	if !a.IsValid() {
		return ""
	}
	return a.String()
}

// normalize checks settings and fills defaults. Settings that are off may be
// incomplete.
func normalize(s Settings) (Settings, error) {
	s.Provider = strings.TrimSpace(s.Provider)
	s.FixedAddress = strings.TrimSpace(s.FixedAddress)
	name := strings.ToLower(strings.TrimSpace(s.Name))
	name = strings.TrimPrefix(strings.TrimPrefix(name, "https://"), "http://")
	name, _, _ = strings.Cut(name, "/")
	s.Name = strings.TrimSuffix(name, ".")
	if s.Port == 0 {
		s.Port = DefaultPort
	}
	if s.AddressMode == "" {
		s.AddressMode = AddressLAN
	}
	if s.Provider == ProviderDuckDNS && s.Name != "" && !strings.Contains(s.Name, ".") {
		s.Name += duckDNSSuffix
	}
	if s.Port < 1 || s.Port > 65535 {
		return s, apperr.Validation("the port must be from 1 to 65535", "port")
	}
	switch s.AddressMode {
	case AddressLAN, AddressTailscale, AddressFixed:
	default:
		return s, apperr.Validation("unknown address choice", "address_mode")
	}
	if !s.Enabled {
		return s, nil
	}
	if !knownProvider(s.Provider) {
		return s, apperr.Validation("choose where the name is managed", "provider")
	}
	if !validName(s.Name) {
		return s, apperr.Validation("enter a full name such as chronicles.example.com", "name")
	}
	if s.Provider == ProviderDuckDNS && !strings.HasSuffix(s.Name, duckDNSSuffix) {
		return s, apperr.Validation("a DuckDNS name ends in .duckdns.org", "name")
	}
	if s.AddressMode == AddressFixed {
		if a, err := netip.ParseAddr(s.FixedAddress); err != nil || !a.Is4() || a.IsLoopback() || a.IsUnspecified() {
			return s, apperr.Validation("enter an IPv4 address such as 192.168.1.20", "fixed_address")
		}
	}
	return s, nil
}

func validName(name string) bool {
	labels := strings.Split(name, ".")
	if len(labels) < 2 || len(name) > 253 {
		return false
	}
	for _, label := range labels {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' {
				return false
			}
		}
	}
	return true
}
