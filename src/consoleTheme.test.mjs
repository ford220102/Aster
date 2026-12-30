import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { baseTheme, shellThemeClass } from "./consoleTheme.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("console-blue is explicit and reversible without changing dark, light or malformed preferences", () => {
  for (const value of [undefined, null, "", false, "dark", "console", "../blue"]) {
    assert.equal(shellThemeClass(value), "aster-dark");
    assert.equal(baseTheme(value), "dark");
  }
  assert.equal(shellThemeClass("console-blue"), "aster-dark aster-console-blue");
  assert.equal(baseTheme("console-blue"), "dark");
  assert.equal(shellThemeClass("light"), "aster-light");
  assert.equal(baseTheme("light"), "light");
  assert.equal(shellThemeClass("dark"), "aster-dark");
});

test("Settings persists the explicit theme using existing controller choices; onboarding keeps two themes", () => {
  const ui = read("./components/AppearanceChoices.tsx");
  const settings = read("./views/Settings.tsx");
  const app = read("./App.tsx");
  const setup = read("./views/Setup.tsx");
  assert.match(ui, /appearanceThemes = \[\["dark", "Dark"\], \["light", "Light"\]\]/);
  assert.match(ui, /settingsAppearanceThemes = \[\.\.\.appearanceThemes, \["console-blue", "Blue"\]\]/);
  assert.match(ui, /t\("Console"\).*t\("Blue"\)/);
  assert.match(ui, /aria-pressed=\{theme === value\}/);
  assert.match(settings, /settingsAppearanceThemes\.map\(\(\[theme, label\]\).*setAsterTheme\(theme\)/);
  assert.match(settings, /next\?\.id\.split\(":"\)\[0\] === selected\.id\.split\(":"\)\[0\]/);
  assert.match(app, /shellThemeClass\(prefs\?\.theme\)/);
  assert.match(app, /baseTheme\(introTheme\)/);
  assert.match(setup, /useState\(baseTheme\(settings\?\.aster\?\.theme\)\)/);
  assert.match(setup, /const theme = baseTheme\(settings\?\.aster\?\.theme\)/);
  assert.match(setup, /appearanceThemes\.map/);
});

test("navy theme uses a visible blue ring and accessible text contrast on its solid surfaces", () => {
  const css = read("./design/tokens.css");
  const block = css.match(/\.aster-console-blue \{([^}]+)\}/)?.[1];
  assert.ok(block);
  const color = key => block.match(new RegExp(`--${key}: (#(?:[0-9a-f]{6}));`))?.[1];
  const luma = hex => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255)
    .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4)
    .reduce((sum,c,i) => sum+c*[.2126,.7152,.0722][i],0);
  const contrast = (a,b) => (Math.max(luma(a),luma(b))+.05)/(Math.min(luma(a),luma(b))+.05);
  for (const surface of ["ui-canvas","ui-surface-1","ui-surface-2","ui-surface-3"]) {
    for (const ink of ["ui-ink-1","ui-ink-2","ui-ink-3"]) assert.ok(contrast(color(ink),color(surface)) >= 4.5, `${ink} on ${surface}`);
    assert.ok(contrast(color("ui-focus-color"),color(surface)) >= 3, surface);
  }
  assert.match(block, /--focus: var\(--ui-focus\)/);
  assert.doesNotMatch(block, /(?:^|\n)\s*(?:display|position|width|height|transform|animation):/);
  assert.match(read("./styles.css"), /\.aster-console-blue \.bg-shade \{ --bg-scrim: 7 19 39; \}/);
  assert.match(read("./components/setup-extras.css"), /\.aster-settings-appearance \.setup-theme-options \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});
