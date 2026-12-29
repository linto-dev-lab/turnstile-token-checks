export const page = (sitekey) => `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex">
<title>Turnstile の試験</title>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"></script>
<style>
body { font: 16px/1.7 system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem }
button { font: inherit; padding: .6rem 1.4rem }
#log { white-space: pre-wrap; color: #555 }
</style>
<h1>Turnstile の試験</h1>
<p>「開始」を押し、「終わりました」と出るまでこのタブを開いたままにしてください。チェック欄が出たら押してください。</p>
<button id="start">開始</button>
<p id="now"></p>
<div id="widget"></div>
<div id="log"></div>
<script>
const base = location.pathname.replace(/\\/$/, "");
const run = new Date().toISOString();
const now = document.getElementById("now");
const log = (text) => { document.getElementById("log").textContent += text + "\\n"; };
const post = (path, body) => fetch(base + "/" + path, {
	method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const token = (action) => new Promise((resolve, reject) => {
	const id = turnstile.render("#widget", {
		sitekey: "${sitekey}", action, retry: "never", "refresh-expired": "never",
		callback: (value) => { turnstile.remove(id); resolve(value); },
		"error-callback": (code) => { turnstile.remove(id); reject(new Error("widget " + code)); return true; },
	});
});
const plan = [
	...Array.from({ length: 10 }, (_, trial) => ({ part: "burst", trial })),
	...Array.from({ length: 10 }, (_, trial) => ({ part: "later", trial })),
	...Array.from({ length: 5 }, (_, trial) => ({ part: "retry", trial })),
	{ part: "wrong", trial: 0, action: "contact" },
	...Array.from({ length: 10 }, (_, i) => ({ part: "form", trial: i >> 1, guarded: i % 2 === 1 })),
];
async function one(step, value) {
	if (step.part !== "form") {
		const response = await post(step.part, { run, trial: step.trial, token: value });
		if (!response.ok) throw new Error(step.part + " " + response.status);
		return;
	}
	const group = run + "/" + step.trial + "/" + (step.guarded ? "guarded" : "plain");
	const responses = await Promise.all(Array.from({ length: 20 }, () => post("apply", { token: value, group, guarded: step.guarded })));
	const statuses = responses.map((response) => response.status);
	const counted = await post("count", { run, trial: step.trial, group, guarded: step.guarded, statuses });
	if (!counted.ok) throw new Error("count " + counted.status);
}
document.getElementById("start").onclick = async (event) => {
	event.target.disabled = true;
	const pending = [];
	try {
		for (const [index, step] of plan.entries()) {
			now.textContent = (index + 1) + " / " + plan.length;
			const work = one(step, await token(step.action ?? "apply"));
			pending.push(work);
			// Only the parts that mostly wait may overlap.
			if (step.part !== "later" && step.part !== "retry") await work;
		}
		now.textContent = "記録を待っています（最長 20 秒）";
		await Promise.all(pending);
		now.textContent = "終わりました。タブを閉じてよいです。";
	} catch (error) {
		now.textContent = "途中で止まりました。この文をそのまま伝えてください: " + error.message;
		log(String(error.stack));
	}
};
</script>
</html>`;
