import QR from './qr.js';
const utf=s=>new TextEncoder().encode(s);
export const bytes=x=>typeof x==='string'?utf(x):x;
export async function hash(x){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes(x))),b=>b.toString(16).padStart(2,'0')).join('')}
function join(parts){
 const out=new Uint8Array(parts.reduce((n,a)=>n+a.length,0));let i=0;
 for(const part of parts){out.set(part,i);i+=part.length}return out
}
const crcTable=Array.from({length:256},(_,i)=>{for(let n=0;n<8;n++)i=(i>>>1)^((i&1)?0xedb88320:0);return i});
function words(...nums){return Uint8Array.from(nums.flatMap(n=>[n,n>>>8]))}
const long=n=>[n,n>>>16];
export function zip(files){
 const blocks=[],directory=[];let offset=0;
 for(const [name,data] of Object.entries(files)){
  const body=bytes(data),path=utf(name);let crc=-1;
  for(const b of body)crc=crcTable[(crc^b)&255]^(crc>>>8);
  const meta=[20,2048,0,0,33,...long(~crc),...long(body.length),...long(body.length),path.length,0];
  const header=words(0x4b50,0x0403,...meta);
  blocks.push(header,path,body);directory.push(words(0x4b50,0x0201,20,...meta,0,0,0,0,0,...long(offset)),path);
  offset+=header.length+path.length+body.length;
 }
 const size=directory.reduce((n,b)=>n+b.length,0),n=directory.length/2;
 if(n>=65535||size+offset>4000000000)throw Error('Select a smaller evidence scope.');
 return join([...blocks,...directory,words(0x4b50,0x0605,0,0,n,n,...long(size),...long(offset),0)])
}
const xml=x=>String(x??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function csv(rows){return '\ufeff'+rows.map(row=>row.map(x=>'"'+String(x??'').replace(/^([\s]*[=+@-])/,"'$1").replaceAll('"','""')+'"').join(',')).join('\r\n')}
export function workbook(tables){
 const ns='http://schemas.openxmlformats.org/',rel=ns+'officeDocument/2006/relationships',main=ns+'spreadsheetml/2006/main';
 const relations=links=>'<Relationships xmlns="'+ns+'package/2006/relationships">'+links.map(([type,path],i)=>'<Relationship Id="r'+i+'" Type="'+rel+'/'+type+'" Target="'+path+'"/>').join('')+'</Relationships>';
 const files={'_rels/.rels':relations([['officeDocument','xl/workbook.xml']])},names=Object.keys(tables);
 const type=(path,t)=>'<Override PartName="/xl/'+path+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.'+t+'+xml"/>';
 files['[Content_Types].xml']='<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+type('workbook','sheet.main')+names.map((_,i)=>type('worksheets/s'+i,'worksheet')).join('')+'</Types>';
 files['xl/workbook.xml']='<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets>'+names.map((n,i)=>'<sheet name="'+xml(n)+'" sheetId="'+(i+1)+'" r:id="r'+i+'"/>').join('')+'</sheets></workbook>';
 files['xl/_rels/workbook.xml.rels']=relations(names.map((_,i)=>['worksheet','worksheets/s'+i+'.xml']));
 names.forEach((n,i)=>{
  const rows=tables[n];
  files['xl/worksheets/s'+i+'.xml']='<worksheet xmlns="'+main+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols>'+rows[0].map((_,k)=>'<col min="'+(k+1)+'" max="'+(k+1)+'" width="'+Math.min(70,Math.max(18,...rows.slice(0,200).map(r=>String(r[k]??'').length+3)))+'" customWidth="1"/>').join('')+'</cols><sheetData>'+rows.map(row=>'<row>'+row.map(x=>'<c t="inlineStr"><is><t xml:space="preserve">'+xml(x)+'</t></is></c>').join('')+'</row>').join('')+'</sheetData><autoFilter ref="A1:'+String.fromCharCode(64+rows[0].length)+rows.length+'"/></worksheet>';
 });
 return zip(files);
}
export function pdf(title,org,lines,mark,ref){
 const objects=['','<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
 const clean=s=>String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^ -~]/g,'?').replace(/[()\\]/g,'\\$&');
 const text=(x,y,s,size=10,font=3,color='0.08 0.21 0.32')=>color+' rg BT /F'+font+' '+size+' Tf '+x+' '+y+' Td ('+clean(s)+') Tj ET\n';
 const pages=[],rows=lines.flatMap(l=>String(l).split(/\r?\n/).flatMap(s=>s.match(/.{1,78}(?:\s|$)|.{1,78}/g)||['']));
 do{
  let body='0.04 0.19 0.34 rg 0 730 595 112 re f\n0.06 0.68 0.53 rg 0 726 595 4 re f\n'+text(38,804,org.slice(0,67),11,4,'1 1 1')+text(38,758,title,21,4,'1 1 1')+text(38,697,mark.slice(0,82),10,4,'0.02 0.43 0.34');
  rows.splice(0,ref?24:32).forEach((s,i)=>{body+=text(38,665-i*18,s.replace(/^#/,'') ,10,s.startsWith('#')?4:3)});
  if(ref){
   const q=new QR(0,1);q.addData(ref);q.make();body+='0 0 0 rg\n';
   for(let y=0;y<q.getModuleCount();y++)for(let x=0;x<q.getModuleCount();x++)if(q.isDark(y,x))body+=(43+x*3)+' '+(169-y*3)+' 3 3 re f\n';
   body+=text(165,139,ref,11,4)+text(165,116,'Scan the reference and check it in Audit Evidence.');
  }
  body+=text(38,34,'Staff Acknowledgments   /   Confidential   /   '+new Date().toISOString()+'   /   Page '+(pages.length+1),9);
  const id=objects.length;pages.push(id+' 0 R');
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F3 3 0 R /F4 4 0 R >> >> /Contents '+(id+1)+' 0 R >>','<< /Length '+body.length+' >>\nstream\n'+body+'endstream');
 }while(rows.length);
 objects[2]='<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.join(' ')+'] >>';
 let result='%PDF-1.4\n',xref='xref\n0 '+objects.length+'\n0000000000 65535 f \n';
 objects.slice(1).forEach((s,i)=>{xref+=String(result.length).padStart(10,'0')+' 00000 n \n';result+=(i+1)+' 0 obj\n'+s+'\nendobj\n'});
 return utf(result+xref+'trailer\n<< /Size '+objects.length+' /Root 1 0 R >>\nstartxref\n'+result.length+'\n%%EOF');
}
