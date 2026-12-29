"""GraphOSINT on Discord: browse a case in the channel, read-only.

The case never leaves the machine running this bot. Discord decides who
sees it, since it only ever appears in the channel it was loaded into.
Nothing here writes to a case: the bot shows what the app exported.
"""

import io
import logging
import os
import sys

import aiohttp
import discord
from discord import app_commands

import case as casefile

LOG = logging.getLogger("graphosint")

DATA_DIR = os.environ.get(
    "GRAPHOSINT_DATA", os.path.join(os.path.dirname(os.path.abspath(__file__)), "cases")
)
VIEW_TIMEOUT = 600
MAX_UPLOAD = 8 * 1024 * 1024


def entity_embed(case, node):
    """One entity: what it is, what it holds, and what it is linked to."""
    type_key = casefile.entity_type(node)
    embed = discord.Embed(
        title=casefile.entity_name(node)[:256] or "(no value)",
        colour=casefile.TYPE_COLOURS.get(type_key, 0x71717A),
    )
    embed.set_author(name=casefile.type_title(type_key))

    for key, value in casefile.detail_rows(node)[:20]:
        embed.add_field(name=key[:256], value=value[:1024], inline=len(value) < 40)

    tags = casefile.tag_texts(node)
    if tags:
        embed.add_field(name="Tags", value=", ".join(tags)[:1024], inline=False)

    linked = casefile.neighbours(case, node.get("id"))
    if linked:
        lines = [
            "{0} **{1}** ({2})".format(
                label.lower(), casefile.entity_name(other)[:60], casefile.type_title(casefile.entity_type(other))
            )
            for label, other in linked[:10]
        ]
        if len(linked) > 10:
            lines.append("and {0} more".format(len(linked) - 10))
        embed.add_field(
            name="Connected to ({0})".format(len(linked)), value="\n".join(lines)[:1024], inline=False
        )

    notes = str((node.get("details") or {}).get("Notes") or "").strip()
    if notes:
        embed.add_field(name="Investigation notes", value=notes[:1024], inline=False)

    readable = len(casefile.photo_files(node))
    if readable:
        embed.set_footer(text="{0} photo(s) attached. Use the Photos button.".format(readable))
    return embed


def overview_embed(case):
    embed = discord.Embed(
        title=casefile.case_title(case)[:256],
        description="{0} entities, {1} links. Read-only.".format(len(case["nodes"]), len(case["edges"])),
        colour=0x3B82F6,
    )
    breakdown = "\n".join(
        "{0}: {1}".format(casefile.type_title(key), count) for key, count in casefile.counts_by_type(case)[:20]
    )
    embed.add_field(name="Classifications", value=breakdown or "none", inline=False)
    return embed


def option_for(node):
    type_key = casefile.entity_type(node)
    return discord.SelectOption(
        label=casefile.entity_name(node)[:100] or "(no value)",
        value=str(node.get("id"))[:100],
        description=casefile.type_title(type_key)[:100],
    )


class Browser(discord.ui.View):
    """One message the whole case is read through.

    It holds no entity of its own: every screen is rebuilt from the case on
    disk, so the message cannot go stale against a reloaded case.
    """

    def __init__(self, case, owner_id):
        super().__init__(timeout=VIEW_TIMEOUT)
        self.case = case
        self.owner_id = owner_id
        self.type_key = None
        self.page = 0
        self.node_id = None
        self.message = None
        self.rebuild()

    # --- what is on screen ---

    def embed(self):
        if self.node_id:
            node = casefile.node_index(self.case).get(self.node_id)
            if node:
                return entity_embed(self.case, node)
        if self.type_key:
            found = casefile.entities_of_type(self.case, self.type_key)
            return discord.Embed(
                title=casefile.type_title(self.type_key),
                description="{0} entities. Pick one below.".format(len(found)),
                colour=casefile.TYPE_COLOURS.get(self.type_key, 0x71717A),
            )
        return overview_embed(self.case)

    def rebuild(self):
        self.clear_items()
        if self.node_id:
            self.build_entity_screen()
        elif self.type_key:
            self.build_list_screen()
        else:
            self.build_overview_screen()

    def build_overview_screen(self):
        options = [
            discord.SelectOption(
                label=casefile.type_title(key)[:100],
                value=key,
                description="{0} entities".format(count),
            )
            for key, count in casefile.counts_by_type(self.case)[: casefile.MAX_OPTIONS]
        ]
        select = discord.ui.Select(placeholder="Pick a classification", options=options)
        select.callback = self.pick_type
        self.add_item(select)

    def build_list_screen(self):
        found = casefile.entities_of_type(self.case, self.type_key)
        pages = max(1, -(-len(found) // casefile.MAX_OPTIONS))
        self.page = min(self.page, pages - 1)
        start = self.page * casefile.MAX_OPTIONS
        shown = found[start : start + casefile.MAX_OPTIONS]

        select = discord.ui.Select(
            placeholder="Pick an entity ({0}/{1})".format(self.page + 1, pages),
            options=[option_for(n) for n in shown] or [discord.SelectOption(label="(empty)", value="none")],
        )
        select.callback = self.pick_entity
        self.add_item(select)

        if pages > 1:
            self.add_item(self.nav_button("Previous", -1, self.page == 0))
            self.add_item(self.nav_button("Next", 1, self.page >= pages - 1))
        self.add_item(self.back_button("All classifications", self.to_overview))

    def build_entity_screen(self):
        node = casefile.node_index(self.case).get(self.node_id)
        linked = casefile.neighbours(self.case, self.node_id) if node else []
        if linked:
            select = discord.ui.Select(
                placeholder="Follow a link",
                options=[option_for(other) for _, other in linked[: casefile.MAX_OPTIONS]],
            )
            select.callback = self.pick_entity
            self.add_item(select)

        if node and casefile.photo_files(node):
            photos = discord.ui.Button(label="Photos", style=discord.ButtonStyle.secondary)
            photos.callback = self.send_photos
            self.add_item(photos)

        self.add_item(self.back_button("Back", self.to_list))

    def nav_button(self, label, step, disabled):
        button = discord.ui.Button(label=label, style=discord.ButtonStyle.secondary, disabled=disabled)

        async def go(interaction):
            self.page += step
            await self.show(interaction)

        button.callback = go
        return button

    def back_button(self, label, handler):
        button = discord.ui.Button(label=label, style=discord.ButtonStyle.secondary)
        button.callback = handler
        return button

    # --- what the reader does ---

    async def interaction_check(self, interaction):
        # Anyone in the channel may read the case; only the person who
        # opened this message drives it, so two readers do not fight over
        # the same screen.
        if interaction.user.id == self.owner_id:
            return True
        await interaction.response.send_message(
            "This browser belongs to someone else. Run /case show for your own.", ephemeral=True
        )
        return False

    async def show(self, interaction):
        self.rebuild()
        await interaction.response.edit_message(embed=self.embed(), view=self)

    async def pick_type(self, interaction):
        self.type_key = interaction.data["values"][0]
        self.page = 0
        self.node_id = None
        await self.show(interaction)

    async def pick_entity(self, interaction):
        value = interaction.data["values"][0]
        if value == "none":
            await interaction.response.defer()
            return
        self.node_id = value
        node = casefile.node_index(self.case).get(value)
        if node:
            self.type_key = casefile.entity_type(node)
        await self.show(interaction)

    async def to_overview(self, interaction):
        self.type_key = None
        self.node_id = None
        self.page = 0
        await self.show(interaction)

    async def to_list(self, interaction):
        self.node_id = None
        await self.show(interaction)

    async def send_photos(self, interaction):
        node = casefile.node_index(self.case).get(self.node_id)
        files = [discord.File(io.BytesIO(blob), filename=name) for name, blob in casefile.photo_files(node)]
        await interaction.response.send_message(files=files, ephemeral=True)

    async def on_timeout(self):
        for item in self.children:
            item.disabled = True
        if self.message:
            try:
                await self.message.edit(view=self)
            except discord.HTTPException:
                pass


class GraphOSINTBot(discord.Client):
    def __init__(self):
        # No message content, no members: the bot only needs its commands.
        super().__init__(intents=discord.Intents.none())
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self):
        self.tree.add_command(case_group)
        await self.tree.sync()
        LOG.info("commands registered")


case_group = app_commands.Group(
    name="case", description="Browse a GraphOSINT case, read-only", guild_only=True
)


def channel_case(interaction):
    return casefile.load_case(DATA_DIR, interaction.channel_id)


@case_group.command(name="load", description="Load a GraphOSINT JSON export into this channel")
@app_commands.describe(file="The JSON exported by GraphOSINT (Save JSON)")
@app_commands.checks.has_permissions(manage_guild=True)
async def load(interaction: discord.Interaction, file: discord.Attachment):
    if file.size > MAX_UPLOAD:
        await interaction.response.send_message("That file is too large.", ephemeral=True)
        return

    await interaction.response.defer(ephemeral=True)
    raw = await file.read()
    try:
        case = casefile.parse_case(raw.decode("utf-8", "replace"))
    except casefile.CaseError as err:
        await interaction.followup.send("Could not read it: {0}.".format(err), ephemeral=True)
        return

    casefile.save_case(DATA_DIR, interaction.channel_id, case)
    LOG.info("case loaded in channel %s: %d entities", interaction.channel_id, len(case["nodes"]))
    await interaction.followup.send(
        "Loaded into this channel: {0} entities, {1} links. Anyone who can read the channel can "
        "browse it with /case show.".format(len(case["nodes"]), len(case["edges"])),
        ephemeral=True,
    )


@case_group.command(name="show", description="Browse the case loaded in this channel")
@app_commands.describe(private="Show it only to you")
async def show(interaction: discord.Interaction, private: bool = False):
    case = channel_case(interaction)
    if case is None:
        await interaction.response.send_message("No case in this channel yet.", ephemeral=True)
        return

    view = Browser(case, interaction.user.id)
    await interaction.response.send_message(embed=view.embed(), view=view, ephemeral=private)
    if not private:
        view.message = await interaction.original_response()


@case_group.command(name="find", description="Search the case in this channel")
@app_commands.describe(query="Name, detail, tag or note to look for", private="Show it only to you")
async def find(interaction: discord.Interaction, query: str, private: bool = True):
    case = channel_case(interaction)
    if case is None:
        await interaction.response.send_message("No case in this channel yet.", ephemeral=True)
        return

    found = casefile.search(case, query)
    if not found:
        await interaction.response.send_message("Nothing matches that.", ephemeral=True)
        return

    view = Browser(case, interaction.user.id)
    view.node_id = str(found[0].get("id"))
    view.type_key = casefile.entity_type(found[0])
    view.rebuild()

    if len(found) > 1:
        select = discord.ui.Select(
            placeholder="{0} matches".format(len(found)), options=[option_for(n) for n in found]
        )
        select.callback = view.pick_entity
        view.add_item(select)

    await interaction.response.send_message(embed=view.embed(), view=view, ephemeral=private)
    if not private:
        view.message = await interaction.original_response()


@case_group.command(name="forget", description="Remove the case from this channel")
@app_commands.checks.has_permissions(manage_guild=True)
async def forget(interaction: discord.Interaction):
    removed = casefile.forget_case(DATA_DIR, interaction.channel_id)
    await interaction.response.send_message(
        "Case removed from this channel." if removed else "No case in this channel.", ephemeral=True
    )


@load.error
@forget.error
async def permission_error(interaction: discord.Interaction, error):
    if isinstance(error, app_commands.MissingPermissions):
        await interaction.response.send_message(
            "Only members who can manage the server load or remove a case.", ephemeral=True
        )
        return
    raise error


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    token = os.environ.get("DISCORD_TOKEN")
    if not token:
        sys.exit("Set DISCORD_TOKEN. See bot/README.md.")

    try:
        encrypted = casefile.cipher() is not None
    except casefile.CaseError as err:
        sys.exit(str(err))
    if encrypted:
        LOG.info("cases are stored encrypted")
    else:
        LOG.warning("cases are stored in clear text: set GRAPHOSINT_KEY to encrypt them")

    # The two ways a first launch goes wrong, said plainly instead of as a
    # traceback from inside the HTTP stack.
    try:
        GraphOSINTBot().run(token, log_handler=None)
    except discord.LoginFailure:
        sys.exit(
            "Discord refused that token. Reset it on the Bot page of the developer portal "
            "and set DISCORD_TOKEN to the new one."
        )
    except (aiohttp.ClientConnectorError, OSError) as err:
        sys.exit("Could not reach discord.com: {0}".format(err))


if __name__ == "__main__":
    main()
