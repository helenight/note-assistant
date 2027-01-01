"""Local checks for offline previews and independently proposed spellings."""
import re


def restart_only(edit):
    """Delete only exact restarts; protected words elsewhere stay unchanged."""
    if edit['kind']!='文字' or edit.get('confidence')!='较确定':return False
    a,b=edit['before'],edit['after']
    if not b.strip() or len(a)>200 or len(a)<=len(b):return False
    if re.search(r'[^\u4e00-\u9fff，。？！、 \t]|呃逆',a+b):return False
    def compact(s):return re.sub(r'(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])','',s)
    a,b=compact(a),compact(b)
    cleaned=re.sub(r'(好像|正在|我们|这个|那个|这样|它是|然后|因为|所以|它|我|你|他|她|都|就|还)(?:\1){1,4}(?=[\u4e00-\u9fff])',r'\1',a)
    return cleaned!=a and cleaned==b


def spoken_form(span,edit):
    """Verify the whole rewrite, not the model's description of it."""
    if edit.get('kind')!='文字' or edit.get('confidence')!='较确定':return False
    a,b=edit['before'],edit['after']
    if not a or not b or a==b or len(a)>200:return False
    if re.search(r'[^\u4e00-\u9fff，。、 \t]|呃逆|啊哈|不|未|无|非|否|没有|不能|必须|可能|只有|两|[零二三四五六七八九十百千万]',a+b):return False
    # Preserve the entire object and scope in the lecturer's blended
    # constructions "见于 X" / "在 X 中发生". No arbitrary verb replacement.
    match=re.fullmatch(r'((?:经常|通常|常常)?(?:会)?)见在((?:一些|这些|这类|某些)?[\u4e00-\u9fff]{2,20}(?:当中|之中|中))发生',a)
    if match and not re.search('如果|或者|但是|导致|因为|所以|然后|以及|发生|变化|突变|作用|之前|之后',match[2]):
        return b==match[1]+'见于'+match[2]
    # A single grammatical particle; the modifier and verb must both match.
    if re.fullmatch(r'(特异性|选择性|均等|直接|间接|迅速|准确|严格|正常|快速|缓慢)的(结合|分成|进行|调节|识别|表达|分布|形成|转运|作用|分裂|释放)',a):
        return a.replace('的','地')==b
    # A restart before a complete phrase. Do not drop qualifiers or infer
    # the intended noun from two different fragments.
    a,b=(re.sub(r'[ \t]+','',s) for s in (a,b))
    if a==b:return False
    for m in re.finditer(r'(另外一|经常|然后|所以|就是|我们|这个|那个|这样|这种|可以|它是|它的|它会|非常|因为|比如|首先|还有|最)(?:[，。]?(?:呃，?)?)(?=\1[\u4e00-\u9fff])',a):
        if a[:m.start()]+a[m.end():]==b:return True
    if '呃' in a and '呃' not in b and not span.get('baseText',span['text'])[edit['end']:].startswith('逆'):
        return re.sub(r'呃，?(?=[\u4e00-\u9fff])','',a)==b
    return re.sub(r'(?<=我们想)啊(?=，)|(?<=这个时候)呢(?=，)','',a)==b


def speech(span,edit):
    if edit.get('confidence')!='较确定' or edit['kind'] not in ('文字','标点'):return False
    a,b=edit['before'],edit['after']
    if not b.strip() or a==b or len(a)>200:return False
    base=span.get('baseText',span['text'])
    if a[0].isspace() and edit['start'] or a[-1].isspace() and edit['end']!=len(base):return False
    # Collapse repeated horizontal spaces, but never join two tokens.
    if re.sub('[ \t]+',' ',a).strip(' \t')==b.strip(' \t'):
        return len(a)>len(b) and not re.search(r'[\d+−=/$\\]',a+b)
    if re.search(r'[^\u4e00-\u9fffA-Za-z \t，。？！、]|不|无|未|非|否|抑制|兴奋|增加|减少|升高|降低|促进|阻断|正比|反比',a+b):return False
    def spaces(s):
        return re.sub(r'(?<=[\u4e00-\u9fff。？！，])[ \t]+|[ \t]+(?=[\u4e00-\u9fff])','',s)
    a,b=spaces(a),spaces(b)
    if a==b:return True
    if '呃逆' in a:return False
    if '呃' in a and '呃' not in b:
        a=re.sub(r'(?<=[\u4e00-\u9fff，。])呃，?(?=[\u4e00-\u9fff])','',a)
        if a==b:return True
    # Short speech restarts only. No general deduplication of nouns, numbers,
    # or meaningful reduplication such as 两两、人人、看看、常常.
    if edit['kind']!='文字' or len(a)<=len(b):return False
    cleaned=re.sub(r'([我你他她它这那就都被要能会还又])\1{1,5}(?=[\u4e00-\u9fff])',r'\1',a)
    return cleaned==b


# (exact old spelling, exact replacement, required nearby cue).
# Validate the ENTIRE proposed edit, including unchanged surrounding words.
_TERMS=(
    ('动力微管','动粒微管','染色体|纺锤体|着丝粒|姐妹染色单体|动粒'),
    ('动力区域','动粒区域','染色体|纺锤体|着丝粒'),
    ('内置网','内质网','蛋白|合成|运输|胶原|高尔基体|分泌'),
    ('细胞外机制','细胞外基质','胶原|纤维|分泌|黏附|基底膜|组分|组成|蛋白'),
    ('细胞脂膜','细胞质膜','磷脂|受体|膜蛋白|细胞表面|信号|酶'),
    ('细胞增值','细胞增殖','细胞周期|细胞分裂|分化|肿瘤'),
    ('钙粘蛋白','钙黏蛋白','蛋白'),
    ('粘着','黏着','细胞|分子|黏着|粘着斑'),
    ('粘附','黏附','细胞|分子|黏附|黏着'),
    ('粘膜','黏膜','胃|肠|消化|上皮'),
    ('特定的积蓄','特定的基序','结合|识别|蛋白|结构域'),
    ('突出前膜','突触前膜','神经|递质|突出后膜|突触|囊泡'),
    ('突出后膜','突触后膜','神经|递质|突出前膜|突触|电位'),
    ('突出前细胞','突触前细胞','神经|信号|突出后细胞|突触|递质'),
    ('突出后细胞','突触后细胞','神经|信号|突出前细胞|突触|递质'),
    ('突出可塑性','突触可塑性','神经|突触|记忆|学习'),
    ('突出信号传递','突触信号传递','神经|突触|递质|细胞'),
    ('CAMP','cAMP','第二信使|环化|腺苷|浓度|PKA|应答元件'),
    ('camp','cAMP','第二信使|环化|腺苷|浓度|PKA|应答元件'),
    ('CGMP','cGMP','第二信使|环化|鸟苷|浓度|PKG'),
    ('cgmp','cGMP','第二信使|环化|鸟苷|浓度|PKG'),
)


def _pattern(word):
    return (r'(?<![A-Za-z0-9_])'+word+r'(?![A-Za-z0-9_])') if word.isascii() else word


def _proof(refs,old,new,direct,keep):
    quotes=[];materials=set();texts=set()
    if not keep and any(re.search(_pattern(old),r['text']) for r in refs.values()):return []
    # A first-round excerpt sometimes quotes just the changed part. Require
    # that anchor AND two pages independently spelling out the full term.
    # Rejecting a truncated correction uses the original full phrase instead.
    anchor={'细胞外基质':'基质','细胞质膜':'质膜','内质网':'质网','动粒微管':'动粒',
            '动粒区域':'动粒','特定的基序':'基序'}.get(new,new)
    if new.startswith('突触'):anchor='突触'
    if not keep and not any(k in refs and re.search(_pattern(anchor),refs[k]['text']) for k in direct):return []
    for sid in sorted(refs,key=lambda k:k not in direct):
        r=refs[sid];mid=r.get('materialId')
        if not mid or mid in materials:continue
        hit=re.search(_pattern(new),r['text'])
        if not hit:continue
        quote=r['text'][max(0,hit.start()-45):hit.end()+45]
        normalized=''.join(quote.split())
        if normalized in texts:continue
        materials.add(mid);texts.add(normalized)
        quotes.append(dict(sourceId=sid,quote=quote))
        if len(quotes)==2:return quotes
    return []


def _phase(base,i,j):
    # Both "有丝分裂器" and "有丝分裂期" are legitimate. Only protect the
    # latter when the syntax describes a time interval, never an apparatus.
    if not i or base[i-1]!='有':return False
    left=base[max(0,i-24):i-1]
    right=base[j:j+16]
    if re.search('装配|组装|构成|结构|形成|纺锤体',left[-10:]+right[:8]):return False
    return (re.search(r'(?:进入|离开|完成了|经过了整个完整的)(?:这个)?$',left)
            or '两个时期' in left or '分裂间期' in left+right or right.startswith('，包括核分裂'))


def spelling(span,edit,refs,memory):
    if edit['kind']!='术语' or span.get('flagged') or edit.get('suggestedAfter') or edit.get('evidenceNotice'):return None
    a,b=edit['before'],edit['after']
    if not a or not b or a==b or len(a)>200 or re.search(r'[^A-Za-z\u4e00-\u9fff，。、 ]',a+b):return None
    base=span.get('baseText',span['text']);i,j=edit['start'],edit['end']
    context=base[max(0,i-36):j+36]
    if base!=span['text'] and span['text'].count(context)!=1:return None
    if a=='丝分裂期' and b=='丝分裂器' and _phase(base,i,j):
        old,new,decision='有丝分裂器','有丝分裂期','keep'
    else:
        for old,new,cue in _TERMS:
            if old not in a or re.sub(_pattern(old),new,a)!=b:continue
            if not re.search(cue,context):return None
            if old.isascii() and any(not re.compile(_pattern(old)).match(base,i+m.start())
                                     for m in re.finditer(_pattern(old),a)):return None
            decision='accept'
            break
        else:return None
    if any(m['before'] in (a,old) and (decision=='keep' or m['after'] not in (b,new)) for m in memory):return None
    quotes=_proof(refs,old,new,edit.get('sourceIds',[]),decision=='keep')
    if not quotes:return None
    locations='、'.join(refs[q['sourceId']].get('location') or q['sourceId'] for q in quotes)
    reason=('保留完整词“'+new+'”' if decision=='keep' else '核对“'+old+'”→“'+new+'”')
    return decision,reason+'；两份资料：'+locations,quotes


# More ambiguous than the offline list: usable only after an independent
# exact match and two different, verifiable quotations from that batch.
_INDEPENDENT=(
    ('长城诱导作用','长程诱导作用','扩散|距离|更远|短程'),
    ('程序化死亡','程序性死亡','凋亡|细胞坏死|apoptosis|PCD'),
    ('纺锤体积','纺锤体极','染色体|微管|中心体|两极'),
    ('视感细胞','视杆细胞','视网膜|视锥|暗视|视紫红质'),
    ('神经地址','神经递质','突触|释放|受体|囊泡'),
    ('神经地质','神经递质','突触|释放|受体|囊泡'),
    ('受提','受体','配体|结合位点|信号分子'),
    ('纺锤体级','纺锤体极','微管|染色体|中心体'),
    ('基因短路','基因转录','启动子|转录因子|RNA'),
    ('单场','单糖','葡萄糖|糖类|多糖|双糖'),
    ('电信下面','电镜下面','显微镜|超微结构|电镜'),
    ('脊间微管','极间微管','纺锤体|染色体|动粒微管'),
    ('动作定位','动作电位','发放|神经元|去极化'),
    ('轴出的直径','轴突的直径','神经元|神经纤维|髓鞘|树突'),
    ('分解运动','分节运动','小肠|环行肌|食糜'),
    ('粘液','黏液','胃|消化道|上皮|肠道'),
    ('胃蛋白名原','胃蛋白酶原','胃液|主细胞|胃酸'),
    ('转入调控蛋白','转录调控蛋白','基因表达|转录因子|启动子'),
)


def independent_pair(edit):
    if edit['kind'] not in ('术语','文字') or edit.get('evidenceNotice'):return None
    a,b=edit['before'],edit['after']
    if re.search(r'[^A-Za-z\u4e00-\u9fff，。、 ]',a+b):return None
    return next(((old,new,cue) for old,new,cue in _TERMS+_INDEPENDENT
                 if not old.isascii() and old in a and a.replace(old,new)==b),None)


def independent_spelling(span,edit,quotes,refs,memory):
    pair=independent_pair(edit)
    if not pair:return []
    old,new,cue=pair
    a,b=edit['before'],edit['after']
    start=span['currentStart']
    context=span['text'][max(0,start-36):start+len(a)+36]
    if not re.search(cue,context) or any(old in r['text'] for r in refs.values()):return []
    if any(m['before'] in (a,old) and m['after'] not in (b,new) for m in memory):return []
    verified=[];materials=set();texts=set()
    for q in quotes:
        ref=refs[q['sourceId']]
        mid=ref.get('materialId')
        text=''.join(q['quote'].split())
        if not mid or mid in materials or new not in q['quote'] or len(text)<=len(new) or text in texts:continue
        materials.add(mid);texts.add(text);verified.append(q)
    if len(verified)<2:return []
    if edit.get('sourceIds') and not any(q['sourceId'] in edit['sourceIds'] for q in verified):return []
    return verified
