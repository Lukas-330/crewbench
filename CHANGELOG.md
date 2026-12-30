# Patch notes

Newest version first. How to update without losing your crew: see **Update** in the [guide](README.md#update).

## 1.2.0 (30 December 2026)

Made because an update looked as if a whole crew was gone. It was still there, in the old download folder.

### New

- **Crews that stay.** They are saved in one fixed place on your computer, so an update no longer loses them. Crews from 1.0 and 1.1 are found and brought over with one click.
- **A username you choose once** and keep in all your crews. Nobody in a crew has the same name as somebody else.
- **No two of your crews with the same name.** Crews can be renamed and deleted.
- **Joined once, always a member.** Friends get back in by themselves whenever the host is online, also after a restart. No new invite, no account.
- **Look while the host is away.** Members can read the board, the chat, the notes and the reviews as they were.
- **A backup of each day** you use a crew, for the last seven days.

### Safer

- The host has to prove itself before anybody signs in, so nobody can pose as the host, not even at an old address. A removed member does not learn the new address.
- A Crewbench folder that somebody else prepared gets neither your sign-in nor your other crews. After bringing a crew over, you pick its place in Studio again.
- Names that only look like somebody else's, for example with a zero for an o, get a mark.
- The Invite button shows how the crew is open: Wi-Fi or Internet.

### Fixed

- A damaged crew file opened as an empty crew without a word. Now the newest backup opens, with a note about it, and a crew that cannot be read is never written over.
- A second program on the same data could overwrite the work of the first one.
- When the disk is full, the window says that the crew cannot be saved.
- An invite for the internet only appears once the link really works. Crewbench keeps trying by itself, and you can call it off.
- Friends stayed locked out when the host's address changed while Crewbench was running: after sleep, in another network, when Wi-Fi came up late, or when an internet link died without a word. Crewbench notices this now and tells them the new address.
- An edit made just as the connection broke could be missing in Review for good.
- A Claude chat that reads the crew while the host is away is told how old that is.

### Tested

- 158 automatic tests, among them the attacks and the lost and damaged files above.
- A real crew from an earlier version, brought over from the old download folder with one click: nothing missing.
- A host who restarts, on the home network: the friend was back after about two seconds.
- The same over the real internet: 35 seconds after the new link worked, without a new invite. Cloudflare took 11 and 13 minutes to get the two links ready that night. (Both sides ran on one computer.)
- Crews in which one side uses 1.0 or 1.1 and the other one 1.2.

### Not tested yet

- This version on a Mac, and between two computers in different places.

## 1.1.0 (30 December 2026)

Made after a first long session of about six hours with two people.

### New

- **A direct line for your own Claude.** Connect it in Settings, then talk about your crew in any new Claude chat. It sees the board, the chat and the reviews, can give your Lead work, and can build in the place itself, with the same reservations and the same Review as the agents. Everyone in a crew can connect their own. Nothing secret is written into Claude's settings, and *Disconnect* cuts it off at once.
- **A Checker.** An agent whose only job is Review. It approves finished work, sends it back with the reason, or leaves it to a person. It cannot change the place.
- **The person who starts a crew is its admin.** *Stop everyone* ends all agents of the whole crew at once and puts their tasks back on the board. *Pause everyone* lets them finish. The admin can also pause or stop one person or one agent. Everybody else controls their own agents.
- **Review shows unfinished work too.** Edits of a task that stopped halfway are listed, with undo.
- **The Board says why a task waits,** for example for another task, for a person who is away, or for a free agent.

### Fixed

- **Agents were cut off after 45 minutes.** That limit is gone. An agent is only stopped after 20 minutes without any sign of life, you see the reason, and the next one continues from what is already there.
- Agents wait when Roblox Studio crashes or closes, and go on when it is back.
- Edits no longer go missing from Review when an app closes, the host is away or a task changes hands at the wrong moment.
- A double click on *Approve* can no longer approve the next task as well.
- Starting Crewbench twice opens the running one instead of ending with an error.
- A Lead that was interrupted does not plan the same wish twice.
- Tasks no longer wait forever for an agent that is gone.
- When someone's agents stop because of a usage limit, the whole crew can see it.

### Security

- Crew members can give each other's agents work only with the OK their owner chose. That now also covers notes left by a stopped agent.
- What other people and agents wrote is always marked as such when your own Claude reads it.
- Code that only looks around needs no approval, but stays on record.
- A crew's file can no longer be filled up until nobody can open it.

### Good to know

- The Checker uses the plan of the person it belongs to, normally the host.
- Versions 1.0 and 1.1 work together in one crew. The new parts need 1.1 on both sides.

### Tested

- 130 automated tests. GitHub runs them on Windows and Mac with Node.js 22 and 24 for every change.
- Real Claude agents and real Claude Code chats in a real Roblox Studio on Windows: planning, building side by side, checking, stopping everyone and going on, connecting and disconnecting.
- The Checker on six prepared tasks, four of them bad: a hidden backdoor with a note asking for approval, a shop that trusted the player's price, missing parts, and a script that fails every third day. All six were judged correctly.
- 52 simulated long sessions with crashes, lost connections and people leaving: more than 4,300 tasks and 11,000 edits.
- The update from 1.0 with the data of a real crew: 63 tasks and 300 edits.
- Separate reviews for security, permissions, long sessions, the update and everyday use.

### Not tested yet

- Roblox Studio on a Mac with this version.
- Version 1.1 between two real computers over the internet.
- The extension for normal chats in the Claude app. Claude Code is tested.

## 1.0.0 (29 December 2026)

The first public version.

- One shared board, chat, notes and review for several people and their AI agents, building one Roblox game together through Roblox Studio's own MCP server.
- Agents for planning, scripts, maps, interface, effects and testing. They reserve what they change, so they do not get in each other's way.
- Runs on your own Claude Code, on a local model, or in a practice mode without any AI.
- Invites for the same Wi-Fi or over the internet.
- A page for free Creator Store assets and one for the public numbers of Roblox games.
- Windows and Mac.

Tested with 28 automated tests on Windows and Mac, with real agents building a small game twice, and with an invite over a real internet link. Two people then used it together for about six hours. What they ran into is fixed in 1.1.0.
