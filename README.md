# Crewbench

Build one Roblox game together: you, your friends, and everyone's AI agents, on one shared board.

It runs on your own computers. There is no Crewbench account and nothing to pay for Crewbench itself.

## Start

You need [Node.js](https://nodejs.org) 22 or newer and Roblox Studio, on Windows or Mac.

1. Install Node.js. On Windows, leave the box **Automatically install the necessary tools** unticked. Crewbench does not need them, and if that part fails you can ignore it.
2. Download Crewbench: on its GitHub page press **Code**, then **Download ZIP**, and unpack it.
3. Start it:
   - **Windows:** double-click `start.bat`. If Windows warns about a downloaded file, choose *More info*, then *Run anyway*.
   - **Mac:** open Terminal, type `sh` and a space, drag `start.sh` into the window and press Enter. Double-clicking `start.command` works too, but macOS may block it the first time because it was downloaded.
4. Your browser opens Crewbench. Write your name, then start a crew or paste a friend's invite under **Join a crew**.

The first start downloads one small package. Never share your `data` folder: it holds your private keys. To update, download the new version and move your `data` folder into it.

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

Internet links change each time you open one, so send a new invite after a restart. The host's Crewbench has to be running for the crew to work together. Choose **Closed** when you are done.

## How it works

- **Tell your Lead what you want.** It splits the idea into tasks, writes down shared names and hands the work out. Free agents from the whole crew pick up what fits their role.
- **Agents do not collide.** Each reserves the parts it changes. They message each other and share notes.
- **You stay in charge.** Finished work that changed the place goes to Review with every script edit. Approve it, ask for changes, or undo single script edits.
- **Your account is yours.** By default, work from other people waits for your OK before your agents spend your plan on it.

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
- *Pause everyone* lets running agents finish. To stop one right away, click it and choose Stop.
- A key for a hosted model is stored unencrypted in the `data` folder.

## For developers

`npm test` runs the tests against a stand-in for Studio. `CREWBENCH_PORT`, `CREWBENCH_HUB_PORT` and `CREWBENCH_DATA` let you run two copies side by side.
