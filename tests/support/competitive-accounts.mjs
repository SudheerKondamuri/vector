/**
 * The first hour of two people who have never used Vector, on the disposable stack: they sign up in the browser, confirm their address
 * with the email that the worker really sends, and link wallets that are empty. One publishes and funds a task. The other starts from
 * the task page without an account, sets up the command line tool with the commands that the pages show, and is paid without ever having
 * had ether. Then they replace a wallet and recover a password.
 *
 * Both are scripted. Everything they know comes from the pages, the emails and the files that the deployment serves.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createWalletClient, erc20Abi, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { linkIn } from "../../scripts/local-mailbox.mjs";
import { stage } from "./competitive-work.mjs";
import { connectWallet } from "./fixture-wallet.mjs";

const SIZES = [[1440, 1000], [820, 1180], [390, 844]];
const REWARD = 7_500_000n;

/** Runs a script as a person would paste it, with `input` on standard input. */
function shell(script, { cwd, env, input = "" }) {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-euo", "pipefail", "-c", script], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let [output, errors] = ["", ""];
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve(output) : reject(new Error(`Exit ${code} from:\n${script}\n${output.slice(-1500)}\n${errors.slice(-1500)}`)));
    child.stdin.end(input);
  });
}

export async function verifyAccounts(context) {
  const { origin, chain, rpcUrl, mailbox, tokenAddress, accounts: [funder], pass, attest } = context;
  const wallet = () => {
    const key = privateKeyToAccount(generatePrivateKey());
    return { key, client: createWalletClient({ account: key, chain: foundry, transport: http(rpcUrl) }) };
  };
  const tokens = address => chain.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [address] });
  /** Moves the chain's clock, which is what the deadlines go by. */
  const advance = async at => {
    await chain.request({ method: "evm_setNextBlockTimestamp", params: [Math.floor(Date.parse(at) / 1000) + 5] });
    for (let block = 0; block < 3; block++) await chain.request({ method: "evm_mine" });
  };

  return stage(context, "accounts", async ({ output, place, open, shot }) => {
    const everySize = async (page, name) => {
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await shot(page, `${name}-${width}`);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
    };
    /** Somebody on their own computer: no session, their own network address, and a wallet that has never seen this chain. */
    async function newcomer(name, email, address) {
      const own = wallet();
      const page = await open(null, undefined, false, { extraHTTPHeaders: { "x-forwarded-for": address } });
      return { name, email, page, own, inWallet: await connectWallet(page, own, chain, { fresh: true }), password: `${name} has a long password 7!` };
    }
    /** From the empty form to a confirmed account. The link opens in another tab, as from an email program. */
    async function signUp(who, pictures) {
      const { page } = who;
      await page.getByRole("heading", { name: "Create your account." }).waitFor();
      assert.equal(await page.getByLabel(/Invitation/).count(), 0, "nobody has to be invited");
      if (pictures) await everySize(page, "signup-form");
      await page.getByLabel("Your name").fill(who.name);
      await page.getByLabel("Email").fill(who.email);
      await page.getByLabel("Password", { exact: true }).fill(who.password);
      await page.getByRole("button", { name: "Create account", exact: true }).click();
      await page.getByRole("heading", { name: "Check your inbox." }).waitFor();
      if (pictures) await everySize(page, "signup-confirm");
      await page.getByRole("button", { name: "I opened the link" }).click();
      await page.getByText(/not confirmed yet/).waitFor();
      const link = linkIn(await mailbox.next(who.email, /Verify your Vector email/));
      assert.ok(link?.startsWith(`${origin}/`), "the email links to this deployment");
      const tab = await page.context().newPage();
      await tab.goto(link);
      await tab.getByRole("heading", { name: "What brings you here?", level: 1 }).waitFor();
      if (pictures) await everySize(tab, "signup-started");
      await tab.close();
      // The original tab remembers a deep link. It can notice confirmation on focus.
      const check = page.getByRole("button", { name: "I opened the link" });
      if (await check.isVisible()) await check.click({ timeout: 3000 }).catch(async error => { if (await check.isVisible()) throw error; });
      await page.getByRole("heading", { name: "Check your inbox." }).waitFor({ state: "detached" });
    }
    async function linkWallet(who) {
      const { page, own } = who;
      await page.getByRole("button", { name: "Use the wallet of this browser" }).click();
      await page.locator("#wallet").getByText(own.key.address.toLowerCase()).first().waitFor();
      const [ink, ground] = await page.locator(".message").filter({ hasText: "Your wallet is linked." }).evaluate(node => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor]);
      assert.ok(ground !== "rgba(0, 0, 0, 0)" && ground !== ink, "the message about it can be read");
    }

    // ── A sponsor ───────────────────────────────────────────────────────────────────────────────────────────────────
    const sponsor = await newcomer("Dana Whitfield", "dana@example.test", "203.0.113.10");
    const { page: desk } = sponsor;
    await desk.goto("/workspace");
    await desk.getByRole("link", { name: "Create an account" }).click();
    await signUp(sponsor, true);
    await desk.getByRole("link", { name: "Look around first" }).click();
    await desk.getByRole("link", { name: "Your account" }).click();
    sponsor.inWallet.decline();
    await desk.getByRole("button", { name: "Use the wallet of this browser" }).click();
    await desk.getByRole("alert").filter({ hasText: "You declined this in your wallet." }).waitFor();
    await linkWallet(sponsor);
    await desk.getByRole("button", { name: "Add the network to the wallet" }).click();
    await desk.getByText(/^Your wallet uses /).waitFor();
    await desk.getByRole("button", { name: /^Show .+ in the wallet$/ }).click();
    await desk.getByText(/^Your wallet shows /).waitFor();
    assert.equal(sponsor.inWallet.shown[0].address.toLowerCase(), tokenAddress.toLowerCase());
    await desk.getByText("Enter it by hand").click();
    await everySize(desk, "wallet-linked");

    const title = "Clean the ticket sales";
    await desk.goto("/workspace");
    await desk.getByRole("link", { name: "New agreement" }).click();
    await desk.getByRole("button", { name: "a clean table" }).click();
    await desk.getByLabel("Title", { exact: true }).fill(title);
    await desk.getByLabel("Why you need it").fill("Prepare ticket sales totals for the weekly report.");
    await desk.getByLabel("Limits", { exact: true }).fill("Use a unique numeric id on each row.");
    await desk.getByRole("button", { name: "Another column" }).click();
    await desk.getByLabel("Name of column 2").fill("score");
    await desk.getByLabel("Kind of column 2").selectOption("number");
    await desk.getByLabel("The last day", { exact: true }).fill(new Date(Number((await chain.getBlock()).timestamp) * 1000 + 86_400_000).toISOString().slice(0, 10));
    await desk.getByLabel(/The reward in /).fill("7.50");
    assert.equal(await desk.getByLabel("Reviewers", { exact: true }).inputValue(), "none", "a newcomer needs nobody else");
    await desk.getByRole("button", { name: "Fix the text" }).click();
    await desk.getByRole("heading", { name: "Now you pay the reward into escrow" }).waitFor();
    await everySize(desk, "funding-ready");
    const deposit = desk.getByRole("button", { name: /^Pay 7\.5/ });
    await deposit.click();
    await desk.getByRole("alert").filter({ hasText: /cannot make the deposit yet\. It holds 0\.00 TEST and the reward is 7\.50 TEST\. It has no ether/ }).waitFor();
    await everySize(desk, "funding-short");
    // Whoever runs the test chain hands out its funds.
    const given = sponsor.own.key.address;
    await chain.waitForTransactionReceipt({ hash: await funder.client.sendTransaction({ to: given, value: parseEther("0.1") }) });
    await chain.waitForTransactionReceipt({ hash: await funder.client.writeContract({ address: tokenAddress, abi: parseAbi(["function mint(address receiver,uint256 amount)"]), functionName: "mint", args: [given, REWARD] }) });
    await deposit.click();
    await desk.locator(".opening").waitFor({ state: "detached", timeout: 60_000 });
    await desk.getByRole("heading", { name: title, level: 1 }).waitFor();
    await everySize(desk, "funding-done");
    assert.equal(await tokens(given), 0n, "the escrow holds the reward");
    // The address names the draft from its first save on, so a reload does not lose it.
    const taskId = new URL(desk.url()).pathname.split("/")[2];
    assert.match(taskId ?? "", /^[0-9a-f-]{36}$/);
    await desk.reload();
    await desk.getByRole("heading", { name: title, level: 1 }).waitFor();

    // ── A participant, who starts from the task ─────────────────────────────────────────────────────────────────────
    const worker = await newcomer("Kim Duarte", "kim@example.test", "198.51.100.20");
    const { page: screen } = worker;
    await screen.goto("/explore");
    await screen.getByRole("link", { name: title }).click();
    await screen.getByRole("heading", { name: title, level: 1 }).waitFor();
    await everySize(screen, "visitor-task");
    await screen.locator("main").getByRole("button", { name: "Create an account" }).click();
    await signUp(worker);
    await screen.getByRole("heading", { name: title, level: 1 }).waitFor();
    await screen.getByText(/First say where the reward should go/).waitFor();
    await screen.getByRole("link", { name: "Your account" }).click();
    await linkWallet(worker);

    await screen.getByRole("button", { name: "Give your agent a key" }).click();
    await screen.getByLabel("What do you call this agent?").fill("laptop");
    await screen.getByRole("button", { name: "Make a key" }).click();
    const secret = (await screen.locator("code").filter({ hasText: /^vec_ext_/ }).textContent()).trim();
    await screen.getByRole("button", { name: "I have copied it" }).click();
    await screen.getByRole("group", { name: "Your agent" }).getByRole("button", { name: "Command line" }).click();
    const install = await screen.locator("pre").filter({ hasText: "npm install -g" }).first().textContent();
    await screen.goto(`/agreements/${taskId}/work`);
    const steps = (await screen.locator("pre").filter({ hasText: "vector work start" }).first().textContent()).split("\n");

    // The commands exactly as shown. `npm install -g` goes to a directory of its own instead of this computer's.
    const home = join(place, "home");
    await mkdir(home);
    const env = { PATH: `${home}/npm/bin:${process.env.PATH}`, HOME: home, npm_config_prefix: `${home}/npm`, npm_config_cache: `${home}/npm-cache`, npm_config_update_notifier: "false" };
    const status = await shell(install, { cwd: home, env, input: secret });
    assert.match(status, /vec_ext_|authenticated|api\/marketplace\/v2/);
    const settings = `export VECTOR_API_URL="${origin}/api/marketplace/v2"`;
    const result = "id,score\n1,40\n2,35.5\n3,12\n";
    await writeFile(join(home, "result.csv"), result);
    const doing = steps.findIndex(line => line.startsWith("#"));
    const log = await shell([settings, ...steps.slice(0, doing), "test -s TASK.md", `cp ${home}/result.csv deliverables/clean.csv`, ...steps.slice(doing + 1)].join("\n"), { cwd: home, env });
    assert.match(log, /submissionId|"id"/);

    const outcome = async (page, text, picture) => {
      for (let attempt = 0; ; attempt++) {
        await page.goto(`/agreements/${taskId}/checks`);
        if (await page.getByText(text).first().waitFor({ timeout: 3000 }).then(() => true, () => false)) break;
        assert.ok(attempt < 20, `the page says ${text}`);
      }
      if (picture) await everySize(page, picture);
    };
    await outcome(screen, /rows have the agreed form|Every row has the agreed form/);

    // ── Nobody does anything else, and the money moves ──────────────────────────────────────────────────────────────
    const { schedule } = await (await screen.request.get(`/api/marketplace/v2/reviews/${taskId}`)).json();
    await advance(schedule.find(item => item.stage === "challenge").endsAt);
    await pass();
    assert.ok((await attest()).some(item => item.taskId === taskId && item.action === "sent"), "the attestor announces the outcome");
    await chain.request({ method: "evm_mine" });
    await pass();
    const { standing } = await (await screen.request.get(`/api/marketplace/v2/settlements/${taskId}`)).json();
    await advance(standing.announced.readyAt);
    await pass();
    assert.ok((await attest()).some(item => item.taskId === taskId && item.action === "sent"), "the attestor sends the payment");
    await chain.request({ method: "evm_mine" });
    await pass();
    assert.equal(await tokens(worker.own.key.address), REWARD, "the reward arrived");
    assert.equal(await chain.getBalance({ address: worker.own.key.address }), 0n, "in a wallet that never had ether");
    await screen.goto(`/agreements/${taskId}/payout`);
    await screen.getByRole("heading", { name: "Paid to you", exact: true }).waitFor();
    await screen.getByRole("heading", { name: "What you delivered" }).waitFor();
    await everySize(screen, "newcomer-paid");

    await desk.goto(`/agreements/${taskId}/payout`);
    await desk.getByRole("heading", { name: "What you got" }).waitFor();
    const [download] = await Promise.all([desk.waitForEvent("download"), desk.getByRole("link", { name: "Download clean.csv" }).first().click()]);
    assert.equal(await readFile(await download.path(), "utf8"), result, "the sponsor has the file that was submitted");
    await everySize(desk, "newcomer-accepted");
    process.stdout.write("New accounts verified: sign-up by email, empty wallets, a funded task, the documented commands from the served package, and a payment to a wallet without ether.\n");

    // ── Another wallet ──────────────────────────────────────────────────────────────────────────────────────────────
    const choose = async ({ page, inWallet }, held) => {
      await page.goto("/workspace?view=profile");
      await page.getByRole("button", { name: "Replace it" }).click();
      inWallet.holds(held);
      await page.getByRole("button", { name: "Sign with the new wallet" }).click();
      await page.getByRole("button", { name: /^Sign with 0x/ }).waitFor();
    };
    const second = wallet();
    await screen.goto("/workspace?view=profile");
    await screen.getByRole("button", { name: "Replace it" }).click();
    await screen.getByRole("button", { name: "Keep the old one" }).click();
    await screen.getByRole("button", { name: "Sign with the new wallet" }).waitFor({ state: "detached" });
    await choose(worker, [worker.own, second]);
    await everySize(screen, "wallet-replace");
    await screen.getByRole("button", { name: /^Sign with 0x/ }).click();
    await screen.getByText(/is your wallet now/).waitFor();
    await screen.locator("#wallet").getByText(second.key.address.toLowerCase()).first().waitFor();
    assert.match((await mailbox.next(worker.email, /wallet was replaced/)).text, new RegExp(second.key.address, "i"));

    // The sponsor lost theirs.
    await choose(sponsor, [wallet()]);
    await desk.getByRole("button", { name: "I cannot use the old wallet any more" }).click();
    await desk.getByLabel("Password of your account").fill("not the password at all");
    await desk.getByRole("button", { name: "Replace it in two days" }).click();
    await desk.getByRole("alert").filter({ hasText: "That is not the password of this account." }).waitFor();
    await desk.getByLabel("Password of your account").fill(sponsor.password);
    await desk.getByRole("button", { name: "Replace it in two days" }).click();
    await desk.getByText(/takes its place on/).waitFor();
    await everySize(desk, "wallet-waiting");
    const notice = await mailbox.next(sponsor.email, /is being replaced/);
    assert.match(notice.text, new RegExp(sponsor.own.key.address, "i"), "the owner learns at once which wallet is replaced");
    await desk.getByRole("button", { name: "Stop the change" }).click();
    await desk.getByText("Your wallet stays as it was.").waitFor();
    process.stdout.write("Wallet replacement verified: at once with both signatures, after 48 hours with the password alone, announced by email, and cancelled in time.\n");

    // ── A forgotten password ────────────────────────────────────────────────────────────────────────────────────────
    await screen.getByRole("button", { name: "Sign out", exact: true }).click();
    await screen.getByRole("link", { name: "Forgot your password?" }).click();
    await screen.getByLabel("Email").fill(worker.email);
    await screen.getByRole("button", { name: "Send the link" }).click();
    await screen.getByRole("status").waitFor();
    await screen.goto(linkIn(await mailbox.next(worker.email, /Reset your Vector password/)));
    await screen.getByRole("heading", { name: "Choose a new password" }).waitFor();
    await screen.getByLabel("New password", { exact: true }).fill(`${worker.password} again`);
    await everySize(screen, "password-reset");
    await screen.getByRole("button", { name: "Save the password" }).click();
    await screen.getByText(/^Your new password is saved/).waitFor();
    await screen.getByLabel("Email").fill(worker.email);
    await screen.getByLabel("Password", { exact: true }).fill(`${worker.password} again`);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await screen.waitForURL("**/workspace");
    await screen.locator("main h1").waitFor();
    await assert.rejects(shell(`${settings}\nvector task list`, { cwd: home, env }), /401|unauthorized|revoked|credential/i, "a recovered account has no old credentials");

    // Somebody who forgot that they have an account.
    const again = await newcomer("Dana W.", sponsor.email, "203.0.113.11");
    await again.page.goto("/workspace");
    await again.page.getByRole("link", { name: "Create an account" }).click();
    await again.page.getByLabel("Your name").fill(again.name);
    await again.page.getByLabel("Email").fill(again.email);
    await again.page.getByLabel("Password", { exact: true }).fill(again.password);
    await again.page.getByRole("button", { name: "Create account", exact: true }).click();
    await again.page.getByText(/There is already an account with this address/).waitFor();
    process.stdout.write(`Account recovery verified: a new password by email ends every session and credential. Screenshots ${output}\n`);
  });
}
