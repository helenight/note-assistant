const fs=require('node:fs'),path=require('node:path');const {Readable}=require('node:stream');
async function audioResponse(filename,request){
  const {size}=await fs.promises.stat(filename);let start=0,end=size-1,status=200;const range=request.headers.get('range');
  if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);
    if(!match||!match[1]&&!match[2])return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
    if(match[1]){start=Number(match[1]);if(match[2])end=Math.min(Number(match[2]),end);}
    else start=Math.max(0,size-Number(match[2]));
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
    status=206;
  }
  const headers={'Content-Type':path.extname(filename).toLowerCase()==='.mp3'?'audio/mpeg':'audio/mp4','Content-Length':String(Math.max(0,end-start+1)),'Accept-Ranges':'bytes','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if(status===206)headers['Content-Range']=`bytes ${start}-${end}/${size}`;
  const body=request.method==='HEAD'||size===0?null:Readable.toWeb(fs.createReadStream(filename,{start,end}));
  return new Response(body,{status,headers});
}
module.exports={audioResponse};
