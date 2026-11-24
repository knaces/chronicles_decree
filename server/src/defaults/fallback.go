package defaults

// fallbackApp and fallbackUser keep a bare binary usable when the
// template file is missing. They are intentionally shorter than the
// shipped defaults files: the file, not this code, is the canonical text.
var (
	defaultForceTokens = []string{"\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they"}
	fallbackApp        = App{
		Port: 8080, Listen: "127.0.0.1",
		SQLite: SQLite{
			Synchronous: "normal", BusyTimeoutMS: 5000, CacheSizeKiB: 8000,
			TempStore: "memory", MmapSizeMB: 16,
		},
		Spaces:    Spaces{IdleMinutes: 30},
		Companion: Companion{Listen: "127.0.0.1", Port: 8099},
		Compression: Compression{
			Enabled: true, Rate: 0.65, KeepTurns: 8, MinChars: 80,
			ChunkSize: 256, ChunkOverlap: 20,
			Model: "Xenova/distilroberta-base", Quantize: "auto",
			Server: CompressionServer{
				Enabled: true, Provider: "auto",
				Model:    "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
				Quantize: "auto", TimeoutSecs: 60, MaxPerScan: 4,
				ForceTokens: defaultForceTokens, DropConsecutive: true,
			},
		},
	}
	fallbackUser = User{
		PartyGeneration: PartyGeneration{
			Single:       "You are {{party}}. Respond in character to the current scene inside a <turn character=\"{{party}}\">...</turn> block; an empty block means silent or offstage.",
			SingleSticky: "You are {{party}}. Respond in character inside a <turn character=\"{{party}}\">...</turn> block; use an empty block when onstage and silent, or OFFSTAGE inside the block when offstage.",
			Group:        "You portray {{party}}. Wrap each character's reaction in its own <turn character=\"Name\">...</turn> block; an empty block means silent or offstage.",
			GroupSticky:  "You portray {{party}}. Wrap each reaction in a <turn character=\"Name\">...</turn> block; use an empty block when onstage and silent, or OFFSTAGE inside the block when offstage.",
			PostInstruct: "Generate a reply for {{user}} without blurring characters into one voice.",
			PostInstructPiggyback: "Generate a turn for {{party}} without blurring characters into one voice. " +
				"Wrap each character's response in a <turn character=\"Name\">...</turn> block.",
		},
		UniverseGeneration: UniverseGeneration{
			User: UniverseUserGeneration{
				FinalInstruct: "Before the response, emit a <preplan> block with LOC / ACTORS / CHANGES / CLOCK in telegraphic shorthand under 30 words, then the reply.",
			},
			Party: UniversePartyGeneration{
				Pacing: Pacing{
					Select: []string{
						"Never advance the scene while responding.",
						"Allowed to advance the scene in a microbeat.",
						"Allowed to advance the scene in a beat.",
						"Allowed to advance the scene as a full turn.",
					},
				},
				PostInstruct:  "Respond to the actions/dialog of {{party}}.",
				FinalInstruct: "Before the response, emit a <preplan> block summarizing {{party}}'s present-tense actions and dialogue as ACTORS / ACTION / DIALOGUE / CHANGES, or NO CHANGE, under 30 words, then the reply.",
			},
		},
		Scroll: Scroll{
			TurnGrouping:      "full_round",
			PartyTurnGrouping: "party_rows",
			Cache: ScrollCache{
				TTLSecs:            86400,
				DeathSecs:          604800,
				PreviousResponseID: "auto",
				PromptCacheKey:     "auto",
			},
			Lore: ScrollLore{MaxTokens: 12000, MaxPercent: 25, CompressRate: 0.65},
			Budget: Budget{
				Mode: "simple", Preset: "balanced", Compression: "middle",
				CurrentTurnPercent: 5, RecentRounds: 4,
				LorePercent: 25, LoreTransientPercent: 40,
				LoreAppendPercent: 10,
				RampMin:           8192, RampMax: 65536,
			},
		},
		Image: ImageDefaults{
			TextgenPre:  "Reply with a description for image generation: 10 to 15 comma-separated concise visible physical details in this order: [main subject + key appearance], [action or state], [background/setting], [lighting, camera angle, art style]. Example: young slim woman with messy red bun, freckles, wearing oversized green sweater, reading book at wooden cafe table, rainy window, warm lamp light, medium shot, 35mm photography",
			TextgenPost: "Return only the comma-separated description, without explanations or markdown.",
			FocusInstructions: map[string]string{
				"free":   "the most visually compelling subject in the current scene or the request",
				"blank":  "",
				"env":    "the location and atmosphere, as an establishing shot; keep people small or secondary",
				"user":   "{{user}}, showing appearance, pose, and expression in the current scene",
				"npc":    "the active NPC or party member, showing appearance, pose, and expression",
				"active": "the most recent person or object interacting with {{user}}",
			},
			Prompt: "{{prompt}}",
		},
		DB: "You may update stored reply metadata with a <db> command block. Commands are /db get|set and /lastreply; field=summary is the only field.",
		Guided: GuidedDefaults{
			Universe: GuidedPrompt{
				Template: `You design the shell of one Chronicles Decree universe: 2-3 behavioral base instruction sets (at least two required), exactly one required post instruction, and optional example prose. Scenarios, lore, and the cast are separate later steps; do not include them. Return only the JSON object below.

## Output shape

{{universe_schema}}

Never speak or decide for {{user}}.

{{IF UR:## User request}}`,
				Schema: `{"name":"Display Name","note":"one-line meta","created_by":"Guided","version":"1.0.0","tags":["3-6 lowercase tags"],"example":"optional scene prose","party_example":"optional party example","instructions":[{"name":"lower_snake_case","note":"what this set does","instructions":"full behavior text","default_toggle":true,"required":true}],"post_instructions":[{"name":"lower_snake_case","note":"what this closing rule does","instructions":"full behavior text","default_toggle":true,"required":true}]}
Rules: 2-3 instruction sets (at least two required), exactly one required post instruction, no scenarios, no lorebook, no character map. Instruction and post-instruction names are unique lower_snake_case.`,
			},
			Character: GuidedPrompt{
				System: "You design self-contained character sheets: an always-on description (identity, voice, history, boundaries, hooks), transient notes, and short personality/example text. Never speak for {{user}}.",
				Schema: `Return only JSON with name, note, tags, persona, personality, example, description{content}, and notes{content}.`,
				User:   "User brief:\n{{input}}\n\nCreate the complete character sheet now.",
			},
			Scenario: GuidedPrompt{
				Template: `You draft exactly ONE scenario for an existing Chronicles Decree universe. A scenario is a single-select finetune layered on the universe's base instructions: a situation, scope, pacing mode, and opening greetings. Return only the JSON object below.

{{METADATA}}

{{INSTRUCTIONS}}

{{IF L:### Lore}}
{{LORE}}

{{IF C:### Cast}}
{{CHARACTERS}}

{{IF EXAMPLE:### Existing scenarios}}
{{EXAMPLES}}

## Output shape

{{scenario_schema}}

{{IF UR:## User request}}`,
				Schema: `{"name":"lower_snake_case","note":"when to pick this scenario","instruction":"the scenario prompt text","post_instruction":"optional scenario-scoped tail","image_style":"","first_messages":["opening 1","opening 2"]}
Rules: exactly one scenario; a name unique within the universe; when greetings are requested write 2-4 distinct first messages, otherwise an empty array. Never decide for {{user}}.`,
			},
			Greeting: GuidedPrompt{
				Template: `You write 2-4 opening greetings for one scenario. Each greeting is a first assistant turn: an entry point into the scene, not a plot outline, and it never decides what {{user}} does or says. Return only the JSON object below.

{{IF L:### Lore}}
{{LORE}}

{{IF C:### Cast}}
{{CHARACTERS}}

## Scenario

{{SCENARIO}}

{{IF EXISTING:## Existing greetings}}
{{EXISTING_GREETINGS}}

## Output shape

{{greeting_schema}}

{{IF UR:## User request}}`,
				Schema: `{"first_messages":["opening 1","opening 2"]}
Rules: 2-4 openings, each at a distinct entry angle, in the universe's voice. Do not decide for {{user}}.`,
			},
		},
	}
)
