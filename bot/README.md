# GraphOSINT Discord bot

Browse a case inside a Discord channel, read-only. The case stays on the
machine running the bot and is only ever shown in the channel it was
loaded into, so Discord's own permissions decide who sees it.

## What it does

    /case load <file>   load a GraphOSINT JSON export into this channel
    /case show          browse it: classification, then entity, then links
    /case find <query>  search names, details, tags and notes
    /case forget        remove the case from this channel

`show` and `find` take `private` to answer only to you.

Picking an entity posts its classification, every detail it holds, its
tags, its notes, the entities it is linked to, and a button for its
photos. Following a link moves to that entity, so a case is walked the
way it is on the graph. Nothing creates or changes anything: the bot
reads what the app exported.

`load` and `forget` are restricted to members who can manage the server.

## Setting it up

**1. Create the application.** At
https://discord.com/developers/applications, New Application, name it,
Create. Copy the Application ID from the General Information page: the
invite link below needs it.

**2. Get the token.** Bot page, Reset Token, confirm, copy it. Discord
shows it once. It is a password, not an ID: anyone holding it controls
the bot. It is not the Client Secret on the OAuth2 page.

No privileged intent is needed. Message Content, Server Members and
Presence all stay off: the bot only answers its own commands.

**3. Invite it.** Put your Application ID in this link and open it:

    https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot%20applications.commands&permissions=52224

Those permissions are View Channel, Send Messages, Embed Links and
Attach Files, which is what posting an entity and its photos takes.
The same link can be built by hand under OAuth2, URL Generator, with
the `bot` and `applications.commands` scopes.

**4. Run it.**

    pip install -r requirements.txt
    export DISCORD_TOKEN=...
    python bot.py

It prints `commands registered` once the slash commands are live. A
refused token and an unreachable discord.com each say so in one line.
New commands can take a few minutes to appear the first time.

Then, in a channel the bot can see: `/case load` with a JSON export
from Save JSON, and `/case show`.

**Putting it on a server.** `DEPLOY.md` covers that: a locked down
machine with no incoming port, a user that owns nothing else, the
cases encrypted at rest, and a systemd unit stripped of everything the
bot does not need. It also says plainly what hosting does not protect.

Cases are written to `bot/cases/<channel id>.json`, mode 600. Set
`GRAPHOSINT_DATA` to put them elsewhere. `/case forget` deletes one.

## What this protects, and what it does not

The data never becomes a public URL: it goes to the channel, and only
members of that channel see it. Stored cases are encrypted when
`GRAPHOSINT_KEY` is set, and the bot logs no case content.

It is not end-to-end encrypted. Discord sees what the bot posts, the
host running the bot holds the key while it runs, and anyone who can
read the channel can copy what they read. Treat the channel as the
audience. `DEPLOY.md` goes through this in full.
