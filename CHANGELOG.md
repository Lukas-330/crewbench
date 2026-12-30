# Patch notes

Newest version first. How to update without losing your crew: see **Update** in the [guide](README.md#update).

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
