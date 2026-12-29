package httpapi

import (
	"context"
	"errors"
	"net"
	"path/filepath"
	"runtime"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/homeaccess"
	"chronicles-decree/server/internal/syscontrol"
)

// What a run's options may fix of the listen address (Deps.ListenFixed).
const (
	ListenFixedAddress = "address"
	ListenFixedPort    = "port"
)

// ServerSetup is what the first setup asks about the server: the values now,
// and what is needed to explain the choices. The same choices stay under
// Server.
type ServerSetup struct {
	// Listen is the configured address; the server may still answer on another.
	Listen string `json:"listen"`
	// ListenFixed says what of it this run's options set: "address", "port" or "".
	ListenFixed string `json:"listen_fixed"`
	// NetworkAddress is this machine on the home network, empty when it has
	// none or when the client is on another machine.
	NetworkAddress string `json:"network_address"`
	// DataDir is empty for a client on another machine that is not signed in.
	DataDir string `json:"data_dir"`
	OS      string `json:"os"`
	// Remote: this client is on another machine, so listening on this computer
	// only would lock it out.
	Remote            bool `json:"remote"`
	MeaningAllowed    bool `json:"meaning_allowed"`
	ServerCompression bool `json:"server_compression"`
	CompanionUsed     bool `json:"companion_used"`
	// CompanionInstalled is false also while that is not known yet.
	CompanionInstalled bool `json:"companion_installed"`
	// CompanionCommand installs the companion: set while it is missing, for the
	// same clients as DataDir.
	CompanionCommand string `json:"companion_command"`
}

func (h *handlers) serverSetup(c *Call) (ServerSetup, error) {
	values, err := h.deps.Resolver.Application(c.Context)
	if err != nil {
		return ServerSetup{}, err
	}
	listen, err := h.listenAddress(c.Context, values)
	if err != nil {
		return ServerSetup{}, err
	}
	comp := h.deps.Companion.Status()
	setup := ServerSetup{
		Listen:             listen,
		ListenFixed:        h.deps.ListenFixed,
		OS:                 runtime.GOOS,
		Remote:             !c.Client.Loopback,
		MeaningAllowed:     configBool(values, "vectors.allowed"),
		ServerCompression:  configBool(values, "compression.server.enabled"),
		CompanionUsed:      configBool(values, "companion.enabled"),
		CompanionInstalled: comp.PackagesDir != "" || comp.Liveness,
	}
	if c.Client.Loopback || c.Authenticated {
		setup.CompanionCommand = comp.SetupCommand
		setup.NetworkAddress = homeaccess.NetworkAddress()
		if setup.DataDir, err = filepath.Abs(h.deps.DataDir); err != nil {
			return ServerSetup{}, apperr.Internal(err)
		}
	}
	return setup, nil
}

func (h *handlers) adminServerSetup(c *Call, _ NoRequest) (ServerSetup, error) {
	if h.deps.Resolver == nil {
		return ServerSetup{}, apperr.Internal(errors.New("httpapi: resolver is not configured"))
	}
	return h.serverSetup(c)
}

// listenAddress is the address the server should listen on: the configured one
// with what this run's options replace.
func (h *handlers) listenAddress(ctx context.Context, values map[string]any) (string, error) {
	if h.deps.ListenAddress != nil {
		return h.deps.ListenAddress(ctx)
	}
	address, _ := configString(values, "server.listen")
	return address, nil
}

// applyFirstSettings saves the server settings chosen with the first account
// and answers on the chosen address. It runs before the account exists, so a
// refused choice leaves the setup where it was. It returns the audit detail to
// record once there is an account.
func (h *handlers) applyFirstSettings(c *Call, req SetupRequest) (map[string]any, error) {
	if len(req.Settings) == 0 {
		return nil, nil
	}
	if h.deps.SystemConfig == nil || h.deps.Resolver == nil {
		return nil, apperr.Internal(errors.New("httpapi: system config is not configured"))
	}
	patch, err := config.ExpandPatch(req.Settings)
	if err != nil {
		return nil, err
	}
	listen, moves := configString(patch, "server.listen")
	if moves && req.Password == "" && !onlyThisMachine(listen) {
		return nil, apperr.Validation("a password is required, because other devices sign in with it", "password")
	}
	before, err := h.deps.SystemConfig.GetAll(c.Context)
	if err != nil {
		return nil, err
	}
	revision, err := h.deps.SystemConfig.Revision(c.Context)
	if err != nil {
		return nil, err
	}
	resp, detail, err := h.applySystemConfig(c, SystemConfigPatchRequest{ExpectedRevision: revision, Patch: req.Settings})
	if err != nil {
		return nil, err
	}
	if !moves || h.deps.SysControl == nil {
		return detail, nil
	}
	if err := h.deps.SysControl.Relisten(c.Context); err != nil {
		// Keep the address that works, also for the next start.
		back := SystemConfigPatchRequest{ExpectedRevision: resp.Revision, Clear: []string{"server.listen"}}
		if old, ok := configString(before, "server.listen"); ok {
			back = SystemConfigPatchRequest{ExpectedRevision: resp.Revision, Patch: map[string]any{"server.listen": old}}
		}
		if _, _, backErr := h.applySystemConfig(c, back); backErr != nil {
			return nil, errors.Join(err, backErr)
		}
		return nil, apperr.Conflict("the server could not listen on "+listen+", so it stays where it was: "+err.Error(), nil)
	}
	return detail, nil
}

func onlyThisMachine(listen string) bool {
	host, _, err := net.SplitHostPort(listen)
	return err == nil && (host == "localhost" || isLoopbackIP(host))
}

// listenMoved reports whether the server should answer on another address than
// it does now.
func (h *handlers) listenMoved(ctx context.Context, values map[string]any) (bool, error) {
	want, err := h.listenAddress(ctx, values)
	if err != nil {
		return false, err
	}
	return !syscontrol.SameAddress(want, h.deps.SysControl.Listen()), nil
}
