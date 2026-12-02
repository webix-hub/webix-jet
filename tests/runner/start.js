const path = require("path");
const { pathToFileURL } = require("url");
const { styleText } = require("util");
const { chromium } = require("playwright");

const visible = process.argv.includes("--visible");

async function runner() {
	const browser = await chromium.launch(
		visible ? { headless: false, devtools: true, slowMo: 250 } : {}
	);

	let failures = 1;
	try {
		const page = await browser.newPage();
		page.on("pageerror", error);
		page.on("console", async msg => {
			const data = await Promise.all(msg.args().map(a => a.jsonValue().catch(() => a.toString())));
			if (!data.length) data.push(msg.text());

			const first = String(data[0]);
			if (msg.type() === "error") data[0] = styleText("red", first);
			else if (msg.type() === "warning") data[0] = styleText("yellow", first);
			else if (first.includes("✓")) data[0] = styleText("green", first);

			console.log(...data);
		});

		const url = pathToFileURL(path.resolve(__dirname, "../index.html")).href;
		await page.goto(url);
		// index.html sets window.__mochaDone to the failure count when mocha finishes
		await page.waitForFunction(() => window.__mochaDone !== undefined, null, { timeout: 120000 });
		failures = await page.evaluate(() => window.__mochaDone);
	} catch (e) {
		error(e);
	} finally {
		await browser.close();
	}

	process.exitCode = failures ? 1 : 0;
}

function error(err) {
	console.log(styleText("red", "Page error: " + err.toString()));
}

runner();
