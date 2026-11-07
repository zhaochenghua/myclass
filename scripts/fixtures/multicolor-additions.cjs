const { PDFDocument, StandardFonts, rgb } = require('../../server/node_modules/pdf-lib');
const { PNG } = require('../../server/node_modules/pngjs');

// Original assets only: a transparent multicolour picture covers existing
// text/grid lines. Its white pixels and transparent holes must stay intact.
async function multicolorAdditionsPdf() {
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica);
  const png=new PNG({width:80,height:60});
  for(let y=0;y<60;y++)for(let x=0;x<80;x++){
    const i=(y*80+x)*4;
    png.data.set(x<26?[25+y*2,90+x*3,240-y,255]:x<53?[255,255,255,255]:[10+y*2,180-x,60+x,255],i);
    if(y>20&&y<40&&x>20&&x<60)png.data[i+3]=0;
    if(y<12)png.data.set([240,40,60,160],i);
  }
  const image=await doc.embedPng(PNG.sync.write(png));
  const base=(page,offset=0)=>{
    page.drawRectangle({x:0,y:0,width:600,height:340,color:rgb(.94,.94,.98)});
    for(let x=20;x<600;x+=20)page.drawLine({start:{x,y:20},end:{x,y:320},color:rgb(.7,.75,.8),thickness:.5});
    page.drawText('Existing text behind additions',{x:140+offset,y:100,size:16,font});
    page.drawText('Original title',{x:40,y:290,size:20,font});
  };
  for(let state=0;state<5;state++){
    const page=doc.addPage([600,340]);base(page);
    if(state>=1){
      page.drawText('BLUE',{x:100,y:220,size:24,font,color:rgb(.05,.15,.85)});
      page.drawText('BLACK',{x:330,y:220,size:24,font,color:rgb(0,0,0)});
    }
    if(state>=2)page.drawImage(image,{x:180,y:70,width:120,height:90,opacity:.7});
    if(state>=3)page.drawRectangle({x:440,y:80,width:25,height:25,color:rgb(.1,.65,.2)});
  }
  base(doc.addPage([600,340]));
  // A moved/deleted pre-existing object must not be offered as an addition.
  base(doc.addPage([600,340]));base(doc.addPage([600,340]),10);
  return doc.save();
}
module.exports={multicolorAdditionsPdf};
