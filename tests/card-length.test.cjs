const {test}=require('node:test'),assert=require('node:assert/strict');
const lengths=require('../desktop/card-length.cjs');
test('short cards are not changed',()=>{
 const card={text:'核心结论。\n\n## 机制\n只有一句。'};
 const report=lengths.apply([card]);
 assert.equal(report,0);assert.equal(card.expandedDetails,undefined);
});
test('long prose is split at the hard body cap and kept in one card',()=>{
 const card={text:'核心结论。\n\n## 机制\n'+('步骤内容。'.repeat(200))+'\n\n## 例子\n'+('例子内容。'.repeat(80))};
 const report=lengths.apply([card]);
 assert.equal(report,1);
 assert.ok(lengths.visibleLength(card.text)<=1000);
 assert.ok(card.expandedDetails.includes('步骤内容'));
 assert.ok(card.expandedDetails.includes('例子内容'));
 assert.deepEqual(card.cardLength,{version:1,limit:1000,bodyChars:lengths.visibleLength(card.text),detailChars:lengths.visibleLength(card.expandedDetails)});
});
test('split preserves the first conclusion and original section order',()=>{
 const card={text:'先看结论。\n\n## 第一步\n第一步说明。\n\n## 第二步\n第二步说明。'};
 const split=lengths.splitCard(card.text,{limit:20});
 assert.ok(split.body.startsWith('先看结论。'));
 assert.ok(split.details.includes('第二步'));
});
test('cards with a table or flow are not auto-folded',()=>{
 const card={text:'核心。\n\n## 比较\n'+('说明。'.repeat(600))+'\n\n| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |',sections:[{heading:'比较',kind:'table'}]};
 assert.ok(lengths.visibleLength(card.text)>1000);
 const report=lengths.apply([card]);
 assert.equal(report,0);
 assert.equal(card.expandedDetails,undefined);
});
test('prose-only over 1000 characters is still foldable',()=>{
 const card={text:'核心。\n\n## 机制\n'+'步骤内容。'.repeat(300)};
 assert.equal(lengths.apply([card]),1);
 assert.ok(lengths.proseLength(card.text)<=1000);
});
test('proseLength excludes Markdown table rows',()=>{
 const text='核心。\n\n| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |';
 assert.equal(lengths.proseLength(text),lengths.visibleLength('核心。'));
});
test('a Markdown-only table is never folded even without structured sections',()=>{
 const card={text:'核心。\n\n## 比较\n'+('说明。'.repeat(600))+'\n\n| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |'};
 assert.equal(card.sections,undefined);
 assert.ok(lengths.visibleLength(card.text)>1000);
 assert.equal(lengths.hasMarkdownTable(card.text),true);
 assert.equal(lengths.apply([card]),0);
 assert.equal(card.expandedDetails,undefined);
 const split=lengths.splitCard(card.text);
 assert.equal(split.details,'');
 assert.equal(split.body,card.text);
});
test('a pipe header with a separator row is detected as a table',()=>{
 assert.equal(lengths.hasMarkdownTable('结论\n\n维度 | A | B\n--- | --- | ---\n场所 | 质 | 核'),true);
 assert.equal(lengths.hasMarkdownTable('普通段落，只有一句话。'),false);
});