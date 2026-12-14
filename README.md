# Rovira AI Agents

**A multi-agent AI system that runs the day-to-day work of a small software company — with a human approval gate in front of everything that touches the outside world.**

English · [العربية](README.ar.md)

> This repository is a public showcase. The current, complete system is kept in a private repository and is available for review on request: **reem.mns.ba@gmail.com**. The [`samples/`](samples) folder contains real files copied from it (with app addresses redacted).

![Agent workflow: Telegram or schedule, main agent, specialist agents, approval, publish, audit log](docs/workflow.png)

<p>
  <img src="docs/telegram-chat.jpg" alt="Founder chatting with the agent on Telegram" width="240">
  <img src="docs/how-it-works.png" alt="How the system works, step by step" width="520">
</p>

### The live office

Every agent sits at a desk in its department. When one finishes a draft, it walks to the approvals room and the draft waits under **Waiting** until I approve or reject it with a reason. The screenshots below use demo data, not real clients.

![The live office: every agent at its desk, and the activity feed](docs/office-chat.jpg)

![Drafts waiting for a human decision: approve, reject, or reject with a reason the agent learns from](docs/office-wait.jpg)

---

## What it does

- **Aya, a WhatsApp sales assistant** — answers customers who message first, only from approved product sheets and the company profile. It quotes only the published package prices, word for word, and never invents a price, date, discount or promise (a code check blocks any number that isn't published); anything outside that scope is handed to a human on Telegram, and once the human replies, Aya goes silent in that chat. It has no way to start a conversation or broadcast.
- **24 role agents** (defined in one file, `roles.js`) — market research, competitor watch, leads, marketing manager, reels, ads, Google Play pages, requirements & pricing, backend, Flutter, UI/UX, security, a CTO, app owners, career coach, motion and montage. Each one does a task, then its result **waits for a human decision**. Around them run ~10 specialized agents (accountant, follow-ups, quality review, token keeper, initiative, etc.).
- **A live office** — a password-protected web app showing every agent, pending approvals, recent work, spending and lessons learned. Its buttons call the exact same functions as Telegram and the CLI; it has no power of its own.
- **Team meetings led by a CTO agent** — the founder raises a topic, 2–7 agents give opinions, answer each other, and the leader closes with **one** structured decision: the steps, who owns each, and only the yes/no questions nobody else can answer.
- **A video studio** — an agent tours the real web app in a headless browser, keeps screenshots, and the code renders a vertical 1080×1920 MP4 with ffmpeg (text set in code, real screens only — nothing invented by an image model).
- **App testers** — a web tester whose daily checks actually open the public pages (status, speed, mobile viewport, broken links); Android, iOS and Windows testers that write targeted test plans (they are told plainly they cannot run the apps, and may not claim they did).
- **Security checks** — a daily, read-only, no-AI scan of the company's *own* pages and server: TLS certificate expiry, security headers, exposed private files (`.env`, `.git/config`, …), `.env` file permissions, and `npm audit`. The agent reports only what is new.
- **A Telegram manager** — the founder's main interface: approve/reject, assign tasks, call meetings, see costs, by text or voice.

## Architecture

```mermaid
flowchart LR
    subgraph People
      F[Founder]
      C[Customers]
    end

    C -- WhatsApp --> AYA[Aya<br/>scoped sales assistant]
    AYA -- out of scope --> TG

    F <--> TG[Telegram manager]
    F <--> OFF[Live office<br/>web app]

    subgraph Agents
      MA[MasterAgent<br/>scheduler + registry]
      RA[24 role agents<br/>roles.js]
      SA[Specialized agents<br/>accountant, quality, ...]
      TD[TeamDiscussion<br/>CTO-led meetings]
      VS[Video studio<br/>browser tour + ffmpeg]
      CK[Site & security checks]
    end

    TG --> MA
    MA --> RA & SA
    RA --> TD
    RA --> VS
    RA --> CK

    RA & SA & TD & VS & AYA --> TC[TrackedClaude<br/>budget + caching + per-agent cost]
    TC --> CL[(Claude API)]

    RA & SA -- requestApproval --> AG{{Approval gate}}
    AG -- notify --> TG
    TG & OFF -- approve / reject --> AG
    AG -- APPROVED only --> EX[Executor<br/>re-checks status]
    EX --> EXT[LinkedIn · Instagram · Facebook]

    AG & EX & TC --> DB[(Firestore<br/>approvals, audit log, usage)]
```

## Engineering highlights

### 1. Nothing external happens without a human
- **Problem:** autonomous agents that can post, message or spend are one bad prompt away from a public mistake.
- **Decision:** agents have no "send" function at all. Every action type is classified in one permission matrix, **deny-by-default**; external ones can only call `requestApproval()`, which writes a `WAITING_APPROVAL` record and an audit entry. Only a human decision moves it on — inside a database **transaction**, so Telegram and the office can never approve the same item twice — and the `Executor` re-checks `APPROVED` itself and has an explicit allow-list of executable action types. Rejections with a reason are fed back so the agent learns. The one exception (Aya) is a narrowly scoped, separately enforced permission.
- **Result:** the worst an agent can do is write a bad draft that waits in a queue. → [`samples/ApprovalGate.js`](samples/ApprovalGate.js)

### 2. Cost control: per-agent tracking, a monthly cap and caching
- **Problem:** dozens of scheduled agents calling an LLM can quietly burn a small company's budget.
- **Decision:** all code talks to Claude through one wrapper. It checks the monthly USD cap before each call, sends it with automatic **prompt caching**, prices the response from its real usage (input, output, cache reads/writes, web searches) and records it per day and per agent. Unknown models are priced at the highest rate, never as free. At 80% the founder is warned; at 100% non-essential agents stop while the customer assistant and the founder's chat keep running. Recording never throws, so a paid answer is never lost.
- **Result:** a hard, visible monthly ceiling with a per-agent breakdown (`/tokens`). → [`samples/TokenBudget.js`](samples/TokenBudget.js), [`samples/TrackedClaude.js`](samples/TrackedClaude.js)

### 3. Safety by code in browser tours
- **Problem:** letting a model drive a real browser inside a live app could change data, send messages or wander off-site — and a prompt rule alone is not a guarantee.
- **Decision:** the model can only *look, press, scroll, go back, keep a screenshot, or finish*. It never types: the demo account's credentials come from the environment and are typed by code, so the model never sees them. Buttons whose labels match save/send/pay/delete/sign-out/add/edit/confirm (Arabic and English) are refused in code, and a tap by coordinates is checked against the label of the element under it (an unlabelled spot is refused too). Network routing aborts every request to a host that is not the app's own; the only exceptions are its Firebase sibling (`*.firebaseapp.com` for a `*.web.app` app) and Google's API and static hosts (`googleapis.com`, `gstatic.com`). Steps and screenshots are capped.
- **Result:** tours that produce real screenshots for videos without being able to modify anything. Covered by its own test file. → [`samples/AppRunner.js`](samples/AppRunner.js)

### 4. Team discussion that ends in one decision
- **Problem:** asking several agents separately produces several overlapping, sometimes contradictory reports for one person to reconcile.
- **Decision:** a two-round discussion — each member gives an opinion, then reads the others and answers them — followed by a leader (the CTO agent in technical meetings) who closes with a **JSON-schema** decision: ready or not, at most 5 fixes, how disagreements were resolved, and at most 3 yes/no questions only the founder can answer. Peer text is treated as information, not instructions. The decision is remembered so a later "yes" is understood.
- **Result:** one short, actionable decision instead of five reports. → [`samples/TeamDiscussion.js`](samples/TeamDiscussion.js)

### 5. CI/CD with tests and automatic rollback
- **Problem:** a bot that serves customers cannot be deployed by hand over SSH and hoped for.
- **Decision:** GitHub Actions runs on every PR and push: every file must parse, every module must load, then the test suite runs against an **in-memory database** (no keys, no real messages). Only a green push to `main` deploys, on a self-hosted runner that connects out to GitHub (no inbound SSH). The service must stay active through a health check; if any step fails, the workflow resets to the previous commit, reinstalls and restarts.
- **Result:** deploys are hands-off, and a broken version rolls itself back. → [`samples/deploy.yml`](samples/deploy.yml)

## Tech stack

Node.js (ESM) · Anthropic Claude API (structured JSON outputs, vision, web search, prompt caching) · Cloud Firestore · Express · Playwright (headless Chromium) · ffmpeg + `@napi-rs/canvas` · WhatsApp Cloud API · Telegram Bot API · LinkedIn / Instagram / Facebook APIs · node `test` runner · GitHub Actions (self-hosted runner) · DigitalOcean · nginx · systemd

## Numbers

Counted from the code, not estimated:

| | |
|---|---|
| Role agents in `roles.js` | **24** |
| Automated tests (`npm run test:office`) | **97**, in 12 test files — all passing |

## My role

I designed, built and operate this system end to end: the architecture, the safety model, every agent's brief, the integrations, the office, the video pipeline, the tests and the deployment. It runs in production for my own company, [Rovira](https://rovira.dev).

**Reem Mansour** — Full-Stack Software Engineer · [rovira.dev](https://rovira.dev) · [LinkedIn](https://linkedin.com/in/reem-mansour-a76938247) · reem.mns.ba@gmail.com
