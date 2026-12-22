import {Node} from '@tiptap/core';
export const NoteTable=Node.create({name:'table',group:'block',content:'tableRow+',isolating:true,parseHTML:()=>[{tag:'table'}],renderHTML:()=>['table',{class:'study-note-table'},['tbody',0]]});
export const NoteRow=Node.create({name:'tableRow',content:'(tableCell|tableHeader)+',parseHTML:()=>[{tag:'tr'}],renderHTML:()=>['tr',0]});
export const NoteCell=Node.create({name:'tableCell',content:'block+',isolating:true,parseHTML:()=>[{tag:'td'}],renderHTML:()=>['td',0]});
export const NoteHeader=Node.create({name:'tableHeader',content:'block+',isolating:true,parseHTML:()=>[{tag:'th'}],renderHTML:()=>['th',0]});
export const noteTables=[NoteTable,NoteRow,NoteCell,NoteHeader];
