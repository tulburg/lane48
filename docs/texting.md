# Texting a session (S-13)

You can text a Lane48 session from your phone, and the answer comes back as a text. Lane48 does all of it itself (v3); the iMessage bridge is not needed.

## Turning it on

In a session's ⋯ menu, choose **Text this session**, pick a code (2 to 12 lowercase letters or digits, suggested from the title) and, the first time, enter your own phone number or Apple ID. Then text `:code:` from your phone to open that session's channel, and every text after it goes there. **Texts to :code:** in the same menu stops them and frees the code. So does deleting the session.

It uses [imsg](https://github.com/steipete/imsg) to read and send, with imsg's own permissions: Full Disk Access to read Messages, and Automation to send. The dialog names whichever is missing.

**Open Lane48 at login** adds `~/Library/LaunchAgents/dev.lane48.app.login.plist`, which opens Lane48 hidden. It is removed when you turn it off, or turn off the last session's texts.

## Texts you can send

| Text | What it does |
| --- | --- |
| `:code:` | Opens that session's channel. Words after it run at once. |
| Anything else | Goes to the open channel. |
| A swipe reply | Goes to the session that sent the text, whichever channel is open. |
| `:off:` | Closes the channel. |
| `:list:` | Lists the sessions you can text. |

A reply from a session whose channel is not open starts with its `[code]`.

## What happens to a text

1. The shell runs `ui/texts/process.js` with Bun while any session has texting on (`src-tauri/src/texts_process.rs`), and starts it again 2 seconds after it ends by itself. It starts `imsg rpc`.
2. Only your own handle in a one to one iMessage chat is heard. Anything else is dropped before anything is written.
3. The text goes into `~/Library/Application Support/dev.lane48.app/inbox/CODE-ID.jsonl`, and only then is it counted as read. After a crash or a quit, reading goes on from there. Texts sent while Lane48 is quit are read when it opens.
4. The window checks that folder every second. It saves the text in its session's queue, then removes the file. It remembers the last message id per session, so nothing runs twice.
5. The text runs as a normal turn, marked **Sent by text**. Texts that arrive during a turn wait and run one at a time, in order.
6. When the turn ends, the reply is texted back as plain text, with the files it changed. Replies over 1,500 characters are cut at a sentence and end with "The rest is in Lane48." A failed or stopped turn is texted in one line.

At most 30 texts an hour go out; more wait. A text whose delivery is unknown is never sent again: Lane48 says so in the window instead.

## Next to the iMessage bridge (D-38)

Both can run. Lane48 lists its codes and the ids of its texts in `texting-codes.json`; the bridge reads it, stays quiet on them and refuses to register them. Lane48 leaves the bridge's codes to the bridge, and answers an unknown code itself only while the bridge is not running.

## Messages from Spill (v2)

Spill can wake a Lane48 session when you act on its board, with no code. The commands a session's agent runs have `LANE48_WAKE`, the command that wakes that session, and the agent hands it over with `spill agent wake NAME --command $LANE48_WAKE` (without quotes: Spill takes the words apart). You allow that command once on the board.

Spill then runs `scripts/lane48-wake spill SESSION APP` with the message in `SPILL_MESSAGE` and its id in `SPILL_WAKE_ID`. It writes `inbox/SESSION~ID.wake`, starts that Lane48 if it is quit, and exits 0 once the message is saved in the session, 66 when there is no such session, and 75 when Lane48 did not take it in time. A repeated id is ignored for an hour. The message runs as a normal turn, marked **Sent by Spill**, after whatever is running. It approves nothing, and its reply stays in Lane48.

## Approvals (D-12)

A text never approves anything. When a texted turn asks for approval, Lane48 texts "⏸ Waiting for you at the Mac to allow: …", and the turn stops after 30 minutes without an answer, as with schedules. In Auto mode (S-17), what it allows runs without asking.

## What leaves this Mac

Only the replies and the one line notices go out, through Messages. Lane48 logs neither the texts nor the replies. A text is in the inbox folder until its session has saved it, and a reply is in `texting.json` until it is sent. Your handle is only in `texting.json`, which only you can read.

A development build of Lane48 (`scripts/app.sh` without `release`) does not text: it shares the installed app's data and bundle id, so only the installed app answers texts (S-4 v4).
