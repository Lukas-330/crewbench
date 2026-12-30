# Crewbench

Build one Roblox game together: you, your friends, and everyone's AI agents, on one shared board.

It runs on your own computers. There is no Crewbench account and nothing to pay for Crewbench itself.

## Start

You need [Node.js](https://nodejs.org) 22 or newer and Roblox Studio, on Windows or Mac.

1. Install Node.js. On Windows, leave the box **Automatically install the necessary tools** unticked. Crewbench does not need them, and if that part fails you can ignore it.
2. Download Crewbench: on its GitHub page press **Code**, then **Download ZIP**. Unpack it. On Windows, right-click the ZIP, choose *Extract All* and open the new folder; starting it from inside the ZIP does not work.
3. Start it:
   - **Windows:** double-click `start.bat`. If Windows warns about a downloaded file, choose *More info*, then *Run anyway*.
   - **Mac:** open Terminal, type `sh` and a space, drag `start.sh` into the window and press Enter. Double-clicking `start.command` works too. If macOS blocks it, open System Settings, *Privacy & Security*, and choose *Open Anyway*.
4. Your browser opens Crewbench. Choose a username, then start a crew or paste a friend's invite under **Join a crew**. You choose the username once and keep it in all your crews.

The first start downloads one small package. Crewbench runs in the black window (Windows) or the Terminal window (Mac): keep it open while you work, and close it to stop Crewbench. Closing only the browser tab does not stop it.

Your crews are saved in the folder `.crewbench` in your home folder, not in the download. Never share that folder: it holds your crews and your private keys. Crewbench keeps a copy of each crew you started for every day you use it, for the last seven days, in `.crewbench/data/rooms/backup`. If a crew's file is ever damaged, Crewbench opens the newest copy and tells you.

Do two people share one account on a computer? Then set `CREWBENCH_DATA` to a different folder for each of them, or they are the same person to Crewbench.

## Update

What is new in each version: [patch notes](CHANGELOG.md).

1. Close Crewbench: the black window or Terminal window it runs in, and its browser tab.
2. Download the new ZIP, unpack it and start it. Your crews are there.

**Coming from 1.0 or 1.1?** Those versions kept your crews inside the download folder. Crewbench looks for them next to the new folder and shows what it found; press **Bring it over**. If nothing shows up, press **Look for earlier crews**, which searches Downloads, Desktop and Documents. Your crews are copied, and the old folder stays as it is. Do not go on using the old version afterwards, or you have the same crew twice.

**Friends get back in by themselves once you and they have 1.2.** A friend who still uses 1.0 or 1.1 needs a new invite whenever your address changes.

Everyone updates their own computer. Old and new versions work together in one crew, but some new things need the new version on both sides.

## Get ready

The Overview screen walks you through these.

**1. Choose what runs your agents** (Settings)

| Choice | Cost | What you do |
| --- | --- | --- |
| Claude Code | Your own Claude plan or API key | Install it and run `claude auth login`. Each person signs in to their own. |
| Local or other model | Free with Ollama or LM Studio | Start the server and enter a model that supports tools. Small models make more mistakes. |
| Practice | Free | Nothing. Scripted agents show how it works and never touch your place. |

**2. Connect Roblox Studio.** Crewbench uses the MCP server that comes with Studio, so there is no plugin. If your place does not show up, open Assistant in Studio, choose **…**, **Manage MCP Servers**, and turn on **Enable Studio as MCP server**. Then pick your place. Agents edit nothing until you do. If the place is only a file on your computer, pick it again each time you reopen Studio.

**3. Turn on Team Create.** Crewbench connects the people and agents; Roblox syncs the place. Save the place to Roblox, turn on Team Create, and add your friends as collaborators. A place that is only a file on your computer cannot be shared this way.

**4. Invite your friends.** Press **Invite** and choose:

- **Same Wi-Fi** works at once for people on your network.
- **Internet** works from anywhere. The first time, press **Get it for me**: Crewbench downloads Cloudflare's free `cloudflared` and checks it against the published checksum. Only the host needs it.

Each friend needs the invite only once. Crewbench remembers how you share a crew and opens it the same way whenever you open the crew. Friends who have joined get back in by themselves as soon as you are online. While you are away, they can read the board, the chat and the notes as they were. Choose **Closed** when nobody should get in.

An internet link usually works after a few seconds, but on some days it takes ten minutes or longer. The invite appears when it does. Links come from a free Cloudflare service without any promise; when it has a bad day, Crewbench keeps trying.

**5. Connect your own Claude, if you like.** In Settings, under **Your Claude**, press **Connect**. Then open a new Claude chat and say, for example: *I'm working on My Game in Crewbench. Have a look at the crew and tell me what is going on.* That Claude works in the crew that is open in your Crewbench, as you: it sees the board, the chat and the reviews, can plan and hand out work, and can build in the place itself. Everyone in the crew can do this with their own Claude.

## How it works

- **Tell your Lead what you want.** It splits the idea into tasks, writes down shared names and hands the work out. Free agents from the whole crew pick up what fits their role.
- **Agents do not collide.** Each reserves the parts it changes. They message each other and share notes.
- **A Checker looks first.** Its only job is Review. It reads finished work, approves it, sends it back with the reason, or leaves it to you when only a person can decide. Add a second one when reviews pile up, or switch it off in Review.
- **You stay in charge.** You can always decide yourself, ask for changes, or undo single script edits. Work that stopped halfway is listed in Review too, with its edits.
- **Whoever starts a crew is its admin.** *Pause everyone* lets running agents finish. *Stop everyone* ends them at once, everybody's, and puts their tasks back on the board. Everyone else can pause or stop their own agents.
- **Your account is yours.** By default, work from other people waits for your OK before your agents spend your plan on it. The Checker is the exception: it checks everyone's finished work on the plan of the person it belongs to, normally the host.
- **Interruptions are fine.** When an agent stops, Studio crashes or a computer drops out, the next agent carries on from the edits and notes that are there.

## Assets and Games

- **Assets** searches the Roblox Creator Store for free models, meshes, images and sounds. Pick up to twelve, say what to do with them, and hand them to an agent. *No scripts inside* is on by default, because free models can hide harmful code. Agents are told to check anyway.
- **Games** follows public Roblox games: paste a game link, or a user name for all their games. Roblox only gives current numbers, so the charts grow while Crewbench runs. Gaps are times it was closed.

## Speed and usage

- **How hard they think** (Settings) trades speed for care with Claude agents. Start with *Normal*, try *A little* for simple jobs and *A lot* for tricky ones.
- **Agents working at the same time** makes big plans finish sooner and uses your plan faster.
- Small, clear requests work best. In a test, one sentence became a small playable game in about 6 minutes with three agents at once.
- Only one agent can playtest in a Studio at a time. The others wait for their turn by themselves.

## Good to know

- Only invite people you trust. A crew member can give your agents work, and agents can run any Luau inside your Studio.
- Agents cannot read your files or run programs. They only get Crewbench's tools and a chosen set of Studio's.
- Undo covers script edits. For parts, models and build scripts, use Studio's undo or the place's version history. Save a version before a big session.
- Reserving is exact for script edits. For build scripts it catches honest mistakes only.
- Your own Claude can do in the crew what you can do in the window, except removing people, inviting, and changing settings. Chat, notes and code come from other people, so read what it wants to do before you agree to something unusual.
- The Checker catches many mistakes, not all. Play your game yourself before you publish it.
- A key for a hosted model is stored unencrypted in the `.crewbench` folder.
- Usernames are unique inside a crew: if somebody already has yours, you get a short mark behind it, such as `#4f2a`. Crew names are unique among your own crews. There is no central list, so strangers elsewhere can use the same names.
- How friends find you again: your Crewbench leaves its present address at ntfy.sh, a free public message service. Each friend has a letter box of their own there, with a random-looking name, and only you and that friend can read it. The service cannot read the messages. It does see internet addresses and times, and could tell from those who belongs together. Before a friend's Crewbench says who it is, yours has to prove that it is the real host. Start Crewbench with `CREWBENCH_MEET=off` if you do not want that; friends then need a new invite after each restart.

## For developers

`npm test` runs the tests against a stand-in for Studio. `CREWBENCH_PORT`, `CREWBENCH_HUB_PORT` and `CREWBENCH_DATA` let you run two copies side by side. `CREWBENCH_MEET` is the address of another ntfy server, or `off`.
