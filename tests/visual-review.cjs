// Optional review of rendered styles and screenshots, using the desktop fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
module.exports=async function({page,output}){
  const checks=[];
  const original=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  const style=locator=>locator.evaluate(el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return {background:s.backgroundColor,color:s.color,shadow:s.boxShadow,radius:s.borderRadius,transform:s.transform,transition:s.transitionDuration,easing:s.transitionTimingFunction,border:s.borderTopWidth,width:r.width,height:r.height,disabled:el.disabled,hovered:el.matches(':hover'),documentFocused:document.hasFocus()};});
  const settle=async(locator,shadow)=>{let value;for(let i=0;i<30;i++){value=await style(locator);if(value.shadow.includes(shadow))return value;await page.waitForTimeout(100);}assert(value.shadow.includes(shadow),JSON.stringify(value));};
  const button=page.getByRole('button',{name:'添加知识块',exact:true});
  await page.mouse.move(5,5);await page.waitForTimeout(340);
  const normal=await style(button);
  assert.equal(normal.background,'rgb(224, 229, 236)');assert.equal(normal.radius,'12px');assert.equal(normal.border,'0px');assert.equal(normal.transition.split(', ')[0],'0.3s');assert(normal.easing.split(', ').every(v=>v==='ease-in-out'));assert(normal.shadow.includes('8px 8px 16px'));
  await button.hover();const hover=await settle(button,'4px 4px 8px');assert.equal(hover.transform,'none');assert.equal(hover.width,normal.width);
  await page.mouse.down();await page.waitForTimeout(340);const pressed=await style(button);assert(pressed.shadow.includes('inset'));assert.equal(pressed.transform,'none');
  await page.mouse.move(5,5);await page.mouse.up();checks.push('按钮保持原位，默认双影、悬停减浅、按下内凹，过渡300毫秒');
  await page.screenshot({path:path.join(output,'neumorphism-notes.png')});
  await page.getByRole('button',{name:'设置',exact:true}).click();const input=page.getByLabel('API 密钥',{exact:true});
  await page.locator('.modal-header h2').click();await page.waitForTimeout(340);const closed=await style(input);assert(closed.shadow.includes('6px 6px 12px'));await input.focus();await page.waitForTimeout(340);const focused=await style(input);assert(focused.shadow.includes('2px 2px 4px'));assert(focused.shadow.includes('inset'));checks.push('输入框从6像素内影减到2像素，键盘焦点可见');
  await page.screenshot({path:path.join(output,'neumorphism-settings.png')});await page.getByRole('button',{name:'关闭对话框',exact:true}).click();
  await page.locator('.knowledge-block').first().focus();await page.getByRole('button',{name:'编辑',exact:true}).click();await page.screenshot({path:path.join(output,'neumorphism-editor.png')});await page.getByRole('button',{name:'完成编辑',exact:true}).click();
  const widths=[];
  for(const width of [1440,960,390]){
    await page.setViewportSize({width,height:900});await page.waitForTimeout(340);
    const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));assert(size.document<=size.viewport,JSON.stringify(size));widths.push(size);
    await page.screenshot({path:path.join(output,'neumorphism-'+width+'.png'),fullPage:width===390});
  }
  checks.push('1440、960和390像素宽度无文档横向溢出');
  await page.setViewportSize(original);await page.emulateMedia({reducedMotion:'reduce'});assert((await style(button)).transition.split(', ').every(v=>v==='0s'));checks.push('减少动态效果时关闭过渡');await page.emulateMedia({reducedMotion:'no-preference'});
  const palette=await page.evaluate(()=>{const s=getComputedStyle(document.documentElement);return Object.fromEntries(['--ink','--muted','--blue','--green','--warn','--danger'].map(k=>[k,s.getPropertyValue(k).trim()]));});
  const lum=value=>{const hex=value.length===4?'#'+value.slice(1).split('').map(v=>v+v).join(''):value;const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
  const contrast=Object.fromEntries(Object.entries(palette).map(([key,color])=>{const ratio=(lum('#e0e5ec')+.05)/(lum(color)+.05);assert(ratio>=4.5,key+' contrast '+ratio);return [key,Number(ratio.toFixed(2))];}));checks.push('正文、辅助文字和状态文字与浅灰背景对比度均达到4.5:1');
  fs.writeFileSync(path.join(output,'visual-review.json'),JSON.stringify({checks,widths,contrast,button:{normal,hover,pressed},input:{normal:closed,focused}},null,2));
};
