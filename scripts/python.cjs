const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const python = process.env.NOTE_ASSISTANT_PYTHON || path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe');
if (!fs.existsSync(python)) {
  console.error('请先按 README 创建 Python 虚拟环境，或设置 NOTE_ASSISTANT_PYTHON。');
  process.exit(1);
}
const result = spawnSync(python, process.argv.slice(2), { stdio: 'inherit', windowsHide: true, env: {...process.env, PYTHONUTF8: '1'} });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
