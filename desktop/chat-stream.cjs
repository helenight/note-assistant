// Decode OpenAI-compatible SSE without retrying a submitted request.
async function readChatStream(response,{onText=async()=>{},onThinking=async()=>{}}={}){
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',content='',usage,finishReason=null,done=false;
 async function line(value){if(!value.startsWith('data:'))return;const data=value.slice(5).trim();if(data==='[DONE]'){done=true;return;}if(!data)return;const chunk=JSON.parse(data);if(chunk.error)throw new Error('模型流返回错误');if(chunk.usage)usage=chunk.usage;const choice=chunk.choices?.[0];if(choice?.finish_reason)finishReason=choice.finish_reason;if(choice?.delta?.reasoning_content)await onThinking();if(typeof choice?.delta?.content==='string'){content+=choice.delta.content;if(content.length>8000000)throw new Error('模型返回内容过长');await onText(content.length);}}
 try{while(!done){const next=await reader.read();if(next.done)break;buffer+=decoder.decode(next.value,{stream:true});let i;while((i=buffer.indexOf('\n'))>=0){const value=buffer.slice(0,i).replace(/\r$/,'');buffer=buffer.slice(i+1);await line(value);}}
  buffer+=decoder.decode();if(buffer.trim())await line(buffer.replace(/\r$/,''));
  if(!done&&finishReason!=='stop'&&finishReason!=='length')throw new Error('模型流未完整返回');
  return {usage,choices:[{finish_reason:finishReason||'stop',message:{content}}]};
 }catch(error){error.partialContent=content;throw error;}finally{await reader.cancel().catch(()=>{});}
}
module.exports={readChatStream};
