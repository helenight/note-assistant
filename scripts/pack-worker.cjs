const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
for(const args of [['-m','compileall','-q','worker'],['-m','PyInstaller','--noconfirm','--clean','--onedir','--name','note-worker','--distpath','resources/python','--workpath','.build/python','--add-data','worker/assets;assets','--collect-data','rapidocr_onnxruntime','--collect-submodules','rapidocr_onnxruntime','--exclude-module','hf_xet','--hidden-import','cv2','--hidden-import','onnxruntime','--hidden-import','shapely','--hidden-import','pyclipper','worker/main.py']]){
  const result=spawnSync(process.execPath,['scripts/python.cjs',...args],{stdio:'inherit',windowsHide:true});
  if(result.status!==0)process.exit(result.status||1);
}
// Image OCR does not use OpenCV video capture; keeping its bundled FFmpeg adds
// 29 MB for no runtime path. hf_xet is only needed for remote HuggingFace
// downloads, while this worker loads the bundled BGE model with local_files_only.
const internal=path.join(__dirname,'..','resources','python','note-worker','_internal');
for(const target of [
  path.join(internal,'cv2','opencv_videoio_ffmpeg500_64.dll'),
  path.join(internal,'hf_xet'),
]){
  try{fs.rmSync(target,{recursive:true,force:true});}catch(error){console.warn('worker trim skipped',target,error.message);}
}
