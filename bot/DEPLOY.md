# Running the bot on a server

The case is personal data about real people. This is how to put the bot
somewhere it is not sitting on a workstation, and what that does and
does not protect.

## What the server needs

Very little: Python 3.10 or later, about 100 MB of memory, and outgoing
HTTPS to discord.com. **No incoming port at all.** The bot opens no
socket; it connects out to Discord and keeps that connection. Nothing
has to be reachable from the internet, which removes the usual way a
small server is broken into.

A plain virtual server is enough. If the case concerns people in the
EU, host it in the EU: this is personal data, and the GDPR follows it.

## Setting it up

On a fresh Debian or Ubuntu, as root.

**1. Close the machine down.**

    apt update && apt upgrade -y
    apt install -y ufw unattended-upgrades git python3-venv
    dpkg-reconfigure -plow unattended-upgrades

    ufw default deny incoming
    ufw default allow outgoing
    ufw allow OpenSSH
    ufw enable

Then make SSH key-only, in `/etc/ssh/sshd_config`:

    PermitRootLogin prohibit-password
    PasswordAuthentication no
    KbdInteractiveAuthentication no

    systemctl restart ssh

**2. A user that owns nothing else.**

    adduser --system --group --home /opt/graphosint --shell /usr/sbin/nologin graphosint

**3. Install the bot.**

    git clone https://github.com/saladandonionrings/graphosint /opt/graphosint
    python3 -m venv /opt/graphosint/venv
    /opt/graphosint/venv/bin/pip install -r /opt/graphosint/bot/requirements.txt

**4. The two secrets.** Generate the key that the stored cases are
encrypted under:

    /opt/graphosint/venv/bin/python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"

Put it and the Discord token in a file only root reads. Use an editor
rather than echo, so neither lands in your shell history:

    install -m 600 -o root -g root /dev/null /etc/graphosint-bot.env
    nano /etc/graphosint-bot.env

        DISCORD_TOKEN=...
        GRAPHOSINT_KEY=...

Keep a copy of the key somewhere safe and away from the server. The
cases cannot be read without it, including by you.

**5. Start it.**

    cp /opt/graphosint/bot/graphosint-bot.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now graphosint-bot
    journalctl -u graphosint-bot -f

It logs `cases are stored encrypted` and `commands registered`. If it
says cases are stored in clear text, `GRAPHOSINT_KEY` did not reach it.

## What this gets you

The cases sit in `/var/lib/graphosint`, mode 700, encrypted, owned by a
user with no shell. The key is not next to them: it is in a root-only
file, so a stolen disk, a provider snapshot or a copied backup is
useless on its own.

The service runs with no capabilities, no access to `/home`, a
read-only filesystem apart from its own state directory, no device
access, and a system call filter. Check it with:

    systemd-analyze security graphosint-bot

The bot logs that a case was loaded and how many entities it holds. It
never logs what is in one.

## What it does not get you

Be clear about this before putting a real case in a channel.

**Discord sees everything the bot posts.** Entity names, addresses,
photos: once the bot answers in a channel, that content is on Discord's
servers under their terms, and it stays in the channel history.
Encryption on your server protects the files at rest, not what you
chose to publish. Use `private: true` on `/case show` and `/case find`
to keep an answer to yourself, restrict the channel to the people who
need it, and require two-factor authentication on the server.

**The host can reach the running process.** Whoever runs the hardware
can read its memory, and the key is in it while the bot runs. A virtual
server protects you from strangers, not from your provider. If that is
not acceptable, run it on hardware you control.

**Anyone who can read the channel can copy what they read.** There is
no technical answer to that. The channel's membership is the real
access control.

**Deleting is not retroactive.** `/case forget` removes the file from
the server. It does not remove what the bot already posted: delete
those messages in Discord as well.
