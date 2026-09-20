import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseManifest, parseManifestJson } from '@openchamber/sdk/schemas';
import { inspectGuestPackage } from '/usr/local/lib/node_modules/@openchamber/web/server/lib/guests/catalog.js';

describe('ChamberVoice Extension Manifest', () => {
  test('package.json passes parseManifestJson', () => {
    const raw = fs.readFileSync('package.json', 'utf8');
    const result = parseManifestJson(raw);
    assert.equal(result.ok, true, `Parse failed: ${JSON.stringify(result)}`);
    assert.equal(result.version, '1.1.0');
    assert.equal(result.manifest.contributes.panel.id, 'chambervoice');
    assert.equal(result.manifest.contributes.panel.name, 'ChamberVoice');
    assert.equal(result.manifest.contributes.panel.icon, 'icon.svg');
    assert.equal(result.manifest.contributes.service?.entry, 'service/main.js');
    assert.equal(result.manifest.contributes.service?.runtime, 'host');
    assert.deepEqual(result.manifest.contributes.capabilities, ['sessions', 'prompt', 'files']);
  });

  test('OpenChamber inspectGuestPackage verifies built package on disk', async () => {
    const inspected = await inspectGuestPackage('.', { openchamberVersion: '1.24.2' });
    assert.equal(inspected.ok, true, `Package inspection failed: ${JSON.stringify(inspected)}`);
    assert.equal(inspected.guest.id, 'chambervoice');
    assert.equal(inspected.guest.entry, 'panel/index.html');
    assert.equal(inspected.guest.service.entry, 'service/main.js');
    assert.equal(inspected.guest.integration.name, 'Google Gemini');
  });
});
