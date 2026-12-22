// Optional Model Studio billing synchronization.
//
// DashScope API keys can call models but cannot read the account bill. The
// billing API uses an Alibaba Cloud RAM AccessKey with read-only billing
// permission. Credentials are kept encrypted by the desktop process and are
// never returned to the renderer.
const crypto=require('node:crypto');

const ENDPOINT='https://modelstudio.cn-beijing.aliyuncs.com';
const PATH='/modelstudio/billing/overview';
const VERSION='2026-02-10';
const ACTION='GetBillingOverview';

function encode(value){
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%7E/g,'~');
}
function sha256(value){return crypto.createHash('sha256').update(value,'utf8').digest('hex');}
function hmac(key,value){return crypto.createHmac('sha256',key).update(value,'utf8').digest('hex');}
function canonicalQuery(params){
  return Object.keys(params).sort().map(key=>encode(key)+'='+encode(params[key])).join('&');
}
function signRequest({accessKeyId,accessKeySecret,params}){
  const date=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const headers={
    host:'modelstudio.cn-beijing.aliyuncs.com',
    'x-acs-action':ACTION,
    'x-acs-version':VERSION,
    'x-acs-date':date,
    'x-acs-signature-nonce':crypto.randomUUID(),
    'x-acs-content-sha256':sha256(''),
    'x-acs-region-id':'cn-beijing',
  };
  const canonicalHeaders=Object.keys(headers).sort().map(key=>key+':'+headers[key]).join('\n')+'\n';
  const signedHeaders=Object.keys(headers).sort().join(';');
  const query=canonicalQuery(params);
  const canonicalRequest=['GET',PATH,query,canonicalHeaders,signedHeaders,headers['x-acs-content-sha256']].join('\n');
  const stringToSign='ACS3-HMAC-SHA256\n'+sha256(canonicalRequest);
  const signature=hmac(accessKeySecret,stringToSign);
  headers.authorization='ACS3-HMAC-SHA256 Credential='+accessKeyId+',SignedHeaders='+signedHeaders+',Signature='+signature;
  return {url:ENDPOINT+PATH+'?'+query,headers};
}
function billingParams({month,groupBy='API_KEY_ID',apiKeyId=null,topNum=20}){
  const params={
    billMonth:month,
    groupBy:JSON.stringify([{code:groupBy}]),
    topNum:String(topNum),
    zeroFilter:'true',
    regionId:'cn-beijing',
    locale:'zh-CN',
  };
  if(apiKeyId){
    params.filter=JSON.stringify({dimensions:[{code:'API_KEY_ID',values:[apiKeyId],selectType:'IN'}]});
  }
  return params;
}
async function overview({accessKeyId,accessKeySecret,month,groupBy,apiKeyId,fetchImpl=fetch}){
  const params=billingParams({month,groupBy,apiKeyId});
  const signed=signRequest({accessKeyId,accessKeySecret,params});
  const response=await fetchImpl(signed.url,{method:'GET',headers:signed.headers,signal:AbortSignal.timeout(30000)});
  const text=await response.text();
  let body;
  try{body=JSON.parse(text);}catch{throw new Error('账单接口返回了无法解析的内容');}
  if(!response.ok||body.success===false){
    const detail=[body.code,body.message,body.requestId?'requestId='+body.requestId:''].filter(Boolean).join(' ');
    throw new Error('账单查询失败（HTTP '+response.status+'）'+(detail?': '+detail:'')+' '+text.slice(0,800));
  }
  const data=body.data||{};
  return {
    month,
    groupBy,
    currency:data.currency||'CNY',
    totalAmount:Number(data.totalAmount||0),
    pretaxAmount:Number(data.pretaxAmount||0),
    taxAmount:Number(data.taxAmount||0),
    groups:Array.isArray(data.groups)?data.groups.map(group=>({
      key:group.key??null,
      name:group.name||group.key||'未命名',
      amount:Number(group.amount||0),
      percentage:Number(group.percentage||0),
      articleCodes:Array.isArray(group.articleCodes)?group.articleCodes:[],
    })):[ ],
  };
}
async function sync({accessKeyId,accessKeySecret,month,apiKeyId,fetchImpl=fetch}){
  if(!accessKeyId||!accessKeySecret)throw new Error('请先填写只读账单 AccessKey');
  const byKey=await overview({accessKeyId,accessKeySecret,month,groupBy:'API_KEY_ID',apiKeyId,fetchImpl});
  let byModel=null;
  try{byModel=await overview({accessKeyId,accessKeySecret,month,groupBy:'BASE_MODEL',apiKeyId,fetchImpl});}catch{/* total remains usable */}
  return {month,currency:byKey.currency,totalAmount:byKey.totalAmount,pretaxAmount:byKey.pretaxAmount,taxAmount:byKey.taxAmount,byKey,byModel,fetchedAt:new Date().toISOString()};
}
module.exports={version:1,ENDPOINT,PATH,VERSION,ACTION,encode,canonicalQuery,signRequest,billingParams,overview,sync};
