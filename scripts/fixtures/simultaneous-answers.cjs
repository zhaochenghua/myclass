// Two animation states: unchanged black text, then a red A and vector tick
// appearing together. No proprietary courseware or fonts required.
function simultaneousAnswersPdf() {
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids=[];
  for(let state=0;state<2;state++){
    const page=objects.length+1;kids.push(`${page} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 340] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page+1} 0 R >>`);
    const content='1 1 1 rg 0 0 600 340 re f\n0 0 0 rg BT /F1 20 Tf 40 280 Td (Two answers appear together) Tj ET\n0 0 0 rg BT /F1 18 Tf 170 155 Td (Keep this black text) Tj ET\n'+
      (state?'1 0 0 rg BT /F1 32 Tf 170 155 Td (A) Tj ET\n1 0 0 RG 4 w 350 153 m 360 140 l 382 169 l S\n':'');
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`);
  }
  objects[1]=`<< /Type /Pages /Kids [${kids.join(' ')}] /Count 2 >>`;
  let pdf='%PDF-1.4\n';const offsets=objects.map((o,i)=>{const pos=Buffer.byteLength(pdf);pdf+=`${i+1} 0 obj\n${o}\nendobj\n`;return pos;});
  const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.map(o=>`${String(o).padStart(10,'0')} 00000 n \n`).join('');
  return Buffer.from(pdf+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
module.exports={simultaneousAnswersPdf};
if(require.main===module){
  const fs=require('node:fs'),file=process.argv[2];if(!file)throw Error('Pass output PDF path');
  fs.writeFileSync(file,simultaneousAnswersPdf());fs.writeFileSync(file+'.metadata',JSON.stringify({conversion:{slideCount:1,statePages:[1,1]}}));
}
