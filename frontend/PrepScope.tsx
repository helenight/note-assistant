import {useEffect, useState} from 'react';
import {X} from 'lucide-react';
import type {LessonData, Material, MaterialRole, MaterialUse, PrepSelection} from './types';
import {purposeName} from './MaterialPurpose';
import {materialState} from './LessonWorkflow';
import {useDialogFocus} from './UI';

const api = window.noteAssistant;

function isReference(material: Material) {
  const role = material.materialRole || ({} as MaterialRole);
  return role.role === 'textbook' || role.contentAuthority === 'textbook'
    || role.contentAuthority === 'courseware' || role.displayRole === 'courseware';
}

function isLecture(material: Material) {
  return material.materialRole?.role === 'lecture';
}

function initialSelection(data: LessonData): PrepSelection {
  return Object.fromEntries(data.materials.map(material => {
    const role = material.materialRole || ({} as MaterialRole);
    const reference = isReference(material);
    const use = role.use || ({} as MaterialUse);
    const pending = Number(material.pdfInfo?.needsRecognition || 0) + Number(material.visualInfo?.needsRecognition || 0);
    // Default to the material's current purpose. Textbooks that only use terms
    // do not suddenly start paying for images unless the person asks for it.
    const image = reference && (!!use.figures || !!use.tables || (!material.segments?.some(segment => String(segment.text || '').trim()) && pending > 0));
    return [material.id, {selected: role.role !== 'ignore', image}];
  }));
}

function pendingPages(material: Material) {
  return Number(material.pdfInfo?.needsRecognition || 0) + Number(material.visualInfo?.needsRecognition || 0);
}

function materialDetail(material: Material) {
  const status = materialState(material);
  const pending = pendingPages(material);
  if (isReference(material) && pending) return `${purposeName(material)} · ${status} · ${pending} 页待识别`;
  return `${purposeName(material)} · ${status}`;
}

export function PrepScope({data, disabled, onClose, onStarted, onError}: {
  data: LessonData;
  disabled?: boolean;
  onClose: () => void;
  onStarted: () => void;
  onError: (error: unknown) => void;
}) {
  const [selection, setSelection] = useState<PrepSelection>(() => initialSelection(data));
  const [preview, setPreview] = useState<{items: {quoteId: string; materialId: string; name: string; action: string; reserved: number; seconds?: number; pages?: number}[]; total: number; lessonId: string} | null>(null);
  const [previewing, setPreviewing] = useState(true);
  const [starting, setStarting] = useState(false);
  const panel = useDialogFocus(() => { if (!starting) onClose(); });

  useEffect(() => {
    let active = true;
    setPreviewing(true);
    const timer = setTimeout(() => {
      void api.previewPrep(data.lesson.id, {selection})
        .then(result => { if (active) setPreview(result); })
        .catch(error => { if (active) onError(error); })
        .finally(() => { if (active) setPreviewing(false); });
    }, 280);
    return () => { active = false; clearTimeout(timer); };
  }, [data.lesson.id, selection]);

  const lectureCount = data.materials.filter(material => isLecture(material) && selection[material.id]?.selected !== false).length;
  const toggle = (material: Material, selected: boolean) => setSelection(current => ({
    ...current,
    [material.id]: {...(current[material.id] || {image: false}), selected},
  }));
  const setImage = (material: Material, image: boolean) => setSelection(current => ({
    ...current,
    [material.id]: {...(current[material.id] || {selected: true}), image},
  }));
  async function start() {
    if (disabled || starting || !lectureCount) return;
    setStarting(true);
    try {
      await api.startPrep(data.lesson.id, {selection});
      onStarted();
    } catch (error) {
      onError(error);
    } finally {
      setStarting(false);
    }
  }

  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !starting) onClose(); }}>
    <section ref={panel} className="modal prep-scope-dialog" role="dialog" aria-modal="true" aria-label="本课预校对范围" tabIndex={-1}>
      <div className="modal-header">
        <div><h2>本课预校对</h2><p className="modal-hint">选择这次要处理的资料。识别完成后会自动使用，不需要再点“采用结果”。</p></div>
        <button className="quiet icon-button" aria-label="关闭预校对范围" disabled={starting} onClick={onClose}><X size={18}/></button>
      </div>
      <div className="modal-body">
        <div className="prep-scope-list">
          {data.materials.map(material => {
            const choice = selection[material.id] || {selected: false, image: false};
            const reference = isReference(material);
            return <div className={'prep-scope-row' + (choice.selected ? ' selected' : '')} key={material.id}>
              <label className="prep-scope-check">
                <input type="checkbox" checked={choice.selected} disabled={disabled || starting} onChange={event => toggle(material, event.target.checked)}/>
                <span><strong>{material.name}</strong><small>{materialDetail(material)}</small></span>
              </label>
              {reference && <label className="prep-scope-image">图像
                <select aria-label={material.name + ' 图像识别范围'} value={choice.image ? 'figures' : 'text'} disabled={disabled || starting || !choice.selected} onChange={event => setImage(material, event.target.value === 'figures')}>
                  <option value="text">仅文字与术语</option>
                  <option value="figures">识别图表与表格</option>
                </select>
              </label>}
            </div>;
          })}
        </div>
        <div className="prep-scope-summary">
          <div className="prep-quote-list">
            {preview?.items?.length ? preview.items.map(item => <div className="prep-quote-row" key={item.quoteId}>
              <span>{item.name}</span>
              <span>{item.action === 'audio' ? '录音转写' : `图像识别${item.pages ? ` · ${item.pages} 页` : ''}`} · ¥{Number(item.reserved).toFixed(4)}</span>
            </div>) : <p className="modal-hint">{previewing ? '正在估算费用…' : '本次没有需要转写或识别的资料，确认后直接开始预校对。'}</p>}
          </div>
          <div className="budget-preview"><span>本次费用估算上限<strong>¥{Number(preview?.total || 0).toFixed(4)}</strong></span></div>
          <p className="modal-hint">只处理勾选的资料；图像识别完成后自动采用并继续预校对。失败会停在当前步骤，不会自动重试。</p>
        </div>
      </div>
      <div className="modal-footer">
        <button disabled={starting} onClick={onClose}>取消</button>
        <button className="primary" disabled={disabled || starting || previewing || !lectureCount} onClick={() => void start()}>{starting ? '正在开始…' : '开始预校对'}</button>
      </div>
    </section>
  </div>;
}
