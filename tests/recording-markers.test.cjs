const {test}=require('node:test'),assert=require('node:assert/strict');
test('a manually linked page is retrieved even when unrelated reference documents fill the text limit',()=>{
  const {selectReferences}=require('../desktop/proofread.cjs');
  const refs=Array.from({length:25},(_,index)=>({id:'s'+index,materialId:'m'+index,location:'文件'+index,text:'细胞机制。'.repeat(300)}));
  refs.push({id:'linked-page',materialId:'slides',location:'课件.pdf / 第 5 页',text:'包含要核对的专业术语，原识别没有共同词。'});
  const selected=selectReferences([{text:'细胞机制',recordingMarkers:[{referenceMaterialId:'slides',referenceLocation:'课件.pdf / 第 5 页'}]}],refs);
  assert(selected.some(ref=>ref.id==='linked-page'));assert(selected.reduce((sum,ref)=>sum+ref.text.length,0)<=18000);
});