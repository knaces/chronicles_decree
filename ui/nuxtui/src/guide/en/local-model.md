<!-- icon: monitor -->
<!-- words: koboldcpp, llama.cpp, lm studio, ollama, tabbyapi, text-generation-webui, oobabooga, offline, gpu, gguf, port -->
# A model on your own computer

Start the model program first and load a model in it. Then tell this app where it is.

1. Add a connection under [Connections](app:/connections/connections) and pick the program as **Provider**. Its usual address is filled in.
2. Choose the model, or leave the one that the program has loaded.
3. Press **Test**.

No key is needed, and nothing you write leaves your computer.

## Which address does it have?

The usual ones, all on `127.0.0.1`:

- **KoboldCpp**: 5001
- **LM Studio**: 1234
- **Ollama**: 11434
- **TabbyAPI** and **text-generation-webui**: 5000

If you changed the port in the program, change it here too. In LM Studio, the server has to be switched on first.

## The test fails

- Is the program running, and has it finished loading the model?
- Does the port match?
- Does the app run in Docker or on another computer? Then `127.0.0.1` is that computer, not yours. Use the address of the computer with the model, and let the program accept connections from your network.

## Set the context size on both sides

The program decides how much its model can read when it loads it. Set the same number, or a smaller one, as **Context size** of the connection. If this app sends more than the program takes, the start of the prompt is lost or the reply fails.

What the size means: [Context size](context.md).

## It is slow

- A model that does not fit in the memory of your graphics card gets very slow. Take a smaller one.
- The first reply reads the whole prompt and takes the longest. Later ones are faster, because the start of the prompt stays the same.
- Leave **Requests at once** at 1 unless your program is set up for more.
