// Security helpers: vault path confinement, inbox-only never-overwrite writes, private-address blocking.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "brain-vault-")));
fs.mkdirSync(path.join(vault, "Projects"));
fs.writeFileSync(path.join(vault, "Projects", "a.md"), "# A\n");
fs.mkdirSync(path.join(vault, ".obsidian"));
fs.writeFileSync(path.join(vault, ".obsidian", "app.json"), "{}");
process.env.VAULT_DIR = vault;
process.env.INBOX_DIR = "10_Inbox";
process.env.TAVILY_KEYCHAIN = "0";
const L = await import("../lib.js");

test("safeVaultPath allows paths inside the vault", () => {
  assert.equal(L.safeVaultPath("Projects/a.md"), path.join(vault, "Projects", "a.md"));
  assert.equal(L.safeVaultPath(""), vault);
  assert.equal(L.safeVaultPath("/Projects/a.md"), path.join(vault, "Projects", "a.md")); // leading slash is vault-relative
});

test("safeVaultPath blocks traversal out of the vault", () => {
  assert.throws(() => L.safeVaultPath("../etc/passwd"), /outside the vault/);
  assert.throws(() => L.safeVaultPath("Projects/../../x"), /outside the vault/);
  assert.throws(() => L.safeVaultPath("Projects/../../" + path.basename(vault) + "-evil/x"), /outside the vault/);
});

test("safeVaultPath blocks hidden and internal folders", () => {
  assert.throws(() => L.safeVaultPath(".obsidian/app.json"), /off limits/);
  assert.throws(() => L.safeVaultPath("Projects/.git/config"), /off limits/);
  assert.throws(() => L.safeVaultPath(".env"), /off limits/);
});

test("safeVaultPath blocks symlinks that lead outside the vault", () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "brain-outside-"));
  fs.writeFileSync(path.join(outside, "secret.md"), "x");
  fs.symlinkSync(outside, path.join(vault, "link"));
  assert.throws(() => L.safeVaultPath("link/secret.md"), /outside the vault/);
});

test("saveInboxNote writes only into the inbox and never overwrites", () => {
  const first = L.saveInboxNote("Idea", "one");
  const second = L.saveInboxNote("Idea", "two");
  assert.equal(first, "Saved to 10_Inbox/Idea.md");
  assert.equal(second, "Saved to 10_Inbox/Idea 2.md");
  assert.match(fs.readFileSync(path.join(vault, "10_Inbox", "Idea.md"), "utf8"), /one$/);
  const sneaky = L.saveInboxNote("../../Projects/a", "evil");
  assert.match(sneaky, /^Saved to 10_Inbox\/[^/]+\.md$/);
  assert.equal(fs.readFileSync(path.join(vault, "Projects", "a.md"), "utf8"), "# A\n");
});

test("isPrivateAddress flags loopback, private, link-local, CGNAT and mapped addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "::", "fc00::1", "fd12::3", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "[::1]"]) {
    assert.equal(L.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"]) {
    assert.equal(L.isPrivateAddress(ip), false, ip);
  }
});

test("assertPublicUrl blocks local hosts, private IP literals and names that resolve privately", async () => {
  const pub = async () => [{ address: "93.184.215.14", family: 4 }];
  const priv = async () => [{ address: "93.184.215.14", family: 4 }, { address: "10.0.0.5", family: 4 }];
  for (const u of ["http://localhost:3000/", "http://127.0.0.1/", "http://[::1]/", "http://2130706433/", "http://0x7f.0.0.1/",
    "http://169.254.169.254/latest/meta-data/", "http://printer.local/", "http://[::ffff:127.0.0.1]/"]) {
    await assert.rejects(L.assertPublicUrl(u, pub), /blocked/, u);
  }
  await assert.rejects(L.assertPublicUrl("http://rebind.example.com/", priv), /blocked/);
  await assert.rejects(L.assertPublicUrl("file:///etc/passwd", pub), /Only http/);
  await assert.rejects(L.assertPublicUrl("ftp://example.com/", pub), /Only http/);
  const ok = await L.assertPublicUrl("https://example.com/page", pub);
  assert.equal(ok.hostname, "example.com");
});
