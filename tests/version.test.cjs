const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
const notes=JSON.parse(fs.readFileSync(path.join(root,'desktop/release-notes.json'),'utf8'));

test('app version is strict MAJOR.MINOR.PATCH and synchronized',()=>{
  assert.match(pkg.version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(lock.version,pkg.version);
  assert.equal(lock.packages[''].version,pkg.version);
  assert.equal(notes.releases[0].version,pkg.version,'latest release note must match package.json');
  assert.equal(new Set(notes.releases.map(release=>release.version)).size,notes.releases.length,'release versions must be unique');
});
