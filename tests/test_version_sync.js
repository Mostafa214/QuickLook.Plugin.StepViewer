'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function extractTag(xml, tagName) {
  const match = xml.match(new RegExp(`<${tagName}>\\s*([^<\\s]+)\\s*</${tagName}>`));
  return match ? match[1].trim() : null;
}

const csproj = fs.readFileSync(path.join(ROOT, 'QuickLook.Plugin.StepViewer.csproj'), 'utf8');
const metadata = fs.readFileSync(path.join(ROOT, 'QuickLook.Plugin.Metadata.config'), 'utf8');
const cadStore = fs.readFileSync(path.join(ROOT, 'src/web/core/cadStore.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
const viewerHtml = fs.readFileSync(path.join(ROOT, 'Assets/viewer.html'), 'utf8');

const csprojVersion = extractTag(csproj, 'Version');
const assemblyVersion = extractTag(csproj, 'AssemblyVersion');
const fileVersion = extractTag(csproj, 'FileVersion');
const metadataVersion = extractTag(metadata, 'Version');

const cadMatch = cadStore.match(/APP_CURRENT_VERSION\s*=\s*["']v?([^"']+)["']/);
const cadStoreVersion = cadMatch ? cadMatch[1].trim() : null;

assert.ok(csprojVersion, 'Expected <Version> in QuickLook.Plugin.StepViewer.csproj');
assert.ok(metadataVersion, 'Expected <Version> in QuickLook.Plugin.Metadata.config');
assert.ok(cadStoreVersion, 'Expected APP_CURRENT_VERSION in src/web/core/cadStore.js');

assert.strictEqual(metadataVersion, csprojVersion, `Metadata version (${metadataVersion}) !== .csproj version (${csprojVersion})`);
assert.strictEqual(cadStoreVersion, csprojVersion, `cadStore.js version (${cadStoreVersion}) !== .csproj version (${csprojVersion})`);
assert.strictEqual(pkg.version, csprojVersion, `package.json version (${pkg.version}) !== .csproj version (${csprojVersion})`);
assert.strictEqual(assemblyVersion, `${csprojVersion}.0`, `AssemblyVersion (${assemblyVersion}) !== ${csprojVersion}.0`);
assert.strictEqual(fileVersion, `${csprojVersion}.0`, `FileVersion (${fileVersion}) !== ${csprojVersion}.0`);

assert.ok(viewerHtml.includes(`(v${csprojVersion})`), `viewer.html analysis badge missing v${csprojVersion}`);
assert.ok(viewerHtml.includes(`id="hint-version-text" class="hud-pill-text">v${csprojVersion}</span>`), `viewer.html hint-version-text missing v${csprojVersion}`);

console.log(`PASS: All version sources synchronized at v${csprojVersion} (Assembly/File: ${assemblyVersion})`);
