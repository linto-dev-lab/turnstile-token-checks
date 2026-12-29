# Turnstile token checks

What does a server learn from [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/)'s Siteverify API, and how many times does one real token pass when it is sent again?

The documentation says that reuse detection is [eventually consistent](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/#token-reuse-and-network-convergence): the objective is to reject at least 99% of repeats received five seconds or more after the first success, and repeats sent close together may pass.

## Setup

One Worker serves a page with a real Turnstile widget (managed mode) and one form backend. A person opens the page in an everyday browser and presses Start. Every token comes from a widget that the person's own browser passed. No automated browser is used, and no challenge is solved by a program.

The Worker calls Siteverify. Tokens are not stored or published.

## Questions and criteria (written before the run)

| Part | What is sent | Tokens | What is counted |
| --- | --- | --- | --- |
| A. Same moment | 20 Siteverify calls with one token, started together | 10 | Calls that return `success: true` |
| B. Later | One token, first call, then repeats 0.5, 1, 2, 5, 10 and 20 seconds after the first success | 10 | Repeats that pass, per delay |
| C. Retry | First call with an `idempotency_key`, then the same key, then a new key, each 6 seconds apart | 5 | Which of the three pass |
| D. Form | 20 identical form posts with one token, started together: once against a backend that trusts Siteverify only, once against a backend that also stores a hash of the token under a primary key in the same D1 batch as the application | 5 each | Rows in the applications table |
| E. Wrong token | No token, a made-up token, and a real token from a widget with a different `action` | 1 each | Response of Siteverify |

1. A number is used only with its range over all tokens. No average is quoted alone.
2. "Can pass more than once" is claimed only if it happens for at least two tokens. If it never happens, that is reported, together with the documented behavior.
3. The guarded backend in D is called correct only if every token leaves exactly one row.
4. No speed is measured or claimed.
5. If the run stops partway, it is discarded and repeated from an empty database.

## Limits

- One browser, one location, one day, one account. The Worker makes the calls from one Cloudflare location. Calls spread over several locations may differ.
- This is not a measurement of how well Turnstile tells people from bots.

## Run

```bash
npx wrangler d1 create turnstile-token-checks-lab          # put the id in wrangler.jsonc
npx wrangler d1 execute turnstile-token-checks-lab --remote --file schema.sql
npx wrangler deploy --var SITEKEY:<sitekey> --var LAB_KEY:<random>
npx wrangler secret put TURNSTILE_SECRET
```

Create the widget in managed mode for the Worker's hostname only. Open `https://<worker>/<LAB_KEY>/` in your own browser and press Start. Delete the widget, the Worker and the database afterwards.

For a dry run without real tokens, use the [public testing keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) with `npx wrangler dev`. They always pass, so they say nothing about reuse.
