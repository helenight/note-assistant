"""Local-only JSON-lines worker. stdout is exclusively the transport protocol."""
import argparse
import hashlib
import html
import json
import os
import re
import shutil
import sqlite3
import sys
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree as ET
try:
    from . import math_document, math_export, note_document, title_text, transactions, focus_store
except ImportError:
    import math_document, math_export, note_document, title_text
    import transactions, focus_store


def identifier():
    return uuid.uuid4().hex


def now():
    return datetime.now(timezone.utc).isoformat()


def text_bigrams(value):
    text = re.sub(r'[\s，。；：、,.!?！？;:\'"“”‘’（）()\[\]【】—–-]', '', value or '')
    return {text[index:index + 2] for index in range(max(0, len(text) - 1))}


def text_similarity(left, right):
    a, b = text_bigrams(left), text_bigrams(right)
    if not a or not b: return 0
    return round(len(a & b) / len(a | b), 3)


def document_text(doc):
    if doc.get('type')=='noteFigure':return doc.get('attrs',{}).get('caption','')
    if doc.get('type') in {'inlineMath','blockMath'}:return math_document.formula_text(doc)
    if doc.get('type') == 'hardBreak':
        return '\n'
    if doc.get('type') == 'text':
        return doc.get('text', '')
    parts = [document_text(child) for child in doc.get('content', [])]
    separator = '\t' if doc.get('type')=='tableRow' else '\n' if doc.get('type') in ('doc', 'bulletList', 'orderedList', 'listItem', 'blockquote','table') else ''
    return separator.join(parts)


def text_document(text):
    return math_document.text_document(text)


def validate_document(doc):
    allowed = {'doc', 'text', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'hardBreak', 'codeBlock', 'horizontalRule', 'inlineMath', 'blockMath','table','tableRow','tableCell','tableHeader','noteFigure','noteDetails','noteCues'}
    count = 0
    def visit(node, depth=0):
        nonlocal count
        count += 1
        if depth > 40 or count > 20000 or not isinstance(node, dict) or node.get('type') not in allowed:
            raise ValueError('笔记结构无效或超过大小限制')
        if node.get('type')=='table':
            rows=node.get('content',[])
            if not rows or not all(r.get('type')=='tableRow' and r.get('content') and all(c.get('type') in {'tableCell','tableHeader'} for c in r['content']) for r in rows) or any(len(r['content'])!=len(rows[0]['content']) for r in rows):raise ValueError('笔记表格结构无效')
        if node.get('type')=='noteFigure':
            attrs=node.get('attrs',{})
            if set(attrs)-{'imageId','caption','sourceLabel','blockId','sourceRefs','contentHash'} or not re.fullmatch('[a-f0-9]{32}',str(attrs.get('imageId',''))) or any(not isinstance(attrs.get(k,''),str) or len(attrs.get(k,''))>500 for k in ('caption','sourceLabel')) or node.get('content'):raise ValueError('配图格式无效')
        if node.get('type')=='noteDetails' and (not isinstance(node.get('attrs',{}).get('title',''),str) or len(node.get('attrs',{}).get('title',''))>200 or not node.get('content')):raise ValueError('折叠说明格式无效')
        if node.get('type') in {'inlineMath','blockMath'}:
            value=node.get('attrs',{}).get('latex')
            if not isinstance(value,str) or not value.strip() or len(value)>6000:raise ValueError('公式源代码无效或过长')
        if 'text' in node and not isinstance(node['text'], str):
            raise ValueError('笔记文字格式无效')
        for mark in node.get('marks', []):
            if mark.get('type') not in {'bold', 'italic', 'underline', 'strike', 'code', 'link', 'highlight', 'aiHighlight', 'subscript', 'superscript'}:
                raise ValueError('不支持的文字格式')
            if mark.get('type') == 'link' and not re.match(r'^https?://', mark.get('attrs', {}).get('href', ''), re.I):
                raise ValueError('链接只支持 http 或 https 地址')
        for child in node.get('content', []):
            visit(child, depth + 1)
    if not isinstance(doc, dict) or doc.get('type') != 'doc' or len(json.dumps(doc, ensure_ascii=False)) > 500000:
        raise ValueError('笔记格式无效或内容过长')
    visit(doc)


def render_html(node):
    kind = node.get('type')
    if kind=='noteFigure':
        attrs=node.get('attrs',{});src=attrs.get('src','')
        if not re.match(r'^data:image/png;base64,[A-Za-z0-9+/=]+$',src):return '<p>配图需在应用中查看或重新导出</p>'
        return '<figure class="note-figure"><img src="'+src+'" alt="'+html.escape(attrs.get('caption','资料配图'),quote=True)+'"><figcaption>'+html.escape(attrs.get('caption',''))+'<small>'+html.escape(attrs.get('sourceLabel',''))+'</small></figcaption></figure>'
    if kind=='noteDetails':return '<details class="note-details" open><summary>'+html.escape(node.get('attrs',{}).get('title','详细说明'))+'</summary>'+''.join(render_html(c) for c in node.get('content',[]))+'</details>'
    if kind in {'inlineMath','blockMath'}:
        latex=html.escape(node['attrs']['latex'],quote=True);display='true' if kind=='blockMath' else 'false'
        return f'<span class="math-node" data-latex="{latex}" data-display="{display}">{html.escape(math_document.formula_text(node))}</span>'
    if kind == 'text':
        value = html.escape(node.get('text', ''))
        for mark in node.get('marks', []):
            tags = {'bold': 'strong', 'italic': 'em', 'underline': 'u', 'strike': 's', 'code': 'code', 'highlight':'mark','subscript':'sub','superscript':'sup'}
            if mark['type'] in tags:
                tag = tags[mark['type']]
                value = f'<{tag}>{value}</{tag}>'
            elif mark['type'] == 'link':
                href = html.escape(mark.get('attrs', {}).get('href', ''), quote=True)
                value = f'<a href="{href}">{value}</a>'
            elif mark['type']=='aiHighlight':value='<mark style="background:#dcefff">'+value+'</mark>'
        return value
    children = ''.join(render_html(x) for x in node.get('content', []))
    tags = {'paragraph': 'p', 'bulletList': 'ul', 'orderedList': 'ol', 'listItem': 'li', 'blockquote': 'blockquote', 'codeBlock': 'pre','table':'table','tableRow':'tr','tableCell':'td','tableHeader':'th'}
    if kind == 'heading':
        level = min(6, max(1, int(node.get('attrs', {}).get('level', 2))))
        return f'<h{level}>{children}</h{level}>'
    if kind == 'hardBreak':
        return '<br />'
    if kind == 'horizontalRule':
        return '<hr />'
    return f'<{tags[kind]}>{children}</{tags[kind]}>' if kind in tags else children


def render_markdown(node):
    kind = node.get('type')
    if kind=='noteFigure':
        attrs=node.get('attrs',{});src=attrs.get('src','')
        caption=attrs.get('caption','资料配图').replace(']','\\]').replace('\n',' ')
        return '!['+caption+']('+src+')\n\n'+attrs.get('sourceLabel','')+'\n\n' if re.fullmatch(r'note-images/[a-f0-9]{32}\.png',src) else ''
    if kind=='noteDetails':return '**'+node.get('attrs',{}).get('title','详细说明')+'**\n\n'+''.join(render_markdown(c) for c in node.get('content',[]))
    if kind=='table':
        rows=[]
        for row in node.get('content',[]):
            values=[]
            for cell in row.get('content',[]):
                text=render_markdown(cell).strip().replace('\n','<br>')
                parts=[];cursor=0
                for match in math_document.PATTERN.finditer(text):
                    parts.append(text[cursor:match.start()].replace('|',r'\|'));parts.append(match.group(0).replace('|',r'\vert '));cursor=match.end()
                parts.append(text[cursor:].replace('|',r'\|'));values.append(''.join(parts))
            rows.append('| '+' | '.join(values)+' |')
        if rows:rows.insert(1,'| '+' | '.join('---' for _ in node['content'][0]['content'])+' |')
        return '\n'.join(rows)+'\n\n'
    if kind in {'inlineMath','blockMath'}:return math_document.formula_text(node)+('\n\n' if kind=='blockMath' else '')
    if kind == 'text':
        value = re.sub(r'([\\`*_{}\[\]<>])', r'\\\1', node.get('text', ''))
        for mark in node.get('marks', []):
            if mark['type'] in {'subscript','superscript'}:value=('<sub>' if mark['type']=='subscript' else '<sup>')+value+('</sub>' if mark['type']=='subscript' else '</sup>')
            if mark['type'] == 'bold': value = '**' + value + '**'
            elif mark['type'] == 'italic': value = '*' + value + '*'
            elif mark['type'] == 'code': value = '`' + value + '`'
            elif mark['type'] == 'highlight': value = '<mark>' + value + '</mark>'
            elif mark['type'] == 'aiHighlight': value = '<mark style="background:#dcefff">' + value + '</mark>'
        return value
    children = ''.join(render_markdown(x) for x in node.get('content', []))
    if kind == 'paragraph': return children + '\n\n'
    if kind == 'heading': return '#' * min(6, max(1, int(node.get('attrs', {}).get('level', 2)))) + ' ' + children + '\n\n'
    if kind == 'listItem': return children.strip()
    if kind in ('bulletList', 'orderedList'):
        start = int(node.get('attrs', {}).get('start', 1))
        return ''.join((f'{start+i}. ' if kind == 'orderedList' else '- ') + render_markdown(item).replace('\n', '\n   ') + '\n' for i, item in enumerate(node.get('content', []))) + '\n'
    if kind == 'hardBreak': return '  \n'
    if kind == 'codeBlock': return '```\n' + document_text(node) + '\n```\n\n'
    if kind == 'blockquote': return '> ' + children.strip().replace('\n', '\n> ') + '\n\n'
    if kind == 'horizontalRule': return '\n---\n\n'
    return children


class Store:
    document_text = staticmethod(document_text)
    text_document = staticmethod(text_document)
    def __init__(self, directory):
        self.root = Path(directory).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        (self.root / 'materials').mkdir(exist_ok=True)
        (self.root / 'temporary-images').mkdir(exist_ok=True)
        self.db = transactions.Connection(sqlite3.connect(self.root / 'courses.sqlite3'))
        self.db.row_factory = sqlite3.Row
        schema = self.db.execute('PRAGMA user_version').fetchone()[0]
        if schema > 4:
            self.db.close()
            raise ValueError('此资料库由较新版本的软件创建，请使用新版学习笔记助手打开')
        if 0 < schema < 3:
            (self.root / 'backups').mkdir(exist_ok=True)
            with closing(sqlite3.connect(self.root / 'backups' / ('schema-before-0.3-'+identifier()+'.sqlite3'))) as backup:
                self.db.backup(backup)
        if schema>=3 and not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='generated_units'").fetchone():
            (self.root/'backups').mkdir(exist_ok=True)
            with closing(sqlite3.connect(self.root/'backups'/('before-evidence-units-0.3.47-'+identifier()+'.sqlite3'))) as backup:
                self.db.backup(backup)
        self.db.execute('PRAGMA foreign_keys = ON')
        self.db.execute('PRAGMA journal_mode = WAL')
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS courses(id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lessons(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), title TEXT NOT NULL, chapter TEXT NOT NULL, created TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS materials(id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id), name TEXT NOT NULL, kind TEXT NOT NULL, path TEXT, status TEXT NOT NULL, error TEXT, hash TEXT, created TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS segments(id TEXT PRIMARY KEY, material_id TEXT NOT NULL REFERENCES materials(id), position INTEGER NOT NULL, page TEXT NOT NULL, original TEXT NOT NULL, text TEXT NOT NULL, reviewed INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS segment_sections(segment_id TEXT PRIMARY KEY REFERENCES segments(id), section_title TEXT NOT NULL, section_index INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS removed_segments(segment_id TEXT PRIMARY KEY REFERENCES segments(id), material_id TEXT NOT NULL, removed TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lesson_modes(lesson_id TEXT PRIMARY KEY REFERENCES lessons(id), mode TEXT NOT NULL DEFAULT 'classroom');
        CREATE TABLE IF NOT EXISTS lesson_meta(lesson_id TEXT PRIMARY KEY REFERENCES lessons(id), duration_minutes INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS blocks(id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id), title TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL, sources TEXT NOT NULL, position INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, source_stale INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY, block_id TEXT NOT NULL REFERENCES blocks(id), snapshot TEXT NOT NULL, created TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        ''')
        self.db.commit()
        try:
            from . import cloud_store
        except ImportError:
            import cloud_store
        self.cloud_store = cloud_store
        cloud_store.initialize(self)
        self.review_store = cloud_store.review_store
        self.pipeline_store = self.review_store.pipeline_store
        try:
            from . import features_store
        except ImportError:
            import features_store
        self.features_store = features_store
        features_store.initialize(self)
        try:
            from . import review_cards
        except ImportError:
            import review_cards
        self.review_cards = review_cards
        review_cards.initialize(self)
        try:from . import note_times
        except ImportError:import note_times
        self.note_times=note_times;note_times.initialize(self)
        try:from . import card_store
        except ImportError:import card_store
        self.card_store=card_store;card_store.initialize(self)
        try:from . import card_blocks
        except ImportError:import card_blocks
        self.card_blocks=card_blocks;card_blocks.initialize(self)
        # Re-run once after the block-metadata fix: the first index pass created
        # card_blocks rows but did not persist blockId on stored documents.
        blocks_present=self.db.execute('SELECT COUNT(*) FROM blocks').fetchone()[0]
        indexed=self.db.execute('SELECT COUNT(*) FROM card_blocks').fetchone()[0]
        marked=self.db.execute("SELECT 1 FROM settings WHERE key='card_blocks_metadata_v2'").fetchone()
        if blocks_present and (not indexed or not marked):
            card_blocks.migrate(self)
            self.db.execute("INSERT OR REPLACE INTO settings VALUES('card_blocks_metadata_v2','true')")
            self.db.commit()
        try:from . import evidence_store
        except ImportError:import evidence_store
        self.evidence_store=evidence_store;evidence_store.initialize(self)
        try:from . import pdf_material
        except ImportError:import pdf_material
        self.pdf_material=pdf_material;pdf_material.initialize(self)
        try:from . import slide_material
        except ImportError:import slide_material
        self.slide_material=slide_material;slide_material.initialize(self)
        try:from . import material_roles
        except ImportError:import material_roles
        self.material_roles=material_roles;material_roles.initialize(self)
        self.review_store.backfill_audio_links(self)
        # Old libraries accumulated suggestions against text the person has since
        # edited. Those anchors cannot be applied and are not work to do; retire
        # them on startup instead of asking the person to click another button.
        with self.db:
            self.review_store.retire_stale(self)
            # A card is only source-stale while a cited version is gone or has
            # changed. If every cited span is still at the recorded version,
            # clear the warning without asking the person.
            for block in self.rows('SELECT id,sources FROM blocks WHERE source_stale=1'):
                try: sources=json.loads(block['sources'])
                except (TypeError,ValueError): continue
                if sources and all(self.db.execute('SELECT 1 FROM segments WHERE id=? AND active=1 AND version=?',(source.get('segmentId'),source.get('version'))).fetchone() for source in sources):
                    self.db.execute('UPDATE blocks SET source_stale=0 WHERE id=?',(block['id'],))
        self.pipeline_store.baseline_notes(self)
        try:from . import notes_store
        except ImportError:import notes_store
        self.notes_store=notes_store;notes_store.initialize(self)
        try:from . import focus_store
        except ImportError:import focus_store
        self.focus_store=focus_store;focus_store.initialize(self)
        try:from . import transcript_sections
        except ImportError:import transcript_sections
        self.transcript_sections=transcript_sections
        try:from . import note_images,card_presentation
        except ImportError:import note_images,card_presentation
        self.note_images=note_images;self.card_presentation=card_presentation;note_images.initialize(self)
        try:from . import card_context
        except ImportError:import card_context
        self.card_context=card_context;card_context.initialize(self)
        try:from . import page_render
        except ImportError:import page_render
        self.page_render=page_render;page_render.initialize(self)
        try:from . import search
        except ImportError:import search
        self.search=search;search.initialize(self)
        material_roles.migrate_fingerprints(self)
        try:from . import db_perf
        except ImportError:import db_perf
        db_perf.initialize(self)

    def rows(self, sql, args=()):
        return [dict(r) for r in self.db.execute(sql, args)]

    def flag_for(self, block_id):
        rows = self.rows('SELECT important,note FROM block_flags WHERE block_id=?', (block_id,))
        if not rows: return None
        row = rows[0]
        # Only the user's own star is personal. Recording focus used to write 2
        # here, which made automatic cards impossible to retire.
        important = 1 if int(row['important'] or 0) == 1 else 0
        return {'important': important, 'note': row['note'] if important else ''}

    def exists(self, table, value):
        if table not in {'courses', 'lessons', 'materials', 'segments', 'blocks'}:
            raise ValueError('数据类型无效')
        row = self.db.execute(f'SELECT * FROM {table} WHERE id=?', (value,)).fetchone()
        if not row: raise ValueError('记录不存在，请刷新后重试')
        result = dict(row)
        if self.features_store.is_deleted(self, table, value): raise ValueError('该记录已在回收站，请先恢复')
        parent = {'blocks':('lessons','lesson_id'),'materials':('lessons','lesson_id'),'segments':('materials','material_id')}.get(table)
        if parent: self.exists(parent[0],result[parent[1]])
        if table == 'blocks':
            flag=self.flag_for(value)
            result.update(important=flag['important'] if flag else 0,importance_note=flag['note'] if flag else '')
        return result

    def overview(self):
        courses = self.rows('SELECT * FROM courses ORDER BY created,rowid')
        for course in courses:
            course['lessons'] = self.rows("SELECT * FROM lessons WHERE course_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY created,rowid", (course['id'],))
        return {'courses': courses, 'dataDirectory': str(self.root)}

    def lesson(self, lesson_id, segments_for=None):
        lesson = self.exists('lessons', lesson_id)
        materials = self.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY created,rowid", (lesson_id,))
        for material in materials:
            material['original_cleared'] = material['kind'] == 'image' and material['path'] is None
            material.pop('path', None)
            self.slide_material.decorate(self,material)
            material['segments'] = self.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id', (material['id'],))
            self.review_store.decorate(self, material)
            self.pdf_material.decorate(self,material)
            material['archivedSegments'] = self.rows('SELECT * FROM segments WHERE material_id=? AND active=0 ORDER BY position,id', (material['id'],))
            if hasattr(self,'material_roles'):material['materialRole']=self.material_roles.purpose(self,material)
        blocks = self.rows("SELECT * FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks') ORDER BY position,id", (lesson_id,))
        segment_material={segment['id']:material['id'] for material in materials for segment in material['segments']}
        enrichment_materials={material['id'] for material in materials if (material.get('materialRole') or {}).get('use',{}).get('enrichment')}
        lesson_notes_mode=self.lesson_mode(lesson_id)
        highlights=self.focus_store.for_lesson(self,lesson_id)
        for block in blocks:
            self.card_store.decorate(self,block)
            block.setdefault('priority',2)
            self.note_times.decorate(self,block)
            block['title']=title_text.short_title(block.get('title','')) or block.get('title','')
            flag=self.flag_for(block['id'])
            block.update(important=flag['important'] if flag else 0,importance_note=flag['note'] if flag else '')
            block['content'] = self.focus_store.render(note_document.normalize_content(json.loads(block['content'])),highlights.get(block['id'],[]))
            block['sources'] = json.loads(block['sources'])
            block['enrichment']=bool(enrichment_materials) and any(segment_material.get(ref['segmentId']) in enrichment_materials for ref in block['sources'])
            block['hybrid']=lesson_notes_mode=='hybrid'
        used_by_segment = {}
        for block in blocks:
            for ref in block['sources']:
                used_by_segment.setdefault(ref['segmentId'], []).append(block['title'])
        seen_hashes = {}
        for material in materials:
            role = material.get('materialRole') or {}
            segments = material['segments']
            used_ids = {segment['id'] for segment in segments if segment['id'] in used_by_segment}
            used_pages = list(dict.fromkeys(segment['page'] for segment in segments if segment['id'] in used_ids))
            excluded_pages = set((role.get('scope') or {}).get('excludedPages') or [])
            page_map = []
            if material['kind'] in {'pdf', 'slides'}:
                page_map = [dict(page=segment['page'], used=segment['id'] in used_ids,
                    excluded=bool(re.search(r'\d+', segment['page'] or '') and int(re.search(r'\d+', segment['page']).group()) in excluded_pages),
                    topics=used_by_segment.get(segment['id'], [])) for segment in segments]
            digest = material.get('hash')
            duplicate = role.get('duplicateOf')
            if digest and role.get('role') != 'ignore':
                if not duplicate and role.get('choice') == 'auto' and digest in seen_hashes: duplicate = seen_hashes[digest]
                seen_hashes.setdefault(digest, material['id'])
            page_count = (material.get('pdfInfo') or material.get('visualInfo') or {}).get('pages') or len(segments)
            reviewed = sum(bool(segment['reviewed']) for segment in segments)
            if role.get('role') == 'ignore': unused = '你已设为不使用'
            elif not segments: unused = '尚未识别出文字'
            elif not reviewed: unused = '没有已确认片段'
            elif duplicate: unused = '与另一份资料重复'
            elif not used_ids: unused = '尚未被任何知识卡引用'
            else: unused = None
            material['usageReport'] = dict(role=role.get('displayRole') or role.get('role'), choice=role.get('choice'),
                use=role.get('use', {}), scope=role.get('scope', {}), primary=bool(role.get('primary')),
                totalSegments=len(segments), reviewedSegments=reviewed, pageCount=page_count,
                usedSegments=len(used_ids), usedPages=used_pages, pageMap=page_map, excludedPages=sorted(excluded_pages),
                duplicateOf=duplicate, note=role.get('note', ''), unusedReason=unused, reason=role.get('reason', ''))
        note_pipeline=self.notes_store.lesson_state(self,lesson_id) if hasattr(self,'notes_store') else self.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?',(lesson_id,)).fetchone()
        reference_retrieval=[]
        job_id=note_pipeline.get('job_id') if isinstance(note_pipeline,dict) else note_pipeline['job_id'] if note_pipeline else None
        if job_id:
            job=self.db.execute('SELECT result FROM cloud_jobs WHERE id=?',(job_id,)).fetchone()
            try:
                quality=(json.loads(job['result']) if job and job['result'] else {}).get('quality') or {}
                reference_retrieval=quality.get('referenceRetrieval') or []
            except (TypeError,ValueError):
                reference_retrieval=[]
        hit_index={(hit.get('materialId'),hit.get('page')):hit for group in reference_retrieval for hit in (group.get('hits') or []) if hit.get('selected')}
        if hit_index:
            for material in materials:
                for page in (material.get('usageReport') or {}).get('pageMap') or []:
                    match=re.search(r'\d+',page.get('page') or '')
                    hit=hit_index.get((material['id'],int(match.group()))) if match else None
                    if hit:page.update(reason=hit.get('reason'),score=hit.get('score'),selected=True)
        transcript_report=[]
        audio_jobs=self.rows("SELECT id,result,snapshot FROM cloud_jobs WHERE action='audio' AND status='completed' AND result IS NOT NULL ORDER BY created DESC,rowid DESC")
        for material in materials:
            role=material.get('materialRole') or {}
            if role.get('role')!='lecture' or not material['segments']: continue
            text='\n'.join(segment['text'] or '' for segment in material['segments'])
            linked=self.db.execute("SELECT audio_id FROM material_audio WHERE material_id=? AND audio_id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(material['id'],)).fetchone()
            asr=None
            if linked:
                for job in audio_jobs:
                    try:
                        if json.loads(job['snapshot']).get('reviewClip') or json.loads(job['snapshot']).get('audioId')!=linked['audio_id']: continue
                        spans=json.loads(job['result']).get('segments',[])
                    except (TypeError,ValueError): continue
                    asr_text='\n'.join(span.get('text') or '' for span in spans)
                    asr=dict(jobId=job['id'],segments=len(spans),chars=len(re.sub(r'\s+','',asr_text)),similarity=text_similarity(text,asr_text))
                    break
            transcript_report.append(dict(materialId=material['id'],name=material['name'],segments=len(material['segments']),
                reviewed=sum(bool(segment['reviewed']) for segment in material['segments']),chars=len(re.sub(r'\s+','',text)),
                primary=bool(role.get('primary')),linkedAudioId=linked['audio_id'] if linked else None,asr=asr))
        if transcript_report:
            explicit=[item for item in transcript_report if item['primary']]
            chosen=explicit[0] if explicit else max(transcript_report,key=lambda item:(item['reviewed']/max(1,item['segments']),item['chars']))
            for item in transcript_report:
                item['recommended']=item['materialId']==chosen['materialId']
                item['reason']=('你已设为主转写' if item['primary'] else '按已确认比例和覆盖字数推荐') if item['recommended'] else '对照转写'
        pending_imports=self.pipeline_store.unprocessed_imports(self,lesson_id,materials) if hasattr(self,'pipeline_store') else []
        duration_minutes=self.lesson_duration(lesson_id)
        card_context=self.card_context.get(self,lesson_id)
        if segments_for:
            # The review screen edits one material at a time; shipping every
            # other material's segments was the bulk of the payload. Compute
            # all counts, page maps and transcript reports first: they depend
            # on the complete segment lists.
            for material in materials:
                if material['id'] == segments_for: continue
                material['segmentCount'] = len(material['segments'])
                material['reviewedCount'] = sum(1 for span in material['segments'] if span['reviewed'])
                material['segments'] = []
                material['archivedSegments'] = []
        return {'lesson': lesson, 'materials': materials, 'blocks': blocks,'unprocessedImportIds':pending_imports,'automaticNotes':dict(note_pipeline) if note_pipeline else None,'referenceRetrieval':reference_retrieval,'notesMode':lesson_notes_mode,'transcriptReport':transcript_report,'durationMinutes':duration_minutes,'cardTarget':self.card_target(duration_minutes),'cardContext':card_context}

    def create_course(self, name):
        name = str(name).strip()[:120]
        if not name: raise ValueError('请输入课程名称')
        item = {'id': identifier(), 'name': name, 'created': now()}
        with self.db: self.db.execute('INSERT INTO courses VALUES(:id,:name,:created)', item)
        return item

    def create_lesson(self, course_id, title, chapter='未分章'):
        self.exists('courses', course_id)
        title, chapter = str(title).strip()[:200], str(chapter).strip()[:120] or '未分章'
        if not title: raise ValueError('请输入课次标题')
        item = {'id': identifier(), 'course_id': course_id, 'title': title, 'chapter': chapter, 'created': now()}
        with self.db: self.db.execute('INSERT INTO lessons VALUES(:id,:course_id,:title,:chapter,:created)', item)
        return item

    def lesson_mode(self, lesson_id):
        self.exists('lessons', lesson_id)
        row = self.db.execute('SELECT mode FROM lesson_modes WHERE lesson_id=?', (lesson_id,)).fetchone()
        return row['mode'] if row else 'classroom'

    def lesson_duration(self, lesson_id):
        self.exists('lessons', lesson_id)
        row = self.db.execute('SELECT duration_minutes FROM lesson_meta WHERE lesson_id=?', (lesson_id,)).fetchone()
        if row and row['duration_minutes']: return int(row['duration_minutes'])
        timing = self.db.execute('''SELECT MAX(t.end) AS finish FROM segment_times t JOIN segments s ON s.id=t.segment_id
            JOIN materials m ON m.id=s.material_id WHERE m.lesson_id=? AND s.active=1''', (lesson_id,)).fetchone()
        seconds = float(timing['finish'] or 0) if timing else 0
        if seconds > 20000: seconds /= 1000
        if seconds >= 60: return max(5, min(300, round(seconds / 60)))
        chars = self.db.execute('''SELECT COALESCE(SUM(LENGTH(s.text)),0) AS chars FROM segments s JOIN materials m ON m.id=s.material_id
            WHERE m.lesson_id=? AND s.active=1''', (lesson_id,)).fetchone()['chars']
        return max(5, min(300, round(chars / 220))) if chars else 90

    def card_target(self, minutes):
        center = max(6, min(18, (int(minutes or 90) + 7) // 8))
        return {'min': max(6, center - 1), 'max': min(18, center + 3)}

    def set_lesson_duration(self, lesson_id, minutes):
        self.exists('lessons', lesson_id)
        try: minutes = int(minutes)
        except (TypeError, ValueError): raise ValueError('课时长度应为分钟数')
        if minutes < 5 or minutes > 300: raise ValueError('课时长度应在 5 到 300 分钟之间')
        with self.db:
            self.db.execute('INSERT INTO lesson_meta(lesson_id,duration_minutes) VALUES(?,?) ON CONFLICT(lesson_id) DO UPDATE SET duration_minutes=excluded.duration_minutes', (lesson_id, minutes))
        return self.lesson(lesson_id)

    def set_lesson_mode(self, lesson_id, mode):
        self.exists('lessons', lesson_id)
        mode = str(mode or '').strip()
        if mode not in {'classroom', 'courseware', 'hybrid'}:
            raise ValueError('生成模式应为课堂转写、仅课件或课件骨架加录音补充')
        with self.db:
            self.db.execute('INSERT INTO lesson_modes(lesson_id,mode) VALUES(?,?) ON CONFLICT(lesson_id) DO UPDATE SET mode=excluded.mode', (lesson_id, mode))
        return self.lesson(lesson_id)

    def set_primary_transcript(self, lesson_id, material_id):
        self.exists('lessons', lesson_id)
        target = self.exists('materials', material_id)
        if target['lesson_id'] != lesson_id: raise ValueError('资料不属于本课')
        if self.material_roles.purpose(self, target)['role'] != 'lecture':
            raise ValueError('只有课堂主源可以设为主转写')
        with self.db:
            for material in self.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (lesson_id,)):
                current = self.material_roles.purpose(self, material)
                if current['role'] != 'lecture': continue
                desired = material['id'] == material_id
                if bool(current.get('primary')) == desired: continue
                self.db.execute('''INSERT INTO material_usage(material_id,use_json,scope_json,primary_flag,duplicate_of,note) VALUES(?,?,?,?,?,?)
                    ON CONFLICT(material_id) DO UPDATE SET primary_flag=excluded.primary_flag''',
                    (material['id'], '{}', '{}', int(desired), None, ''))
                self.db.execute('UPDATE material_roles SET scope_version=scope_version+1 WHERE material_id=?', (material['id'],))
                segment_ids = {segment['id'] for segment in self.rows('SELECT id FROM segments WHERE material_id=?', (material['id'],))}
                for block in self.rows('SELECT id,sources FROM blocks WHERE lesson_id=?', (lesson_id,)):
                    if segment_ids & {ref['segmentId'] for ref in json.loads(block['sources'])}:
                        self.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?', (block['id'],))
        return self.lesson(lesson_id)

    def import_material(self, lesson_id, filename):
        self.exists('lessons', lesson_id)
        source = Path(filename).resolve()
        suffix = source.suffix.lower()
        kinds = {'.txt': 'text', '.md': 'text', '.srt': 'text', '.vtt': 'text', '.docx': 'text', '.pdf': 'pdf', '.pptx': 'slides', '.m4a': 'audio', '.mp3': 'audio', '.jpg': 'image', '.jpeg': 'image', '.png': 'image'}
        if suffix not in kinds: raise ValueError('不支持的资料格式，请选择文字、课件、PDF、图片或录音')
        if not source.is_file(): raise ValueError('文件已不存在或当前无法读取，请检查后重新选择')
        if source.stat().st_size > 1024 * 1024 * 1024: raise ValueError('单个文件不能超过 1 GB')
        material_id = identifier()
        kind = kinds[suffix]
        with source.open('rb') as stream:
            digest=hashlib.file_digest(stream,'sha256').hexdigest()
        existing=self.db.execute("SELECT id FROM materials WHERE lesson_id=? AND name=? AND kind=? AND hash=? AND status NOT IN ('failed','importing') AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY created DESC LIMIT 1",(lesson_id,source.name,kind,digest)).fetchone()
        if existing:return {**self.lesson(lesson_id),'importedIds':[],'reusedIds':[existing['id']]}
        target = self.root / ('temporary-images' if kind == 'image' else 'materials') / (material_id + suffix)
        shutil.copyfile(source, target)
        with self.db:
            self.db.execute('INSERT INTO materials VALUES(?,?,?,?,?,?,?,?,?)', (material_id, lesson_id, source.name, kind, str(target), 'importing', None, digest, now()))
        try:
            pages = []; timed = []
            docx_sections = []
            docx_section_rows = []
            if kind == 'text':
                if suffix == '.docx':
                    from docx import Document
                    doc = Document(target)
                    parts=[];offset=0
                    for paragraph in doc.paragraphs:
                        value=math_document.docx_paragraph(paragraph)
                        if parts:offset+=1
                        style=(getattr(paragraph.style,'name','') or '') if paragraph.style else ''
                        if style.startswith('Heading') or style in {'Title'}:
                            title=' '.join(value.split()).strip()
                            if title:docx_sections.append((offset,title))
                        parts.append(value);offset+=len(value)
                    text = '\n'.join(parts)
                    text += '\n' + '\n'.join('\t'.join('\n'.join(math_document.docx_paragraph(p) for p in cell.paragraphs) for cell in row.cells) for table in doc.tables for row in table.rows)
                else:
                    raw = target.read_bytes()
                    try: text = raw.decode('utf-8-sig')
                    except UnicodeDecodeError:
                        try: text = raw.decode('utf-16') if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else raw.decode('gb18030')
                        except UnicodeDecodeError: raise ValueError('文字编码无法识别，请另存为 UTF-8')
                text=text.replace('\r\n','\n').replace('\r','\n')
                if suffix in {'.srt', '.vtt'}:
                    timed = self.review_store.subtitles(text)
                    pages = [(page, body) for page, body, _, _ in timed]
                else:
                    paragraphs = [part.strip() for part in re.split(r'\n\s*\n', text.strip()) if part.strip()]
                    for i,part in enumerate(paragraphs):
                        label=f'第 {i+1} 段' if len(paragraphs)>1 else '全文';chunks=[]
                        while len(part)>6000:
                            end=1400;boundary=max(part.rfind('\n',0,end),part.rfind('。',0,end),part.rfind('；',0,end))
                            if boundary>700:end=boundary+1
                            chunks.append(part[:end]);part=part[end:]
                        chunks.append(part)
                        pages.extend((label+(f' · 片段{j+1}' if len(chunks)>1 else ''),text) for j,text in enumerate(chunks))
                    pages=pages or [('全文','')]
                    if docx_sections:
                        cursor=0;current_index=-1
                        for _,body in pages:
                            at=text.find(body,cursor)
                            if at<0:at=cursor
                            while current_index+1<len(docx_sections) and docx_sections[current_index+1][0]<=at:current_index+=1
                            title=docx_sections[current_index][1] if current_index>=0 else '正文'
                            docx_section_rows.append((title,current_index+1 if current_index>=0 else 0))
                            cursor=at+len(body)
            elif kind == 'pdf':
                pdf_pages=self.pdf_material.extract(target)
                pages=[(p['page'],p['text']) for p in pdf_pages]
            elif kind == 'slides':
                slide_pages=self.slide_material.extract(target)
                pages=[(p['page'],p['text']) for p in slide_pages]
            elif kind == 'image':
                pages = [('照片识别文字', '')]
            status = 'needs_ai' if kind in {'image', 'audio'} or (pages and not any(t for _, t in pages)) else 'review'
            with self.db:
                for i, (page, text) in enumerate(pages):
                    segment_id=identifier()
                    self.db.execute('INSERT INTO segments(id,material_id,position,page,original,text) VALUES(?,?,?,?,?,?)', (segment_id, material_id, i, page, text, text))
                    if docx_section_rows and i<len(docx_section_rows):
                        self.db.execute('INSERT OR REPLACE INTO segment_sections VALUES(?,?,?)',(segment_id,docx_section_rows[i][0],docx_section_rows[i][1]))
                    if timed: self.db.execute('INSERT INTO segment_times VALUES(?,?,?,?)',(segment_id,timed[i][2],timed[i][3],'字幕时间戳'))
                    if kind=='pdf':self.db.execute('INSERT INTO pdf_pages VALUES(?,?,?,0)',(segment_id,int(pdf_pages[i]['visual']),pdf_pages[i]['text']))
                    if kind=='slides':self.db.execute('INSERT INTO slide_pages VALUES(?,?,?,0)',(segment_id,slide_pages[i]['text'],json.dumps(slide_pages[i]['payload'],ensure_ascii=False)))
                self.db.execute('UPDATE materials SET status=? WHERE id=?', (status, material_id))
                if kind=='pdf':self.db.execute('INSERT OR REPLACE INTO pdf_scan_versions VALUES(?,?)',(material_id,self.pdf_material.VERSION))
        except Exception as error:
            message = str(error) if isinstance(error, ValueError) else '解析失败，请检查文件是否损坏或受保护'
            with self.db: self.db.execute('UPDATE materials SET status=?,error=? WHERE id=?', ('failed', message, material_id))
        return {**self.lesson(lesson_id),'importedIds':[material_id]}

    def save_segment(self, segment_id, text, expected_version):
        segment = self.exists('segments', segment_id)
        if not segment['active']: raise ValueError('此片段属于旧识别稿，请使用当前校对结果')
        if segment['version'] != expected_version: raise ValueError('资料已在其他操作中修改，请刷新后重试')
        if len(text) > 500000: raise ValueError('单段文字过长，请拆分')
        if text == segment['text']: return segment
        with self.db:
            self.db.execute('UPDATE segments SET text=?, reviewed=0,version=version+1 WHERE id=?', (text, segment_id))
            # The person rewrote this line, so anchored AI suggestions no longer
            # match it. Retire them now; do not leave cleanup as another button.
            self.review_store.retire_stale(self, segment_id)
            self.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?',(segment_id,))
            for block in self.rows('SELECT id,sources FROM blocks'):
                if any(s['segmentId'] == segment_id for s in json.loads(block['sources'])):
                    self.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?', (block['id'],))
            self.db.execute('UPDATE materials SET status=? WHERE id=?', ('review', segment['material_id']))
        return self.exists('segments', segment_id)

    def confirm_segment(self, segment_id, expected_version):
        segment = self.exists('segments', segment_id)
        if not segment['active']: raise ValueError('此片段属于旧识别稿，请使用当前校对结果')
        if segment['version'] != expected_version: raise ValueError('资料已修改，请保存最新文字后再确认')
        if not segment['text'].strip(): raise ValueError('空白内容不能标为已校对')
        self.review_store.assert_resolved(self,segment)
        material = self.exists('materials', segment['material_id'])
        with self.db:
            self.db.execute('UPDATE segments SET reviewed=1 WHERE id=?', (segment_id,))
            self.review_store.retire_stale(self, segment_id)
            self.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'manual')",(segment_id,))
        pending = self.db.execute('SELECT COUNT(*) FROM segments WHERE material_id=? AND reviewed=0 AND active=1', (material['id'],)).fetchone()[0]
        if not pending:
            status = 'confirmed'
            if material['kind'] == 'image' and material['path']:
                path = Path(material['path']).resolve()
                if not path.is_relative_to((self.root / 'temporary-images').resolve()): raise ValueError('临时图片位置异常')
                try:
                    self.note_images.retain_source(self,material,segment_id)
                    path.unlink(missing_ok=True)
                except OSError:
                    status = 'cleanup_failed'
                else:
                    with self.db: self.db.execute('UPDATE materials SET path=NULL WHERE id=?', (material['id'],))
            with self.db: self.db.execute('UPDATE materials SET status=? WHERE id=?', (status, material['id']))
        self.pipeline_store.after_review(self,material['id'])
        return self.exists('segments', segment_id)

    def review_material(self, material_id, entries, confirm=False):
        """Save all current source segments atomically, retaining IDs and timings."""
        material = self.exists('materials', material_id)
        if material['kind'] not in {'slides','text','audio','pdf'}: raise ValueError('此资料类型不支持整份文字校对')
        current = self.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id', (material_id,))
        if not current or not isinstance(entries, list) or len(entries) != len(current):
            raise ValueError('资料片段数量已变化，请刷新后重新校对')
        lookup = {row['id']: row for row in current}
        if not all(isinstance(e, dict) and isinstance(e.get('segmentId'), str) for e in entries) or len({e['segmentId'] for e in entries}) != len(current):
            raise ValueError('资料片段标识重复或无效')
        for entry in entries:
            row = lookup.get(entry.get('segmentId'))
            if row is None or row['version'] != entry.get('expectedVersion'):
                raise ValueError('资料已在其他操作中修改，本次修改未保存，请刷新后重试')
            if not isinstance(entry.get('text'), str) or len(entry['text']) > 500000:
                raise ValueError('单段文字无效或过长')
        has_text = lambda text: bool(re.sub(r'(?m)^备注[：:]\s*$', '', text).strip())
        if confirm and not any(has_text(entry['text']) for entry in entries):
            raise ValueError('没有可确认的文字片段，请先补充资料内容')
        if confirm: self.review_store.assert_material_resolved(self,material_id)
        changed = {entry['segmentId'] for entry in entries if entry['text'] != lookup[entry['segmentId']]['text']}
        with self.db:
            for entry in entries:
                row = lookup[entry['segmentId']]
                reviewed = int(has_text(entry['text'])) if confirm else (0 if row['id'] in changed else row['reviewed'])
                self.db.execute('UPDATE segments SET text=?,reviewed=?,version=version+? WHERE id=?',
                                (entry['text'], reviewed, int(row['id'] in changed), row['id']))
                if confirm:self.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'manual')",(row['id'],))
                elif row['id'] in changed:self.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?',(row['id'],))
                if confirm or row['id'] in changed:self.review_store.retire_stale(self,row['id'])
            if changed:
                for block in self.rows('SELECT id,sources FROM blocks'):
                    if changed & {source['segmentId'] for source in json.loads(block['sources'])}:
                        self.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?', (block['id'],))
            pending = self.db.execute('SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND reviewed=0', (material_id,)).fetchone()[0]
            self.db.execute('UPDATE materials SET status=? WHERE id=?', ('review' if pending else 'confirmed', material_id))
        if confirm:self.pipeline_store.after_review(self,material_id)
        return self.lesson(material['lesson_id'])

    def add_block(self, lesson_id):
        self.exists('lessons', lesson_id)
        block_id = identifier()
        position = self.db.execute('SELECT COALESCE(MAX(position),-1)+1 FROM blocks WHERE lesson_id=?', (lesson_id,)).fetchone()[0]
        content,_ = self.card_blocks.prepare(text_document(''), block_id, [], 1)
        with self.db:
            self.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,1,0,?)', (block_id, lesson_id, '新知识点', '概念', json.dumps(content, ensure_ascii=False), '[]', position, now()))
            self.card_blocks.rebuild(self, block_id, content, 1, [])
        return self.lesson(lesson_id)

    def save_block(self, block_id, title, kind, content, sources, expected_version):
        block = self.exists('blocks', block_id)
        if block['version'] != expected_version: raise ValueError('笔记版本发生变化，请刷新后重试；编辑内容尚未覆盖')
        content = self.focus_store.strip_marks(content)
        # The editor schema drops doc-level attrs, so an edited rich card loses
        # its marker; re-stamp it from the stored body before validating.
        stored = json.loads(block['content'])
        rich = isinstance(stored, dict) and isinstance(stored.get('attrs'), dict) and bool(stored['attrs'].get('richCardVersion'))
        if rich and isinstance(content, dict):
            attrs = content.get('attrs') if isinstance(content.get('attrs'), dict) else {}
            attrs['richCardVersion'] = 1
            content['attrs'] = attrs
        validate_document(content)
        self.note_images.validate(self,content,block['lesson_id'])
        if not title.strip(): raise ValueError('知识块需要标题')
        if kind not in {'概念', '结构', '功能', '机制', '比较', '实验', '推导', '例题', '待确认'}: raise ValueError('知识块类型无效')
        checked = [];stale = False
        previous={ref['segmentId']:ref for ref in json.loads(block['sources'])}
        for source_id in dict.fromkeys(sources):
            try:segment = self.exists('segments', source_id)
            except ValueError:
                raw=self.db.execute('SELECT material_id FROM segments WHERE id=?',(source_id,)).fetchone()
                if source_id in previous and raw and self.features_store.is_deleted(self,'materials',raw['material_id']):
                    # Editing the surviving note must not require restoring its
                    # deleted source or falsely reconfirm that citation.
                    checked.append(previous[source_id]);stale=True;continue
                raise
            material = self.exists('materials', segment['material_id'])
            if material['lesson_id'] != block['lesson_id'] or not segment['reviewed'] or not segment['active']:
                raise ValueError('出处必须是本课已校对的资料片段')
            checked.append({'segmentId': source_id, 'version': segment['version']})
        version = block['version'] + 1
        content, _ = self.card_blocks.prepare(content, block_id, checked, version)
        with self.db:
            self.db.execute('INSERT INTO revisions VALUES(?,?,?,?)', (identifier(), block_id, json.dumps(block, ensure_ascii=False), now()))
            self.db.execute('UPDATE blocks SET title=?,kind=?,content=?,sources=?,version=version+1,source_stale=?,updated=? WHERE id=?', (title.strip()[:200], kind, json.dumps(content, ensure_ascii=False), json.dumps(checked), int(stale), now(), block_id))
            # Only blocks the person actually changed become personal; untouched
            # blocks remain replaceable by a future generated merge.
            self.card_blocks.rebuild(self, block_id, content, version, checked, mark_changed_manual=True)
            self.focus_store.prune(self, block_id, content)
        return self.lesson(block['lesson_id'])

    def move_block(self, block_id, direction):
        block = self.exists('blocks', block_id)
        ids = [x['id'] for x in self.lesson(block['lesson_id'])['blocks']]
        index = ids.index(block_id)
        dest = index + (-1 if direction == 'up' else 1)
        if direction not in {'up', 'down'}: raise ValueError('移动方向无效')
        if 0 <= dest < len(ids):
            ids[index], ids[dest] = ids[dest], ids[index]
            with self.db:
                for i, value in enumerate(ids): self.db.execute('UPDATE blocks SET position=? WHERE id=?', (i, value))
        return self.lesson(block['lesson_id'])

    def revisions(self, block_id):
        self.exists('blocks', block_id)
        revisions = self.rows('SELECT * FROM revisions WHERE block_id=? ORDER BY created DESC LIMIT 30', (block_id,))
        for row in revisions:
            row['snapshot'] = json.loads(row['snapshot'])
            row['snapshot']['content'] = json.loads(row['snapshot']['content'])
            important = 1 if int(row['snapshot'].get('important') or 0) == 1 else 0
            row['snapshot']['important'] = important
            row['snapshot']['importance_note'] = row['snapshot'].get('importance_note', '') if important else ''
        return revisions

    def restore(self, block_id, revision_id, expected_version):
        block = self.exists('blocks', block_id)
        row = self.db.execute('SELECT snapshot FROM revisions WHERE id=? AND block_id=?', (revision_id, block_id)).fetchone()
        if not row: raise ValueError('历史版本不存在')
        old = json.loads(row[0])
        # Restore text without asserting that historical citations remain confirmed.
        self.save_block(block_id, old['title'], old['kind'], json.loads(old['content']), [], expected_version)
        important = 1 if int(old.get('important') or 0) == 1 else 0
        with self.db:self.db.execute('INSERT OR REPLACE INTO block_flags VALUES(?,?,?,?)',(block_id,important,old.get('importance_note','') if important else '',now()))
        return self.lesson(block['lesson_id'])

    def citation_text(self, block):
        citations = {}
        for source in block['sources']:
            row = self.db.execute('SELECT s.*,m.name FROM segments s JOIN materials m ON s.material_id=m.id WHERE s.id=?', (source['segmentId'],)).fetchone()
            if row:
                changed = '（资料已删除，可从回收站恢复）' if self.features_store.is_deleted(self,'materials',row['material_id']) else '（出处需重新核对）' if row['version'] != source['version'] or not row['reviewed'] or not row['active'] else ''
                group=citations.setdefault(row['material_id'],dict(name=row['name'],pages=[]))
                page=row['page']+changed
                if page not in group['pages']:group['pages'].append(page)
        return '；'.join(group['name']+' · '+'、'.join(group['pages']) for group in citations.values()) or '人工笔记，尚未关联资料出处'

    def export_lesson(self, lesson_id, format):
        data = self.lesson(lesson_id)
        course = self.exists('courses', data['lesson']['course_id'])
        title = data['lesson']['title']
        if not data['blocks']: raise ValueError('本课尚无知识块，请先添加笔记')
        if format == 'markdown':
            media={}
            output = f'# {title}\n\n{course["name"]} / {data["lesson"]["chapter"]}\n\n'
            for block in data['blocks']:
                content=self.note_images.resolved(self,block['content'],lesson_id,media)
                output += f'<a id="card-{block["id"]}"></a>\n\n## {"★ 重点 · " if block["important"] else ""}{title_text.display_title(block["title"])}\n\n{render_markdown(content)}\n出处：{self.citation_text(block)}\n\n'
                output += '\n'.join(f'我的批注（{a["created"]}）：{a["text"]}\n' for a in block.get('annotations',[]))
                output += '\n'.join(f'关联知识：[{a["title"]}](note-assistant://card/{a["targetId"]})\n' for a in block.get('links',[]))+'\n---\n\n'
            return {'content': output, 'title': title,'assets':media}
        if format == 'html':
            body = f'<h1>{html.escape(title)}</h1><p class="meta">{html.escape(course["name"])} / {html.escape(data["lesson"]["chapter"])}</p>'
            for block in data['blocks']:
                extras=''.join('<p class="annotation">我的批注（'+html.escape(a['created'])+'）：'+html.escape(a['text'])+'</p>' for a in block.get('annotations',[]))
                if block.get('links'):extras+='<p class="card-links">关联知识：'+' · '.join('<a href="note-assistant://card/'+a['targetId']+'">'+html.escape(a['label'] or a['title'])+'</a>' for a in block['links'])+'</p>'
                columns='card-body dense' if len(self.document_text(block['content']))>650 else 'card-body'
                content=self.note_images.resolved(self,block['content'],lesson_id)
                card_html=render_html(content)
                if '<figure' in card_html:columns='card-body illustrated'
                # The complete card, including its references, shares one column flow.
                body += '<section id="card-'+block['id']+'"><h2>' + ('★ 重点 · ' if block['important'] else '') + html.escape(title_text.display_title(block['title'])) + '</h2><div class="'+columns+'">' + card_html + extras+'<p class="source">出处：' + html.escape(self.citation_text(block)) + '</p></div></section>'
            return {'content': '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>@page{size:A4 landscape;margin:12mm}body{font-family:"Microsoft YaHei",sans-serif;color:#263b48;line-height:1.65;font-size:10.5pt}h1{font-size:14pt;margin:0 0 3pt}h2{font-size:15pt;break-after:avoid;background:#f0edf7;border-bottom:2px solid #bcb2d6;padding:8px 16px;margin:0 0 10px}h3{break-after:avoid}.meta,.source{font-size:9pt;color:#536776}p{orphans:3;widows:3}section{border:1px solid #bcb2d6;padding:0 18px 16px;margin-top:12pt;break-before:page;break-inside:avoid}.card-body{columns:2;column-gap:28px}.card-body h2{background:none;border:none;padding:0;font-size:12pt;margin:6pt 0 3pt}.card-body h3{font-size:11pt;margin:6pt 0 3pt}section:first-of-type{break-before:auto;margin-top:6pt}.meta{margin:2pt 0 10pt}.card-body p{margin:5pt 0}.card-body ul,.card-body ol{margin:5pt 0;padding-left:20px}.card-body li{margin:2pt 0}.card-body.dense{columns:3;font-size:10pt;line-height:1.5}.dense h2{font-size:11.5pt}.dense h3{font-size:10.5pt}.card-body.dense-table{columns:2}.card-body table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:10pt;break-inside:avoid}.card-body td:first-child,.card-body th:first-child{width:22%}.card-body td,.card-body th{overflow-wrap:anywhere;border:1px solid #ccd1da;padding:4px}.source{border-top:1px solid #ddd;font-size:7.5pt;line-height:1.25;padding-top:3px;margin:3px 0 0}.annotation{white-space:pre-wrap}.card-links{font-size:8.5pt;line-height:1.6;margin:6pt 0;border-top:1px solid #e0e3e8;padding-top:8px}a{color:#6554a4}pre{white-space:pre-wrap}img{max-width:100%}.illustrated{columns:1;max-width:100%}.note-figure{margin:10px auto;max-width:540px;break-inside:avoid;text-align:center}.note-figure img{max-width:100%;max-height:64mm;object-fit:contain;cursor:zoom-in}.note-figure figcaption{font-size:9pt;color:#536776}.note-figure small{display:block}.note-details{padding:8px 12px;background:#f4f6f9;margin:12px 0;font-size:10pt;break-inside:auto}.note-details summary{font-weight:bold}</style><body>' + body + (self.note_images.export_viewer() if '<figure class="note-figure">' in body else '') + '</body></html>', 'title': title}
        raise ValueError('导出格式无效')

    def export_map(self, course_id):
        cards=self.card_store.export_map(self,course_id)
        if cards:return cards
        generated = self.cloud_store.export_map(self, course_id)
        if generated:
            return generated
        course = self.exists('courses', course_id)
        root = ET.Element('map', version='1.0.1')
        node = ET.SubElement(root, 'node', ID='ID_' + course_id, TEXT=course['name'])
        chapters = {}
        for lesson in self.rows("SELECT * FROM lessons WHERE course_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY created,id", (course_id,)):
            for block in self.lesson(lesson['id'])['blocks']:
                chapter = lesson['chapter']
                if chapter not in chapters:
                    chapter_id = hashlib.sha256(chapter.encode()).hexdigest()[:20]
                    chapters[chapter] = ET.SubElement(node, 'node', ID='ID_CH_' + chapter_id, TEXT=chapter, POSITION='right')
                child = ET.SubElement(chapters[chapter], 'node', ID='ID_' + block['id'], TEXT=('★ ' if block['important'] else '')+title_text.display_title(block['title']))
                rich = ET.SubElement(child, 'richcontent', TYPE='NOTE')
                container = ET.SubElement(rich, 'html')
                ET.SubElement(container, 'head')
                body = ET.SubElement(container, 'body')
                for text in [block['kind'], *document_text(block['content']).splitlines(), '课次：' + lesson['title'], '出处：' + self.citation_text(block)]:
                    ET.SubElement(body, 'p').text = text
        if not chapters: raise ValueError('课程尚无知识块，请先添加笔记')
        return {'content': ET.tostring(root, encoding='unicode', xml_declaration=False), 'title': course['name']}

    def export_docx(self, lesson_id, destination, formula_mathml=None):
        from docx import Document
        from docx.shared import Pt, Cm, RGBColor
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        data = self.lesson(lesson_id)
        if not data['blocks']: raise ValueError('本课尚无知识块，请先添加笔记')
        target = Path(destination).resolve()
        if target.suffix.lower() != '.docx' or not target.parent.is_dir(): raise ValueError('请选择有效的 Word 保存位置')
        doc = Document()
        section = doc.sections[0]
        section.page_width, section.page_height = Cm(21), Cm(29.7)
        section.top_margin = section.bottom_margin = Cm(2)
        section.left_margin = section.right_margin = Cm(2.2)
        for name in ['Normal', 'Title', 'Heading 1', 'Heading 2', 'Heading 3', 'List Bullet', 'List Number', 'Quote']:
            style = doc.styles[name]
            style.font.name = 'Microsoft YaHei'
            style.element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), 'Microsoft YaHei')
        normal = doc.styles['Normal']
        normal.font.size = Pt(11)
        normal.paragraph_format.space_after = Pt(8)
        normal.paragraph_format.line_spacing = 1.5
        doc.add_heading(data['lesson']['title'], 0)
        course = self.exists('courses', data['lesson']['course_id'])
        doc.add_paragraph(course['name'] + ' / ' + data['lesson']['chapter'])

        def inline(paragraph, node):
            if node['type'] in {'inlineMath','blockMath'}:
                latex=node['attrs']['latex']
                try:paragraph._p.append(math_export.omml((formula_mathml or {})[latex]))
                except (KeyError,ValueError,ET.ParseError):paragraph.add_run(math_document.formula_text(node))
            elif node['type'] == 'text':
                run = paragraph.add_run(node.get('text', ''))
                for mark in node.get('marks', []):
                    if mark['type'] == 'bold': run.bold = True
                    elif mark['type'] == 'italic': run.italic = True
                    elif mark['type'] == 'underline': run.underline = True
                    elif mark['type'] == 'strike': run.font.strike = True
                    elif mark['type']=='subscript':run.font.subscript=True
                    elif mark['type']=='superscript':run.font.superscript=True
                    elif mark['type'] == 'code': run.font.name = 'Consolas'
                    elif mark['type'] in {'highlight','aiHighlight'}:
                        shade=OxmlElement('w:shd');shade.set(qn('w:fill'),'FFF0AC' if mark['type']=='highlight' else 'DCEFFF');run._r.get_or_add_rPr().append(shade)
            elif node['type'] == 'hardBreak': paragraph.add_run().add_break()
            else:
                for child in node.get('content', []): inline(paragraph, child)

        def append(node, list_style=None, depth=0):
            kind = node['type']
            if kind in {'bulletList', 'orderedList'}:
                for child in node.get('content', []): append(child, 'List Number' if kind == 'orderedList' else 'List Bullet', depth)
            elif kind in {'doc', 'listItem', 'blockquote'}:
                for i, child in enumerate(node.get('content', [])):
                    append(child, 'Quote' if kind == 'blockquote' else list_style if i == 0 else None, depth + (1 if kind == 'listItem' else 0))
            elif kind in {'paragraph', 'heading', 'codeBlock','blockMath'}:
                style = ('Heading ' + str(min(3, max(1, int(node.get('attrs', {}).get('level', 2)))))) if kind == 'heading' else list_style
                paragraph = doc.add_paragraph(style=style)
                if depth > 1: paragraph.paragraph_format.left_indent = Cm(min(5, depth - 1) * .5)
                inline(paragraph, node)
                if kind == 'codeBlock':
                    for run in paragraph.runs: run.font.name = 'Consolas'
            elif kind=='noteFigure':
                row=self.note_images.asset(self,node['attrs']['imageId'])
                if row['lesson_id']!=lesson_id:raise ValueError('配图课次不一致')
                # Fit both landscape curves and tall source figures to the page.
                width=min(13.5,7*row['width']/row['height'])
                doc.add_picture(row['path'],width=Cm(width))
                paragraph=doc.add_paragraph(node['attrs'].get('caption','资料配图')+'\n'+row['source_label'])
                for run in paragraph.runs:run.font.size=Pt(9)
            elif kind=='noteDetails':
                doc.add_paragraph(node.get('attrs',{}).get('title','详细说明'),style='Heading 3')
                for child in node.get('content',[]):append(child)
            elif kind == 'horizontalRule':
                paragraph = doc.add_paragraph()
                borders = OxmlElement('w:pBdr')
                bottom = OxmlElement('w:bottom')
                bottom.set(qn('w:val'), 'single')
                bottom.set(qn('w:sz'), '4')
                bottom.set(qn('w:color'), 'D6E0EA')
                borders.append(bottom)
                paragraph._p.get_or_add_pPr().append(borders)
            elif kind == 'table':
                rows=node.get('content',[])
                if not rows:return
                table=doc.add_table(rows=0,cols=len(rows[0]['content']));table.style='Light Shading Accent 1'
                for row in rows:
                    cells=table.add_row().cells
                    for cell,source in zip(cells,row['content']):
                        for index,child in enumerate(source.get('content',[])):
                            paragraph=cell.paragraphs[0] if index==0 else cell.add_paragraph();inline(paragraph,child)
                            for run in paragraph.runs:run.font.size=Pt(10)
                        if source['type']=='tableHeader':
                            for paragraph in cell.paragraphs:
                                for run in paragraph.runs:run.bold=True
                    if any(c['type']=='tableHeader' for c in row['content']):
                        repeat=OxmlElement('w:tblHeader');table.rows[-1]._tr.get_or_add_trPr().append(repeat)

        for block in data['blocks']:
            doc.add_heading(('★ 重点 · ' if block['important'] else '')+title_text.display_title(block['title']), 1)
            append(block['content'])
            paragraph = doc.add_paragraph('出处：' + self.citation_text(block))
            for run in paragraph.runs:
                run.font.size = Pt(9)
                run.font.color.rgb = RGBColor.from_string('536776')
            for annotation in block.get('annotations',[]):
                doc.add_paragraph('我的批注（'+annotation['created']+'）：'+annotation['text'])
            for link in block.get('links',[]):
                paragraph=doc.add_paragraph('关联知识：')
                from docx.opc.constants import RELATIONSHIP_TYPE as RT
                hyperlink=OxmlElement('w:hyperlink');hyperlink.set(qn('r:id'),paragraph.part.relate_to('note-assistant://card/'+link['targetId'],RT.HYPERLINK,is_external=True))
                run=OxmlElement('w:r');value=OxmlElement('w:t');value.text=link['title'];run.append(value);hyperlink.append(run);paragraph._p.append(hyperlink)
        temporary = target.with_name('.' + identifier() + '.docx')
        try:
            doc.save(temporary)
            os.replace(temporary, target)
        finally:
            if temporary.exists(): temporary.unlink()
        return {'path': str(target)}

    def asset(self, material_id):
        material = self.exists('materials', material_id)
        if not material['path']:
            saved=self.db.execute('SELECT image_id FROM note_image_sources WHERE material_id=?',(material_id,)).fetchone()
            if saved:return {'path':self.note_images.asset(self,saved['image_id'])['path'],'kind':material['kind']}
            raise ValueError('照片原副本已在旧版本校对后清除，请重新导入原图以添加配图')
        path = Path(material['path']).resolve()
        if not path.is_relative_to(self.root) or not path.is_file(): raise ValueError('资料副本不存在')
        return {'path': str(path), 'kind': material['kind']}

    def setting(self, key, value=None):
        if not re.fullmatch(r'map_positions:[a-f0-9]{32}|provider_config|billing_config|billing_snapshot', key): raise ValueError('设置键无效')
        if value is not None:
            serialized = json.dumps(value, ensure_ascii=False)
            if len(serialized) > 500000: raise ValueError('设置内容过长')
            with self.db: self.db.execute('INSERT OR REPLACE INTO settings VALUES(?,?)', (key, serialized))
        row = self.db.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
        return json.loads(row[0]) if row else None

    def dispatch(self, method, p):
        if method=='note.figure_layout':return self.card_presentation.apply_layout(self,p['lessonId'])
        if method=='note.page_thumb':return self.page_render.dispatch(self,method,p)
        if method.startswith('search.'):return self.search.dispatch(self,method,p)
        if method.startswith('note.figure_'):return self.note_images.dispatch(self,method,p)
        if method.startswith('evidence.'):return self.evidence_store.dispatch(self,method,p)
        if method=='material.role_set':return self.material_roles.assign(self,p)
        if method=='lesson.mode_set':return self.set_lesson_mode(p['lessonId'],p.get('mode'))
        if method=='lesson.duration_set':return self.set_lesson_duration(p['lessonId'],p.get('minutes'))
        if method=='lesson.primary_set':return self.set_primary_transcript(p['lessonId'],p['materialId'])
        if method.startswith('notes.'):return self.notes_store.dispatch(self,method,p)
        if method.startswith('cardctx.'):return self.card_context.dispatch(self,method,p)
        if method.startswith('card.'):return self.card_store.dispatch(self,method,p)
        if method.startswith('atomic.'):return self.review_cards.dispatch(self,method,p)
        if method=='material.pdf_page':return self.pdf_material.render(self,p['segmentId'],p.get('region'))
        if method=='material.local_ocr':return self.pdf_material.local_recognize(self,self.exists('materials',p['materialId']))
        if method=='material.slide_images':return self.slide_material.images(self,p['segmentId'])
        if method.startswith('pipeline.'): return self.pipeline_store.dispatch(self,method,p)
        if method.startswith(('proofread.', 'review.')): return self.review_store.dispatch(self,method,p)
        if method.startswith(('trash.', 'versions.', 'study.')) or method in {'block.flag','library.backup'}:
            return self.features_store.dispatch(self, method, p)
        if method=='billing.local':
            return self.cloud_store.dispatch(self, method, p)
        if method.startswith('cloud.'):
            return self.cloud_store.dispatch(self, method, p)
        methods = {
            'overview': lambda: self.overview(),
            'course.create': lambda: self.create_course(p['name']),
            'lesson.create': lambda: self.create_lesson(p['courseId'], p['title'], p.get('chapter', '未分章')),
            'lesson.get': lambda: self.card_presentation.prepare_lesson(self,p['lessonId']) if p.get('prepareFigures') else self.lesson(p['lessonId'],p.get('segmentsFor')),
            'material.import': lambda: self.import_material(p['lessonId'], p['path']),
            'material.asset': lambda: self.asset(p['materialId']),
            'segment.save': lambda: self.save_segment(p['segmentId'], p['text'], p['expectedVersion']),
            'segment.confirm': lambda: self.confirm_segment(p['segmentId'], p['expectedVersion']),
            'material.review': lambda: self.review_material(p['materialId'], p['segments'], p.get('confirm', False)),
            'block.add': lambda: self.add_block(p['lessonId']),
            'block.save': lambda: self.save_block(p['blockId'], p['title'], p['kind'], p['content'], p['sources'], p['expectedVersion']),
            'block.move': lambda: self.move_block(p['blockId'], p['direction']),
            'block.history': lambda: self.revisions(p['blockId']),
            'block.restore': lambda: self.restore(p['blockId'], p['revisionId'], p['expectedVersion']),
            'export.lesson': lambda: self.export_lesson(p['lessonId'], p['format']),
            'export.map': lambda: self.export_map(p['courseId']),
            'export.docx': lambda: self.export_docx(p['lessonId'], p['destination'],p.get('formulaMathml')),
            'settings.get': lambda: self.setting(p['key']),
            'settings.save': lambda: self.setting(p['key'], p['value']),
        }
        if method not in methods: raise ValueError('不支持的操作')
        return methods[method]()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data-dir', required=True)
    args = parser.parse_args()
    # Debugging hook: dump every thread stack on a timer so a stuck request is visible.
    if os.environ.get('NOTE_ASSISTANT_FAULTLOG'):
        import faulthandler
        faulthandler.dump_traceback_later(int(os.environ.get('NOTE_ASSISTANT_FAULT_INTERVAL','10')), repeat=True, file=open(os.environ['NOTE_ASSISTANT_FAULTLOG'],'a',buffering=1))
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8', errors='strict')
    store = Store(args.data_dir)
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            result = store.dispatch(request['method'], request.get('params', {}))
            response = {'id': request['id'], 'ok': True, 'result': result}
        except Exception as error:
            message = str(error) if isinstance(error, (ValueError, KeyError)) else '本机处理失败，请保留资料并重试'
            response = {'id': request.get('id'), 'ok': False, 'error': message}
        payload = json.dumps(response, ensure_ascii=False)
        if os.environ.get('NOTE_ASSISTANT_TRACE'):
            try:
                with open(os.environ['NOTE_ASSISTANT_TRACE'], 'a', encoding='utf8') as trace:
                    print(request.get('method'), response.get('ok'), len(payload), file=trace)
            except Exception: pass
        print(payload, flush=True)


if __name__ == '__main__':
    main()
