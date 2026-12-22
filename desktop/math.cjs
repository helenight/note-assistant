const katex=require('katex'),fs=require('node:fs'),path=require('node:path');
const options={trust:false,strict:'ignore',throwOnError:true,maxSize:5,maxExpand:500};
function mathml(latex){const html=katex.renderToString(latex,{...options,output:'mathml'}),match=html.match(/<math\b[\s\S]*?<\/math>/);if(!match)throw new Error('公式未生成 MathML');return match[0];}
let cachedStyle;
function style(){
  if(cachedStyle)return cachedStyle;const base=path.dirname(require.resolve('katex'));
  cachedStyle=fs.readFileSync(path.join(base,'katex.min.css'),'utf8').replace(/url\((?:"|')?(fonts\/[^)"']+)(?:"|')?\)/g,(_all,file)=>'url(data:font/'+(file.endsWith('.woff2')?'woff2':file.endsWith('.woff')?'woff':'ttf')+';base64,'+fs.readFileSync(path.join(base,file)).toString('base64')+')');
  return cachedStyle;
}
function decode(value){return value.replace(/&quot;/g,'"').replace(/&#x27;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');}
function renderedHtml(content){
  let found=false;
  const html=content.replace(/<span class="math-node" data-latex="([^"]*)" data-display="(true|false)">[\s\S]*?<\/span>/g,(full,encoded,display)=>{
    found=true;try{return katex.renderToString(decode(encoded),{...options,displayMode:display==='true',output:'html'});}catch{return full;}
  });
  if(!found)return html;
  const css='<style>'+style()+'.katex-display{overflow:visible}.katex{font-size:1.1em}</style>';
  return html.includes('</head>')?html.replace('</head>',()=>css+'</head>'):html.replace(/<body\b/,()=>css+'<body');
}
module.exports={mathml,renderedHtml};
