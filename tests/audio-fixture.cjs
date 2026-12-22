// MPEG-1 Layer III silence frames with an optional empty ID3v2 tag.
module.exports=function mp3({frames=100,vbr=false,id3=true}={}){
  const chunks=[];
  if(id3){const tag=Buffer.alloc(30);tag.write('ID3');tag[3]=4;tag[9]=20;chunks.push(tag);}
  const bitrates=vbr?[128,192,96]:[128];
  const indices={96:7,128:9,192:11};
  for(let i=0;i<frames;i++){const rate=bitrates[i%bitrates.length];const frame=Buffer.alloc(Math.floor(144000*rate/44100));frame.set([0xff,0xfb,indices[rate]<<4,0]);chunks.push(frame);}
  return Buffer.concat(chunks);
};
