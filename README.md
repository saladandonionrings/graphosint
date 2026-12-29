# GraphOSINT

![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)
![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?logo=css3&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)

Link analysis tool for OSINT. Create, connect, and organize entities
on an interactive graph in the browser. Works for people-centric cases
(identities, accounts, emails, locations, schools, workplaces) and
for corporate ones
(companies, domains, netblocks, servers, IPs, certificates).

## Features

Create entities and links, label links, search (including notes and
tags), merge duplicate entities, undo/redo, local autosave, colored
tags, photo attachments, filter by entity type, directed links,
neighbor highlight on hover, minimap, light/dark theme, graph stats,
CSV/JSON import, PNG/SVG export, CSV asset inventory export,
self-contained HTML export.

Each entity type has its own icon and color: a house for an address,
an at sign for an email, a phone, a profile for a username, a globe
for a domain, and so on. A tagged entity takes its newest tag's color.

A classification can carry more than one value: an identity has a date
of birth, a physical address has a second line, postal code, city and
country, a school and a workplace each have a name, an address, the
years they cover and a link. Emails, phones and addresses are
marked as currently in use or former, and only the former ones are
recorded as such. Any entity can hold several source links. The same page added twice,
whatever its capitals or trailing slash, is kept once, and a link can
be dropped from the entity panel without reopening the form.

Creating an entity never removes one. A value that already exists is
pointed out and both are kept; merging two is deliberate, from the
right click menu with both selected.

The session is kept in the browser's IndexedDB, which holds a case
with photos. Local storage, which it replaced, stops at about five
megabytes and failed by silently keeping the last version that fit, so
anything added after that point was lost on reload.

An email also records the sites the address is registered on, each
with the page it was found through, and a Google address gets a GAIA
ID field whose Maps contributions page is linked from the panel.

## Tests

`tests/` drives the real page in a headless browser over the flows that
matter: linking two entities, linking a collapsed group, dragging,
what survives a reload, overlap, and that creating never deletes.

    cd tests && npm install && npx playwright install chromium && npm test

## Discord

`bot/` is a Discord bot that browses a case inside a channel, read-only:
load a JSON export with `/case load`, then walk it with `/case show`,
classification to entity to the entities it is linked to, and search it
with `/case find`. The case stays on the machine running the bot and
is only shown in the channel it was loaded into, so Discord's own
permissions decide who reads it. See `bot/README.md`.

## Sharing a case

Share HTML writes one file holding the app, the graph library and the
case itself. Send it to someone who has neither: they open it in any
browser, offline included, and get the graph, the entity panel,
search, filters, grouping and the stats. It opens read-only, so it
cannot write to their own saved case, and the editing controls are
not in it. The data is in the file by design, which is the point of
sending it; this is a viewer, not a lock.

Discord caps attachments at 10 MB and the export warns past 9 MB, a
limit only photos realistically reach. Discord does not preview an
HTML attachment, so post the PNG export alongside it for a visible
thumbnail.

A username is entered once with every site it is on. Each site becomes
its own account, so each keeps its own favicon, profile link and place
in the graph, and they collapse under a single handle like any other
accounts.

An entity with a photo wears it as its face, cut to a circle, instead
of the icon for its kind, in the PNG and SVG exports as well as on
screen. The crop button on a photo opens a framing view: drag and zoom
to choose what the circle shows. A wide photo is cropped, never
squashed. Removing the photo brings the icon back.

The first identity in an empty case is offered as its main focus, and
is drawn larger with a ring around it. Every identity created after
that can either take the focus over or be placed in relation to it,
father, sister, wife, friend and the rest, which draws the link for
you. Only one identity carries the case at a time.

Sort by category puts every kind of entity in its own block, each
labelled with what it holds. Counts are worn on the icon: how many
accounts a collapsed handle stands for, how many sites an address or a
number is registered on. Spacing accounts for label width, so text does not run
into text.

Suppr or Delete removes the selected entities and the links that hung
off them; Ctrl+Z puts them back. Deleting a collapsed group removes the
accounts behind it, after a word of warning.

The Other classification is for anything the list does not name: a
vehicle, an object, an event. Pick its icon from the selection in the
entity form.

Linking is two clicks: the entity, then what to link it to. Escape
leaves the mode. A pair already joined is not given a second link.
Linking a collapsed handle links every account behind it, one edge
each, and leaves the group collapsed.

Dragging an entity pulls its neighbours along, then the graph settles
and is pinned again. Hovering moves nothing.

The same handle found on several sites is collapsed into one `@handle`
node once the graph passes fifteen entities, since a dozen near
identical nodes is unreadable. Clicking it lists every account behind
it in the side panel, one row per site with its links, and the group
can be expanded from there. The at-sign button forces grouping on or
off whatever the graph size. Collapsing only changes the view: the
per-site entities stay in the data, the exports and the stats.

For the sites whose profile URL follows from the handle (x, Instagram,
LinkedIn, Reddit, GitHub, Telegram, TikTok, Tumblr, Revolut, Zepeto
and others), the panel offers that link directly. It is built from the
handle and the site, so it says where the profile would live, not that
it exists.

Typing a value picks the type on its own: `+33 6 ...` is a phone,
`a@b.com` an email, `192.0.2.0/24` a netblock, `example.com` a domain,
`CN=...` a certificate. Choosing a type by hand turns the detection
off for that entity. The same detection fills in unknown or missing
types on CSV and case imports.

Once the layout settles it is pinned, and no two entities are left
sitting on top of each other: anything closer than a node's width is
pushed apart, including entities created on the same spot. Labels sit
on a plate of the canvas color, so a link crossing one does not run
through the text.

Imported cases are laid out as a radial tree around their target, with
ring spacing derived from how many nodes sit on each ring, so a large
case stays readable. The arrange button re-runs that layout on the
whole graph at any time.

## What is established and what is a lead

Every entity carries a status, chosen when it is created: `CONFIRMED`
or `UNCONFIRMED`. A lead is drawn with a dashed amber ring on the
graph and in the SVG export, so an unverified entity is never mistaken
for an established one. Right-clicking an entity switches it either
way without reopening the form. A case export that calls a node
`candidate`, `suspected` or `unverified` is read as a lead.

Clicking an entity leaves its own links standing, drawn heavier, and
fades everything else, which is what makes a crowded case readable:
on a graph of any size the lines cross, and following one by eye is
otherwise hopeless. Clicking the background brings it all back.

The arrange button lays the case out as rings around its most
connected entity, which is the layout with the fewest crossings. The
sort button groups entities by kind instead, at the cost of long links
across the graph.

Several links between the same two entities are bowed to either side
so each keeps a path of its own, on the graph and in the exports,
rather than being drawn one on top of the other and read as a single
line. Links between different pairs still cross where the case says
they do.

## Image exports

`Export PNG` and `Export SVG` are both drawn from the entity positions
rather than copied off the screen, and both carry their images inside
the file. A favicon shown on the graph is fetched once at export time
and embedded; a site that will not serve its icon to a script leaves
that entity drawn with the icon for its kind, and the export says how
many. A case that fetched favicons can therefore still be exported,
where copying the screen was refused outright by the browser.

## Importing a case

`Import JSON` takes a GraphOSINT export, or a foreign case export whose
nodes are described by `key` / `type` / `label` / `notes` / `status`.
Types are mapped onto the built-in ones (`employer` and `org` become
companies, `cidr` and `asn` become netblocks, an unknown type falls
back to what the value looks like, then to a note), `status` becomes a
colored tag, and links come from an `edges` array when present.
Without one, reference fields such as `"domain": "example.com"` are
followed and anything left unreferenced is attached to the case
target.

`examples/` holds two fictional fixtures covering both paths:
`person-case.json` (identities, aliases, accounts, family, with an
explicit `edges` array) and `company-case.json` (subsidiaries, domains,
netblocks, servers, certificates, structure rebuilt from reference
fields alone).

## Usage

`index.html` is standalone, open it directly in a browser.

Or run through Streamlit:

```
pip install streamlit
streamlit run app.py
```

## Stack

HTML, CSS, JavaScript, vis-network, Phosphor Icons.
