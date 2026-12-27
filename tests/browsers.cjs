// Cross-browser smoke test for the Photosphere demo (Playwright).
//   NODE_PATH=<dir with node_modules/playwright> node tests/browsers.cjs <demo-url> <out-dir> [firefox,webkit,chromium]
// e.g. tests/demo.sh 8765 &  then  node tests/browsers.cjs http://127.0.0.1:8765/photosphere/index.html /tmp/shots firefox
// For each engine, at phone and desktop size: every page loads without JS errors
// (or Cockpit's Oops after a backend restart),
// the bottom tab bar shows (and navigates) on phones, the tab rows show on desktops.
// Screenshots of every page go to <out-dir>/<engine>-<size>-<tab>.png.
"use strict";
const pw = require("playwright");
const fs = require("fs");
const path = require("path");

const [url, outDir, list = "firefox,webkit"] = process.argv.slice(2);
const COCKPIT_CSP = "default-src 'self'; connect-src 'self' ws: wss:; form-action 'self'; base-uri 'self'; object-src 'none'; font-src 'self' data:; img-src 'self' data:";
if (!url || !outDir) { console.error("usage: node tests/browsers.cjs <demo-url> <out-dir> [engines]"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1366, height: 900 } };
const CATEGORIES = {
  overview: [],
  devices: ["hardware", "printing"],
  networks: ["filtering", "qos"],
  firewall: [],
  remote: ["admin-tailscale"],
  traffic: ["history"],
  notifications: ["mutes", "logai", "updates", "account", "services", "advanced"],
};
const ADVANCED_CATEGORIES = ["devices", "networks", "firewall", "remote", "notifications"];
// Phones: the bottom bar has the first four; the rest are under More
const MORE = ["remote", "traffic", "notifications"];

// Printing is a Devices page: everyday parts in Basic, CUPS and drivers in Advanced,
// and gone (with a hint on Devices) once the print server is off with no printers
async function checkPrinting(page) {
  await page.goto(url + "#printing");
  const mode = which => page.locator(`#category-mode button[data-mode="${which}"]`);
  const card = name => page.locator("#view section").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const nav = page.getByRole("navigation", { name: "Devices sections" });
  const link = nav.getByRole("link", { name: "Printing", exact: true });
  const cups = page.getByRole("link", { name: /Open CUPS/ });
  await mode("basic").click();
  await link.waitFor();
  for (const name of ["Print server", "Printers", "Print queue"]) await card(name).waitFor();
  await card("Printers").getByRole("button", { name: "Add printer", exact: true }).waitFor();
  await card("Print server").getByText(/Shared with|No network has printing access/).waitFor();
  if (await cups.count() || await card("Drivers").count() || await page.getByRole("columnheader", { name: "Driver", exact: true }).count())
    throw new Error("technical parts show without Advanced mode");
  await mode("advanced").click();
  await cups.waitFor();
  await card("Drivers").waitFor();
  await mode("basic").click();
  await cups.waitFor({ state: "detached" });

  // Off, but a printer is still configured: the page stays
  const toggle = async on => {
    await page.goto(url + "#services");
    if (await mode("advanced").getAttribute("aria-pressed") !== "true") await mode("advanced").click();
    const box = page.locator(".svc-row").filter({ has: page.getByRole("checkbox", { name: "Print server", exact: true }) }).getByRole("checkbox");
    await box.setChecked(on);
    await page.waitForTimeout(300);
    await mode("basic").click();
    await page.goto(url + "#devices");
    await page.locator(".devices-table tbody tr").first().waitFor();
  };
  const hint = page.locator("#printing-hint");
  await toggle(false);
  await link.waitFor();
  if (await hint.isVisible()) throw new Error("hint shown although a printer is configured");
  // Off with no printers: no page, a hint instead; old links still open the page
  await page.evaluate(() => cockpit.spawn(["helios-ctl", "printer-remove", "den-inkjet"]));
  await toggle(false);
  await hint.waitFor();
  await link.waitFor({ state: "detached" });
  await page.goto(url + "#printing");
  await card("Printers").getByText(/No printers yet/).waitFor();
  // The demo's state lives in the page, so a reload puts everything back
  await page.reload();
  await page.goto(url + "#devices");
  await link.waitFor();
  if (await hint.isVisible()) throw new Error("hint shown while the print server is on");
}

// Passkey sign-in → certificate step: choose your own name, see bad input refused,
// save it, set a token that expires too soon (warning), and a rename asks first
async function checkPasskeyName(page) {
  await page.goto(url + "#notifications");
  const advanced = page.locator('#category-mode button[data-mode="advanced"]');
  if (await advanced.getAttribute("aria-pressed") !== "true") await advanced.click();
  await page.goto(url + "#account");
  const card = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Passkey sign-in", exact: true }) });
  const turnOn = card.getByRole("button", { name: "Turn on passkey sign-in", exact: true });
  await card.waitFor();
  if (await turnOn.count()) await turnOn.click();
  const own = card.getByRole("radio", { name: /^Your own name/ });
  await own.check();
  const name = card.getByLabel("Name for the sign-in page");
  await name.fill("<b>bad_name</b>");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await card.getByText(/isn't a name the router can use/).waitFor();
  if (await card.locator("b").filter({ hasText: "bad_name" }).count()) throw new Error("input rendered as HTML");
  await name.fill("gate.example.com");
  await card.getByLabel("DNS provider").selectOption("cloudflare");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  // (the demo applies at once) the token step with the current Cloudflare steps
  await card.getByText("Certificate for gate.example.com", { exact: true }).waitFor();
  for (const text of [/Edit zone DNS/, /Zone · Zone · Read/, /never expires/, /cfut_/])
    if (!await card.getByText(text).count()) throw new Error(`token help lacks ${text}`);
  await card.getByRole("button", { name: "Set Cloudflare token", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Cloudflare API token" });
  await dialog.getByLabel("Cloudflare API token").fill("demo-short-lived-token-0123456789");
  await dialog.getByLabel("Admin password").fill("demo-password");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await card.getByText(/token expires in \d+ days/).waitFor();
  await card.getByText("Latest from the certificate service:").waitFor();
  // Renaming asks first (passkeys belong to the old name), and Cancel keeps it
  await card.getByText("Change the name or provider").click();
  await card.getByLabel("Name for the sign-in page").fill("other.example.com");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Change the sign-in page's name?" });
  await ask.getByText(/Passkeys are tied to gate\.example\.com/).waitFor();
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  await card.getByText("Certificate for gate.example.com", { exact: true }).waitFor();
}

async function checkAdminTailscale(page, size) {
  await page.goto(url + "#remote");
  await page.getByRole("heading", { name: "Heliosphere Tailscale", exact: true }).waitFor();
  await page.getByText("100.64.0.8", { exact: true }).waitFor();
  const mode = page.locator("#category-mode");
  const sections = page.getByRole("navigation", { name: "Remote access sections" });
  await mode.getByRole("button", { name: "Basic", exact: true }).click();
  await sections.getByRole("link", { name: "Admin Tailscale" }).waitFor({ state: "hidden" });
  await page.goto(url + "#admin-tailscale");
  await page.getByRole("button", { name: "Show advanced settings", exact: true }).click();
  await sections.getByRole("link", { name: "Admin Tailscale" }).waitFor();
  const admin = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Admin Tailscale", exact: true }) });
  await admin.getByText("100.64.0.7", { exact: true }).waitFor();
  await admin.getByText("6 of 9 online", { exact: true }).waitFor();
  await admin.getByRole("button", { name: "Log in with a new key", exact: true }).click();
  await admin.getByText("tag:helios", { exact: true }).waitFor();

  if (size === "phone") {
    await page.locator('#bottom-tabs a[data-tab="more"]').click();
    await page.getByRole("link", { name: "Admin Tailscale", exact: true }).click();
    await admin.getByText("100.64.0.7", { exact: true }).waitFor();
  }

  // Heliosphere's service switch must not remove navigation to the router's connection.
  await page.goto(url + "#services");
  const service = page.locator(".svc-row").filter({ has: page.getByRole("checkbox", { name: "Remote access", exact: true }) });
  await service.getByRole("checkbox").uncheck();
  await service.getByRole("button", { name: "reset", exact: true }).waitFor();
  if (await page.locator('#tabs a[data-tab="remote"]').getAttribute("hidden") !== null)
    throw new Error("Remote access is hidden when only Admin Tailscale is enabled");
  await page.goto(url + "#remote");
  await sections.getByRole("link", { name: "Admin Tailscale" }).click();
  await admin.getByText("100.64.0.7", { exact: true }).waitFor();
}

// HeliOS updates (System → Updates, no Advanced mode needed): check → read the
// changelog → install → confirm window → keep
async function checkUpdate(page) {
  await page.goto(url + "#updates");
  const updates = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "HeliOS updates", exact: true }) });
  await updates.getByText("Never", { exact: true }).waitFor();
  await updates.getByRole("button", { name: "Check for updates", exact: true }).click();
  // the running check shows what nix is doing
  await updates.getByText("Checking for updates…").waitFor();
  await updates.getByLabel("Update check log").getByText(/downloading 'https:\/\/github.com\/helios-router\/helios/).waitFor();
  await updates.getByText("What's new", { exact: true }).waitFor();
  if (await updates.getByLabel("Update check log").count()) throw new Error("check log still shown after the check finished");
  await updates.getByText(/same two-minute confirm-or-rollback window/).waitFor();
  await updates.getByRole("button", { name: "Install update", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Install HeliOS 9d3b7a1/ });
  await dialog.getByRole("button", { name: "Install update", exact: true }).click();
  const applying = page.getByRole("dialog", { name: "Updating HeliOS" });
  await applying.getByRole("heading", { name: "Updating HeliOS", exact: true }).waitFor();
  await applying.getByText("warning: Git tree '/another/flake' is dirty", { exact: false }).waitFor();
  if ((await applying.locator("pre.log").textContent()).includes("Git tree '/etc/nixos' is dirty"))
    throw new Error("the expected dirty-tree warning is still shown during the update");
  await applying.getByRole("button", { name: "Keep update", exact: true }).click();
  await applying.waitFor({ state: "detached" });
  await updates.getByText("Up to date", { exact: true }).waitFor();
  if (await updates.getByRole("button", { name: "Install update" }).count()) throw new Error("Install update still offered after confirming");
}

// NixOS release upgrade (System → Updates): a card of its own, with the risks and two
// acknowledgements → build → restart → go back, then again → keep. Overview warns meanwhile
async function checkReleaseUpgrade(page) {
  await page.goto(url + "#devices");
  await page.goto(url + "#overview");
  await page.reload();   // a router that never checked
  const notice = page.locator("#release-notice");
  await notice.getByText(/NixOS 26\.05 stops getting security fixes on/).waitFor();
  await notice.getByRole("link", { name: "See the upgrade" }).click();
  const box = page.locator("#release section");
  await box.getByText("This is a major upgrade, not a regular update.").waitFor();
  await box.getByRole("heading", { name: "If you upgrade", exact: true }).waitFor();
  await box.getByRole("heading", { name: "If you stay on 26.05", exact: true }).waitFor();
  await box.getByText("Check for updates first.").waitFor();
  if (await box.getByRole("button").count()) throw new Error("the upgrade is offered before a check");
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  const build = box.getByRole("button", { name: "Build NixOS 26.11", exact: true });
  await build.waitFor();
  const risks = box.getByLabel(/I've read the risks/), onSite = box.getByLabel(/reach the router in person/);
  if (await build.isEnabled()) throw new Error("Build is on before the risks are acknowledged");
  await risks.check();
  if (await build.isEnabled()) throw new Error("Build is on with one of two acknowledgements");
  await onSite.check();
  const start = async () => {
    await build.click();
    await box.getByText(/Nothing on the router has changed/).waitFor();
    if (await page.locator("#apply-modal").count()) throw new Error("the apply dialog opened for a release upgrade");
    await box.getByRole("button", { name: "Restart into NixOS 26.11", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Restart into NixOS 26.11?" });
    await dialog.getByRole("button", { name: "Restart now", exact: true }).click();
    await box.getByText(/is running, but not kept yet/).waitFor();
  };
  await start();
  await page.goto(url + "#overview");
  await notice.getByText(/NixOS 26\.11 is running, but not kept yet/).waitFor();
  await notice.getByRole("link", { name: "Keep or go back" }).click();
  await box.getByRole("button", { name: "Go back to 26.05", exact: true }).click();
  await page.getByRole("dialog", { name: "Go back to NixOS 26.05?" }).getByRole("button", { name: "Restart and go back", exact: true }).click();
  await box.getByText("Went back to NixOS 26.05.").waitFor();
  await box.getByRole("button", { name: "Close", exact: true }).click();
  // The page was left in between, so the ticks are asked for again
  await risks.check();
  await onSite.check();
  await start();
  await box.getByRole("button", { name: "Keep NixOS 26.11", exact: true }).click();
  await box.getByText("Current release", { exact: true }).waitFor();
  if (await box.getByRole("button").count()) throw new Error("an upgrade is still offered after keeping it");
  await page.goto(url + "#overview");
  await page.locator("#view section").first().waitFor();
  if (await notice.count()) throw new Error("Overview still warns after the upgrade");
  await page.reload();
}

// Key upgrade: Overview offers it for the demo's laptop-1 (WireGuard, made before preshared
// keys) and tablet-1 (OpenVPN, made before tls-crypt-v2); the wizard makes each new setup
// (a QR code, then a .ovpn file to import), asks that it's added, applies; then nothing is left
async function checkKeyUpgrade(page) {
  await page.goto(url + "#devices"); await page.goto(url + "#overview");
  const banner = page.locator("#key-upgrades");
  await banner.getByText(/Security upgrade for 2 remote devices/).waitFor();
  await banner.getByRole("button", { name: "Upgrade devices…" }).click();
  const wiz = page.getByRole("dialog", { name: "Security upgrade for remote devices" });
  await wiz.getByText("What is this about?").waitFor();
  await wiz.getByText(/OpenVPN:/).waitFor();
  await wiz.getByRole("button", { name: "Start", exact: true }).click();
  await wiz.getByText("Device 1 of 2").waitFor();
  await wiz.getByRole("button", { name: "Make the new setup for laptop-1" }).click();
  await wiz.getByRole("img", { name: /QR code of the new setup for laptop-1/ }).waitFor();
  const next = wiz.getByRole("button", { name: "Next device", exact: true });
  if (await next.isEnabled()) throw new Error("Next device before laptop-1 has its new setup");
  await wiz.getByLabel(/It's added on laptop-1/).check();
  await next.click();
  await wiz.getByText("Device 2 of 2").waitFor();
  await wiz.getByText(/open the OpenVPN Connect app/).waitFor();
  await wiz.getByRole("button", { name: "Make the new setup for tablet-1" }).click();
  await wiz.getByRole("link", { name: "Download tablet-1.ovpn" }).waitFor();
  if (await wiz.getByRole("img", { name: /QR code/ }).count()) throw new Error("QR code offered for an OpenVPN device");
  const cont = wiz.getByRole("button", { name: "Continue", exact: true });
  if (await cont.isEnabled()) throw new Error("Continue before tablet-1 has its new setup");
  await wiz.getByLabel(/It's added on tablet-1/).check();
  await cont.click();
  await wiz.getByText("Last step: switch over").waitFor();
  await wiz.getByRole("button", { name: "Apply now", exact: true }).click();
  await page.getByRole("button", { name: "Keep changes", exact: true }).click();
  await page.goto(url + "#remote");
  for (const name of ["laptop-1", "tablet-1"]) {
    const row = page.locator("tr").filter({ hasText: name });
    await row.waitFor();
    if (await row.getByText("Needs upgrade").count()) throw new Error(`${name} still marked after the upgrade`);
  }
  if (await page.locator("#key-upgrades").count()) throw new Error("upgrade banner still shown on Remote access");
}

// Overview's Updates card: check there, install through the same confirm dialog
// (cancelled here; checkUpdate takes it through), and reach the full page
async function checkOverviewUpdates(page) {
  await page.goto(url + "#devices");
  await page.goto(url + "#overview");
  const box = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Updates", exact: true }) });
  await box.getByText("Running", { exact: true }).waitFor();
  await box.getByRole("button", { name: "Check for updates", exact: true }).click();
  await box.getByRole("button", { name: "Install update", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Install HeliOS 9d3b7a1/ });
  await dialog.getByText(/two minutes to confirm/).waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await box.getByRole("link", { name: /What's new/ }).click();
  await page.waitForURL(current => current.hash === "#updates");
  await page.getByRole("heading", { name: "Maintenance", exact: true }).waitFor();
  // The mock keeps its state across navigation: reload for a router that never checked
  await page.reload();
}

async function checkRebootNotice(page) {
  await page.goto(url + "#overview");
  await page.locator("#reboot-notice.alert-warn").getByText(/Kernel 6\.12\.95 is installed/).waitFor();

  const message = "Early-boot files changed (initrd). Nothing running is out of date; the change takes effect at the next reboot.";
  await page.evaluate(message => window.__solMock.setRebootStatus({
    needed: true, reason: "initrd", level: "info", running: "6.12.93", installed: "6.12.93", message,
  }), message);
  try {
    await page.goto(url + "#updates");
    const maintenance = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Maintenance", exact: true }) });
    await maintenance.getByText("Early-boot update pending", { exact: true }).waitFor();
    await maintenance.getByText(message, { exact: true }).waitFor();
    if (await maintenance.locator(".icon.warn").count()) throw new Error("Maintenance warns for an initrd-only update");

    await page.goto(url + "#overview");
    const info = page.locator("#reboot-notice.alert-info:not(.alert-warn)");
    await info.getByText(message, { exact: true }).waitFor();
    if (await info.getByText("Reboot to finish an update.").count()) throw new Error("Overview urges a reboot for an initrd-only update");
  } finally {
    await page.evaluate(() => window.__solMock.setRebootStatus(null));
  }
}

// Each moved card is on its new page and gone from Advanced
async function checkMovedCards(page) {
  const places = { updates: ["HeliOS updates", "Maintenance"], account: ["Admin account", "Passkey sign-in"],
    services: ["Services", "Podman"], hardware: ["Drivers", "Security scan"], advanced: ["System", "Time zone"] };
  for (const [tab, titles] of Object.entries(places)) {
    await page.goto(`${url}#${tab}`);
    for (const name of titles) await page.locator("#view").getByRole("heading", { name, exact: true }).waitFor();
  }
  if (await page.locator("#view > div .card").count() !== 2) throw new Error("Advanced has more than the System and Time zone cards");
  // The time zone: one tap to use this device's; it shows as a pending change
  const tz = page.locator("#view .card").filter({ has: page.getByRole("heading", { name: "Time zone", exact: true }) });
  const useMine = tz.getByRole("button", { name: /^Use this device's time zone/ });
  if (await useMine.count()) await useMine.click();
  else {   // this browser is on UTC itself (CI): type one
    await tz.locator("summary").click();
    await tz.getByLabel("Time zone", { exact: true }).fill("America/Chicago");
    await tz.getByRole("button", { name: "Set", exact: true }).click();
  }
  await page.getByText(/Time zone set to/).first().waitFor();
  await tz.getByRole("button", { name: "Back to UTC", exact: true }).click();
  await page.getByText("Time zone back to the default", { exact: false }).first().waitFor();
  // Log AI: off offers to turn it on, on shows the settings
  await page.goto(url + "#logai");
  await page.locator("#view").getByRole("heading", { name: "AI log triage", exact: true }).waitFor();
}

// System → Log AI → Instructions for the model: shows the default, a custom prompt
// saves (bad length refused), and Reset to default brings the default back. Turns Log AI
// on to get there, then discards the pending changes.
async function checkLogAiPrompt(page) {
  await page.goto(url + "#overview");
  await page.goto(url + "#logai");
  const view = page.locator("#view");
  const turnOn = view.getByRole("button", { name: "Turn on", exact: true });
  await view.getByRole("heading", { name: "AI log triage", exact: true }).waitFor();
  if (await turnOn.count()) await turnOn.click();
  const box = view.getByLabel("Instructions for the model", { exact: true });
  await box.waitFor();
  // Full width under Cockpit's policy (inline style attributes are dropped there)
  const [bw, sw] = await box.evaluate(e => [e.offsetWidth, e.closest(".card-section").offsetWidth]);
  if (bw < sw * 0.9) throw new Error(`the instructions box is ${bw}px wide in a ${sw}px section`);
  if (!(await box.inputValue()).startsWith("You triage Linux log warnings")) throw new Error("the default prompt isn't shown");
  const section = view.locator(".card-section").filter({ has: page.getByRole("heading", { name: /^Instructions for the model/ }) });
  await section.getByText("Default", { exact: true }).waitFor();
  const reset = section.getByRole("button", { name: "Reset to default", exact: true });
  if (!await reset.isDisabled()) throw new Error("Reset to default is on for the default prompt");
  const save = view.getByRole("button", { name: "Save", exact: true });
  await box.fill("too short");
  await save.click();
  await view.getByText("prompt must be 20 to 2000 characters").waitFor();
  await box.fill("You watch a <b>test</b> router. Alert only on disk errors.");
  await save.click();
  await section.getByText("Custom", { exact: true }).waitFor();
  if (await box.inputValue() !== "You watch a <b>test</b> router. Alert only on disk errors.") throw new Error("custom prompt not kept");
  if (await view.locator("b").filter({ hasText: "test" }).count()) throw new Error("prompt rendered as HTML");
  await reset.click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset to default", exact: true }).click();
  await section.getByText("Default", { exact: true }).waitFor();
  if (!(await box.inputValue()).startsWith("You triage Linux log warnings")) throw new Error("reset didn't bring the default back");
  // Leave no pending changes for the tests after this one
  if (await page.locator("#pending").isHidden()) await page.locator("#head-pending").click();
  await page.locator("#pending-discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
}

// Log AI: the daily summary card (findings link to their patterns, Useful/Wrong, Run now)
// and "Add a model from a link" (bad links refused, a repo's quants listed, then a download
// that shows up under Your models, marked verified, with Use)
async function checkLogAiDigestAndModels(page) {
  await page.goto(url + "#overview");
  await page.goto(url + "#logai");
  const view = page.locator("#view");
  const turnOn = view.getByRole("button", { name: "Turn on", exact: true });
  await view.getByRole("heading", { name: "AI log triage", exact: true }).waitFor();
  if (await turnOn.count()) await turnOn.click();
  const dg = view.locator(".card").filter({ has: page.getByRole("heading", { name: "Daily summary", exact: true }) }).first();
  await dg.getByText("The WAN link dropped three times overnight", { exact: false }).waitFor();
  const link = dg.getByRole("link", { name: "P1", exact: true }).first();
  if (await link.getAttribute("href") !== "#mutes/4c1f0e9a7b2d3e51") throw new Error("a finding's pattern doesn't link to the Mutes page");
  await dg.getByRole("button", { name: "Wrong, but led to a fix", exact: true }).first().click();
  await dg.locator('button[aria-pressed="true"]').filter({ hasText: "led to a fix" }).waitFor();
  await dg.getByRole("button", { name: "Useful", exact: true }).first().click();
  await dg.locator('button[aria-pressed="true"]').filter({ hasText: "Useful" }).waitFor();
  await dg.getByRole("button", { name: "Run now", exact: true }).click();
  await page.getByText("Summary of today so far started", { exact: false }).waitFor();
  await dg.getByRole("heading", { name: /^today so far/ }).waitFor();
  // Add a model
  const add = view.locator("details.add-model");
  await add.locator(":scope > summary").click();
  const box = add.getByLabel("Model link", { exact: true });
  await box.fill("file:///etc/passwd");
  await add.getByRole("button", { name: "Look it up", exact: true }).click();
  await add.getByText("only https links", { exact: false }).waitFor();
  await box.fill("https://huggingface.co/example-org/Example-3B-GGUF");
  await add.getByRole("button", { name: "Look it up", exact: true }).click();
  await add.getByText("Example-3B-Q4_K_M.gguf", { exact: true }).waitFor();
  await add.locator("li").filter({ hasText: "Example-3B-Q4_K_M.gguf" }).getByRole("button", { name: "Choose", exact: true }).click();
  await add.getByText("The source publishes its checksum", { exact: false }).waitFor();
  await add.getByText("Community models aren't checked by HeliOS", { exact: false }).waitFor();
  await add.getByRole("button", { name: "Download", exact: true }).click();
  await page.getByText("Download started", { exact: true }).waitFor();
  const yours = view.locator(".card-section").filter({ has: page.getByRole("heading", { name: "Your models", exact: true }) });
  await yours.getByText("Example-3B-Q4_K_M", { exact: true }).waitFor({ timeout: 20000 });
  await yours.locator("li").filter({ hasText: "Example-3B-Q4_K_M" }).getByText("checksum matched the source", { exact: true }).waitFor();
  await yours.locator("li").filter({ hasText: "Example-3B-Q4_K_M" }).getByRole("button", { name: "Use", exact: true }).click();
  await yours.locator("li").filter({ hasText: "Example-3B-Q4_K_M" }).getByText("in use", { exact: true }).waitFor();
  // Daily summary settings, and a schedule for the regular checks (a window across midnight is fine)
  const sec = view.locator(".card-section").filter({ has: page.getByRole("heading", { name: "Daily summary", exact: true }) });
  await sec.getByText("Your regular checks pause while it runs", { exact: false }).waitFor();
  await sec.getByRole("group", { name: "Summary days" }).getByText("Sun", { exact: true }).click();
  const sched = view.locator(".card-section").filter({ has: page.getByRole("heading", { name: "Schedule and limits", exact: true }) });
  await sched.getByText("Only check at set times", { exact: true }).click();
  await sched.getByLabel("Checks from", { exact: true }).fill("23:00");
  await sched.getByLabel("Checks to", { exact: true }).fill("23:00");
  await view.getByRole("button", { name: "Save", exact: true }).click();
  await view.getByText("schedule.from and schedule.to must differ", { exact: true }).waitFor();
  await sched.getByLabel("Checks to", { exact: true }).fill("07:00");
  await sched.getByRole("group", { name: "Check days" }).getByText("Sat", { exact: true }).click();
  await view.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("AI log triage settings saved", { exact: false }).waitFor();
  const saved = await page.evaluate(() => window.cockpit.spawn(["helios-ctl", "logwatch"]).then(JSON.parse));
  const s = saved.settings;
  if (!s.schedule.enabled || s.schedule.from !== "23:00" || s.schedule.to !== "07:00" || s.schedule.days.includes("sat") || s.digest.days.includes("sun"))
    throw new Error(`schedule not saved: ${JSON.stringify([s.schedule, s.digest.days])}`);
  // Leave no pending changes for the tests after this one
  if (await page.locator("#pending").isHidden()) await page.locator("#head-pending").click();
  await page.locator("#pending-discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
}

// A backend restart under the page (problem "terminated"/"disconnected"): no uncaught
// error (Cockpit's Oops), no error toast, a quiet note, then the frame reloads by itself.
// Other failures still show as errors.
async function checkRestart(page, errors) {
  const before = errors.length;
  const note = page.locator("#restart-note");
  const reloaded = async () => {
    await page.evaluate(() => { window.__notReloaded = true; });
    return () => page.waitForFunction(() => !window.__notReloaded && document.querySelector("#view .card, #view .tile"), null, { timeout: 15000 });
  };
  // A background poll (the 2 s traffic sampler) hits it
  await page.goto(url + "#overview");
  await page.locator(".tiles .tile").first().waitFor();
  let waitReload = await reloaded();
  await page.evaluate(() => window.__solMock.failNext("terminated"));
  await note.getByText("Router services restarted, refreshing…", { exact: true }).waitFor();
  await waitReload();
  if (await note.isVisible()) throw new Error("restart note still shown after the reload");
  // A button's call hits it: the note, not an error toast
  await page.goto(url + "#history");
  const backups = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Backups", exact: true }) });
  await backups.getByRole("button", { name: "Back up now", exact: true }).waitFor();
  waitReload = await reloaded();
  await page.evaluate(() => window.__solMock.failNext("disconnected", "backup"));
  await backups.getByRole("button", { name: "Back up now", exact: true }).click();
  await note.waitFor();
  if (await page.locator(".toast.bad").count()) throw new Error("a restart showed an error toast");
  await waitReload();
  // Anything else is still an error the user sees, and no note
  await page.evaluate(() => window.__solMock.failNext("internal-error", "backup"));
  await backups.getByRole("button", { name: "Back up now", exact: true }).click();
  await page.locator(".toast.bad").getByText("internal-error").waitFor();
  if (await note.isVisible()) throw new Error("an ordinary error showed the restart note");
  if (errors.length > before) throw new Error(`uncaught: ${errors.slice(before).join(" | ")}`);
}

// Notifications: the admin-only Log AI topic is offered for the admin's own phone
async function checkNotifyTopics(page) {
  await page.goto(url + "#notifications");
  const sub = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Subscribe on your phone", exact: true }) });
  await sub.getByText("photon", { exact: true }).waitFor();
  await sub.getByText(/Log AI's verdict after every check/).waitFor();
}

// Notification history: topic tabs, pages, the page size kept in the browser, retention
async function checkNotifyHistory(page) {
  await page.goto(url + "#notifications");
  const section = name => page.locator("#view section").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const card = section("Recent notifications");
  const tab = name => card.getByRole("tab", { name: new RegExp(`^${name}`) });
  const range = text => card.getByText(text, { exact: true }).waitFor();
  await tab("Flare").waitFor();
  if (await card.getByRole("tab").count() !== 3) throw new Error("expected the Flare, Aurora and Photon tabs");
  await range("1–3 of 3");
  // A long message: its start, then all of it on a click (and back); never markup
  const long = card.locator("li").filter({ hasText: "recurring log warning" });
  const more = long.getByRole("button", { name: /^Show all \(12 lines\)$/ });
  await more.waitFor();
  if (await long.getByText(/Kea <b>DHCPv#<\/b> Server/).count()) throw new Error("a long message is shown whole before a click");
  await long.locator(".notify-text").click();
  await long.getByText(/Kea <b>DHCPv#<\/b> Server/).waitFor();
  if (await long.locator("b").count()) throw new Error("message text rendered as HTML");
  const less = long.getByRole("button", { name: "Show less", exact: true });
  if (await less.getAttribute("aria-expanded") !== "true") throw new Error("Show less isn't marked expanded");
  await less.click();
  await long.getByRole("button", { name: /^Show all/ }).waitFor();
  await tab("Aurora").click();
  await range("1–25 of 124");
  await card.getByText("Test from helios", { exact: true }).waitFor();
  const newer = card.getByRole("button", { name: "Newer", exact: true }), older = card.getByRole("button", { name: "Older", exact: true });
  if (!await newer.isDisabled()) throw new Error("Newer is offered on the newest page");
  await older.click();
  await range("26–50 of 124");
  if (await card.getByText("Test from helios", { exact: true }).count()) throw new Error("page 2 repeats the newest message");
  await newer.click();
  await range("1–25 of 124");
  await card.getByLabel("Per page").selectOption("100");
  await range("1–100 of 124");
  await older.click();
  await range("101–124 of 124");
  if (!await older.isDisabled()) throw new Error("Older is offered on the last page");
  await tab("Photon").click();
  await range("1–60 of 60");
  await page.reload();
  await tab("Aurora").click();
  await range("1–100 of 124");
  if (await card.getByLabel("Per page").inputValue() !== "100") throw new Error("the page size was forgotten");
  await card.getByLabel("Per page").selectOption("25");
  const history = section("History");
  await history.getByLabel("Keep for (days)").fill("0");
  await history.getByRole("button", { name: "Save", exact: true }).click();
  await history.getByText(/days must be a whole number/).waitFor();
  await history.getByLabel("Keep for (days)").fill("2");
  await history.getByLabel("Messages per topic").fill("30");
  await history.getByRole("button", { name: "Save", exact: true }).click();
  await card.getByText("Last 2 days, up to 30 per topic", { exact: true }).waitFor();
  await range("1–25 of 30");
}

// Devices: the maker from the MAC (offline OUI table), private Wi-Fi addresses, search, and a name hint
async function checkAethon(page) {
  await page.goto(url + "#devices");
  const advanced = page.locator('#category-mode button[data-mode="advanced"]');
  if (await advanced.getAttribute("aria-pressed") !== "true") await advanced.click();
  await page.evaluate(() => window.__solMock.aethonFixture());
  await page.goto(url + "#hardware");
  // One card for switches and access points: each AP's Aethon controls sit in its own entry
  const card = page.locator("#view section").filter({has: page.getByRole("heading", {name: "Switches and access points", exact: true})});
  if (await page.getByRole("heading", {name: "Aethon & Wi-Fi authorization"}).count()) throw new Error("the separate Aethon card is back");
  const writable = card.locator(".hw-dev").filter({hasText: "Demo Aethon"});
  // A survey older than 5 minutes hides the Wi-Fi table and says to survey again
  await writable.getByText(/The last survey is more than 5 minutes old\. Press Survey/).waitFor();
  await writable.getByRole("button", {name: "Survey", exact: true}).click();
  const dialog = page.getByRole("dialog", {name: "Demo Aethon — Aethon inventory"});
  await dialog.getByText("Topology matches (not dataplane verified)").waitFor();
  await dialog.getByText(/changes allowed by the AP's owner: 3 network moves, 2 renames/).waitFor();
  if (await dialog.getByRole("button", {name: "Save desired mappings"}).count()) throw new Error("the survey still edits desired mappings");
  await dialog.getByRole("button", {name: "Close", exact: true}).click();
  // The survey refreshed the card behind the dialog: no page reload needed for the Wi-Fi table
  // Owner-granted writes: only granted VLANs that HeliOS serves are offered; the move is confirmed or undone
  await writable.getByText(/run aethon unassign \/jffs\/aethon wl0\.1 on the AP first/).waitFor();
  const network = writable.getByRole("combobox", {name: "Network for Demo Guest"});
  const offered = await network.locator("option").allTextContents();
  // The demo agent shares VLANs (Aethon alpha.5): VLAN 40 is offered though Demo IoT already uses it
  if (offered.join("|") !== "Choose a network…|IoT (VLAN 40)|Strict (VLAN 50)") throw new Error(`unexpected network choices: ${offered}`);
  await network.selectOption("iot");
  await writable.getByRole("button", {name: "Move", exact: true}).click();
  const move = page.getByRole("dialog", {name: "Move “Demo Guest”"});
  await move.getByText(/to IoT \(VLAN 40\)/).waitFor();
  await move.getByText(/Joins the VLAN 40 network that “Demo IoT” \(wl0\.1\) already uses; only this Wi-Fi network drops briefly/).waitFor();
  await move.getByRole("button", {name: "Move", exact: true}).click();
  const moving = page.getByRole("dialog", {name: "Moving “Demo Guest” on Demo Aethon"});
  await moving.getByText(/No devices are connected/).waitFor();
  await moving.getByRole("button", {name: "Keep without checking", exact: true}).click();
  await moving.getByText(/is now on IoT \(VLAN 40\)/).waitFor();
  await moving.getByRole("button", {name: "Close", exact: true}).click();
  await writable.getByText(/run aethon unassign \/jffs\/aethon wl1\.1 on the AP first/).waitFor();
  // Renames warn that all Wi-Fi on the AP restarts
  await writable.getByRole("row").filter({hasText: "Demo Home"}).getByRole("button", {name: "Rename", exact: true}).click();
  const rename = page.getByRole("dialog", {name: "Rename “Demo Home”"});
  await rename.getByText(/All Wi-Fi on Demo Aethon restarts/).waitFor();
  await rename.getByLabel("New name for wl0").fill("Demo Home 2");
  await rename.getByRole("button", {name: "Rename and restart Wi-Fi", exact: true}).click();
  await writable.getByText("Demo Home 2", {exact: true}).waitFor();
  // AP commands: exact SSH commands for the AP's owner, filled in from what HeliOS knows
  await writable.getByRole("button", {name: "AP commands", exact: true}).click();
  const commands = page.getByRole("dialog", {name: "Commands for Demo Aethon"});
  await commands.getByText("ssh admin@10.201.0.20", {exact: true}).waitFor();
  await commands.getByLabel("Wi-Fi network (slot)").selectOption("wl1.1");
  const targets = await commands.getByLabel("HeliOS network").locator("option").allTextContents();
  if (targets.includes("Family (VLAN 30)")) throw new Error(`the AP's management VLAN is offered: ${targets}`);
  await commands.getByLabel("HeliOS network").selectOption("20");
  await commands.getByText("aethon grant /jffs/aethon wl1.1 20", {exact: true}).waitFor();
  await commands.getByText("aethon unassign /jffs/aethon wl1.1", {exact: true}).waitFor();
  await commands.getByLabel("AP login").fill("ripps");
  await commands.getByText("ssh ripps@10.201.0.20", {exact: true}).waitFor();
  await commands.getByRole("button", {name: "Close", exact: true}).click();
  // Set up: one command to run on the AP, then only its fingerprint is pasted back
  const fresh = card.locator(".hw-dev").filter({hasText: "Demo New AP"});
  await fresh.getByText("Not set up", {exact: true}).waitFor();
  await fresh.getByRole("button", {name: "Set up", exact: true}).click();
  const setup = page.getByRole("dialog", {name: "Set up Demo New AP"});
  if (await setup.getByLabel("Port").inputValue() !== "9443") throw new Error("setup port does not default to 9443");
  await setup.getByLabel("Access point's IPv4 address").fill("10.99.0.20");
  await setup.getByRole("button", {name: "Get command", exact: true}).click();
  const finish = page.getByRole("dialog", {name: "Set up Demo New AP"});
  const command = await finish.getByRole("textbox", {name: "Setup command"}).inputValue();
  if (!command.includes(" setup --verifier ") || !command.endsWith("10.99.0.20:9443'")) throw new Error(`unexpected setup command: ${command}`);
  await finish.getByLabel("Certificate fingerprint").fill("not-a-fingerprint");
  await finish.getByRole("button", {name: "Finish pairing", exact: true}).click();
  await finish.getByText(/64 lowercase hexadecimal/).waitFor();
  await finish.getByLabel("Certificate fingerprint").fill("ab".repeat(32));
  await finish.getByRole("button", {name: "Finish pairing", exact: true}).click();
  await fresh.getByText("Paired (read-only)", {exact: true}).waitFor();
  // Adding an access point goes straight on to its Aethon setup
  await card.getByRole("button", {name: "Add access point", exact: true}).click();
  const add = page.getByRole("dialog", {name: "Add access point"});
  await add.getByLabel("Label").fill("Demo Attic AP");
  await add.getByRole("button", {name: "Add access point", exact: true}).click();
  const attic = page.getByRole("dialog", {name: "Set up Demo Attic AP"});
  await attic.getByLabel("Access point's IPv4 address").waitFor();
  await attic.getByRole("button", {name: "Cancel", exact: true}).click();
  await card.locator(".hw-dev").filter({hasText: "Demo Attic AP"}).getByText("Not set up", {exact: true}).waitFor();
}

async function checkDeviceMakers(page) {   // and their IPv4 + IPv6 addresses
  await page.goto(url + "#overview");
  await page.goto(url + "#devices");
  const row = text => page.getByRole("row").filter({ hasText: text });
  await row("Demo-Tablet").getByText("Samsung Electronics Co.,Ltd", { exact: true }).waitFor();
  await row("02:de:00:00:00:14").getByText("Private Wi-Fi address", { exact: true }).waitFor();
  const amazon = row("02:de:00:00:00:13");
  await amazon.locator(".unnamed").getByText("Amazon Technologies Inc.", { exact: true }).waitFor();   // no hostname: named by maker
  const search = page.getByPlaceholder(/Search name, IP, MAC, maker/);
  await search.fill("espressif");
  await row("DEMO_SENSOR_01").waitFor();
  await row("Demo-Tablet").waitFor({ state: "hidden" });
  await search.fill("private wi-fi");
  await row("02:de:00:00:00:14").waitFor();
  await row("DEMO_SENSOR_01").waitFor({ state: "hidden" });
  // IPv4 and IPv6 side by side: two IPv6 lines, the rest folded; IPv6 is searchable
  await search.fill("");
  const europaAddr = row("02:de:00:00:00:06");
  await europaAddr.getByText("10.201.0.21", { exact: true }).waitFor();
  await europaAddr.getByText("2001:db8:30::123", { exact: true }).waitFor();
  await europaAddr.getByText("+1 more IPv6", { exact: true }).waitFor();
  await search.fill("fe80::101");
  await row("Demo-Tablet").getByText("10.201.0.117", { exact: true }).waitFor();
  await row("DEMO_SENSOR_01").waitFor({ state: "hidden" });
  await search.fill("");
  await amazon.getByRole("button", { name: "Name it", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Name this device" });
  await dialog.getByText(/made by Amazon Technologies Inc\./).waitFor();
  await dialog.getByRole("button", { name: "amazon", exact: true }).click();
  if (await dialog.getByLabel("Name").inputValue() !== "amazon") throw new Error("the maker name hint didn't fill the name");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await row("Demo-Tablet").getByRole("button", { name: "Name it", exact: true }).click();
  await dialog.getByRole("button", { name: "demo-tablet", exact: true }).waitFor();                // hostname beats maker
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
}

// Sort-by-column: Devices (headers on a desktop, the "Sort by" drop-down on a phone),
// numeric address order, the choice surviving a reload, then the UPnP table
async function checkSorting(page, size) {
  await page.goto(url + "#overview");
  await page.goto(url + "#devices");
  const rows = page.locator(".devices-table tbody tr");
  await rows.first().waitFor();
  const addresses = () => page.locator('.devices-table td[data-label="Address"]').evaluateAll(cells =>
    cells.map(td => [...td.children].map(el => el.textContent).find(t => /^\d+\.\d+\.\d+\.\d+$/.test(t)) || ""));
  const num = ip => ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
  const check = async dir => {
    const got = await addresses(), want = [...got].sort((a, b) => dir * (num(a) - num(b)));
    if (got.join() !== want.join()) throw new Error(`addresses not ${dir > 0 ? "ascending" : "descending"}: ${got.join(" ")}`);
  };
  const unsorted = (await addresses()).join();
  const select = page.getByRole("combobox", { name: "Sort by" });
  const direction = page.getByRole("button", { name: "Sort direction" });
  const header = page.getByRole("columnheader", { name: /^Address/ });
  if (size === "phone") {
    await select.selectOption("address");
    await check(1);
    await direction.click();
    await check(-1);
  } else {
    if (await select.isVisible()) throw new Error("the phone drop-down shows on a desktop");
    await header.getByRole("button").click();
    await check(1);
    if (await header.getAttribute("aria-sort") !== "ascending") throw new Error("no aria-sort on Address");
    await header.getByRole("button").press("Enter");
    await check(-1);
    if (await header.getAttribute("aria-sort") !== "descending") throw new Error("aria-sort didn't flip");
  }
  const sorted = (await addresses()).join();
  await page.reload();
  await page.goto(url + "#devices");
  await rows.first().waitFor();
  if ((await addresses()).join() !== sorted) throw new Error("the sort didn't survive a reload");
  // Sorting combines with the search
  await page.getByPlaceholder(/Search name, IP, MAC, maker/).fill("10.201.");
  await check(-1);
  await page.getByPlaceholder(/Search name, IP, MAC, maker/).fill("");
  // Back to the default order: a third click, or "Default order"
  if (size === "phone") await select.selectOption(""); else await header.getByRole("button").click();
  if ((await addresses()).join() !== unsorted) throw new Error("default order didn't come back");
  // Rows without a value stay last in both directions
  const order = await page.evaluate(() => ["asc", "desc"].map(dir =>
    sortRows(["10.0.0.10", null, "10.0.0.9"], ipKey, dir).map(String).join(" ")));
  if (order.join("|") !== "10.0.0.9 10.0.0.10 null|10.0.0.10 10.0.0.9 null") throw new Error(`blank addresses: ${order.join("|")}`);
  // Another table: UPnP open ports by public port
  await page.goto(url + "#upnp");
  const port = page.getByRole("columnheader", { name: /^Public port/ }).getByRole("button");
  await port.click();
  const ports = await page.locator("#view table").filter({ has: port }).locator("tbody tr td:nth-child(3)").allTextContents();
  if (ports.join() !== "88,3074,8443,27036") throw new Error(`UPnP ports: ${ports.join()}`);
  await port.click();
  await port.click();
}

// Firewall rule order: drag by the grip with a real pointer (mouse on desktops, a touch
// pointer sequence on phones), "Move to position", and one reorder-rules call per drop
async function checkRuleOrder(page, size) {
  const advanced = page.locator('#category-mode button[data-mode="advanced"]');
  await page.goto(url + "#firewall/rules");
  if (await advanced.getAttribute("aria-pressed") !== "true") await advanced.click();
  const rows = page.locator(".rules-table tbody tr[data-rule]");
  await rows.first().waitFor();
  const names = async () => (await rows.locator("td.rule-name strong").allTextContents());
  const applied = await names();
  // One more rule, through the same backend call the editor makes
  await page.evaluate(async () => {
    const policy = await api("firewall-policy");
    await api("firewall-policy-set", JSON.stringify({ operation: "save-rule", revision: policy.revision, rule: {
      name: "Drag test", enabled: true, action: "block", log: false, source: { type: "network", ids: ["strict"] },
      destination: { type: "wan", ids: [] }, service: { type: "any" } } }));
    window.reorderCalls = 0;
    const original = window.api;
    window.api = (...args) => {
      if (args[0] === "firewall-policy-set" && JSON.parse(args[1]).operation === "reorder-rules") window.reorderCalls++;
      return original(...args);
    };
  });
  await page.goto(url + "#firewall/forwarding");
  await page.goto(url + "#firewall/rules");
  await rows.nth(applied.length).waitFor();
  const expect = async (want, what) => {
    for (let i = 0; i < 50 && (await names()).join() !== want.join(); i++) await page.waitForTimeout(100);
    if ((await names()).join() !== want.join()) throw new Error(`${what}: order ${await names()}`);
  };
  const before = await names();
  const n = before.length, others = before.slice(0, -1);
  if (before[n - 1] !== "Drag test") throw new Error(`new rule not last: ${before}`);
  const grip = name => page.getByRole("button", { name: `Drag ${name} to reorder (or use the position box and arrows)` });
  const target = await rows.first().boundingBox();
  if (size === "phone") {
    // A touch drag: pointer events with pointerType "touch", as a finger sends them
    await grip("Drag test").scrollIntoViewIfNeeded();
    const box = await grip("Drag test").boundingBox();
    const first = await rows.first().boundingBox();
    await grip("Drag test").evaluate((el, { x, y0, y1 }) => {
      const send = (type, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7,
        pointerType: "touch", isPrimary: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
      send("pointerdown", y0);
      return new Promise(resolve => {
        let step = 0;
        const tick = () => {
          step++;
          send("pointermove", y0 + (y1 - y0) * Math.min(1, step / 8));
          if (step < 12) requestAnimationFrame(tick);
          else { send("pointerup", y1); resolve(); }
        };
        requestAnimationFrame(tick);
      });
    }, { x: box.x + box.width / 2, y0: box.y + box.height / 2, y1: first.y + 4 });
  } else {
    const box = await grip("Drag test").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, target.y + 4, { steps: 12 });
    await page.waitForTimeout(100);   // the drop line follows on the next frame
    if (!await rows.first().evaluate(row => row.classList.contains("drop-before"))) throw new Error("no drop indicator while dragging");
    await page.mouse.up();
  }
  await expect(["Drag test", ...others], `${size} drag to the top`);
  if (await page.evaluate(() => window.reorderCalls) !== 1) throw new Error(`a drop made ${await page.evaluate(() => window.reorderCalls)} reorder calls`);
  await rows.first().getByText("Pending apply", { exact: true }).waitFor();
  // Move to position, in one step, several times in a row without reloading
  const position = () => page.getByRole("spinbutton", { name: `Position of Drag test (1 to ${n})` });
  await position().fill(String(n));
  await position().press("Enter");
  await expect([...others, "Drag test"], `Move to position ${n}`);
  await position().fill("2");
  await position().press("Enter");
  await expect([others[0], "Drag test", ...others.slice(1)], "Move to position 2");
  await position().fill(String(n));
  await position().press("Enter");
  await expect([...others, "Drag test"], `Move back to position ${n}`);
  if (await page.evaluate(() => window.reorderCalls) !== 4) throw new Error("each Move to position must make exactly one staged call");
  // An out-of-range position is refused without a call
  await position().fill("99");
  await position().press("Enter");
  await page.waitForTimeout(200);
  await expect([...others, "Drag test"], "an out-of-range position");
  if (await page.evaluate(() => window.reorderCalls) !== 4) throw new Error("an out-of-range position was sent");
  // Reordering only stages: an applied rule moved down is pending, nothing more
  await page.getByRole("button", { name: `Move ${others[0]} down`, exact: true }).click();
  await expect([others[1], others[0], ...others.slice(2), "Drag test"], "the ↓ button");
  await rows.nth(1).getByText("Pending apply", { exact: true }).waitFor();
  if (await page.getByRole("dialog").count()) throw new Error("reordering opened a dialog");
  // Escape cancels a drag
  if (size !== "phone") {
    const box = await grip("Drag test").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, target.y + 4, { steps: 6 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForTimeout(200);
    await expect([others[1], others[0], ...others.slice(2), "Drag test"], "a cancelled drag");
  }
  await page.locator("#head-pending").click();
  await page.locator("#pending-discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await page.locator("#pending").waitFor({ state: "hidden" });
  await expect(applied, "Discard restores the applied order");
  await page.evaluate(() => { delete window.reorderCalls; });
}

// Firewall → App discovery: pick a network, see what would be announced, turn it on (pending);
// add, edit and delete a custom app; switch mDNS reflection off
async function checkDiscovery(page) {
  await page.goto(url + "#firewall/discovery");
  const toggle = page.getByRole("checkbox", { name: "Help apps find Jellyfin", exact: true });
  await toggle.waitFor();
  if (await toggle.isChecked()) throw new Error("discovery is on by default");
  await page.getByRole("checkbox", { name: "Help apps find Emby", exact: true }).waitFor();
  const card = page.locator(".discovery-card").filter({ hasText: "Help apps find Jellyfin" });
  await card.getByText("Pick a network above to see what it would announce.").waitFor();
  await card.getByRole("checkbox", { name: "Jellyfin on IoT", exact: true }).check();
  await card.getByText("Told to pluto, charon", { exact: true }).waitFor();
  await card.getByText("Because of rule “Allow Jellyfin”", { exact: true }).waitFor();
  await toggle.check();
  await card.getByText("Pending apply", { exact: true }).waitFor();

  // A custom app: refused on a port the router uses, then added, edited and deleted
  await page.getByRole("button", { name: "Add custom app", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New discovery app" });
  await form.getByLabel("Name", { exact: true }).fill("Media hub");
  await form.getByLabel("UDP port the app asks on").fill("5353");
  await form.getByLabel(/^Questions/).fill("Where is the hub?");
  await form.getByLabel("Server ports, in order").fill("8096 http");
  await form.getByRole("button", { name: "Add app", exact: true }).click();
  await form.getByRole("alert").getByText(/not one the router uses/).waitFor();
  await form.getByLabel("UDP port the app asks on").fill("9999");
  await form.getByRole("button", { name: "Add app", exact: true }).click();
  await form.waitFor({ state: "hidden" });
  const custom = page.locator(".discovery-card").filter({ hasText: "Help apps find Media hub" });
  await custom.getByText("Custom", { exact: true }).waitFor();
  await custom.getByText("Told to pluto, charon", { exact: false }).waitFor({ state: "detached" });
  await custom.getByRole("checkbox", { name: "Media hub on IoT", exact: true }).check();
  await custom.getByText("Told to pluto, charon", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Edit Media hub", exact: true }).click();
  const editForm = page.getByRole("dialog", { name: "Edit Media hub" });
  await editForm.getByLabel("Name", { exact: true }).fill("Media hub 2");
  await editForm.getByRole("button", { name: "Save app", exact: true }).click();
  const renamed = page.locator(".discovery-card").filter({ hasText: "Help apps find Media hub 2" });
  await renamed.waitFor();
  if (!await renamed.getByRole("checkbox", { name: "Media hub 2 on IoT", exact: true }).isChecked()) throw new Error("editing an app lost its networks");
  await page.getByRole("button", { name: "Delete Media hub 2", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete app", exact: true }).click();
  await renamed.waitFor({ state: "hidden" });

  // mDNS reflection: on by default, one switch turns it off (pending)
  const mdns = page.getByRole("checkbox", { name: "mDNS reflection", exact: true });
  if (!await mdns.isChecked()) throw new Error("mDNS reflection is off by default");
  await mdns.uncheck();
  await page.getByText("Off on every network. The ticks are kept for when you turn it back on.").waitFor();

  await page.locator("#head-pending").click();
  for (const change of ["Turn on Jellyfin discovery", "Turn off mDNS reflection"])
    await page.locator("#pending").getByText(change, { exact: true }).waitFor();
  await page.locator("#pending-discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await page.locator("#pending").waitFor({ state: "hidden" });
  await page.goto(url + "#firewall/rules");
  await page.goto(url + "#firewall/discovery");
  await toggle.waitFor();
  if (await toggle.isChecked() || !await mdns.isChecked()) throw new Error("discard left discovery changes behind");
}

async function checkFirewall(page, size) {
  const button = name => page.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true });
  const row = page.getByRole("row").filter({ hasText: "Allow pluto (IoT) → titan (Trusted)" });
  const ruleRow = page.getByRole("row").filter({ hasText: "Browser test service" });
  // Basic/Advanced is a two-button switch in the section bar
  const toggleMode = async () => {
    const on = await page.locator('#category-mode button[data-mode="advanced"]').getAttribute("aria-pressed") === "true";
    await page.locator(`#category-mode button[data-mode="${on ? "basic" : "advanced"}"]`).click();
  };
  // The full pending list opens from the header pill
  const openPending = async () => { if (await page.locator("#pending").isHidden()) await page.locator("#head-pending").click(); };
  const navigate = async tab => {
    await page.locator(`#${size === "phone" ? "bottom-tabs" : "tabs"} a[data-tab="${tab}"]`).click();
    await page.waitForURL(current => current.hash === "#" + tab);
  };
  await navigate("devices");
  const familyDevice = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Firewall for europa", exact: true }) });
  await familyDevice.waitFor();
  const managementDevice = page.getByRole("row").filter({ hasText: "Managed switch" });
  await managementDevice.waitFor();
  await toggleMode();
  await familyDevice.waitFor();
  await managementDevice.waitFor({ state: "hidden" });
  await navigate("networks");
  const managementNetwork = page.getByRole("row").filter({ hasText: "10.204.0.0/24" });
  await page.getByRole("row").filter({ hasText: "10.201.0.0/24" }).waitFor();
  await managementNetwork.waitFor({ state: "hidden" });
  await toggleMode();
  await managementNetwork.getByRole("button", { name: "Edit", exact: true }).click();
  const networkEditor = page.getByRole("dialog", { name: "Edit Mgmt" });
  await networkEditor.getByText("Filtering for unnamed devices", { exact: true }).waitFor({ state: "hidden" });
  await networkEditor.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("link", { name: "DNS & filtering", exact: true }).click();
  const profiles = page.locator("section").filter({ has: heading("DNS Profiles") });
  const defaultProfile = profiles.getByRole("row").filter({ has: page.getByRole("cell", { name: "Default", exact: true }) });
  await defaultProfile.getByRole("button", { name: "Edit", exact: true }).click();
  const profileEditor = page.getByRole("dialog", { name: "Edit DNS Profile" });
  await profileEditor.getByRole("checkbox", { name: "Manage filtering here" }).check();
  await profileEditor.getByRole("checkbox", { name: "Adult content" }).check();
  await profileEditor.getByLabel("Blocked service IDs").fill("tiktok, roblox");
  await profileEditor.getByRole("button", { name: "Save", exact: true }).click();
  await profiles.getByRole("row").filter({ hasText: "Shared AdGuard Home" }).getByText("Managed here").waitFor();
  await profiles.getByRole("row").filter({ hasText: "Shared AdGuard Home" }).getByRole("button", { name: "Edit", exact: true }).click();
  if (!await profileEditor.getByRole("checkbox", { name: "Adult content" }).isChecked())
    throw new Error("the Default DNS Profile did not retain its filtering settings");
  await profileEditor.getByRole("button", { name: "Cancel", exact: true }).click();
  await button("Add DNS Profile").click();
  const newProfile = page.getByRole("dialog", { name: "Add DNS Profile" });
  const profileId = newProfile.getByLabel("Profile ID");
  await profileId.fill("browser_dns");
  if (!await profileId.evaluate(input => input.validity.patternMismatch))
    throw new Error("DNS Profile ID validation accepted an underscore");
  await profileId.fill("browser-dns");
  if (!await profileId.evaluate(input => input.validity.valid))
    throw new Error("DNS Profile ID validation rejected a hyphen");
  await newProfile.getByLabel("Profile name").fill("Browser DNS");
  await newProfile.getByLabel("Resolver").selectOption("quad9");
  await newProfile.getByRole("checkbox", { name: "Adult content" }).waitFor({ state: "hidden" });
  await newProfile.getByRole("button", { name: "Save", exact: true }).click();
  await profiles.getByRole("row").filter({ hasText: "Browser DNS" }).getByText("Quad9", { exact: true }).waitFor();
  await navigate("devices");
  const dnsCell = (label, source) => familyDevice.locator('td[data-label="DNS"]').filter({ hasText: label }).filter({ hasText: source });
  const deviceGroups = familyDevice.locator('td[data-label="Groups"]');
  await dnsCell("Family", "Inherited").waitFor();
  for (const [tier, label, source] of [["default", "Default", "Device override"], ["", "Family", "Inherited"]]) {
    await familyDevice.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit europa" });
    const picker = editor.getByRole("combobox", { name: "DNS Profile", exact: true });
    await picker.getByRole("option", { name: "Browser DNS", exact: true }).waitFor({ state: "attached" });
    await picker.getByRole("option", { name: "Inherit from network (Family)", exact: true }).waitFor({ state: "attached" });
    const groups = editor.getByRole("group", { name: "Firewall groups" });
    await groups.getByText(/match all its members/).waitFor();
    const kids = groups.getByRole("checkbox", { name: "Kids", exact: true });
    if (tier === "default") await kids.check();
    else if (!await kids.isChecked()) throw new Error("the device editor did not retain the assigned firewall group");
    const direct = editor.getByRole("combobox", { name: "Direct DNS", exact: true });
    if (tier === "default") await direct.selectOption("block-encrypted");
    else {
      if (await direct.inputValue() !== "block-encrypted") throw new Error("Direct DNS policy was not retained");
      await direct.selectOption("inherit");
    }
    await editor.getByText(/Local DNS \(including home.arpa\) may stop working/).waitFor();
    await picker.selectOption(tier);
    if (await editor.locator('input[name="profile"]').count()) throw new Error("the device editor still offers a separate filtering profile");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    const cell = dnsCell(label, source);
    await cell.waitFor();
    await deviceGroups.getByText("Kids", { exact: true }).waitFor();
  }
  for (const [device, badge] of [["pluto", "Media"], ["titan", "Media server"]]) {
    const deviceRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: `Firewall for ${device}`, exact: true }) });
    await deviceRow.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("dialog", { name: `Edit ${device}` });
    if (await editor.getByRole("checkbox", { name: /media (device|client|server)/i }).count())
      throw new Error("the device editor still has legacy media toggles");
    await editor.getByRole("textbox", { name: "Notes", exact: true }).fill("Updated device notes");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await deviceRow.getByText("Updated device notes", { exact: true }).waitFor();
    await deviceRow.getByText(badge, { exact: true }).waitFor();
  }
  await openPending();
  await page.locator("#pending-discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await page.locator("#pending").waitFor({ state: "hidden" });
  await navigate("firewall");
  await heading("Rules").waitFor();
  const sections = page.getByRole("navigation", { name: "Firewall sections" });
  const verifySections = async expected => {
    const labels = await sections.getByRole("link").allTextContents();
    if (labels.join() !== expected.join()) throw new Error(`Firewall sub-tabs: ${labels.join(", ")}`);
  };
  const shared = ["Rules", "UPnP & Port Forwarding", "App discovery"];
  await verifySections(shared);   // Filtering lives under Networks now
  await page.goto(url + "#firewall/services");
  await page.waitForURL(current => current.hash === "#firewall/rules");
  const serviceCard = page.locator("#view section").filter({ has: heading("Apps & ports") });
  await serviceCard.getByRole("button", { name: "+ Add an app or port", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Sidebar test service");
  await page.getByLabel("Port or range", { exact: true }).fill("8090");
  await button("Save app or port").click();
  await serviceCard.getByRole("button", { name: "Edit Sidebar test service", exact: true }).click();
  await page.getByLabel("Port or range", { exact: true }).fill("8091");
  await button("Save app or port").click();
  await serviceCard.getByText("8091/tcp", { exact: true }).waitFor();
  await serviceCard.getByRole("button", { name: "Delete Sidebar test service", exact: true }).click();
  await button("Delete app or port").click();
  await serviceCard.getByText("Sidebar test service", { exact: true }).waitFor({ state: "hidden" });
  await sections.getByRole("link", { name: shared[1], exact: true }).click();
  await page.getByRole("columnheader", { name: "Device port" }).waitFor();
  await heading("Blocked").waitFor();
  await toggleMode();
  await page.getByRole("columnheader", { name: "Device port" }).waitFor({ state: "hidden" });
  if (!page.url().endsWith("#firewall/forwarding")) throw new Error("switching modes left the UPnP page");
  await page.getByRole("columnheader", { name: "Public port" }).waitFor();
  await button("Close").first().waitFor();
  await verifySections(shared);
  await heading("Port forwards").waitFor();
  await button("Add port forward").click();
  const forwardEditor = page.getByRole("dialog", { name: "New port forward" });
  await forwardEditor.getByLabel("Name", { exact: true }).fill("Browser test forward");
  await forwardEditor.getByLabel("Device", { exact: true }).selectOption("02:de:00:00:00:0a");
  await forwardEditor.getByLabel("Device port", { exact: true }).fill("7451");
  await forwardEditor.getByLabel("Public port (optional)", { exact: true }).fill("3074");
  await button("Save port forward").click();
  await page.getByText("Browser test forward", { exact: true }).waitFor();
  await page.locator("#head-apply").click();
  const conflict = page.getByRole("dialog", { name: "UPnP lease holds a public port" });
  await conflict.getByText(/UPnP lease UDP 3074/).waitFor();
  await conflict.getByRole("button", { name: "Close lease", exact: true }).click();
  await conflict.waitFor({ state: "hidden" });
  await button("Edit Browser test forward").click();
  const editForward = page.getByRole("dialog", { name: "Edit port forward" });
  await editForward.getByLabel("Public port (optional)", { exact: true }).fill("443");
  await button("Save port forward").click();
  await editForward.waitFor({ state: "hidden" });
  await page.getByText(/443\/tcp to 7451/).waitFor();
  await button("Disable Browser test forward").click();
  await button("Enable Browser test forward").waitFor();
  await toggleMode();
  const forwardRow = page.getByRole("row").filter({ hasText: "Browser test forward" });
  await forwardRow.getByRole("button", { name: "Enable Browser test forward" }).waitFor();
  await forwardRow.getByRole("button", { name: "Delete Browser test forward" }).click();
  await button("Delete port forward").click();
  await forwardRow.waitFor({ state: "hidden" });
  await toggleMode();
  await sections.getByRole("link", { name: "Rules", exact: true }).click();
  await heading("Add a rule").waitFor();
  await heading("What each device can reach").waitFor();
  const objectCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Address objects", exact: true }) });
  await button("Add address object").click();
  const newAddress = page.getByRole("dialog", { name: "New address object" });
  await newAddress.getByLabel("Name", { exact: true }).fill("VPN endpoints");
  await newAddress.getByLabel("IP addresses or CIDRs").fill("invalid");
  await button("Save address object").click();
  await newAddress.getByText(/Invalid IP address or CIDR/).waitFor();
  await newAddress.getByLabel("IP addresses or CIDRs").fill("203.0.113.10\n2001:db8::1");
  await button("Save address object").click();
  await objectCard.getByText("VPN endpoints", { exact: true }).waitFor();
  await button("Edit address VPN endpoints").click();
  const editAddress = page.getByRole("dialog", { name: "Edit address object" });
  await editAddress.getByLabel("Description (optional)").fill("Rotating endpoints");
  await button("Save address object").click();
  await objectCard.getByText("Rotating endpoints").waitFor();
  await button("Clone address VPN endpoints").click();
  await page.getByRole("dialog", { name: "New address object" }).getByLabel("Name", { exact: true }).fill("VPN copy");
  await button("Save address object").click();
  await objectCard.getByText("VPN copy", { exact: true }).waitFor();
  await button("Delete address VPN copy").click();
  await button("Delete address object").click();
  await objectCard.getByText("VPN copy", { exact: true }).waitFor({ state: "detached" });
  await page.getByLabel("To", { exact: true }).selectOption({ label: "Address object: VPN endpoints" });
  await page.getByLabel("To address scope").selectOption("wan");
  await page.getByLabel("To address scope").selectOption("*");
  await button("Delete address VPN endpoints").click();
  await button("Delete address object").click();
  await objectCard.getByText("VPN endpoints", { exact: true }).waitFor({ state: "detached" });
  await page.getByLabel("From", { exact: true }).selectOption("device:02:de:00:00:00:0a");
  await page.getByLabel("To", { exact: true }).selectOption("device:02:de:00:00:00:01");
  await page.locator(".firewall-preview").getByText(/can open connections to titan/).waitFor();
  await button("Block").click();
  await page.locator(".firewall-preview").getByText(/can't open connections to titan/).waitFor();
  await page.getByLabel("App or port", { exact: true }).selectOption("any");
  await button("Add rule").click();
  await page.getByText(/A destination device or group block requires IPv4-only networks/).waitFor();
  await page.getByLabel("To", { exact: true }).selectOption("router:");
  await page.locator(".firewall-preview").getByText(/can't open connections to Router/).waitFor();
  await page.getByLabel("To", { exact: true }).selectOption("device:02:de:00:00:00:01");
  await button("Allow").click();
  await button("+ Add an app or port").click();
  const serviceDialog = page.getByRole("dialog", { name: "New app or port" });
  await serviceDialog.getByLabel("Name").fill("Browser test service");
  await serviceDialog.getByLabel("Port or range").fill("8100-8000");
  await button("Save app or port").click();
  await serviceDialog.getByRole("alert").waitFor();
  await serviceDialog.getByLabel("Port or range").fill("8000-8100");
  await button("Save app or port").click();
  await page.getByLabel("App or port", { exact: true }).locator('option:checked').filter({ hasText: "Browser test service" }).waitFor({ state: "attached" });
  await button("Add rule").click();
  await openPending();
  await page.locator("#pending").getByText("Add app or port Browser test service", { exact: true }).waitFor();
  await toggleMode();
  if (!page.url().endsWith("#firewall/rules")) throw new Error("switching modes left the Rules page");
  await ruleRow.getByText("Pending apply", { exact: true }).waitFor();
  const moveButton = ruleRow.getByRole("button", { name: /^Move .* up$/ });
  await moveButton.focus();
  await moveButton.press("Enter");
  await page.locator(".firewall-advanced table tbody tr").nth(1).filter({ hasText: "Browser test service" }).waitFor();
  const groupList = page.locator(".firewall-group-list");
  const groupRow = name => groupList.getByRole("listitem").filter({ hasText: name });
  await groupRow("Kids").getByText(/Built-in/).waitFor();
  await button("Add firewall group").click();
  const newGroup = page.getByRole("dialog", { name: "New firewall group" });
  await newGroup.getByLabel("Name", { exact: true }).fill("Browser test group");
  await newGroup.getByRole("button", { name: "Save group" }).click();
  await groupRow("Browser test group").getByText(/0 devices/).waitFor();

  await navigate("devices");
  await familyDevice.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit europa" });
  await editor.getByRole("checkbox", { name: "Browser test group", exact: true }).check();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await navigate("firewall");
  await button("Edit group Browser test group").click();
  const editGroup = page.getByRole("dialog", { name: "Edit firewall group" });
  await editGroup.getByLabel("Name", { exact: true }).fill("Browser renamed group");
  await editGroup.getByRole("button", { name: "Save group" }).click();
  await groupRow("Browser renamed group").getByText(/1 device/).waitFor();
  await button("New rule").click();
  const newRule = page.getByRole("dialog", { name: "New firewall rule" });
  await newRule.getByLabel("Source", { exact: true }).selectOption("group");
  await newRule.getByRole("option", { name: "Browser renamed group", exact: true }).waitFor({ state: "attached" });
  await newRule.getByRole("button", { name: "Cancel", exact: true }).click();
  await button("Delete group Browser renamed group").click();
  await button("Delete group").click();
  await page.getByText(/remove the firewall group from its devices first: europa/i).waitFor();

  await navigate("devices");
  await familyDevice.getByRole("button", { name: "Edit", exact: true }).click();
  await editor.getByRole("checkbox", { name: "Browser renamed group", exact: true }).uncheck();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await deviceGroups.getByText("Browser renamed group", { exact: true }).waitFor({ state: "hidden" });
  await navigate("firewall");
  await button("Delete group Browser renamed group").click();
  await button("Delete group").click();
  await groupRow("Browser renamed group").waitFor({ state: "hidden" });
  if (await row.count() !== 1) throw new Error("the rule is missing its selected endpoints");
  await navigate("devices");
  await page.getByRole("link", { name: "Firewall for pluto", exact: true }).click();
  await heading("Outgoing").waitFor();
  await page.getByText(/Allow titan .*Browser test service/).waitFor();
  await page.goto(url + "#firewall/filtering");
  await heading("DNS Profiles").waitFor();
  if (!page.url().endsWith("#filtering")) throw new Error("the old Firewall Filtering link did not redirect");
  await toggleMode();
  await page.waitForURL(current => current.hash === "#networks");
  await page.goto(url + "#firewall/rules");
  await heading("Add a rule").waitFor();
  await toggleMode();
  await page.goto(url + "#upnp");
  await page.getByText("UPnP & NAT-PMP", { exact: true }).waitFor();
  if (!page.url().endsWith("#firewall/forwarding")) throw new Error("the old UPnP link did not redirect");
  await navigate("firewall");
  await page.locator("#head-apply").click();
  await button("Keep changes").click();
  await ruleRow.waitFor();
  await ruleRow.getByText("Pending apply", { exact: true }).waitFor({ state: "hidden" });
  await ruleRow.getByRole("button", { name: /^Delete / }).click();
  await button("Delete rule").click();
  await ruleRow.waitFor({ state: "hidden" });
  await openPending();
  await page.locator("#pending-discard").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await ruleRow.waitFor();
}

// System → Mutes, as a Flare's Mute button opens it (#mutes/<pattern ids>): the
// pattern is filled in, the new mute shows in the one table of all mutes (filter and
// search work), it's removed again, a default is switched off and on, severe lines
// aren't offered, and log text never becomes markup
async function checkMutes(page) {
  await page.goto(url + "#overview");
  await page.goto(url + "#mutes/2c7e5d90a4b13f66");
  const alert = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Mute this alert", exact: true }) });
  await alert.getByText(/dnsproxy: upstream https:\/\/dns\.example\.com/).first().waitFor();
  const message = alert.getByLabel(/^Message/);
  if (!(await message.inputValue()).startsWith("\\[error[]] dnsproxy: upstream")) throw new Error(`message not filled in: ${await message.inputValue()}`);
  if (await alert.getByLabel(/^Unit/).inputValue() !== "adguardhome-family\\.service") throw new Error("unit not filled in");
  await alert.getByRole("button", { name: "Mute…", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Mute", exact: true }).click();
  const all = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "All mutes", exact: true }) });
  const mine = all.locator("tbody tr").filter({ hasText: "dnsproxy: upstream" });
  await mine.waitFor();
  if (!await mine.getByText("Yours", { exact: true }).count()) throw new Error("new mute not marked as yours");
  if (await page.getByRole("heading", { name: "Mute this alert", exact: true }).count()) throw new Error("the filled-in card stayed after saving");
  if (!/#mutes$/.test(page.url())) throw new Error(`still on ${page.url()}`);
  // One table: defaults and yours; filter by source, then search
  const rows = all.locator("tbody tr");
  const total = await rows.count();
  if (total < 10) throw new Error(`only ${total} rows`);
  await all.getByLabel("Source").selectOption("yours");
  if (await rows.count() !== 1) throw new Error("source filter didn't narrow to yours");
  await all.getByLabel("Source").selectOption("all");
  await all.getByLabel("Search mutes").fill("avahi");
  if (await rows.count() !== 1 || !await rows.getByText("Default", { exact: true }).count()) throw new Error("search didn't find the avahi default");
  await all.locator('tr[data-mute="avahi"] td').filter({ hasText: /214×/ }).waitFor();
  await all.getByLabel("Search mutes").fill("");
  const recent = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Recent alerts", exact: true }) });
  await recent.getByText("Already muted by", { exact: false }).first().waitFor();
  await recent.getByText(/always alerts and can't be muted/).waitFor();
  await recent.getByText("kernel: usb #-#: device <b>not</b> accepting address #, error -#", { exact: true }).waitFor();
  const shadowCard = page.locator("#view section").filter({ has: page.getByRole("heading", { name: "Log AI shadow check", exact: true }) });
  await shadowCard.getByText("84%", { exact: true }).waitFor();
  await shadowCard.getByText(/network <i>errors<\/i> on the LAN/).waitFor();
  if (await page.locator("#view b, #view i").count()) throw new Error("log text rendered as HTML");
  await mine.getByRole("button", { name: /^Remove / }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await all.locator("tbody tr").filter({ hasText: "dnsproxy: upstream" }).waitFor({ state: "detached" });
  const avahi = all.getByRole("checkbox", { name: "Mute avahi", exact: true });
  await avahi.uncheck();
  await page.getByText("Default mute off", { exact: true }).waitFor();
  await page.goto(url + "#overview");
  await page.goto(url + "#mutes");
  if (await avahi.isChecked()) throw new Error("switching a default mute off didn't stick");
  await avahi.check();
}

async function run(engine, size) {
  const browser = await pw[engine].launch();
  const ctx = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 1 });
  // Cockpit serves a package page under this policy (no style-src: inline style
  // attributes are dropped, only CSSOM styles apply). The demo server sends none, so add it.
  await ctx.route("**/photosphere/index.html*", async route => {
    const r = await route.fetch();
    await route.fulfill({ response: r, headers: { ...r.headers(), "content-security-policy": COCKPIT_CSP } });
  });
  // Advanced mode on, so every tab is reachable
  await ctx.addInitScript(() => { try { localStorage.setItem("photosphere-advanced", "1"); } catch (e) { /* ignore */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(`pageerror: ${e.message}`));
  // WebKit under Cockpit's policy logs "Refused to apply a stylesheet" for a style Playwright
  // itself injects (once per page). Photosphere adds no stylesheets; its own inline-style
  // violations would read "Refused to apply inline style", and Firefox and Chromium run
  // under the same policy and still fail on any of those.
  const playwrightNoise = t => engine === "webkit" && t.startsWith("Refused to apply a stylesheet because its hash");
  page.on("console", m => { if (m.type() === "error" && !playwrightNoise(m.text())) errors.push(`console: ${m.text()}`); });
  const res = { engine, size, problems: [], pages: 0 };
  const fail = msg => res.problems.push(msg);

  await page.goto(url + "#overview", { waitUntil: "load" });
  await page.waitForSelector("#view .tile, #view .card", { timeout: 10000 }).catch(() => fail("overview never rendered"));
  const bar = await page.$eval("#bottom-tabs", el => getComputedStyle(el).display);
  const tabs = await page.$eval("#tabs", el => getComputedStyle(el).display);
  if (size === "phone") {
    if (bar === "none") fail("bottom tab bar hidden on a phone");
    if (tabs !== "none") fail("tab rows still shown on a phone");
    await page.locator('#bottom-tabs a[data-tab="devices"]').click().catch(e => fail(`can't use the bottom tab bar: ${e.message}`));
    await page.waitForFunction(() => location.hash === "#devices", null, { timeout: 3000 }).catch(() => fail("bottom tab bar didn't navigate"));
    await page.locator('#bottom-tabs a[data-tab="more"]').click();
    await page.getByRole("link", { name: "Activity & history", exact: true }).click()
      .catch(e => fail(`More doesn't list Activity & history: ${e.message}`));
    await page.waitForFunction(() => location.hash === "#history", null, { timeout: 3000 }).catch(() => fail("More didn't navigate"));
  } else {
    if (bar !== "none") fail("bottom tab bar shown on a desktop");
    if (tabs === "none") fail("tab rows hidden on a desktop");
  }
  // Header: the title must not collide with any tab or button
  const overlap = await page.evaluate(() => {
    const b = document.querySelector(".brand").getBoundingClientRect();
    return [...document.querySelectorAll("#tabs a, .head-tools button")].filter(e => e.offsetParent).some(e => {
      const r = e.getBoundingClientRect(); return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top; });
  });
  if (overlap) fail("header title overlaps the tabs");
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) fail("page scrolls sideways");

  // Remote access shows once the services list says it is on
  await page.waitForFunction(() => !document.querySelector('#tabs a[data-tab="remote"]').hidden, null, { timeout: 5000 }).catch(() => {});
  const categories = await page.$$eval("#tabs a", links => links.filter(a => !a.hidden).map(a => a.dataset.tab));
  if (categories.join() !== Object.keys(CATEGORIES).join()) fail(`tabs list ${categories.join(", ")}`);
  const all = Object.entries(CATEGORIES).flatMap(([category, sections]) => [category, ...sections].map(tab => ({ category, tab })));
  for (const { category, tab } of all) {
    const before = errors.length;
    await page.goto(`${url}#${tab}`);
    await page.waitForTimeout(900);
    const filled = await page.$eval("#view", el => el.firstElementChild?.children.length > 0 && !el.querySelector(".loading"));
    if (!filled) fail(`${tab}: nothing rendered`);
    if (await page.locator("#bottom-tabs a.active").getAttribute("data-tab") !== (MORE.includes(category) ? "more" : category) ||
        await page.locator("#tabs a.active").getAttribute("data-tab") !== category)
      fail(`${tab}: wrong category selected`);
    if (tab !== category && await page.locator('#category-sections [aria-current="page"]').getAttribute("href") !== "#" + tab)
      fail(`${tab}: wrong sub-tab selected`);
    if (await page.locator("#category-mode").isVisible() !== ADVANCED_CATEGORIES.includes(category))
      fail(`${tab}: unexpected visibility for the Basic/Advanced switch`);
    const heading = name => page.getByRole("heading", { name, exact: true });
    if (tab === "overview") {
      for (const title of ["Internet throughput", "Networks", "QoS & UPnP"]) {
        if (await heading(title).count()) fail(`overview repeats the ${title} page`);
      }
      const traffic = page.getByRole("link", { name: /^Live traffic/ });
      const ports = page.getByRole("link", { name: /open ports?/ });
      if (await traffic.getAttribute("href") !== "#traffic" || await ports.getAttribute("href") !== "#firewall/forwarding")
        fail("overview: traffic and UPnP status links point to the wrong pages");
    }
    if (tab === "advanced" && await heading("Backups").count()) fail("advanced duplicates the History Backups card");
    if (tab === "history") {
      const backups = page.locator("#view section").filter({ has: heading("Backups") });
      await backups.getByRole("button", { name: "Back up now", exact: true }).click();
      await page.getByText("Nothing changed since the last backup", { exact: true }).waitFor();
    }
    if (errors.length > before) fail(`${tab}: ${errors.slice(before).join(" | ")}`);
    // Wide content has to scroll inside its card, not stretch the page past a phone's screen
    if (size === "phone" && ["hardware", "services", "printing", "networks", "mutes"].includes(tab) && await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 ||
        [...document.querySelectorAll("#view section")].some(e => e.getBoundingClientRect().right > innerWidth + 1)))
      fail(`${tab}: wider than the screen`);
    if (tab === "filtering") {
      const tiers = page.locator("section").filter({ has: page.getByRole("heading", { name: "DNS Profiles", exact: true }) });
      const row = tiers.getByRole("row").filter({ has: page.getByRole("cell", { name: "Default", exact: true }) });
      const link = row.getByRole("link", { name: /Open AdGuard/ });
      if (await link.count() !== 1 || await link.getAttribute("href") !== "http://10.200.0.1:3000/") {
        fail("DNS & filtering: Default does not link to the shared AdGuard dashboard");
      }
    }
    // caret: "initial": Playwright otherwise injects a <style> to hide the caret, which
    // Cockpit's policy (no style-src) blocks in WebKit as a console error
    await page.screenshot({ path: path.join(outDir, `${engine}-${size}-${tab}.png`), fullPage: true, caret: "initial" });
    res.pages++;
  }
  page.setDefaultTimeout(10000);
  try {
    const mode = which => page.locator(`#category-mode button[data-mode="${which}"]`);
    if (await page.locator("#adv-btn").count()) fail("the gear button is back; Basic/Advanced lives in the section bar");
    await mode("basic").click();
    await page.waitForURL(current => current.hash === "#notifications");
    // Basic: System hides only the advanced pages
    const sysNav = page.getByRole("navigation", { name: "System sections" });
    for (const name of ["Mutes", "Log AI", "Updates", "Account & sign-in"]) await sysNav.getByRole("link", { name, exact: true }).waitFor();
    await sysNav.getByRole("link", { name: "Services", exact: true }).waitFor({ state: "detached" });
    if (await mode("basic").getAttribute("aria-pressed") !== "true" || await mode("advanced").getAttribute("aria-pressed") !== "false")
      fail("switching to Basic left the switch out of sync");
    await page.goto(url + "#notifications");
    await mode("advanced").click();
    await page.getByRole("navigation", { name: "System sections" }).getByRole("link", { name: "Services", exact: true }).waitFor();
    if (await mode("advanced").getAttribute("aria-pressed") !== "true") fail("switching to Advanced left the switch out of sync");
    await mode("basic").click();
    await page.goto(url + "#networks");
    await page.getByRole("navigation", { name: "Networks sections" }).getByRole("link", { name: "Internet & QoS", exact: true }).click();
    await page.waitForURL(current => current.hash === "#qos");
    await page.goto(url + "#services");
    await page.getByRole("heading", { name: "Advanced setting" }).waitFor();
    await mode("advanced").click();
    await page.getByRole("navigation", { name: "System sections" }).getByRole("link", { name: "Services", exact: true }).waitFor();
  } catch (error) { fail(`category navigation: ${error.message}`); }
  await checkPrinting(page).catch(error => fail(`printing: ${error.message}`));
  await checkFirewall(page, size).catch(error => fail(`firewall workflow: ${error.message}`));
  await checkRuleOrder(page, size).catch(error => fail(`firewall rule order: ${error.message}`));
  await checkDiscovery(page).catch(error => fail(`app discovery: ${error.message}`));
  await checkDeviceMakers(page).catch(error => fail(`device makers: ${error.message}`));
  await checkAethon(page).catch(error => fail(`Aethon survey: ${error.message}`));
  try {
    // Overview warns about failing AdGuard upstreams, and only then
    const overview = async () => { await page.goto(url + "#devices"); await page.goto(url + "#overview"); await page.locator(".tiles .tile").first().waitFor(); };
    await overview();
    await page.waitForTimeout(300);
    if (await page.locator("#dns-health").count()) fail("overview: DNS upstream warning with healthy upstreams");
    await page.evaluate(() => window.__solMock.setDnsUpstreamDown(true));
    await overview();
    await page.locator("#dns-health").getByText(/connection reset by peer/).waitFor();
    await page.evaluate(() => window.__solMock.setDnsUpstreamDown(false));
  } catch (error) { fail(`DNS upstream warning: ${error.message}`); }
  await page.goto(url + "#devices");
  await checkRebootNotice(page).catch(error => fail(`reboot notice: ${error.message}`));
  await checkNotifyTopics(page).catch(error => fail(`notification topics: ${error.message}`));
  await checkNotifyHistory(page).catch(error => fail(`notification history: ${error.message}`));
  await checkMovedCards(page).catch(error => fail(`moved cards: ${error.message}`));
  await checkOverviewUpdates(page).catch(error => fail(`overview updates card: ${error.message}`));
  await checkMutes(page).catch(error => fail(`mutes page: ${error.message}`));
  await checkSorting(page, size).catch(error => fail(`table sorting: ${error.message}`));
  await checkLogAiPrompt(page).catch(error => fail(`Log AI prompt: ${error.message}`));
  await checkLogAiDigestAndModels(page).catch(error => fail(`Log AI digest and models: ${error.message}`));
  await checkKeyUpgrade(page).catch(error => fail(`key upgrade wizard: ${error.message}`));
  await checkRestart(page, errors).catch(error => fail(`backend restart: ${error.message}`));
  const adminPage = await ctx.newPage();
  adminPage.setDefaultTimeout(10000);
  await checkAdminTailscale(adminPage, size).catch(error => fail(`Admin Tailscale: ${error.message}`));
  await adminPage.close();
  await checkReleaseUpgrade(page).catch(error => fail(`release upgrade: ${error.message}`));
  await checkUpdate(page).catch(error => fail(`update workflow: ${error.message}`));
  // Last: it leaves pending changes (the gate turned on), which hold back Install update
  await checkPasskeyName(page).catch(error => fail(`passkey sign-in name: ${error.message}`));
  if (errors.length) fail(`browser errors: ${errors.join(" | ")}`);
  await browser.close();
  return res;
}

(async () => {
  const results = [];
  for (const engine of list.split(",")) for (const size of Object.keys(SIZES)) {
    try { results.push(await run(engine, size)); }
    catch (e) { results.push({ engine, size, problems: [`couldn't run: ${e.message.split("\n")[0]}`], pages: 0 }); }
  }
  for (const r of results) console.log(`${r.problems.length ? "FAIL" : "ok  "} ${r.engine.padEnd(8)} ${r.size.padEnd(7)} ${r.pages} pages${r.problems.length ? "\n       - " + r.problems.join("\n       - ") : ""}`);
  process.exit(results.some(r => r.problems.length) ? 1 : 0);
})();
