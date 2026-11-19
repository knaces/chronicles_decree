package image_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/image"
)

// TestSelectDefaults pins the mode defaults that replace the old hard-coded
// OpenAIImages/NativeStub branches.
func TestSelectDefaults(t *testing.T) {
	twoStep, err := image.Select("", false)
	if err != nil {
		t.Fatalf("two-step default: %v", err)
	}
	if twoStep.Name != image.DriverOpenAI || twoStep.TwoStep == nil || twoStep.Native != nil {
		t.Fatalf("two-step default = %+v", twoStep)
	}
	native, err := image.Select("", true)
	if err != nil {
		t.Fatalf("native default: %v", err)
	}
	if native.Name != image.DriverNative || native.Native == nil || native.TwoStep != nil {
		t.Fatalf("native default = %+v", native)
	}
}

// TestSelectCapability checks that an explicit name must support the mode.
func TestSelectCapability(t *testing.T) {
	if d, err := image.Select("openai", false); err != nil || d.Name != image.DriverOpenAI {
		t.Fatalf("explicit openai: %+v %v", d, err)
	}
	if _, err := image.Select("openai", true); err == nil ||
		!strings.Contains(err.Error(), "native") {
		t.Fatalf("openai native error = %v", err)
	}
	if _, err := image.Select("native", false); err == nil ||
		!strings.Contains(err.Error(), "two-step") {
		t.Fatalf("native two-step error = %v", err)
	}
	if _, err := image.Select("nope", false); err == nil ||
		!strings.Contains(err.Error(), "unknown") {
		t.Fatalf("unknown provider error = %v", err)
	}
}

// TestRegisterGuards pins registration invariants: duplicate names and empty
// drivers are programming errors, not silently ignored.
func TestRegisterGuards(t *testing.T) {
	mustPanic := func(name string, fn func()) {
		t.Helper()
		defer func() {
			if recover() == nil {
				t.Fatalf("%s did not panic", name)
			}
		}()
		fn()
	}
	mustPanic("duplicate", func() {
		image.Register(image.Driver{Name: image.DriverOpenAI, Native: &image.NativeChat{}})
	})
	mustPanic("empty name", func() { image.Register(image.Driver{}) })
	mustPanic("no implementation", func() { image.Register(image.Driver{Name: "empty"}) })
}
