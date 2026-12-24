# Microsoft Teams

Ask an agent to message someone on Teams, such as "tell Riley the build is fixed", or to read it,
such as "what did I miss in Teams today?".

## Send

The agent finds the chat and shows you the message, its pictures and everyone who gets it. It's sent
once you approve. Every message says an AI wrote it and that replies come to you.

- Messages go out as a card with an optional title. Ask for a plain message if you'd rather not.
- "Send Riley a screenshot of this" works too. Pictures need a thread with full access.
- "Fix the typo in that message" replaces a message you sent.
- To try it out, ask for a message to your own notes.

Agents can't start new chats or post in channels.

### Skip the review

Turn on **Send without review** in **Settings → Tools → Microsoft Teams** for the machine your agents
run on. Then tag a chat with `@` and tell the agent to just send it: "tell @Riley the build is
fixed, just send it". That message goes straight out.

T3 Code checks that you tagged the chat in that thread. You still approve the message if you didn't,
or if you didn't ask to skip it.

## Read

Agents can read and search your chats, list your teams and channels, and look at pictures in
messages. Reading doesn't ask first. A search covers the latest messages of your 50 most recent
chats, and the agent says what it left out.

For more than that, ask for it: "read our whole chat with Riley and list every decision", or "which
message this year got the most reactions?". The agent reads the full history from Microsoft into a
file on the machine it runs on. It can only read Teams this way, not your mail or files.

Reading a channel's messages also needs an administrator to approve `ChannelMessage.Read.All` for
Microsoft Graph Command Line Tools.

## Set it up

1. Pick the machine to send from. One that is always on works best.
2. Open **Settings → Tools → Microsoft Teams** for the machine your agents run on, and set **Send
   from** to the one you picked: **This machine**, or another it [links to](./remote-access.md).
3. Select **Sign in**, then enter the code at Microsoft. You can do this from any device, including
   for another machine. The sign-in is saved on the machine that sends.

If there is no **Sign in** for another machine, this app isn't connected to it. Add it in
**Settings → Environments**, or check that it's on.

Messages go out from the account you signed in with. Your organization may need to allow
**Microsoft Graph Command Line Tools**, the Microsoft app T3 Code signs in with. If Teams refuses
something after an update, sign out and in again to give it the new permissions.

That app is shared with other tools, so the sign-in also carries anything your organization has
already granted it, which can include mail and files. T3 Code only uses it for Teams, and gives
agents tools instead of the sign-in itself. It's saved on that machine, where an agent with full
access could read it.

## Send from your other machines

[Link each machine](./remote-access.md) to the one that is signed in, with full access. Then set
**Send from** to it in the other machine's settings. Agents on the signed-in machine can send too.
You approve messages in the thread you're working in, wherever it runs. A machine without that link
can't use Teams.

## Tag a person or chat

Type `@` and part of a name in the composer, then pick the chat. Tagging puts a link to the chat in
your message, so the agent knows exactly which one you mean.

## Stop

Set **Send from** to **Off** to take Teams away from a machine's agents. **Sign out** removes the
saved sign-in.
