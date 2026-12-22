/* Dependency-free PPTX and PDF writers. Preview exports contain whole-page images. */
(() => {
  const enc = new TextEncoder();
  const bytes = value => typeof value === 'string' ? enc.encode(value) : value;
  const join = parts => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let cursor = 0;
    for (const p of parts) { out.set(p, cursor); cursor += p.length; }
    return out;
  };
  const xml = value => String(value).replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]));
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc32 = data => { let crc = 0xffffffff; for (const b of data) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; };
  function zip(files) {
    const local = [], central = [];
    let offset = 0;
    for (const [name, value] of files) {
      const filename = bytes(name), data = bytes(value), crc = crc32(data);
      const header = new Uint8Array(30), h = new DataView(header.buffer);
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true);
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, filename.length, true);
      local.push(header, filename, data);
      const directory = new Uint8Array(46), d = new DataView(directory.buffer);
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x800, true);
      d.setUint32(16, crc, true); d.setUint32(20, data.length, true); d.setUint32(24, data.length, true); d.setUint16(28, filename.length, true); d.setUint32(42, offset, true);
      central.push(directory, filename); offset += header.length + filename.length + data.length;
    }
    const centralData = join(central), end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, centralData.length, true); e.setUint32(16, offset, true);
    return join([...local, centralData, end]);
  }
  const NS = 'http://schemas.openxmlformats.org';
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rels = entries => declaration + `<Relationships xmlns="${NS}/package/2006/relationships">${entries.map(([id, type, target]) => `<Relationship Id="${id}" Type="${NS}/officeDocument/2006/relationships/${type}" Target="${xml(target)}"/>`).join('')}</Relationships>`;
  const emptyTree = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
  function pptx(pages, title = '课件预览') {
    if (!pages.length || pages.length > 300) throw new Error('请选择 1 至 300 张预览页面。');
    const w = 12192000, h = Math.round(w * pages[0].height / pages[0].width);
    const files = [];
    let types = declaration + `<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>`;
    const overrides = [
      ['/ppt/presentation.xml', 'presentationml.presentation.main'], ['/ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster'],
      ['/ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout'], ['/ppt/theme/theme1.xml', 'theme'],
    ];
    for (const [name, type] of overrides) types += `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
    for (let i = 1; i <= pages.length; i++) types += `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`;
    types += '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
    files.push(['[Content_Types].xml', types], ['_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']])]);
    files.push(['docProps/core.xml', declaration + `<cp:coreProperties xmlns:cp="${NS}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}（整页图片预览版）</dc:title><dc:creator>课件下载器</dc:creator><dc:description>从网页可读取的预览图片生成，不是原始可编辑课件。</dc:description></cp:coreProperties>`]);
    // Root relationship uses the package namespace for core properties.
    files[1][1] = files[1][1].replace('</Relationships>', `<Relationship Id="rId2" Type="${NS}/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
    files.push(['ppt/presentation.xml', declaration + `<p:presentation xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships" xmlns:p="${NS}/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${pages.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${w}" cy="${h}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`]);
    files.push(['ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ...pages.map((_, i) => [`rId${i + 2}`, 'slide', `slides/slide${i + 1}.xml`])])]);
    const ns = `xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships" xmlns:p="${NS}/presentationml/2006/main"`;
    files.push(['ppt/slideMasters/slideMaster1.xml', declaration + `<p:sldMaster ${ns}><p:cSld><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`]);
    files.push(['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']])]);
    files.push(['ppt/slideLayouts/slideLayout1.xml', declaration + `<p:sldLayout ${ns} type="blank" preserve="1"><p:cSld name="空白"><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`]);
    files.push(['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])]);
    const colors = [['dk1','000000'],['lt1','FFFFFF'],['dk2','243047'],['lt2','F4F6FA'],['accent1','496BE8'],['accent2','56A388'],['accent3','CC9251'],['accent4','9574B5'],['accent5','55A5CB'],['accent6','DA7373'],['hlink','0563C1'],['folHlink','954F72']];
    files.push(['ppt/theme/theme1.xml', declaration + `<a:theme xmlns:a="${NS}/drawingml/2006/main" name="课件"><a:themeElements><a:clrScheme name="课件">${colors.map(([key,c])=>`<a:${key}><a:srgbClr val="${c}"/></a:${key}>`).join('')}</a:clrScheme><a:fontScheme name="课件"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="课件"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`]);
    pages.forEach((page, index) => {
      const i = index + 1;
      const scale = Math.min(w / page.width, h / page.height), cw = Math.round(page.width * scale), ch = Math.round(page.height * scale);
      files.push([`ppt/slides/slide${i}.xml`, declaration + `<p:sld ${ns}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${emptyTree}<p:pic><p:nvPicPr><p:cNvPr id="2" name="预览第${i}页" descr="整页图片"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round((w-cw)/2)}" y="${Math.round((h-ch)/2)}"/><a:ext cx="${cw}" cy="${ch}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`]);
      files.push([`ppt/slides/_rels/slide${i}.xml.rels`, rels([['rId1','image',`../media/image${i}.jpg`],['rId2','slideLayout','../slideLayouts/slideLayout1.xml']])]);
      files.push([`ppt/media/image${i}.jpg`, page.jpeg]);
    });
    return zip(files);
  }
  function pdf(pages) {
    if (!pages.length || pages.length > 300) throw new Error('请选择 1 至 300 张预览页面。');
    const objects = new Map();
    objects.set(1, bytes('<< /Type /Catalog /Pages 2 0 R >>'));
    objects.set(2, bytes(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_,i)=>`${3+i*3} 0 R`).join(' ')}] >>`));
    pages.forEach((page, i) => {
      const id = 3 + i * 3, w = 960, h = Math.round(w * page.height / page.width * 100) / 100;
      const stream = bytes(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`);
      objects.set(id, bytes(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id+2} 0 R >> >> /Contents ${id+1} 0 R >>`));
      objects.set(id+1, join([bytes(`<< /Length ${stream.length} >>\nstream\n`),stream,bytes('\nendstream')]));
      objects.set(id+2, join([bytes(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`),page.jpeg,bytes('\nendstream')]));
    });
    const parts = [bytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')], offsets = [0];
    let cursor = parts[0].length;
    for (const [id, content] of objects) {
      offsets[id] = cursor;
      const obj = join([bytes(`${id} 0 obj\n`),content,bytes('\nendobj\n')]);
      parts.push(obj); cursor += obj.length;
    }
    parts.push(bytes(`xref\n0 ${objects.size+1}\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.size+1} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`));
    return join(parts);
  }
  const formats = { pptx, pdf, zip };
  if (typeof module !== 'undefined') module.exports = formats;
  else globalThis.CourseFormats = formats;
})();
