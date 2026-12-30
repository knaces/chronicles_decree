// What each profile setting does and what a higher or lower value changes, for the
// (?) beside its label. Every field of profile-config-core has one.
export const PROFILE_HELP: Record<string, string> = {
  'prompting.promptbook':
    'Promptbook entries that every new chat starts with. Existing chats keep theirs.',
  'prompting.lorebook':
    'Lorebooks that every new chat starts with. Existing chats keep theirs.',
  'party.user_character_id':
    'The character you play in new chats. The AI gets their name and description.',
  'prompting.scene.action_writer_enabled':
    'Adds the text below to every reply, so the AI can write turn summaries with /db commands. Off by default; it costs tokens every turn.',
  'prompting.scene.action_writer':
    'Only sent while the switch above is on.',
  'prompting.scene.image_model':
    'Fills in {{image_model}} where a prompt uses it. It does not choose the model that makes pictures.',
  'prompting.scene.cot_instruction':
    'Asks the AI to start each reply with a <preplan> block: a short plan that is kept as the COT of that turn and sent in its place once it is old. The rule preplan_summary in Settings > Regex takes the block out of the reply. Only sent while COT is on in Settings > Scroll > Context split.',
  'prompting.scene.final_instruction':
    'The last thing the AI reads before it writes, so it weighs the most. Keep it short.',
  'prompting.scene.final_role':
    'Who the final instruction seems to come from. System suits most models; try User when a model ignores it.',
  'prompting.scene.continue_instruction':
    'Sent as your message when you continue a reply.',
  'prompting.scene.draft_instruction':
    'Asks the model for "Draft my next message" in the composer.',
  'reword.instruction':
    'What the rewording model is asked to do with a finished reply. It sees the reply, not the story. Say here which style you want.',
  'prompting.scene.expression_writer':
    'Added when a speaker has expression pictures. {{expressions}} lists what each one can show.',
  'chat.new_type':
    'Auto select follows the tags of the universe: "narrative" or "free-form party". With both or neither it starts as Narrative. You can always change it in the New chat window.',
  'chat.internet_pictures':
    'For pictures in messages and greetings that are not part of the app. Loading one tells its address that you read it. Ask shows the address first; a chat you already have keeps its own choice.',
  'speech.auto':
    'New chats start with this. Each new reply is read as soon as it is written, in the order of the story; older ones never are. With a paid speech service every reply costs. The voices of your browser are free.',
  'speech.read':
    'Everything, or only the text in quotes.',
  'speech.narrator_voice':
    'Voice for text outside quotes. Empty: the speaker reads everything.',
  'music.mode':
    'New chats start with this. The story chooses by the feeling of a reply, or by a music tag that a card or the promptbook entry Music trigger asks for. A chat shows a note beside its message field while music is on.',
  'music.categories':
    'Which of your own tracks new chats play. None chosen: all of them. Tracks of the universe always count.',
  'music.per_mood':
    'While a chat has this many tracks of a mood, no new one is made for it; they take turns (0 = no limit).',
  'music.auto_max':
    'Tracks you ask for yourself always work and do not count (0 = no limit).',
  'music.auto_turns':
    'The turns that the number above counts in.',
  'music.auto_rest':
    'No track is made by itself in the next turns after one (0 = none).',
  'prompting.music.moods':
    'One line per mood: its name, a colon, and how music for it sounds. The story can have tracks made for these moods only, so that uneasy and nervous do not become two more beside tense. A tempo such as 80 bpm helps.',
  'prompting.music.style':
    'Added to the prompt of every track, such as "medieval folk, lute and flute". A scenario can have a style of its own.',
  'expressions.mode':
    'How the picture beside a reply is chosen. The pictures come from the gallery of a character or universe card, tagged with a feeling.',
  'expressions.several':
    'The first is the first in the gallery. A random one stays the same for its reply. For every chat.',
  'expressions.keywords':
    'One feeling per line: "joy: smile*, grin". A trailing * matches the start of a word.',
  'prompting.universe.reactions':
    'Sent when the world answers what the party did.',
  'prompting.universe.party_header':
    'Marks for the AI where the party replies of this turn begin.',
  'prompting.universe.party_footer':
    'Marks for the AI where the party replies of this turn end.',
  'prompting.universe.party_post':
    'Asks the world to answer the party.',
  'prompting.universe.party_post_name':
    'The name the AI sees above it.',
  'prompting.universe.chat_turn':
    'Asks the world of a free-form party for its turn. A universe card can bring its own.',
  'prompting.universe.party_cot':
    'Asks for the COT of a reaction. Only sent while COT is on in Settings > Scroll > Context split.',
  'prompting.universe.party_final':
    'The last thing the AI reads before it writes a reaction.',
  'prompting.universe.party_final_name':
    'The name the AI sees above it.',
  'party.chat.reading_speed':
    'Words a minute. After a reply the next member waits until you had time to read it. 0 is no break. New free-form chats start with this; the settings at the message box change it for one chat.',
  'party.chat.world':
    'New free-form chats start with this. The New chat window and the Party panel change it for one chat.',
  'party.world_advance':
    'New chats start with this limit. The Party panel of a chat changes it for that chat.',
  'prompting.advance.none':
    'Sent with a reaction when the limit is None. AIs tend to push the story on without it.',
  'prompting.advance.micro_beat':
    'Sent when the limit is Micro-beat: one small action, look or line.',
  'prompting.advance.half_beat':
    'Sent when the limit is Half-beat: an action and its direct effect, with the outcome open.',
  'prompting.advance.beat':
    'Sent when the limit is Beat: one complete exchange or event.',
  'prompting.advance.full_turn':
    'Sent when the limit is Full turn: as far as a normal reply.',
  'prompting.party.single':
    'Asks one party member for a reply. Keep the <turn> tags: the app reads who speaks from them.',
  'prompting.party.single_sticky':
    'The same for a member who stays in the scene. It also tells them to write OFFSTAGE to leave.',
  'prompting.party.single_asked':
    'Asks a member you told to reply now. It should not offer to stay silent. Keep the <turn> tags.',
  'prompting.party.narrator':
    'Keeps the narrator from speaking for party members who then answer themselves. {{party}} is their names; muted members are not among them. Empty sends nothing.',
  'prompting.party.single_chat':
    'Asks a member of a free-form party for their turn, where no narrator writes. Keep the <turn> tags.',
  'prompting.party.chat_answer':
    'Follows the instruction above until a member has answered your message, and for Reply now.',
  'prompting.party.chat_pass':
    'Follows the instruction above once somebody has answered. Without it nobody stays silent.',
  'prompting.party.chat_leave':
    'Joins the instruction above for a member who stays on stage. Keep OFFSTAGE: the app reads from it that they left.',
  'prompting.party.group':
    'Asks for all replies in one call. Keep the <turn> tags: the app reads who speaks from them.',
  'prompting.party.group_sticky':
    'The same for members who stay in the scene.',
  'prompting.party.cot':
    'Asks each party member for a short COT about themselves only: what they want, what they do and what stays open. Only sent while COT is on in Settings > Scroll > Context split.',
  'prompting.party.post':
    'Sent last to party members.',
  'prompting.party.post_piggyback':
    'Replaces the reminder above when the party uses the same connection as the chat and so shares its prompt.',
  'prompting.party.example':
    'Shows the AI how party replies look.',
  'prompting.party.member_info':
    'Introduces the descriptions of the members who speak.',
  'prompting.party.instruction_append':
    'Added after the instructions above, for every member.',
  'generation.api_slots':
    'A ceiling over all connections. Usually 0: the app slows down by itself when a service refuses.',
  'generation.connection_slots':
    'A ceiling for each connection that has none of its own.',
  'generation.max_global_jobs':
    'Replies, pictures and other work that may run together. The rest waits its turn.',
  'generation.max_chat_jobs':
    'How much of that one chat may use.',
  'generation.adaptive.enabled':
    'Adaptive concurrency: when a service answers that it is busy or a rate limit is reached, fewer calls run at once until it recovers.',
  'generation.adaptive.min_concurrency':
    'Slowing down stops here.',
  'generation.adaptive.pool_max':
    'It starts with this many and, after slowing down, goes back up to it.',
  'generation.adaptive.increment_timer_secs':
    'Shorter returns to full speed sooner and is refused more often.',
  'generation.adaptive.initial_cooldown_secs':
    'The wait after a refusal. It doubles each time the service refuses again.',
  'generation.adaptive.max_cooldown_secs':
    'The doubling stops here.',
  'generation.adaptive.max_retry_wait_secs':
    'A service can say when to come back. The app waits no longer than this.',
  'generation.adaptive.max_attempts':
    'Counts the first one. A reply that has started writing is never tried again.',
  'image.auto_every':
    'Makes a picture after every this many replies (0 = off). Each one costs a text call and an image.',
  'image.auto_max':
    'Pictures you ask for yourself always work and do not count (0 = no limit).',
  'image.auto_turns':
    'In a chat of the party alone, every message is a turn.',
  'image.auto_rest':
    'No automatic picture in the next turns after one (0 = none).',
  'image.auto_per_speaker':
    'The universe and each party member get a limit of their own. Off counts the whole chat.',
  'image.scene_backgrounds':
    'When a card names a place that has no picture yet, with a text call and an image. The limit counts them too. They show behind the messages once that is on in Settings > Appearance > Pictures.',
  'image.scenes_per_place':
    'With more than one, each return to a place adds a view until there are this many, and they take turns (0 = no limit).',
  'image.max_tokens':
    'For the text model that describes the scene. Raise it when a thinking model returns nothing.',
  'image.max_turns':
    'How many recent turns the text model reads. More gives more context and costs more.',
  'image.width':
    'In pixels. The model may round it to a size it supports.',
  'image.height':
    'In pixels. The model may round it to a size it supports.',
  'image.steps':
    'More steps take longer and add detail, up to a point. For picture programs on your computer; a cloud model picks its own.',
  'image.cfg':
    'How closely the picture follows the description. Higher is stricter and can look harsh; must be more than 0. For picture programs on your computer; a cloud model picks its own.',
  'prompting.image.focus':
    'The default choice when you ask for a picture.',
  'prompting.image.style':
    'Added to every picture description, such as "watercolour, soft light".',
  'prompting.image.textgen_pre':
    'Tells the text model what kind of picture description to write.',
  'prompting.image.textgen_post':
    'The last thing that model reads. Rules on length and format belong here.',
  'prompting.image.background':
    'What the text model is told in place of the focus when a picture is to stand behind the chat. The place is added.',
  'scroll.turn_grouping':
    'A full round is your message with all replies to it. Party messages apart lets old ones leave the prompt one by one.',
  'scroll.party_turn_grouping':
    'The same, for party members on a connection of their own.',
  'scroll.lore.allow_overage':
    'On, an entry that no longer fits is still sent. Off leaves it out.',
  'scroll.lore.percent':
    'How much of the prompt lore may fill. The smaller of this and the tokens beside it counts; 0 means this side sets no limit.',
  'scroll.lore.tokens':
    'The smaller of this and the percent counts; 0 means this side sets no limit.',
  'scroll.lore.append_percent':
    'Room for entries that come up while you play. They go to the end, so the rest of the prompt can be reused from the cache.',
  'scroll.lore.append_tokens':
    'The smaller of this and the percent counts; 0 means this side sets no limit.',
  'scroll.lore.transient_percent':
    'Part of the lore budget for transient entries, which are sent anew at the end every turn. Not a hard limit.',
  'scroll.recall.max_tokens':
    'Quotes old turns that left the prompt when a new message touches on them. 0 is off; 1000 is a sensible start.',
  'scroll.examples.mode':
    'Once sends an example before the first reply it is for and lets it leave with the oldest turns; from then on the earlier replies set the style. Always keeps one copy. Periodic lets it leave and repeats it later.',
  'scroll.examples.turns':
    'Used by Periodic only. Automatic (0) waits until one whole context size of story has passed since the last copy.',
  'scroll.connection.budget.mode':
    'Simple needs one choice. Advanced starts from the values worked out for the context size and lets you change each. What you set in Advanced is kept but not used while Simple is on.',
  'scroll.connection.budget.preset':
    'Auto sends recent turns verbatim (word for word), older ones compressed, and the oldest as COT, the short plan the AI writes for each reply. Traditional sends verbatim turns only, and the oldest drop out when the context is full.',
  'scroll.connection.budget.cot':
    'A short plan the AI writes before each reply, sent in place of the oldest turns. Off no longer asks for it, and its room goes to Verbatim. Its share is what the others leave of 100; at 0 no COT is asked for. A COT that is not clearly shorter than its message is not used.',
  'scroll.connection.budget.compression':
    'On sends older turns in their shortened form, so the prompt reaches further back. Off gives its room to Verbatim. How strongly turns are shortened is set in Settings > Compression.',
  'scroll.connection.budget.recent_rounds':
    'The newest turns, sent verbatim before the shares above are worked out. They stand last in the story, close to your message, where the AI pays the most attention. More keeps the latest scene exact but leaves less room for older turns. When the context gets tight, up to half of them count as older turns. A turn is your message with all its replies, unless Settings > Scroll > Turn grouping says otherwise.',
  'scroll.connection.budget.rebuild_turns':
    'New turns are added at the end of the prompt, so the provider reads the rest from its cache at a lower price. A rebuild puts the prompt together anew: old turns move to their shorter forms and lore is sorted again. It loses that cache once, so that one reply costs more and may start later. Higher rebuilds less often, lower keeps the shares closer to what is set. A full context rebuilds at any time.',
  'scroll.connection.budget.shares.reserved':
    'Room left empty for new turns. Higher rebuilds the prompt less often, so the cache lasts longer, but sends less of the story. Lower sends more and rebuilds sooner.',
  'scroll.connection.budget.shares.verbatim':
    'Room for recent turns sent word for word. Higher keeps more turns exact and leaves less for the COT. While COT is off, it takes what the others leave.',
  'scroll.connection.budget.shares.compression':
    'Room for older turns in shortened form, between the COT and the verbatim ones. Higher reaches further back in some detail and leaves less for the COT. Off gives its room to Verbatim. How strongly turns are shortened is set in Settings > Compression.',
  'scroll.connection.cache.ttl_secs':
    'How long the provider keeps a cached prompt. When a chat rested longer, the prompt is built anew, since there is no cache left to save. 0 never does that.',
  'scroll.connection.cache.death_secs':
    'Frees memory for chats nobody has used for this long. The next reply builds the prompt again.',
  'scroll.connection.cache.previous_response_id':
    'The id of the last response, so a service can continue from it. Auto sends nothing. On never affects a new message; it only marks a repeated call without one, such as writing an image prompt, for a service that takes previous_response_id.',
  'scroll.connection.cache.prompt_cache_key':
    'Helps services such as OpenAI find the cache of this chat again. Auto sends it where it is known to work.',
  'scroll.connection.cache.breakpoints':
    'Breakpoints mark which part of the prompt to cache. Claude caches only what the request marks. Auto marks Claude models on Anthropic, OpenRouter and NanoGPT; choose On only for another service that takes cache_control. NanoGPT bills marked requests per token, so only Claude is marked there, which its subscription does not cover anyway.',
  'scroll.connection.cache.breakpoint_ttl':
    'How long a marked part stays cached. Each use renews it. One hour costs more to write (2x input price instead of 1.25x) and pays off when turns are often more than 5 minutes apart.',
  'scroll.connection.cache.billing_mode':
    'A subscription or credit plan that counts cached tokens in full gains nothing from keeping the cache alive, so that is turned off.',
  'scroll.connection.cache.keepalive':
    'On sends small calls so the cache does not expire while you write, where that saves money. Off sends none.',
  'compression.engines':
    'The first one that is on shortens old turns; the next one steps in when it fails.',
  'compression.llm.mode':
    'Trim drops filler and reads the turn alone. Summary also reads the messages before it.',
  'compression.llm.min_chars':
    'Shorter turns are not sent to the model.',
  'compression.llm.context_rows':
    'Summary only: how many earlier messages the model reads.',
  'compression.llm.trim_prompt':
    'What the model is asked to do with a turn.',
  'compression.llm.summary_prompt':
    'What the model is asked to do with a turn and the messages before it. Say here what must never be lost.',
  'compression.keep_turns':
    'They stay verbatim. More keeps detail longer and shortens later.',
  'compression.min_chars':
    'Short messages gain little from shortening.',
  'compression.use_server':
    'Shortens on the server, when the administrator offers it.',
  'compression.server_profile':
    'Light keeps about 80% of the text, Balanced 65%, Strong 50%. Custom uses the share below.',
  'compression.server_rate':
    'For Custom only: 0.7 keeps about 70%. Lower saves more tokens and loses more detail.',
  'compression.llm.connection_id':
    'The model that shortens turns. A cheap or local one fits best.',
};
