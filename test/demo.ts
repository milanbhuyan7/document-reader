import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { fixtureAI, policyPdf } from "./fixtures";

const output = resolve(process.argv[2] || "test-results/demo");
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(tmpdir(), "virallens-browser-"));
process.env.DATA_DIR = directory;
delete process.env.SECURE_COOKIES;
const { startWeb } = await import("../server/web");
const { closeStore } = await import("../server/store");
const server = await startWeb(fixtureAI, 0, false, "127.0.0.1");
if (!server.listening) await new Promise<void>(resolve => server.once("listening", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: output, size: { width: 1280, height: 720 } },
});
const page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", error => errors.push(error.message));
const caption = async (text: string, duration = 2000) => {
  await page.evaluate(text => {
    let label = document.getElementById("demo-caption");
    if (!label) {
      label = document.createElement("div");
      label.id = "demo-caption";
      label.style.cssText = "position:fixed;z-index:100;right:20px;bottom:14px;max-width:465px;padding:9px 14px;border-radius:8px;background:#193e30;color:white;font:600 14px/1.4 system-ui;box-shadow:0 3px 12px #1114;pointer-events:none";
      document.body.append(label);
    }
    label.textContent = text;
  }, text);
  await page.waitForTimeout(duration);
};
function file(cap: number) {
  return { name: "Atlas Travel Policy.pdf", mimeType: "application/pdf", buffer: policyPdf(cap) };
}
async function ask(question: string) {
  await page.getByRole("textbox", { name: "Ask a question" }).fill(question);
  await page.getByRole("button", { name: "Send question" }).click();
}

try {
  await page.goto(url);
  await page.getByRole("heading", { name: "Create your workspace" }).waitFor();
  await caption("ViralLens demo · deterministic test provider", 2600);
  await page.getByLabel("Email address").fill("reviewer@example.com");
  await page.getByLabel("Password").fill("demo-unique-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Upload document" }).waitFor();
  await page.screenshot({ path: join(output, "workspace.png") });

  const upload = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload document" }).click();
  await (await upload).setFiles(file(180));
  await page.getByText("Document added to your library.").waitFor();
  await page.getByText("How Atlas Travel Policy.pdf was indexed").click();
  await page.getByText("Build the search index").waitFor();
  await caption("Upload a PDF and see how its passages became searchable.", 3200);
  await page.getByText("How Atlas Travel Policy.pdf was indexed").click();

  await ask("What is the standard hotel cap?");
  await page.getByText("The maximum for a standard hotel is USD 180 per night.").waitFor();
  await page.getByText("How this answer was made").waitFor();
  await page.getByRole("button", { name: "Filter and rank" }).click();
  await page.getByText("S1 · Atlas Travel Policy.pdf · Page 2").click();
  await page.locator(".workflow-passage[open]").getByText("Matched keywords", { exact: true }).waitFor();
  await caption("See how search, generation, and quote checks produced this answer.", 3300);
  await page.getByRole("button", { name: /Atlas Travel Policy.pdf · p. 2/ }).click();
  await page.getByRole("dialog", { name: "Source excerpt" }).waitFor();
  assert.match(await page.locator("blockquote").innerText(), /Standard hotel.*USD 180/);
  await caption("Open the citation to check the verbatim table row.", 3400);
  await page.getByRole("button", { name: "Close source" }).click();

  await ask("What is the company's baggage allowance?");
  await page.getByText(/couldn’t find enough evidence/).waitFor();
  await caption("A question without supporting evidence gets an abstention.", 3000);

  await page.getByRole("button", { name: /Atlas Travel Policy.pdf PDF/ }).click();
  await page.getByRole("button", { name: "View document index" }).click();
  const index = page.getByRole("dialog", { name: "Document index" });
  await index.getByText(/Page 2 · 1 passage/).click();
  await index.getByText(/Standard hotel.*USD 180/).waitFor();
  await page.getByRole("button", { name: "Close index" }).click();
  const replacement = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Replace" }).click();
  await (await replacement).setFiles(file(210));
  await page.getByText("Current version replaced.").waitFor();
  await ask("What is the standard hotel cap?");
  await page.getByText("The maximum for a standard hotel is USD 210 per night.").waitFor();
  await caption("Replace the PDF. The same question now uses version 2.", 3400);

  await page.getByRole("button", { name: "Delete document", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete document" }).click();
  await page.getByText("Document and its indexed passages deleted. The conversation was cleared.").waitFor();
  assert.ok(await page.getByRole("textbox", { name: "Ask a question" }).isDisabled());
  await caption("Delete the file, its index, and the visible conversation.", 2400);
  const newUpload = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload document" }).click();
  await (await newUpload).setFiles({
    name: "Plant Policy.txt", mimeType: "text/plain", buffer: Buffer.from("Employees may adopt a workplace plant."),
  });
  await page.getByText("Document added to your library.").waitFor();
  await ask("What is the standard hotel cap?");
  await page.getByText(/couldn’t find enough evidence/).waitFor();
  assert.equal(await page.getByText(/USD 210/).count(), 0);
  await caption("Upload a different file. The deleted policy no longer answers questions.", 2800);
  assert.deepEqual(errors, []);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open library" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Create your workspace" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => {
    const defense = document.createElement("section");
    defense.style.cssText = "position:fixed;inset:0;z-index:200;background:#f5f3ee;color:#242820;display:grid;align-content:center;padding:70px 140px;font:22px/1.55 system-ui";
    defense.innerHTML = '<div style="color:#24513e;font-size:16px;font-weight:700;margin-bottom:18px">THE DECISION I’D DEFEND</div><h1 style="font:58px/1.05 Georgia;margin:0 0 24px;max-width:840px">Require verifiable evidence before showing an answer.</h1><p style="margin:0;max-width:830px">Every claim must point to a retrieved passage and quote it verbatim. A mismatched quote withholds the answer. That costs some usable answers, but it gives users a source they can actually check.</p><p style="margin-top:20px;color:#526356;font-size:17px">A matching quote can still be misinterpreted. The original passage is the check.</p>';
    document.body.append(defense);
  });
  await page.waitForTimeout(9000);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  const video = page.video();
  await context.close();
  if (video) await video.saveAs(join(output, "demo.webm"));
  await browser.close();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await closeStore();
  await rm(directory, { recursive: true, force: true });
  // Next's production custom server keeps internal timers around after close.
  process.exitCode ??= 0;
}

if (!process.exitCode) console.log("Browser demo verified and saved to", output);
process.exit(process.exitCode ?? 0);
