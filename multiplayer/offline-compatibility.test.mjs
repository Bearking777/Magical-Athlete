import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const htmlPath = fileURLToPath(new URL("../Magical Athlete — aligned to Figma mockups.html", import.meta.url));
const html = await readFile(htmlPath, "utf8");

test("the original single-player cup remains the default game path", () => {
  assert.match(html, /async function playCup\(\)/);
  assert.match(html, /engine=new Engine\(hooks\)/);
  assert.match(html, /START THE DRAFT/);
  assert.match(html, /await new Promise\(r=>\$\("startbtn"\)\.onclick=/);
  assert.match(html, /new Engine\(hooks\)/);
});

test("offline play does not require multiplayer credentials or a host", () => {
  assert.match(html, /function multiplayerConfigReady\(\)/);
  assert.match(html, /const config=window\.MAGICAL_ATHLETE_MULTIPLAYER/);
  assert.match(html, /if\(!multiplayerConfigReady\(\)\)return/);
  assert.doesNotMatch(html, /SUPABASE_SECRET_KEY|SERVICE_ROLE_KEY|sb_secret_/i);
});

test("the online entry point is optional and appears only with secure host configuration", () => {
  assert.match(html, /typeof config\.url==="string" && \/\^wss:\\/\\//);
  assert.match(html, /typeof config\.getAccessToken==="function"/);
  assert.match(html, /multiplayerConfigReady\(\)\?'<button id="multiplayerbtn"/);
  assert.match(html, /if\(\$\("multiplayerbtn"\)\)\$\("multiplayerbtn"\)\.onclick=openMultiplayer/);
});

test("leaving multiplayer restores the original game overlay", () => {
  assert.match(html, /\$\("ma-multiplayer-root"\)\.style\.display="none"/);
  assert.match(html, /\$\("overlay"\)\.style\.display="flex"/);
});
