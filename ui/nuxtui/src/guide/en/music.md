<!-- icon: music -->
<!-- words: music, song, track, soundtrack, mood, ambience, background music, mp3, playlist, make music, generate music, ace-step -->
# Play music that fits the mood

1. Add your own tracks under [Library > Music](app:/library/music) and give each the moods it fits, such as calm or battle.
2. In a chat, open the menu of the message box (three dots) and choose **Music**.
3. Press a mood. Tracks of that mood take turns until you choose another one.

While music is on, a note beside the message box opens the player again. To switch it off, choose **No music** under **Who chooses the music**.

## Let the story choose

Set **Who chooses the music** to **The story**. The mood then changes when a reply names one. By itself the AI is told nothing about music, so add one of these:

- the entry **Music trigger** of the [Promptbook](app:/library/promptbook), attached to the chat under [its prompts](app:chat/settings?tab=prompts). It tells the AI the moods you have tracks for.
- the entry **Music for the scene** of the lorebook **Occasional instructions**. It asks only now and then, and is off until you switch it on.
- a card that brings its own rules for music.

If replies already pick an expression, a track with a mood of the same name plays without either.

## Have music made

You need a [connection](glossary.md#connection) of the type **Music**, for an online service such as NanoGPT or for KoboldCpp with a music model. Choose it as **Making music** under [Connections > Defaults](app:/connections/defaults).

1. Press **Make tracks** in [Library > Music](app:/library/music), or in a universe under its pictures.
2. Say how it should sound, choose moods and how many.
3. Press **Write the prompts with AI**, or **Simple prompts** to use no AI. Change what you like. Nothing is made yet.
4. Press **Make**. The tracks come one after the other while you do something else. Listen, then keep or throw away each one.

Online services take money for each track. A maximum for each day is in the connection; it holds for tracks the story asks for.

## Music models on my own computer

KoboldCpp can make music if you load a music model in it. Which one suits you depends on two things:

- **Graphics memory.** Larger models need more. If the same card also runs your chat or makes pictures, they share it.
- **Time.** A slow card can need as long for a track as the track plays.

What we tried, and on which computer, is under **Making music** in [Connections > Defaults](app:/connections/defaults).

## New music during a chat

Set **Who chooses the music** to **The story, with new tracks**. When the story names a mood without a track, one is made in the background, and it plays when it is ready. How the moods sound is under [Settings > Prompts](app:/settings/prompts?section=Music%20prompt), how many tracks may be made under [Settings > New chats](app:/settings/new-chats?section=Music) and in the chat's [sound settings](app:chat/settings?tab=sound).

If the same program writes your chat and makes the music, replies would wait for the track. So the player only offers it: press **Make now** when you take a break. **Make tracks during a chat** in the connection changes that.

A new track belongs to its chat and is deleted with it. **Add to my music** in the player keeps it for all chats.

## Only some of my music

Put tracks into categories of your own, such as Fantasy or Horror. A chat plays from all of them, or only from those you choose in [its sound settings](app:chat/settings?tab=sound). What new chats start with is under [Settings > New chats](app:/settings/new-chats?section=Music).

## Music of one universe

A universe can have tracks of its own: open its editor and look under the pictures. They come before yours. When you export the card, its music goes along only if you say so.

## Nothing plays

- Browsers allow sound only after you pressed something on the page. The note then asks for a press.
- Only one window plays. The others show what is on and can take over.
- A mood without a track changes nothing: the track before goes on.
