# Nyx — your AI assistant on WhatsApp

Nyx is a personal AI assistant that lives in WhatsApp. Message it like a friend and it can:

- 💬 Answer questions and search the web (Gemini + optional Tavily)
- 👥 Hang out in a group chat and help your team (replies when @mentioned or with `!ask`)
- 🧑‍💻 Know your GitHub repos and what you've been working on
- 📨 Take messages for you and page your phone only when something is truly urgent (ntfy)
- 📧 Triage your email, read voice notes, and more (all optional)

Everything optional is **off until you turn it on**.

## Quick start (5 minutes)

You need: [Docker](https://docs.docker.com/get-docker/) and a free [Gemini API key](https://aistudio.google.com/apikey). A spare WhatsApp number is recommended.

```bash
git clone https://github.com/hunch62212-blip/nyx-whatsapp-assistant.git
cd nyx-whatsapp-assistant
cp .env.example .env                     # settings (edit BOT_NAME, GITHUB_REPO, ...)
echo "GEMINI_API_KEY=your-key" > secrets/gemini.env
touch secrets/github.env secrets/tavily.env secrets/browser.env
docker compose up --build
```

Scan the QR code in the log with WhatsApp → **Settings → Linked devices**. When you see `Connected.`, press Ctrl-C and run it in the background:

```bash
docker compose up -d
```

Now DM the bot or `@` it in a group. 🎉

### Without Docker
```bash
npm install
npm run dev          # reads .env (put GEMINI_API_KEY there)
```

## Settings
All settings live in `.env` — every option is explained in [`.env.example`](.env.example). Handy ones:

| Setting | What it does |
|---|---|
| `BOT_NAME` | The bot's name |
| `TRIGGER` | Prefix that calls the bot in groups (default `!ask`) |
| `ALLOWED_CHATS` | Lock the bot to specific chats |
| `OWNER_PHONE` | Your number, so Nyx knows you're the boss |
| `GITHUB_REPO` | Repo Nyx can answer questions about |
| `NTFY_TOPIC` | Urgent phone alerts via [ntfy](https://ntfy.sh) |

## Privacy & safety
- Your WhatsApp session and memory stay in `./data` on your machine. Keys stay in `./secrets`. Both are git-ignored.
- Location, Mac activity and email features are opt-in and only shown to the owner.
- Built-in reply limits (`MAX_REPLIES_PER_HOUR`, etc.) keep the number from looking spammy. Use a spare number — unofficial WhatsApp clients can get banned.

## Tests
```bash
npm test && npm run typecheck
```

## License
MIT — have fun, build cool stuff. Made by a high-schooler 🚀
