// Move existing controls, preserving their handlers and hidden state. Restore
// exact DOM positions on rotation so portrait/tablet layouts keep working.
import { layoutSize } from './orientation.mjs?v=20261122-display';
export function createNarrowToolbar({view,penMode,groups}) {
  const rail=document.createElement('aside');rail.className='lesson-rail';rail.hidden=true;view.append(rail);
  const anchors=new Map(),rows=groups.map(group=>{
    const row=document.createElement('div');row.className='lesson-row '+(group.className||'');rail.append(row);return {...group,row,items:group.nodes()};
  });
  let active=false;
  const update=()=>{
    const {width,height}=layoutSize();
    const narrow=width>height && height<=500;
    if(narrow) {
      view.classList.add('has-lesson-rail');rail.hidden=false;
      for(const group of rows) {
        const hide=(!!group.pen && !penMode()) || (!!group.visible && !group.visible()) || group.items.filter(Boolean).every(item=>item.hidden);
        if(group.row.hidden!==hide)group.row.hidden=hide;
        for(const item of group.items) {
          if(!item)continue;
          if(!anchors.has(item)){const anchor=document.createComment('lesson-control');item.before(anchor);anchors.set(item,anchor);}
          if(item.parentNode!==group.row)group.row.append(item);
        }
      }
    } else if(active) {
      for(const [item,anchor] of anchors)anchor.after(item);
      rail.hidden=true;view.classList.remove('has-lesson-rail');
    }
    active=narrow;
  };
  window.addEventListener('resize',update);
  window.addEventListener('appdisplaychange',update);
  // Parent visibility still controls optional video/page buttons after moving
  // their children into the rail. Only observe hidden, not layout/style changes.
  new MutationObserver(update).observe(view,{attributes:true,attributeFilter:['hidden'],subtree:true});
  return {update};
}
