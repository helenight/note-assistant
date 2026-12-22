"""Bounded DrawingML -> inert SVG for slide curves and connected diagrams.

Geometry is read from OOXML, never inferred from extracted text. SVG contains
only generated paths, text and decoded raster images, with no external links.
"""
import base64
import io
import math
from functools import lru_cache
from html import escape
from pathlib import Path
from lxml import etree

A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS = {'a': A}
EMU = 12700
VERSION = 5


def tag(node): return etree.QName(node).localname
def number(value):
    value = float(value)
    if not math.isfinite(value) or abs(value) > 1e10: raise ValueError('图形坐标超出处理范围')
    return value
def fmt(value): return f'{number(value):.5f}'.rstrip('0').rstrip('.') or '0'
def child(node, name): return next((x for x in node if tag(x) == name), None) if node is not None else None
def children(node, name):
    result=child(node,name)
    return list(result) if result is not None else []
def attr(node, key, default=0): return number(node.get(key, default)) if node is not None else default
def esc(value): return escape(str(value), quote=True)


def visible_layers(slide):
    """Back-to-front shape collections, excluding inherited placeholder prompts."""
    layers=[]
    layout=slide.slide_layout
    if slide._element.get('showMasterSp','1') not in {'0','false'}:
        if layout._element.get('showMasterSp','1') not in {'0','false'}:
            layers.append([shape for shape in layout.slide_master.shapes if not shape.is_placeholder])
        layers.append([shape for shape in layout.shapes if not shape.is_placeholder])
    layers.append(list(slide.shapes))
    return layers


@lru_cache(maxsize=1)
def presets():
    root = etree.parse(str(Path(__file__).parent/'assets'/'presetShapeDefinitions.xml'))
    return {tag(node): node for node in root.getroot()}


def evaluate(formula, values):
    tokens = formula.split()
    def get(value): return values[value] if value in values else number(value)
    op = tokens[0]; args = [get(x) for x in tokens[1:]]
    if op == 'val': return args[0]
    if op == '*/': return args[0]*args[1]/args[2] if args[2] else 0
    if op == '+-': return args[0]+args[1]-args[2]
    if op == '+/': return (args[0]+args[1])/args[2] if args[2] else 0
    if op == '?:': return args[1] if args[0] > 0 else args[2]
    if op == 'abs': return abs(args[0])
    if op == 'min': return min(args)
    if op == 'max': return max(args)
    if op == 'sqrt': return math.sqrt(max(0, args[0]))
    if op == 'mod': return math.sqrt(sum(x*x for x in args))
    if op == 'pin': return min(max(args[0], args[1]), args[2])
    if op == 'at2': return math.degrees(math.atan2(args[1], args[0]))*60000
    if op == 'cat2': return args[0]*math.cos(math.atan2(args[2], args[1]))
    if op == 'sat2': return args[0]*math.sin(math.atan2(args[2], args[1]))
    if op in {'sin', 'cos', 'tan'}: return args[0]*getattr(math, op)(math.radians(args[1]/60000))
    raise ValueError('不支持的图形公式')


def geometry(root, width, height, overrides=None):
    w, h = width, height
    values = dict(w=w, h=h, l=0, t=0, r=w, b=h, hc=w/2, vc=h/2, ss=min(w,h), ls=max(w,h))
    for base, value in [('w',w),('h',h),('ss',min(w,h))]:
        for divisor in [2,3,4,5,6,8,10,12,16,32]: values[base+'d'+str(divisor)] = value/divisor
    values.update(cd2=10800000, cd4=5400000, cd8=2700000)
    for mul in [3,5,7]: values[str(mul)+'cd8'] = mul*2700000
    values['3cd4'] = 16200000
    for group in ['avLst', 'gdLst']:
        for guide in children(root, group):
            name = guide.get('name'); formula = (overrides or {}).get(name, guide.get('fmla')) if group == 'avLst' else guide.get('fmla')
            values[name] = number(evaluate(formula, values))
    def get(value): return values[value] if value in values else number(value)
    paths=[]
    for path in children(root, 'pathLst'):
        sx=w/attr(path,'w',w) if attr(path,'w',w) else 1
        sy=h/attr(path,'h',h) if attr(path,'h',h) else 1
        commands=[]; x=y=0
        for command in path:
            name=tag(command)
            points=[(get(pt.get('x'))*sx,get(pt.get('y'))*sy) for pt in command if tag(pt)=='pt']
            if name in {'moveTo','lnTo','cubicBezTo','quadBezTo'}:
                commands.append({'moveTo':'M','lnTo':'L','cubicBezTo':'C','quadBezTo':'Q'}[name]+' '.join(fmt(v) for pt in points for v in pt))
                x,y=points[-1]
            elif name == 'close': commands.append('Z')
            elif name == 'arcTo':
                rx=abs(get(command.get('wR'))*sx);ry=abs(get(command.get('hR'))*sy)
                start=get(command.get('stAng'));sweep=get(command.get('swAng'))
                # DrawingML angles describe rays from an ellipse's centre.
                def offset(angle):
                    a=math.radians(angle/60000); theta=math.atan2(rx*math.sin(a),ry*math.cos(a))
                    return rx*math.cos(theta),ry*math.sin(theta)
                ox,oy=offset(start);cx=x-ox;cy=y-oy
                steps=max(1,math.ceil(abs(sweep)/10800000))
                for i in range(steps):
                    nx,ny=offset(start+sweep*(i+1)/steps);x=cx+nx;y=cy+ny
                    commands.append(f'A{fmt(rx)} {fmt(ry)} 0 0 {1 if sweep>0 else 0} {fmt(x)} {fmt(y)}')
            else: raise ValueError('不支持的图形路径：'+name)
        paths.append((' '.join(commands),path.get('fill')!='none',path.get('stroke','1')!='0'))
    return paths


def teaching_visual(shape):
    """Whether a DrawingML shape carries teaching geometry rather than a
    text box, bullet rule, border or other page decoration.

    Plain rectangles/rounded rectangles are not enough: almost every slide has
    one behind its title. They matter when a connector, arrow, curved path or
    non-rectangular diagram shape is present. This keeps text-only slides out
    of paid visual recognition without dropping actual diagrams.
    """
    root=shape._element; sp=child(root,'spPr')
    if tag(root)=='cxnSp': return True
    custom=child(sp,'custGeom')
    if custom is not None:
        nodes=list(custom.iter())
        if any(tag(node) in {'cubicBezTo','quadBezTo','arcTo'} for node in nodes): return True
        if len([node for node in nodes if tag(node) in {'lnTo','moveTo'}])>=4: return True
    preset=child(sp,'prstGeom')
    if preset is not None:
        name=preset.get('prst','')
        if name not in {'rect','roundRect'}: return True
    line=child(sp,'ln')
    if line is not None and (line.get('head') not in {None,'none'} or line.get('tail') not in {None,'none'}): return True
    return False


def vector_shapes(slide):
    """Teaching vectors only; ordinary text boxes and plain boxes are omitted."""
    result=[]
    def visit(shapes):
        for shape in shapes:
            if hasattr(shape,'shapes'): visit(shape.shapes); continue
            root=shape._element
            if tag(root) not in {'sp','cxnSp'}: continue
            nv=child(child(root,'nvSpPr'),'cNvSpPr')
            if nv is not None and nv.get('txBox') in {'1','true'}: continue
            if teaching_visual(shape): result.append(shape)
    for shapes in visible_layers(slide): visit(shapes)
    return result


class Renderer:
    def __init__(self, deck, slide):
        self.deck=deck;self.slide=slide;self.warnings=[];self.counter=0
        self.colors={'dk1':'000000','lt1':'FFFFFF','dk2':'1F497D','lt2':'EEECE1','accent1':'4F81BD','accent2':'C0504D','accent3':'9BBB59','accent4':'8064A2','accent5':'4BACC6','accent6':'F79646','hlink':'0000FF','folHlink':'800080'}
        for rel in slide.slide_layout.slide_master.part.rels.values():
            if not rel.is_external and rel.reltype.endswith('/theme'):
                theme=etree.fromstring(rel.target_part.blob)
                for color in theme.xpath('.//a:clrScheme/*',namespaces=NS):
                    if len(color): self.colors[tag(color)]=color[0].get('val',color[0].get('lastClr','000000'))
        self.colors.update(tx1=self.colors['dk1'],bg1=self.colors['lt1'],tx2=self.colors['dk2'],bg2=self.colors['lt2'])

    def warn(self, name, detail):
        message='待确认：'+name+'（'+detail+'）。'
        if message not in self.warnings: self.warnings.append(message)

    def color(self, node, default='#222222'):
        if node is None: return default
        node=next((x for x in node if tag(x).endswith('Clr')),node)
        kind=tag(node)
        if kind=='srgbClr': value=node.get('val','222222')
        elif kind=='schemeClr': value=self.colors.get(node.get('val'),'222222')
        elif kind=='sysClr': value=node.get('lastClr','222222')
        else: return default
        if len(value)!=6 or any(c not in '0123456789abcdefABCDEF' for c in value): return default
        rgb=[int(value[i:i+2],16) for i in [0,2,4]];alpha=1
        for mod in node:
            v=attr(mod,'val')/100000
            if tag(mod)=='alpha': alpha=v
            elif tag(mod)=='lumMod': rgb=[c*v for c in rgb]
            elif tag(mod)=='lumOff': rgb=[c+255*v for c in rgb]
            elif tag(mod)=='tint': rgb=[c+(255-c)*v for c in rgb]
            elif tag(mod)=='shade': rgb=[c*v for c in rgb]
        return 'rgba('+','.join(str(round(min(255,max(0,c)))) for c in rgb)+','+fmt(alpha)+')'

    def style(self, root, sp):
        style=child(root,'style'); fillref=child(style,'fillRef'); lineref=child(style,'lnRef')
        fill=self.color(fillref,'none') if fillref is not None and fillref.get('idx')!='0' else 'none'
        if child(sp,'noFill') is not None: fill='none'
        if child(sp,'solidFill') is not None: fill=self.color(child(sp,'solidFill'))
        line=child(sp,'ln'); stroke=self.color(lineref,'none') if lineref is not None and lineref.get('idx')!='0' else 'none'
        if line is not None:
            if child(line,'noFill') is not None: stroke='none'
            elif child(line,'solidFill') is not None: stroke=self.color(child(line,'solidFill'))
            elif stroke=='none': stroke='#222222'
        width=attr(line,'w',12700)/EMU
        return fill,stroke,max(.2,width),line

    def text(self, shape, width, height):
        if not shape.has_text_frame: return ''
        frame=shape.text_frame;body=frame._txBody.bodyPr
        left=attr(body,'lIns',91440)/EMU;right=attr(body,'rIns',91440)/EMU
        y=attr(body,'tIns',45720)/EMU;lines=[]
        for p in frame.paragraphs:
            ppr=p._p.pPr;default=child(ppr,'defRPr');end=child(p._p,'endParaRPr')
            base=attr(default,'sz',attr(end,'sz',1800))/100
            chunks=[];used=0;line=[]
            for element in p._p:
                if tag(element)=='br': chunks.append(line);line=[];used=0;continue
                if tag(element) not in {'r','fld'}: continue
                rpr=child(element,'rPr');size=attr(rpr,'sz',base*100)/100
                value=''.join(element.xpath('./a:t/text()'))
                for character in value:
                    advance=size*(1 if ord(character)>255 else .56)
                    if used+advance>max(1,width-left-right) and line: chunks.append(line);line=[];used=0
                    line.append((character,size,rpr));used+=advance
            chunks.append(line)
            for line in chunks:
                lineheight=max([item[1] for item in line] or [base])*1.22
                y+=lineheight
                align=ppr.get('algn') if ppr is not None else 'l'
                x=width/2 if align=='ctr' else width-right if align=='r' else left
                anchor='middle' if align=='ctr' else 'end' if align=='r' else 'start'
                spans=[]
                for char,size,rpr in line:
                    baseline=attr(rpr,'baseline')/1000
                    inherited=self.color(child(default,'solidFill'),self.color(child(child(shape._element,'style'),'fontRef'),'#222222'))
                    color=self.color(child(rpr,'solidFill'),inherited)
                    bold=rpr is not None and rpr.get('b')=='1'
                    spans.append(f'<tspan font-size="{fmt(size)}" fill="{esc(color)}" font-weight="{700 if bold else 400}" baseline-shift="{fmt(baseline)}%">{esc(char)}</tspan>')
                lines.append(f'<text x="{fmt(x)}" y="{fmt(y)}" text-anchor="{anchor}" xml:space="preserve">'+''.join(spans)+'</text>')
        anchor=body.get('anchor','t')
        offset=max(0,(height-y)/2) if anchor=='ctr' else max(0,height-y-attr(body,'bIns',45720)/EMU) if anchor=='b' else 0
        return f'<g transform="translate(0 {fmt(offset)})">'+''.join(lines)+'</g>'

    def picture(self, shape, width, height):
        from PIL import Image, ImageOps
        blips=shape._element.xpath('.//a:blip')
        if not blips: return ''
        rid=blips[0].get('{'+R+'}embed')
        if not rid: raise ValueError('外链图片未嵌入原课件')
        blob=shape.part.related_part(rid).blob
        if len(blob)>64*1024*1024: raise ValueError('嵌入图片过大')
        with Image.open(io.BytesIO(blob)) as raw:
            if raw.width*raw.height>64_000_000: raise ValueError('嵌入图片像素过大')
            image=ImageOps.exif_transpose(raw).convert('RGBA')
            try:
                l,t,r,b=[float(getattr(shape,'crop_'+key,0)) for key in ['left','top','right','bottom']]
                box=(round(image.width*l),round(image.height*t),round(image.width*(1-r)),round(image.height*(1-b)))
                if box[2]<=box[0] or box[3]<=box[1]: raise ValueError('图片裁剪范围无效')
                cropped=image.crop(box)
                try:
                    cropped.thumbnail((2200,2200));out=io.BytesIO();cropped.save(out,format='PNG')
                finally: cropped.close()
            finally: image.close()
        return f'<image width="{fmt(width)}" height="{fmt(height)}" preserveAspectRatio="none" href="data:image/png;base64,{base64.b64encode(out.getvalue()).decode()}"/>'

    def shape(self, shape):
        root=shape._element;sp=child(root,'grpSpPr') if hasattr(shape,'shapes') else child(root,'spPr')
        xfrm=child(sp,'xfrm')
        if xfrm is None: xfrm=child(root,'xfrm')
        x=float(shape.left or 0)/EMU;y=float(shape.top or 0)/EMU
        w=float(shape.width or 0)/EMU;h=float(shape.height or 0)/EMU
        rotation=attr(xfrm,'rot')/60000
        flipx=-1 if xfrm is not None and xfrm.get('flipH') in {'1','true'} else 1
        flipy=-1 if xfrm is not None and xfrm.get('flipV') in {'1','true'} else 1
        transform=f'translate({fmt(x+w/2)} {fmt(y+h/2)}) rotate({fmt(rotation)}) scale({flipx} {flipy}) translate({fmt(-w/2)} {fmt(-h/2)})'
        if hasattr(shape,'shapes'):
            chOff=child(xfrm,'chOff');chExt=child(xfrm,'chExt')
            sx=w/(attr(chExt,'cx',w*EMU)/EMU) if attr(chExt,'cx',w*EMU) else 1
            sy=h/(attr(chExt,'cy',h*EMU)/EMU) if attr(chExt,'cy',h*EMU) else 1
            inner=f'scale({fmt(sx)} {fmt(sy)}) translate({fmt(-attr(chOff,"x")/EMU)} {fmt(-attr(chOff,"y")/EMU)})'
            return f'<g transform="{transform}"><g transform="{inner}">'+''.join(self.safe_shape(item) for item in shape.shapes)+'</g></g>'
        content=[]
        custom=child(sp,'custGeom');preset=child(sp,'prstGeom')
        if custom is not None or preset is not None or tag(root)=='cxnSp':
            geom=custom if custom is not None else presets().get(preset.get('prst') if preset is not None else 'line')
            if geom is None: raise ValueError('未支持的预设图形')
            overrides={g.get('name'):g.get('fmla') for g in children(preset,'avLst')}
            fill,stroke,lineWidth,line=self.style(root,sp)
            dash=child(line,'prstDash');dashattr=''
            if dash is not None and dash.get('val')!='solid':
                pattern={'dot':[1,3],'sysDot':[1,1],'dash':[4,3],'sysDash':[3,1],'lgDash':[8,3],'dashDot':[4,3,1,3],'sysDashDot':[3,1,1,1],'sysDashDotDot':[3,1,1,1,1,1],'lgDashDot':[8,3,1,3],'lgDashDotDot':[8,3,1,3,1,3]}.get(dash.get('val'),[4,3])
                dashattr=' stroke-dasharray="'+' '.join(fmt(lineWidth*v) for v in pattern)+'"'
            markers=''
            for key,svgkey in [('headEnd','start'),('tailEnd','end')]:
                end=child(line,key)
                if end is None or end.get('type','none')=='none': continue
                kind=end.get('type');self.counter+=1;mid='arrow'+str(self.counter)
                mark='<circle cx="3" cy="3" r="2"/>' if kind=='oval' else '<path d="M0 3 L3 0 L6 3 L3 6 Z"/>' if kind=='diamond' else '<path d="M0 0 L6 3 L0 6" fill="none" stroke="'+esc(stroke)+'"/>' if kind=='arrow' else '<path d="M0 0 L6 3 L0 6 Z"/>'
                content.append(f'<defs><marker id="{mid}" viewBox="0 0 6 6" refX="6" refY="3" markerWidth="6" markerHeight="6" orient="auto-start-reverse" fill="{esc(stroke)}">{mark}</marker></defs>')
                markers+=f' marker-{svgkey}="url(#{mid})"'
            for d,filled,stroked in geometry(geom,w,h,overrides):
                content.append(f'<path d="{d}" fill="{esc(fill) if filled else "none"}" stroke="{esc(stroke) if stroked else "none"}" stroke-width="{fmt(lineWidth)}"{dashattr}{markers}/>')
            for unsupported in ['gradFill','pattFill','blipFill']:
                if child(sp,unsupported) is not None: self.warn(shape.name,'复杂填充未还原，请以同页 PDF 核对颜色图例')
        elif tag(root)=='pic': content.append(self.picture(shape,w,h))
        elif shape.has_chart:
            # Numerical data is extracted separately, never draw a guessed plot.
            self.warn(shape.name,'本页快照不重画原生图表；请结合已提取的图表数据，外观以原课件或 PDF 为准')
        elif tag(root)=='graphicFrame': self.warn(shape.name,'复杂图示布局未还原，已提取的文字之外请以同页 PDF 补充')
        content.append(self.text(shape,w,h))
        return f'<g transform="{transform}">'+''.join(content)+'</g>'

    def safe_shape(self, shape):
        try: return self.shape(shape)
        except Exception as error:
            self.warn(shape.name,str(error) if isinstance(error,ValueError) else '图形无法完整还原')
            return ''

    def render(self):
        from PIL import Image
        w=int(self.deck.slide_width)/EMU;h=int(self.deck.slide_height)/EMU
        if not 0<w<=10000 or not 0<h<=10000: raise ValueError('课件页面尺寸无效')
        background='white';background_image=''
        for source in [self.slide,self.slide.slide_layout,self.slide.slide_layout.slide_master]:
            bgs=source._element.xpath('./p:cSld/p:bg')
            if not bgs: continue
            props=child(bgs[0],'bgPr');background=self.color(child(props,'solidFill'),'white')
            for blip in bgs[0].xpath('.//a:blip'):
                rid=blip.get('{'+R+'}embed')
                try:
                    blob=source.part.related_part(rid).blob
                    if len(blob)>64*1024*1024:raise ValueError('背景图过大')
                    with Image.open(io.BytesIO(blob)) as raw:
                        if raw.width*raw.height>64_000_000:raise ValueError('背景像素过大')
                        image=raw.convert('RGB');image.thumbnail((2200,2200));out=io.BytesIO();image.save(out,format='PNG');image.close()
                    background_image=f'<image width="{fmt(w)}" height="{fmt(h)}" preserveAspectRatio="none" href="data:image/png;base64,{base64.b64encode(out.getvalue()).decode()}"/>'
                except Exception:self.warn('幻灯片背景','背景图片无法还原')
            break
        body=''.join(self.safe_shape(shape) for shapes in visible_layers(self.slide) for shape in shapes)
        svg=f'<svg xmlns="http://www.w3.org/2000/svg" width="{fmt(w)}" height="{fmt(h)}" viewBox="0 0 {fmt(w)} {fmt(h)}"><rect width="100%" height="100%" fill="{esc(background)}"/>{background_image}<g font-family="Microsoft YaHei, sans-serif">{body}</g></svg>'
        if len(svg)>24*1024*1024: raise ValueError('本页图形过大，建议使用同页 PDF')
        return 'data:image/svg+xml;base64,'+base64.b64encode(svg.encode()).decode(),self.warnings


def render(deck, page): return Renderer(deck,deck.slides[page]).render()
