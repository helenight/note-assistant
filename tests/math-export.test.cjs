const {test}=require('node:test'),assert=require('node:assert/strict');
const {mathml,renderedHtml}=require('../desktop/math.cjs');
test('MathML sent to Word is native math, without an HTML span wrapper',()=>{
  const source=mathml(String.raw`x_{1}^{2}+\frac{1}{2}`);assert(source.startsWith('<math '));assert(source.includes('<mfrac>'));assert(source.includes('<msubsup>'));assert(!source.includes('class="katex"'));
});
test('PDF formula HTML has embedded fonts and layout CSS even when input omits head',()=>{
  for(const head of ['', '<head></head>']){
    const output=renderedHtml('<html>'+head+'<body><span class="math-node" data-latex="x_1^2" data-display="false">$x_1^2$</span></body></html>');
    assert(output.includes('<style>'));assert(output.includes('data:font/woff2;base64,'));assert(output.includes('class="katex"'));assert(!output.includes('class="katex-mathml"'));assert(!output.includes('class="math-node"'));
  }
});
test('formula rendering refuses unknown commands and external resources; original survives invalid syntax',()=>{
  assert.throws(()=>mathml(String.raw`\unknown{a}`));const html=renderedHtml('<html><body><span class="math-node" data-latex="\\unknown{a}" data-display="false">待确认公式</span></body></html>');assert(html.includes('待确认公式'));
  const content=mathml(String.raw`\href{https://example.invalid}{a}`);assert(!content.includes('href="https://'));
});
