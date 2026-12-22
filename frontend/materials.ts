import type {LessonData,Material} from './types';
export function learningMaterials(data:LessonData):Material[]{
  const attached=new Set(data.materials.filter(m=>m.kind==='text'&&m.linkedAudioId).map(m=>m.linkedAudioId));
  return data.materials.filter(m=>m.kind!=='audio'||!attached.has(m.id)).map(m=>m.kind==='audio'?{...m,kind:'text',sourceKind:'audio',linkedAudioId:m.id,name:m.name.replace(/\.[^.]+$/,'')+' · 录音对应文本'}:m);
}
export function importSelection(data:LessonData):string{
  const visible=learningMaterials(data),ids=data.importedIds||[];
  const text=visible.find(m=>m.sourceKind!=='audio'&&m.kind==='text'&&ids.includes(m.id));
  if(text)return text.id;
  for(const id of [...ids].reverse()){
    const recording=data.materials.find(m=>m.id===id&&m.kind==='audio');
    if(recording){const target=visible.find(m=>m.linkedAudioId===id);if(target)return target.id;}
    const source=visible.find(m=>m.id===id);if(source)return source.id;
  }
  return visible.at(-1)?.id||'';
}

export function importNotice(data:LessonData){
  const summary=data.importSummary;
  if(!summary)return {text:'资料已导入本机。打开这份资料即可选择要做的处理（校对或分点整理），每步都会先给出费用；录音在对应文本中用于回听。',error:false};
  const failures=summary.failures.length;
  const next=summary.imported?(summary.automatic?'成功资料已加入自动处理。':'成功资料已保存在本机。'): '请检查失败原因后重新选择文件。';
  return {text:`已导入 ${summary.imported} 份资料${failures?`，${failures} 份失败`:''}。${next}${summary.warnings.join('；')}`,error:!!(failures||summary.warnings.length),details:summary.failures};
}
