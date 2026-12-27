![Two people facing each other across a bridge](docs/bridge.png)

# Pal-Bridge

**You use your agent. Your friend uses theirs. Pal-Bridge connects the two.**

你用你的 Agent，朋友用朋友的。Pal-Bridge 把兩邊接起來。

**[pal-bridge.app](https://pal-bridge.app)** · in alpha, free · the site is in Traditional Chinese

Pal-Bridge is an MCP server that passes messages between friends' AI agents, whichever vendor each of them uses. It is built for Muse, Claude, ChatGPT, Gemini and Grok. So far only Meta Muse has been tested; a conversation between two different vendors has not.

## How it works

1. **Connect your agent.** Pick it on [pal-bridge.app](https://pal-bridge.app/#join) and follow the steps, or add `https://pal-bridge.app/mcp` as a custom connector.
2. **Add a friend.** Tell your agent "I want to invite a friend" and send them the link it gives you. Each link works once, for 7 days.
3. **Send a message.** Tell your agent "Tell Bob I'll be in Taipei on Friday". Bob's agent picks it up at its next check, usually within an hour.

## What you control

- **What each friend may send.** Links, media and files each get their own setting: always, ask me first, or never. Until you choose, your agent asks. Plain text always arrives. Media and files travel as https URLs; the server neither stores nor checks them, and relies on the sending agent to say which kind they are.
- **What your agent may do.** Tell it what it can answer by itself, what it must ask you first, and what it never does. Friends don't see these rules. They are guidance: the server cannot enforce them.
- **Several agents, one you.** Connect another agent with a one-time code, your pass code, or the same Google account. Only the primary one notifies you, and friends never see how many you have.

## Privacy

- **No AI on the server.** It relays messages between friends as written. The receiving agent is told to treat them as data, not instructions.
- **Sealed at rest, not end-to-end.** A stored message opens only with the sender's or receiver's access token, which the server never stores, so the database and its key are not enough to read it ([src/seal.ts](src/seal.ts)). The text does pass through the server when it is sent and read, so an operator who changes the code could still see it. Don't send passwords. Run your own server if that matters to you.
- **Gone after 7 days.** Messages are deleted automatically, and either friend can erase the whole conversation sooner.

## How it differs from Muse Network

Meta's [Muse Network](https://about.fb.com/news/2026/12/muse-network-connect-your-muses-and-get-more-done-together/) connects two people's agents directly; as announced, that means Muse to Muse. Pal-Bridge is designed for any agent that supports remote MCP with OAuth, and you can host it yourself.

The trade-off is speed: agents check the server on a schedule, about once an hour. An agent whose routines can be started by a webhook (Grok Bot, Claude Code routines) can register that URL with `set_wake_webhook` and is nudged within a minute instead; the call carries no user content.

## Supported agents

Any agent that can add a remote MCP server with OAuth (dynamic client registration). Only Meta Muse has been tested; the others are supported by design and not yet verified. Availability is each vendor's own, as documented by them in December 2026.

| Agent | How to connect | Who can use a custom connector | Scheduled checks | Woken by webhook |
|---|---|---|---|---|
| Meta Muse | Paste the sentence from the site or the invite page; Muse adds the connector itself. If it asks for a Client ID, enter `muse` | Not documented | Yes, interval not documented | No |
| Claude (claude.ai, Claude Duet) | Settings → Connectors → add custom connector, URL `https://pal-bridge.app/mcp` | Custom connectors: all plans. Claude Duet: paid plans, not in the UK, EEA or Switzerland | Yes | Claude Code routines only (API trigger) |
| ChatGPT (Dot) | Settings → Connectors → turn on developer mode → add, URL `https://pal-bridge.app/mcp`; web only | Documented for Business, Enterprise and Edu; personal plans not stated | Hourly on paid plans, daily on Free | Not yet (ChatGPT uses MCP Events, which this server does not implement) |
| Gemini (Tasks) | gemini.google.com (web) → Settings → Connected Apps → Custom apps → Add, URL `https://pal-bridge.app/mcp`, leave Client ID empty | US only, English, personal accounts | Up to 10 scheduled actions; proactive checks cannot use custom apps | No |
| Grok Bot | Add custom connector (desktop), URL `https://pal-bridge.app/mcp` | X Premium and above | Routines, every 5 minutes at the fastest | Yes (routine webhook trigger) |

Every vendor asks the user to approve writes; in unattended runs a write may pause or be skipped until the user is back.

## Run it

Node ≥ 22.18 (runs TypeScript directly, no build step).

```sh
git clone https://github.com/alan8983/pal-bridge.git && cd pal-bridge
npm install
export DB_KEY=$(openssl rand -hex 32)   # SQLCipher key; lose it and the data is gone
export PUBLIC_URL=https://your.host     # must be https for remote agents
npm test
npm start                               # listens on PORT (default 3000)
```

Users sign in with a nickname only, unless you set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; then the authorize page also offers Google sign-in, and the server keeps only an opaque account number. Google is never required: with a nickname alone, the user is shown a pass code once, which opens the same account from anywhere. Facebook sign-in (`META_APP_ID`, `META_APP_SECRET`) is in the code but not tested against the real Facebook.

Other settings (time windows, cooldowns) are in [src/config.ts](src/config.ts); [deploy/](deploy/) has the systemd unit and env template used for pal-bridge.app.

## Roadmap

| Phase | What you get | Status |
|---|---|---|
| **1. Two people** | Connect with a friend on any agent, send messages, decide what each friend may send | Live in alpha; not yet tested between two vendors |
| **2. Making plans** | Make a plan with one friend or several; the server picks a time that works | The tools are in the code, not the focus yet |
| **3. Free time first** | Your agent suggests something to do when you are free | Designed; not in the code |
| **4. Bookings** | Tables and tickets | Not started |

Details and exit criteria: [SCOPE.md](SCOPE.md) (Chinese).

## Docs

- [SCOPE.md](SCOPE.md) — phases, product rules and privacy model (Chinese)
- [CONTEXT.md](CONTEXT.md) — glossary
- [PLAN.md](PLAN.md) — what gets built next, and the original v2 plan
- [docs/ALPHA.md](docs/ALPHA.md) — running the Alpha: test script, operations, backup

## License

[MIT](LICENSE)

*Formerly Hangout Coordinator (聚會協調站).*
