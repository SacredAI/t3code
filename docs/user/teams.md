# Microsoft Teams

Ask an agent to message someone on Teams, such as "tell Riley the build is fixed". It finds the
chat, shows you the exact text and who gets it, and sends it once you approve. Every message says an
AI wrote it and that replies come to you.

Agents see the names of your chats and the people in them. They can't read messages, and they can
only send to chats that already exist.

## Set it up

1. Pick the machine to send from. One that is always on works best.
2. Open **Settings → Tools → Microsoft Teams** for the machine your agents run on, and set **Send
   from** to the one you picked: **This machine**, or another it [links to](./remote-access.md).
3. Select **Sign in**, then enter the code at Microsoft. You can do this from any device, including
   for another machine. The sign-in is saved on the machine that sends.

If there is no **Sign in** for another machine, this app isn't connected to it. Add it in
**Settings → Environments**, or check that it's on.

Messages go out from the account you signed in with. Your organization may need to allow
**Microsoft Graph Command Line Tools**, the Microsoft app T3 Code signs in with.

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
