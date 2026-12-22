const {test}=require('node:test'),assert=require('node:assert/strict');
const billing=require('../desktop/billing.cjs');
test('billing query encodes group and filter dimensions',()=>{
 const params=billing.billingParams({month:'2026-11',groupBy:'API_KEY_ID',apiKeyId:'key-1'});
 assert.equal(params.billMonth,'2026-11');
 assert.equal(JSON.parse(params.groupBy)[0].code,'API_KEY_ID');
 assert.equal(JSON.parse(params.filter).dimensions[0].values[0],'key-1');
 const query=billing.canonicalQuery(params);
 assert.match(query,/billMonth=2026-11/);
 assert.match(query,/groupBy=%5B%7B%22code%22%3A%22API_KEY_ID%22%7D%5D/);
});
test('ACS3 signature uses the signed headers and does not expose the secret',()=>{
 const {url,headers}=billing.signRequest({accessKeyId:'AKID',accessKeySecret:'SECRET',params:{billMonth:'2026-11','groupBy[0].code':'BASE_MODEL'}});
 assert.match(url,/^https:\/\/modelstudio\.cn-beijing\.aliyuncs\.com\/modelstudio\/billing\/overview\?/);
 assert.match(headers.authorization,/^ACS3-HMAC-SHA256 Credential=AKID,SignedHeaders=/);
 assert.match(headers.authorization,/Signature=[a-f0-9]{64}$/);
 assert(!JSON.stringify(headers).includes('SECRET'));
});
test('overview parses the Model Studio billing response',async()=>{
 const result=await billing.overview({accessKeyId:'AKID',accessKeySecret:'SECRET',month:'2026-11',groupBy:'BASE_MODEL',fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({success:true,data:{currency:'CNY',totalAmount:'37.7160633',pretaxAmount:'37.7160633',taxAmount:'0',groups:[{key:'deepseek-v4.1-flash-1017',name:'DeepSeek',amount:'36.8',percentage:'97.6'}]}})})});
 assert.equal(result.totalAmount,37.7160633);
 assert.equal(result.groups[0].name,'DeepSeek');
});
