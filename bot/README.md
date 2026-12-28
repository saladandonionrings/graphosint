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

## Running it

1. Create an application at https://discord.com/developers/applications,
   add a bot, and copy its token.
2. Invite it with the `bot` and `applications.commands` scopes. It needs
   no privileged intent and no message content access.
3. Install and run:

       pip install -r requirements.txt
       export DISCORD_TOKEN=...
       python bot.py

Cases are written to `bot/cases/<channel id>.json`, mode 600. Set
`GRAPHOSINT_DATA` to put them elsewhere. `/case forget` deletes one.

## What this protects, and what it does not

The data never becomes a public URL: it goes to the channel, and only
members of that channel see it. The bot logs no case content.

It is not end-to-end encrypted. Discord sees what the bot posts, the
host running the bot holds the case files, and anyone who can read the
channel can copy what they read. Treat the channel as the audience.
