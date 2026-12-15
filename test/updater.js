'use strict';
// Update-check logic without Electron or the network.
const assert = require('node:assert/strict');
const { compareVersions, describeRelease } = require('../src/updater');

(async () => {
  // Version ordering
  assert.equal(compareVersions('0.3.2', '0.3.1'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.3.1', '0.4.0'), -1);

  const HASH = 'a'.repeat(64);
  const zipAsset = (extra = {}) => ({ name: 'VG-Builder-0.4.0-win-x64.zip', browser_download_url: 'https://example.invalid/z.zip', size: 158000000, ...extra });

  // GitHub's own asset digest is used first
  let d = await describeRelease({ tag_name: 'v0.4.0', html_url: 'https://github.com/x/y/releases/tag/v0.4.0', assets: [zipAsset({ digest: `sha256:${HASH}` })] }, 'x64');
  assert.equal(d.version, '0.4.0');
  assert.equal(d.asset.sha256, HASH);
  assert.equal(d.asset.size, 158000000);

  // A checksum line in the release notes
  d = await describeRelease({ tag_name: '0.4.0', body: `Fixes.\n\nSHA-256: ${HASH.toUpperCase()}`, assets: [zipAsset()] }, 'x64');
  assert.equal(d.asset.sha256, HASH, 'hash from notes, lower-cased');

  // No checksum anywhere: asset found but not verifiable
  d = await describeRelease({ tag_name: 'v0.4.0', body: 'Fixes.', assets: [zipAsset()] }, 'x64');
  assert.equal(d.asset.sha256, '');

  // Wrong architecture: no asset for this PC
  d = await describeRelease({ tag_name: 'v0.4.0', assets: [zipAsset({ digest: `sha256:${HASH}` })] }, 'arm64');
  assert.equal(d.asset, null);

  // A tag that isn't a version is rejected
  await assert.rejects(describeRelease({ tag_name: 'latest', assets: [] }, 'x64'), /no version number/);

  console.log('updater test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
