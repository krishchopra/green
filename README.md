# green

let's make some bread.

A stock decision dashboard that sits on top of your own Questrade account. It shows what you really own once leverage is counted, where a sensible buy zone might be and why it might be wrong, and lets you plan a trade that you approve in the Questrade app.

These are rules applied to prices, not advice.

## What's in it

| Page | What it does |
|---|---|
| Today | What to do now: up to three moves in order, or nothing. Then all accounts plus outside holdings, exposure with leverage counted, stocks in a buy zone, daily movers and why they moved |
| Stocks | A card for each stock: trend, buy zone, the case for and against, technicals, business numbers, and how the rules did on it |
| Ideas | A split for new money, possible swaps, and a scan of the S&P 500 for stocks you do not own |
| Trade | A ticket with exposure before and after. Sending it asks for approval in the Questrade app |
| Rule check | Replays the rules on about three years of weekly prices |
| Setup | Your limits and holdings kept elsewhere |

## Use it with your own accounts

The page is an artifact on claude.ai and holds nobody's data. It reads Questrade through the viewer's own connector and saves settings privately for each person.

1. Connect Questrade to Claude at [claude.ai/directory/questrade](https://claude.ai/directory/questrade).
2. Ask Claude: "Publish the `app` folder of krishchopra/green as a private artifact, with the capabilities in `app.capabilities.json`."
3. Open it, allow Questrade, and add your limits and outside holdings under Setup.

Someone outside your Claude organization can't use your copy, because Claude doesn't offer connectors to outside viewers. They need their own, using the same steps.

## Text it instead

[`agent/`](agent/README.md) is a texting agent that reads your Questrade account and answers from the same rules. Setup takes a browser, an AWS account and a texting service of your own.

## Code

- `app/core.js`: every rule, as pure functions. The texting agent imports this file too.
- `app/data.js`: Questrade calls, paced under its limit of 50 reads a minute.
- `app/sp500.json`: the companies the opportunity scan checks. `tools/update-sp500.mjs` rebuilds it.
- `app/app.js`, `index.html`, `style.css`: the page. There is no build step.

```
npm test                     # the rules
npm run test:page            # the page, in a browser with made-up accounts (needs Playwright)
```

This repository is public. Never commit account numbers, balances or holdings, including in tests and screenshots.
