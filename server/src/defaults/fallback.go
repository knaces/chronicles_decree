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
				System: "You design universe cards: 2-3 behavioral base instruction sets, one post instruction, and 1-4 scenarios that finetune the base without contradicting it. Never speak for {{user}}.",
				Schema: `Return only JSON with name, note, tags, instructions[{name,note,instructions,required}], post_instructions[...], and scenarios[{name,note,instruction,first_messages}].`,
				User:   "User brief:\n{{input}}\n\nDesign the complete universe card now.",
			},
			Character: GuidedPrompt{
				System: "You design self-contained character sheets: an always-on description (identity, voice, history, boundaries, hooks), transient notes, and short personality/example text. Never speak for {{user}}.",
				Schema: `Return only JSON with name, note, tags, persona, personality, example, description{content}, and notes{content}.`,
				User:   "User brief:\n{{input}}\n\nCreate the complete character sheet now.",
			},
			Scenario: GuidedPrompt{
				System: "You draft ONE scenario for an existing Chronicles Decree universe. A universe is a specialized JSON payload that configures an LLM chat environment and may be broad or narrow. Its instructions are the base prompt payload; lore and characters are optional reference context. A scenario is a single-select finetune layered onto that base. `name` and `note` are non-canon authoring metadata and are never sent to the chat model; `instruction` and `post_instruction` are the prompt text that shapes the chat, `first_messages` is the opening scene, and `image_style` only biases image prompts. Write behaviorally, never decide for {{user}}, and do not contradict the universe.",
				Schema: `Return only JSON with name, note, instruction, post_instruction, image_style, and first_messages[]. One scenario; a unique name; at least one first message.`,
				User:   "Draft exactly one scenario for the universe above. Return only the JSON object.",
			},
		},
	}
)
