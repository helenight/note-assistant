"""Lossless shared diagnostic scopes at the persistence boundary.

Model receipts and source evidence remain unchanged. Only byte-for-byte equal
scope dictionaries become references to the root copy inside the same result.
"""
import copy
import json
import base64,hashlib,lzma


def compact(result):
    if not isinstance(result,dict) or len(json.dumps(result,ensure_ascii=False))<=1200000:
        return result
    quality=result.get('quality')
    if not isinstance(quality,dict):
        return result
    reports=quality.get('figureReview',{}).get('reports',[])
    matches=[i for i,r in enumerate(reports) if isinstance(r,dict) and isinstance(quality.get('classroomScope'),dict) and r.get('classroomScope')==quality['classroomScope']]
    value=copy.deepcopy(result);before=len(json.dumps(result,ensure_ascii=False))
    for i in matches:
        r=value['quality']['figureReview']['reports'][i]
        del r['classroomScope']
        r['classroomScopeRef']='quality.classroomScope'
    if matches:
        value['quality']['diagnosticsEncoding']=dict(version=1,method='identical-scope-reference',deduplicatedCopies=len(matches),originalCharacters=before)
        value['quality']['diagnosticsEncoding']['savedCharacters']=before-len(json.dumps(value,ensure_ascii=False))
    if len(json.dumps(value,ensure_ascii=False))<=1200000:return value
    # Archive bulky diagnostics, never the editable body, summary or notices.
    # The public API expands these exact bytes before evidence consumers read it.
    value=copy.deepcopy(result);q=value['quality'];fields={}
    for name in ('scope','sourceCoverage','figureReview'):
        if name not in q:continue
        raw=json.dumps(q[name],ensure_ascii=False,separators=(',',':')).encode('utf8')
        if len(raw)<100000:continue
        fields[name]=q[name]
        del q[name]
    if fields:
        previous=q.pop('diagnosticsEncoding',None)
        raw=json.dumps(fields,ensure_ascii=False,separators=(',',':')).encode('utf8')
        q['diagnosticsEncoding']=dict(version=2,method='lossless-diagnostic-archive',encoding='xz-json',data=base64.b64encode(lzma.compress(raw,preset=6)).decode('ascii'),bytes=len(raw),sha256=hashlib.sha256(raw).hexdigest(),previous=previous)
    return value


def expand(result):
    """Resolve shared scopes for evidence consumers, without creating evidence."""
    q=result.get('quality',{})
    encoding=q.get('diagnosticsEncoding',{})
    if encoding.get('version')==2:
        value=copy.deepcopy(result);target=value['quality'];size=encoding.get('bytes',0)
        if encoding.get('encoding')!='xz-json' or type(size) is not int or not 0<size<=32000000 or len(encoding.get('data',''))>2000000:raise ValueError('诊断档案大小无效')
        decoder=lzma.LZMADecompressor(memlimit=128000000)
        raw=decoder.decompress(base64.b64decode(encoding['data'],validate=True),max_length=size+1)
        if len(raw)!=size or not decoder.eof or decoder.unused_data or hashlib.sha256(raw).hexdigest()!=encoding.get('sha256'):raise ValueError('诊断档案校验失败')
        fields=json.loads(raw.decode('utf8'))
        if not isinstance(fields,dict) or set(fields)-{'scope','sourceCoverage','figureReview'}:raise ValueError('诊断档案字段无效')
        target.update(fields)
        target.pop('diagnosticsEncoding',None)
        if encoding.get('previous'):target['diagnosticsEncoding']=encoding['previous']
        return expand(value)
    if q.get('diagnosticsEncoding',{}).get('version')!=1:return result
    value=copy.deepcopy(result)
    for r in value.get('quality',{}).get('figureReview',{}).get('reports',[]):
        if r.get('classroomScopeRef')=='quality.classroomScope':
            r['classroomScope']=copy.deepcopy(q['classroomScope']);del r['classroomScopeRef']
    value['quality'].pop('diagnosticsEncoding',None)
    return value
