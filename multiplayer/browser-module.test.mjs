import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const htmlPath = fileURLToPath(new URL("../Magical Athlete — aligned to Figma mockups.html", import.meta.url));
const html = await readFile(htmlPath, "utf8");

test("browser entry imports the shared rules engine as a module", () => {
  assert.match(html, /<script type="module">/);
  assert.match(html, /from "\.\/multiplayer\/engine\.mjs"/);
  assert.doesNotMatch(html, /class Engine\s*\{/);
});

test("browser entry JavaScript parses after removing its static import", () => {
  const startTag = '<script type="module">';
  const start = html.indexOf(startTag);
  const end = html.indexOf("</script>", start + startTag.length);
  assert.ok(start >= 0 && end > start, "main module script boundaries should exist");
  const source = html.slice(start + startTag.length, end);
  const withoutImports = source.replace(/^import\s+\{[^}]+\}\s+from\s+["'][^"']+["'];\s*$/m, "");
  assert.doesNotMatch(withoutImports, /^import\s/m);
  assert.doesNotThrow(() => new vm.Script(withoutImports));
});
