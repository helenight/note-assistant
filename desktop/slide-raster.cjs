// Rasterize only the inert, locally generated SVG returned by slide_vector.
// resvg has no browser, script execution or automatic remote-resource fetch.
async function rasterizeSlide(image){
  if(!image.dataUrl?.startsWith('data:image/svg+xml;base64,'))return image;
  const svg=Buffer.from(image.dataUrl.split(',')[1],'base64');
  if(svg.length>24*1024*1024)throw new Error('本页图形过大，请使用同页 PDF');
  const root=svg.toString('utf8',0,512);
  const width=Number(/\bwidth="([\d.]+)"/.exec(root)?.[1]),height=Number(/\bheight="([\d.]+)"/.exec(root)?.[1]);
  if(!(width>0&&height>0&&width<=10000&&height<=10000))throw new Error('课件页面尺寸无效');
  const {renderAsync}=require('@resvg/resvg-js');
  const rendered=await renderAsync(svg,{background:'white',fitTo:{mode:width>=height?'width':'height',value:2200},font:{loadSystemFonts:true,defaultFontFamily:'Microsoft YaHei'},logLevel:'off'});
  if(!rendered.width||!rendered.height||rendered.width*rendered.height>16000000)throw new Error('本页图片尺寸过大');
  return {...image,dataUrl:'data:image/png;base64,'+rendered.asPng().toString('base64')};
}
module.exports={rasterizeSlide};
