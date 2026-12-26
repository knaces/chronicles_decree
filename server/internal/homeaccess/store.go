package homeaccess

import (
	"context"
	"errors"
	"net/netip"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

type storedRow struct {
	settings    Settings
	published   netip.Addr
	tailscaleOn bool
}

func (m *Manager) load(ctx context.Context) (storedRow, error) {
	var (
		row       storedRow
		published string
	)
	s := &row.settings
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT enabled, provider, name, address_mode, fixed_address, port, published_address, tailscale_on
			FROM home_access WHERE id = 1`).Scan(
			&s.Enabled, &s.Provider, &s.Name, &s.AddressMode, &s.FixedAddress, &s.Port, &published, &row.tailscaleOn)
	})
	if err != nil && !errors.Is(err, storage.ErrNoRows) {
		return row, err
	}
	if s.Port == 0 {
		s.Port = DefaultPort
	}
	if s.AddressMode == "" {
		s.AddressMode = AddressLAN
	}
	row.published, _ = netip.ParseAddr(published)
	return row, nil
}

func (m *Manager) save(ctx context.Context, s Settings, published netip.Addr) error {
	now := m.opts.Clock().UTC().UnixMilli()
	return m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO home_access
			(id, enabled, provider, name, address_mode, fixed_address, port, published_address, updated_at)
			VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, provider = excluded.provider,
				name = excluded.name, address_mode = excluded.address_mode, fixed_address = excluded.fixed_address,
				port = excluded.port, published_address = excluded.published_address, updated_at = excluded.updated_at`,
			s.Enabled, s.Provider, s.Name, s.AddressMode, s.FixedAddress, s.Port, addrText(published), now)
		return err
	})
}

func (m *Manager) saveTailscale(ctx context.Context, on bool) error {
	now := m.opts.Clock().UTC().UnixMilli()
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO home_access (id, tailscale_on, updated_at) VALUES (1, ?, ?)
			ON CONFLICT(id) DO UPDATE SET tailscale_on = excluded.tailscale_on, updated_at = excluded.updated_at`, on, now)
		return err
	})
	if err == nil {
		m.ts.setOn(on)
	}
	return err
}

func secretName(provider string) string { return "home_access." + provider }

func (m *Manager) hasToken(ctx context.Context, provider string) (bool, error) {
	if provider == "" {
		return false, nil
	}
	_, err := m.secrets.Get(ctx, secretName(provider))
	if apperr.Is(err, apperr.CodeNotFound) {
		return false, nil
	}
	return err == nil, err
}

func (m *Manager) token(ctx context.Context, provider string) (string, error) {
	token, _, err := m.secrets.Decrypt(ctx, secretName(provider))
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", apperr.Validation("enter the token", "token")
	}
	return token, err
}

// saveToken stores a newly entered token and drops those of other providers.
func (m *Manager) saveToken(ctx context.Context, provider, token string) error {
	if token != "" {
		if _, err := m.secrets.Set(ctx, secretName(provider), token, ""); err != nil {
			return err
		}
	}
	for _, other := range providers {
		if other == provider {
			continue
		}
		if err := m.secrets.Delete(ctx, secretName(other), nil); err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return err
		}
	}
	return nil
}
