// Re-run the local structure rule over stored cards (no model call, no writes).
const {execFileSync}=require('node:child_process');
const structure=require('../desktop/card-structure.cjs');
const db=require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library','courses.sqlite3');
const ids=process.argv.slice(2);
const sql=`SELECT lesson_id, result FROM cloud_jobs WHERE "action"='notes' AND status='completed' AND lesson_id IN (${ids.map(()=>'?').join(',')}) GROUP BY lesson_id HAVING created=MAX(created)`;
const rows=JSON.parse(execFileSync('node',['scripts/python.cjs','-I','-c',`
import sqlite3,json,sys
db=sys.argv[1];ids=${JSON.stringify(ids)}
c=sqlite3.connect('file:'+db+'?mode=ro',uri=True)
out=[]
for lid in ids:
    row=c.execute("select result from cloud_jobs where target=? and action='notes' and status='completed' order by created desc limit 1",(lid,)).fetchone()
    if row: out.append({'lesson':lid,'result':row[0]})
print(json.dumps(out))
`,db]).toString());
for(const row of rows){
 const blocks=JSON.parse(row.result).blocks||[];
 const check=structure.checkMany(blocks);
 const summary=structure.summarize(check);
 console.log(row.lesson.slice(0,8),'cards',summary.cards,'failed',summary.failed,JSON.stringify(summary.issueCounts));
}
