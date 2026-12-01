# Windows companion packaging

Deferred lead D-087. Owners: `companion/`, `server/src/compressor/`, `packaging/`, and `scripts/build.ps1`.

- Ship an embeddable Python 3.12 and a prebuilt CPU venv (llmlingua/torch/onnxruntime) with the Windows package.
- Wrap the install in an Inno Setup or MSIX installer that runs the built-in setup (or unpacks the venv), verifies `import llmlingua`, sets `app.companion.python`, and offers a repair action.
- The setup already lives in the binary (`chronicles-server -companion-setup`, double-clicked through `setup-companion.cmd`), and `-companion-uv` can download a managed Python without admin rights; what remains is bundling Python/wheels so a Python-less machine needs no network.
- Alternatives: a PyInstaller-frozen `compressor_server.exe`, or a prebuilt venv zip fetched on first use.
- Weigh installer size (~0.5-1 GB with a model cache), code signing, and refresh cadence when torch changes.
- Trigger: a Windows release targets non-technical users, or Python-less/offline installs become common.
