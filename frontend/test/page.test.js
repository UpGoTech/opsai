import assert from "node:assert/strict";
import test from "node:test";

import { JSDOM } from "jsdom";

// Vue's DOM runtime captures document at import time.
const dom = new JSDOM("<body></body>", { url: "http://localhost/flow", pretendToBeVisual: true });
const globals = [
	"window",
	"document",
	"location",
	"history",
	"localStorage",
	"requestAnimationFrame",
	"cancelAnimationFrame",
];
const types = ["Document", "Element", "SVGElement", "HTMLElement", "Node", "Event"];
for (const name of [...globals, ...types]) {
	globalThis[name] = dom.window[name];
}
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
// jsdom lays nothing out: the page keeps the window's width
globalThis.ResizeObserver = class {
	observe() {}
	disconnect() {}
};
// jsdom has no matchMedia: the page mounts at desktop width
dom.window.matchMedia = (query) => ({
	matches: query === "(min-width: 768px)",
	addEventListener() {},
});
const { createApp, nextTick, reactive } = await import("vue");
const { createRouter, createWebHistory } = await import("vue-router");
const { routes } = await import("../src/router.js");
// as the island on /flow runs them
const router = createRouter({ history: createWebHistory("/opsai"), routes });
const { loadComponent, loadModule, transport } = await import("./helpers/components.js");
// the copy the compiled components import
const { setPanel } = await loadModule("panel.js");
const OpsAiPage = await loadComponent("chat/OpsAiPage.vue");
const ShareChat = await loadComponent("chat/ShareChat.vue");
const SetupState = await loadComponent("chat/SetupState.vue");

const boot = {
	csrf_token: "token",
	site_name: "flowtest",
	socketio_port: 9000,
	user: { name: "tester@example.com", full_name: "Tester" },
	hermes_configured: true,
	hermes_connected: true,
	permissions: {},
	models: [
		{
			name: "Sonnet",
			model_id: "anthropic/claude-sonnet-4-6",
			provider: "anthropic",
			context_window: 200000,
		},
	],
	agents: [
		{ name: "flow", title: "Flow", model: "Sonnet" },
		{ name: "reviewer", title: "Reviewer", model: "Opus" },
	],
	default_agent: "flow",
};
const session = {
	name: "S1",
	title: null,
	owner: "tester@example.com",
	owner_name: "Tester",
	agent: "reviewer",
	model: "Sonnet",
	approval_mode: "Ask",
	runs: [],
};
Object.assign(transport.answers, {
	"opsai.api.boot": boot,
	"opsai.api.list_sessions": [],
	"opsai.api.create_session": session,
	"opsai.api.session": session,
	"opsai.api.entries": { entries: [], latest_seq: 0, preview: [] },
	"opsai.api.run": { status: "running" },
	"opsai.api.skills": { skills: [] },
	"opsai.api.test_connection": { ok: true, connected: true, message: "Connected" },
	"frappe.client.get_list": [],
});

const called = (method) => transport.calls.some(([name]) => name === method);
const args = (method) => transport.calls.find(([name]) => name === method)[1];
const chatMenu = (el) => el.querySelector("header button[title='Chat options']");
const menuItems = (el) =>
	[...el.querySelectorAll("header [role=menuitem]")].map((item) => item.textContent);
async function until(check) {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error("timed out");
}

const ann = { name: "ann@example.com", full_name: "Ann", user_image: null };
const bob = { name: "bob@example.com", full_name: "Bob", user_image: null };
function mountPage(t, props = { boot }) {
	const el = document.createElement("div");
	document.body.append(el);
	const app = createApp(OpsAiPage, props).use(router);
	app.mount(el);
	t.after(() => {
		app.unmount();
		el.remove();
	});
	return el;
}

// the share dialog on its own, for chat S1 unless the test passes the chat's state
function shareDialog(t, client, { state, page = { boot } } = {}) {
	const el = document.createElement("div");
	document.body.append(el);
	const app = createApp(ShareChat).use(router);
	app.provide("opsai", {
		state: state ?? reactive({ sessionId: "S1", session: { title: "Q3 plan" } }),
		client,
	});
	app.provide("opsaiPage", { state: page });
	const vm = app.mount(el);
	t.after(() => {
		app.unmount();
		el.remove();
	});
	return { el, vm };
}

test("a new chat's agent and its skills are picked from their own buttons beside the composer's +, the box naming the agent; the chat starts with it, its header names it, and the + then holds skills", async (t) => {
	const skillsAnswer = transport.answers["opsai.api.skills"];
	transport.answers["opsai.api.skills"] = ({ agent }) => ({
		skills: agent === "reviewer" ? [{ name: "review", description: "Reviews a change" }] : [],
	});
	t.after(() => (transport.answers["opsai.api.skills"] = skillsAnswer));
	t.after(() => localStorage.removeItem("opsai.page.tester@example.com.agent"));
	await router.replace("/");
	const el = mountPage(t, {
		boot: { ...boot, permissions: { "Flow Skill": ["read", "create"] } },
	});
	await until(() => called("opsai.api.list_sessions"));
	await nextTick();
	assert.ok(!called("opsai.api.boot"), "the page's own boot serves the first load");

	assert.ok(el.querySelector("main [data-stub=BrandMark]"));
	assert.ok(!el.textContent.includes("What can I help you with?"));
	assert.equal(el.querySelector("textarea").placeholder, "Ask Flow…");
	const box = el.querySelector("fieldset");
	// a started chat's + menu: attach, then skills
	const plus = (root = el) => root.querySelector("fieldset button[aria-label='Add']");
	// a new chat's own buttons beside the +: its agent and its skills, each opening its list
	const picker = (label, root = el) => root.querySelector(`fieldset button[aria-label^='${label}']`);
	// a list's panel, drawn or stubbed
	const list = (title, root = el) =>
		root.querySelector(
			`section[aria-label='${title}'], [data-stub=PalettePanel][title='${title}']`
		);
	const menuRows = (root = el) => [
		...(list("Add", root)?.querySelectorAll("[data-palette-item]") ?? []),
	];
	const listRows = (title, root = el) => [
		...(list(title, root)?.querySelectorAll("[data-palette-item]") ?? []),
	];
	async function open(label, root = el) {
		picker(label, root).click();
		await nextTick();
		await nextTick();
	}
	// a new chat's + attaches straight away: its agent and skills have their own buttons
	assert.equal(plus(), null);
	assert.ok(box.querySelector("button[aria-label='Attach files']"));
	assert.ok(picker("Agent: Flow"));
	assert.ok(picker("Skills"));
	assert.ok(box.textContent.includes("Connected"), "Hermes connection status sits by the agent");
	assert.equal(box.querySelector("button[title^='Sonnet']"), null, "no model picker with Hermes");
	// for an agent without skills, their list says so and offers to add one, with nothing to
	// search yet
	const skillNames = () =>
		listRows("Skills").map((row) =>
			(row.querySelector("span:not([aria-hidden])") ?? row).textContent.trim()
		);
	await open("Skills");
	assert.match(list("Skills").textContent, /No skills/);
	assert.deepEqual(skillNames(), ["Add a skill"]);
	assert.equal(list("Skills").querySelector("input"), null);
	// adding one opens settings on a blank skill: the menu closes, the chat stays where it is
	listRows("Skills")[0].click();
	await nextTick();
	assert.equal(list("Skills"), null);
	assert.equal(list("Add"), null);
	assert.equal(router.currentRoute.value.fullPath, "/");

	// found by its search; the box then names the agent picked
	const rows = () =>
		listRows("Agent").map((row) => [row.textContent.trim(), row.getAttribute("aria-current")]);
	await open("Agent");
	assert.equal(document.activeElement.placeholder, "Search agents…");
	assert.deepEqual(rows(), [
		["Flow", "true"],
		["Reviewer", null],
	]);
	const field = list("Agent").querySelector("input");
	field.value = "rev";
	field.dispatchEvent(new Event("input"));
	await nextTick();
	assert.deepEqual(rows(), [["Reviewer", null]]);
	listRows("Agent")[0].click();
	await nextTick();
	assert.equal(list("Agent"), null);
	assert.equal(el.querySelector("textarea").placeholder, "Ask Reviewer…");
	// the skills a new chat may start follow the agent; one picked from their list starts the draft
	await until(() =>
		transport.calls.some(([name, a]) => name === "opsai.api.skills" && a.agent === "reviewer")
	);
	await new Promise((resolve) => setTimeout(resolve));
	await open("Skills");
	assert.equal(document.activeElement.placeholder, "Search skills…");
	assert.deepEqual(
		[...listRows("Skills")[0].querySelectorAll("span")].map((span) => span.textContent.trim()),
		["review", "Reviews a change"]
	);
	const skillField = list("Skills").querySelector("input");
	skillField.value = "nothing like it";
	skillField.dispatchEvent(new Event("input"));
	await nextTick();
	assert.deepEqual(skillNames(), ["Add a skill"], "a search that finds none offers to add one");
	skillField.value = "change";
	skillField.dispatchEvent(new Event("input"));
	await nextTick();
	assert.deepEqual(skillNames(), ["review"], "found by its description too, and no row to add");
	listRows("Skills")[0].click();
	await nextTick();
	assert.equal(list("Skills"), null);
	assert.equal(el.querySelector("textarea").value, "/skill:review ");

	// a reload keeps the agent, and a model picked for it that the user may still use; another
	// agent then starts on its own model, even one that shares the first's
	const prefs = "opsai.page.tester@example.com.prefs";
	const saved = localStorage.getItem(prefs);
	localStorage.setItem(prefs, JSON.stringify({ ...JSON.parse(saved), lastModel: "Sonnet" }));
	const writer = { name: "writer", title: "Writer", model: "Opus" };
	const reloaded = document.createElement("div");
	const again = createApp(OpsAiPage, { boot: { ...boot, agents: [...boot.agents, writer] } });
	again.use(router).mount(reloaded);
	await until(() => picker("Agent", reloaded));
	assert.equal(reloaded.querySelector("textarea").placeholder, "Ask Reviewer…");
	await open("Agent", reloaded);
	listRows("Agent", reloaded)
		.find((row) => row.textContent.includes("Writer"))
		.click();
	await nextTick();
	assert.equal(reloaded.querySelector("textarea").placeholder, "Ask Writer…");
	again.unmount();
	localStorage.setItem(prefs, saved);

	// the /agents command opens the composer's own list of them
	const textarea = el.querySelector("textarea");
	textarea.value = "/agents";
	textarea.dispatchEvent(new Event("input"));
	await nextTick();
	const items = () => [...el.querySelectorAll("[data-palette-item]")];
	assert.ok(items()[0].textContent.includes("Agent"));
	items()[0].click();
	await nextTick();
	assert.deepEqual(
		items().map((row) => row.textContent.trim()),
		["Flow", "Reviewer"]
	);
	assert.equal(items()[1].getAttribute("aria-current"), "true");
	items()[1].click();
	await nextTick();

	textarea.value = "hi";
	textarea.dispatchEvent(new Event("input"));
	await nextTick();
	el.querySelector("button[aria-label='Send']").click();
	await until(() => called("opsai.api.run"));
	// a model outside the user's list is left to the server
	const created = args("opsai.api.create_session");
	assert.deepEqual([created.agent, created.model], ["reviewer", null]);
	assert.deepEqual(args("opsai.api.run"), { session: "S1", message: "hi", attachments: [] });
	await nextTick();
	plus().click();
	await nextTick();
	assert.deepEqual(
		menuRows().map((row) => row.textContent.trim()),
		["Attach files", "Skills"],
		"the agent is fixed once the conversation starts"
	);
	plus().click();
	await nextTick();
	assert.match(el.querySelector("header div[title]").title, /^Reviewer \/ /);
});

test("a setup form's record page creates a record at its new address, Cmd+S saving the form it is pressed over (in a frame, left to the page around it), asks before leaving unsaved edits, kept, the chat behind it as it was, and a deleted record leaves for the chat; one that never loads has nothing to lose", async (t) => {
	const { dialog } = await import("./helpers/components.js");
	await router.replace("/s/S1");
	const saved = { ...transport.answers };
	t.after(() => Object.assign(transport.answers, saved));
	const record = (name) => ({ doctype: "Flow Model", name, title: name, model_id: "m", enabled: 1 });
	const admin = { ...boot, permissions: { "Flow Model": ["read", "write", "create", "delete"] } };
	Object.assign(transport.answers, {
		"opsai.api.boot": admin, // refetched once a model is saved
		"opsai.api.list_sessions": [
			{ name: "S1", title: "Q3 plan" },
			{ name: "S2", title: "Hiring" },
		],
		"frappe.client.get": ({ name }) => {
			if (name === "Gone") throw new Error("Flow Model Gone not found");
			return record(name);
		},
		"frappe.client.insert": ({ doc }) => record(doc.title),
		"frappe.client.delete": {},
		"frappe.desk.search.search_link": [],
	});
	transport.calls.length = 0;
	const el = mountPage(t, { boot: admin });
	// a file waits in the open chat's box, under the page that follows
	await until(() => called("opsai.api.entries"));
	const chat = el.querySelector("textarea").closest("main");
	const filed = () => chat.querySelector("[title='notes.pdf']");
	const input = chat.querySelector("input[type=file]");
	Object.defineProperty(input, "files", {
		value: [new dom.window.File(["notes"], "notes.pdf", { type: "application/pdf" })],
	});
	input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	await until(filed);
	const button = (label) =>
		[...el.querySelectorAll("main header button")].find((b) => b.textContent === label);
	const title = () => el.querySelector("main [data-control=Title] input");
	const type = (value) => {
		title().value = value;
		title().dispatchEvent(new Event("input"));
	};

	// a new record, then its own address in the new one's place
	await router.push("/models/new");
	await until(() => title());
	assert.equal(chat.style.display, "none");
	assert.ok(chat.hasAttribute("inert"));
	assert.equal(el.querySelector("main h1").textContent, "New model");
	type("Helper");
	await nextTick();
	assert.ok(button("Create"));
	// Cmd+S saves the form it is pressed over, not one under a dialog
	const pressSave = (target) =>
		target.dispatchEvent(
			new dom.window.KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true })
		);
	// in the launcher's panel it is left to the page around it
	setPanel("desk");
	pressSave(title());
	setPanel(null);
	await nextTick();
	assert.ok(!called("frappe.client.insert"));
	const over = document.body.appendChild(document.createElement("div"));
	over.setAttribute("role", "dialog");
	pressSave(over);
	over.remove();
	await nextTick();
	assert.ok(!called("frappe.client.insert"));
	pressSave(title());
	await until(() => router.currentRoute.value.path === "/models/Helper");
	assert.equal(args("frappe.client.insert").doc.title, "Helper");
	assert.equal(el.querySelector("main h1").textContent, "Helper");

	// an unsaved edit: leaving asks, Keep editing stays, Discard goes. Kept, the chat behind the
	// page is as it was, its file and all: a chat picked in the sidebar and the bar's New chat
	// each wait for the page to let go
	type("Helper 2");
	await nextTick();
	dialog.asked.length = 0;
	const keep = async (asked) => {
		await until(() => dialog.asked.length === asked);
		dialog.asked.at(-1).actions[0].onClick();
		await new Promise((resolve) => setTimeout(resolve));
		assert.equal(router.currentRoute.value.path, "/models/Helper");
		assert.ok(filed());
	};
	[...el.querySelectorAll("aside [data-stub=SidebarItem]")]
		.find((row) => row.textContent.includes("Hiring"))
		.click();
	await keep(1);
	el.querySelector("aside button[title='Hide sidebar']").click();
	await nextTick();
	el.querySelector("main header button[title='New chat']").click();
	await keep(2);
	el.querySelector("main header button[title='Show sidebar']").click();
	const go = router.push("/s/S1");
	await until(() => dialog.asked.length === 3);
	dialog.asked[2].actions[1].onClick();
	await go;
	assert.equal(router.currentRoute.value.path, "/s/S1");
	assert.ok(filed());

	// deleting from the bar's menu leaves for the chat, without asking about the edits
	await router.push("/models/Helper");
	await until(() => title());
	type("Helper 3");
	await nextTick();
	el.querySelector("main header button[title=More]").click();
	await nextTick();
	el.querySelector("main header [role=menuitem]").click();
	dialog.asked.at(-1).onConfirm({ close() {} });
	await until(() => router.currentRoute.value.path === "/s/S1");
	assert.deepEqual(args("frappe.client.delete"), { doctype: "Flow Model", name: "Helper" });
	assert.equal(dialog.asked.length, 4, "no discard question for a deleted record");

	// a record that never loads has no edits to lose: leaving it asks nothing
	await router.push("/models/Gone");
	await until(() => el.textContent.includes("Gone not found"));
	assert.doesNotMatch(el.querySelector("main header").textContent, /Unsaved changes/);
	router.push("/s/S1");
	await until(() => router.currentRoute.value.path === "/s/S1");
	assert.equal(dialog.asked.length, 4);
});

test("boot is refetched only for the records it lists, skills when a skill or an agent changes, a renamed agent or model stays the one a new chat starts with, and settings open once on a blank record asked for", async (t) => {
	const { createPage } = await import("../src/page.js");
	let refreshes = 0;
	let skillReloads = 0;
	const models = [];
	const page = createPage(boot, {
		refresh: () => refreshes++,
		renamedModel: (...args) => models.push(args),
		reloadSkills: () => skillReloads++,
	});
	page.changed("Flow Skill");
	assert.equal(refreshes, 0);
	page.changed("Flow Model");
	page.changed("Flow Agent");
	page.changed("Flow Provider");
	assert.equal(refreshes, 3);
	assert.equal(skillReloads, 2);

	page.createRecord("models");
	assert.equal(page.state.settingsTab, "models");
	assert.equal(page.takeNewRecord("providers"), false);
	assert.equal(page.takeNewRecord("models"), true);
	assert.equal(page.takeNewRecord("models"), false);

	page.renamed("Flow Agent", "someone-else", "Other");
	page.renamed("Flow Skill", "flow", "Other");
	assert.equal(page.state.agent, "flow");
	page.renamed("Flow Agent", "flow", "Support");
	assert.equal(page.state.agent, "Support");
	assert.deepEqual(models, []);
	page.renamed("Flow Model", "GPT", "GPT Fast");
	assert.deepEqual(models, [["GPT", "GPT Fast"]]);

	// with a storage key, the agent outlasts a reload while boot still lists it
	const storageKey = "opsai.page.saved";
	t.after(() => localStorage.removeItem(`${storageKey}.agent`));
	createPage(boot, { storageKey }).state.agent = "reviewer";
	await nextTick();
	assert.equal(createPage(boot, { storageKey }).state.agent, "reviewer");
	const onlyFlow = { ...boot, agents: boot.agents.slice(0, 1) };
	assert.equal(createPage(onlyFlow, { storageKey }).state.agent, "flow");
	// storage that refuses the write leaves the pick in place, unsaved
	const { setItem } = dom.window.Storage.prototype;
	dom.window.Storage.prototype.setItem = () => {
		throw new Error("QuotaExceededError");
	};
	t.after(() => (dom.window.Storage.prototype.setItem = setItem));
	const full = createPage(boot, { storageKey: "opsai.page.full" });
	full.state.agent = "reviewer";
	await nextTick();
	assert.equal(full.state.agent, "reviewer");
	dom.window.Storage.prototype.setItem = setItem;
});

test("without a model the normal page shows the setup state and no composer, and keeps to the screen a phone's keyboard leaves; users not on the OpsAI list are told to ask an admin with no Desk button", async (t) => {
	// the keyboard shrinks only the visible part of the page; a pinch zoom does too, by its scale
	const viewport = Object.assign(new dom.window.EventTarget(), { height: 844, scale: 1 });
	const { scrollTo } = dom.window;
	globalThis.visualViewport = viewport;
	dom.window.scrollTo = () => {};
	t.after(() => {
		delete globalThis.visualViewport;
		dom.window.scrollTo = scrollTo;
	});
	const el = mountPage(t, { boot: { ...boot, models: [], hermes_configured: false } });
	await until(() => called("opsai.api.list_sessions"));
	await nextTick();
	assert.ok(el.querySelector("[data-stub=SetupState]"));
	assert.ok(!el.textContent.includes("What can I help you with?"));
	assert.equal(el.querySelector("textarea"), null);
	assert.ok(
		!el.textContent.includes("can send messages"),
		"nor the read-only note in its place"
	);

	const resize = (height, scale = 1) => {
		Object.assign(viewport, { height, scale });
		viewport.dispatchEvent(new dom.window.Event("resize"));
		return document.documentElement.style.height;
	};
	assert.equal(resize(508), "508px");
	assert.equal(resize(422, 2), "844px");

	const { createPage } = await import("../src/page.js");
	const mountSetup = (bootPatch) => {
		const page = createPage({
			...boot,
			models: [],
			agents: [],
			hermes_configured: false,
			hermes_connected: false,
			...bootPatch,
		});
		const setup = document.createElement("div");
		const app = createApp(SetupState).use(router);
		app.provide("opsai", { setSettingsOpen: () => {} });
		app.provide("opsaiPage", page);
		app.mount(setup);
		t.after(() => app.unmount());
		return { page, setup };
	};

	const outsider = mountSetup({ permissions: { "OpsAi Users": ["write", "create"] } });
	assert.equal(outsider.setup.querySelector("button"), null, "no Open OpsAi Users button");
	assert.ok(
		/ask an administrator/i.test(outsider.setup.textContent),
		"ask administrator for OpsAI access"
	);
	assert.ok(!outsider.setup.textContent.includes("Open OpsAi Users"));
	assert.ok(!outsider.setup.textContent.includes("Grant access"));
});

test("when Hermes is disconnected the brain-offline state replaces the thread (including old logs) and hides the composer", async (t) => {
	const previous = transport.answers["opsai.api.test_connection"];
	transport.answers["opsai.api.test_connection"] = {
		ok: false,
		connected: false,
		message: "Hermes is disconnected",
	};
	t.after(() => {
		transport.answers["opsai.api.test_connection"] = previous;
	});
	const el = mountPage(t, {
		boot: { ...boot, hermes_configured: true, hermes_connected: false },
	});
	await until(() => called("opsai.api.list_sessions"));
	await until(() => called("opsai.api.test_connection"));
	await nextTick();
	assert.ok(el.querySelector("[data-stub=SetupState]"), "brain-offline state replaces the thread");
	assert.equal(el.querySelector("textarea"), null, "composer stays hidden while disconnected");
	assert.ok(!el.textContent.includes("What would you like to do?"));

	const { createPage } = await import("../src/page.js");
	const page = createPage({
		...boot,
		hermes_configured: true,
		hermes_connected: false,
		permissions: { "OpsAi Users": ["write"] },
	});
	const setup = document.createElement("div");
	const app = createApp(SetupState).use(router);
	app.provide("opsai", { setSettingsOpen: () => {} });
	app.provide("opsaiPage", page);
	app.mount(setup);
	t.after(() => app.unmount());
	assert.ok(setup.textContent.includes("Brain not connected"));
	assert.ok(setup.textContent.includes("Brain offline"));
	const connect = [...setup.querySelectorAll("button")].find((b) =>
		b.textContent.includes("Connect")
	);
	assert.ok(connect, "OpsAi Users get a Connect button instead of Grant access");
	assert.ok(!setup.textContent.includes("Grant access"));
	assert.ok(!setup.textContent.includes("Open OpsAi Users"));
});

test("Connect on the brain-offline state calls connect_hermes and surfaces the error when it fails", async (t) => {
	transport.answers["opsai.api.connect_hermes"] = {
		ok: false,
		connected: false,
		message: "Hermes rejected the saved password",
	};
	t.after(() => {
		delete transport.answers["opsai.api.connect_hermes"];
	});

	const { createPage } = await import("../src/page.js");
	const page = createPage({
		...boot,
		hermes_configured: true,
		hermes_connected: false,
	});
	const setup = document.createElement("div");
	const app = createApp(SetupState).use(router);
	app.provide("opsai", { setSettingsOpen: () => {} });
	app.provide("opsaiPage", page);
	app.mount(setup);
	t.after(() => app.unmount());

	const connect = [...setup.querySelectorAll("button")].find((b) =>
		b.textContent.includes("Connect")
	);
	assert.ok(connect);
	connect.click();
	await until(() => called("opsai.api.connect_hermes"));
	await nextTick();
	assert.equal(page.state.boot.hermes_connected, false);
	assert.ok(setup.textContent.includes("Hermes rejected the saved password"));
});

test("an explicit conversation URL opens even outside the recent session list, syncing a run that ended as it opened", async (t) => {
	await router.replace("/s/older");
	transport.calls.length = 0;
	const saved = { ...transport.answers };
	t.after(() => Object.assign(transport.answers, saved));
	const runs = (status) => ({ ...session, name: "older", runs: [{ name: "R1", status }] });
	Object.assign(transport.answers, {
		"opsai.api.session": runs("Running"),
		"opsai.api.entries": {
			entries: [
				{ type: "run_started", seq: 1, run_id: "a" },
				{ type: "run_ended", seq: 2, reason: "done" },
			],
			latest_seq: 2,
			preview: [],
		},
		"opsai.api.sync_session": runs("Completed"),
	});
	mountPage(t);
	await until(
		() => called("opsai.api.sync_session") || router.currentRoute.value.path !== "/s/older"
	);
	assert.equal(args("opsai.api.session").session, "older");
	assert.equal(router.currentRoute.value.path, "/s/older");
	assert.deepEqual(args("opsai.api.sync_session"), { session: "older" });
});

test("in the panel a chat that cannot open gives way to a new one without a word, unless an app asked for it", async (t) => {
	const { toast } = await import("./helpers/components.js");
	const { setAskedSession } = await loadModule("panel.js");
	const saved = { ...transport.answers };
	setPanel("desk");
	t.after(() => {
		Object.assign(transport.answers, saved);
		setPanel(null);
		setAskedSession(null);
	});
	transport.answers["opsai.api.session"] = ({ session }) => {
		throw new Error(`Flow Session ${session} not found`);
	};
	toast.errors.length = 0;

	// the chat the panel last showed, since deleted
	await router.replace("/s/gone");
	transport.calls.length = 0;
	mountPage(t);
	await until(() => called("opsai.api.session") && router.currentRoute.value.path === "/");
	assert.deepEqual(toast.errors, []);

	// one an app asked for
	setAskedSession("wrong");
	await router.replace("/s/wrong");
	await until(() => toast.errors.length);
	assert.deepEqual(toast.errors, ["Flow Session wrong not found"]);
	await until(() => router.currentRoute.value.path === "/");
});

test("the chat list offers the next page on demand and asks for it past the last row", async (t) => {
	const page = Array.from({ length: 100 }, (_, i) => ({
		name: `P${i}`,
		title: `Chat ${i}`,
		agent: "reviewer",
		model: "Sonnet",
		modified: `t${100 - i}`,
	}));
	transport.answers["opsai.api.list_sessions"] = (args) =>
		args.before ? [{ ...page[0], name: "OLD", title: "Older chat", modified: "t0" }] : page;
	t.after(() => (transport.answers["opsai.api.list_sessions"] = []));
	const el = mountPage(t);
	const loadMore = () =>
		[...el.querySelectorAll("button")].find((b) => b.textContent.trim() === "Load more");
	await until(() => loadMore());
	loadMore().click();
	await until(() => el.textContent.includes("Older chat"));
	const paged = transport.calls.filter(
		([name, a]) => name === "opsai.api.list_sessions" && a.before
	);
	assert.deepEqual(
		paged.map(([, a]) => a.before),
		["t1"]
	);
	assert.equal(loadMore(), undefined, "a short page is the last");
});

test("a chat the user may only view shows no composer or menu, and only the owner's menu offers Share", async (t) => {
	transport.calls.length = 0;
	const chats = {
		theirs: { owner: "owner@example.com", owner_name: "Olive Owner", read_only: true },
		admins: { title: "Ann's chat", owner: "owner@example.com" },
		S1: { title: "Q3 plan" },
	};
	Object.assign(transport.answers, {
		"opsai.api.session": ({ session: name }) => ({ ...session, name, ...chats[name] }),
		"opsai.api.list_shares": [],
		"opsai.api.find_users": [],
	});
	t.after(() => {
		transport.answers["opsai.api.session"] = session;
		delete transport.answers["opsai.api.list_shares"];
		delete transport.answers["opsai.api.find_users"];
	});
	const header = (el) => el.querySelector("header")?.textContent ?? "";
	await router.replace("/s/theirs");
	const el = mountPage(t);
	// a viewer is told whose chat it is
	await until(() => el.textContent.includes("Only Olive Owner can send messages in this chat."));
	assert.equal(el.querySelector("textarea"), null);
	assert.equal(chatMenu(el), null, "nor a menu to share, rename or delete it");

	// someone else's chat offers no Share, even to a user who may write to it
	await router.replace("/s/admins");
	await until(() => header(el).includes("Ann's chat"));
	assert.ok(el.querySelector("textarea"));
	chatMenu(el).click();
	await nextTick();
	assert.deepEqual(menuItems(el), ["Rename", "Delete"]);
	chatMenu(el).click();

	// the owner's leads with Share, which opens the share dialog
	await router.replace("/s/S1");
	await until(() => header(el).includes("Q3 plan"));
	chatMenu(el).click();
	await nextTick();
	assert.deepEqual(menuItems(el), ["Share", "Rename", "Delete"]);
	[...el.querySelectorAll("header [role=menuitem]")][0].click();
	await until(() => el.querySelector("[role=dialog]"));
	assert.deepEqual(args("opsai.api.list_shares"), { session: "S1" });
});

test("the share dialog opens with its members in, lists the owner and who may view, adds people found and removes them", async (t) => {
	const calls = [];
	let viewers = [ann];
	let listed;
	const { el, vm } = shareDialog(t, {
		shares(sid) {
			calls.push(["shares", sid]);
			return new Promise((resolve) => (listed = () => resolve(viewers)));
		},
		async findUsers(query) {
			calls.push(["find", query]);
			return [{ name: "tester@example.com", full_name: "Tester" }, ann, bob];
		},
		async share(sid, user) {
			calls.push(["share", sid, user]);
			return (viewers = [...viewers, bob]);
		},
		async unshare(sid, user) {
			calls.push(["unshare", sid, user]);
			return (viewers = viewers.filter((viewer) => viewer.name !== user));
		},
	});
	assert.equal(el.querySelector("[role=dialog]"), null);

	// it opens once its members are in, so it keeps its size
	vm.show();
	await nextTick();
	assert.equal(el.querySelector("[role=dialog]"), null, "not before its members are in");
	listed();
	await until(() => el.textContent.includes("ann@example.com"));
	assert.equal(
		el.querySelector("[role=dialog]").getAttribute("aria-label"),
		'Sharing "Q3 plan"'
	);
	// the owner leads the list and stays; each person added has a remove (×) button
	const row = (who) => [...el.querySelectorAll("li")].find((li) => li.textContent.includes(who));
	assert.equal(el.querySelectorAll("li").length, 2, "the owner and Ann, no loading row");
	assert.ok(row("tester@example.com").textContent.includes("Owner (you)"));
	assert.equal(row("tester@example.com").querySelector("button"), null);
	assert.equal(row("ann@example.com").querySelector("button").title, "Remove Ann's access");
	// the link is the chat's own page, which opens only for the people it is shared with
	const copy = el.querySelector("[data-stub=CopyButton]");
	assert.equal(copy.getAttribute("text"), "http://localhost/opsai/s/S1");
	assert.equal(copy.textContent.trim(), "Copy link");
	const input = el.querySelector("[data-control=combobox] input");
	input.value = "o";
	input.dispatchEvent(new Event("input"));
	await until(() => calls.some(([kind, query]) => kind === "find" && query === "o"));
	// the people found leave out the owner and whoever may view already
	const options = () =>
		[...el.querySelectorAll("[data-control=combobox] button")].map((b) => b.textContent);
	await until(() => options().length);
	assert.deepEqual(options(), ["Bob"]);
	el.querySelector("[data-control=combobox] button").click();
	await until(() => el.textContent.includes("bob@example.com"));
	assert.deepEqual(options(), []);

	for (const who of ["ann@example.com", "bob@example.com"]) {
		row(who).querySelector("button").click();
		await until(() => !el.textContent.includes(who));
	}
	assert.equal(el.querySelectorAll("li").length, 1, "the owner stays");
	assert.deepEqual(
		calls.filter(([kind]) => kind !== "find"),
		[
			["shares", "S1"],
			["share", "S1", "bob@example.com"],
			["unshare", "S1", "ann@example.com"],
			["unshare", "S1", "bob@example.com"],
		]
	);

	// a list that doesn't come opens the dialog after a moment, saying it is loading
	const slow = shareDialog(t, {
		shares: () => new Promise(() => {}),
		findUsers: async () => [],
	});
	slow.vm.show();
	await until(() => slow.el.querySelector("[role=dialog]"));
	assert.ok(slow.el.textContent.includes("Loading…"));
});

test("the share dialog acts only on the chat it opened for, and a late list never undoes a newer one", async (t) => {
	const lists = [];
	const shared = [];
	const state = reactive({ sessionId: "S1", session: { title: "Q3 plan" } });
	const { el, vm } = shareDialog(
		t,
		{
			shares: () => new Promise((resolve) => lists.push(resolve)),
			findUsers: async () => [bob],
			share: async (sid, user) => {
				shared.push([sid, user]);
				return [ann, bob];
			},
		},
		{ state }
	);
	const dialog = () => el.querySelector("[role=dialog]");

	// another chat opening closes the dialog
	vm.show();
	await until(dialog);
	state.sessionId = "S2";
	await nextTick();
	assert.equal(dialog(), null, "it closes with its chat");

	// reopened there, the first chat's late list stays out, and adding asks for this chat
	vm.show();
	lists[0]([{ name: "carol@example.com", full_name: "Carol", user_image: null }]);
	await until(() => el.querySelector("[data-control=combobox] button"));
	assert.ok(!el.textContent.includes("carol@example.com"), "not the other chat's list");
	el.querySelector("[data-control=combobox] button").click();
	await until(() => el.textContent.includes("bob@example.com"));
	assert.deepEqual(shared, [["S2", "bob@example.com"]]);

	// this chat's own list, asked for before Bob was added, arrives last: Bob stays
	lists[1]([ann]);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.ok(el.textContent.includes("bob@example.com"), "Bob stays");
});

test("the share dialog shows who else may view, and its owner opens the chat to every Flow user", async (t) => {
	const set = [];
	const state = reactive({ sessionId: "S1", session: { title: "Q3 plan" } });
	const pageState = reactive({ boot, generalAccess: { S1: "Restricted", S2: "Everyone" } });
	const { el, vm } = shareDialog(
		t,
		{
			shares: async () => [],
			findUsers: async () => [],
			// each reply waits for the test to send it
			setGeneralAccess: (sid, access) =>
				new Promise((resolve) => set.push([sid, access, () => resolve(access)])),
		},
		{ state, page: pageState }
	);
	vm.show();
	await until(() => el.querySelector("[role=dialog]"));
	const access = () => el.querySelector("[data-control=select]");
	const choices = () => [...access().querySelectorAll("button")];
	assert.equal(access().dataset.value, "Restricted");
	assert.deepEqual(
		choices().map((button) => button.textContent),
		["Only people you add", "Every Flow user"]
	);
	choices()[1].click();
	set[0][2]();
	await until(() => access().dataset.value === "Everyone");

	// a reply that comes back after another chat's dialog opened changes only its own chat
	choices()[0].click();
	state.sessionId = "S2";
	await nextTick();
	vm.show();
	await until(() => el.querySelector("[role=dialog]"));
	set[1][2]();
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(
		set.map(([sid, value]) => [sid, value]),
		[
			["S1", "Everyone"],
			["S1", "Restricted"],
		]
	);
	assert.deepEqual(pageState.generalAccess, { S1: "Restricted", S2: "Everyone" });
	assert.equal(access().dataset.value, "Everyone");
});

test("the thumbs show under a finished run, but not in a chat the user may only view", async (t) => {
	const FeedbackBar = await loadComponent("chat/FeedbackBar.vue");
	for (const [readOnly, buttons] of [
		[false, 2],
		[true, 0],
	]) {
		const el = document.createElement("div");
		document.body.append(el);
		const app = createApp(FeedbackBar, { turnKey: "turn:1" });
		app.provide("opsai", { state: { sessionId: "S1" } });
		app.provide("opsaiPage", {
			state: { readOnly: { S1: readOnly } },
			runForTurn: () => ({ name: "R1", status: "Completed" }),
		});
		app.mount(el);
		t.after(() => {
			app.unmount();
			el.remove();
		});
		assert.equal(el.querySelectorAll("button").length, buttons);
	}
});

test("a loading chat shows the agent of its sidebar row, and names none opened from a link", async (t) => {
	await router.replace("/");
	const pending = [];
	transport.answers["opsai.api.list_sessions"] = [
		{
			name: "listed",
			title: "Listed chat",
			agent: "reviewer",
			model: "Sonnet",
			modified: "2026-10-09",
		},
	];
	transport.answers["opsai.api.session"] = ({ session: name }) =>
		new Promise((resolve) => pending.push(() => resolve({ ...session, name })));
	t.after(() => {
		transport.answers["opsai.api.list_sessions"] = [];
		transport.answers["opsai.api.session"] = session;
	});
	const el = mountPage(t);
	// the header names the agent before the chat's title
	const agent = () => el.querySelector("header div[title]")?.title.match(/^(.+?) \/ /)?.[1];
	await until(() => el.textContent.includes("Listed chat"));
	[...el.querySelectorAll("[data-stub=SidebarItem]")]
		.find((row) => row.textContent.includes("Listed chat"))
		.click();
	await until(() => pending.length === 1);
	await nextTick();
	assert.equal(agent(), "Reviewer");
	assert.equal(el.querySelector("button[title^='Sonnet']"), null);
	pending[0]();

	// opened from its link, a chat outside the list names neither until it loads
	await router.replace("/s/slow");
	await until(() => pending.length === 2);
	await nextTick();
	assert.equal(agent(), undefined);
	assert.ok(!el.textContent.includes("Choose Model"));
	pending[1]();
	await until(() => agent() === "Reviewer");
});

test("Hermes composer has no model picker or thinking command", async (t) => {
	await router.replace("/");
	const el = mountPage(t);
	await until(() => el.querySelector("fieldset"));
	assert.equal(el.querySelector("fieldset button[title='Sonnet']"), null);
	assert.ok(el.querySelector("fieldset")?.textContent.includes("Connected"));

	const textarea = el.querySelector("textarea");
	textarea.value = "/";
	textarea.dispatchEvent(new Event("input"));
	await nextTick();
	const commands = [...el.querySelectorAll("[data-palette-item]")].map((row) => row.textContent);
	assert.ok(!commands.some((command) => command.includes("Choose the model")));
	assert.ok(!commands.some((command) => command.includes("Thinking")));
	assert.ok(commands.some((command) => command.includes("Agent")));
});

test("a first message sent while the chat list loads keeps the page on its new chat, as does an address asking for one", async (t) => {
	await router.replace("/");
	transport.calls.length = 0;
	const saved = { ...transport.answers };
	t.after(() => Object.assign(transport.answers, saved));
	const prefs = "opsai.page.tester@example.com.prefs";
	localStorage.setItem(prefs, JSON.stringify({ lastSession: "OLD" }));
	t.after(() => localStorage.removeItem(prefs));
	// the page's own first list call is slow; the new chat's refresh is not
	let listed;
	let first = true;
	transport.answers["opsai.api.list_sessions"] = () => {
		if (!first) return [{ name: "OLD", title: "Old chat" }];
		first = false;
		return new Promise((resolve) => (listed = resolve));
	};
	let created;
	transport.answers["opsai.api.create_session"] = () =>
		new Promise((resolve) => (created = resolve));
	const el = mountPage(t);
	await until(() => called("opsai.api.list_sessions"));

	const textarea = el.querySelector("textarea");
	textarea.value = "hi";
	textarea.dispatchEvent(new Event("input"));
	await nextTick();
	el.querySelector("button[aria-label='Send']").click();
	// the list lands while the new chat is still being made
	await until(() => called("opsai.api.create_session"));
	listed([{ name: "OLD", title: "Old chat" }]);
	await new Promise((resolve) => setTimeout(resolve, 30));
	created(session);
	await until(() => called("opsai.api.run"));
	assert.equal(router.currentRoute.value.path, "/s/S1");
	assert.ok(
		!transport.calls.some(([name, a]) => name === "opsai.api.session" && a.session === "OLD")
	);

	// a reload at an address asking for a new chat stays on it, though the last chat is listed
	await router.replace("/?new=1");
	await nextTick();
	localStorage.setItem(prefs, JSON.stringify({ lastSession: "OLD" }));
	transport.calls.length = 0;
	const reloaded = createApp(OpsAiPage, { boot }).use(router);
	reloaded.mount(document.createElement("div"));
	t.after(() => reloaded.unmount());
	await until(() => called("opsai.api.list_sessions"));
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(router.currentRoute.value.path, "/");
	assert.ok(!called("opsai.api.session"));
});
