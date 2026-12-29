// V64.11: independent, durable per-field edit journal + transactional merge helpers.
// No network access in this module. Shared by the page and isolated tests.
(function(root){
  'use strict';
  const norm=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/[\s　]/g,'');
  const slots=['a','b','actual'];
  function rowMatch(rows,edit){
    const ids=edit.row.itemId?[edit.row.itemId]:[];
    const names=new Set([edit.row.itemName,edit.row.name,...(edit.aliases||[])].map(norm).filter(Boolean));
    const exact=rows.filter(r=>r&&ids.includes(r.itemId));
    if(exact.length>1)throw Error('重複盤點 ID：'+edit.row.itemId);
    if(exact.length)return exact[0];
    const hits=rows.filter(r=>r&&names.has(norm(r.itemName||r.name)));
    if(hits.length>1)throw Error('重複盤點品項：'+(edit.row.itemName||edit.row.name));
    return hits[0];
  }
  function blankRow(row){
    if('actual' in row)return {name:row.name,actual:''};
    return {...row,a:'',b:'',rawA:'',rawB:'',aPacks:'',bPacks:''};
  }
  function fieldValue(row,field){
    if(!row)return '';
    if(field==='actual')return String(row.actual??'');
    const raw=row['raw'+field.toUpperCase()]??row[field+'Packs'];
    if(raw!==''&&raw!=null)return String(raw);
    const value=row[field],factor=Number(row[field+'Factor']??1);
    return value!==''&&value!=null&&factor?String(Number(value)/factor):'';
  }
  function sameValue(a,b){return String(a)===String(b)||(a!==''&&b!==''&&Number.isFinite(Number(a))&&Number(a)===Number(b))}
  function applyEdits(base,identity,edits,template=[],checkConflicts=false){
    const out={...identity,...base,rows:(base?.rows||[]).map(r=>({...r})),syncClients:{...(base?.syncClients||{})}};
    // Old documents may only contain some rows; preserve all remote rows, and
    // seed missing prep rows in their original order for Weekly's readers.
    if(identity.formType==='prep'&&template.length){
      const old=out.rows;
      out.rows=template.map(r=>rowMatch(old,{row:r})||blankRow(r));
      out.rows.push(...old.filter(r=>!out.rows.includes(r)));
    }
    let changed=false;
    for(const edit of edits){
      if((out.syncClients[edit.client]||0)>=edit.seq)continue;
      if(edit.field==='person')out.person=edit.value;
      else if(edit.field==='clear'){
        out.rows=[];out.person='';
      }else{
        if(!slots.includes(edit.field))throw Error('未知盤點欄位');
        let row=rowMatch(out.rows,edit);
        if(checkConflicts&&!edit.force&&edit.expected!==undefined&&!sameValue(fieldValue(row,edit.field),edit.expected)&&!sameValue(fieldValue(row,edit.field),fieldValue(edit.row,edit.field)))throw Error('FIELD_CONFLICT｜'+(edit.row.itemName||edit.row.name)+'｜'+edit.field+'（其他裝置已修改）');
        if(!row){row=blankRow(edit.row);out.rows.push(row)}
        if(edit.field==='actual'){row.actual=edit.row.actual}
        else{
          const f=edit.field,cap=f.toUpperCase();
          // Update only the field touched; do not overwrite the other side.
          row[f]=edit.row[f];row['raw'+cap]=edit.row['raw'+cap];
          row[f+'Packs']=edit.row['raw'+cap];row[f+'Factor']=edit.row[f+'Factor'];
          row.mode=edit.row.mode;row.itemId=edit.row.itemId;row.itemName=edit.row.itemName;row.productCode=edit.row.productCode;
        }
      }
      out.syncClients[edit.client]=edit.seq;changed=true;
    }
    return {payload:{...out,...identity,rowSchemaVersion:3},changed};
  }
  function scopedKeys(storage,prefix){
    const keys=[];
    for(let i=0;i<storage.length;i++){
      const k=storage.key(i);
      if(k?.startsWith(prefix))keys.push(k.slice(prefix.length));
    }
    return keys;
  }
  function readEdits(storage,prefix,target){
    return scopedKeys(storage,prefix).filter(k=>k.startsWith(target+':edit:')).map(k=>{
      const edit=JSON.parse(storage.getItem(k));return {...edit,storageKey:k};
    }).sort((a,b)=>a.at-b.at||a.client.localeCompare(b.client)||a.seq-b.seq);
  }
  function pendingTargets(storage,prefix,suffix){
    return [...new Set(scopedKeys(storage,prefix).filter(k=>k.includes(suffix)).map(k=>k.split(suffix)[0]))];
  }
  const api={rowMatch,blankRow,fieldValue,applyEdits,readEdits,pendingTargets};
  if(typeof module!=='undefined')module.exports=api;else root.KOSInventorySync=api;
})(typeof window==='undefined'?globalThis:window);
