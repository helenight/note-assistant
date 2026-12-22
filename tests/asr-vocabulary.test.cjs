const {test}=require('node:test');
const assert=require('node:assert/strict');
const {build,aliases,clean,MAX_TERMS}=require('../desktop/asr-vocabulary.cjs');

test('hotwords keep Chinese and English halves and split aliases',()=>{
 const result=build([{terms:[{zh:'肌质网',term:'sarcoplasmic reticulum, SR'},{zh:'横管',term:'transverse tubule'}]}]);
 assert.equal(result.vocabulary['肌质网'],4);
 assert.equal(result.vocabulary['sarcoplasmic reticulum'],4);
 assert.equal(result.vocabulary['SR'],4);
 assert.equal(result.vocabulary['transverse tubule'],4);
 assert.equal(result.count,5);
});

test('hotwords drop duplicates, empty values and one-letter abbreviations',()=>{
 const result=build([{terms:[{zh:'动作电位',term:'action potential'}]},{terms:['动作电位','action potential','','A','-','x']}]);
 assert.equal(result.count,2);
 assert.deepEqual(Object.keys(result.vocabulary).sort(),['action potential','动作电位']);
 assert.deepEqual(aliases('alpha, beta; gamma'),['alpha','beta','gamma']);
 assert.equal(clean('  动作 电位  '),'动作 电位');
});

test('hotwords stop at the documented cap',()=>{
 const terms=Array.from({length:MAX_TERMS+50},(_,index)=>({zh:'术语'+index,term:'term'+index}));
 const result=build([{terms}]);
 assert.equal(result.count,MAX_TERMS);
 assert.equal(Object.keys(result.vocabulary).length,MAX_TERMS);
});

test('courseware terms rank ahead of textbook-only terms',()=>{
 const terms=[{zh:'无关术语',term:'irrelevant'},{zh:'横管',term:'transverse tubule'},{zh:'肌质网',term:'sarcoplasmic reticulum'}];
 const result=build([{terms}],{courseText:'本节讲横管和肌质网的结构'});
 assert.deepEqual(Object.keys(result.vocabulary).slice(0,2).sort(),['横管','肌质网'].sort());
 assert.equal(result.vocabulary['无关术语'],4);
});
