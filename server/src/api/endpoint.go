package api

import (
	"context"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
)

var hostnamePattern = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$`)

func normalizedEndpoint(ep EndpointConfig) EndpointConfig {
	ep.Mode = strings.ToLower(strings.TrimSpace(ep.Mode))
	if ep.Mode == "" {
		ep.Mode = "api"
	}
	ep.Scheme = strings.ToLower(strings.TrimSpace(ep.Scheme))
	if ep.Scheme == "" {
		ep.Scheme = "http"
	}
	ep.Client.Source = strings.ToLower(strings.TrimSpace(ep.Client.Source))
	if ep.Client.Source == "" {
		ep.Client.Source = "auto"
	}
	return ep
}

func validateEndpointConfig(spec ProviderSpec, ep EndpointConfig) error {
	ep = normalizedEndpoint(ep)
	if !providerSupportsEndpoint(spec, ep.Mode) {
		return fmt.Errorf("%w: provider %q does not support endpoint mode %q",
			apperr.ErrValidation, spec.Key, ep.Mode)
	}
	switch ep.Mode {
	case "api":
		return nil
	case "bridge":
		return fmt.Errorf("%w: browser inference bridge is not implemented yet", apperr.ErrValidation)
	case "fixed":
		if err := validateEndpointHost(ep.Host); err != nil {
			return err
		}
		if ep.Port == 0 {
			return fmt.Errorf("%w: endpoint port is required for fixed mode", apperr.ErrValidation)
		}
		return validatePortScheme(ep.Port, ep.Scheme)
	case "client":
		if ep.Port == 0 {
			ep.Port = spec.DefaultLocalPort
		}
		if ep.Port == 0 {
			return fmt.Errorf("%w: endpoint port is required for client mode", apperr.ErrValidation)
		}
		if err := validatePortScheme(ep.Port, ep.Scheme); err != nil {
			return err
		}
		switch ep.Client.Source {
		case "auto", "proxy", "remote", "hint":
			return nil
		default:
			return fmt.Errorf("%w: invalid client address source %q", apperr.ErrValidation, ep.Client.Source)
		}
	default:
		return fmt.Errorf("%w: invalid endpoint mode %q", apperr.ErrValidation, ep.Mode)
	}
}

func validateEndpointHost(host string) error {
	host = strings.TrimSpace(host)
	host = strings.Trim(host, "[]")
	if host == "" {
		return fmt.Errorf("%w: endpoint host is required", apperr.ErrValidation)
	}
	if strings.ContainsAny(host, "/?#@") {
		return fmt.Errorf("%w: endpoint host must not contain a path, query, or credentials", apperr.ErrValidation)
	}
	if net.ParseIP(host) != nil {
		return nil
	}
	if host == "localhost" || hostnamePattern.MatchString(host) {
		return nil
	}
	return fmt.Errorf("%w: invalid endpoint host %q", apperr.ErrValidation, host)
}

func validatePortScheme(port int, scheme string) error {
	if port < 1 || port > 65535 {
		return fmt.Errorf("%w: endpoint port must be 1..65535", apperr.ErrValidation)
	}
	if scheme != "http" && scheme != "https" {
		return fmt.Errorf("%w: endpoint scheme must be http or https", apperr.ErrValidation)
	}
	return nil
}

func endpointBaseURL(scheme, host string, port int) string {
	host = strings.TrimSpace(host)
	host = strings.Trim(host, "[]")
	return scheme + "://" + net.JoinHostPort(host, strconv.Itoa(port))
}

func resolveEndpoint(ctx context.Context, protocol, baseURL string, ep EndpointConfig) (string, string, string, error) {
	ep = normalizedEndpoint(ep)
	spec, err := validateProvider(protocol)
	if err != nil {
		return "", "", "", err
	}
	if !providerSupportsEndpoint(spec, ep.Mode) {
		return "", "", "", fmt.Errorf("%w: provider %q does not support endpoint mode %q",
			apperr.ErrValidation, spec.Key, ep.Mode)
	}
	switch ep.Mode {
	case "api":
		base := strings.TrimSpace(baseURL)
		if base == "" {
			return "", "api", "", fmt.Errorf("%w: API base URL is required for api endpoint mode", apperr.ErrValidation)
		}
		return base, "api", "", nil
	case "fixed":
		if err := validateEndpointHost(ep.Host); err != nil {
			return "", "fixed", "", err
		}
		if err := validatePortScheme(ep.Port, ep.Scheme); err != nil {
			return "", "fixed", "", err
		}
		return endpointBaseURL(ep.Scheme, ep.Host, ep.Port), "fixed", "", nil
	case "client":
		port := ep.Port
		if port == 0 {
			port = spec.DefaultLocalPort
		}
		if err := validatePortScheme(port, ep.Scheme); err != nil {
			return "", "client", "", err
		}
		info := ClientInfoFrom(ctx)
		ip, source, err := ResolveClientAddress(info, ep.Client.Source, ep.Client.TrustProxy)
		if err != nil {
			return "", "client", "", err
		}
		return endpointBaseURL(ep.Scheme, ip, port), source, ip, nil
	case "bridge":
		return "", "bridge", "", fmt.Errorf("%w: browser inference bridge is not implemented yet", apperr.ErrValidation)
	default:
		return "", ep.Mode, "", fmt.Errorf("%w: invalid endpoint mode %q", apperr.ErrValidation, ep.Mode)
	}
}
