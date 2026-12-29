"""Reading a GraphOSINT case, with no Discord involved.

Kept apart from the bot so the parts that interpret a case can be tested
without a gateway connection.
"""

import base64
import binascii
import json
import os
import re

MAX_OPTIONS = 25

# The classification colours of the app, so an entity reads the same in a
# channel as it does on the graph.
TYPE_COLOURS = {
    "person": 0x3B82F6,
    "company": 0xD97706,
    "domain": 0x0D9488,
    "netblock": 0xD946EF,
    "server": 0x65A30D,
    "cert": 0xF43F5E,
    "phone": 0x059669,
    "email": 0xF97316,
    "address": 0x8B5CF6,
    "id": 0xEC4899,
    "ip": 0x0891B2,
    "bank": 0x64748B,
    "school": 0x6366F1,
    "workplace": 0x92400E,
    "note": 0x71717A,
}

TYPE_TITLES = {
    "person": "Identity",
    "company": "Company",
    "domain": "Domain",
    "netblock": "Netblock / ASN",
    "server": "Server",
    "cert": "Certificate",
    "phone": "Phone",
    "email": "Email",
    "address": "Address",
    "id": "Username",
    "ip": "IP",
    "bank": "Finance",
    "school": "School",
    "workplace": "Workplace",
    "note": "Note",
}

# Details rendered on their own or not at all.
HIDDEN_DETAILS = {"Classification", "Raw Data", "TypeKey", "Notes"}

# Details whose stored name reads poorly next to the entities an entity is
# connected to, which carry the word "links" in the channel.
DETAIL_LABELS = {"Links": "Source links", "Link": "Source link", "Registered On": "Registered on"}


class CaseError(ValueError):
    """A file that is not a GraphOSINT case."""


def parse_case(raw):
    """Read an exported case, or say why the file is not one."""
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as err:
        raise CaseError("that file is not JSON") from err

    if not isinstance(data, dict):
        raise CaseError("a case is a JSON object with nodes and edges")

    nodes = data.get("nodes")
    if not isinstance(nodes, list) or not nodes:
        raise CaseError("no entities in that file")

    edges = data.get("edges")
    if not isinstance(edges, list):
        edges = []

    clean_nodes = [n for n in nodes if isinstance(n, dict) and n.get("id") is not None]
    if not clean_nodes:
        raise CaseError("no entities in that file")

    return {"nodes": clean_nodes, "edges": [e for e in edges if isinstance(e, dict)]}


def entity_type(node):
    details = node.get("details") or {}
    return str(details.get("TypeKey") or "note")


def entity_name(node):
    details = node.get("details") or {}
    return str(details.get("Raw Data") or node.get("label") or node.get("id") or "")


def type_title(type_key):
    return TYPE_TITLES.get(type_key, type_key.title())


def node_index(case):
    return {str(n.get("id")): n for n in case["nodes"]}


def counts_by_type(case):
    """How many entities of each classification, commonest first."""
    counts = {}
    for node in case["nodes"]:
        key = entity_type(node)
        counts[key] = counts.get(key, 0) + 1
    return sorted(counts.items(), key=lambda pair: (-pair[1], type_title(pair[0])))


def entities_of_type(case, type_key):
    found = [n for n in case["nodes"] if entity_type(n) == type_key]
    return sorted(found, key=lambda n: entity_name(n).lower())


def neighbours(case, node_id):
    """Every entity linked to this one, with the label of the link."""
    index = node_index(case)
    found = []
    seen = set()
    for edge in case["edges"]:
        ends = (str(edge.get("from")), str(edge.get("to")))
        if str(node_id) not in ends:
            continue
        other_id = ends[1] if ends[0] == str(node_id) else ends[0]
        other = index.get(other_id)
        if other is None or other_id in seen:
            continue
        seen.add(other_id)
        found.append((str(edge.get("label") or "linked to"), other))
    return sorted(found, key=lambda pair: entity_name(pair[1]).lower())


def degrees(case):
    counts = {}
    for edge in case["edges"]:
        for end in (str(edge.get("from")), str(edge.get("to"))):
            counts[end] = counts.get(end, 0) + 1
    return counts


def case_title(case):
    """The most connected entity, which is what a case is usually about."""
    counts = degrees(case)
    best, best_count = None, -1
    for node in case["nodes"]:
        count = counts.get(str(node.get("id")), 0)
        if count > best_count:
            best, best_count = node, count
    return entity_name(best) if best else "Untitled case"


def search(case, query, limit=MAX_OPTIONS):
    """Entities whose name, details, tags or notes hold the query."""
    needle = query.strip().lower()
    if not needle:
        return []

    found = []
    for node in case["nodes"]:
        haystack = [entity_name(node)]
        details = node.get("details") or {}
        for key, value in details.items():
            if key == "TypeKey":
                continue
            haystack.append(flatten_detail(value))
        for tag in node.get("tags") or []:
            if isinstance(tag, dict):
                haystack.append(str(tag.get("text") or ""))
        if needle in " ".join(haystack).lower():
            found.append(node)
        if len(found) >= limit:
            break
    return found


def flatten_detail(value):
    """A detail as one line, whatever shape the app stored it in."""
    if isinstance(value, list):
        return ", ".join(flatten_detail(item) for item in value if item not in (None, ""))
    if isinstance(value, dict):
        site = value.get("site")
        link = value.get("link")
        if site and link:
            return "{0} ({1})".format(site, link)
        return str(site or link or json.dumps(value, ensure_ascii=False))
    return str(value)


def detail_rows(node):
    """The details worth showing, in the order the app stored them."""
    details = node.get("details") or {}
    rows = []
    for key, value in details.items():
        if key in HIDDEN_DETAILS:
            continue
        text = flatten_detail(value).strip()
        if text:
            rows.append((DETAIL_LABELS.get(key, key), text))
    return rows


def tag_texts(node):
    return [str(t.get("text")) for t in (node.get("tags") or []) if isinstance(t, dict) and t.get("text")]


DATA_URL = re.compile(r"^data:image/(?P<kind>[a-zA-Z0-9.+-]+);base64,(?P<body>.+)$", re.DOTALL)


def photo_files(node, limit=4):
    """Attached photos as (filename, bytes), skipping anything unreadable."""
    files = []
    for index, photo in enumerate(node.get("photos") or []):
        if len(files) >= limit:
            break
        if not isinstance(photo, dict):
            continue
        match = DATA_URL.match(str(photo.get("dataUrl") or ""))
        if not match:
            continue
        kind = match.group("kind").lower()
        if kind == "svg+xml":
            kind = "svg"
        try:
            blob = base64.b64decode(match.group("body"), validate=True)
        except (binascii.Error, ValueError):
            continue
        files.append(("photo-{0}.{1}".format(index + 1, kind), blob))
    return files


def case_path(directory, channel_id):
    return os.path.join(directory, "{0}.json".format(int(channel_id)))


def cipher():
    """The key the cases are stored under, when there is one.

    It is read from the environment on every call so it stays out of the
    data directory: a stolen disk, a snapshot or a backup is useless
    without the key, which lives wherever the service reads its secrets
    from.
    """
    key = os.environ.get("GRAPHOSINT_KEY", "").strip()
    if not key:
        return None
    try:
        from cryptography.fernet import Fernet
    except ImportError as err:
        raise CaseError("GRAPHOSINT_KEY is set but the cryptography package is missing") from err
    try:
        return Fernet(key.encode())
    except (ValueError, TypeError) as err:
        raise CaseError("GRAPHOSINT_KEY is not a valid key") from err


def read_case(blob):
    """A stored case, whether it was written encrypted or not."""
    text = blob.decode("utf-8", "replace")
    if text.lstrip().startswith("{"):
        return parse_case(text)

    box = cipher()
    if box is None:
        raise CaseError("that case is encrypted and GRAPHOSINT_KEY is not set")
    from cryptography.fernet import InvalidToken

    try:
        return parse_case(box.decrypt(blob).decode("utf-8"))
    except InvalidToken as err:
        raise CaseError("GRAPHOSINT_KEY does not open that case") from err


def load_case(directory, channel_id):
    path = case_path(directory, channel_id)
    if not os.path.exists(path):
        return None
    with open(path, "rb") as handle:
        return read_case(handle.read())


def save_case(directory, channel_id, case):
    os.makedirs(directory, exist_ok=True)
    os.chmod(directory, 0o700)
    path = case_path(directory, channel_id)

    blob = json.dumps(case, ensure_ascii=False).encode("utf-8")
    box = cipher()
    if box is not None:
        blob = box.encrypt(blob)

    # Written through a temporary file so a case is never half replaced,
    # and never readable by anyone but the service while it is written.
    temporary = path + ".new"
    handle = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(handle, blob)
    finally:
        os.close(handle)
    os.replace(temporary, path)
    return path


def forget_case(directory, channel_id):
    path = case_path(directory, channel_id)
    if os.path.exists(path):
        os.remove(path)
        return True
    return False
