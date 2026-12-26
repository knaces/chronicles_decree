// Package httpapi is the single HTTP edge: route registration metadata,
// middleware, strict JSON decoding, the typed error envelope, auth/space
// guards, the base routes, and static-host fallback.
package httpapi

import (
	"reflect"
	"strings"
)

// Access classifies how the edge guards a route.
type Access string

const (
	// AccessPublic routes need no session.
	AccessPublic Access = "public"
	// AccessSession routes authenticate an account and pin its space.
	AccessSession Access = "session"
	// AccessAdmin routes authenticate an active admin account (no space pin).
	AccessAdmin Access = "admin"
)

// NoRequest is the request type for routes with no request body (GET/etc).
// Route.Request is never nil; docsgen can treat reflect.TypeOf(NoRequest{})
// as "no request body".
type NoRequest struct{}

// Empty is the empty JSON object used as request (optional body) or response.
type Empty struct{}

// HandlerFunc is the typed handler signature registered for a route.
type HandlerFunc[Req any, Res any] func(c *Call, req Req) (Res, error)

// Route is the registration metadata for one API route. Request and Response
// are never nil; a bodyless route uses NoRequest.
type Route struct {
	Method   string
	Path     string
	Access   Access
	Summary  string
	Request  reflect.Type
	Response reflect.Type
	Stream   bool
}

// RouteModule registers one domain's routes into the shared registry. Domain
// route files export a Register<Domain>Routes function with this shape and are
// wired once by cmd/chronicles and docsgen through Deps.Modules.
type RouteModule func(reg *Registry, deps Deps)

// IsNoRequest reports whether t is the NoRequest sentinel type.
func IsNoRequest(t reflect.Type) bool {
	return t == reflect.TypeOf(NoRequest{})
}

// IsEmpty reports whether t is the Empty sentinel type.
func IsEmpty(t reflect.Type) bool {
	return t == reflect.TypeOf(Empty{})
}

type segment struct {
	literal string
	param   string
}

type registeredRoute struct {
	Route
	segments     []segment
	invoke       func(c *Call) (any, error)
	invokeStream func(c *Call) error
}

// Registry holds registered routes in registration order.
type Registry struct {
	routes []registeredRoute
}

// NewRegistry creates an empty route registry.
func NewRegistry() *Registry {
	return &Registry{}
}

// Routes returns the registered route metadata in registration order.
func (r *Registry) Routes() []Route {
	out := make([]Route, len(r.routes))
	for i, rt := range r.routes {
		out[i] = rt.Route
	}
	return out
}

// Register adds a typed route. It is a package-level generic (methods cannot
// have type parameters) and records reflect types for docs generation.
func Register[Req any, Res any](reg *Registry, method, path, summary string, access Access, handler HandlerFunc[Req, Res]) {
	reqType := reflect.TypeOf((*Req)(nil)).Elem()
	resType := reflect.TypeOf((*Res)(nil)).Elem()
	noRequest := IsNoRequest(reqType)
	optionalBody := IsEmpty(reqType)
	segs := parsePattern(path)
	rt := registeredRoute{
		Route: Route{
			Method:   method,
			Path:     path,
			Access:   access,
			Summary:  summary,
			Request:  reqType,
			Response: resType,
		},
		segments: segs,
	}
	rt.invoke = func(c *Call) (any, error) {
		var req Req
		if !noRequest {
			if err := decodeBody(c, reqType, &req, optionalBody); err != nil {
				return nil, err
			}
		}
		res, err := handler(c, req)
		if err != nil {
			return nil, err
		}
		return res, nil
	}
	reg.routes = append(reg.routes, rt)
}

// RegisterStream adds a typed streaming/raw route. Request/Response metadata
// is recorded for docsgen, but the handler owns writing the HTTP response
// (for example text/event-stream or raw bytes) and returns only an error. The
// edge never wraps a successful stream response in JSON.
func RegisterStream[Req any, Res any](reg *Registry, method, path, summary string, access Access, handler func(c *Call, req Req) error) {
	reqType := reflect.TypeOf((*Req)(nil)).Elem()
	resType := reflect.TypeOf((*Res)(nil)).Elem()
	noRequest := IsNoRequest(reqType)
	optionalBody := IsEmpty(reqType)
	segs := parsePattern(path)
	rt := registeredRoute{
		Route: Route{
			Method:   method,
			Path:     path,
			Access:   access,
			Summary:  summary,
			Request:  reqType,
			Response: resType,
			Stream:   true,
		},
		segments: segs,
	}
	rt.invokeStream = func(c *Call) error {
		var req Req
		if !noRequest {
			if err := decodeBody(c, reqType, &req, optionalBody); err != nil {
				return err
			}
		}
		return handler(c, req)
	}
	reg.routes = append(reg.routes, rt)
}

func parsePattern(path string) []segment {
	if path == "" || path == "/" {
		return nil
	}
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	segs := make([]segment, 0, len(parts))
	for _, p := range parts {
		if len(p) > 2 && p[0] == '{' && p[len(p)-1] == '}' {
			segs = append(segs, segment{param: p[1 : len(p)-1]})
			continue
		}
		segs = append(segs, segment{literal: p})
	}
	return segs
}

// matchPath matches request path segments against the route pattern,
// returning captured params on success.
func matchPattern(segs []segment, path string) (map[string]string, bool) {
	parts := splitPath(path)
	if len(parts) != len(segs) {
		return nil, false
	}
	var params map[string]string
	for i, seg := range segs {
		part := parts[i]
		if seg.param == "" {
			if part != seg.literal {
				return nil, false
			}
			continue
		}
		if part == "" {
			return nil, false
		}
		if params == nil {
			params = make(map[string]string)
		}
		params[seg.param] = part
	}
	if params == nil {
		params = map[string]string{}
	}
	return params, true
}

func splitPath(path string) []string {
	if path == "" || path == "/" {
		return nil
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return strings.Split(strings.TrimPrefix(path, "/"), "/")
}

func firstSegment(path string) string {
	parts := splitPath(path)
	if len(parts) == 0 {
		return ""
	}
	return parts[0]
}

type routeMatch struct {
	route  *registeredRoute
	params map[string]string
}

// lookup finds the route serving method+path. When no route matches the
// method but a pattern matches the path, knownPath is true with allowed
// methods for the 405 response.
func (r *Registry) lookup(method, path string) (m *routeMatch, allowed []string, knownPath bool) {
	seen := map[string]bool{}
	for i := range r.routes {
		rt := &r.routes[i]
		params, ok := matchPattern(rt.segments, path)
		if !ok {
			continue
		}
		knownPath = true
		if !seen[rt.Method] {
			seen[rt.Method] = true
			allowed = append(allowed, rt.Method)
		}
		if rt.Method == method && m == nil {
			m = &routeMatch{route: rt, params: params}
		}
	}
	return m, allowed, knownPath
}
