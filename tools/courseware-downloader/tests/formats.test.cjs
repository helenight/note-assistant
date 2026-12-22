const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pptx, pdf, zip } = require('../extension/formats.js');
const collector = require('../extension/collector.js');
const artifact = path.resolve(__dirname, '../../../.test-artifacts/courseware-downloader');
fs.mkdirSync(artifact, { recursive: true });
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCwAAn/2Q==', 'base64');
const pages = [{ width: 960, height: 540, jpeg }, { width: 960, height: 540, jpeg }];
test('PPTX includes correct slide/image parts, slide size and preview disclaimer', () => {
  const data = pptx(pages, '免疫生理 <测试>');
  const text = Buffer.from(data).toString('utf8');
  assert.equal(Buffer.from(data).readUInt32LE(0), 0x04034b50);
  assert.ok(text.includes('ppt/slides/slide2.xml'));
  assert.ok(text.includes('ppt/media/image2.jpg'));
  assert.ok(text.includes('整页图片预览版'));
  assert.ok(text.includes('&lt;测试&gt;'));
  assert.ok(text.includes('cy="6858000"'));
  fs.writeFileSync(path.join(artifact, 'format-fixture.pptx'), data);
});
test('PDF contains exact page count and valid xref offsets', () => {
  const data = pdf(pages), text = Buffer.from(data).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('/Count 2'));
  const offset = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.equal(text.slice(offset, offset + 4), 'xref');
  for (const match of text.matchAll(/^(\d{10}) 00000 n $/gm)) {
    assert.match(text.slice(Number(match[1]), Number(match[1]) + 16), /^\d+ 0 obj/);
  }
  fs.writeFileSync(path.join(artifact, 'format-fixture.pdf'), data);
});
test('Empty or excessive preview pages are rejected', () => {
  assert.throws(() => pptx([])); assert.throws(() => pdf([])); assert.throws(() => pptx(Array(301).fill(pages[0])));
});
test('Unicode ZIP names retain UTF-8 flags', () => {
  const data = Buffer.from(zip([['使用说明.md', '测试']]));
  assert.equal(data.readUInt16LE(6), 0x800);
  assert.ok(data.toString('utf8').includes('使用说明.md'));
});
test('Page functions are exported independently for injection', () => {
  for (const name of ['inspectCoursePage','prepareCourseFile','courseFileProgress','releaseCourseFile','readPreviewImage']) assert.equal(typeof collector[name], 'function');
});
