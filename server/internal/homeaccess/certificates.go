package homeaccess

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/caddyserver/certmagic"
	"go.uber.org/zap"
)

// propagationTimeout is long because DuckDNS can take minutes to show a record.
const propagationTimeout = 5 * time.Minute

type acmeOptions struct {
	directory string // empty = Let's Encrypt
	roots     *x509.CertPool
	resolvers []string
	storage   string
	logger    *slog.Logger
}

// certificates gets and renews the certificate of one name. Certmagic retries
// with growing pauses and renews long before the end, by the authority's own
// schedule where it offers one.
type certificates struct {
	name   string
	cache  *certmagic.Cache
	config *certmagic.Config
	cancel context.CancelFunc

	mu      sync.Mutex
	expires time.Time
	err     string
}

func newCertificates(name string, provider certmagic.DNSProvider, opts acmeOptions) (*certificates, error) {
	c := &certificates{name: name}
	// Certmagic's own log would go to stderr; failures arrive as events.
	quiet := zap.NewNop()
	c.cache = certmagic.NewCache(certmagic.CacheOptions{
		GetConfigForCert: func(certmagic.Certificate) (*certmagic.Config, error) { return c.config, nil },
		Logger:           quiet,
	})
	c.config = certmagic.New(c.cache, certmagic.Config{
		Storage: &certmagic.FileStorage{Path: opts.storage},
		Logger:  quiet,
		OnEvent: func(_ context.Context, event string, data map[string]any) error {
			switch event {
			case "cert_obtained":
				c.setError("")
				opts.logger.Info("https certificate received", "renewal", data["renewal"])
			case "cert_failed":
				if err, ok := data["error"].(error); ok && !errors.Is(err, context.Canceled) {
					c.setError(err.Error())
					opts.logger.Warn("https certificate not received; it is tried again", "renewal", data["renewal"], "error", err.Error())
				}
			}
			return nil
		},
	})
	directory, test := certmagic.LetsEncryptProductionCA, certmagic.LetsEncryptStagingCA
	if opts.directory != "" {
		directory, test = opts.directory, opts.directory
	}
	c.config.Issuers = []certmagic.Issuer{certmagic.NewACMEIssuer(c.config, certmagic.ACMEIssuer{
		CA: directory, TestCA: test, Agreed: true, TrustedRoots: opts.roots,
		DisableHTTPChallenge: true, DisableTLSALPNChallenge: true, Logger: quiet,
		DNS01Solver: &certmagic.DNS01Solver{DNSManager: certmagic.DNSManager{
			DNSProvider: provider, PropagationTimeout: propagationTimeout, Resolvers: opts.resolvers, Logger: quiet,
		}},
	})}
	ctx, cancel := context.WithCancel(context.Background())
	c.cancel = cancel
	if err := c.config.ManageAsync(ctx, []string{name}); err != nil {
		cancel()
		c.cache.Stop()
		return nil, err
	}
	return c, nil
}

func (c *certificates) setError(text string) {
	c.mu.Lock()
	c.err = text
	c.mu.Unlock()
}

// state returns the end of the certificate in use (zero before the first one)
// and why the last attempt to get one failed.
func (c *certificates) state() (time.Time, string) {
	if c == nil {
		return time.Time{}, ""
	}
	var expires time.Time
	for _, cert := range c.cache.AllMatchingCertificates(c.name) {
		if cert.Leaf != nil && cert.Leaf.NotAfter.After(expires) {
			expires = cert.Leaf.NotAfter
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return expires, c.err
}

func (c *certificates) close() {
	if c == nil {
		return
	}
	c.cancel()
	c.cache.Stop()
}

// tlsConfig answers with whichever certificate is current, so a new name or a
// renewal needs no new listener.
func (m *Manager) tlsConfig() *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"h2", "http/1.1"},
		GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			m.mu.Lock()
			certs := m.certs
			m.mu.Unlock()
			if certs == nil {
				return nil, errors.New("https is off")
			}
			return certs.config.GetCertificate(hello)
		},
	}
}
