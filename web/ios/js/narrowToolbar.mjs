// Move existing controls, preserving their handlers and hidden state. Restore
// exact DOM positions on rotation so portrait/tablet layouts keep working.
import { layoutSize } from './orientation.mjs?v=20261221-fs1';
export function createNarrowToolbar({view,penMode,groups,compact=false,primary=[],penPrimary=[],bottom=[],onUpdate}) {
  const rail=document.createElement('aside');rail.className='lesson-rail';rail.hidden=true;view.append(rail);
  const root=document.getElementById('orientationRoot');
  const displayBar=compact?root.querySelector('.display-bar'):null;
  const recordView=compact?document.getElementById('viewRecord'):null;
  const mediaView=compact?document.getElementById('viewMediaCast'):null;
  const liveView=compact?document.getElementById('viewLive'):null;
  const displayAnchor=displayBar?document.createComment('display-controls'):null;
  if(displayBar)displayBar.before(displayAnchor);
  let drawer,shade,toggle,close;
  if(compact){
    rail.classList.add('lesson-rail-compact');
    shade=document.createElement('div');shade.className='lesson-tools-shade';shade.hidden=true;
    drawer=document.createElement('section');drawer.className='lesson-tools';drawer.hidden=true;
    drawer.id=view.id+'Tools';drawer.setAttribute('role','region');drawer.setAttribute('aria-label','课件工具');
    const header=document.createElement('header'),title=document.createElement('h2');title.textContent='课件工具';
    close=document.createElement('button');close.type='button';close.textContent='收起';close.setAttribute('aria-label','收起课件工具');
    header.append(title,close);drawer.append(header);view.append(shade,drawer);
    toggle=document.createElement('button');toggle.type='button';toggle.textContent='工具';
    toggle.className='lesson-tools-toggle';toggle.setAttribute('aria-controls',drawer.id);toggle.setAttribute('aria-expanded','false');
    toggle.onclick=()=>setOpen(drawer.hidden);close.onclick=()=>setOpen(false);
    shade.addEventListener('pointerdown',event=>{event.preventDefault();event.stopPropagation();setOpen(false);});
    document.addEventListener('keydown',event=>{
      if(drawer.hidden)return;
      if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();setOpen(false);}
      if(event.key==='Tab'){
        const buttons=[...drawer.querySelectorAll('button')].filter(b=>!b.disabled&&!b.hidden&&b.getClientRects().length);
        const i=buttons.indexOf(document.activeElement);
        event.preventDefault();event.stopImmediatePropagation();
        buttons[(i+(event.shiftKey?-1:1)+buttons.length)%buttons.length]?.focus();
      }
    },true);
  }
  function setOpen(open){
    if(!drawer)return;
    drawer.hidden=!open;shade.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
    if(open)close.focus({preventScroll:true});
    else if(!view.hidden)toggle.focus({preventScroll:true});
  }
  const anchors=new Map(),rows=groups.map(group=>{
    const row=document.createElement('div');row.className='lesson-row '+(group.className||'');(drawer||rail).append(row);return {...group,row,items:group.nodes().filter(item=>!primary.includes(item)&&!bottom.includes(item))};
  });
  drawer?.addEventListener('click',event=>{
    // Close before the action opens its own dialog, so its focus is preserved.
    if(event.target.closest('button')&&rows.some(group=>!group.pen&&group.row.contains(event.target)))setOpen(false);
  },true);
  const move=(item,parent)=>{
    if(!item)return;
    if(!anchors.has(item)){const anchor=document.createComment('lesson-control');item.before(anchor);anchors.set(item,anchor);}
    if(item.parentNode!==parent)parent.append(item);
  };
  let active=false;
  const update=()=>{
    const {width,height}=layoutSize();
    const narrow=width>height && height<=500;
    if(compact){
      const focused=narrow&&!view.hidden;
      if(root.dataset.coursewareFocus!==String(focused))root.dataset.coursewareFocus=String(focused);
      if((!focused)&&drawer&&!drawer.hidden)setOpen(false);
      if(displayBar){
        const landscape=width>height;
        const recording=landscape&&recordView&&!recordView.hidden;
        root.dataset.recordFocus=String(!!recording);
        // One owner for the shared controls. Every landscape teaching view
        // uses its existing tools, including heights outside the phone cutoff.
        // Keeping the bar at the app root would reserve another full top row.
        let host=null;
        if(recording)host=recordView.querySelector(narrow?'.record-tools':'.list-header');
        else if(focused)host=drawer;
        else if(landscape&&!view.hidden)host=(width>=700&&view.querySelector('.cw-more-display-slot'))||view.querySelector('.list-header');
        else if(landscape&&mediaView&&!mediaView.hidden)
          host=mediaView.querySelector(narrow?'.lesson-rail':'.list-header');
        else if(landscape&&liveView&&!liveView.hidden)host=liveView.querySelector('.live-top');
        displayBar.classList.toggle('lesson-display-inline',!!host&&host!==drawer&&!host.matches('.cw-more-display-slot'));
        if(host&&displayBar.parentNode!==host){
          if(host===drawer)drawer.querySelector('header').after(displayBar);
          else if(host.matches('.record-tools,.lesson-rail'))host.prepend(displayBar);
          else host.append(displayBar);
        }
        else if(!host&&displayBar.parentNode!==root)displayAnchor.after(displayBar);
      }
    }
    if(narrow) {
      view.classList.add('has-lesson-rail');rail.hidden=false;
      if(compact){
        rail.classList.toggle('is-pen-mode',penMode());
        penPrimary.forEach(item=>item?.classList.add('lesson-pen-action'));
        // Keep paging and writing one tap away; less frequent actions open over
        // the stage instead of reserving a wide column throughout the lesson.
        if(toggle.parentNode!==rail)rail.append(toggle);
        primary.slice(0,-1).forEach(item=>{
          if(item?.parentNode!==rail){move(item,rail);toggle.before(item);}
        });
        move(primary.at(-1),rail);
        bottom.forEach(item=>move(item,rail));
      }
      for(const group of rows) {
        const hide=(!!group.pen && !penMode()) || (!!group.visible && !group.visible()) || group.items.filter(Boolean).every(item=>item.hidden);
        if(group.row.hidden!==hide)group.row.hidden=hide;
        for(const item of group.items) {
          if(!item)continue;
          move(item,group.row);
        }
      }
    } else if(active) {
      for(const [item,anchor] of anchors)anchor.after(item);
      rail.hidden=true;view.classList.remove('has-lesson-rail');
    }
    active=narrow;
    onUpdate?.();
  };
  window.addEventListener('resize',update);
  window.addEventListener('appdisplaychange',update);
  // Parent visibility still controls optional video/page buttons after moving
  // their children into the rail. Only observe hidden, not layout/style changes.
  new MutationObserver(update).observe(view,{attributes:true,attributeFilter:['hidden'],subtree:true});
  for(const lessonView of [recordView,mediaView,liveView])
    if(lessonView)new MutationObserver(update).observe(lessonView,{attributes:true,attributeFilter:['hidden']});
  return {update};
}
