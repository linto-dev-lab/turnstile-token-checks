import { DurableObject } from "cloudflare:workers";
import { page } from "./page.js";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function siteverify(env, token, extra = {}) {
	const response = await fetch(SITEVERIFY, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, ...extra }),
	});
	const result = await response.json();
	// Tokens are never returned or stored. The hostname would show the account's subdomain.
	return {
		at: Date.now(),
		status: response.status,
		success: result.success,
		errors: result["error-codes"] ?? [],
		action: result.action,
		hostnameMatches: result.hostname === env.HOSTNAME,
		testingKey: result.metadata?.result_with_testing_key === true,
	};
}

async function sha256(text) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const REGIONS = ["wnam", "enam", "weur", "oc"];
const inRegion = (env, region) => env.CALLER.get(env.CALLER.idFromName(region), { locationHint: region });

// Calls Siteverify from the region the object was created in.
export class Caller extends DurableObject {
	async colo() {
		const trace = await (await fetch("https://www.cloudflare.com/cdn-cgi/trace")).text();
		return trace.match(/colo=(\w+)/)?.[1];
	}
	// One call per entry in `times`, each at that clock time.
	async verifyAt(token, times) {
		return Promise.all(
			times.map(async (time) => {
				await sleep(Math.max(0, time - Date.now()));
				const sentAt = Date.now();
				const { at, success, errors } = await siteverify(this.env, token);
				return { sentAt, at, success, errors };
			}),
		);
	}
}

const PARTS = {
	// Creates the four objects and records where they run.
	async regions(env) {
		return Promise.all(REGIONS.map(async (region) => ({ region, colo: await inRegion(env, region).colo() })));
	},
	// G. Three calls from each region at the same clock time.
	async everywhere(env, token) {
		const time = Date.now() + 1000;
		return Promise.all(
			REGIONS.map(async (region) => ({
				region,
				calls: await inRegion(env, region).verifyAt(token, [time, time, time]),
			})),
		);
	},
	// H. First success here, then repeats from each region.
	async laterElsewhere(env, token) {
		// The token is sent ahead, so the zero-second repeat really leaves at that time.
		const base = Date.now() + 1000;
		const delays = [0, 500, 1000, 2000, 5000, 10000];
		const waiting = REGIONS.map((region) =>
			inRegion(env, region).verifyAt(token, delays.map((delay) => base + 300 + delay)),
		);
		await sleep(Math.max(0, base - Date.now()));
		const first = await siteverify(env, token);
		return {
			base,
			first,
			repeats: (await Promise.all(waiting)).map((calls, i) => ({
				region: REGIONS[i],
				calls: calls.map((call, j) => ({ ...call, planned: delays[j], afterFirst: call.sentAt - first.at })),
			})),
		};
	},
	// A. Twenty calls with one token, started together.
	async burst(env, token) {
		return Promise.all(Array.from({ length: 20 }, () => siteverify(env, token)));
	},
	// B. Repeats at fixed delays after the first success.
	async later(env, token) {
		const first = await siteverify(env, token);
		const repeats = [];
		for (const delay of [500, 1000, 2000, 5000, 10000, 20000]) {
			await sleep(Math.max(0, first.at + delay - Date.now()));
			repeats.push({ delay, ...(await siteverify(env, token)) });
		}
		return { first, repeats };
	},
	// C. A retry with the same idempotency key, then a new key.
	async retry(env, token) {
		const key = crypto.randomUUID();
		const first = await siteverify(env, token, { idempotency_key: key });
		await sleep(6000);
		const sameKey = await siteverify(env, token, { idempotency_key: key });
		await sleep(6000);
		const newKey = await siteverify(env, token, { idempotency_key: crypto.randomUUID() });
		return { first, sameKey, newKey };
	},
	// E. What Siteverify says about a missing, a made-up and another form's token.
	async wrong(env, token) {
		return {
			missing: await siteverify(env, ""),
			madeUp: await siteverify(env, "this-token-was-never-issued"),
			otherForm: await siteverify(env, token),
		};
	},
};

// D. The form backend. `guarded` also records the token hash with the application.
async function apply(env, { token, group, guarded }, colo) {
	const result = await siteverify(env, token);
	// Cloudflare's public testing keys return no action and a fixed hostname. A real secret never sets testingKey.
	const fromThisForm = result.testingKey || (result.action === "apply" && result.hostnameMatches);
	if (!result.success || !fromThisForm) {
		const { at, status, success, errors, action, hostnameMatches } = result;
		const reason = success ? "wrong form" : "siteverify";
		return Response.json({ accepted: false, reason, at, status, success, errors, action, hostnameMatches, colo }, { status: 403 });
	}
	const insert = env.DB.prepare("INSERT INTO applications (grp, email) VALUES (?, ?)").bind(group, "a@example.com");
	if (!guarded) {
		await insert.run();
		return Response.json({ accepted: true, at: result.at, colo });
	}
	try {
		// A D1 batch is one transaction. If the hash is already there, neither row is written.
		await env.DB.batch([
			env.DB.prepare("INSERT INTO used_tokens (token_hash, used_at) VALUES (?, ?)").bind(
				await sha256(token),
				new Date().toISOString(),
			),
			insert,
		]);
		return Response.json({ accepted: true, at: result.at, colo });
	} catch (error) {
		if (!String(error).includes("UNIQUE")) throw error;
		return Response.json({ accepted: false, reason: "used" }, { status: 409 });
	}
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const [, key, path] = url.pathname.split("/");
		if (key !== env.LAB_KEY) return new Response("Not found", { status: 404 });
		env = { ...env, HOSTNAME: url.hostname };

		if (request.method === "GET" && !path) {
			return new Response(page(env.SITEKEY), { headers: { "Content-Type": "text/html; charset=utf-8" } });
		}
		if (request.method !== "POST") return new Response("Not found", { status: 404 });
		const body = await request.json();

		if (path === "apply") return apply(env, body, request.cf?.colo);

		const save = (part, value) =>
			env.DB.prepare("INSERT INTO results (run, part, trial, body) VALUES (?, ?, ?, ?)")
				.bind(body.run, part, body.trial, JSON.stringify(value))
				.run();
		if (path === "count") {
			const row = await env.DB.prepare("SELECT count(*) AS n FROM applications WHERE grp = ?").bind(body.group).first();
			await save(body.guarded ? "form-guarded" : "form-siteverify-only", { rows: row.n, responses: body.responses });
			return Response.json(row);
		}
		if (Object.hasOwn(PARTS, path)) {
			const value = await PARTS[path](env, body.token);
			await save(path, { colo: request.cf?.colo, value });
			return Response.json({ ok: true });
		}
		return new Response("Not found", { status: 404 });
	},
};
