'use strict';

const {MAX_TERMS}=require('./asr-vocabulary.cjs');
const CJK_RE=/[\u3400-\u9fff]/;
const CJK_G=/[\u3400-\u9fff]/g;
const LATIN_RE=/[A-Za-z\u0370-\u03ff]/;
const ALLOWED_RE=/^[\u3400-\u9fffA-Za-z\u0370-\u03ff0-9\s\-–—+/%°·•'’]+$/;
const REJECT_ZH_RE=/[的了吗呢吧啊呀哦嗯啦我你他她它们请谁怎这那哪把被使让沿很太真挺也都只就是该此为将]/;

const STOP_ZH=[
 '形成','具有','包括','进行','产生','导致','引起','可以','能够','通过','利用','需要','说明','表示',
 '例如','比如','如图','如表','所示','如下','下列','以下','以上','参见','详见','上述','我们','大家',
 '同学','老师','学生','本章','本节','本课','这个','那个','这些','那些','一个','一种','一些','许多',
 '很多','不同','相同','主要','重要','一般','通常','可能','应该','必须','以及','或者','但是','然而',
 '因此','所以','因为','如果','那么','虽然','并且','而且','不是','就是','也是','还有','没有','不能',
 '不会','有关','关于','对于','由于','为了','按照','根据','经过','随着','发现','证明','观察','讨论',
 '介绍','讲解','学习','掌握','理解','了解','注意','记住','考虑','判断','选择','填写','回答','思考',
 '阅读','打开','关闭','属于','含有','存在','发生','出现','完成','参与','开始','结束','称作','叫做',
 '称为','是指','指的是','定义为','又称','也称','简称','又叫','又称作','简称为','单位','自己','其他',
 '其它','如何','为什么','怎样','什么','哪里','那里','这里','已经','正在','将要','仍然','只是','非常',
 '十分','比较','较为','特别','尤其','当然','其实','确实','也许','大约','左右','上下','之间','之中',
 '之外','里面','外面','上面','下面','前面','后面','左边','右边','以后','以前','首先','然后','最后',
 '同时','目前','现在','今天','明天','昨天','储存','释放','吸收','分泌','排泄','消耗','维持','促进',
 '抑制','激活','提高','降低','增加','减少','改变','影响'
];

const GENERIC_ZH=new Set([
 '问题','方法','特点','意义','原因','结果','条件','方向','方式','部分','关系','变化','内容','知识',
 '概念','定义','例子','情况','时候','地方','方面','时间','空间','数量','程度','距离','面积','体积',
 '功能','性质','特征','类型','种类','水平','范围','状态','现象','实验','结论','目的','要求','步骤',
 '结构','过程','作用','物质','天气','句子','词语','重点','难点','考点','练习','作业','答案','解析',
 '提示','小结','总结','引言','前言','目录','正文','附录','课本','教材','课堂','课程','知识','能力',
 '学生','先生','教师','同学','大家','我们','你们','他们'
]);
const STOP_EN=new Set((
 'a an the and or but nor so yet for of in on at by to from with without within into onto over under '+
 'above below between among through during before after about against along across around as than per via '+
 'versus vs etc is are was were be been being am do does did done have has had having can could may might '+
 'must shall should will would not no yes ok if then else when where while which who whom whose what why '+
 'how all any both each every few many much more most some such other another same own only also very too '+
 'just up down out off again further once here there this that these those it its we our you your they them '+
 'their he him his she her i me my mine us ours yours theirs itself ourselves themselves figure fig table note '+
 'example examples question answer chapter section page slide student teacher class lesson unit part following '+
 'true false choose select fill blank read write listen speak look match complete discuss think remember '+
 'understand master learn study introduce describe explain show tell say said ask give take get go come see '+
 'find know want need try use used using make makes made form forms formed called call known name means mean '+
 'include includes including contain contains containing occur occurs produce produces produced cause causes '+
 'lead leads result results increase increases decrease decreases change changes different important main '+
 'major usually often generally sample sentence sentence however therefore thus because since although though '+
 'either neither whether also only very just'
).split(/\s+/).filter(Boolean));

const TERM_SUFFIX_RE=/(?:酶|膜|壁|网|器|体|质|素|酸|碱|盐|糖|脂|肽|链|环|基|键|核|物|性|度|率|量|能|级|区|层|腔|管|丝|泡|孔|裂|期|型|菌|生|解|泵|胺|蛋白|蛋白质|受体|通道|载体|离子|分子|原子|电子|细胞|组织|器官|系统|结构|过程|步骤|循环|代谢|途径|机制|作用|效应|功能|调节|表达|分裂|分化|遗传|变异|突变|免疫|基因|电位|运输|扩散|平衡|稳态|环境|种群|群落|呼吸|光合|合成|分解|氧化|还原|磷酸化|糖酵解|定律|定理|公式|方程|函数|曲线|模型|实验|原则|现象|规律|反应|阶段|时期|方法|技术|分析|检验|测定|计算|关系|分布|特征|性质|物质|能量|信息|信号|浓度|速度|温度|压力|效率|功率|电流|电压|电阻|磁场|电场|波动|频率|波长|折射|反射|激素|抗原|抗体|神经|纤维|突触|生态|进化|发育|凋亡|自噬|受精|胚胎|溶液|混合物|化合物|元素|单质|晶体|液体|气体|固体|电荷|电势|电动势|骨架)$/;
const TECH_LATIN_RE=/(?:ase|in|gen|ide|ite|ol|yl|ane|ene|yne|ium|oid|ism|ist|ic|al|ous|tion|sion|ment|ity|sis|osis|emia|pathy|cyte|blast|troph|zyme|yme|one|ate|ose|id)$/i;
const LATIN_TOKEN_RE=/[A-Za-z\u0370-\u03ff][A-Za-z0-9\u0370-\u03ff]*(?:[-–—][A-Za-z0-9\u0370-\u03ff]+)*/g;
function clean(value){
 let s=String(value==null?'':value)
  .replace(/[\u200B-\u200D\uFEFF]/g,'')
  .replace(/\s+/g,' ')
  .trim();
 s=s.replace(/^[\s"'“”‘’`·•,，.。;；:：、/\\|()（）\[\]【】<>《》\-–—]+/,'');
 s=s.replace(/[\s"'“”‘’`·•,，.。;；:：、/\\|()（）\[\]【】<>《》\-–—]+$/,'');
 return s;
}

function normalizeTerm(value){
 let s=clean(value);
 if(CJK_RE.test(s))s=s.replace(/\s*([\u3400-\u9fff])\s*/g,'$1');
 s=s.replace(/\s*([-–—])\s*/g,'$1').replace(/\s+/g,' ').trim();
 return s;
}

function looksTermLike(text){
 if(CJK_RE.test(text)&&LATIN_RE.test(text))return true;
 return TERM_SUFFIX_RE.test(text);
}

function isAbbrev(text){
 if(/\s/.test(text)||text.length<2||text.length>12)return false;
 const letters=text.replace(/[^A-Za-z]/g,'');
 if(letters.length<2)return false;
 if(/^[A-Z0-9+\-]+$/.test(text))return true;
 if(/^(?:[a-z]{1,4})?[A-Z]{2,}[A-Za-z0-9+\-]*$/.test(text))return true;
 if(/^[A-Z][a-z]?[A-Z][A-Za-z0-9+\-]*$/.test(text))return true;
 return false;
}

function validTerm(text){
 if(!text||text.length<2||text.length>40)return false;
 if(!ALLOWED_RE.test(text)||/^\d|(?:圆形|颜色|图中|示意|左侧|右侧|箭头|图片|识别|[红绿蓝黄黑白灰紫橙粉]色)|^(?:与|由|从|为|及|或|和|在|将|于|对|向)/.test(text))return false;
 if(CJK_RE.test(text)&&(text.length>12||/或|图例|图表|惠赠|图示|下图|上图|如下|部分|所示|左图|右图|两侧|下来|一端|一侧|博士|[到等时中]$/.test(text)))return false;
 const cjk=CJK_RE.test(text);
 const latin=LATIN_RE.test(text);
 if(!cjk&&!latin)return false;
 if(/^[-–—+/%°·•]/.test(text)||/[-–—+]{3,}/.test(text))return false;
 if(/^(.)\1+$/.test(text)||/(.)\1{2,}/.test(text))return false;
 if(cjk){
  if(/\s/.test(text))return false;
  if(REJECT_ZH_RE.test(text))return false;
  if(/[0-9]+(?:\s*[-–—~]\s*[0-9]+)?个/.test(text))return false;
  if(/^(?:如图|如表|见图|见表|图\s*\d|表\s*\d|第\s*\d|式\s*\d|注\s*\d|见\s*[图表]|参见|详见|例如|比如|如下|上述|下列|以下|以上|单位|约)/.test(text))return false;
  if(STOP_ZH.some(word=>text.includes(word)))return false;
  const cjkCount=(text.match(CJK_G)||[]).length;
  if(cjkCount<2&&!latin)return false;
  return true;
 }
 const low=text.toLowerCase();
 if(STOP_EN.has(low))return false;
 const words=text.split(' ');
 if(words.length>5)return false;
 if(words.some(word=>STOP_EN.has(word.toLowerCase())))return false;
 if(/^[A-Za-z\u0370-\u03ff]-?$/.test(text))return false;
 for(const word of words){
  const letters=word.replace(/[^A-Za-z]/g,'');
  if(letters.length<4)continue;
  if(letters===letters.toUpperCase()&&letters.length>=2)continue;
  if(/[a-z][A-Z]/.test(letters))continue;
  const vowels=(letters.match(/[aeiou]/gi)||[]).length;
  if(vowels===0)return false;
  if(letters.length>=6&&vowels/letters.length<0.25)return false;
 }
 return true;
}


// Keep source spelling and page anchors. A match in an OCR caption alone
// must not turn an ordinary word into a homophone correction.
function buildLessonTerms(refs,tables=[]){
 const pages=refs.filter(r=>r?.text&&r.id!=null).map(r=>({id:r.id,text:r.text,lower:r.text.toLowerCase()}));
 if(!pages.length)return [];
 const records=new Map();
 function add(raw,rank,defined=false){
  const text=normalizeTerm(raw);
  if(!validTerm(text)||GENERIC_ZH.has(text))return;
  const k=text.toLowerCase();
  if(!records.has(k))records.set(k,{text,rank,defined,links:new Set()});
  const rec=records.get(k);
  if(rank>rec.rank||(text===k&&rank===rec.rank))rec.text=text;
  rec.rank=Math.max(rec.rank,rank);
  rec.defined||=defined;
  return rec;
 }
 function pair(a,b){
  if(!a||!b||a===b||CJK_RE.test(a.text)===CJK_RE.test(b.text))return;
  a.links.add(b);b.links.add(a);
 }
 function chineseTail(value){
  return value.split(/是指|称为|叫做|简称|[的是及与和、，。；：:;,\s]/).at(-1);
 }
 for(const {text} of pages){
  // Extract from the printed labels, not generated figure descriptions.
  for(const line of new Set(text.split('\n'))){
   const value=line.trim().replace(/^[-*•·▪◦]\s*/,'');
   if(!value||/^(?:#{1,6}\s*(?:示意图|图片|表格)|图中|图示|图像|【图片)/.test(value))continue;
   const heading=value.match(/^#{1,6}\s+(.{2,40})$/);
   if(heading)add(heading[1],4);
   for(const m of value.matchAll(/([^（）()\n]{0,45})[（(]([^（）()\n]{2,60})[)）]/g)){
    const label=chineseTail(m[1].trim());
    const outside=add(label,3);
    for(const raw of m[2].split(/[,，;；、]/)){
     const inside=add(raw,4,true);
     if(outside&&inside&&(!CJK_RE.test(label)||looksTermLike(label)||label.length<=6)){
      pair(outside,inside);
      if(outside.links.size)add(label,4,true);
     }
    }
   }
   for(const [,term] of value.matchAll(/([\u3400-\u9fff]{2,12})(?=是指|定义为|指的是|[:：])/g)){
    const label=chineseTail(term);
    if(looksTermLike(label)||!value.includes('：')&&!value.includes(':'))add(label,4,true);
   }
   for(const [,term] of value.matchAll(/(?:称为|叫做|简称|又称)[“「]?([\u3400-\u9fff]{2,10})/g))add(term,4,true);
   for(const part of value.split(/[\s的了是和与及、，。；：:;,.（）()【】]+/)){
    if(part.length<=8&&TERM_SUFFIX_RE.test(part)&&CJK_RE.test(part))add(part,2);
   }
   for(const [word] of value.matchAll(LATIN_TOKEN_RE)){
    if(isAbbrev(word)||TECH_LATIN_RE.test(word)||/[a-z][A-Z]/.test(word))add(word,2);
   }
   for(const [phrase] of value.matchAll(/\b[A-Z][a-z]{2,}(?: [a-z]{3,}){1,3}\b/g))add(phrase,2);
  }
 }

 // A glossary supplies possible spellings, not evidence. Match whole Latin
 // words so that 'actin' is not sourced from a page containing only 'acting'.
 for(const table of tables)for(const row of table.terms||[table]){
  const zh=add(typeof row==='string'?row:row?.zh,4,true);
  for(const term of String(row?.term||'').split(/[,，;；]/))pair(zh,add(term,4,true));
 }
 const found=[];
 for(const rec of records.values()){
  const k=rec.text.toLowerCase();
  const ids=[];
  let count=0;
  for(const page of pages){
   let start=0;
   while((start=page.lower.indexOf(k,start))>=0){
    const end=start+k.length;
    if(!(/^[a-z0-9]/.test(k)&&/[a-z0-9]/.test(page.lower[start-1]||''))&&
       !(/[a-z0-9]$/.test(k)&&/[a-z0-9]/.test(page.lower[end]||''))){
     count++;
     if(!ids.includes(page.id))ids.push(page.id);
     if(count>=4)break;
    }
    start=end;
   }
   if(ids.length>=3)break;
  }
  if(!count||rec.rank===2&&count===1&&!isAbbrev(rec.text)&&!looksTermLike(rec.text)&&!rec.text.includes(' '))continue;
  rec.sourceIds=ids;
  rec.weight=Math.min(5,rec.rank+Number(count>=2)+Number(ids.length>=3));
  found.push(rec);
 }
 found.sort((a,b)=>b.weight-a.weight||Number(b.defined)-Number(a.defined)||b.sourceIds.length-a.sourceIds.length||
   (a.text<b.text?-1:a.text>b.text?1:0));
 return found.slice(0,MAX_TERMS).map(({text,weight,sourceIds,links,defined})=>({
  text,weight,sourceIds,defined,aliases:[...links].filter(r=>r.sourceIds).map(r=>r.text).sort().slice(0,6)
 }));
}
module.exports={buildLessonTerms};
