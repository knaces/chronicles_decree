// Image driver registry: one adapter per provider backend.
//
// Adding a provider is a new file implementing Provider and/or
// NativeProvider plus one Register call; chat/image.go selects by name or
// mode and never grows another branch.
package image

import (
	"fmt"
	"strings"
)

// Default driver names.
const (
	DriverOpenAI = "openai"
	DriverNative = "native"
)

// Driver is one registered image backend. TwoStep handles image-only
// connections; Native handles multimodal connections that generate images
// from chat messages.
type Driver struct {
	Name    string
	TwoStep Provider
	Native  NativeProvider
}

var drivers = map[string]Driver{}

// Register adds one driver under its name. It panics on a duplicate/empty
// name or a driver with no implementation: a registration conflict is a
// programming error.
func Register(d Driver) {
	key := strings.ToLower(strings.TrimSpace(d.Name))
	if key == "" {
		panic("image: Register requires a driver name")
	}
	if d.TwoStep == nil && d.Native == nil {
		panic("image: driver " + key + " has no implementation")
	}
	if _, exists := drivers[key]; exists {
		panic("image: duplicate driver registration: " + key)
	}
	d.Name = key
	drivers[key] = d
}

// Select resolves the driver for one generation. An explicit name wins when
// it supports the required mode; an empty name selects the mode default.
// A named driver that lacks the capability is an error rather than a silent
// fallback, so a misconfigured connection is visible.
func Select(name string, native bool) (Driver, error) {
	key := strings.ToLower(strings.TrimSpace(name))
	if key == "" {
		if native {
			key = DriverNative
		} else {
			key = DriverOpenAI
		}
	}
	d, ok := drivers[key]
	if !ok {
		return Driver{}, fmt.Errorf("image: unknown provider %q", name)
	}
	if native && d.Native == nil {
		return Driver{}, fmt.Errorf("image: provider %q does not support native generation", key)
	}
	if !native && d.TwoStep == nil {
		return Driver{}, fmt.Errorf("image: provider %q does not support two-step generation", key)
	}
	return d, nil
}

func init() {
	Register(Driver{Name: DriverOpenAI, TwoStep: &OpenAIImages{}})
	Register(Driver{Name: DriverNative, Native: &NativeChat{}})
}
