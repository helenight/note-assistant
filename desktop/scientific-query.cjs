// Public retrieval descriptors contain entity/property words, never an answer.
const clean=v=>typeof v==='string'&&v.length>=2&&v.length<=70&&/^[A-Za-z0-9 +−-]+$/.test(v)&&v.trim().split(/\s+/).length<=6;
const words=q=>[...new Set((String(q).match(/[a-zA-Z][a-zA-Z0-9+-]*/g)||[]))];
const common=new Set(['human','genome','family','isoform','isoforms','count','number','protein','proteins','activity','function','the','of','in','and','or']);
function descriptor(query,context={}){
 const list=v=>Array.isArray(v)?v:[];
 const terms=words(query),entities=list(context?.entityTerms).filter(clean).slice(0,3),properties=list(context?.propertyTerms).filter(clean).slice(0,3);
 // Old captured queries have no structured identities. Preserve both leading
 // identifiers when available; never reduce a multi-entity query to one acronym.
 if(!entities.length)for(const t of terms.slice(0,2))if(!common.has(t.toLowerCase()))entities.push(t);
 if(!properties.length)properties.push(...terms.slice(entities.length).filter(t=>!['the','of','in','and','or'].includes(t.toLowerCase())).slice(-4));
 return{entityTerms:[...new Set(entities)],propertyTerms:[...new Set(properties)]};
}
const termPattern=t=>new RegExp('(^|[^a-z0-9])'+t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'[ -]+')+'(?:[0-9]+)?(?=$|[^a-z0-9])','i');
function identityMatches(page,query,context={}){
 const {entityTerms}=descriptor(query,context);if(!entityTerms.length)return false;
 const text=page.title+' '+page.text,found=entityTerms.filter(t=>termPattern(t).test(text));
 if(!found.length)return false;
 // Full names or mixed-case identifiers are more specific than a short all-cap
 // acronym. Multiple aliases corroborate short ambiguous acronym matches.
 if(found.some(t=>/\s/.test(t)||!(/^[A-Z]{2,6}\d*$/.test(t))))return true;
 return entityTerms.length===1||found.length>=2;
}
function searchQueries(query,context={}){
 const d=descriptor(query,context),quote=t=>'"'+t+'"',entity='('+d.entityTerms.map(quote).join(' OR ')+')',property='('+d.propertyTerms.map(quote).join(' OR ')+')';
 if(!d.entityTerms.length)return[];
 const full='TITLE_ABS:('+words(query).map(quote).join(' ')+') AND SRC:MED';
 const relaxed='TITLE_ABS:'+entity+(d.propertyTerms.length?' AND TITLE_ABS:'+property:'')+' AND SRC:MED';
 // Prefer reviews for family/count questions, while retaining the full entity
 // expression. This is a search strategy, not a biological fact or answer.
 const review='TITLE_ABS:'+entity+' AND (PUB_TYPE:review OR TITLE:review) AND SRC:MED';
 return[...new Set([full,relaxed,review])];
}
module.exports={descriptor,identityMatches,searchQueries};
