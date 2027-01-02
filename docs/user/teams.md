# Microsoft Teams

Ask an agent to message someone on Teams, such as "tell Riley the build is fixed", or to read it,
such as "what did I miss in Teams today?".

## Send

The agent finds the chat and shows you the message, its pictures and everyone who gets it. It's sent
once you approve, unless you [skip the review](#skip-the-review). Every message says an AI wrote it
and that replies come to you.

When you set **Send from**, Codex uses T3 Code's Teams tools for both reading and sending.
Setting it to **Off** restores your usual Codex connector settings. Changes apply on the next turn.
Claude can still read through its Microsoft 365 connector, but can't send Teams messages with it.

- Messages go out as a card with an optional title. Ask for a plain message if you'd rather not.
- Messages are short by default, with a picture or video and the pull request link if there are any.
  Ask for more detail when you want it.
- "Send Riley a screenshot of this" works with PNG, JPEG and GIF pictures.
- "Send Riley the demo video" adds a local MP4 to a new card. Videos can total up to 50 MiB per card.
- "Reply to Riley’s question about the build" quotes that message. You see the original with your
  reply before you approve.
- "Fix the typo in that message" replaces a message you sent.
- To try it out, ask for a message to your own notes.

Agents can't start new chats or post in channels.

### Pictures and videos

Below Full access, a thread can only send media from its workspace or its own T3 attachments.

The preview shows the video filename and size. When the message goes out, the sending
machine uploads the MP4 to **Microsoft Teams Chat Files** in your OneDrive and adds a view-only link
to the card.
**Anyone in your organisation with the link can watch**, including people outside the chat.
If the video doesn't play inline, use **Open video**. If Microsoft asks for file access, sign in
to Teams again to grant `Files.ReadWrite`.

### Skip the review

In **Settings → Microsoft Teams** (or **Settings → Tools → Microsoft Teams** on mobile), either add
people and chats to **Chats that skip review**, or turn on **Send to any chat without review**. Both
start off. For those chats, the thread's mode then decides:

| Mode                                                                           | What goes straight out                                                          |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| **Full access**                                                                | New messages and replies, with pictures and videos                              |
| **Auto** on Claude and Codex                                                   | The same, once the provider's automatic review allows it                        |
| **Supervised**, **Auto-accept edits**, plan mode, and **Auto** on other agents | Text to a chat you tagged with `@` in that thread, when you say to just send it |

You approve everything else, and always approve an edit to a message you sent.

A chat on the list can have a note, such as "only about code" or "technical decisions I asked you to
share". The agent sends what clearly fits the note and shows you the rest. T3 Code checks which chat
a message goes to. Whether it fits the note is the agent's judgement, which can be wrong, so leave a
chat off the list if a stray message there would matter. Anyone who joins a listed group later gets
these messages too.

Each machine has its own list, which covers the agents running on it. With the Settings top bar set to
**All environments**, you see every listed chat and your changes apply to all connected machines. A
chat that only some machines have names them. Select **Add to all machines** to cover the rest.

Full access is the default mode, and a message can't be taken back. This also covers threads you
aren't watching, such as scheduled tasks. In Auto, the review sees the message and the names of its
files, not what the pictures or videos show.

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
2. Open **Settings → Microsoft Teams** (or **Settings → Tools → Microsoft Teams** on mobile). Set
   the top bar to **All environments** to apply it to every connected machine at once, or pick a
   single machine, then set **Send from** to the machine you picked.
3. Select **Sign in**, then enter the code at Microsoft. You can do this from any device, including
   for another machine. The sign-in is saved on the machine that sends.

If there is no **Sign in** for another machine, this app isn't connected to it. Add it in
**Settings → Environments**, or check that it's on.

Messages go out from the account you signed in with. Your organization may need to allow
**Microsoft Graph Command Line Tools**, the Microsoft app T3 Code signs in with. If Teams refuses
something after an update, sign out and in again to give it the new permissions.

That app is shared with other tools, so the sign-in also carries anything your organization has
already granted it, which can include mail and files. T3 Code uses it for Teams and approved
OneDrive video uploads. Agents get tools instead of the sign-in itself. It's saved on that machine,
where an agent with full access could read it.

## Send from your other machines

[Link each machine](./remote-access.md) to the one that is signed in, with full access. With the
Settings top bar set to **All environments**, changing a Teams setting updates every
connected machine at once; picking a single machine changes only that one. Agents on
the signed-in machine can send too. You approve messages in the thread you're working in, wherever
it runs. A machine without that link can't use Teams.

## Get told when an agent waits

T3 Code can message you on Teams when an agent is stuck until you act: a question, an approval, a
password or sign-in. You get one message per request, with a link to the thread, once it has waited
a minute. It covers the machine that is signed in and every machine that sends through it.

In **Settings → Microsoft Teams → Alerts when an agent waits** (or **Settings → Tools** on mobile),
for the machine that is signed in, turn alerts on (if your build doesn't already include your
organization's workflow URL, paste it first and select **Turn on**). A first message arrives in
Teams, sent to the account you signed in with.

To answer a question, pick an option or type your answer right in the Teams message and select
**Send**. Approvals, passwords and sign-ins only link to the thread, so open the thread for those.

Questions pass through that workflow. Alerts never show the command an agent wants to run. **Turn
off** removes the URL from T3 Code.

An agent that ends its turn with a question in plain text isn't stuck, so it sends no alert.
[Notifications](./remote-access.md#mobile-notifications) cover finished turns.

### Create the alerts workflow

Teams doesn't notify you about messages from your own account, so alerts come from a Teams workflow.
One person creates it, once, for the whole organization:

1. In [Power Automate](https://make.powerautomate.com), create an instant flow with the trigger
   **When a Teams webhook request is received**, and let **Any user in my tenant** trigger it.
2. Add the Teams action **Post adaptive card and wait for a response** (keep its default name). Post
   as **Flow bot**, in **Chat with Flow bot**, set **Should update card** to **Yes**, and enter
   these expressions:
   - **Message**: `triggerBody()?['card']`
   - **Update message**: `triggerBody()?['answered']`
   - **Recipient**: `triggerBody()?['recipient']`
3. Add the Teams action **Post card in a chat or channel**. Post as **Flow bot**, in **Chat with
   Flow bot**, with these expressions:
   - **Recipient**: `triggerBody()?['recipient']`
   - **Adaptive Card**:
     `setProperty(triggerBody()?['receipt'],'fallbackText',string(body('Post_adaptive_card_and_wait_for_a_response')?['data']))`
4. Save it, then copy the trigger's URL and give it to your colleagues.

A Microsoft 365 administrator also has to let **Microsoft Graph Command Line Tools**, the Microsoft
app T3 Code signs in with, [use Power Automate](https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=14d82eec-204b-4c2f-b7e8-296a70dab67e&scope=https%3A%2F%2Fservice.flow.microsoft.com%2F%2FUser&redirect_uri=http%3A%2F%2Flocalhost)
as the person signed in. Afterwards, the browser ends on a page that doesn't load.

The URL alone is no use to anyone outside your organization. Anyone in it can use the workflow to
message a colleague.

## Start a thread from a forward

With alerts on, open **Settings → Microsoft Teams** (on mobile, **Settings → Tools → Microsoft
Teams**). Choose **Project for forwards**. **Model for forwards** follows the project's default
model and effort. Pick a model or change its effort to override that default for forwards only.
Choose **Use project default** to follow the project again.

Turn on **Start threads from forwards** on just one machine per Teams account. If the project or
model becomes unavailable, T3 sends one card. Fix the setting and waiting forwards start
automatically. You don't need to forward them again.

In Teams, choose **Forward** on a message and send it to the **Workflows** chat that posts your
alerts. Add a note with instructions. Without a note the agent summarizes the message and asks
what to do. Workflows may say it can't respond. Look for the **Open thread** card from T3 Code.

- Only your own forwards count. Forward one text message at a time. Pictures, files and bundles
  stay in Teams. The thread links to the original.
- **Send from** chooses the machine that checks for forwards every 30 seconds. It catches up after
  sleep. Changing the sender turns forwarding off on the old machine. Turning the switch off
  stops reading. Turning it back on skips earlier messages.
- Each forward starts a **Supervised** thread. **No project** uses a new scratch folder. A project
  needs a Git remote with a default branch. T3 Code starts a worktree from that branch and runs
  the project's usual setup. Forward only content you can share with the selected model.

### Balance forwards across machines

**Run forwards on** defaults to **This machine**, the signed-in sender. Choose **Auto balance**
to share the work. Only the sender reads Workflows. It sends the text and your note to the
chosen machine. The **Open thread** card names a remote machine and links straight to its thread.
Connect your phone to that machine to open the link.

- Link the sender to each worker with at least Supervised access. For alerts, the worker needs
  a Full access link back to the sender and **Send from** set to that sender. Only link machines
  you trust. The thread itself always starts in **Supervised**.
- Workers must support the chosen provider, model and effort. For a project they also need a
  single active clone of the same repository with a remote default branch. **No project** needs
  only scratch space.
- To use your [load preferences](./remote-access.md#balance-new-threads-across-machines), choose
  **Auto balance** on web or desktop while connected to the sender. It saves your weights and
  receives later changes made while connected. Mobile uses the last saved weights. Unset weights
  count as **Normal**.
- If no worker qualifies, the sender runs the thread unless it is **Manual only**. In that case
  T3 sends a card and starts nothing. Change the preference and forward again.
- Retries keep the same machine, model and effort, even after a restart or settings change.
  If T3 can't confirm the launch, it warns you in Workflows. Check the chosen machine before
  forwarding again. Leave forwarding on to retry there, or switch it off to abandon pending
  retries. This won't stop a running thread.

## Tag a person or chat

Type `@` and part of a name in the composer, then pick the chat. Tagging puts a link to the chat in
your message, so the agent knows exactly which one you mean.

## Stop

Set **Send from** to **Off** to take Teams away from a machine's agents. **Sign out** removes the
saved sign-in.
