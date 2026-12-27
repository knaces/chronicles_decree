# Picture programs

**Purpose.** Make pictures with a program the user runs: Automatic1111 and what kept its API (Forge, Forge Neo, SD.Next), ComfyUI, SwarmUI, and KoboldCpp's picture model. Such a program needs several calls for one picture (queue, progress, result, cancel), so its protocol implements `api.LocalImageProtocol` and runs the whole exchange. The server makes the calls, also to `my-computer`.

## Rules

- Protocols: `a1111`, `comfyui` and `swarmui` make pictures only; a connection of another type is refused on save. `koboldcpp` answers chat and, for an image connection, pictures through the same `/sdapi/v1` code as `a1111`.
- One request makes one picture. Typed values are `prompt, negative_prompt, width, height, steps, cfg_scale, seed, sampler, scheduler, style, workflow`; what is unset is not sent. The style is added to the prompt unless the prompt has it. `extra_params` go into the program's own request (for `a1111`, `override_settings` is merged, for example `forge_additional_modules`).
- `GET /apis/{id}/image-choices?model=` lists samplers and schedulers, and the size SwarmUI states for a model. SD.Next has no schedulers of its own to choose.
- Login: a secret written `name:password` is sent as HTTP Basic; a SwarmUI token as its `swarm_token` cookie.
- Progress goes to the job (`image_percent`, `images_ahead`; [streaming](streaming.md)). Without it the picture is made all the same. For SwarmUI it is `current_percent`, the step the model is at; its `overall_percent` jumps back and forth. The picture's tile and the gallery show it, with a Cancel button.
- Cancel stops only the app's own picture: SwarmUI by session, KoboldCpp by key, ComfyUI by id after looking whether that one runs. `a1111` stops whatever runs; a picture someone else makes in the program at that moment is stopped too.
- `a1111` makes one picture at a time and does not tell which. The server therefore sends the app's pictures there one by one and holds the others back (`sdLine`): progress and cancel are those of the right picture, and one cancelled while it waits is never made.
- Test makes no picture. It looks for the model, the sampler and, for ComfyUI, every node and file the workflow names, and names what is missing.
- Requests at once: a new API for any program on the user's own computer or network, text and pictures alike, starts with a visible 1; a hosted one starts empty. This is the user's decision (2026-12-27), not an arbitrary number: most local programs can queue, but many requests at once share one graphics card and overload it. It is a prefilled field, changed or emptied at will; the server itself sets no limit, except that `a1111` takes pictures in turn. With 1, party members reply in order and see each other's replies ([party](party.md)).

## ComfyUI workflow

Without one of the user's own, a built-in workflow runs any checkpoint, or an edit model (below), and leaves nothing in ComfyUI's output folder. The option `workflow` holds one in API format; the format of ComfyUI's screen is refused with the way to export the right one.

- Values are put where they belong by following the links: from the sampler or guider to the texts, the seed, the empty picture and the model loader. `%prompt%`, `%negative_prompt%`, `%width%`, `%height%`, `%steps%`, `%cfg%`, `%seed%`, `%sampler%`, `%scheduler%` and `%model%` in a node place a value by hand and go before that. A workflow in which nothing takes the prompt is refused on save.
- What is not set keeps the workflow's own value. The model `workflow` keeps the models it names. The seed is always new unless set, because ComfyUI makes nothing for a workflow it has just run.
- Of several pictures the one of the last node that saves is taken, else the last preview.

## Reference pictures

Avatars go along (`send_avatars`, [images and media](images-media.md)) only where the program itself paints from them, so that a face is kept without more models or plugins of the app's choosing.

- **SwarmUI:** `promptimages`, for the architectures its model page describes as made for references (`swarmReferences`: Flux Kontext, Flux.2, Flux 3, Qwen Image Edit and 2.1, MiniMax H3). Its model list names the architecture, so every other model takes none; for those SwarmUI uses a prompt picture as a loose hint. Kontext and the first Qwen Image Edit must be marked by hand in SwarmUI.
- **KoboldCpp:** `extra_images`, at most four. It does not say whether the loaded model paints from references, and with one that does not it starts from the avatar instead (img2img); the help at the switch says so.
- **ComfyUI, edit models:** for FLUX.1 Kontext (one avatar) and Qwen Image Edit 2509 and 2511 (up to three) the server builds the workflow itself, after ComfyUI's own templates (`comfy_edit.go`). They are known by file name; text encoder and VAE are looked for by the names they are published under, and a missing one is named. The picture has the size asked for, not the avatar's. Kontext keeps CFG 1 and guidance 2.5 whatever is set; for Qwen the templates use CFG 3 to 4 and 20 to 40 steps, to be set on the connection. Not tested with a real program.
- **ComfyUI, own workflow:** one with a Load Image node: those with "reference" in their title, else the only one. Of several without a title none is used, since one may hold a pose. The pictures are uploaded to ComfyUI's temporary folder and repeat when there are more nodes than avatars. A picture without avatars keeps what the workflow names. Any other model with a built-in workflow takes none, and the picture is made without.
- **Automatic1111, Forge, SD.Next:** no switch. Starting from a picture (img2img) copies its pose and composition, not a face. Faces need the ControlNet extension with IP-Adapter models in Automatic1111 and Forge, and face models in SD.Next. Forge Neo has edit models, but through img2img, with several pictures in a script of its own, and only while a setting there says so.

## Tests

Tested with stand-ins (`internal/api/local_images_test.go`), and on 2026-12-27 by hand with SwarmUI, its ComfyUI and Forge Neo: pictures, progress, cancel. Not tried with a real program: KoboldCpp's pictures, SD.Next, the edit models in ComfyUI and SwarmUI.
