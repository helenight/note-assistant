const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {rasterizeSlide}=require('../desktop/slide-raster.cjs');
const {runSlideVision}=require('../desktop/slide-vision.cjs');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','vector-raster-'+Date.now());

test('actual imported curves, axis arrows and Chinese labels survive local rasterization',async()=>{
 execFileSync(process.execPath,['scripts/python.cjs','tests/slide-vector-fixture.py',output],{cwd:root});
 const input=JSON.parse(fs.readFileSync(path.join(output,'vector.json'),'utf8'));
 const image=await rasterizeSlide(input);assert.match(image.dataUrl,/^data:image\/png;base64,/);
 const png=path.join(output,'vector-curves.png');fs.writeFileSync(png,Buffer.from(image.dataUrl.split(',')[1],'base64'));
 const pixels=JSON.parse(execFileSync(process.execPath,['scripts/python.cjs','-c',[
  'import sys,json','from PIL import Image','im=Image.open(sys.argv[1]).convert("RGB")',
  'red=sum(r>150 and r>g*1.7 and r>b*1.3 for r,g,b in im.getdata())',
  'black=sum(max(p)<100 for p in im.getdata())',
  'print(json.dumps(dict(width=im.width,height=im.height,red=red,black=black)))',
 ].join('\n'),png],{cwd:root,encoding:'utf8'}));
 assert.equal(pixels.width,2200);assert.equal(pixels.height,1650);assert(pixels.red>1000,JSON.stringify(pixels));assert(pixels.black>3000,JSON.stringify(pixels));
 assert.equal(input.warnings.length,0);console.log('VECTOR_RASTER',png,pixels);
});

test('the actual SVG is converted to PNG before the vision request, retaining local warnings and source text',async()=>{
 const input=JSON.parse(fs.readFileSync(path.join(output,'vector.json'),'utf8'));
 input.warnings=['待确认：一个复杂图形未还原'];let result,body;
 const quote={id:'j',snap:{slidePages:[{id:'s',page:'幻灯片 1',text:'膜电位随时间变化',images:[{id:'vector-page'}]}]},config:{endpoint:'https://example.test'},model:'fixture',maxTokens:8192};
 await runSlideVision({quote,common:'仅原资料',key:'fixture',usageCost:()=>.01,
  request:async(m,p)=>{if(m==='material.slide_images')return{images:[input]};if(m==='cloud.finish')result=p;},
  json:async(_u,o)=>{body=JSON.parse(o.body);return{choices:[{message:{content:JSON.stringify({figures:[{imageId:'vector-page',text:'红色曲线先上升，随后下降；横轴时间 ms，纵轴膜电位 mV。'}]})}}],usage:{prompt_tokens:100,completion_tokens:100}};}});
 const content=body.messages[1].content;assert.match(content.find(c=>c.type==='image_url').image_url.url,/^data:image\/png;base64,/);
 assert.match(content[0].text,/复杂图形未还原/);assert.match(result.result.segments[0].text,/红色曲线/);assert.match(result.result.segments[0].text,/待确认：一个复杂图形/);assert.match(result.result.segments[0].text,/膜电位随时间变化/);assert.equal(result.cost,.01);
});

test('portrait slides stay within the same raster size bound and ordinary images pass through',async()=>{
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="100" height="900"><path d="M10 20L90 880" stroke="black"/></svg>';
 const image=await rasterizeSlide({dataUrl:'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64')});
 const png=Buffer.from(image.dataUrl.split(',')[1],'base64');assert.equal(png.readUInt32BE(20),2200);assert(png.readUInt32BE(16)<250);
 const jpg={dataUrl:'data:image/jpeg;base64,AA=='};assert.equal(await rasterizeSlide(jpg),jpg);
});
