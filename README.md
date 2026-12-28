# green

let's make some bread.

A stock dashboard that reads your own Questrade account. It shows your exposure with leverage counted, suggests what to do now, and gives each stock a buy zone with the reasons for and against it. You can plan a trade in it, and you approve every order in the Questrade app.

The suggestions come from rules applied to prices. They are not financial advice, and they can be wrong.

## What's in it

| Page | What it does |
|---|---|
| Today | Up to three suggested moves, or "Do nothing today". Below that are your accounts and outside holdings, exposure, stocks in a buy zone, and the day's movers |
| Stocks | A card for each stock: trend, buy zone, the case for and against, technicals, fundamentals, and how the rules did on it in the past |
| Ideas | A split for new money, possible swaps, and a scan of the S&P 500 for stocks you don't own |
| Trade | A ticket with exposure before and after. Sending it asks for approval in the Questrade app |
| Rule check | Replays the rules on about three years of weekly prices |
| Setup | Your limits and holdings kept elsewhere |

## Use it with your own accounts

The page is an artifact on claude.ai. It reads Questrade through the connector of whoever opens it, and it saves each person's settings privately. The code has no account data in it.

1. Connect Questrade to Claude at [claude.ai/directory/questrade](https://claude.ai/directory/questrade).
2. Ask Claude: "Publish the `app` folder of krishchopra/green as a private artifact, with the capabilities in `app.capabilities.json`."
3. Open it, allow Questrade, and add your limits and outside holdings under Setup.

Someone outside your Claude organization can't use your copy, because Claude doesn't offer connectors to outside viewers. They need their own, using the same steps.

## Code

- `app/core.js`: every rule, as pure functions. Import it instead of copying it, so that everything built on it gives the same answers.
- `app/data.js`: Questrade calls, paced under its limit of 50 reads a minute.
- `app/sp500.json`: the companies the opportunity scan checks. `tools/update-sp500.mjs` rebuilds it.
- `app/app.js`, `index.html`, `style.css`: the page. There is no build step.

```
npm test                     # the rules
npm run test:page            # the page, in a browser with made-up accounts (needs Playwright)
```

This repository is public. Never commit account numbers, balances or holdings, including in tests and screenshots.
