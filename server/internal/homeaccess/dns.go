package homeaccess

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/caddyserver/certmagic"
	"github.com/libdns/cloudflare"
	"github.com/libdns/desec"
	"github.com/libdns/libdns"
	"go.uber.org/zap"

	"chronicles-decree/server/internal/apperr"
)

// Places that can manage the name.
const (
	ProviderDuckDNS    = "duckdns"
	ProviderCloudflare = "cloudflare"
	ProviderDeSEC      = "desec"

	duckDNSSuffix = ".duckdns.org"
	addressTTL    = 5 * time.Minute
)

var providers = []string{ProviderDuckDNS, ProviderCloudflare, ProviderDeSEC}

func knownProvider(id string) bool { return slices.Contains(providers, id) }

// dnsProvider writes the certificate's proof record and the name's address.
type dnsProvider interface {
	certmagic.DNSProvider
	// currentAddresses lists where the name points now, when the name could
	// already be in use for something else.
	currentAddresses(ctx context.Context) ([]netip.Addr, error)
	setAddress(ctx context.Context, address netip.Addr) error
}

func newDNSProvider(s Settings, token string) (dnsProvider, error) {
	switch s.Provider {
	case ProviderDuckDNS:
		return &duckDNS{name: s.Name, token: token, endpoint: "https://www.duckdns.org/update", client: http.DefaultClient}, nil
	case ProviderCloudflare:
		return &zoneProvider{name: s.Name, api: &cloudflare.Provider{APIToken: token}}, nil
	case ProviderDeSEC:
		return &zoneProvider{name: s.Name, api: &desec.Provider{Token: token}}, nil
	}
	return nil, apperr.Validation("choose where the name is managed", "provider")
}

// zoneAPI is what the libdns packages offer; another provider is one more case
// in newDNSProvider.
type zoneAPI interface {
	libdns.RecordGetter
	libdns.RecordAppender
	libdns.RecordDeleter
}

type zoneProvider struct {
	name string
	api  zoneAPI
	zone string // found by DNS on first use; tests set it
}

func (z *zoneProvider) AppendRecords(ctx context.Context, zone string, recs []libdns.Record) ([]libdns.Record, error) {
	return z.api.AppendRecords(ctx, zone, recs)
}

func (z *zoneProvider) DeleteRecords(ctx context.Context, zone string, recs []libdns.Record) ([]libdns.Record, error) {
	return z.api.DeleteRecords(ctx, zone, recs)
}

// pointers returns the zone and the records that decide where the name leads.
func (z *zoneProvider) pointers(ctx context.Context) (string, []libdns.Record, error) {
	if z.zone == "" {
		zone, err := certmagic.FindZoneByFQDN(ctx, zap.NewNop(), z.name, certmagic.RecursiveNameservers(nil))
		if err != nil {
			return "", nil, fmt.Errorf("find the domain of %s: %w", z.name, err)
		}
		z.zone = zone
	}
	all, err := z.api.GetRecords(ctx, z.zone)
	if err != nil {
		return "", nil, err
	}
	var out []libdns.Record
	for _, rec := range all {
		rr := rec.RR()
		name := strings.TrimSuffix(libdns.AbsoluteName(rr.Name, z.zone), ".")
		if strings.EqualFold(name, z.name) && (rr.Type == "A" || rr.Type == "AAAA" || rr.Type == "CNAME") {
			out = append(out, rec)
		}
	}
	return z.zone, out, nil
}

func (z *zoneProvider) currentAddresses(ctx context.Context) ([]netip.Addr, error) {
	_, recs, err := z.pointers(ctx)
	if err != nil {
		return nil, err
	}
	var out []netip.Addr
	for _, rec := range recs {
		rr := rec.RR()
		if a, err := netip.ParseAddr(rr.Data); err == nil {
			out = append(out, a)
		} else {
			return nil, apperr.Conflict(z.name+" is already an alias of "+strings.TrimSuffix(rr.Data, ".")+"; choose another name", nil)
		}
	}
	return out, nil
}

// setAddress replaces the name's records. A new record rather than an edited
// one, because an edit keeps Cloudflare's proxy on and that cannot reach a
// home address.
func (z *zoneProvider) setAddress(ctx context.Context, address netip.Addr) error {
	zone, old, err := z.pointers(ctx)
	if err != nil {
		return err
	}
	if len(old) > 0 {
		if _, err := z.api.DeleteRecords(ctx, zone, old); err != nil {
			return err
		}
	}
	_, err = z.api.AppendRecords(ctx, zone, []libdns.Record{libdns.Address{
		Name: libdns.RelativeName(z.name+".", zone), IP: address, TTL: addressTTL,
	}})
	if err != nil && len(old) > 0 {
		// The name keeps leading where it did. The time for the call may be up.
		back, cancel := context.WithTimeout(context.WithoutCancel(ctx), dnsCallTimeout)
		defer cancel()
		if _, backErr := z.api.AppendRecords(back, zone, old); backErr != nil {
			return fmt.Errorf("%w; the earlier address of %s could not be put back: %w", err, z.name, backErr)
		}
	}
	return err
}

// duckDNS is written here because the ready-made package prints the request,
// token included, in its errors.
type duckDNS struct {
	name, token string
	endpoint    string
	client      *http.Client
}

func (d *duckDNS) update(ctx context.Context, values url.Values) error {
	host := strings.TrimSuffix(d.name, duckDNSSuffix)
	values.Set("domains", host[strings.LastIndexByte(host, '.')+1:])
	values.Set("token", d.token)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.endpoint+"?"+values.Encode(), nil)
	if err != nil {
		return errors.New("DuckDNS request could not be built")
	}
	res, err := d.client.Do(req)
	if err != nil {
		// url.Error names the whole address, and the token is in it.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("DuckDNS did not answer: %w", err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 256))
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("DuckDNS answered HTTP %d", res.StatusCode)
	}
	if !strings.HasPrefix(string(body), "OK") {
		return errDuckDNSRefused
	}
	return nil
}

var errDuckDNSRefused = errors.New("DuckDNS refused the name or the token")

func (d *duckDNS) AppendRecords(ctx context.Context, _ string, recs []libdns.Record) ([]libdns.Record, error) {
	for _, rec := range recs {
		if err := d.update(ctx, url.Values{"txt": {rec.RR().Data}}); err != nil {
			return nil, err
		}
	}
	return recs, nil
}

func (d *duckDNS) DeleteRecords(ctx context.Context, _ string, recs []libdns.Record) ([]libdns.Record, error) {
	return recs, d.update(ctx, url.Values{"txt": {""}, "clear": {"true"}})
}

// currentAddresses is empty: a DuckDNS name always points somewhere from the
// moment it is made, so that says nothing about it being in use.
func (d *duckDNS) currentAddresses(context.Context) ([]netip.Addr, error) { return nil, nil }

// setAddress clears first, since an update leaves an old IPv6 address in place.
func (d *duckDNS) setAddress(ctx context.Context, address netip.Addr) error {
	if err := d.update(ctx, url.Values{"clear": {"true"}}); err != nil {
		return err
	}
	return d.update(ctx, url.Values{"ip": {address.String()}})
}

// redactingProvider keeps the token out of every error, whatever a provider
// package puts in it.
type redactingProvider struct {
	dnsProvider
	token string
}

func redacting(p dnsProvider, token string) dnsProvider {
	return &redactingProvider{dnsProvider: p, token: token}
}

func (r *redactingProvider) clean(err error) error {
	if err == nil || r.token == "" || !strings.Contains(err.Error(), r.token) {
		return err
	}
	return errors.New(strings.ReplaceAll(err.Error(), r.token, "[token]"))
}

func (r *redactingProvider) AppendRecords(ctx context.Context, zone string, recs []libdns.Record) ([]libdns.Record, error) {
	out, err := r.dnsProvider.AppendRecords(ctx, zone, recs)
	return out, r.clean(err)
}

func (r *redactingProvider) DeleteRecords(ctx context.Context, zone string, recs []libdns.Record) ([]libdns.Record, error) {
	out, err := r.dnsProvider.DeleteRecords(ctx, zone, recs)
	return out, r.clean(err)
}

func (r *redactingProvider) currentAddresses(ctx context.Context) ([]netip.Addr, error) {
	out, err := r.dnsProvider.currentAddresses(ctx)
	return out, r.clean(err)
}

func (r *redactingProvider) setAddress(ctx context.Context, a netip.Addr) error {
	return r.clean(r.dnsProvider.setAddress(ctx, a))
}

// providerError turns a provider's failure into something to act on.
func providerError(provider string, err error) error {
	if _, ok := apperr.From(err); ok {
		return err
	}
	text := err.Error()
	refused := errors.Is(err, errDuckDNSRefused) || strings.Contains(text, "HTTP 401") || strings.Contains(text, "HTTP 403") ||
		strings.Contains(text, "Invalid token") || strings.Contains(text, "Invalid request headers")
	msg := "the DNS provider could not be updated: " + text
	switch {
	case provider == ProviderDuckDNS && refused:
		msg = "DuckDNS refused this name or token. Check both on duckdns.org."
	case provider == ProviderCloudflare && strings.Contains(text, "expected 1 zone"):
		msg = "The Cloudflare token cannot see this domain. It needs the permissions Zone: Read and DNS: Edit for it."
	case provider == ProviderCloudflare && refused:
		msg = "Cloudflare refused the token. It needs the permissions Zone: Read and DNS: Edit for this domain."
	case provider == ProviderDeSEC && refused:
		msg = "deSEC refused the token. Check that it may change this domain."
	case errors.Is(err, context.DeadlineExceeded):
		msg = "The DNS provider did not answer in time. Try again in a moment."
	}
	return apperr.New(apperr.CodeValidation, msg, map[string]any{"detail": text})
}
