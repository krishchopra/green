# Texting agent

Text it "how is MU?", "what should I do?", "any swaps?" or "what if I buy $1,000 of GOOG?". It reads your Questrade accounts live and answers from the same rules as the dashboard (`../app/core.js`). It also sends:

- **A morning text** at 8:00 AM New York time on weekdays: the last session's biggest moves, what is in a buy zone, what is in a downtrend.
- **Alerts** when something you follow enters its buy zone, or something you own slips into a downtrend. Checked hourly from 10:05 AM to 3:05 PM. At most three a day, and three days apart for the same signal.

It can plan a trade but **can't place one**. Questrade's personal API is read only, so you place orders from the dashboard or the Questrade app.

It has no news, sales figures or profit margins yet. Those are on the dashboard.

## What you need

| | Cost | Notes |
|---|---|---|
| An AWS account | A few cents per question for Claude, close to nothing for the rest | Check that your credits cover Claude on Amazon Bedrock. It is a third-party model, and not every credit does. |
| A Questrade account | Free | Used through its [personal API](https://www.questrade.com/api/documentation/getting-started) |
| A texting service of your own | See below | Pick one. You can switch later. |

**iMessage, through [Sendblue](https://sendblue.com/pricing).** The free plan covers up to 10 people, each of whom texts the number once first. Sendblue doesn't say whether Canadian phone numbers work on it, so try that before building on it. The next plan is US$100 a month.

**Ordinary texts, through [Twilio](https://www.twilio.com/en-us/sms/pricing/ca).** Works with Canadian numbers. A number is US$1.15 a month, and each part of a text (about 160 characters) is roughly 1.7 cents out and 0.8 cents in. Use a paid account: trials [can't send your own wording](https://www.twilio.com/docs/usage/trials). Don't share someone else's account. Whoever holds its keys can read every text, and they pay the bill.

## Set it up

Everything runs in your browser. No installs.

### 1. Put it on AWS

1. Sign in to the [AWS console](https://console.aws.amazon.com/), choose the **US East (N. Virginia)** region, and open **CloudShell** (the `>_` icon at the top).
2. Paste:

   ```
   git clone https://github.com/krishchopra/green.git
   cd green/agent && npm ci && npm run deploy
   ```
3. Keep the two web addresses it prints at the end.

The first time you use Claude on Bedrock, AWS may ask for a short form about how you'll use it. Open **Amazon Bedrock**, find **Claude Opus 5.5** in the model catalog and fill it in there.

### 2. Link Questrade

1. In Questrade's [API Centre](https://www.questrade.com/api/home), accept the agreement, choose **Register a personal app**, and give it read access to accounts and market data.
2. On that app choose **New manual authorization**, then **Generate new token**, and copy it. Each token works once.
3. In CloudShell, with your own phone number:

   ```
   npm run admin -- add +14165550123
   ```

### 3. Try it before setting up texting

```
npm run admin -- ask +14165550123 "how is MU doing?"
```

### 4. Connect a texting service

**Sendblue:** sign up and get your number and API keys. In the dashboard under **Developer > Webhooks**, add the `SendblueWebhook` address for received messages, with a secret you make up. Then:

```
npm run admin -- sendblue
```

**Twilio:** upgrade the account and buy a Canadian number that can send texts. In the number's settings, under **A message comes in**, choose **Webhook**, paste the `TwilioWebhook` address and keep **HTTP POST**. Then:

```
npm run admin -- twilio
```

Text the number "help". The morning text and alerts start once you have texted it.

### 5. Tell it about the rest

It can't see what you saved in the dashboard, so text it once: "I hold 150 units of VFV.TO outside Questrade", "I add $5,000 a month", "add META to my list". If you changed your limits in the dashboard's Setup, text those too, or the two will disagree.

## Adding someone else

Repeat steps 2 and 3 with their number and **their own** Questrade token. Each person sees only their own accounts. Only numbers added this way get an answer.

## Upkeep

| | |
|---|---|
| "I can't read your Questrade account any more" | Make a new token (step 2) and run `npm run admin -- link +1...` |
| Remove someone | `npm run admin -- remove +1...` |
| Send a test text | `npm run admin -- test +1... sms` (or `imessage`) |
| Update to the latest code | `git pull && npm ci && npm run deploy` |
| Turn it all off | `sam delete --stack-name green-agent`, then delete the `green-agent` table in DynamoDB and `/green/agent` in Parameter Store |

## Privacy

- Holdings, tokens and keys live in your own AWS account, encrypted. Nothing personal is in this repository.
- Texts pass through Sendblue or Twilio, and ordinary texts are not encrypted. Scheduled texts leave out dollar totals.
- Your questions, and the holdings needed to answer them, go to Claude inside Amazon Bedrock. Account numbers are never included.
- Anyone holding your unlocked phone can ask it what you own.

## Code

| File | What it does |
|---|---|
| `lambda.js`, `template.yaml` | AWS: receives texts, runs the schedule |
| `channels.js` | Sendblue and Twilio: checks each request is genuine, sends replies |
| `agent.js` | One conversation, from text in to text out |
| `brain.js`, `tools.js` | Claude, and what it may look up or change |
| `picture.js`, `questrade.js` | Loads accounts and prices for the shared rules |
| `scheduled.js` | The morning text and alerts, written without Claude |

`npm test` runs everything against a made-up Questrade and a stand-in for Claude. The design borrows from [StockStalk](https://github.com/krishchopra/stockstalk), rewritten so it can share the dashboard's rules. To use a different Claude model, run `npm run deploy -- --parameter-overrides Model=...`.
