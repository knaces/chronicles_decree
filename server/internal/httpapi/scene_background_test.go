package httpapi_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/httpapi"
)

// A place that a rule names gets one picture, which comes back with the place.
func TestSceneBackgrounds(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "scenes")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0})
	rule := func(command string) commands.Result {
		t.Helper()
		got, err := f.sp.Commands.Execute(f.ctx, command, commands.RequestMeta{ChatID: chatID, Context: commands.ContextGenerated,
			Reply: commands.ReplyContext{RowID: f.newestReply(t, chatID).ID}})
		if err != nil {
			t.Fatalf("%s: %v", command, err)
		}
		return got
	}
	shown := func(want string) {
		t.Helper()
		var out httpapi.ChatExpressionsResponse
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/expressions", nil)
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		got := ""
		if out.Background != nil {
			got = out.Background.Name
		}
		if got != want {
			t.Fatalf("background = %q, want %q", got, want)
		}
	}
	places := func(n int) (tags []string) {
		t.Helper()
		for _, img := range f.readyImages(t, chatID, n) {
			tags = append(tags, strings.Join(img.Tags, "+"))
		}
		return tags
	}

	f.say(t, chatID, "1", "At the inn.")
	if got := rule("/scene The Old Inn"); got.Kind != commands.ResultToast {
		t.Fatalf("making is off, got %+v", got)
	}
	shown("")

	f.patchSettings(t, chatID, map[string]any{"image.scene_backgrounds": true, "image.height": 2000})
	f.queueTexts("a wide taproom")
	rule("/scene The Old Inn, night")
	rule("/scene the inn") // asked again before it is there
	if got := places(1); !slices.Equal(got, []string{"The Old Inn+night"}) {
		t.Fatalf("places = %v", got)
	}
	shown("chat, the-old-inn-1")
	made := f.readyImages(t, chatID, 1)[0]
	if made.Prompt != "a wide taproom" || !made.Background || made.Width != 2000 {
		t.Fatalf("picture = %+v", made)
	}
	asked := f.messages(f.fake.RequestCount() - 1)
	if !strings.Contains(asked, "no people") || !strings.Contains(asked, "The place: The Old Inn, night") {
		t.Fatalf("the writer got %s", asked)
	}

	f.say(t, chatID, "2", "Out on the road.")
	f.queueTexts("a road")
	rule("/scene forest road")
	places(2)
	shown("chat, forest-road-1")
	f.say(t, chatID, "3", "Back at the inn.")
	rule("/scene inn")
	places(2)
	shown("chat, the-old-inn-1")

	// What the same reply showed stays while another is being made for it.
	await := func(picture string) {
		t.Helper()
		if err := f.sp.Chat.AwaitRowBackground(f.ctx, chatID, f.newestReply(t, chatID).ID, picture); err != nil {
			t.Fatal(err)
		}
	}
	await("not-made-1")
	await("not-made-2")
	shown("chat, the-old-inn-1")
	rule("/background none")
	await("not-made-3")
	shown("")
	rule("/scene inn")
	shown("chat, the-old-inn-1")

	// A swiped reply takes its background along, and the pictures stay.
	f.queueTexts("They stay on the road.")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{}, "swipe")
	shown("chat, forest-road-1")
	places(2)

	// With more views per place, a return adds one, staying does not, and once
	// there are enough they take turns.
	f.patchSettings(t, chatID, map[string]any{"image.scenes_per_place": 2})
	f.say(t, chatID, "4", "At the inn once more.")
	f.queueTexts("the taproom by day")
	rule("/scene inn")
	places(3)
	shown("chat, inn-1")
	f.say(t, chatID, "5", "Still there.")
	rule("/scene inn")
	places(3)
	shown("chat, inn-1")
	f.patchSettings(t, chatID, map[string]any{"image.scenes_per_place": 1})
	f.say(t, chatID, "6", "On the road.")
	rule("/scene forest road")
	f.patchSettings(t, chatID, map[string]any{"image.scenes_per_place": 2})
	f.say(t, chatID, "7", "The inn.")
	rule("/scene inn")
	places(3)
	shown("chat, the-old-inn-1")

	// By hand it works without the setting, and "new" makes another.
	f.patchSettings(t, chatID, map[string]any{"image.scene_backgrounds": false, "image.auto_rest": 5})
	f.queueTexts("another road")
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": "/scene forest road new"}).expect(t, http.StatusOK)
	places(4)
	shown("chat, forest-road-2")
	f.queueTexts("where they are")
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": "/scene"}).expect(t, http.StatusOK)
	places(5)
	shown("chat, picture-1")
}
