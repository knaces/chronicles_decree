<!-- icon: image -->
<!-- words: image, picture, generate, stable diffusion, comfyui, automatic1111, forge, swarmui, voice, tts, read aloud, speak, auto read, autoplay, mute, silence, sound, quiet, microphone, dictation, expression, avatar, background -->
# Pictures and speech

**Pictures**

1. Add a [connection](app:/connections/connections) with the type for images.
2. Choose it as the default for pictures under [Connections > Defaults](app:/connections/defaults).
3. Type `/image` in a chat. Alone it draws the scene, and with words it draws those.

**Speech** works at once with the voices of your browser: press the speaker icon on a reply. To silence voices and music everywhere, press the speaker at the top right.

## Pictures by themselves

Under [Connections > Images](app:/connections/images) you set how new chats do it: a picture every so many replies, and a limit so it does not get expensive. For the chat you are in, use [its image settings](app:chat/settings?tab=images).

## With a program on my own computer

Automatic1111, Forge, SD.Next, ComfyUI, SwarmUI and KoboldCpp work. Pick the program as **Provider** of the connection. Automatic1111 and Forge have to be started with `--api`.

## Characters look different every time

Fill in **Appearance** of the [character](app:/library/characters). It goes into every picture that shows them. Some models can also take the avatar as an example: the connection then has a switch for it.

## All pictures of a chat

They are in the [Gallery](app:panel/chat.media). When you delete a message or ask for another version, its pictures stay there under **No longer in the story** until you delete them.

A picture is made in the background: you can go on writing meanwhile.

## Read new replies by themselves

Switch on **Read new replies aloud** in [the sound settings](app:chat/settings?tab=sound) of the chat, or in the menu of the message box. For chats you start later it is under [Settings > New chats](app:/settings/new-chats?section=Reading%20aloud). With a speech connection every reply costs; the voices of your browser are free.

- Only replies written while the chat is open are read, one after the other.
- Sending a message, asking for another version or leaving the chat stops the voice. After **Stop** it goes on with the next new reply.
- In a [free-form party](glossary.md#party) the next one waits until the voice is done.

## No sound at all

The speaker at the top right mutes everything in this browser: voices, samples and [music](music.md). It stays that way until you press it again. While it is muted no voice is made by itself, so none is paid. New music for the story is still made if you switched that on.

## Better voices

Add a connection with the type for speech, and choose it under [Connections > Defaults](app:/connections/defaults). Each character and universe can have a voice of its own.

Whether everything is read or only the text in quotes is set under [Settings > New chats](app:/settings/new-chats?section=Reading%20aloud), and for one chat in [its sound settings](app:chat/settings?tab=sound).

## Speak instead of typing

Press the microphone in the message box. The browser writes down what you say, and it may use its maker's service for that. Not every browser can do it, and on another device it needs a secure address (HTTPS): see [Server > Other devices](app:/server/devices).
