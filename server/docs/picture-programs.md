# Picture programs

**Purpose.** Make pictures with a program the user runs: Automatic1111 and what kept its API (Forge, Forge Neo, SD.Next), ComfyUI, SwarmUI, and KoboldCpp's picture model. Such a program needs several calls for one picture (queue, progress, result, cancel), so its protocol implements `api.LocalImageProtocol` and runs the whole exchange. The server makes the calls, also to `my-computer`.

## Rules

- Protocols: `a1111`, `comfyui` and `swarmui` make pictures only; a connection of another type is refused on save. `koboldcpp` answers chat and, for an image connection, pictures through the same `/sdapi/v1` code as `a1111`.
- One request makes one picture. Typed values are `prompt, negative_prompt, width, height, steps, cfg_scale, seed, sampler, scheduler, style, workflow`; what is unset is not sent. The style is added to the prompt unless the prompt has it. `extra_params` go into the program's own request (for `a1111`, `override_settings` is merged, for example `forge_additional_modules`).
- `GET /apis/{id}/image-choices?model=` lists samplers and schedulers, and the size SwarmUI states for a model. SD.Next has no schedulers of its own to choose.
- Login: a secret written `name:password` is sent as HTTP Basic; a SwarmUI token as its `swarm_token` cookie.
- Progress goes to the job (`image_percent`, `images_ahead`; [streaming](streaming.md)). Without it the picture is made all the same.
- Cancel stops only the app's own picture: SwarmUI by session, KoboldCpp by key, ComfyUI by id after looking whether that one runs. `a1111` stops whatever runs, so it is asked only when no other picture of the app is with the program; a picture someone else makes in the program at that moment is stopped too.
- Test makes no picture. It looks for the model, the sampler and, for ComfyUI, every node and file the workflow names, and names what is missing.
- A new API of these programs starts with one request at once, since one graphics card makes one picture at a time. It is the ordinary field and can be changed or emptied.

## ComfyUI workflow

Without one of the user's own, a built-in workflow runs any checkpoint and leaves nothing in ComfyUI's output folder. The option `workflow` holds one in API format; the format of ComfyUI's screen is refused with the way to export the right one.

- Values are put where they belong by following the links: from the sampler or guider to the texts, the seed, the empty picture and the model loader. `%prompt%`, `%negative_prompt%`, `%width%`, `%height%`, `%steps%`, `%cfg%`, `%seed%`, `%sampler%`, `%scheduler%` and `%model%` in a node place a value by hand and go before that. A workflow in which nothing takes the prompt is refused on save.
- What is not set keeps the workflow's own value. The model `workflow` keeps the models it names. The seed is always new unless set, because ComfyUI makes nothing for a workflow it has just run.
- Of several pictures the one of the last node that saves is taken, else the last preview.

## Tests

Built from the programs' documentation and tested with stand-ins (`internal/api/local_images_test.go`), not with the programs themselves.
